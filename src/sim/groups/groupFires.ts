import { goalLost } from '../behaviorUtil';
import { isIndirect, selectTarget, workFrom } from '../combat';
import { endMission, enlist, fireBoard, hqFires, missionOf, openMission, shellsOf, standsAt, stepFire } from '../fireMission';
import { defSpots, planCounterBattery, prepSpots } from '../firePlan';
import { FIRE, FIRE_AB, missionLive, type Battery, type FireBoard, type FireMission } from '../fireTable';
import { enemyDistance } from '../frontai';
import { supplyBinds } from '../supplyBudget';
import { burstsNear } from '../tacticsFire';
import { hostileMask } from '../spatial';
import { TACTICS } from '../tacticsTable';
import { TOW } from '../tow';
import type { Faction, Unit } from '../types';
import { dist, headingTo, type V2 } from '../vec';
import type { Terrain } from '../terrain';
import { artilleryOpticsR, bestObservationSpot, heightAdvantageAt } from '../vision';
import { visionRules } from '../visionRules';
import type { World } from '../world';
import { groupById, groupOf, groupsOf } from './battleGroups';
import { HOLDING, type Area, type BattleGroup, type GroupTask, type Proposal } from './contracts';
import { inArea, unitTaskOf } from './groupExec';

/**
 * 6.0 HOW AN ARTILLERY GROUP CARRIES OUT A `support` TASK (docs/ARCHITECTURE_6.md, contracts.ts).
 *
 * An artillery group is one battery on the side's fire board. It supports one other group (`task.supports`) and fires
 * for that one:
 *   PREPARATION       on the supported group's objective when it is defended: looked at once, when the attack stands at its start
 *                     line; the `go` falls as soon as it has opened, and it fires on over the approach
 *   DEFENSIVE FIRE    on enemy foot massed before the ground the supported group holds
 *   COUNTER-BATTERY   on enemy batteries located by sound and seen, for the whole side; while an attack it supports is under
 *                     way before everything else, and a battery that fires on it from out of range is a reason to go forward
 * The missions are fireMission.ts's (same board, same rules: a place somebody of ours sees at every round, clear of our
 * own troops, no bridge on our own way), and the aim points firePlan.ts's. Between missions the guns pick targets
 * themselves, only what an own unit sees now (observation.shellable). The player's barrage goes over the same board,
 * takes any artillery group, and needs no observer.
 *
 * WHERE THE GUNS STAND: inside the area of the task, at a place from which they reach the supported ground, a known enemy if
 * there is one, and see far (`layPost`). It is chosen
 * again only on an event: the task changed, the enemy came near, the ground to be reached is out of range from it, or the
 * battery is SHELLED: it has fired from there and shells have come down on it. Then it breaks off the HQ's mission (not the
 * player's: that one is fired first) and goes to another place in the area, a gun displacement (TACTICS.displaceGunM) or
 * more from the old one, before it fires again. The same when an enemy we know of has it in the range of his direct weapon.
 * No clock: a battery nobody answers stays.
 *
 * WHEN A GUN HAS ARRIVED: at its place, or where it stands if the supported ground is in reach from there and it has somebody
 * to shell (`serves`): it stays and fires, whatever the post. On its way it stops for a target, except on its truck with
 * the supported ground still out of reach: it drives on. Only danger makes it leave without looking at targets (`leaving`).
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
export function firingArea(task: Pick<GroupTask, 'kind' | 'area' | 'facing' | 'axis'>, rangeM: number, map?: Pick<Terrain, 'width' | 'depth' | 'onLand' | 'landward'>): Area {
  const c = mid(task.area);
  const start = ATTACKS.has(task.kind) ? task.axis?.[0] : undefined;
  const back = start && dist(start, c) > 1 ? headingTo(c, start) : task.facing + Math.PI;
  const most = Math.sqrt(Math.max(0, (rangeM * FIRE.reach - AREA_DEPTH_M) ** 2 - AREA_HALF_M ** 2));
  let p = toward(c, back, Math.min(most, start ? dist(c, start) + AREA_DEPTH_M : FIRE.backM[1]));
  if (map) {
    const ex = Math.abs(Math.sin(back)) * AREA_HALF_M + EDGE_M;
    const ez = Math.abs(Math.cos(back)) * AREA_HALF_M + EDGE_M;
    p = { x: Math.max(ex, Math.min(map.width - ex, p.x)), z: Math.max(ez, Math.min(map.depth - ez, p.z)) };
    // (at the coast: inland by its whole width, which way it lies does not matter there)
    if (![-AREA_HALF_M, 0, AREA_HALF_M].every((m) => map.onLand(toward(p, back + Math.PI / 2, m)))) p = map.landward(p, AREA_HALF_M);
  }
  return { a: toward(p, back + Math.PI / 2, AREA_HALF_M), b: toward(p, back - Math.PI / 2, AREA_HALF_M), depthM: AREA_DEPTH_M };
}

/** Steps back along the line to the supported ground (m), and bearings off that line, tried for a place. */
const GROUND = { stepM: 40, off: [0, 0.5, -0.5, 1, -1, 1.5, -1.5] as readonly number[], wayStepM: 40 } as const;

/**
 * WHERE A BATTERY MAY STAND FOR A TASK: the firing area, or the nearest one to it round the supported ground that lies, over its whole
 * width, as far from ground the enemy holds as a post must (FIRE.enemyM) and out of the direct fire of every enemy known, its aim still in
 * range. Null: there is none, and the battery is not given this task. (An attack's start line may lie at the edge of what we hold: a
 * battery sent to stand behind it drove onto ground the enemy held and was lost without a round.) `on`: it has this task already and
 * keeps it while the ground is not his: one of his who passes by takes a post away (layPost), not the task.
 */
export function firingGround(world: World, f: Faction, task: Pick<GroupTask, 'kind' | 'area' | 'facing' | 'axis'>, rangeM: number, on = false): Area | null {
  const w0 = firingArea(task, rangeM, world.terrain);
  const all = (a: Area, ok: (p: V2) => boolean): boolean => [a.a, mid(a), a.b].every(ok);
  const good = (a: Area): boolean => all(a, (p) => enemyDistance(world, f.id, p) >= FIRE.enemyM && !menace(world, f, p));
  if (good(w0)) return w0;
  const c = mid(task.area);
  const p0 = mid(w0);
  const h0 = dist(c, p0) > 1 ? headingTo(c, p0) : task.facing + Math.PI;
  const most = Math.sqrt(Math.max(0, (rangeM * FIRE.reach - AREA_DEPTH_M) ** 2 - AREA_HALF_M ** 2));
  let best: Area | null = null;
  let bd = Infinity;
  for (const off of GROUND.off) for (let m = most; m >= FIRE.backM[0]; m -= GROUND.stepM) {
    const p = toward(c, h0 + off, m);
    const d = dist(p, p0);
    if (d >= bd || !world.terrain.onLand(p, EDGE_M)) continue;
    const a = { a: toward(p, h0 + off + Math.PI / 2, AREA_HALF_M), b: toward(p, h0 + off - Math.PI / 2, AREA_HALF_M), depthM: AREA_DEPTH_M };
    if (!world.terrain.onLand(a.a) || !world.terrain.onLand(a.b) || !good(a)) continue;
    best = a;
    bd = d;
  }
  return best ?? (on && all(w0, (p) => clearOf(world, f, p)) ? w0 : null);
}

/** Does the road its trucks take there keep clear of the enemy? (Where it stands in his reach now: it leads out of that, not farther
 * in.) `on`: it is on that way already, and turns back for ground he holds, not for one of his that crosses the road for a moment. */
export function gunsWay(world: World, f: Faction, g: Pick<BattleGroup, 'centre'>, area: Area, on = false): boolean {
  const to = mid(area);
  if (inArea(g.centre, area)) return true;
  const r = world.nav(true, TOW.slopeDeg, true).pathByField(g.centre, to);
  if (!r.ok) return true; // (no road for a truck: they go by hand, and the way is judged by nobody)
  const d0 = enemyDistance(world, f.id, g.centre);
  const good = (p: V2): boolean => (on ? clearOf(world, f, p) : safe(world, f, p));
  let was = g.centre;
  let out = good(was);
  for (const q of r.points) {
    const n = Math.max(1, Math.ceil(dist(was, q) / GROUND.wayStepM));
    for (let i = 1; i <= n; i++) {
      const p = { x: was.x + ((q.x - was.x) * i) / n, z: was.z + ((q.z - was.z) * i) / n };
      if (good(p)) out = true;
      else if (out || enemyDistance(world, f.id, p) < d0 - GROUND.wayStepM) return false;
    }
    was = q;
  }
  return true;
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
    // (the post laid for a barrage of the player's stands until that is over; laid anew for the HQ's task at every look, the guns stood between the two)
    const his = b.missions.find((m) => t!.postFor === `player:${m.id}`);
    if (his && missionLive(his)) { /* kept */ }
    else if (us.length > 0 && g.task?.kind === 'support') layPost(world, f, b, t, g.task, us);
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
const SC_MENACE: Unit[] = [];
/** The nearest enemy we know of who has `p` in the range of his direct weapon. */
function menace(world: World, f: Faction, p: V2): Unit | null {
  let best: Unit | null = null;
  for (const e of world.spatial.queryOwners(p.x, p.z, FIRE.menaceM, hostileMask(world, f.id), SC_MENACE)) {
    if (e.hp <= 0 || !e.primary || isIndirect(e.primary) || e.routing || e.rail?.stage === 'aboard' || e.ridingTankId != null || dist(e.pos, p) > e.primary.range || !world.knows(f.id, e)) continue;
    if (!best || dist(e.pos, p) < dist(best.pos, p)) best = e;
  }
  return best;
}
const safe = (world: World, f: Faction, p: V2): boolean => clearOf(world, f, p) && !menace(world, f, p);

/** The middle of the ground battery `t` is to reach: what the group it supports holds or attacks. */
const aimOf = (world: World, t: Battery): V2 | null => { const s = t.supports === undefined ? undefined : groupById(world, t.supports)?.task; return s ? mid(s.area) : null; };
const reachesAim = (world: World, t: Battery, u: Unit): boolean => { const a = aimOf(world, t); return !!a && dist(u.pos, a) <= u.primary!.range * FIRE.reach && dist(u.pos, a) >= u.primary!.minRange; };
/** It has arrived where it stands: the supported ground in reach, somebody to shell, and no danger. (Not a gun whose place the player chose.) */
const serves = (world: World, f: Faction, t: Battery, u: Unit): boolean => reachesAim(world, t, u) && !groupOf(world, u)?.task?.byPlayer && workFrom(world, u, u.pos, FIRE.reach) && safe(world, f, u.pos);

/** An attack that has its go and is not over. */
const underWay = (g: BattleGroup): boolean => !!g.task && ATTACKS.has(g.task.kind) && g.task.go !== false && g.state !== 'done' && g.state !== 'spent' && g.state !== 'cut';

/**
 * A battery of the enemy that fires on the supported attack and that this one does not reach from its post: the nearest
 * place from which it does, straight toward it (or beside that), as far from the enemy as a post must be. Being heard is
 * enough to MOVE for it; to fire, somebody has to see it (observation.ts, the owner's rule). Null: none, or no such place.
 * Only for a battery none of whose guns has work where it stands: called away from its targets it walked for a minute and
 * was called back before it arrived.
 */
function forwardFor(world: World, f: Faction, b: FireBoard, t: Battery, sup: BattleGroup, us: readonly Unit[], from: V2 | null): { p: V2; at: V2 } | null {
  const range = us[0].primary!.range;
  const here = t.post ?? us[0].pos;
  if (us.some((u) => serves(world, f, t, u))) return null;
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

/** How far a gun crew sees at `p` through its optics (m): 0 on ground that is no height. */
const sightFrom = (world: World, id: string, p: V2, look: number): number => (look > 0 ? artilleryOpticsR(visionRules(world.data.rules), id, heightAdvantageAt(world, p.x, p.z, look)) : 0);

/** The place inside the task's area; kept until an event takes its reason away. */
function layPost(world: World, f: Faction, b: FireBoard, t: Battery, task: GroupTask, us: readonly Unit[]): void {
  const cur = missionOf(b, t.mission);
  const busy = !!cur && missionLive(cur);
  if (busy && cur.kind === 'player') return; // (it may have taken the battery out of its area: until that is over)
  const hit = t.post !== null && shelled(world, t, us);
  // (they have all arrived, wherever that is: no other place is looked for)
  if (t.post && !hit && us.every((u) => serves(world, f, t, u))) return;
  const off = (u: Unit): boolean => !!t.post && dist(u.pos, t.post) > FIRE.seatM * 2;
  /** Where the battery stands: its post, or where its guns are if none of them is there. */
  const c = { x: us.reduce((n, u) => n + u.pos.x, 0) / us.length, z: us.reduce((n, u) => n + u.pos.z, 0) / us.length };
  const stood = t.post && !us.every(off) ? t.post : c;
  const danger = hit || (!!t.post && !safe(world, f, t.post));
  // (short of its post and in danger itself: it goes on without looking for targets, if that leads away from him)
  for (const u of us) if (off(u) && !t.leaving?.includes(u.id)) { const e = menace(world, f, u.pos); if (e && dist(e.pos, t.post!) > dist(e.pos, u.pos) && !danger) (t.leaving ??= []).push(u.id); }
  if (busy && !danger) return;
  /** Those who leave without looking for targets: they stand in the danger. */
  const going = danger ? us.filter((u) => hit || !off(u) || menace(world, f, u.pos)).map((u) => u.id) : undefined;
  const w = us[0].primary!;
  const sup = t.supports === undefined ? undefined : groupById(world, t.supports)?.task;
  const aim = sup ? mid(sup.area) : task.at ?? toward(mid(task.area), task.facing, w.range * FIRE.reach);
  const inReach = (p: V2): boolean => dist(p, aim) <= w.range * FIRE.reach && dist(p, aim) >= w.minRange;
  const sound = (p: V2): boolean => inArea(p, task.area) && safe(world, f, p);
  const key = `${task.id}:${task.revision}`;
  const old = t.post;
  // (gone forward for an enemy battery: there it stays for this task, until the enemy comes near or it is shelled itself)
  const fwd = `${key}:forward`;
  const stays = !!old && !hit && t.postFor === fwd && safe(world, f, old);
  const on = t.supports === undefined ? undefined : groupById(world, t.supports);
  const p2 = on && underWay(on) ? forwardFor(world, f, b, t, on, us, hit ? old : null) : null;
  if (p2) {
    t.postFor = fwd;
    t.post = p2.p;
    t.facing = headingTo(p2.p, p2.at);
    t.movedAt = world.time;
    t.leaving = going;
    if (busy) endMission(world, cur, cur.fired > 0 ? 'done' : 'cancelled', 'shelled');
    return;
  }
  if (stays && on && underWay(on)) return;
  const same = t.postFor === key;
  // (the plan has laid its area anew for the same group: a post with an enemy in range is no worse for that)
  if (old && !hit && !same && t.postSup === t.supports && safe(world, f, old) && workFrom(world, us[0], old, FIRE.reach)) return;
  const good = !!old && same && sound(old) && inReach(old) && !hit;
  // (arrived and nobody known in reach, but one in reach of some other place of the area: only then does it look for that place)
  const span = (dist(task.area.a, task.area.b) + 2 * task.area.depthM) / w.range;
  const idle = good && us.some((u) => u.setup === 'set') && !workFrom(world, us[0], old, FIRE.reach) && workFrom(world, us[0], old, FIRE.reach + span);
  if (good && !idle) return;
  const { a, b: e } = task.area;
  let best: { p: V2; s: number; reach: number } | null = null;
  // (the ground in reach first, then a known enemy in reach; then the shortest trip, and what a gun crew sees from up there counts in metres as the trip does: a battery on a height finds its own targets)
  const optics = visionRules(world.data.rules).artillery.optics_m[us[0].def.id] ?? 0;
  for (const k of [0.5, 0.25, 0.75, 0, 1]) for (const d of [0, -0.6, 0.6]) {
    const at = toward({ x: a.x + (e.x - a.x) * k, z: a.z + (e.z - a.z) * k }, task.facing, d * task.area.depthM);
    for (const x of optics > 0 ? [at, bestObservationSpot(world, at, task.area.depthM / 2, optics)] : [at]) {
      const q = standsAt(world, f, { x: x.x, z: x.z }, null);
      if (!q || !inArea(q, task.area) || (hit && dist(q, stood) < TACTICS.displaceGunM) || (danger && menace(world, f, q))) continue;
      const reach = (inReach(q) ? 2 : 0) + (workFrom(world, us[0], q, FIRE.reach) ? 1 : 0);
      const s = dist(q, c) - sightFrom(world, us[0].def.id, q, optics);
      if (!best || reach > best.reach || (reach === best.reach && s < best.s)) best = { p: q, s, reach };
    }
  }
  if (idle && (best?.reach ?? 0) < 3) return;
  t.postFor = key;
  t.postSup = t.supports;
  t.facing = headingTo(best?.p ?? c, aim);
  if (!best || (old && sound(old) && best.reach < 2)) return; // (nowhere better in this area)
  t.post = best.p;
  t.movedAt = world.time;
  t.leaving = going;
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

/** Does somebody we know of hold the objective of `g` or stand beside its way? Nothing is prepared on a place nobody holds. */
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
  if (!stands(f, sup)) return;
  done[task.id] = 0;
  if (!defended(world, f, sup)) return;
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
  if (!f.alive || !FIRE_AB.on || world.time < fireBoard(f).stepAt) return;
  fireBoard(f).groupAt = 0;
  const b = stepFire(world, f, muster);
  b.stepAt = world.time + FIRE.stepS;
  const live = new Set(groupsOf(world, f.id).map((g) => g.task?.id));
  for (const k of Object.keys(b.prepared ?? {})) if (!live.has(Number(k))) delete b.prepared![Number(k)];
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
 *   firing   wait: the attack stands and the guns look at it within FIRE.stepS, or they have not opened yet
 *   over     go: they have opened, or have given up: nobody known there, nothing in sight or in range, no shells to spare
 * `firing` always ends: a mission whose guns get no round away for FIRE.liftS is over.
 */
export function preparationOf(world: World, id: number): 'none' | 'firing' | 'over' {
  const g = groupById(world, id);
  const f = g ? world.factions[g.owner] : undefined;
  const b = f?.command.fire;
  if (!g?.task || !f || !b) return 'none';
  const n = b.prepared?.[g.task.id];
  if (n === undefined) {
    const soon = stands(f, g) && FIRE_AB.on && FIRE_AB.preparation && hqFires(world, b) && !supplyBinds(f) && b.batteries.some((t) => t.supports === id && t.guns.length > 0) && defended(world, f, g);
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

const place = (to: V2): Proposal => ({ kind: 'place', by: 'groupFires.place', to, targetId: null, worth: 1, endsOn: ['arrived', 'targetSeen', 'taskChanged', 'shelled'], status: 'status.positioning' });

/**
 * What a howitzer of an artillery group wants to do now (unitAction.ts chooses and moves). Null: nothing of its own (not
 * such a gun, or its group is on the march). It picks the gun's target (combat.selectTarget: only what is seen).
 */
export function proposeGun(world: World, u: Unit): Proposal | null {
  if (!isGun(u) || !fit(u)) return null;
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
  if (m && missionLive(m) && m.guns.includes(u.id)) {
    if (u.fireOrder) u.targetId = null; else selectTarget(world, u, null);
    return { kind: 'fight', by: 'groupFires.mission', to: null, targetId: u.targetId, worth: 2, endsOn: ['jobDone', 'taskChanged', 'shelled'], status: set ? 'status.barrage' : 'status.settingUp' };
  }
  // (the player's barrage out of reach: fireMission.deal has laid a post from which this battery can fire it)
  // (a `fight` for the same reason as above: that place is not in the area of its task)
  const task = groupOf(world, u)?.task;
  if (away && b.missions.some((x) => x.state === 'waiting' && t.postFor === `player:${x.id}`) && onTheWay(world, t, u)) return { kind: 'fight', by: 'groupFires.player', to: seat, targetId: null, worth: 3, endsOn: ['arrived', 'blocked', 'taskChanged'], status: 'status.positioning' };
  // (an order of the player's comes before targets of opportunity: at a front there is always one. Where no way leads there, it fires)
  const his = task?.byPlayer ? unitTaskOf(world, u.id) : null;
  if (his && !inArea(u.pos, his.area) && (u.act6?.lost.length ?? 0) <= 2 && (!seat || onTheWay(world, t, u))) {
    const post = his.purpose === 'fireSupport' && seat !== null;
    return { kind: post ? 'place' : 'march', by: 'groupFires.ordered', to: post ? seat : null, targetId: null, worth: 2, endsOn: ['arrived', 'blocked', 'taskChanged'], status: 'status.positioning' };
  }
  // (on its truck, and the ground it is wanted for still out of reach: it drives on)
  if (away && u.mounted && t.supports !== undefined && !reachesAim(world, t, u)) return place(seat);
  selectTarget(world, u, null);
  if (u.targetId !== null) return { kind: 'fight', by: 'groupFires.target', to: null, targetId: u.targetId, worth: 1, endsOn: ['targetGone', 'taskChanged', 'shelled'], status: set ? 'status.firing' : 'status.settingUp' };
  const mineNow = unitTaskOf(world, u.id);
  if (mineNow && mineNow.purpose !== 'fireSupport') return null; // on the march
  if (away && !serves(world, world.factions[u.owner], t, u)) return place(seat);
  // (no post, as in a reserve: it is not there before it stands in the area of its task; place.area takes it in)
  if (!seat && mineNow && !inArea(u.pos, mineNow.area)) return null;
  return { kind: 'idle', by: 'groupFires.wait', to: null, targetId: null, worth: 1, endsOn: ['targetSeen', 'taskChanged', 'shelled'], status: set ? 'status.covering' : 'status.settingUp' };
}
