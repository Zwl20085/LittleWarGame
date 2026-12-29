import { isArtillery } from './indirectTable';
import { countFire, FIRE, FIRE_COUNT, missionLive, type FireBoard, type FireMission } from './fireTable';
import { aimAhead, steadyWorth } from './artilleryAim';
import { fixHalfM } from './fireCounter';
import { bridgeOnOwnRoute, openMission, placeOf, placeSeen, placeSigma, reaches, safeM } from './fireMission';
import { friendWithin } from './shellFire';
import { shellable } from './observation';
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
    if (!eyes) continue;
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

// ---------------------------------------------------------------- the covering fire of an attack

/** What battery `b` lays its rounds on in a circle of the covering fire (groups/prepPlan.ts): where his foot and guns stand in it, most first. */
export function circleSpots(world: World, f: Faction, b: Pick<FireBoard, 'batteries'>, c: V2, r: number): V2[] {
  const bins = new Map<number, Bin>();
  for (const u of world.spatial.queryOwners(c.x, c.z, r, hostileMask(world, f.id), SC_AIM)) {
    if (u.hp <= 0 || u.moving || u.def.kind === 'vehicle' || steadyWorth(u) === 0) continue;
    const at = placeOf(world, f.id, u);
    if (at && dist(at, c) <= r) put(bins, at, 1);
  }
  return places(world, f, b, bins, FIRE.pointWorth, FIRE.prepSpots);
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
    if (!placeSeen(world, f.id, x.p) && !(b.counterFirst && seenGuns(world, f, x.p))) { countFire(FIRE_COUNT.refused, 'counterBattery:unseen'); continue; }
    // (6.0 battle groups: with its guns in sight it is laid on them, not on the mean of what was heard)
    const seen = b.counterFirst ? seenGuns(world, f, x.p) : null;
    const at = seen ?? x.p;
    const res = openMission(world, f, { kind: 'counterBattery', shape: { a: { ...at }, b: { ...at }, halfW: seen ? FIRE.counter.minHalfM : fixHalfM(x.n) } });
    if (res.ok) { x.shelledAt = world.time; return; }
  }
}

