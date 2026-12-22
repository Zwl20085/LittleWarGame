import type { V2 } from './vec';

/**
 * 5.1 the shared goal of a long route lies on the goal's own bank (.probe/5.1/crowd). Long routes share flow
 * fields whose goals are snapped to a 128 m lattice (nav.flowField), and the nearest lattice node of a goal beside a river
 * may be across the water: the route then ended on the wrong bank and was reported complete. Seed 11, 2280-2640 s,
 * bridge (2704, 1246) down: the storm lanes' via points just past the river, e.g. (2729, 1002), snapped to
 * (2688, 1024) on the near bank. Every squad walked to the bank, there got its real way round by the north bridge,
 * turned back, and as soon as its via point slid was sent to the bank again: 50-86 squads within 40 m for minutes.
 *
 * Now: the nearest lattice node with no deep water on the straight line to the goal, among the nodes within
 * `reach` lattice steps; none: the goal's own cell (a field of its own).
 */
export const GOAL_LATTICE = {
  /** Lattice step (m). */
  stepM: 128,
  /** Nodes tried round the nearest one (lattice steps each way). */
  reach: 1,
  /** A node farther than this from the goal is not used (m): the last stretch from it is a short local search. */
  maxM: 160,
  /** Sample step of the water test (m): under half the narrowest river. */
  sampleM: 6,
} as const;

/** A/B switch (scripts and tests): off = the nearest node, whichever bank it is on. */
export const GOAL_BANK_AB = { on: true };

/** Is there no `wet` point on the straight line a -> b (ends included)? */
export function dryLine(a: V2, b: V2, wet: (x: number, z: number) => boolean, stepM: number = GOAL_LATTICE.sampleM): boolean {
  const n = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / stepM));
  for (let k = 0; k <= n; k++) if (wet(a.x + ((b.x - a.x) * k) / n, a.z + ((b.z - a.z) * k) / n)) return false;
  return true;
}

/** The nearest lattice node of `goal`. */
export const nearestNode = (goal: V2, q: number = GOAL_LATTICE.stepM): V2 => ({ x: Math.round(goal.x / q) * q, z: Math.round(goal.z / q) * q });

/**
 * The lattice goal of `goal`: `cellOf(node)` (the passable cell a node stands for, or null) of the nearest
 * node whose cell has a dry line to the goal, or null (none: the goal's own cell). A goal in the water keeps its nearest node.
 */
export function bankNode(goal: V2, cellOf: (node: V2) => V2 | null, wet: (x: number, z: number) => boolean): V2 | null {
  const c = nearestNode(goal);
  const first = cellOf(c);
  if (!GOAL_BANK_AB.on || wet(goal.x, goal.z) || (first && dryLine(first, goal, wet))) return first;
  const { stepM, reach, maxM } = GOAL_LATTICE;
  const nodes: V2[] = [];
  for (let i = -reach; i <= reach; i++) for (let j = -reach; j <= reach; j++) if (i !== 0 || j !== 0) nodes.push({ x: c.x + i * stepM, z: c.z + j * stepM });
  const d = (n: V2): number => Math.hypot(n.x - goal.x, n.z - goal.z);
  for (const n of nodes.filter((p) => d(p) <= maxM).sort((a, b) => d(a) - d(b))) {
    const at = cellOf(n);
    if (at && dryLine(at, goal, wet)) return at;
  }
  return null;
}
