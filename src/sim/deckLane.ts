import { bridgesNear } from './column';
import { COLUMN } from './formationTable';
import { acrossOf, alongOf, crossingOf, DECK_LANE, deckPoint as at, overRiver, spanOf, type AnyDeck } from './deckGeom';
import { crossingAhead, DECK_TRAFFIC, DECK_TRAFFIC_AB, deckLimit, decksBy, laneOf, mouthOf, twoWay } from './deckTraffic';
import { fileSide } from './files';
import { Ground, type Bridge } from './terrain';
import type { Unit } from './types';
import { clamp, type V2 } from './vec';
import type { World } from './world';

export { DECK_LANE };

/**
 * 5.1 nobody leaves the deck. The causeway a road leaves across a river is 16-24 m of walkable cells (the 8 m
 * nav grid), the drawn decks are 5.8-9 m wide: 55-65 % of the squads over a river were beside the deck, up to
 * 13 m from its axis, some on water cells (.probe/5.1/jam, the tree before the speed scale does the same). Now:
 * - Route: where a route crosses a deck its vertices over the river are replaced by up to two points on the near bank and one on the far,
 *   on the axis for vehicles and on the unit's foot lane (COLUMN.footLaneM, the side of its march file).
 * - Goal: a destination over the river is moved onto the deck.
 * - Step: over the river neither a move nor a separation push takes a unit farther from the axis than its limit; along
 *   the river it does not cut across a strip of open water inside a walkable cell.
 *   The banks are left alone: a limit there held squads whose way turns along the bank and drew them back on the deck.
 */
export const DECK_LANE_AB = { on: true };

/**
 * 6.0 stage E (the arbiter round): a foot unit whose route turns off to one side straight after the deck takes the
 * lane of that side, whatever its march file. Before, the lane came from the march file alone: a squad of the left
 * file bound for a place to the right cut across the right file at the far mouth (tests/bridgeLanes51: 3.6 m between
 * two squads at the end of a 61 m deck, the leader slowed by its turn and the other file at full pace). A route that
 * goes on within `exitTurnShare` of the axis (a road that runs on) keeps the lane of its file: both lanes stay in use.
 */
export const DECK_EXIT = {
  /** The route turns off when its first point beyond the far mouth lies farther from the axis than the lane + this x its way beyond the mouth. */
  exitTurnShare: 0.35,
} as const;

/** The lane side (+1 / -1 across the axis) a foot unit takes over deck `b` on route `pts` crossing it as `c`; `fileSide`: the side of its march file. */
function footLaneSide(b: Bridge, pts: readonly V2[], c: { readonly to: number; readonly dir: number }, e: number, fileSide: number): number {
  const byFile = fileSide * c.dir;
  if (c.to >= pts.length) return byFile;
  const t = pts[c.to];
  const off = acrossOf(b, t.x, t.z);
  const beyond = Math.max(0, alongOf(b, t.x, t.z) * c.dir - e);
  return Math.abs(off) > COLUMN.footLaneM + DECK_EXIT.exitTurnShare * beyond ? Math.sign(off) : byFile;
}

/** Metres (signed) `p` is beyond the unit's limit on the deck it is over, and that deck; null when it is within it or on land. */
function beyond(world: World, u: Unit, p: V2): { readonly deck: Bridge; readonly by: number } | null {
  const near = bridgesNear(world, p.x, p.z);
  if (near.length === 0) return null;
  const deck = near.find((b) => overRiver(b, p.x, p.z));
  if (!deck) return null;
  const across = acrossOf(deck, p.x, p.z);
  const lim = deckLimit(deck, u);
  return Math.abs(across) <= lim ? null : { deck, by: across - Math.sign(across) * lim };
}

/**
 * `walk` for a detour of `u`: over a river only what lies within its limit on the deck. keepFooting holds the unit there, so a corner
 * farther out was never reached: it stood 2 m short of it until the watchdog's new plan, 20 s later, and the traffic behind it too.
 */
export function deckWalk(world: World, u: Unit, walk: (x: number, z: number) => boolean): (x: number, z: number) => boolean {
  if (!DECK_LANE_AB.on || bridgesNear(world, u.pos.x, u.pos.z).length === 0 || beyond(world, u, u.pos)) return walk;
  return (x, z) => walk(x, z) && !beyond(world, u, { x, z });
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
  if (t.groundAt(dest.x, dest.z) !== Ground.Water) return dest;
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
  const q = b ? toward(world, u, u.pos, b.deck, clamp(b.by, -DECK_LANE.pushM, DECK_LANE.pushM)) : alongWater(world, u, x0, z0);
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

/** How far along the axis a crossing towards `dir` ends that goes on to `next`: the mouth, or short of it where the route turns off before. */
const offAt = (b: AnyDeck, next: V2, dir: number): number => clamp(alongOf(b, next.x, next.z) * dir, spanOf(b) + DECK_LANE.edgeM, mouthOf(b));

/** How far along the axis the points on the near bank lie: two, since turning in up to 5 m before the first a unit would still be beside the deck at the water. */
const onBank = (b: AnyDeck): number[] => [-mouthOf(b), -(spanOf(b) + DECK_LANE.edgeM)];

/**
 * Has `u`, in line with the deck, the point `x` of the near bank behind it? Sent back to the mouth, a unit that waited at the water
 * turned about and stood in the way of the one it waited for. (From beside the deck it still has to come round by both.)
 */
const behind = (b: AnyDeck, u: Unit, dir: number, x: number): boolean =>
  Math.abs(acrossOf(b, u.pos.x, u.pos.z)) <= DECK_LANE.causewayM && x <= alongOf(b, u.pos.x, u.pos.z) * dir;

/** `pts` with its crossing of deck `b` laid on the deck; `pts` itself when it does not cross it. */
function overDeck(world: World, u: Unit, b: Bridge, pts: readonly V2[], side: number): readonly V2[] {
  const e = mouthOf(b);
  const lim = deckLimit(b, u);
  const c = crossingOf(b, u.pos, pts, e);
  if (!c) return pts;
  // 5.2 traffic both ways: the right-hand lane; else vehicles on the axis, foot in both lanes by its march file.
  const across = twoWay(world, u, b) ? c.dir * laneOf(world, b, u) : u.def.kind === 'vehicle' ? 0 : footLaneSide(b, pts, c, e, side) * COLUMN.footLaneM;
  const last = pts[pts.length - 1];
  // A route that ends between the banks ends on the deck, in line with its goal.
  const end = c.to < pts.length ? at(b, c.dir * offAt(b, pts[c.to], c.dir), across) : at(b, alongOf(b, last.x, last.z), clamp(acrossOf(b, last.x, last.z), -lim, lim));
  const laid: V2[] = [...(c.enter ? onBank(b).filter((x) => c.from > 0 || !behind(b, u, c.dir, x)).map((x) => at(b, c.dir * x, across)) : []), end];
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

/** The route (array) of a unit and the decks its lane was laid on in it: once per plan and deck. */
const laid = new WeakMap<Unit, { readonly path: readonly V2[]; readonly decks: readonly AnyDeck[] }>();

/**
 * Every DECK_TRAFFIC.checkTicks of a walking unit (movement.ts): traffic has come up the other way since its route was
 * planned, so the rest of it is laid on the right-hand lane of the deck ahead (or underfoot).
 */
export function laneTick(world: World, u: Unit): void {
  if (!DECK_TRAFFIC_AB.on || !DECK_LANE_AB.on || (world.tick + u.id) % DECK_TRAFFIC.checkTicks !== 0 || u.path.length <= u.pathIdx) return;
  for (const b of decksBy(world, u, bridgesNear(world, u.pos.x, u.pos.z))) {
    const was = laid.get(u);
    const done = was && was.path === u.path ? was.decks : [];
    if (done.includes(b) || !twoWay(world, u, b)) continue;
    const path = onOwnLane(world, u, b);
    if (path) {
      u.path = path;
      u.pathIdx = 0;
      u.legCheckIdx = -1;
    }
    laid.set(u, { path: u.path, decks: [...done, b] });
    return;
  }
}

/** The rest of `u`'s route with its crossing of `b` on the right-hand lane, or null (it does not cross, or cannot walk there). */
function onOwnLane(world: World, u: Unit, b: AnyDeck): V2[] | null {
  const c = crossingAhead(world, u, b);
  if (!c) return null;
  const rest = u.path.slice(u.pathIdx);
  const e = mouthOf(b);
  const across = c.dir * laneOf(world, b, u);
  const a = alongOf(b, u.pos.x, u.pos.z) * c.dir;
  // Short of the water: onto the deck from the bank; over it: across to the lane within shiftM.
  const start = c.enter ? onBank(b).filter((x) => x > a) : [];
  const shift = !c.enter && a + DECK_TRAFFIC.shiftM < e ? [a + DECK_TRAFFIC.shiftM] : [];
  // A route that ends between the banks keeps its end.
  const over = [...start, ...shift, ...(c.to < rest.length ? [offAt(b, rest[c.to], c.dir)] : [])].map((x) => at(b, x * c.dir, across));
  if (over.some((p) => !standable(world, u, p))) return null;
  const tail = c.to < rest.length ? rest.slice(c.to) : rest.slice(-1);
  return [...rest.slice(0, c.from), ...over, ...tail];
}
