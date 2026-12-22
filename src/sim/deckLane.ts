import { bridgesNear } from './column';
import { COLUMN } from './formationTable';
import { fileSide } from './files';
import { type Bridge } from './terrain';
import type { Unit } from './types';
import { clamp, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 nobody leaves the deck. The causeway a road leaves across a river is 16-24 m of walkable cells (the 8 m
 * nav grid), the drawn decks are 5.8-9 m wide: 55-65 % of the squads over a river were beside the deck, up to
 * 13 m from its axis, some on water cells (.probe/5.1/jam, the tree before the speed scale does the same). Now:
 * - Route: where a route crosses a deck its vertices over the river are replaced by one point at each bank,
 *   on the axis for vehicles and on the unit's foot lane (COLUMN.footLaneM, the side of its march file).
 * - Step: over the river neither a move nor a separation push takes a unit farther from the axis than its limit.
 *   The banks are left alone: a limit there held squads whose way turns along the bank and drew them back on the deck.
 */
export const DECK_LANE_AB = { on: true };

export const DECK_LANE = {
  /** Farthest a unit's centre may be from the deck's axis over the river (m): foot (its lane + 0.4), vehicles. */
  footM: COLUMN.footLaneM + 0.4,
  vehicleM: 1.5,
  /** A bridge's length covers this much bank at each end (m; terrain.ts: river width + 14), a pontoon's less. */
  bankM: 7,
  pontoonBankM: 3,
  /** The causeway's walkable cells end within this of the axis over the river (m): farther out is not this crossing. */
  causewayM: 12,
  /** A route leg this near the axis at the river's middle crosses this deck (m). */
  reachM: 16,
  /** The two route points stand this far outside the water (m): a unit turns off up to 5 m before a waypoint, and across the other lane if that is still on the deck. */
  mouthM: 9,
  /** Longest sideways correction of one push (m): as movement.separate. */
  pushM: 0.4,
} as const;

const limitOf = (u: Unit): number => (u.def.kind === 'vehicle' ? DECK_LANE.vehicleM : DECK_LANE.footM);
/** Half the length over the river. */
const spanOf = (b: Bridge): number => Math.max(2, b.length / 2 - (b.kind === 'pontoon' ? DECK_LANE.pontoonBankM : DECK_LANE.bankM));
const alongOf = (b: Bridge, x: number, z: number): number => (x - b.x) * Math.cos(b.angle) + (z - b.z) * Math.sin(b.angle);
const acrossOf = (b: Bridge, x: number, z: number): number => -(x - b.x) * Math.sin(b.angle) + (z - b.z) * Math.cos(b.angle);
const at = (b: Bridge, along: number, across: number): V2 => ({
  x: b.x + Math.cos(b.angle) * along - Math.sin(b.angle) * across,
  z: b.z + Math.sin(b.angle) * along + Math.cos(b.angle) * across,
});

/** On the causeway of `b`, over the river. */
const overRiver = (b: Bridge, x: number, z: number): boolean =>
  Math.abs(alongOf(b, x, z)) <= spanOf(b) && Math.abs(acrossOf(b, x, z)) <= DECK_LANE.causewayM;

/**
 * Keep `p` (the unit's next position) on the deck it is crossing: moved toward the axis by at most `maxM`.
 * Mutates `p` (hot path, called per step). True when it moved it.
 */
export function keepOnDeck(world: World, u: Unit, p: V2, maxM: number): boolean {
  if (!DECK_LANE_AB.on) return false;
  const near = bridgesNear(world, p.x, p.z);
  if (near.length === 0) return false;
  const deck = near.find((b) => overRiver(b, p.x, p.z));
  if (!deck) return false;
  const lim = limitOf(u);
  const across = acrossOf(deck, p.x, p.z);
  if (Math.abs(across) <= lim) return false;
  const s = clamp(across - Math.sign(across) * lim, -maxM, maxM);
  const x = p.x + Math.sin(deck.angle) * s;
  const z = p.z - Math.cos(deck.angle) * s;
  if (!world.navFor(u).walkableXZ(x, z) || world.terrain.buildingH(x, z) > 0) return false;
  p.x = x;
  p.z = z;
  return true;
}

/** A route's crossing of a deck: points from..to-1 lie between the banks; `dir` +1 / -1 along the axis. */
interface Crossing { readonly from: number; readonly to: number; readonly dir: number; readonly enter: boolean }

/**
 * Where the route start, pts... crosses deck `b`: the leg over the river's middle within reach of the axis, widened to
 * the banks whatever angle the legs beside it have; or, for a unit already on the deck, the way it leaves. Null = none.
 */
function crossingOf(b: Bridge, start: V2, pts: readonly V2[], e: number): Crossing | null {
  const along = (i: number): number => (i < 0 ? alongOf(b, start.x, start.z) : alongOf(b, pts[i].x, pts[i].z));
  const across = (i: number): number => (i < 0 ? acrossOf(b, start.x, start.z) : acrossOf(b, pts[i].x, pts[i].z));
  const standing = overRiver(b, start.x, start.z);
  let mid = -1;
  let dir = 0;
  for (let i = 0; i < pts.length && mid < 0; i++) {
    const a0 = along(i - 1);
    const a1 = along(i);
    if ((a0 < 0) === (a1 < 0)) continue;
    if (Math.abs(across(i - 1) + ((across(i) - across(i - 1)) * a0) / (a0 - a1)) > DECK_LANE.reachM) continue;
    mid = i;
    dir = a1 > a0 ? 1 : -1;
  }
  if (mid < 0) {
    // Past the middle already: it leaves by the bank its route goes to.
    if (!standing) return null;
    mid = pts.findIndex((_, i) => Math.abs(along(i)) >= e);
    if (mid < 0) return null;
    dir = Math.sign(along(mid));
  }
  let from = mid;
  while (from > 0 && along(from - 1) * dir > -e) from--;
  let to = mid;
  while (to < pts.length && along(to) * dir < e) to++;
  return { from, to, dir, enter: !(from === 0 && standing) };
}

/** `pts` with its crossing of deck `b` laid on the deck; `pts` itself when it does not cross it. */
function overDeck(world: World, u: Unit, b: Bridge, pts: readonly V2[], side: number): readonly V2[] {
  const e = spanOf(b) + DECK_LANE.mouthM;
  const lim = limitOf(u);
  const c = crossingOf(b, u.pos, pts, e);
  if (!c) return pts;
  const across = u.def.kind === 'vehicle' ? 0 : side * c.dir * COLUMN.footLaneM;
  const last = pts[pts.length - 1];
  // A route that ends between the banks ends on the deck, in line with its goal.
  const end = c.to < pts.length ? at(b, c.dir * e, across) : at(b, alongOf(b, last.x, last.z), clamp(acrossOf(b, last.x, last.z), -lim, lim));
  const laid: V2[] = c.enter ? [at(b, -c.dir * e, across), end] : [end];
  const nav = world.navFor(u);
  if (laid.some((p) => !nav.walkableXZ(p.x, p.z) || world.terrain.buildingH(p.x, p.z) > 0)) return pts;
  return [...pts.slice(0, c.from), ...laid, ...pts.slice(c.to)];
}

/** `u`'s planned route with every deck it crosses walked on the deck (see the file comment); `dest` picks its march file. */
export function deckRoute(world: World, u: Unit, pts: V2[], dest: V2): V2[] {
  if (!DECK_LANE_AB.on || pts.length === 0) return pts;
  let out: readonly V2[] = pts;
  let side = 0;
  for (const b of world.terrain.bridges) {
    if (!touches(b, u.pos, pts)) continue;
    if (side === 0) side = u.def.kind === 'vehicle' ? 1 : fileSide(world, u, dest);
    out = overDeck(world, u, b, out, side);
  }
  return out === pts ? pts : [...out];
}

/** Cheap reject: some leg's bounding box comes within reach of the deck. */
function touches(b: Bridge, start: V2, pts: readonly V2[]): boolean {
  const r = b.length / 2 + DECK_LANE.reachM;
  let p = start;
  for (const q of pts) {
    if (Math.min(p.x, q.x) <= b.x + r && Math.max(p.x, q.x) >= b.x - r && Math.min(p.z, q.z) <= b.z + r && Math.max(p.z, q.z) >= b.z - r) return true;
    p = q;
  }
  return false;
}
