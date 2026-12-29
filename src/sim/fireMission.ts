import { planeSees } from './air';
import { levelNum } from './orderPriority';
import { steadyWorth } from './artilleryAim';
import { hasIndirectSolution } from './combat';
import { sigmaAt } from './indirectTable';
import { DISPERSION, TERRAIN_COMBAT } from './config';
import { countFire, createFireBoard, aimPoints, FIRE, FIRE_AB, FIRE_COUNT, FIRE_LAB, missionLive, type Battery, type FireBoard, type FireFail, type FireKind, type FireMission, type FireOrder, type FireShape } from './fireTable';
import { stepFixes } from './fireCounter';
import { enemyDistance } from './frontai';
import { knowledgeOf } from './observation';
import { hostileMask } from './spatial';
import { traceGrade } from './supplyField';
import { SUPPLY_ECON } from './supplyTable';
import { TACTICS } from './tacticsTable';
import { TOW } from './tow';
import type { Faction, Unit } from './types';
import { dist, headingTo, type V2 } from './vec';
import { groundVisionR } from './vision';
import type { World } from './world';

/**
 * 6.0 stage E step 5: FIRE MISSIONS (docs/STAGE_E_SPEC.md 5.2-5.5, table fireTable.ts).
 *
 * The batteries on the board are the side's artillery groups (groups/groupFires.ts makes them up and gives them posts).
 * A FIRE MISSION is fire at a PLACE: a shape, so many rounds a gun, a kind with a priority. A battery has one mission at
 * a time; a gun with one is told its next aim point (`Unit.fireOrder`), which combat.updateWeapons takes before any
 * target; without one the gun picks targets as every howitzer does. The player's barrage and the HQ's own missions
 * (firePlan.ts) go through the same `openMission`.
 */
const boardOfUnit = new WeakMap<Unit, FireBoard>();
/** The gun reports to board `b` (groups/groupFires.ts). */
export const enlist = (u: Unit, b: FireBoard): void => { boardOfUnit.set(u, b); };
/** Is the gun the board's to order: a member of an artillery group. */
const ours = (b: FireBoard, u: Unit): boolean => !u.manual && boardOfUnit.get(u) === b;

export const fireBoard = (f: Faction): FireBoard => (f.command.fire ??= createFireBoard(f.id));
export const missionOf = (b: FireBoard, id: number | null): FireMission | undefined => (id === null ? undefined : b.missions.find((m) => m.id === id));
const alive = (world: World, ids: readonly number[]): Unit[] => ids.map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u);
export const shellsOf = (u: Unit): number => (u.primary && u.primary.ammoCost > 0 ? Math.floor(u.ammo / u.primary.ammoCost + 1e-6) : 0);
export const centreOf = (s: FireShape): V2 => ({ x: (s.a.x + s.b.x) / 2, z: (s.a.z + s.b.z) / 2 });

// ---------------------------------------------------------------- what a place allows

const SC_SEE: Unit[] = [];
/** Does an own unit see the ground at `p` (its sight from where it stands, a gun crew's optics on a height included: vision.ts; a clear line)? */
export function placeSeen(world: World, f: number, p: V2): boolean {
  if (FIRE_LAB.eyes) return true;
  if (planeSees(world, f, p)) return true; // 6.1: a recon aircraft over it
  const y = world.terrain.heightAt(p.x, p.z) + 1;
  for (const o of world.spatial.query(p.x, p.z, TERRAIN_COMBAT.highObserverRange, SC_SEE)) {
    if (o.hp > 0 && o.owner === f && !o.routing && dist(o.pos, p) <= groundVisionR(world, o) && world.terrain.los(o.pos.x, o.y + 1.7, o.pos.z, p.x, y, p.z)) return true;
  }
  return false;
}
function placeSpotted(world: World, f: number, p: V2): boolean {
  const y = world.terrain.heightAt(p.x, p.z) + 1;
  for (const o of world.spatial.query(p.x, p.z, DISPERSION.reconRange, SC_SEE)) {
    if (o.hp > 0 && o.owner === f && (o.def.arm === 'commander' || o.def.arm === 'recon') && o.moraleState === 'normal' && !o.routing && world.terrain.los(o.pos.x, o.y + 1.7, o.pos.z, p.x, y, p.z)) return true;
  }
  return false;
}

/** Scatter (m) of a gun's round `n` (0 = its first) at a place `range` away. */
export function placeSigma(range: number, seen: boolean, spotted: boolean, n: number, weapon = 'howitzer_shell'): number {
  const base = sigmaAt(weapon, range);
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
const eligible = (u: Unit): boolean => u.def.arm === 'howitzer' && u.hp > 0 && !u.fixed && !u.routing && !u.manual && u.fortId === null && !u.rail && u.behavior !== 'evacuate';

const playersNow = (world: World, b: FireBoard): boolean => world.time < b.playerUntil || b.missions.some((m) => m.kind === 'player' && missionLive(m));
/** May the HQ open missions of its own now? */
export const hqFires = (world: World, b: FireBoard): boolean => hqSide(b) && !playersNow(world, b);
const hqSide = (b: FireBoard): boolean => b.auto && (FIRE_LAB.sides & (1 << b.side)) !== 0;

/** Ground a battery can stand on: a truck's, well inside our own, fed. */
export function standsAt(world: World, f: Faction, p: V2, other: V2 | null, enemyM: number = FIRE.enemyM): V2 | null {
  if (!world.terrain.inBounds(p.x, p.z)) return null;
  const q = world.nav(true, TOW.slopeDeg, true).nearestPassable(p, 40);
  if (!q || (other && dist(q, other) < FIRE.apartM) || enemyDistance(world, f.id, q) < enemyM || traceGrade(world, f.id, q) === 2) return null;
  return q;
}

const middle = (us: readonly Unit[]): V2 => ({ x: us.reduce((a, u) => a + u.pos.x, 0) / us.length, z: us.reduce((a, u) => a + u.pos.z, 0) / us.length });

// ---------------------------------------------------------------- missions

export interface MissionSpec { readonly kind: FireKind; readonly shape: FireShape; readonly spots?: V2[]; readonly rounds?: number; readonly ref?: number; readonly maxS?: number; readonly forGroup?: number; readonly battery?: number }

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
  let guns = b.batteries.filter((t) => (spec.forGroup === undefined || t.supports === spec.forGroup) && (spec.battery === undefined || t.id === spec.battery)).flatMap((t) => alive(world, t.guns));
  if (guns.length === 0 && player) guns = world.unitsOf(f.id).filter((u) => eligible(u));
  if (guns.length === 0) return no('NO_GUNS');
  if (!guns.some((u) => shellsOf(u) > 0)) return no('NO_AMMO');
  const seen = placeSeen(world, f.id, c);
  const near = guns.reduce((d, u) => Math.min(d, dist(u.pos, c)), Infinity);
  if (!player && !seen) return no('UNSEEN');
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
    until: world.time + (spec.maxS ?? row.maxS), state: 'waiting', reason: '', guns: [], observed: seen, lastShotAt: -1e9, endedAt: 0, unsafeSince: 0, ref: spec.ref, forGroup: spec.forGroup, battery: spec.battery,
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
const threatLevel = (f: Faction): number => (f.command.defence?.threats ?? []).reduce((n, t) => Math.max(n, t.level), 0);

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
      if ((m.forGroup !== undefined && t.supports !== m.forGroup) || (m.battery !== undefined && t.id !== m.battery)) continue;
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
      m.until = Math.max(m.until, world.time + row.maxS); // (its time to fire counts from here, not from the order)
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
    // (its own until this mission is over: groupFires.muster lays no other)
    t.postFor = `player:${m.id}`;
    t.leaving = undefined;
    // (it waits as long as the slowest gun needs to walk there and set up: with one limit for all, an order just out of range was dropped on the way)
    m.until = Math.max(m.until, world.time + Math.max(...us.map((u) => dist(u.pos, p))) / FIRE.walkMps + FIRE.setUpS);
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
    if (!seen && m.kind !== 'player') continue; // (nobody sees it now: no round)
    const high = seen && placeHigh(world, f.id, p);
    const sigma = placeSigma(d, seen, seen && spotted, m.kind === 'rolling' ? 0 : shots.n) * (high ? TERRAIN_COMBAT.highObserverSigmaMul : 1);
    if (friendWithin(world, f.id, p, safeM(sigma)) || !hasIndirectSolution(world, u, w, p)) continue;
    return { missionId: m.id, at: p, sigma, notBefore: shots.at + FIRE.kinds[m.kind].everyS };
  }
  return undefined;
}
/** Is `p` on the way of an attack of ours that is planned or under way (owner default 7: its bridges are left standing)? */
export const onOwnRoute = (f: Faction, p: V2): boolean =>
  f.command.tasks.list.some((t) => t.state !== 'done' && t.state !== 'failed' && nearLine(p, t.axis, FIRE.routeKeepM));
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
  for (const o of world.spatial.query(p.x, p.z, TERRAIN_COMBAT.highObserverRange, SC_SEE)) if (o.hp > 0 && o.owner === f && !o.routing && o.y - y >= TERRAIN_COMBAT.highGroundM && dist(o.pos, p) <= groundVisionR(world, o) && world.terrain.los(o.pos.x, o.y + 1.7, o.pos.z, p.x, y + 1, p.z)) return true;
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
    else if (now - m.unsafeSince >= FIRE.liftS) endMission(world, m, m.fired > 0 ? 'done' : 'cancelled', m.kind !== 'player' && !pts.some(seenAt) ? 'UNSEEN' : 'TOO_CLOSE');
  }
  for (const t of b.batteries) {
    const m = missionOf(b, t.mission);
    if (t.mission !== null && (!m || !missionLive(m))) t.mission = null;
    if (t.mission !== null || alive(world, t.guns).some((u) => u.targetId !== null)) t.quietAt = now;
  }
  b.missions = b.missions.filter((m) => missionLive(m) || now - m.endedAt < Math.max(FIRE.keepS, FIRE.beatenS));
}

/** The board's own second: missions, posts, the group. firePlan.thinkFire calls it, then opens what the HQ wants. */
export function stepFire(world: World, f: Faction, form: (world: World, f: Faction, b: FireBoard) => void): FireBoard {
  const b = fireBoard(f);
  if (hqSide(b)) stepFixes(world, f, b);
  const spend = FIRE.spPerMin * Math.max(1, b.batteries.length);
  b.sp = Math.min(spend, b.sp + (spend / 60) * FIRE.stepS);
  if (world.time >= b.groupAt) {
    b.groupAt = world.time + FIRE.groupS;
    form(world, f, b);
  }
  deal(world, f, b);
  stepMissions(world, f, b);
  // (an order of the player's that cannot be fired after all is not dropped in silence)
  for (const m of b.missions) if (m.kind === 'player' && m.state === 'cancelled' && m.reason !== 'cancelled' && m.endedAt === world.time) world.note(f.id, 'log.barrageDropped', { fail: m.reason, x: Math.round(centreOf(m.shape).x), z: Math.round(centreOf(m.shape).z) }, 'warn');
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

/** Shapes of hostile missions that beat the ground of `subject` now (supplyField.buildField: dear to his trucks, not shut). */
export function beatenGround(world: World, subject: number): { p: V2; r: number }[] {
  const out: { p: V2; r: number }[] = [];
  if (!FIRE_AB.on) return out;
  for (const f of world.factions) {
    if (!f.alive || !f.command.fire || !world.isHostile(subject, f.id)) continue;
    for (const m of f.command.fire.missions) if (m.fired > 0 && world.time - m.lastShotAt < FIRE.beatenS) for (const p of pointsOf(m)) out.push({ p, r: FIRE.aimStepM });
  }
  return out;
}

export interface BarrageForecast { /** False: no gun reaches it and there is no post to fire it from; the order would be refused. */ readonly reach: boolean; /** Why the order would be refused (null: it would be obeyed). */ readonly refused: FireFail | null; readonly guns: number; readonly inRange: number; readonly rounds: number; readonly sp: number; readonly sigma: number; readonly seen: boolean }
/** What a player's barrage of this shape would be fired with now (the drawing tool's preview; reads only). */
export function barrageForecast(world: World, f: Faction, s: FireShape, perGun: number = FIRE.kinds.player.rounds): BarrageForecast {
  const c = centreOf(s);
  let us = (f.command.fire?.batteries ?? []).flatMap((t) => alive(world, t.guns));
  if (us.length === 0) us = world.unitsOf(f.id).filter((u) => eligible(u)).sort((p, q) => dist(p.pos, c) - dist(q.pos, c) || p.id - q.id).slice(0, FIRE.playerGuns);
  const range = us[0]?.primary?.range ?? 0;
  const inRange = us.filter((u) => reaches(world, u, c));
  const rounds = (inRange.length > 0 ? inRange : us).reduce((n, u) => n + Math.min(perGun, shellsOf(u)), 0);
  const seen = placeSeen(world, f.id, c);
  const d = inRange.length > 0 ? inRange.reduce((n, u) => n + dist(u.pos, c), 0) / inRange.length : range * 0.8;
  // (the order's own test, openMission: the gun's arc over the ground counts, not the distance alone)
  const reach = us.some((u) => reaches(world, u, c)) || (us.length > 0 && postFor(world, f, c, middle(us), range) !== null);
  // what the order would be refused for, in the order openMission asks
  const near = us.reduce((n, u) => Math.min(n, dist(u.pos, c)), Infinity);
  const refused: FireFail | null = us.length === 0 ? 'NO_GUNS' : !us.some((u) => shellsOf(u) > 0) ? 'NO_AMMO'
    : !clearOfOwn(world, f.id, s, safeM(placeSigma(Math.min(near, range), seen, false, 0))) ? 'TOO_CLOSE' : reach ? null : 'OUT_OF_RANGE';
  return { reach, refused, guns: us.length, inRange: inRange.length, rounds, sp: rounds * SUPPLY_ECON.heavySp.howitzerRound, sigma: placeSigma(d, seen, false, 0), seen };
}
