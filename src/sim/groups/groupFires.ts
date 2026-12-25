import { goalLost } from '../behaviorUtil';
import { selectTarget } from '../combat';
import { endMission, enlist, fireBoard, hqFires, missionOf, openMission, shellsOf, standsAt, stepFire } from '../fireMission';
import { defSpots, planCounterBattery, prepSpots } from '../firePlan';
import { FIRE, FIRE_AB, missionLive, type Battery, type FireBoard, type FireMission } from '../fireTable';
import { enemyDistance } from '../frontai';
import { supplyBinds } from '../supplyBudget';
import { burstsNear } from '../tacticsFire';
import { hostileMask } from '../spatial';
import { TACTICS } from '../tacticsTable';
import type { Faction, Unit } from '../types';
import { dist, headingTo, type V2 } from '../vec';
import type { World } from '../world';
import { groupById, groupOf, groupsOf } from './battleGroups';
import { COMMAND6_AB, HOLDING, type Area, type BattleGroup, type GroupTask, type Proposal } from './contracts';
import { inArea, unitTaskOf } from './groupExec';

/**
 * 6.0 HOW AN ARTILLERY GROUP CARRIES OUT A `support` TASK (docs/ARCHITECTURE_6.md, contracts.ts).
 *
 * An artillery group is one battery on the side's fire board. It supports one other group (`task.supports`) and fires
 * for that one:
 *   PREPARATION       on the supported group's objective when it is defended: the battery goes to its post when the attack is
 *                     ordered, the `go` waits until it has opened or given up (`coming`), and it fires on over the approach
 *   DEFENSIVE FIRE    on enemy foot massed before the ground the supported group holds
 *   COUNTER-BATTERY   on enemy batteries located by sound and seen, for the whole side; while an attack it supports is under
 *                     way before everything else, and a battery that fires on it from out of range is a reason to go forward
 * The missions are fireMission.ts's (same board, same rules: a place somebody of ours sees at every round, clear of our
 * own troops, no bridge on our own way), and the aim points firePlan.ts's. Between missions the guns pick targets
 * themselves, only what an own unit sees now (observation.shellable). The player's barrage goes over the same board,
 * takes any artillery group, and needs no observer.
 *
 * WHERE THE GUNS STAND: inside the area of the task, at a place from which they reach the supported ground. It is chosen
 * again only on an event: the task changed, the enemy came near, the ground to be reached is out of range from it, or the
 * battery is SHELLED: it has fired from there and shells have come down on it. Then it breaks off the HQ's mission (not the
 * player's: that one is fired first) and goes to another place in the area, a gun displacement (TACTICS.displaceGunM) or
 * more from the old one, before it fires again. No clock: a battery nobody answers stays.
 * `firingArea` is what the HQ gives as that area. A gun gets a PROPOSAL (`proposeGun`), never an order to walk.
 *
 * Nothing here reads the old Front, and there is no time constant of its own.
 */

const mid = (a: Area): V2 => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });
const toward = (p: V2, h: number, m: number): V2 => ({ x: p.x + Math.cos(h) * m, z: p.z + Math.sin(h) * m });
const HOLDS = HOLDING;
const ATTACKS = new Set<GroupTask['kind']>(['attack', 'exploit', 'breakout']);
/** Half the width of a firing area, and its depth (m). */
const AREA_HALF_M = 100;
const AREA_DEPTH_M = 80;
/** A firing area keeps this far from the map's border (m). */
const EDGE_M = 40;

/**
 * The area for the guns that support `task`: behind the line it holds, or behind its start line for an attack, but never
 * so far that the middle of its ground is out of range from any part of the area. With `map`: slid inside it (its ends
 * EDGE_M from the border), which brings it nearer to the ground it is for, unless that ground lies at the border itself.
 */
export function firingArea(task: Pick<GroupTask, 'kind' | 'area' | 'facing' | 'axis'>, rangeM: number, map?: { readonly width: number; readonly depth: number }): Area {
  const c = mid(task.area);
  const start = ATTACKS.has(task.kind) ? task.axis?.[0] : undefined;
  const back = start && dist(start, c) > 1 ? headingTo(c, start) : task.facing + Math.PI;
  const most = Math.sqrt(Math.max(0, (rangeM * FIRE.reach - AREA_DEPTH_M) ** 2 - AREA_HALF_M ** 2));
  let p = toward(c, back, Math.min(most, start ? dist(c, start) + AREA_DEPTH_M : FIRE.backM[1]));
  if (map) {
    const ex = Math.abs(Math.sin(back)) * AREA_HALF_M + EDGE_M;
    const ez = Math.abs(Math.cos(back)) * AREA_HALF_M + EDGE_M;
    p = { x: Math.max(ex, Math.min(map.width - ex, p.x)), z: Math.max(ez, Math.min(map.depth - ez, p.z)) };
  }
  return { a: toward(p, back + Math.PI / 2, AREA_HALF_M), b: toward(p, back - Math.PI / 2, AREA_HALF_M), depthM: AREA_DEPTH_M };
}

// ---------------------------------------------------------------- batteries

const isGun = (u: Unit | undefined): u is Unit => !!u && u.hp > 0 && u.def.id === 'howitzer' && !u.fixed;
const fit = (u: Unit): boolean => !u.routing && !u.manual && !u.rail;

/** The board's batteries are the side's artillery groups, one each. */
function muster(world: World, f: Faction, b: FireBoard): void {
  const guns = groupsOf(world, f.id).filter((g) => g.kind === 'artillery');
  b.batteries = b.batteries.filter((t) => guns.some((g) => g.id === t.group));
  for (const g of guns) {
    let t = b.batteries.find((x) => x.group === g.id);
    if (!t) b.batteries.push((t = { id: b.seq++, guns: [], post: null, facing: 0, movedAt: -1e9, mission: null, quietAt: world.time, group: g.id }));
    const us = g.members.map((id) => world.units.get(id)).filter(isGun).filter(fit);
    t.guns = us.map((u) => u.id);
    for (const u of us) enlist(u, b);
    t.supports = g.task?.kind === 'support' ? g.task.supports : undefined;
    if (us.length > 0 && g.task?.kind === 'support') layPost(world, f, b, t, g.task, us);
    // (sent elsewhere, to a reserve or back: the post of the task before is no longer its place, else every gun walks back to it on arrival. A barrage of the player's keeps the one it was given)
    else if (t.postFor && g.task && !b.missions.some((m) => m.kind === 'player' && missionLive(m))) { t.post = null; t.postFor = undefined; t.leaving = undefined; }
    const at = t;
    if (t.leaving) t.leaving = t.leaving.filter((id) => us.some((u) => u.id === id && onTheWay(world, at, u)));
  }
}

const BURST = { x: 0, z: 0 };
/** It has fired from this post, and since then shells have come down on one of its guns (the beaten zone of tacticsFire.displacement). */
const shelled = (world: World, t: Battery, us: readonly Unit[]): boolean =>
  us.some((u) => u.lastFiredAt > t.movedAt && burstsNear(world, u.pos, TACTICS.beatenR, Math.min(TACTICS.beatenS, world.time - t.movedAt), BURST) >= TACTICS.beatenBursts);

/** Not at its place yet, and it can get there. */
function onTheWay(world: World, t: Battery, u: Unit): boolean {
  const p = seatOf(world, t, u);
  return p !== null && dist(u.pos, p) > FIRE.gunGapM / 4 && !goalLost(u, p, 1);
}

/** Far enough from the enemy to stand. */
const clearOf = (world: World, f: Faction, p: V2): boolean => enemyDistance(world, f.id, p) >= FIRE.enemyM * 0.6;
/** An attack that has its go and is not over. */
const underWay = (g: BattleGroup): boolean => !!g.task && ATTACKS.has(g.task.kind) && g.task.go !== false && g.state !== 'done' && g.state !== 'spent' && g.state !== 'cut';

/**
 * A battery of the enemy that fires on the supported attack and that this one does not reach from its post: the nearest
 * place from which it does, straight toward it (or beside that), as far from the enemy as a post must be. Being heard is
 * enough to MOVE for it; to fire, somebody has to see it (observation.ts, the owner's rule). Null: none, or no such place.
 */
function forwardFor(world: World, f: Faction, b: FireBoard, t: Battery, sup: BattleGroup, us: readonly Unit[], from: V2 | null): { p: V2; at: V2 } | null {
  const range = us[0].primary!.range;
  const here = t.post ?? us[0].pos;
  const near = b.fixes.filter((x) => x.n >= FIRE.counter.minFixes && dist(x.p, sup.centre) <= range).sort((p, q) => dist(p.p, sup.centre) - dist(q.p, sup.centre))[0];
  if (!near || dist(near.p, here) <= range - FIRE.gunGapM) return null;
  const h = headingTo(near.p, here);
  const c = toward(near.p, h, range * FIRE.reach);
  for (const side of FIRE.sideM) {
    const q = standsAt(world, f, toward(c, h + Math.PI / 2, side), null);
    if (q && dist(q, near.p) <= range - FIRE.gunGapM && dist(q, here) <= FIRE.counter.tripM && (!from || dist(q, from) >= TACTICS.displaceGunM)) return { p: q, at: near.p };
  }
  return null;
}

/** The place inside the task's area; kept until an event takes its reason away. */
function layPost(world: World, f: Faction, b: FireBoard, t: Battery, task: GroupTask, us: readonly Unit[]): void {
  const cur = missionOf(b, t.mission);
  const busy = !!cur && missionLive(cur);
  if (busy && cur.kind === 'player') return; // (it may have taken the battery out of its area: until that is over)
  const hit = t.post !== null && shelled(world, t, us);
  if (busy && !hit) return;
  const w = us[0].primary!;
  const sup = t.supports === undefined ? undefined : groupById(world, t.supports)?.task;
  const aim = sup ? mid(sup.area) : task.at ?? toward(mid(task.area), task.facing, w.range * FIRE.reach);
  const inReach = (p: V2): boolean => dist(p, aim) <= w.range * FIRE.reach && dist(p, aim) >= w.minRange;
  const sound = (p: V2): boolean => inArea(p, task.area) && clearOf(world, f, p);
  const key = `${task.id}:${task.revision}`;
  const old = t.post;
  // (gone forward for an enemy battery: there it stays for this task, until the enemy comes near or it is shelled itself)
  const fwd = `${key}:forward`;
  const stays = !!old && !hit && t.postFor === fwd && clearOf(world, f, old);
  const on = t.supports === undefined ? undefined : groupById(world, t.supports);
  const p2 = on && underWay(on) ? forwardFor(world, f, b, t, on, us, hit ? old : null) : null;
  if (p2) {
    t.postFor = fwd;
    t.post = p2.p;
    t.facing = headingTo(p2.p, p2.at);
    t.movedAt = world.time;
    t.leaving = us.map((u) => u.id);
    if (busy) endMission(world, cur, cur.fired > 0 ? 'done' : 'cancelled', 'shelled');
    return;
  }
  if (stays && on && underWay(on)) return;
  const same = t.postFor === key;
  if (old && same && sound(old) && inReach(old) && !hit) return;
  const c = { x: us.reduce((n, u) => n + u.pos.x, 0) / us.length, z: us.reduce((n, u) => n + u.pos.z, 0) / us.length };
  const { a, b: e } = task.area;
  let best: { p: V2; s: number; reach: boolean } | null = null;
  for (const k of [0.5, 0.25, 0.75, 0, 1]) for (const d of [0, -0.6, 0.6]) {
    const q = standsAt(world, f, toward({ x: a.x + (e.x - a.x) * k, z: a.z + (e.z - a.z) * k }, task.facing, d * task.area.depthM), null);
    if (!q || !inArea(q, task.area) || (hit && dist(q, old!) < TACTICS.displaceGunM)) continue;
    const reach = inReach(q);
    const s = dist(q, c);
    if (!best || (reach && !best.reach) || (reach === best.reach && s < best.s)) best = { p: q, s, reach };
  }
  t.postFor = key;
  t.facing = headingTo(best?.p ?? c, aim);
  if (!best || (old && sound(old) && !best.reach)) return; // (nowhere better in this area)
  t.post = best.p;
  t.movedAt = world.time;
  t.leaving = old && same ? us.map((u) => u.id) : undefined;
  if (busy) endMission(world, cur, cur.fired > 0 ? 'done' : 'cancelled', 'shelled');
}

// ---------------------------------------------------------------- missions for the supported group

const liveFor = (b: FireBoard, kind: FireMission['kind'], group: number): FireMission | undefined => b.missions.find((m) => m.kind === kind && m.forGroup === group && missionLive(m));
const stop = (world: World, m: FireMission | undefined): void => { if (m) m.until = Math.min(m.until, world.time); };

/** An attack of the plan that has not been let go yet. */
const held = (g: BattleGroup): boolean => g.task?.kind === 'attack' && g.task.go === false;
/** ... and it stands at its start line: formed up, in contact or stuck there, or the plan has judged that those who stand are enough. */
const stands = (f: Faction, g: BattleGroup): boolean => held(g) && (g.state === 'ready' || g.state === 'engaged' || g.state === 'blocked' || (!!f.forcePlan?.op?.judgedReady && !!f.forcePlan.op.first?.some((a) => a.includes(g.id))));
const wayOf = (g: BattleGroup): V2[] => (g.task!.axis && g.task!.axis.length > 1 ? g.task!.axis : [g.centre, mid(g.task!.area)]);

/** Does somebody we know of hold the objective of `g` or stand beside its way? An attack on a place nobody holds waits for no gun. */
function defended(world: World, f: Faction, g: BattleGroup): boolean {
  const pts = wayOf(g);
  const mask = hostileMask(world, f.id);
  const known = (o: Unit): boolean => o.hp > 0 && world.knows(f.id, o);
  for (let i = 0; i < pts.length; i++) {
    const n = i === 0 ? 1 : Math.max(1, Math.ceil(dist(pts[i - 1], pts[i]) / FIRE.prepNearM));
    for (let k = 1; k <= n; k++) {
      const p = i === 0 ? pts[0] : { x: pts[i - 1].x + ((pts[i].x - pts[i - 1].x) * k) / n, z: pts[i - 1].z + ((pts[i].z - pts[i - 1].z) * k) / n };
      if (world.spatial.findOwner(p.x, p.z, i === pts.length - 1 && k === n ? FIRE.prepPlaceM : FIRE.prepNearM, mask, known)) return true;
    }
  }
  return false;
}

/**
 * THE GO WAITS FOR THE GUNS, BY EVENTS (FIRE_AB.awaitGuns; off: they are looked at once, when the attack stands ready): until ONE battery is up (half its guns have the objective within reach, the rule of
 * firePlan.places), or none can be any more. Counted are the guns the batteries had when the attack was ordered (`awaited`; a
 * gun built later holds nobody up). A gun gives up when it is lost, routed, without rounds, has no way to its place, or a
 * post from which the objective is out of range. No time limit: such a gun does not stop to fire on its way (`proposeGun`),
 * so it gets there or loses its way.
 */
function awaits(world: World, b: FireBoard, t: Battery, sup: BattleGroup | undefined, id: number): boolean {
  if (!FIRE_AB.awaitGuns || !sup || !held(sup) || !b.awaited?.[sup.task!.id]?.includes(id) || b.prepared?.[sup.task!.id] !== undefined) return false;
  const u = world.unitAlive(id);
  const aim = mid(sup.task!.area);
  const reach = u?.primary?.range ?? 0;
  return !!u && u.ammo > 0 && t.post !== null && dist(t.post, aim) <= reach && dist(u.pos, aim) > reach && onTheWay(world, t, u);
}
function coming(world: World, b: FireBoard, mine: Pick<FireBoard, 'batteries'>, sup: BattleGroup): boolean {
  (b.awaited ??= {})[sup.task!.id] ??= mine.batteries.flatMap((t) => [...t.guns]);
  const aim = mid(sup.task!.area);
  const up = (t: Battery): boolean => t.guns.length > 0 && t.guns.filter((id) => { const u = world.unitAlive(id); return !!u?.primary && dist(u.pos, aim) <= u.primary.range; }).length * 2 >= t.guns.length;
  return !mine.batteries.some(up) && mine.batteries.some((t) => t.guns.some((id) => awaits(world, b, t, sup, id)));
}

function planPreparation(world: World, f: Faction, b: FireBoard, sup: BattleGroup, mine: Pick<FireBoard, 'batteries'>): void {
  const task = sup.task!;
  const m = liveFor(b, 'preparation', sup.id);
  if (m) {
    // (the go falls when it has opened; it goes on over the approach, until its rounds are out or our own come too near: fireMission.orderFor)
    if (m.ref !== task.id) stop(world, m);
    return;
  }
  const done = (b.prepared ??= {});
  if (!held(sup) || done[task.id] !== undefined) return; // one for a task
  if (!defended(world, f, sup)) { if (stands(f, sup)) done[task.id] = 0; return; }
  if (coming(world, b, mine, sup) || !stands(f, sup)) return; // (asked again next look)
  done[task.id] = 0;
  // (half a battery with rounds to spare is enough: one gun that has fired itself out does not silence the others)
  const n = FIRE.kinds.preparation.rounds + FIRE.kinds.preparation.reserve;
  if (!mine.batteries.some((t) => t.guns.length > 0 && t.guns.filter((id) => { const u = world.unitAlive(id); return !!u && shellsOf(u) >= n; }).length * 2 >= t.guns.length)) return;
  const spots = prepSpots(world, f, mine, wayOf(sup));
  if (spots.length === 0) return;
  const r = openMission(world, f, { kind: 'preparation', shape: { a: spots[0], b: spots[0], halfW: FIRE.defHalfM }, spots, ref: task.id, forGroup: sup.id });
  if (r.ok) done[task.id] = r.mission.id;
}

function planDefence(world: World, f: Faction, b: FireBoard, sup: BattleGroup, mine: Pick<FireBoard, 'batteries'>): void {
  const task = sup.task!;
  const m = liveFor(b, 'defensive', sup.id);
  // (an attack that has taken its objective holds it)
  if (!HOLDS.has(task.kind) && !(ATTACKS.has(task.kind) && sup.state === 'done')) { stop(world, m); return; }
  const { a, b: e } = task.area;
  const spots = defSpots(world, f, mine, toward(mid(task.area), task.facing, FIRE.defWideM / 2), dist(a, e) / 2 + FIRE.defWideM);
  if (spots.length === 0) return; // (a mission whose places are empty or unseen fires nothing and ends: fireMission.orderFor)
  if (m) m.spots = spots;
  else openMission(world, f, { kind: 'defensive', shape: { a: spots[0], b: spots[0], halfW: FIRE.defHalfM }, spots, forGroup: sup.id });
}

/** Once a second from groups/command6.ts; looks once every FIRE.stepS. */
export function thinkGroupFires(world: World, f: Faction): void {
  if (!COMMAND6_AB.on || !f.alive || !FIRE_AB.on || world.time < fireBoard(f).stepAt) return;
  fireBoard(f).groupAt = 0;
  const b = stepFire(world, f, muster);
  b.stepAt = world.time + FIRE.stepS;
  const live = new Set(groupsOf(world, f.id).map((g) => g.task?.id));
  for (const k of Object.keys(b.prepared ?? {})) if (!live.has(Number(k))) delete b.prepared![Number(k)];
  for (const k of Object.keys(b.awaited ?? {})) if (!live.has(Number(k))) delete b.awaited![Number(k)];
  b.counterFirst = b.batteries.some((t) => { const s = t.supports === undefined ? undefined : groupById(world, t.supports); return !!s && underWay(s); });
  if (!hqFires(world, b)) return;
  const binds = supplyBinds(f);
  for (const id of new Set(b.batteries.map((t) => t.supports))) {
    const sup = id === undefined ? undefined : groupById(world, id);
    if (!sup?.task || sup.owner !== f.id) continue;
    const mine = { batteries: b.batteries.filter((t) => t.supports === id) };
    if (FIRE_AB.defensive) planDefence(world, f, b, sup, mine);
    if (FIRE_AB.preparation && !binds) planPreparation(world, f, b, sup, mine);
  }
  if (FIRE_AB.counterBattery && !binds) planCounterBattery(world, f, b);
}

/**
 * May the attack of group `id` go, as far as its guns are concerned? The HQ asks before it sets `go`:
 *   none     no guns support it, or the HQ's fires (or this kind) are off, or supply forbids it
 *   firing   wait: the guns are on the way to their post, or look at it within FIRE.stepS, or have not opened yet
 *   over     go: they have opened, or have given up: nobody known there, nothing in sight or in range, no shells to spare
 * `firing` always ends: see `coming`, and a mission whose guns get no round away for FIRE.liftS is over.
 */
export function preparationOf(world: World, id: number): 'none' | 'firing' | 'over' {
  const g = groupById(world, id);
  const f = g ? world.factions[g.owner] : undefined;
  const b = f?.command.fire;
  if (!g?.task || !f || !b) return 'none';
  const n = b.prepared?.[g.task.id];
  if (n === undefined) {
    // (without the wait for the guns only an attack that stands is held, for the one look at it)
    const soon = (FIRE_AB.awaitGuns ? held(g) : stands(f, g)) && FIRE_AB.on && FIRE_AB.preparation && hqFires(world, b) && !supplyBinds(f) && b.batteries.some((t) => t.supports === id && t.guns.length > 0) && defended(world, f, g);
    return soon ? 'firing' : 'none';
  }
  const m = missionOf(b, n);
  return m && missionLive(m) && m.fired === 0 ? 'firing' : 'over';
}

// ---------------------------------------------------------------- what a gun proposes

/** The place of gun `u` in its battery: gunGapM apart across the facing, on ground it can stand on. */
function seatOf(world: World, t: Battery, u: Unit): V2 | null {
  if (!t.post) return null;
  const off = (t.guns.indexOf(u.id) - (t.guns.length - 1) / 2) * FIRE.gunGapM;
  return world.navFor(u).nearestPassable(toward(t.post, t.facing + Math.PI / 2, off), FIRE.gunGapM) ?? t.post;
}

/**
 * What a howitzer of an artillery group wants to do now (unitAction.ts chooses and moves). Null: nothing of its own (not
 * such a gun, or its group is on the march). It picks the gun's target (combat.selectTarget: only what is seen).
 */
export function proposeGun(world: World, u: Unit): Proposal | null {
  if (!COMMAND6_AB.on || !isGun(u) || !fit(u)) return null;
  const g = groupOf(world, u);
  const b = world.factions[u.owner].command.fire;
  const t = g?.kind === 'artillery' ? b?.batteries.find((x) => x.group === g.id) : undefined;
  if (!b || !t) return null;
  const set = u.setup === 'set';
  const m = missionOf(b, t.mission);
  const seat = seatOf(world, t, u);
  const away = !!seat && dist(u.pos, seat) > FIRE.seatM;
  // (a `fight`: it stands in its area already, so no `place` would be asked for)
  if (t.leaving?.includes(u.id) && onTheWay(world, t, u)) return { kind: 'fight', by: 'groupFires.leave', to: seat, targetId: null, worth: 3, endsOn: ['arrived', 'blocked', 'taskChanged'], status: 'status.displacing' };
  // (an attack waits for it: it goes to its post past every target)
  if (awaits(world, b, t, t.supports === undefined ? undefined : groupById(world, t.supports), u.id)) return { kind: g?.task && inArea(u.pos, g.task.area) ? 'fight' : 'place', by: 'groupFires.awaited', to: seat, targetId: null, worth: 3, endsOn: ['arrived', 'blocked', 'taskChanged'], status: 'status.positioning' };
  if (m && missionLive(m) && m.guns.includes(u.id)) {
    if (u.fireOrder) u.targetId = null; else selectTarget(world, u, null);
    return { kind: 'fight', by: 'groupFires.mission', to: null, targetId: u.targetId, worth: 2, endsOn: ['jobDone', 'taskChanged', 'shelled'], status: set ? 'status.barrage' : 'status.settingUp' };
  }
  // (the player's barrage out of reach: fireMission.deal has laid a post from which this battery can fire it)
  const task = groupOf(world, u)?.task;
  if (away && task && !inArea(t.post!, task.area) && b.missions.some((x) => x.kind === 'player' && x.state === 'waiting')) return { kind: 'orders', by: 'groupFires.player', to: seat, targetId: null, worth: 1, endsOn: ['arrived', 'taskChanged'], status: 'status.positioning' };
  // (an order of the player's comes before targets of opportunity: at a front there is always one. Where no way leads there, it fires)
  const his = task?.byPlayer ? unitTaskOf(world, u.id) : null;
  if (his && !inArea(u.pos, his.area) && (u.act6?.lost.length ?? 0) <= 2 && (!seat || onTheWay(world, t, u))) {
    const post = his.purpose === 'fireSupport' && seat !== null;
    return { kind: post ? 'place' : 'march', by: 'groupFires.ordered', to: post ? seat : null, targetId: null, worth: 2, endsOn: ['arrived', 'blocked', 'taskChanged'], status: 'status.positioning' };
  }
  selectTarget(world, u, null);
  if (u.targetId !== null) return { kind: 'fight', by: 'groupFires.target', to: null, targetId: u.targetId, worth: 1, endsOn: ['targetGone', 'taskChanged', 'shelled'], status: set ? 'status.firing' : 'status.settingUp' };
  const mineNow = unitTaskOf(world, u.id);
  if (mineNow && mineNow.purpose !== 'fireSupport') return null; // on the march
  if (away) return { kind: 'place', by: 'groupFires.place', to: seat, targetId: null, worth: 1, endsOn: ['arrived', 'targetSeen', 'taskChanged', 'shelled'], status: 'status.positioning' };
  // (no post, as in a reserve: it is not there before it stands in the area of its task; place.area takes it in)
  if (!seat && mineNow && !inArea(u.pos, mineNow.area)) return null;
  return { kind: 'idle', by: 'groupFires.wait', to: null, targetId: null, worth: 1, endsOn: ['targetSeen', 'taskChanged', 'shelled'], status: set ? 'status.covering' : 'status.settingUp' };
}
