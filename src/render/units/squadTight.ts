import { FORMATION, MARCH_FILES, type FormationRow } from '../../sim/formationTable';
import { vhash, type Situation } from '../formations';
import { rampPhase } from './lodTable';

/**
 * 5.1 tight squads at the mid zoom (render only). Soldiers are drawn 2.9x (SOLDIER_SCALE) x the
 * 1.6 mid-zoom boost, and the natural layouts (formations.ts slot, x SQUAD_SPREAD 1.55) spread a
 * squad of 8 over 25-60 m: with the sim keeping squads 20-30 m apart a field of squads read as one
 * carpet of men. At the mid zoom each man walks to a tight slot of his squad instead (two loose ranks
 * at rest, a double file on the march, a shallow two-deep line in contact), blended back to his own
 * walked place close in along the soldier boost's ramp (no pop). The head count is unchanged:
 * every man keeps his own slot, facing and clip.
 *
 * Offsets are squad-local: +x forward (the heading, or the facing at rest / in contact), +z right.
 * Member 0 is the leader, a little ahead of the rest.
 */

export type TightState = 'rest' | 'march' | 'line' | 'prone';

export interface TightRow {
  /** Men abreast in a rank: a number, or 'half' (two ranks: ceil of the men behind the leader / 2). */
  readonly cols: number | 'half';
  /** Centre-to-centre interval across a rank (m). */
  readonly latStepM: number;
  /** Centre-to-centre interval from rank to rank (m). */
  readonly rankStepM: number;
  /** Every other rank shifted sideways by this (m; heads of the rank behind show between). */
  readonly latStaggerM: number;
  /** Every other file shifted back by this (m; a double file walks staggered). */
  readonly fwdStaggerM: number;
  /** The leader stands this far ahead of the front rank (m). */
  readonly leadAheadM: number;
  /** Personal jitter on each axis, up to +- this (m). */
  readonly jitterM: number;
}

/**
 * The tight layouts: a loose section, not a parade block (owner: "don't make them too tight"). The
 * drawn figure at the mid zoom is about 2.1 m across the shoulders (0.45 m x 2.9 x 1.6) and lies 8 m
 * long prone, so 3-3.7 m between men leaves ground between every man; 0.3-0.5 m personal jitter
 * keeps the ranks irregular. Prone ranks stand 3.4 m apart (rear heads at the front rank's knees).
 */
export const TIGHT: Readonly<Record<TightState, TightRow>> = {
  rest: { cols: 'half', latStepM: 3.4, rankStepM: 3.8, latStaggerM: 0.9, fwdStaggerM: 0, leadAheadM: 2.4, jitterM: 0.5 },
  march: { cols: 2, latStepM: 2.8, rankStepM: 2.7, latStaggerM: 0, fwdStaggerM: 1.35, leadAheadM: 2, jitterM: 0.3 },
  line: { cols: 'half', latStepM: 3.7, rankStepM: 1.5, latStaggerM: 1.85, fwdStaggerM: 0, leadAheadM: 2, jitterM: 0.4 },
  prone: { cols: 'half', latStepM: 3.7, rankStepM: 3.4, latStaggerM: 1.85, fwdStaggerM: 0, leadAheadM: 2, jitterM: 0.3 },
};

/**
 * A tight squad's centre span along either axis never exceeds this share of the sim's minimum gap
 * for its state (formationTable.ts), so two neighbours at that gap always show ground between them.
 */
export const TIGHT_GAP_SHARE = 0.55;

/** The tight state of a squad's drawn situation. */
export function tightStateOf(sit: Situation): TightState {
  switch (sit) {
    case 'road': case 'moving': return 'march';
    case 'engaged': return 'line';
    case 'pinned': return 'prone';
    default: return 'rest';
  }
}

export interface TightLimit {
  /** Most centre span along the facing (m). */
  readonly alongM: number;
  /** Most centre span across it (m). */
  readonly acrossM: number;
}

/**
 * Span limits of state `s` for formation row `f`: at rest and in contact the minimum gap both ways;
 * on the march the column gap along the route and the interval between march files across it.
 */
export function tightLimit(s: TightState, f: FormationRow = FORMATION.infantry): TightLimit {
  if (s === 'march') {
    return { alongM: f.columnGapM * TIGHT_GAP_SHARE, acrossM: f.lateralM * MARCH_FILES.spacingShare * TIGHT_GAP_SHARE };
  }
  return { alongM: f.minGapM * TIGHT_GAP_SHARE, acrossM: f.minGapM * TIGHT_GAP_SHARE };
}

/** Raw (uncentred, unclamped) slot of man k of n; member 0 at the front, the rest in ranks behind. */
function rawSlot(row: TightRow, k: number, n: number, seed: number, out: Float64Array, o: number): void {
  const jx = (vhash(seed, k, 41) - 0.5) * 2 * row.jitterM;
  const jz = (vhash(seed, k, 42) - 0.5) * 2 * row.jitterM;
  if (k === 0) {
    out[o] = row.leadAheadM + jx;
    out[o + 1] = jz;
    return;
  }
  const rest = n - 1;
  const cols = Math.max(1, row.cols === 'half' ? Math.ceil(rest / 2) : row.cols);
  const m = k - 1;
  const r = Math.floor(m / cols);
  const c = m % cols;
  const inRank = Math.min(cols, rest - r * cols);
  out[o] = -r * row.rankStepM - (c % 2) * row.fwdStaggerM + jx;
  // A rank one man short is already centred half a step over; only a full rank behind is staggered.
  const stagger = r % 2 === 1 && inRank === cols ? row.latStaggerM : 0;
  out[o + 1] = (c - (inRank - 1) / 2) * row.latStepM + stagger + jz;
}

/**
 * Tight slots of a squad of n (state s, look seed `seed`) into out[2k], out[2k+1] (forward, right),
 * centred on the squad's place both ways and squeezed, if ever needed, to the state's span limit
 * for formation row f. Pure; written once per squad redraw (no allocation).
 */
export function tightSlots(s: TightState, n: number, seed: number, out: Float64Array, f: FormationRow = FORMATION.infantry): void {
  const row = TIGHT[s];
  let minF = Infinity, maxF = -Infinity, minR = Infinity, maxR = -Infinity;
  for (let k = 0; k < n; k++) {
    rawSlot(row, k, n, seed, out, k * 2);
    const a = out[k * 2], b = out[k * 2 + 1];
    if (a < minF) minF = a;
    if (a > maxF) maxF = a;
    if (b < minR) minR = b;
    if (b > maxR) maxR = b;
  }
  if (n === 0) return;
  const lim = tightLimit(s, f);
  const sf = maxF - minF > lim.alongM ? lim.alongM / (maxF - minF) : 1;
  const sr = maxR - minR > lim.acrossM ? lim.acrossM / (maxR - minR) : 1;
  const cf = (maxF + minF) / 2;
  const cr = (maxR + minR) / 2;
  for (let k = 0; k < n; k++) {
    out[k * 2] = (out[k * 2] - cf) * sf;
    out[k * 2 + 1] = (out[k * 2 + 1] - cr) * sr;
  }
}

/**
 * Share of the tight layout at `ppm` (1 through the mid zoom, 0 close in): the soldier boost's
 * ramp phase through a smoothstep, so the men close up exactly as the figures grow.
 */
export function tightWeight(ppm: number): number {
  const t = rampPhase(ppm);
  return 1 - t * t * (3 - 2 * t);
}
