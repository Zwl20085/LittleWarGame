import { bridgesNear } from './column';
import { COLUMN } from './formationTable';
import { fileSide } from './files';
import { Ground, type Bridge } from './terrain';
import type { Unit } from './types';
import { clamp, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 nobody leaves the deck. The causeway a road leaves across a river is 16-24 m of walkable cells (the 8 m
 * nav grid), the drawn decks are 5.8-9 m wide: 55-65 % of the squads over a river were beside the deck, up to
 * 13 m from its axis, some on water cells (.probe/5.1/jam, the tree before the speed scale does the same). Now:
 * - Route: where a route crosses a deck its vertices over the river are replaced by two points on the near bank and one on the far,
 *   on the axis for vehicles and on the unit's foot lane (COLUMN.footLaneM, the side of its march file).
 * - Goal: a destination over the river is moved onto the deck.
 * - Step: over the river neither a move nor a separation push takes a unit farther from the axis than its limit; along
 *   the river it does not cut across a strip of open water inside a walkable cell (switch `dry`).
 *   The banks are left alone: a limit there held squads whose way turns along the bank and drew them back on the deck.
 */
export const DECK_LANE_AB = { on: true, dry: true };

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
  mouthM: 12,
  /** The second point on the near bank, this far outside the water (m). */
  edgeM: 1,
  /** Longest sideways correction of one sub-step (m): about a sub-step's walk at the 3.0 movement scale. */
  pushM: 0.45,
  /** A step along water keeps going when its smaller part is at least this share of the larger. */
  slideShare: 0.15,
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

/** Metres (signed) `p` is beyond the unit's limit on the deck it is over, and that deck; null when it is within it or on land. */
function beyond(world: World, u: Unit, p: V2): { readonly deck: Bridge; readonly by: number } | null {
  const deck = bridgesNear(world, p.x, p.z).find((b) => overRiver(b, p.x, p.z));
  if (!deck) return null;
  const across = acrossOf(deck, p.x, p.z);
  const lim = limitOf(u);
  return Math.abs(across) <= lim ? null : { deck, by: across - Math.sign(across) * lim };
}

/** `p` moved toward the axis of `deck` by `by` m, or null where a unit cannot stand. */
function toward(world: World, u: Unit, p: V2, deck: Bridge, by: number): V2 | null {
  const q = { x: p.x + Math.sin(deck.angle) * by, z: p.z - Math.cos(deck.angle) * by };
  return standable(world, u, q) ? q : null;
}

const standable = (world: World, u: Unit, p: V2): boolean => world.navFor(u).walkableXZ(p.x, p.z) && world.terrain.buildingH(p.x, p.z) === 0;

/** Centre of the nav cell of (x, z): the point its walkability was judged at, so dry when the cell is walkable. */
const cellCentre = (v: number, cell: number): number => (Math.floor(v / cell) + 0.5) * cell;

/** A goal over the river, on the deck; one on the water strip of a walkable cell, on that cell's dry middle. */
export function deckDest(world: World, u: Unit, dest: V2): V2 {
  if (!DECK_LANE_AB.on) return dest;
  const b = beyond(world, u, dest);
  if (b) return toward(world, u, dest, b.deck, b.by) ?? dest;
  const t = world.terrain;
  if (!DECK_LANE_AB.dry || t.groundAt(dest.x, dest.z) !== Ground.Water) return dest;
  const cell = world.navFor(u).cell;
  const q = { x: cellCentre(dest.x, cell), z: cellCentre(dest.z, cell) };
  return t.groundAt(q.x, q.z) !== Ground.Water && standable(world, u, q) ? q : dest;
}

/**
 * After every movement sub-step (walking, wall slides, separation, standing): `u`, which was at (x0, z0), is brought
 * back toward the deck it is over, by DECK_LANE.pushM at most; elsewhere it does not cut a corner of open water (nav
 * cells are 8 m, water cells 4 m: a walkable cell can hold a strip of river) while it can go along it.
 */
export function keepFooting(world: World, u: Unit, x0: number, z0: number): void {
  if (!DECK_LANE_AB.on) return;
  const b = beyond(world, u, u.pos);
  const q = b ? toward(world, u, u.pos, b.deck, clamp(b.by, -DECK_LANE.pushM, DECK_LANE.pushM)) : DECK_LANE_AB.dry ? alongWater(world, u, x0, z0) : null;
  if (!q) return;
  u.pos.x = q.x;
  u.pos.z = q.z;
}

/** The step's x or z part alone (cells are axis-aligned) when the whole step enters a water cell; null = keep the step. */
function alongWater(world: World, u: Unit, x0: number, z0: number): V2 | null {
  const t = world.terrain;
  if ((u.pos.x === x0 && u.pos.z === z0) || t.groundAt(u.pos.x, u.pos.z) !== Ground.Water || t.groundAt(x0, z0) === Ground.Water) return null;
  const dx = Math.abs(u.pos.x - x0);
  const dz = Math.abs(u.pos.z - z0);
  const dry = (p: V2): boolean => t.groundAt(p.x, p.z) !== Ground.Water && standable(world, u, p);
  if (Math.min(dx, dz) >= DECK_LANE.slideShare * Math.max(dx, dz)) {
    const parts = [{ x: u.pos.x, z: z0 }, { x: x0, z: u.pos.z }];
    const p = (dx >= dz ? parts : parts.reverse()).find(dry);
    if (p) return p;
  }
  // Head-on into the strip: sideways to the line of the cell middles (dry), and only there straight on.
  const cell = world.navFor(u).cell;
  const step = Math.hypot(dx, dz);
  const off = dx >= dz ? cellCentre(z0, cell) - z0 : cellCentre(x0, cell) - x0;
  if (Math.abs(off) < 1) return null;
  const by = clamp(off, -step, step);
  const p = dx >= dz ? { x: x0, z: z0 + by } : { x: x0 + by, z: z0 };
  return dry(p) ? p : null;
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
  // Two points on the near bank: turning in up to 5 m before the first, a unit would still be beside the deck at the water.
  const laid: V2[] = c.enter ? [at(b, -c.dir * e, across), at(b, -c.dir * (spanOf(b) + DECK_LANE.edgeM), across), end] : [end];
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
