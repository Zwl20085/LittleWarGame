import { inPoly } from '../envelop';
import { routeContract } from '../sectorAxis';
import { cellOf, cellPos, denyRadii, staticGrid, truckFlood, type StaticGrid } from '../supplyField';
import type { Faction, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { groupsOf } from './battleGroups';
import type { Area } from './contracts';

/**
 * 6.0 IS THE POCKET_CLOSED CLOSED? Asked by the force plan at the look of an envelopment in its closing phase (and while it is
 * sealed), never per think. A pocket is not closed because the arms have reported `done`: it is closed when the body in it
 * has no way to its own capital or its own places that nobody of ours stands on.
 *
 * THE WAYS OUT are found on the ground, one after the other: the shortest way on foot from the body to a goal of its side;
 * where it passes the ring is its GATE; the gate is shut (as wide as one group stands) and the next way is looked for. Twice:
 *   - round what our groups deny where they stand: a way that is left is OPEN;
 *   - without our groups: a way they deny somewhere between the body and its goal (at the gate, at a bridge) is HELD, and by whom.
 * The denial is that of the supply field (supplyField.denyRadii), and only a gap of less than `POCKET_CLOSED.gapM` between what two
 * of our units deny is no way out: `closed` here comes close to `cut off` there. (Not that field's table width, 240 m: a way
 * as wide as that is under fire, and a body walks out by it.)
 * The line between the two tails is our own front, not a way out. `pocketWays` is pure; `pocketClosed` reads the world.
 */
export const POCKET_CLOSED = {
  /** A group stands across this much of the ring to each side of a gate (m): the next way out is looked for beyond it. */
  gateHalfM: 200,
  /** Open ways looked for at most (what one look can send groups to), and held ones. */
  maxOpen: 4,
  maxHeld: 6,
  /** A gap between the denied ground of two of our units up to this wide lets nobody out (m; two cells of the grid). */
  gapM: 64,
  /** The depth of the area a group is given at a gate (m). */
  depthM: 150,
} as const;

export interface PocketInput {
  grid: StaticGrid;
  /** Each arm from its entry over its break-in to the junction (the last point of both). */
  arms: readonly [readonly V2[], readonly V2[]];
  /** The known fighting units of the enemy (wherever they stand: those inside the ring are the body). */
  enemy: readonly { id: number; pos: V2; worth: number }[];
  /** Our groups where their units STAND, each with the radius it denies; a unit on the march holds nothing. */
  ours: readonly { id: number; at: readonly { pos: V2; r: number }[] }[];
  /** Where the body wants to go: its capital, its side's places. Those inside the ring do not count. */
  goals: readonly { pos: V2; capital?: boolean }[];
  /** Can the body itself make this way (the route contract of its units)? Null: it cannot; else its march (s). Absent: the foot grid alone decides. */
  march?: (body: readonly number[], gate: V2, goal: V2) => number | null;
}
export interface WayOut {
  /** Where it passes the ring, and the ground there for a group that is to shut it: along the ring, facing the pocket. */
  gate: V2;
  area: Area;
  facing: number;
  goal: V2;
  capital: boolean;
  /** From the body to the goal (m); its march (s) where `march` was given. */
  routeM: number;
  marchS?: number;
  /** The groups of ours that deny it somewhere; empty: the way is open. */
  heldBy: number[];
}
export interface PocketAnswer {
  body: number[];
  worth: number;
  /** Somebody is inside and has no open way out. An empty ring is not a closed pocket. */
  closed: boolean;
  /** Open ways first, the shortest first. */
  ways: WayOut[];
  /** The way to send a group to; null: none is open. */
  open: WayOut | null;
  why: string;
}

export const ringOfArms = (arms: PocketInput['arms']): V2[] => [...arms[0], ...[...arms[1]].reverse().slice(1)];

export function pocketWays(inp: PocketInput): PocketAnswer {
  const g = inp.grid;
  const ring = ringOfArms(inp.arms);
  const inside = inp.enemy.filter((e) => inPoly(e.pos, ring)).sort((p, q) => p.id - q.id);
  const body = inside.map((e) => e.id);
  const worth = inside.reduce((n, e) => n + e.worth, 0);
  if (ring.length < 3 || inside.length === 0) return { body, worth, closed: false, ways: [], open: null, why: 'nobody known inside' };
  const goals = inp.goals.filter((q) => !inPoly(q.pos, ring));
  // (the foot grid through the truck flood: every cell costs its length)
  const n = g.nx * g.nz;
  const foot: StaticGrid = { ...g, truck: g.foot, truckOpen: g.footOpen, road: new Uint8Array(n).fill(1) };
  const disc = (out: Uint8Array, p: V2, r: number): void => {
    const [i0, i1] = [Math.max(0, Math.floor((p.x - r) / g.cell)), Math.min(g.nx - 1, Math.floor((p.x + r) / g.cell))];
    const [j0, j1] = [Math.max(0, Math.floor((p.z - r) / g.cell)), Math.min(g.nz - 1, Math.floor((p.z + r) / g.cell))];
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (Math.hypot((i + 0.5) * g.cell - p.x, (j + 0.5) * g.cell - p.z) <= r) out[j * g.nx + i] = 1;
  };
  // our own front, from tail to tail
  const front = new Uint8Array(n);
  const [t0, t1] = [ring[0], ring[ring.length - 1]];
  const steps = Math.max(1, Math.ceil(dist(t0, t1) / (g.cell / 2)));
  for (let k = 0; k <= steps; k++) disc(front, { x: t0.x + ((t1.x - t0.x) * k) / steps, z: t0.z + ((t1.z - t0.z) * k) / steps }, g.cell);
  const sources = [...new Set(inside.map((e) => cellOf(g, e.pos)))];
  for (const k of sources) front[k] = 0;
  const denied = front.slice();
  for (const o of inp.ours) for (const u of o.at) disc(denied, u.pos, u.r + POCKET_CLOSED.gapM / 2);
  // (where the body itself stands it is not denied: it fights there)
  for (const k of sources) denied[k] = 0;

  // Inside the ring, and its rim: the cells next to it that a way out steps on first.
  const inRing = new Uint8Array(n);
  const rim: number[] = [];
  const xs = ring.map((p) => p.x), zs = ring.map((p) => p.z);
  const [i0, i1] = [Math.max(1, Math.floor(Math.min(...xs) / g.cell) - 1), Math.min(g.nx - 2, Math.floor(Math.max(...xs) / g.cell) + 1)];
  const [j0, j1] = [Math.max(1, Math.floor(Math.min(...zs) / g.cell) - 1), Math.min(g.nz - 2, Math.floor(Math.max(...zs) / g.cell) + 1)];
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (inPoly(cellPos(g, j * g.nx + i), ring)) inRing[j * g.nx + i] = 1;
  for (const k of sources) inRing[k] = 1;
  for (let j = j0 - 1; j <= j1 + 1; j++) for (let i = i0 - 1; i <= i1 + 1; i++) {
    const k = j * g.nx + i;
    if (i < 0 || j < 0 || i >= g.nx || j >= g.nz || inRing[k]) continue;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) if (i + di >= 0 && j + dj >= 0 && i + di < g.nx && j + dj < g.nz && inRing[k + dj * g.nx + di] && rim[rim.length - 1] !== k) rim.push(k);
  }
  /** Our groups that deny a cell of the way. */
  const heldOn = (cells: readonly number[]): number[] =>
    inp.ours.filter((o) => o.at.some((u) => cells.some((q) => dist(u.pos, cellPos(g, q)) <= u.r + POCKET_CLOSED.gapM / 2))).map((o) => o.id).sort((p, q) => p - q);
  const back = (k: number, parent: Int32Array): number[] => { const out: number[] = []; for (let q = k; q >= 0; q = parent[q]) out.push(q); return out; };
  /** One flood over the ground outside, from all goals at once; then per way one inside the ring only. */
  const look = (wall: Uint8Array, max: number, holders: boolean): WayOut[] => {
    const outside = truckFlood(foot, null, goals.map((q) => cellOf(g, q.pos)), wall.map((v, k) => v | inRing[k]));
    const shut = new Uint8Array(n).fill(1);
    for (let k = 0; k < n; k++) if (inRing[k]) shut[k] = wall[k];
    for (const k of rim) shut[k] = wall[k] || outside.cost[k] === Infinity ? 1 : 0;
    const found: WayOut[] = [];
    // (a gate the body cannot pass is shut and costs a look: bounded)
    for (let tries = 0; tries < max * 2 && found.length < max; tries++) {
      const f = truckFlood(foot, null, sources, shut);
      let r = -1;
      for (const k of rim) if (f.cost[k] + outside.cost[k] < (r < 0 ? Infinity : f.cost[r] + outside.cost[r])) r = k;
      if (r < 0) break;
      const gate = cellPos(g, r);
      const to = goals[outside.src[r]];
      const near = inside.filter((e) => cellOf(g, e.pos) === sources[f.src[r]]).map((e) => e.id);
      const s = inp.march ? inp.march(near, gate, to.pos) : null;
      if (s !== null || !inp.march) found.push({
        gate, ...across(ring, gate), goal: { ...to.pos }, capital: !!to.capital, routeM: f.cost[r] + outside.cost[r], ...(s !== null ? { marchS: s } : {}),
        heldBy: holders ? heldOn([...back(r, f.parent), ...back(r, outside.parent)]) : [],
      });
      disc(shut, gate, POCKET_CLOSED.gateHalfM);
      for (const q of sources) if (!wall[q]) shut[q] = 0;
    }
    return found;
  };
  const open = look(denied, POCKET_CLOSED.maxOpen, false);
  const held = look(front, POCKET_CLOSED.maxHeld, true).filter((w) => w.heldBy.length > 0);
  const first = open[0] ?? null;
  return {
    body, worth, closed: !first, ways: [...open, ...held], open: first,
    why: first ? `${open.length} open, the shortest at ${Math.round(first.gate.x)},${Math.round(first.gate.z)}` : held.length > 0 ? `${held.length} ways, all held` : 'no way out on this ground',
  };
}

/** The ground at a gate: along the nearest stretch of the two arms, facing the pocket. */
function across(ring: readonly V2[], gate: V2): { area: Area; facing: number } {
  let best = Infinity;
  let dir = { x: 0, z: 1 };
  for (let i = 0; i + 1 < ring.length; i++) {
    const [a, b] = [ring[i], ring[i + 1]];
    const len = dist(a, b);
    if (len < 1) continue;
    const t = Math.max(0, Math.min(1, ((gate.x - a.x) * (b.x - a.x) + (gate.z - a.z) * (b.z - a.z)) / (len * len)));
    const d = dist(gate, { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t });
    if (d < best) { best = d; dir = { x: (b.x - a.x) / len, z: (b.z - a.z) / len }; }
  }
  const h = POCKET_CLOSED.gateHalfM;
  const area: Area = { a: { x: gate.x - dir.x * h, z: gate.z - dir.z * h }, b: { x: gate.x + dir.x * h, z: gate.z + dir.z * h }, depthM: POCKET_CLOSED.depthM };
  const c = { x: ring.reduce((s, p) => s + p.x, 0) / ring.length, z: ring.reduce((s, p) => s + p.z, 0) / ring.length };
  const inward = (c.x - gate.x) * -dir.z + (c.z - gate.z) * dir.x >= 0 ? { x: -dir.z, z: dir.x } : { x: dir.z, z: -dir.x };
  return { area, facing: Math.atan2(inward.z, inward.x) };
}

/** The same, read from the world: what `f` knows of the enemy, where its own groups stand now. `worth`: the plan's measure of a unit. */
export function pocketClosed(world: World, f: Faction, arms: PocketInput['arms'], worth: (u: Unit) => number): PocketAnswer {
  const known = world.aliveUnits.filter((u) => u.hp > 0 && u.primary !== null && !u.fixed && world.isHostile(f.id, u.owner) && world.knows(f.id, u));
  const ring = ringOfArms(arms);
  const sides = new Set(known.filter((u) => inPoly(u.pos, ring)).map((u) => u.owner));
  return pocketWays({
    grid: staticGrid(world),
    arms,
    enemy: known.map((u) => ({ id: u.id, pos: u.pos, worth: worth(u) })),
    ours: groupsOf(world, f.id).map((g) => ({
      id: g.id,
      at: g.members.map((id) => world.units.get(id)).filter((u): u is Unit => !!u && u.hp > 0 && u.primary !== null && !u.routing && u.order6?.purpose !== 'move').map((u) => ({ pos: u.pos, r: denyRadii(u).deny })),
    })),
    goals: [...[...sides].map((s) => ({ pos: world.hqPos(s), capital: true })), ...world.objectives.filter((o) => sides.has(o.owner)).map((o) => ({ pos: o.pos }))],
    march: (body, gate, goal) => {
      const us = body.map((id) => world.units.get(id)).filter((u): u is Unit => !!u);
      const c = routeContract(world, us[0].pos, gate, us);
      if (!c.ok && c.reason !== 'tooFar') return null;
      const on = routeContract(world, gate, goal, us);
      return !on.ok && on.reason !== 'tooFar' ? null : c.marchS + c.crossS + on.marchS + on.crossS;
    },
  });
}
