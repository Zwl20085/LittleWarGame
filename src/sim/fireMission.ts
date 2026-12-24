import { levelNum } from './orderPriority';
import { steadyWorth } from './artilleryAim';
import { hasIndirectSolution, selectTarget } from './combat';
import { DISPERSION, TERRAIN_COMBAT } from './config';
import { countFire, createFireBoard, aimPoints, FIRE, FIRE_AB, FIRE_COUNT, FIRE_LAB, missionLive, type Battery, type FireBoard, type FireFail, type FireKind, type FireMission, type FireOrder, type FireShape } from './fireTable';
import { counterSize, layCounter, stepFixes } from './fireCounter';
import { enemyDistance } from './frontai';
import { COMMAND6_AB } from './groups/contracts';
import { eyesNeeded, knowledgeOf } from './observation';
import { moveTo, stop } from './movement';
import type { Sector } from './sectors';
import { shifted } from './sectorContact';
import { hostileMask } from './spatial';
import { traceGrade } from './supplyField';
import { SUPPLY_ECON } from './supplyTable';
import { TACTICS } from './tacticsTable';
import { openTask, setTask, taskOver, type Task } from './tasks';
import { Ground } from './terrain';
import { TOW } from './tow';
import type { Faction, Unit } from './types';
import { onRelease, ownedBy, transfer } from './unitIntent';
import { dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage E step 5: THE HQ ARTILLERY GROUP and its fire missions (docs/STAGE_E_SPEC.md 5.2-5.5, table fireTable.ts).
 *
 * The group is a share of the side's howitzers, held by a standing task of kind `fire` through the one door
 * (unitIntent.transfer, owner `fire`: above sector, reserve and works, below an axis, the home guard and the player).
 * It stands in one or two batteries behind the most important sectors. A FIRE MISSION is fire at a PLACE: a shape, so
 * many rounds a gun, a kind with a priority. A battery has one mission at a time; a gun with one is told its next aim
 * point (`Unit.fireOrder`), which combat.updateWeapons takes before any target; without one the gun picks targets as
 * every howitzer does. The player's barrage and the HQ's own missions (firePlan.ts) go through the same `openMission`.
 */
const boardOfUnit = new WeakMap<Unit, FireBoard>();
onRelease('fire', (u: Unit) => {
  u.fireOrder = undefined;
  const b = boardOfUnit.get(u);
  if (!b) return;
  boardOfUnit.delete(u);
  for (const t of b.batteries) if (t.guns.includes(u.id)) t.guns = t.guns.filter((id) => id !== u.id);
});

/** The gun reports to board `b` (groups/groupFires.ts). */
export const enlist = (u: Unit, b: FireBoard): void => { boardOfUnit.set(u, b); };
/** Is the gun the board's to order: a member of an artillery group, or (old structure) held by the fire task. */
const ours = (b: FireBoard, u: Unit): boolean => (COMMAND6_AB.on ? !u.manual && boardOfUnit.get(u) === b : ownedBy(u, 'fire', b.taskId));

export const fireBoard = (f: Faction): FireBoard => (f.command.fire ??= createFireBoard(f.id));
export const missionOf = (b: FireBoard, id: number | null): FireMission | undefined => (id === null ? undefined : b.missions.find((m) => m.id === id));
const alive = (world: World, ids: readonly number[]): Unit[] => ids.map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u);
export const shellsOf = (u: Unit): number => (u.primary && u.primary.ammoCost > 0 ? Math.floor(u.ammo / u.primary.ammoCost + 1e-6) : 0);
export const centreOf = (s: FireShape): V2 => ({ x: (s.a.x + s.b.x) / 2, z: (s.a.z + s.b.z) / 2 });

// ---------------------------------------------------------------- what a place allows

const SC_SEE: Unit[] = [];
/** Does an own unit see the ground at `p` (its vision, a clear line)? */
export function placeSeen(world: World, f: number, p: V2): boolean {
  if (FIRE_LAB.eyes) return true;
  const y = world.terrain.heightAt(p.x, p.z) + 1;
  for (const o of world.spatial.query(p.x, p.z, 220, SC_SEE)) {
    if (o.hp > 0 && o.owner === f && !o.routing && dist(o.pos, p) <= o.def.vision && world.terrain.los(o.pos.x, o.y + 1.7, o.pos.z, p.x, y, p.z)) return true;
  }
  return false;
}
function placeSpotted(world: World, f: number, p: V2): boolean {
  const y = world.terrain.heightAt(p.x, p.z) + 1;
  for (const o of world.spatial.query(p.x, p.z, DISPERSION.reconRange, SC_SEE)) {
    if (o.hp > 0 && o.owner === f && (o.def.id === 'commander' || o.def.id === 'recon') && o.moraleState === 'normal' && !o.routing && world.terrain.los(o.pos.x, o.y + 1.7, o.pos.z, p.x, y, p.z)) return true;
  }
  return false;
}

/** Scatter (m) of a gun's round `n` (0 = its first) at a place `range` away. */
export function placeSigma(range: number, seen: boolean, spotted: boolean, n: number): number {
  const base = DISPERSION.howitzer_shell.base + DISPERSION.howitzer_shell.perRange * range;
  if (!seen) return base * FIRE.mapSigma;
  return base * FIRE.repeatSigma[Math.min(n, FIRE.repeatSigma.length - 1)] * (spotted ? DISPERSION.reconMul : 1);
}

const SC_WORTH: Unit[] = [];
/** Enemy foot known to side `f` within `r` of `p`, as targets for shells: standing 1, moving ARTY_AIM.movingWorth, broken or withdrawing 0. */
export function worthNear(world: World, f: number, p: V2, r: number): number {
  let n = 0;
  for (const o of world.spatial.queryOwners(p.x, p.z, r * 1.5, hostileMask(world, f), SC_WORTH)) {
    if (o.hp <= 0 || o.def.kind === 'vehicle') continue;
    const k = steadyWorth(o);
    const at = k > 0 ? placeOf(world, f, o) : null;
    if (at && dist(at, p) <= r) n += k;
  }
  return n;
}

/** Metres to be kept from own troops (howitzerSafeM + the 95 % ring of the scatter). */
export const safeM = (sigma: number): number => TACTICS.howitzerSafeM + DISPERSION.ninetyFiveFactor * sigma;
const friendMask = (world: World, f: number): number => ((1 << world.factions.length) - 1) & ~hostileMask(world, f);
const counts = (o: Unit): boolean => o.hp > 0 && o.rail?.stage !== 'aboard';
export const friendWithin = (world: World, f: number, p: V2, r: number): Unit | null => world.spatial.findOwner(p.x, p.z, r, friendMask(world, f), counts);

/** Move the shape away from own troops until every aim point is safe; null: not within FIRE.shiftM. */
export function clearOfOwn(world: World, f: number, s: FireShape, r: number): FireShape | null {
  let cur = s;
  for (let moved = 0; moved <= FIRE.shiftM; moved += FIRE.shiftStepM) {
    let ax = 0;
    let az = 0;
    let bad = false;
    for (const p of aimPoints(cur)) {
      const o = friendWithin(world, f, p, r);
      if (!o) continue;
      bad = true;
      const d = dist(o.pos, p) || 1;
      ax += (p.x - o.pos.x) / d;
      az += (p.z - o.pos.z) / d;
    }
    if (!bad) return cur;
    const l = Math.hypot(ax, az);
    if (l < 1e-6) return null;
    const mv = (p: V2): V2 => ({ x: p.x + (ax / l) * FIRE.shiftStepM, z: p.z + (az / l) * FIRE.shiftStepM });
    cur = { a: mv(cur.a), b: mv(cur.b), halfW: cur.halfW };
  }
  return null;
}

// ---------------------------------------------------------------- the group

/** A howitzer the group may have. */
const eligible = (u: Unit): boolean => u.def.id === 'howitzer' && u.hp > 0 && !u.fixed && !u.routing && !u.manual && !u.spearhead && u.opRole === 'line' && u.fortId === null && !u.rail && u.behavior !== 'evacuate';

/** Guns in the group of a side with `n` howitzers; `asked`: the player has a mission, so a small one will do. With FIRE_AB.hq off there is a group only then. */
export function groupSize(n: number, asked: boolean): number {
  const g = Math.min(FIRE.groupMax, Math.round(n * FIRE.share));
  if (g >= FIRE.groupMin) return g;
  return asked ? Math.min(n, FIRE.playerGuns) : 0;
}

const playersNow = (world: World, b: FireBoard): boolean => world.time < b.playerUntil || b.missions.some((m) => m.kind === 'player' && missionLive(m));
/** May the HQ open missions of its own now? */
export const hqFires = (world: World, b: FireBoard): boolean => hqSide(b) && !playersNow(world, b);
const hqSide = (b: FireBoard): boolean => (FIRE_AB.hq || COMMAND6_AB.on) && b.auto && (FIRE_LAB.sides & (1 << b.side)) !== 0;

const middle = (us: readonly Unit[]): V2 => ({ x: us.reduce((a, u) => a + u.pos.x, 0) / us.length, z: us.reduce((a, u) => a + u.pos.z, 0) / us.length });

/** Make the group up, deal its guns to the batteries, lay their posts. */
function formGroup(world: World, f: Faction, b: FireBoard): void {
  const pool = world.unitsOf(f.id).filter((u) => eligible(u) && (!u.intent || u.intent.owner === 'sector' || u.intent.owner === 'reserve' || u.intent.owner === 'fire'));
  const asked = playersNow(world, b);
  const hq = hqSide(b);
  let want = hq || asked ? groupSize(pool.length, asked) : 0;
  const line = (): Battery[] => b.batteries.filter((t) => !t.counter);
  const count = (ts: readonly Battery[]): number => ts.reduce((n, t) => n + t.guns.length, 0);
  const drop = (t: Battery): void => { for (const u of alive(world, t.guns)) transfer(u, null, 'group'); };
  for (const t of b.batteries) {
    for (const u of alive(world, t.guns)) if (!eligible(u) && ownedBy(u, 'fire')) transfer(u, null, 'unfit');
    t.guns = t.guns.filter((id) => { const u = world.unitAlive(id); return !!u && ownedBy(u, 'fire', b.taskId); });
  }
  // (one gun over the share stays: the group does not breathe with every loss)
  if (want > 0 && count(line()) === want + 1) want = count(line());
  if (want === 0) {
    for (const t of b.batteries) drop(t);
    b.batteries = [];
    return;
  }
  if (!f.command.tasks.list.some((t) => t.id === b.taskId)) {
    const t = openTask(f.command.tasks, { kind: 'fire', target: 'fire:group', pos: null, value: 0, need: want, owner: 'hq' }, world.time);
    setTask(t, 'active');
    b.taskId = t.id;
  }
  const add = (counter: boolean): Battery => { const t: Battery = { id: b.seq++, guns: [], post: null, facing: 0, movedAt: -1e9, mission: null, quietAt: world.time, ...(counter ? { counter } : {}) }; b.batteries.push(t); return t; };
  const nBat = want >= FIRE.twoFrom || (line().length === 2 && want >= FIRE.twoFrom - 1) ? 2 : 1;
  while (line().length < nBat) add(false);
  while (line().length > nBat) {
    const t = line().pop()!;
    b.batteries.splice(b.batteries.indexOf(t), 1);
    const m = missionOf(b, t.mission);
    if (m) endMission(world, m, 'cancelled', 'group');
    line()[0].guns.push(...t.guns);
  }
  const per = Math.ceil(want / nBat);
  for (const t of line()) while (t.guns.length > per) {
    const u = world.unitAlive(t.guns[t.guns.length - 1]);
    if (u) transfer(u, null, 'group'); else t.guns.pop();
  }
  const mine = new Set(b.batteries.flatMap((t) => t.guns));
  const free = pool.filter((u) => !mine.has(u.id));
  const call = (t: Battery, near: V2): void => {
    free.sort((p, q) => dist(p.pos, near) - dist(q.pos, near) || p.id - q.id);
    const u = free.shift()!;
    if (!transfer(u, { owner: 'fire', missionId: b.taskId, goal: { ...u.pos }, successM: FIRE.seatM, stance: 'hold', mayHalt: 'free' }, 'fire')) return;
    boardOfUnit.set(u, b);
    t.guns.push(u.id);
  };
  // The forward battery first (fireCounter.ts): it is the rarer job.
  const wantC = hq && FIRE_AB.counterBattery ? counterSize(pool.length) : 0;
  let c = b.batteries.find((t) => t.counter);
  if (c && wantC === 0) { drop(c); b.batteries.splice(b.batteries.indexOf(c), 1); c = undefined; }
  if (!c && wantC > 0) c = add(true);
  if (c) for (let k = 0; c.guns.length < wantC && free.length > 0 && k < wantC * 2; k++) call(c, c.post ?? (c.guns.length > 0 ? middle(alive(world, c.guns)) : mainPlace(f) ?? free[0].pos));
  for (let k = 0; count(line()) < want && free.length > 0 && k < want * 2; k++) {
    const t = line().sort((p, q) => p.guns.length - q.guns.length || p.id - q.id)[0];
    if (t.guns.length >= per) break;
    call(t, t.post ?? (t.guns.length > 0 ? middle(alive(world, t.guns)) : mainPlace(f) ?? free[0].pos));
  }
  const task = f.command.tasks.list.find((t) => t.id === b.taskId);
  if (task) { task.need = want + wantC; task.assigned = count(b.batteries); }
  layPosts(world, f, b);
  if (c) { const us = alive(world, c.guns); if (us.length > 0) layCounter(world, f, b, c, us); }
}

/** Is `t` a main effort of the HQ (an axis, or the first arm of a pincer): not the player's, not a holding, standing, relief or follow-up party. */
export function mainEffort(f: Faction, t: Task): boolean {
  if (t.kind !== 'axis' || t.manual !== false || taskOver(t) || (t.mission ?? 'axis') !== 'axis' || t.holding || t.pin || t.screen || t.ring || t.reopen || t.exploit) return false;
  if (t.shoulderOf !== undefined || t.pocketId !== undefined || t.reliefOf !== undefined || !t.axis || t.axis.length < 2) return false;
  const op = f.command.sectors?.ops.find((o) => o.arms.includes(t.id));
  return !op || op.arms[0] === t.id;
}

const sectorsOf = (f: Faction): Sector[] => f.command.sectors?.list ?? [];
/** The largest main effort of ours, and what its fires must reach: the ground entryM before its tail. */
const biggest = (f: Faction): Task | undefined => f.command.tasks.list.filter((x) => mainEffort(f, x)).sort((p, q) => (q.force?.length ?? 0) - (p.force?.length ?? 0) || p.id - q.id)[0];
function entryOf(f: Faction): V2 | null {
  const a = biggest(f)?.axis;
  if (!a) return null;
  const k = Math.min(1, FIRE.entryM / Math.max(1, dist(a[0], a[1])));
  return { x: a[0].x + (a[1].x - a[0].x) * k, z: a[0].z + (a[1].z - a[0].z) * k };
}

/** The sectors that matter most: the one a main effort of ours goes out from (its preparation must reach), the operation planner's main sector, then by the threat, then by the enemy opposite. */
function bySector(f: Faction): Sector[] {
  const t = biggest(f);
  const out = t ? [...sectorsOf(f)].sort((p, q) => dist(p.standMid, t.axis![0]) - dist(q.standMid, t.axis![0]) || p.id - q.id)[0]?.id : undefined;
  const main = out ?? f.command.sectors?.mainSector;
  return [...sectorsOf(f)].sort((p, q) => Number(q.id === main) - Number(p.id === main) || q.threat - p.threat || q.enemy - p.enemy || p.id - q.id);
}
const mainPlace = (f: Faction): V2 | null => bySector(f)[0]?.standMid ?? null;

const nearRoad = (world: World, p: V2): boolean => {
  for (let r = 0; r <= FIRE.roadM; r += 20) for (let k = 0; k < (r === 0 ? 1 : 8); k++) {
    const x = p.x + Math.cos((k * Math.PI) / 4) * r;
    const z = p.z + Math.sin((k * Math.PI) / 4) * r;
    if (world.terrain.inBounds(x, z) && world.terrain.groundAt(x, z) === Ground.Road) return true;
  }
  return false;
};
/** Ground a battery can stand on: a truck's, well inside our own, fed. */
export function standsAt(world: World, f: Faction, p: V2, other: V2 | null, enemyM: number = FIRE.enemyM): V2 | null {
  if (!world.terrain.inBounds(p.x, p.z)) return null;
  const q = world.nav(true, TOW.slopeDeg, true).nearestPassable(p, 40);
  if (!q || (other && dist(q, other) < FIRE.apartM) || enemyDistance(world, f.id, q) < enemyM || traceGrade(world, f.id, q) === 2) return null;
  return q;
}

function postBehind(world: World, f: Faction, s: Sector, other: V2 | null, from: V2): V2 | null {
  let best: V2 | null = null;
  let bs = Infinity;
  for (const back of FIRE.backM) for (const side of FIRE.sideM) {
    const m = shifted(s, s.standMid, -back);
    const q = standsAt(world, f, { x: m.x - Math.sin(s.facing) * side, z: m.z + Math.cos(s.facing) * side }, other);
    if (!q) continue;
    const score = Math.abs(back - 260) + Math.abs(side) * 0.5 + dist(q, from) * 0.1 + (nearRoad(world, q) ? 0 : 60);
    if (score < bs) { bs = score; best = q; }
  }
  return best;
}

const moving = (world: World, t: Battery): boolean => !!t.post && alive(world, t.guns).some((u) => u.intent && dist(u.pos, u.intent.goal) > FIRE.seatM * 2);

function layPosts(world: World, f: Faction, b: FireBoard): void {
  const order = bySector(f);
  const line = b.batteries.filter((t) => !t.counter);
  line.forEach((t, i) => {
    const us = alive(world, t.guns);
    if (us.length === 0) return;
    const at = t.post ?? middle(us);
    const first = order[0];
    const s = i === 0 ? first : order.find((x) => x !== first && (x.threat > 0 || x.enemy > 0) && dist(x.standMid, first.standMid) > FIRE.apartM) ?? first;
    const range = us[0].primary!.range;
    let aimOf: V2 | null = null;
    if (s) {
      const entry = i === 0 && threatLevel(f) < 2 ? entryOf(f) : null; // (under attack it stays with the defence)
      // (for a large attack that is still gathering it leaves targets of its own: FIRE.prepForce)
      const eff = entry && FIRE_AB.preparation ? biggest(f) : undefined;
      const big = !!eff && eff.state === 'forming' && (eff.force?.length ?? 0) >= FIRE.prepForce;
      const overrun = enemyDistance(world, f.id, at) < FIRE.enemyM * 0.6;
      const target = entry ?? shifted(s, s.standMid, 150);
      // (a gun is moved for a target the battery's place reaches; until the battery may move, each stays where it is)
      aimOf = target;
      const d = dist(at, target);
      const due = !t.post || (overrun && world.time - t.movedAt >= FIRE.groupS * 4) || (world.time - t.movedAt >= FIRE.moveS && (d > range * FIRE.reach || d < us[0].primary!.minRange) && (big || world.time - t.quietAt >= FIRE.quietS) && !missionOf(b, t.mission) && !line.some((o) => o !== t && moving(world, o)));
      if (due) {
        const other = line.find((o) => o !== t)?.post ?? null;
        // (a new battery is its guns where they stand: it moves for a task, not to form up)
        const p = (!t.post && !overrun ? standsAt(world, f, at, other) : null) ?? postBehind(world, f, s, other, at);
        if (p) { t.movedAt = t.post ? world.time : world.time - FIRE.moveS; t.post = p; }
      }
      t.facing = headingTo(t.post ?? at, target);
    }
    seat(world, f, t, us, aimOf);
  });
}

/** A gun that reaches `aim` from sound ground stays where it is: a battery is guns that fire together, not a parade. The others stand round its post, gunGapM apart across its facing. */
function seat(world: World, f: Faction, t: Battery, us: readonly Unit[], aim: V2 | null): void {
  if (!t.post) return;
  us.forEach((u, i) => {
    if (!u.intent) return;
    const off = (i - (us.length - 1) / 2) * FIRE.gunGapM;
    const want = { x: t.post!.x - Math.sin(t.facing) * off, z: t.post!.z + Math.cos(t.facing) * off };
    u.intent.facing = t.facing;
    const g = u.intent.goal;
    const w = u.primary!;
    if (enemyDistance(world, f.id, g) >= FIRE.enemyM * 0.6) {
      if (world.time - t.movedAt > FIRE.groupS) return; // seats are dealt when the battery moves
      const own = aim ? dist(g, aim) : 0;
      const post = aim ? dist(t.post!, aim) : 0;
      if (own <= w.range * FIRE.reach && own >= w.minRange) return;
      if (post > w.range * FIRE.reach || post < w.minRange) return; // the battery's place is no better yet
    }
    // (a seat holds until the post moves: the gun may have changed place by itself, fireGun)
    if (dist(u.intent.goal, want) <= FIRE.scootM + FIRE.gunGapM * 2) return;
    u.intent.goal = world.navFor(u).nearestPassable(want, 40) ?? { ...t.post! };
  });
}

// ---------------------------------------------------------------- missions

export interface MissionSpec { readonly kind: FireKind; readonly shape: FireShape; readonly spots?: V2[]; readonly rounds?: number; readonly ref?: number; readonly maxS?: number; readonly forGroup?: number }

const finite = (p: V2 | undefined): boolean => !!p && Number.isFinite(p.x) && Number.isFinite(p.z);

/** Every aim point of a mission. */
const pointsOf = (m: Pick<FireMission, 'shape' | 'spots'>): V2[] => m.spots ?? aimPoints(m.shape);

/** Can gun `u` lay on `p` from where it stands? */
export const reaches = (world: World, u: Unit, p: V2): boolean => {
  const w = u.primary!;
  const d = dist(u.pos, p);
  return d <= w.range && d >= w.minRange && hasIndirectSolution(world, u, w, p);
};

/**
 * Put a fire mission on the board: the player's barrage and the HQ's own alike. Refused with a reason when it cannot be
 * fired (no gun, no shell, own troops too near, no way to bring a battery into range); the shape may have been moved
 * up to FIRE.shiftM away from own troops.
 */
export function openMission(world: World, f: Faction, spec: MissionSpec): { ok: true; mission: FireMission } | { ok: false; reason: FireFail } {
  const no = (reason: FireFail): { ok: false; reason: FireFail } => { countFire(FIRE_COUNT.refused, `${spec.kind}:${reason}`); return { ok: false, reason }; };
  if (!FIRE_AB.on) return no('FIRE_OFF');
  const row = FIRE.kinds[spec.kind];
  const { a, b: e, halfW } = spec.shape;
  const per = spec.rounds ?? row.rounds;
  if (!finite(a) || !finite(e) || !Number.isFinite(halfW) || halfW < 0 || halfW > FIRE.maxHalfM || dist(a, e) > FIRE.maxLineM || !Number.isInteger(per) || per < 1 || per > FIRE.maxRounds) return no('BAD_VALUE');
  if (!world.terrain.inBounds(a.x, a.z) || !world.terrain.inBounds(e.x, e.z)) return no('OUT_OF_BOUNDS');
  const b = fireBoard(f);
  const player = spec.kind === 'player';
  const c = spec.spots?.[0] ?? centreOf(spec.shape);
  let guns = b.batteries.filter((t) => spec.forGroup === undefined || t.supports === spec.forGroup).flatMap((t) => alive(world, t.guns));
  if (guns.length === 0 && player) guns = world.unitsOf(f.id).filter((u) => eligible(u) && (!u.intent || u.intent.owner === 'sector' || u.intent.owner === 'reserve'));
  if (guns.length === 0) return no('NO_GUNS');
  if (!guns.some((u) => shellsOf(u) > 0)) return no('NO_AMMO');
  const seen = placeSeen(world, f.id, c);
  const near = guns.reduce((d, u) => Math.min(d, dist(u.pos, c)), Infinity);
  if (!player && !seen && eyesNeeded()) return no('UNSEEN');
  let shape = spec.shape;
  if (!spec.spots) {
    const clear = clearOfOwn(world, f.id, shape, safeM(placeSigma(Math.min(near, guns[0].primary!.range), seen, false, 0)));
    if (!clear) return no('TOO_CLOSE');
    shape = clear;
  }
  const inReach = guns.some((u) => reaches(world, u, c));
  if (!inReach && (!player || !postFor(world, f, c, middle(guns), guns[0].primary!.range))) return no('OUT_OF_RANGE');
  const m: FireMission = {
    id: b.seq++, kind: spec.kind, shape: { a: { ...shape.a }, b: { ...shape.b }, halfW }, spots: spec.spots, perGun: per, rounds: 0, fired: 0, openedAt: world.time, notBefore: world.time,
    until: world.time + (spec.maxS ?? row.maxS), state: 'waiting', reason: '', guns: [], observed: seen, lastShotAt: -1e9, endedAt: 0, unsafeSince: 0, ref: spec.ref, forGroup: spec.forGroup,
  };
  b.missions.push(m);
  countFire(FIRE_COUNT.opened, m.kind);
  if (player) { b.playerUntil = world.time + FIRE.playerS; b.groupAt = 0; }
  b.stepAt = Math.min(b.stepAt, world.time);
  return { ok: true, mission: m };
}

/** A post from which `target` is in range: on the line back to where the guns are, else back to the capital. */
function postFor(world: World, f: Faction, target: V2, from: V2, range: number): V2 | null {
  for (const home of [from, world.hqPos(f.id)]) {
    const h = headingTo(target, home);
    for (const k of [0.8, 0.65, 0.5]) for (const da of [0, 0.35, -0.35]) {
      const q = standsAt(world, f, { x: target.x + Math.cos(h + da) * range * k, z: target.z + Math.sin(h + da) * range * k }, null);
      if (q) return q;
    }
  }
  return null;
}

export function endMission(world: World, m: FireMission, state: 'done' | 'cancelled', reason: string): void {
  if (!missionLive(m)) return;
  m.state = state;
  m.reason = reason;
  m.endedAt = world.time;
  for (const u of alive(world, m.guns)) if (u.fireOrder?.missionId === m.id) u.fireOrder = undefined;
}

export function cancelMission(world: World, f: Faction, id: number): boolean {
  const m = f.command.fire?.missions.find((x) => x.id === id);
  if (!m || !missionLive(m)) return false;
  endMission(world, m, 'cancelled', 'cancelled');
  if (m.kind === 'player') f.command.fire!.playerUntil = world.time + FIRE.playerS;
  return true;
}

/** Level of the worst confirmed threat (a preparation gives way to a defensive mission only at 3). */
const threatLevel = (f: Faction): number => (f.command.defence?.threats ?? []).reduce((n, t) => (t.confirmedAt > 0 ? Math.max(n, t.level) : n), 0);

/** May a mission of `kind` take the battery that fires `cur`? By priority; but below threat level 3 a preparation keeps its battery, and takes one from a defensive mission nobody sees fall. */
export function mayTake(f: Faction, kind: FireKind, cur: FireMission): boolean {
  // (6.0 battle groups: during our attack the batteries that fire on it come before his line; the player's own mission before both)
  if (f.command.fire?.counterFirst && kind !== 'player' && cur.kind !== 'player' && (kind === 'counterBattery') !== (cur.kind === 'counterBattery')) return kind === 'counterBattery';
  if (kind === 'defensive' && cur.kind === 'preparation') return threatLevel(f) >= 3;
  if (kind === 'preparation' && cur.kind === 'defensive') return !cur.observed && threatLevel(f) < 3;
  return FIRE.kinds[cur.kind].priority < FIRE.kinds[kind].priority;
}

/** Waiting missions get a battery: the best kind first; a battery that is free, or busy with a lower kind. */
function deal(world: World, f: Faction, b: FireBoard): void {
  const wait = b.missions.filter((m) => m.state === 'waiting' && m.guns.length === 0 && world.time >= m.notBefore)
    .sort((p, q) => FIRE.kinds[q.kind].priority - FIRE.kinds[p.kind].priority || levelNum(q.level) - levelNum(p.level) || p.id - q.id); // (orderPriority.ts: kind, then level, then the older)
  for (const m of wait) {
    const row = FIRE.kinds[m.kind];
    const c = m.spots?.[0] ?? centreOf(m.shape);
    let best: { t: Battery; us: Unit[] } | null = null;
    let bs = -Infinity;
    for (const t of b.batteries) {
      if (t.counter && m.kind !== 'counterBattery' && m.kind !== 'player') continue; // the forward battery has one job
      if (m.forGroup !== undefined && t.supports !== m.forGroup) continue;
      const cur = missionOf(b, t.mission);
      if (cur && missionLive(cur)) {
        if (!mayTake(f, m.kind, cur)) continue;
      }
      const us = alive(world, t.guns).filter((u) => shellsOf(u) >= (row.reserve > 0 ? row.reserve + 1 : 1) && reaches(world, u, c));
      if (us.length === 0 || (m.kind !== 'counterBattery' && us.length * 2 < t.guns.length)) continue; // (a battery that fires at us is answered by whichever guns reach it)
      const score = us.length - (cur ? 2 : 0) - dist(t.post ?? us[0].pos, c) / 1000;
      if (score > bs) { bs = score; best = { t, us }; }
    }
    if (best) {
      const cur = missionOf(b, best.t.mission);
      if (cur) endMission(world, cur, 'cancelled', 'higher');
      best.t.mission = m.id;
      m.guns = best.us.map((u) => u.id);
      m.rounds = m.perGun * m.guns.length;
      m.state = 'firing';
      continue;
    }
    // The player's mission out of reach: a battery goes where it can fire it (the order waits until `until`).
    if (m.kind !== 'player') continue;
    const t = [...b.batteries].filter((x) => { const cur = missionOf(b, x.mission); return !cur || !missionLive(cur) || cur.kind !== 'player'; }).sort((p, q) => dist(p.post ?? c, c) - dist(q.post ?? c, c) || p.id - q.id)[0];
    const us = t ? alive(world, t.guns) : [];
    if (!t || us.length === 0 || us.every((u) => shellsOf(u) === 0)) continue;
    const range = us[0].primary!.range;
    if (t.post && dist(t.post, c) <= range * FIRE.reach && dist(t.post, c) >= us[0].primary!.minRange) continue; // on its way, or no arc from there yet
    const p = postFor(world, f, c, middle(us), range);
    if (!p) { endMission(world, m, 'cancelled', 'OUT_OF_RANGE'); continue; }
    t.post = p;
    t.movedAt = world.time;
    t.facing = headingTo(p, c);
    seat(world, f, t, us, c);
  }
}

/** The next aim point of gun `u`, number `i` of the mission: its turn in the shape, the next safe one when own troops have come near. */
function orderFor(world: World, f: Faction, m: FireMission, u: Unit, i: number, pts: readonly V2[], seenAt: (p: V2) => boolean, spotted: boolean): FireOrder | undefined {
  const w = u.primary!;
  // (no word to a gun on its truck, hitching, walking or not set up)
  if (u.mounted || u.moving || u.setup !== 'set' || world.time < u.mountUntil) return undefined;
  const shots = shotsOf.get(u)?.id === m.id ? shotsOf.get(u)! : { id: m.id, n: 0, at: -1e9 };
  if (shots.n >= m.perGun) return undefined;
  for (let k = 0; k < pts.length; k++) {
    const p = pts[(shots.n * m.guns.length + i + k) % pts.length];
    const d = dist(u.pos, p);
    if (d > w.range || d < w.minRange || (m.kind !== 'player' && bridgeOnOwnRoute(world, f, p))) continue;
    if (m.kind === 'defensive' && worthNear(world, f.id, p, FIRE.pointM) < FIRE.pointWorth) continue;
    const seen = seenAt(p);
    if (!seen && m.kind !== 'player' && eyesNeeded()) continue; // (nobody sees it now: no round)
    const high = seen && placeHigh(world, f.id, p);
    const sigma = placeSigma(d, seen, seen && spotted, m.kind === 'rolling' ? 0 : shots.n) * (high ? TERRAIN_COMBAT.highObserverSigmaMul : 1);
    if (friendWithin(world, f.id, p, safeM(sigma)) || !hasIndirectSolution(world, u, w, p)) continue;
    return { missionId: m.id, at: p, sigma, notBefore: shots.at + FIRE.kinds[m.kind].everyS };
  }
  return undefined;
}
/** Is `p` on the way of an attack of ours that is planned or under way (owner default 7: its bridges are left standing)? */
export const onOwnRoute = (f: Faction, p: V2): boolean =>
  f.command.tasks.list.some((t) => !taskOver(t) && (nearLine(p, t.kind === 'axis' ? t.axis ?? [] : [], FIRE.routeKeepM) || nearLine(p, t.route ?? [], FIRE.routeKeepM)));
/** Would a round at `p` fall by a bridge that lies on a way of our own? */
export function bridgeOnOwnRoute(world: World, f: Faction, p: V2): boolean {
  for (const b of world.terrain.bridges) {
    if (b.gone || dist(p, b) > b.length / 2 + FIRE.bridgeM) continue;
    const dx = (Math.cos(b.angle) * b.length) / 2;
    const dz = (Math.sin(b.angle) * b.length) / 2;
    if (nearLine(p, [{ x: b.x - dx, z: b.z - dz }, { x: b.x + dx, z: b.z + dz }], FIRE.bridgeM) && onOwnRoute(f, b)) return true;
  }
  return false;
}
const nearLine = (p: V2, line: readonly V2[], r: number): boolean => {
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const dx = line[i].x - a.x;
    const dz = line[i].z - a.z;
    const k = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / Math.max(1e-6, dx * dx + dz * dz)));
    if (Math.hypot(p.x - a.x - dx * k, p.z - a.z - dz * k) <= r) return true;
  }
  return false;
};

/** Where side `f` may lay a mission on enemy `u`: where it is when seen, where it was when remembered (observation.ts), else nowhere. */
export function placeOf(world: World, f: number, u: Unit): V2 | null {
  const k = knowledgeOf(world, f, u);
  return k.quality === 'none' ? null : k.pos;
}

const shotsOf = new WeakMap<Unit, { id: number; n: number; at: number }>();
function placeHigh(world: World, f: number, p: V2): boolean {
  const y = world.terrain.heightAt(p.x, p.z);
  for (const o of world.spatial.query(p.x, p.z, 170, SC_SEE)) if (o.hp > 0 && o.owner === f && !o.routing && o.y - y >= TERRAIN_COMBAT.highGroundM && dist(o.pos, p) <= o.def.vision && world.terrain.los(o.pos.x, o.y + 1.7, o.pos.z, p.x, y + 1, p.z)) return true;
  return false;
}

function stepMissions(world: World, f: Faction, b: FireBoard): void {
  const now = world.time;
  for (const m of b.missions) {
    if (!missionLive(m)) continue;
    if (now >= m.until) { endMission(world, m, m.fired > 0 ? 'done' : 'cancelled', m.fired > 0 ? 'time' : 'NO_GUNS'); continue; }
    if (m.state !== 'firing') continue;
    const us = alive(world, m.guns).filter((u) => ours(b, u));
    m.guns = us.map((u) => u.id);
    if (us.length === 0) { endMission(world, m, 'cancelled', 'NO_GUNS'); continue; }
    if (us.every((u) => (shotsOf.get(u)?.id === m.id ? shotsOf.get(u)!.n : 0) >= m.perGun)) { endMission(world, m, 'done', ''); continue; }
    const reserve = m.kind === 'rolling' || m.kind === 'interdiction' ? FIRE.kinds[m.kind].reserve : 0;
    if (us.every((u) => shellsOf(u) <= reserve)) { endMission(world, m, m.fired > 0 ? 'done' : 'cancelled', 'NO_AMMO'); continue; }
    const pts = pointsOf(m);
    const c = m.spots?.[0] ?? centreOf(m.shape);
    m.observed = placeSeen(world, f.id, c);
    const spotted = m.observed && placeSpotted(world, f.id, c);
    const broke = m.kind !== 'player' && m.kind !== 'defensive' && b.sp <= 0;
    // (one answer a place a second for all the guns of the mission)
    const eyes = new Map<V2, boolean>();
    const seenAt = (p: V2): boolean => { let v = eyes.get(p); if (v === undefined) eyes.set(p, (v = placeSeen(world, f.id, p))); return v; };
    let any = false;
    let safe = false;
    us.forEach((u, i) => {
      const o = shellsOf(u) > reserve ? orderFor(world, f, m, u, i, pts, seenAt, spotted) : undefined;
      // (a gun that is not set up yet gets no word, and says nothing about the place: FIRE.liftS runs only while guns that could fire may not)
      if (o || (u.setup !== 'set' && shellsOf(u) > reserve)) safe = true;
      u.fireOrder = o && !broke ? o : undefined;
      if (u.fireOrder) any = true;
    });
    if (safe || any) m.unsafeSince = 0;
    else if (m.unsafeSince === 0) m.unsafeSince = now;
    else if (now - m.unsafeSince >= FIRE.liftS) endMission(world, m, m.fired > 0 ? 'done' : 'cancelled', m.kind !== 'player' && eyesNeeded() && !pts.some(seenAt) ? 'UNSEEN' : 'TOO_CLOSE');
  }
  for (const t of b.batteries) {
    const m = missionOf(b, t.mission);
    if (t.mission !== null && (!m || !missionLive(m))) t.mission = null;
    if (t.mission !== null || alive(world, t.guns).some((u) => u.targetId !== null)) t.quietAt = now;
  }
  b.missions = b.missions.filter((m) => missionLive(m) || now - m.endedAt < Math.max(FIRE.keepS, FIRE.beatenS));
}

/** The board's own second: missions, posts, the group. firePlan.thinkFire calls it, then opens what the HQ wants. */
export function stepFire(world: World, f: Faction, form: (world: World, f: Faction, b: FireBoard) => void = formGroup): FireBoard {
  const b = fireBoard(f);
  if (hqSide(b)) stepFixes(world, f, b);
  b.sp = Math.min(FIRE.spPerMin, b.sp + (FIRE.spPerMin / 60) * FIRE.stepS);
  if (world.time >= b.groupAt) {
    b.groupAt = world.time + FIRE.groupS;
    form(world, f, b);
  }
  deal(world, f, b);
  stepMissions(world, f, b);
  return b;
}

/** Called by combat.updateWeapons when a gun has fired at its ordered place: the bookkeeping, and a hold until the next order. */
export function noteMissionShot(world: World, u: Unit): void {
  const o = u.fireOrder;
  u.fireOrder = undefined;
  const b = boardOfUnit.get(u);
  const m = o && b ? missionOf(b, o.missionId) : undefined;
  if (!o || !b || !m) return;
  const s = shotsOf.get(u);
  shotsOf.set(u, s && s.id === m.id ? { id: m.id, n: s.n + 1, at: world.time } : { id: m.id, n: 1, at: world.time });
  m.fired++;
  m.lastShotAt = world.time;
  if (m.kind !== 'player') b.sp -= SUPPLY_ECON.heavySp.howitzerRound;
  countFire(FIRE_COUNT.rounds, m.kind);
}

/** Is the gun in a mission now (also between two rounds of it)? */
const inMission = (b: FireBoard, u: Unit): FireMission | undefined => {
  const t = b.batteries.find((x) => x.guns.includes(u.id));
  const m = t ? missionOf(b, t.mission) : undefined;
  return m && missionLive(m) && m.guns.includes(u.id) ? m : undefined;
};

/** behaviorCrew.thinkArtillery for a gun of the group. False: it is not one (it goes on as every gun). */
export function thinkFireGun(world: World, u: Unit): boolean {
  if (COMMAND6_AB.on) return false; // (groups/groupFires.ts proposes)
  if (!ownedBy(u, 'fire')) { if (u.fireOrder) u.fireOrder = undefined; return false; }
  const b = boardOfUnit.get(u);
  if (!b) return false;
  const m = inMission(b, u);
  const battery = b.batteries.find((x) => x.guns.includes(u.id));
  const goal = u.intent!.goal;
  const hit = world.time - u.lastDamagedAt < FIRE.hitS;
  if (u.setup === 'set' && !u.moving && (hit || (!m && u.salvos >= FIRE.scootRounds)) && !battery?.counter) {
    u.salvos = 0;
    const a = ((u.vseed + Math.floor(world.time)) % 628) / 100;
    const q = world.navFor(u).nearestPassable({ x: goal.x + Math.cos(a) * FIRE.scootM, z: goal.z + Math.sin(a) * FIRE.scootM }, 40);
    if (q && enemyDistance(world, u.owner, q) >= FIRE.enemyM * 0.6) {
      u.fireOrder = undefined;
      u.intent!.goal = q;
      moveTo(world, u, q);
      u.status = 'status.relocating';
      return true;
    }
  }
  if (m) {
    // An interdiction is what the guns do when there is nothing better.
    if (m.kind === 'interdiction') {
      selectTarget(world, u, null);
      if (u.targetId !== null) endMission(world, m, 'cancelled', 'target');
    } else if (u.fireOrder) u.targetId = null;
    else selectTarget(world, u, null); // its rounds are fired: targets of its own until the others are done
    stop(u);
    u.status = u.setup === 'set' ? 'status.barrage' : 'status.settingUp';
    return true;
  }
  if (dist(u.pos, goal) > FIRE.seatM) {
    // On its wheels with something to shoot at, on sound ground: it fires from here (by hand it would be minutes on the way, and silent).
    if (!battery?.counter && !u.mounted && world.time >= u.mountUntil && enemyDistance(world, u.owner, u.pos) >= FIRE.enemyM * 0.6) {
      selectTarget(world, u, null);
      if (u.targetId !== null) {
        u.intent!.goal = { ...u.pos };
        stop(u);
        u.status = u.setup === 'set' ? 'status.firing' : 'status.settingUp';
        return true;
      }
    }
    u.targetId = null;
    moveTo(world, u, goal);
    u.status = 'status.positioning';
    return true;
  }
  selectTarget(world, u, null);
  stop(u);
  u.status = u.targetId !== null ? 'status.firing' : u.setup === 'set' ? 'status.covering' : 'status.settingUp';
  return true;
}

/** Shapes of hostile missions that beat the ground of `subject` now (supplyField.buildField: dear to his trucks, not shut). */
export function beatenGround(world: World, subject: number): { p: V2; r: number }[] {
  const out: { p: V2; r: number }[] = [];
  if (!FIRE_AB.on || !FIRE_AB.beaten) return out;
  for (const f of world.factions) {
    if (!f.alive || !f.command.fire || !world.isHostile(subject, f.id)) continue;
    for (const m of f.command.fire.missions) if (m.fired > 0 && world.time - m.lastShotAt < FIRE.beatenS) for (const p of pointsOf(m)) out.push({ p, r: FIRE.aimStepM });
  }
  return out;
}

export interface BarrageForecast { readonly guns: number; readonly inRange: number; readonly rounds: number; readonly sp: number; readonly sigma: number; readonly seen: boolean }
/** What a player's barrage of this shape would be fired with now (the drawing tool's preview; reads only). */
export function barrageForecast(world: World, f: Faction, s: FireShape, perGun: number = FIRE.kinds.player.rounds): BarrageForecast {
  const c = centreOf(s);
  let us = (f.command.fire?.batteries ?? []).flatMap((t) => alive(world, t.guns));
  if (us.length === 0) us = world.unitsOf(f.id).filter((u) => eligible(u)).sort((p, q) => dist(p.pos, c) - dist(q.pos, c) || p.id - q.id).slice(0, FIRE.playerGuns);
  const range = us[0]?.primary?.range ?? 0;
  const inRange = us.filter((u) => dist(u.pos, c) <= u.primary!.range && dist(u.pos, c) >= u.primary!.minRange);
  const rounds = (inRange.length > 0 ? inRange : us).reduce((n, u) => n + Math.min(perGun, shellsOf(u)), 0);
  const seen = placeSeen(world, f.id, c);
  const d = inRange.length > 0 ? inRange.reduce((n, u) => n + dist(u.pos, c), 0) / inRange.length : range * 0.8;
  return { guns: us.length, inRange: inRange.length, rounds, sp: rounds * SUPPLY_ECON.heavySp.howitzerRound, sigma: placeSigma(d, seen, false, 0), seen };
}
