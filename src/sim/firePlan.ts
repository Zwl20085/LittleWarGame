import { isArtillery } from './indirectTable';
import { countFire, FIRE, FIRE_COUNT, missionLive, type FireBoard, type FireMission } from './fireTable';
import { aimAhead, steadyWorth } from './artilleryAim';
import { fixHalfM } from './fireCounter';
import { bridgeOnOwnRoute, friendWithin, openMission, placeOf, placeSeen, placeSigma, reaches, safeM } from './fireMission';
import { eyesNeeded, shellable } from './observation';
import { hostileMask } from './spatial';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

const live = (b: FireBoard, kind: FireMission['kind'], ref?: number): FireMission | undefined => b.missions.find((m) => m.kind === kind && missionLive(m) && (ref === undefined || m.ref === ref));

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
    if (!b.batteries.some((t) => t.guns.length > 0 && t.guns.filter((id) => { const u = world.unitAlive(id); return !!u && reaches(world, u, at); }).length * 2 >= t.guns.length)) continue;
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

// ---------------------------------------------------------------- preparation and rolling barrage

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

// ---------------------------------------------------------------- counter-battery and interdiction

/** The enemy howitzer or mortar our side sees now nearest to a fix, within the span of one battery; null: none. */
function seenGuns(world: World, f: Faction, p: V2): V2 | null {
  let best: Unit | null = null;
  for (const u of world.spatial.queryOwners(p.x, p.z, FIRE.counter.mergeM, hostileMask(world, f.id), SC_AIM)) {
    if (u.hp <= 0 || !isArtillery(u) || !shellable(world, f.id, u)) continue;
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

