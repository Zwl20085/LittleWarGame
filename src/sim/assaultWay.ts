import { workOf } from './beltTactics';
import { garrisonBlind } from './structures';
import { hostileMask } from './spatial';
import { footFacing } from './protection';
import { APPROACH } from './squadTable';
import { standPoint } from './standPoint';
import type { Unit } from './types';
import { angleDiff, clamp, DEG, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/** 5.2 the way of the assault element: straight in, or round to a flank by ground the enemy does not see. */
export interface Way { readonly via: V2 | null; readonly stand: V2; readonly angle: number }

const at = (p: V2, a: number, m: number): V2 => ({ x: p.x + Math.cos(a) * m, z: p.z + Math.sin(a) * m });
const SC: Unit[] = [];

/** Metres of the leg a-b in sight of `t`, by samples. */
function seenM(world: World, t: Unit, a: V2, b: V2): number {
  const terrain = world.terrain;
  const l = dist(a, b);
  const n = Math.max(1, Math.round(l / APPROACH.stepM));
  let seen = 0;
  for (let i = 1; i <= n; i++) {
    const x = a.x + ((b.x - a.x) * i) / n;
    const z = a.z + ((b.z - a.z) * i) / n;
    if (terrain.los(t.pos.x, t.y + 1.2, t.pos.z, x, terrain.heightAt(x, z) + 1, z)) seen++;
  }
  return (seen / n) * l;
}

const toLeg = (p: V2, a: V2, b: V2): number => {
  const l2 = (b.x - a.x) ** 2 + (b.z - a.z) ** 2;
  const k = l2 > 0 ? clamp(((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / l2, 0, 1) : 0;
  return Math.hypot(p.x - a.x - (b.x - a.x) * k, p.z - a.z - (b.z - a.z) * k);
};

function costOf(world: World, u: Unit, t: Unit, way: Way, others: readonly Unit[], facing: number): number {
  const legs: [V2, V2][] = way.via ? [[u.pos, way.via], [way.via, way.stand]] : [[u.pos, way.stand]];
  const len = legs.reduce((s, [a, b]) => s + dist(a, b), 0);
  if (len > dist(u.pos, way.stand) + APPROACH.detourM) return Infinity;
  const seen = legs.reduce((s, [a, b]) => s + seenM(world, t, a, b), 0);
  const near = others.filter((e) => legs.some(([a, b]) => toLeg(e.pos, a, b) < APPROACH.otherM)).length;
  const off = clamp(Math.abs(angleDiff(facing, headingTo(t.pos, way.stand))) / (90 * DEG), 0, 1);
  return seen * APPROACH.wSeen + len * APPROACH.wWay + near * APPROACH.wOther - off * APPROACH.wFlank
    - (garrisonBlind(t, way.stand) ? APPROACH.wBlind : 0);
}

/** Cheapest way for `u` against `t`; `rank`: which of the group's assault squads it is (they go apartM apart). */
export function planWay(world: World, u: Unit, t: Unit, rank: number): Way {
  const back = headingTo(t.pos, u.pos);
  const side = rank * APPROACH.apartM;
  const others = world.spatial.queryOwners(t.pos.x, t.pos.z, APPROACH.viaM + APPROACH.otherM, hostileMask(world, u.owner), SC)
    .filter((e) => e.id !== t.id && e.hp > 0 && !e.routing && !!e.primary && e.moraleState === 'normal' && world.knows(u.owner, e) && dist(e.pos, t.pos) > APPROACH.standM);
  const facing = footFacing(world, t);
  let best: Way = { via: null, stand: at(t.pos, back, APPROACH.standM), angle: 0 };
  let bc = Infinity;
  for (const deg of workOf(world, t) ? [...APPROACH.angles, ...APPROACH.workAngles] : APPROACH.angles) {
    const a = back + deg * DEG;
    const stand = standPoint(world, u, at(at(t.pos, a, APPROACH.standM), a + Math.PI / 2, side));
    if (stand.verdict === 'unreachable') continue;
    const via = deg !== 0 && dist(u.pos, t.pos) > APPROACH.viaM * 0.8 ? standPoint(world, u, at(at(t.pos, a, APPROACH.viaM), a + Math.PI / 2, side)) : null;
    if (via?.verdict === 'unreachable') continue;
    const way: Way = { via: via?.point ?? null, stand: stand.point, angle: deg };
    const c = costOf(world, u, t, way, others, facing);
    if (c < bc) { bc = c; best = way; }
  }
  return best;
}

interface Kept { way: Way; target: number; x: number; z: number; at: number; turned: boolean }
const kept = new WeakMap<Unit, Kept>();

/** Next point on `u`'s way to `t` (planned once, kept while the enemy stays put). */
export function wayPoint(world: World, u: Unit, t: Unit, rank: number): V2 {
  let k = kept.get(u);
  if (!k || k.target !== t.id || world.time - k.at > APPROACH.keepS || Math.hypot(k.x - t.pos.x, k.z - t.pos.z) > APPROACH.moveM) {
    // Once past the turn-in point the way goes straight on: a new plan must not lead it round again.
    k = { way: planWay(world, u, t, rank), target: t.id, x: t.pos.x, z: t.pos.z, at: world.time, turned: false };
    kept.set(u, k);
  }
  if (k.way.via && !k.turned && dist(u.pos, k.way.via) < 12) k.turned = true;
  if (k.way.via && !k.turned) return k.way.via;
  return dist(u.pos, k.way.stand) < 6 ? t.pos : k.way.stand;
}

/** Bearing (deg off straight) of the way `u` is on, null: none. */
export const wayAngle = (u: Unit): number | null => kept.get(u)?.way.angle ?? null;
