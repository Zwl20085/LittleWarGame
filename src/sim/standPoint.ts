import { deckDest } from './deckLane';
import { STAND } from './goalTable';
import type { NavGrid } from './nav';
import { Ground } from './terrain';
import { offTrench, onTrenchCell } from './navWorks';
import type { Fort, Unit } from './types';
import { dist, type V2 } from './vec';
import { segDist } from './works';
import type { World } from './world';

export { goalState, type GoalStatus } from './goalState';

/**
 * 5.2 the one reachability service (docs/AI_DESIGN.md section 5): the nearest point to `wanted` where `unit` can stand
 * and which it can reach from where it is. Before, moveTo ran four snaps in a row (own ground, out of houses, off trench
 * bands, onto the deck), each of which could undo the one before, moved the goal up to 600 m and told nobody: a squad sent
 * to occupy stood short of the capture radius for the whole errand. Now every rule is part of one test (`stands`) that
 * the answer passes, and the answer says how far it is from what was asked.
 */
export type StandVerdict = 'ok' | 'moved' | 'unreachable';

export interface StandPoint {
  readonly point: V2;
  /** `ok`: the wanted point itself; `moved`: within `withinM` of it; `unreachable`: nothing that near (`point` is the best there is). */
  readonly verdict: StandVerdict;
  readonly movedM: number;
}

export interface StandOpts {
  /** How far from the wanted point still serves the order (e.g. the capture radius); default STAND.withinM. */
  readonly withinM?: number;
}

type StandUnit = Pick<Unit, 'pos' | 'def'>;

/** The connected ground `u` moves on; 0 = it squeezed into a small pocket (or stands nowhere): not held to it, so it can get out. */
export function groundOf(nav: Pick<NavGrid, 'regionFrom' | 'regionCells'>, from: V2): number {
  const r = nav.regionFrom(from);
  return r !== 0 && nav.regionCells(r) >= STAND.minCells ? r : 0;
}

/** Can a unit of `u`'s class on connected ground `region` (0 = any) stand at `p`? */
function stands(world: World, u: Unit, nav: NavGrid, region: number, p: V2): boolean {
  const own = region === 0 ? nav.passableXZ(p.x, p.z) : nav.regionAt(p) === region;
  if (!own || !world.terrain.inBounds(p.x, p.z) || world.terrain.buildingH(p.x, p.z) > 0) return false;
  if (u.def.kind === 'vehicle' && onTrenchCell(world.terrain, p)) return false;
  // 6.0: nobody is told to stand in a ford (riverProfile.ts): it is waded through, slow and exposed.
  if (world.terrain.groundAt(p.x, p.z) === Ground.Ford) return false;
  // 6.0: nobody is told to stand in its own side's wire or minefield (a post, a slot, an assembly place).
  if (inOwnObstacle(world, u.owner, p)) return false;
  return deckDest(world, u, p) === p;
}

/** The finished or planned wire sections and minefields of each side (looked up once a game second). */
const obstacleCache = new WeakMap<World, { at: number; n: number; by: Map<number, Fort[]> }>();
/** Is `p` in a wire belt or a minefield of `owner`'s own (STAND.obstaclePadM round it)? */
export function inOwnObstacle(world: World, owner: number, p: V2): boolean {
  let c = obstacleCache.get(world);
  if (!c || c.at !== Math.floor(world.time) || c.n !== world.forts.length) {
    const by = new Map<number, Fort[]>();
    for (const w of world.forts) if ((w.kind === 'wire' || w.kind === 'minefield') && w.hp > 0) { const l = by.get(w.owner); if (l) l.push(w); else by.set(w.owner, [w]); }
    obstacleCache.set(world, (c = { at: Math.floor(world.time), n: world.forts.length, by }));
  }
  const list = c.by.get(owner);
  if (!list) return false;
  for (const w of list) {
    const a = w.start ?? w.pos;
    const b = w.end ?? w.pos;
    // (a belt is a strip start -> end; a field without ends a disc of its length)
    const half = w.start && w.end ? STAND.obstacleHalfM : Math.max(STAND.obstacleHalfM, (w.length ?? 0) / 2);
    if (segDist(p, a, b) <= half + STAND.obstaclePadM) return true;
  }
  return false;
}

/** The snaps one after another: own ground, out of a house, off a trench band, onto the deck (the answer is tested again as a whole). */
function snapped(world: World, u: Unit, nav: NavGrid, region: number, wanted: V2): V2 | null {
  const own = region === 0 ? nav.nearestPassable(wanted, STAND.searchM) : nav.reachableNear(wanted, region, STAND.searchM);
  if (!own) return null;
  const out = world.terrain.freeNear(own, STAND.houseM);
  return deckDest(world, u, u.def.kind === 'vehicle' ? offTrench(world, nav, out) : out);
}

/** The nearest cell centre within `maxM` of `p` where `ok` holds, or null (ties: raster order). */
function nearestCell(nav: NavGrid, p: V2, maxM: number, ok: (q: V2) => boolean): V2 | null {
  const c = nav.cell;
  const ci = Math.round(p.x / c);
  const cj = Math.round(p.z / c);
  const n = Math.ceil(maxM / c);
  let best: V2 | null = null;
  let bd = maxM;
  for (let j = Math.max(0, cj - n); j <= Math.min(nav.nz - 1, cj + n); j++) {
    for (let i = Math.max(0, ci - n); i <= Math.min(nav.nx - 1, ci + n); i++) {
      const q = { x: i * c, z: j * c };
      const d = dist(q, p);
      if (d < bd && ok(q)) {
        bd = d;
        best = q;
      }
    }
  }
  return best;
}

/** The first point on the straight way back from `p` to `from` where `ok` holds, or null. */
function walkBack(from: V2, p: V2, ok: (q: V2) => boolean): V2 | null {
  const d = dist(from, p);
  for (let k = STAND.searchM; k < d; k += STAND.backStepM) {
    const q = { x: p.x + ((from.x - p.x) * k) / d, z: p.z + ((from.z - p.z) * k) / d };
    if (ok(q)) return q;
  }
  return null;
}

/**
 * Where `u` can stand for an order to `wanted` (see the file comment). Read-only and deterministic; cost when the wanted
 * point is good: a few cell lookups; else one search of the cells within STAND.searchM.
 */
export function standPoint(world: World, u: Unit, wanted: V2, opts?: StandOpts): StandPoint {
  const within = opts?.withinM ?? STAND.withinM;
  if (u.fixed) return result(u.pos, wanted, within);
  const nav = world.navFor(u);
  const region = groundOf(nav, u.pos);
  const ok = (p: V2): boolean => stands(world, u, nav, region, p);
  if (ok(wanted)) return { point: { x: wanted.x, z: wanted.z }, verdict: 'ok', movedM: 0 };
  const s = snapped(world, u, nav, region, wanted);
  const chain = s && ok(s) ? s : null;
  // The chain's answer may lie farther out than need be (each snap starts from the last): then the cells round the point.
  const near = chain && dist(chain, wanted) <= Math.min(within, STAND.houseM) ? null : nearestCell(nav, wanted, STAND.searchM, ok);
  const best = chain && (!near || dist(chain, wanted) <= dist(near, wanted)) ? chain : near;
  return result(best ?? walkBack(u.pos, wanted, ok) ?? u.pos, wanted, within);
}

/**
 * Can `u` stand at exactly `p`, and get there from where it is (standPoint's verdict 'ok', without the search for
 * another point)? For searches over many candidate spots (tacticsHeight.standable): a few cell lookups each.
 */
export function standsAt(world: World, u: Unit, p: V2): boolean {
  if (u.fixed) return false;
  const nav = world.navFor(u);
  return stands(world, u, nav, groundOf(nav, u.pos), p);
}

function result(p: V2, wanted: V2, within: number): StandPoint {
  const movedM = dist(p, wanted);
  return { point: { x: p.x, z: p.z }, verdict: movedM < 1e-6 ? 'ok' : movedM <= within ? 'moved' : 'unreachable', movedM };
}

/**
 * A formation slot for a unit standing at `from`, whatever its class (formation.disperseFront): the slot itself, or the
 * nearest own ground. A manning post (house room, trench bay: `post`) is kept while own ground lies within
 * STAND.postReachM of it, i.e. it can be entered.
 */
export function standSlot(world: World, u: StandUnit, slot: V2, post: () => boolean): V2 {
  const nav = world.navFor(u as Unit);
  const region = groundOf(nav, u.pos);
  if (region === 0 || nav.regionAt(slot) === region) return slot;
  if (post() && nav.reachableNear(slot, region, STAND.postReachM)) return slot;
  return nav.reachableNear(slot, region, STAND.searchM) ?? walkBack(u.pos, slot, (p) => nav.regionAt(p) === region) ?? { x: u.pos.x, z: u.pos.z };
}
