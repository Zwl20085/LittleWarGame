import { countFire, FIRE, FIRE_AB, FIRE_COUNT, missionLive, type FireBoard, type FireMission, type FireShape } from './fireTable';
import { aimAhead, steadyWorth } from './artilleryAim';
import { fixHalfM } from './fireCounter';
import { bridgeOnOwnRoute, friendWithin, hqFires, mainEffort, mayTake, missionOf, onOwnRoute, openMission, placeOf, placeSeen, placeSigma, reaches, safeM, shellsOf, stepFire, worthNear } from './fireMission';
import { eyesNeeded, shellable } from './observation';
import { shifted } from './sectorContact';
import { hostileMask } from './spatial';
import { supplyBinds } from './supplyBudget';
import { enemyFeedRoute, vulnerablePoints } from './supplyLines';
import type { Task } from './tasks';
import type { Faction, Unit } from './types';
import { dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage E step 6: what the HQ fires by itself (docs/STAGE_E_SPEC.md 5.5, 5.6). `thinkFire` is the one call
 * (command.thinkHighCommand): once a second it steps the board (fireMission.stepFire) and opens what is due, in the
 * order of the kinds' priorities. Everything goes through `openMission`, as the player's barrage does.
 *
 * H-HOUR. `prepHolds(world, t)` is the whole of what an operation has to ask before a ready body leaves its tail
 * (drawnAxis.stepTask): true while the preparation fired for this main effort is still falling, for at most
 * FIRE.prepMaxS after the body was ready. False for the player's arrow, for every other kind of party, and whenever no
 * gun is firing for it: an attack never waits for a preparation that does not come.
 */
export const spareShells = (world: World, b: Pick<FireBoard, 'batteries'>, n: number): boolean =>
  b.batteries.some((t) => t.guns.length > 0 && t.guns.every((id) => { const u = world.unitAlive(id); return !!u && shellsOf(u) >= n; }));
const live = (b: FireBoard, kind: FireMission['kind'], ref?: number): FireMission | undefined => b.missions.find((m) => m.kind === kind && missionLive(m) && (ref === undefined || m.ref === ref));

/** A line `wide` long through `c`, across heading `dir`. */
export function across(c: V2, dir: number, wide: number, halfW: number): FireShape {
  const dx = -Math.sin(dir) * (wide / 2);
  const dz = Math.cos(dir) * (wide / 2);
  return { a: { x: c.x - dx, z: c.z - dz }, b: { x: c.x + dx, z: c.z + dz }, halfW };
}

// ---------------------------------------------------------------- what a mission is laid on

const SC_AIM: Unit[] = [];
interface Bin { x: number; z: number; v: number }
const put = (bins: Map<number, Bin>, at: V2, v: number): void => {
  const key = Math.floor(at.x / FIRE.binM) * 4096 + Math.floor(at.z / FIRE.binM);
  const c = bins.get(key) ?? { x: 0, z: 0, v: 0 };
  c.x += at.x * v; c.z += at.z * v; c.v += v;
  bins.set(key, c);
};
/** The bins worth `min` and more, best first, that at least half of one battery reaches now and that lie clear of our own troops: what cannot be fired is dropped here, not at the gun. */
function places(world: World, f: Faction, b: Pick<FireBoard, 'batteries'>, bins: Map<number, Bin>, min: number, n: number): V2[] {
  const out: V2[] = [];
  for (const [, c] of [...bins].filter(([, x]) => x.v >= min).sort((q, r) => r[1].v - q[1].v || q[0] - r[0])) {
    const at = { x: c.x / c.v, z: c.z / c.v };
    if (!b.batteries.some((t) => !t.counter && t.guns.length > 0 && t.guns.filter((id) => { const u = world.unitAlive(id); return !!u && reaches(world, u, at); }).length * 2 >= t.guns.length)) continue;
    const eyes = placeSeen(world, f.id, at);
    if (!eyes && eyesNeeded()) continue;
    if (friendWithin(world, f.id, at, safeM(placeSigma(FIRE.planRangeM, eyes, false, 0))) || bridgeOnOwnRoute(world, f, at)) continue;
    out.push(at);
    if (out.length === n) break;
  }
  return out;
}

// ---------------------------------------------------------------- defensive fire

/** Known enemy foot round the head of a mass; one on the move is met flightS ahead on its way. */
export function defSpots(world: World, f: Faction, b: Pick<FireBoard, 'batteries'>, c: V2, r: number = FIRE.defWideM): V2[] {
  const bins = new Map<number, Bin>();
  for (const u of world.spatial.queryOwners(c.x, c.z, r, hostileMask(world, f.id), SC_AIM)) {
    if (u.hp <= 0 || u.def.kind === 'vehicle') continue;
    const v = steadyWorth(u);
    const at = v > 0 ? placeOf(world, f.id, u) : null;
    if (at) put(bins, u.moving && at === u.pos ? aimAhead(u, u.speedNow * FIRE.flightS) : at, v);
  }
  return places(world, f, b, bins, FIRE.massWorth, FIRE.prepSpots);
}

function planDefensive(world: World, f: Faction, b: FireBoard): void {
  const threats = f.command.defence?.threats ?? [];
  for (const k of Object.keys(b.defended)) if (!threats.some((t) => t.id === Number(k))) delete b.defended[Number(k)];
  for (const t of [...threats].sort((p, q) => q.level - p.level || q.strength - p.strength || p.id - q.id)) {
    if (t.confirmedAt <= 0) continue;
    const lead = t.leadPos ?? t.pos;
    const m = live(b, 'defensive', t.id);
    if (m) {
      // The mass moves: its places are laid again; when there is none left the guns are free.
      if (world.time - (b.respotAt ?? -1e9) < FIRE.respotS) continue;
      b.respotAt = world.time;
      const spots = defSpots(world, f, b, lead);
      if (spots.length > 0) { m.spots = spots; b.spotsAt = world.time; } else if (world.time - (b.spotsAt ?? m.openedAt) >= FIRE.liftS && world.time - m.openedAt >= FIRE.liftS) m.until = Math.min(m.until, world.time);
      continue;
    }
    const s = f.command.sectors?.list.find((x) => x.id === t.centre);
    if (t.level < 2 && !(t.level === 1 && t.closing > 0 && s && dist(lead, s.standMid) <= FIRE.defNearM)) continue;
    if (t.level < 3 && world.time - (b.defended[t.id] ?? -Infinity) < FIRE.kinds.defensive.maxS + FIRE.defRestS && !placeSeen(world, f.id, lead)) continue;
    const spots = defSpots(world, f, b, lead);
    if (spots.length === 0) continue;
    if (openMission(world, f, { kind: 'defensive', shape: { a: spots[0], b: spots[0], halfW: FIRE.defHalfM }, spots, ref: t.id }).ok) b.defended[t.id] = world.time;
  }
}

// ---------------------------------------------------------------- preparation and rolling barrage

const bodyOf = (world: World, t: Task): Unit[] => (t.force ?? []).map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u);

/**
 * What a preparation is laid on: THE PLACE TO BE TAKEN, not a mass on the road. Enemy foot and guns that stand (dug in, in
 * houses, in line) round the objective, then those on the way to it, and the enemy's works there, which are on everybody's map.
 */
export function prepSpots(world: World, f: Faction, b: Pick<FireBoard, 'batteries'>, pts: readonly V2[]): V2[] {
  const bins = new Map<number, Bin>();
  const seen = new Set<number>();
  const goal = pts[pts.length - 1];
  const add = (c: V2, r: number, mul: number): void => {
    for (const u of world.spatial.queryOwners(c.x, c.z, r, hostileMask(world, f.id), SC_AIM)) {
      if (u.hp <= 0 || seen.has(u.id) || u.moving || u.def.kind === 'vehicle' || steadyWorth(u) === 0) continue;
      const at = placeOf(world, f.id, u);
      if (!at || dist(at, c) > r) continue;
      seen.add(u.id);
      put(bins, at, mul);
    }
    for (const w of world.forts) {
      if (seen.has(-1 - w.id) || w.kind === 'pontoon' || w.progress < 1 || !world.isHostile(f.id, w.owner) || dist(w.pos, c) > r) continue;
      seen.add(-1 - w.id);
      put(bins, w.pos, mul * FIRE.prepWorkWorth);
    }
  };
  add(goal, FIRE.prepPlaceM, FIRE.prepPlaceMul);
  for (let i = 1; i < pts.length; i++) {
    const n = Math.max(1, Math.ceil(dist(pts[i - 1], pts[i]) / FIRE.prepNearM));
    for (let k = 0; k <= n; k++) add({ x: pts[i - 1].x + ((pts[i].x - pts[i - 1].x) * k) / n, z: pts[i - 1].z + ((pts[i].z - pts[i - 1].z) * k) / n }, FIRE.prepNearM, 1);
  }
  return places(world, f, b, bins, FIRE.prepWorth, FIRE.prepSpots);
}

function planPreparation(world: World, f: Faction, b: FireBoard): void {
  for (const t of f.command.tasks.list) {
    if (t.state !== 'forming' || t.prepUntil !== undefined || !mainEffort(f, t)) continue;
    const us = bodyOf(world, t);
    if (us.length === 0 || (world.time - t.issuedAt < FIRE.prepAfterS && us.filter((u) => dist(u.pos, t.axis![0]) <= FIRE.prepTailM).length < us.length * FIRE.prepPresent)) continue;
    if (!b.batteries.some((x) => { const m = missionOf(b, x.mission); return !m || !missionLive(m) || mayTake(f, 'preparation', m); })) continue; // busy: asked again next second
    if (!spareShells(world, b, FIRE.kinds.preparation.rounds + FIRE.kinds.preparation.reserve)) { countFire(FIRE_COUNT.refused, 'preparation:shells'); continue; }
    const spots = prepSpots(world, f, b, t.axis!);
    if (spots.length === 0) continue;
    const r = openMission(world, f, { kind: 'preparation', shape: { a: spots[0], b: spots[0], halfW: 20 }, spots, ref: t.id });
    if (r.ok) t.prepUntil = world.time + FIRE.prepS;
  }
}

/** May the ready body of axis task `t` not leave its tail yet? Asked only when it is ready and nothing else holds it (see the head of this file). */
export function prepHolds(world: World, f: Faction, t: Task): boolean {
  if (!FIRE_AB.on || !FIRE_AB.preparation || t.manual !== false || t.prepUntil === undefined) return false;
  t.prepReadyAt ??= world.time;
  const m = f.command.fire?.missions.find((x) => x.kind === 'preparation' && x.ref === t.id);
  const holds = !!m && m.state === 'firing' && world.time < Math.min(t.prepUntil, t.prepReadyAt + FIRE.prepMaxS);
  if (!holds && !t.prepDone) {
    t.prepDone = true;
    FIRE_COUNT.holds++;
    FIRE_COUNT.holdS += world.time - t.prepReadyAt;
  }
  return holds;
}

interface Roll { front: number; at: number }
const rolls = new WeakMap<FireMission, Roll>();

function stepRolling(world: World, f: Faction, b: FireBoard): void {
  for (const t of f.command.tasks.list) {
    if (t.state !== 'active' || t.prepUntil === undefined || !mainEffort(f, t)) continue;
    let m = live(b, 'rolling', t.id);
    const pts = t.axis!;
    const leg = Math.min(t.leg ?? 1, pts.length - 1);
    const a = pts[leg - 1];
    const e = pts[leg];
    const len = Math.max(1, dist(a, e));
    const dir = headingTo(a, e);
    const along = (p: V2): number => ((p.x - a.x) * (e.x - a.x) + (p.z - a.z) * (e.z - a.z)) / len;
    const us = bodyOf(world, t).filter((u) => !u.routing);
    if (us.length === 0) { if (m) endRoll(m, world); continue; }
    const front = us.reduce((x, u) => Math.max(x, along(u.pos)), -Infinity);
    const at = (d: number): V2 => ({ x: a.x + Math.cos(dir) * d, z: a.z + Math.sin(dir) * d });
    const seen = placeSeen(world, f.id, at(front + FIRE.rollLeadM));
    const line = front + (seen ? FIRE.rollLeadM : FIRE.rollLeadMapM);
    const st = m ? rolls.get(m) : undefined;
    if (leg === pts.length - 1 && line > len + FIRE.rollStopM) { if (m) endRoll(m, world); continue; }
    if (st && front > st.front + 5) { st.front = front; st.at = world.time; }
    if (st && world.time - st.at > FIRE.rollHaltS) { endRoll(m!, world); continue; }
    const c = at(line);
    const foe = !m && !t.rolled && worthNear(world, f.id, c, FIRE.rollEnemyM) >= FIRE.massWorth;
    if (!m) {
      // (one rolling barrage a task: after a halt the guns pick their targets themselves)
      if (!foe || t.rolled || !spareShells(world, b, FIRE.kinds.rolling.reserve + 1)) continue;
      const r = openMission(world, f, { kind: 'rolling', shape: across(c, dir, FIRE.rollWideM, 0), ref: t.id });
      if (!r.ok) continue;
      t.rolled = true;
      rolls.set((m = r.mission), { front, at: world.time });
    } else if (along(m.shape.a) < line) m.shape = across(c, dir, FIRE.rollWideM, 0); // never back
  }
}
const endRoll = (m: FireMission, world: World): void => { m.until = Math.min(m.until, world.time); };

// ---------------------------------------------------------------- counter-battery and interdiction

/** The enemy howitzer or mortar our side sees now nearest to a fix, within the span of one battery; null: none. */
function seenGuns(world: World, f: Faction, p: V2): V2 | null {
  let best: Unit | null = null;
  for (const u of world.spatial.queryOwners(p.x, p.z, FIRE.counter.mergeM, hostileMask(world, f.id), SC_AIM)) {
    if (u.hp <= 0 || (u.def.id !== 'howitzer' && u.def.id !== 'mortar') || !shellable(world, f.id, u)) continue;
    if (!best || dist(u.pos, p) < dist(best.pos, p) || (dist(u.pos, p) === dist(best.pos, p) && u.id < best.id)) best = u;
  }
  return best && { ...best.pos };
}

export function planCounterBattery(world: World, f: Faction, b: FireBoard): void {
  if (live(b, 'counterBattery')) return;
  for (const x of [...b.fixes].sort((p, q) => q.n - p.n || q.at - p.at)) {
    // (again only when it has fired since: a battery that has gone is not shelled)
    if (x.n < FIRE.counter.minFixes || x.at <= x.shelledAt + FIRE.kinds.counterBattery.maxS / 2) continue;
    if (!b.batteries.some((t) => t.guns.some((id) => { const u = world.unitAlive(id); return !!u && u.setup === 'set' && reaches(world, u, x.p); }))) continue;
    if (eyesNeeded() && !placeSeen(world, f.id, x.p) && !(b.counterFirst && seenGuns(world, f, x.p))) { countFire(FIRE_COUNT.refused, 'counterBattery:unseen'); continue; }
    // (6.0 battle groups: with its guns in sight it is laid on them, not on the mean of what was heard)
    const seen = b.counterFirst ? seenGuns(world, f, x.p) : null;
    const at = seen ?? x.p;
    const res = openMission(world, f, { kind: 'counterBattery', shape: { a: { ...at }, b: { ...at }, halfW: seen ? FIRE.counter.minHalfM : fixHalfM(x.n) } });
    if (res.ok) { x.shelledAt = world.time; return; }
  }
}

function planInterdiction(world: World, f: Faction, b: FireBoard): void {
  if (world.time < b.routeAt || live(b, 'interdiction')) return;
  const idle = b.batteries.filter((t) => t.mission === null && t.guns.length > 0 && world.time - t.quietAt >= FIRE.quietS && t.guns.every((id) => { const u = world.unitAlive(id); return !!u && u.ammo > FIRE.quietAmmo && u.setup === 'set'; }));
  if (idle.length === 0) return;
  b.routeAt = world.time + FIRE.routeS;
  const list = f.command.sectors?.list ?? [];
  const s = list.find((x) => x.id === f.command.sectors?.mainSector) ?? [...list].sort((p, q) => q.enemy - p.enemy || p.id - q.id)[0];
  if (!s) return;
  const at = shifted(s, s.standMid, 200);
  const foe = world.factions.filter((e) => e.alive && world.isHostile(f.id, e.id)).sort((p, q) => dist(world.hqPos(p.id), at) - dist(world.hqPos(q.id), at) || p.id - q.id)[0];
  if (!foe) return;
  const pts = vulnerablePoints(enemyFeedRoute(world, f.id, foe.id, at)).filter((v) => v.kind !== 'ford');
  for (const v of [...pts.filter((x) => x.kind === 'bridge'), ...pts.filter((x) => x.kind !== 'bridge')]) {
    if (onOwnRoute(f, v.pos)) { countFire(FIRE_COUNT.refused, 'interdiction:ownRoute'); continue; }
    if (openMission(world, f, { kind: 'interdiction', shape: { a: v.pos, b: v.pos, halfW: 10 } }).ok) return;
  }
}

/** Every tick from command.thinkHighCommand; looks once every FIRE.stepS. */
export function thinkFire(world: World, f: Faction): void {
  if (!f.alive || !FIRE_AB.on) return;
  const at = f.command.fire?.stepAt ?? f.id * 0.25;
  if (world.time < at) return;
  const b = stepFire(world, f);
  b.stepAt = world.time + FIRE.stepS;
  if (b.batteries.length === 0 || !hqFires(world, b)) return;
  if (FIRE_AB.defensive) planDefensive(world, f, b);
  if (supplyBinds(f)) return;
  if (FIRE_AB.rolling) stepRolling(world, f, b);
  if (FIRE_AB.preparation) planPreparation(world, f, b);
  if (FIRE_AB.counterBattery) planCounterBattery(world, f, b);
  if (FIRE_AB.interdiction) planInterdiction(world, f, b);
}
