import { dist, type V2 } from '../vec';

/**
 * THE PACE A GROUP MARCHES AT over the ground (m/s), from the table speed of its slowest member and the tempo of the
 * game (rules tempo_move_multiplier: movement.ts multiplies every speed by it, `def.speed` alone is too slow for foot).
 * Measured: foot alone on open ground does table x tempo (2 km in 234 s); as a body in a war, waiting at its legs,
 * 3.6 - 5.3 m/s whatever its slowest member; armour 8.2 - 14 m/s of 20 on paper (columns, off road, waits).
 */
export const PACE = { footTop: 4.5, armourShare: 0.5 } as const;
export const paceOf = (kind: string, slowest: number, tempo: number): number => Math.max(0.5, kind === 'armour' || kind === 'raiders' ? slowest * tempo * PACE.armourShare : Math.min(PACE.footTop, slowest * tempo));

/** The way from `at` through every point (m, straight between them). */
export const wayM = (at: V2, points: readonly V2[]): number => points.reduce((n, p, i) => n + dist(i === 0 ? at : points[i - 1], p), 0);
