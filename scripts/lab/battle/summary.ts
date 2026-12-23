import type { FightResult, SideResult } from './fight';

/** Table maths of the battle lab: many fights of one scenario -> one row. */
export interface SideSummary {
  /** Unit type -> fielded, killed and broken per fight. */
  readonly types: Readonly<Record<string, { readonly n: number; readonly killed: number; readonly broken: number }>>;
  readonly cost: number;
  readonly lost: number;
  readonly ammo: number;
  readonly shots: number;
}

export interface Summary {
  readonly n: number;
  /** Shares of the fights (0..1). */
  readonly winA: number;
  readonly winB: number;
  readonly none: number;
  /** Seconds from first shot to decision over the decided fights: quartiles and mean (NaN when none was decided). */
  readonly t25: number;
  readonly t50: number;
  readonly t75: number;
  readonly tMean: number;
  readonly a: SideSummary;
  readonly b: SideSummary;
  /** B's money lost per money A lost (Infinity when A lost nothing). */
  readonly exchange: number;
  /** Share of its money B lost minus the share A lost, mean over the fights, and its standard error. */
  readonly margin: number;
  readonly marginSe: number;
  /** Shots fired on the move (0..1): foot squads, vehicles. NaN when that arm fired nothing. */
  readonly footMoving: number;
  readonly vehMoving: number;
}

export const mean = (v: readonly number[]): number => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);

/** Quantile by linear interpolation between order statistics (NaN for an empty list). */
export function quantile(v: readonly number[], q: number): number {
  if (v.length === 0) return NaN;
  const s = [...v].sort((a, b) => a - b);
  const x = q * (s.length - 1);
  const lo = Math.floor(x);
  return s[lo] + (s[Math.min(s.length - 1, lo + 1)] - s[lo]) * (x - lo);
}

/** Standard error of the mean (0 for fewer than two values). */
export function stdErr(v: readonly number[]): number {
  if (v.length < 2) return 0;
  const m = mean(v);
  return Math.sqrt(v.reduce((a, x) => a + (x - m) ** 2, 0) / (v.length - 1) / v.length);
}

export const lossShare = (s: SideResult): number => (s.cost > 0 ? s.lost / s.cost : 0);
export const marginOf = (r: FightResult): number => lossShare(r.sides[1]) - lossShare(r.sides[0]);

function sideSummary(all: readonly SideResult[]): SideSummary {
  const ids = [...new Set(all.flatMap((s) => Object.keys(s.types)))];
  const avg = (id: string, k: 0 | 1 | 2): number => mean(all.map((s) => s.types[id]?.[k] ?? 0));
  return {
    types: Object.fromEntries(ids.map((id) => [id, { n: avg(id, 0), killed: avg(id, 1), broken: avg(id, 2) }])),
    cost: mean(all.map((s) => s.cost)), lost: mean(all.map((s) => s.lost)), ammo: mean(all.map((s) => s.ammo)), shots: mean(all.map((s) => s.shots)),
  };
}

const movingShare = (v: readonly (readonly [number, number])[]): number => {
  const shots = v.reduce((n, x) => n + x[0], 0);
  return shots > 0 ? v.reduce((n, x) => n + x[1], 0) / shots : NaN;
};

export function summarize(rs: readonly FightResult[]): Summary {
  if (rs.length === 0) throw new Error('summarize: no fights');
  const share = (w: FightResult['win']): number => rs.filter((r) => r.win === w).length / rs.length;
  const t = rs.filter((r) => r.win !== 'none').map((r) => r.t);
  const a = sideSummary(rs.map((r) => r.sides[0]));
  const b = sideSummary(rs.map((r) => r.sides[1]));
  const m = rs.map(marginOf);
  return {
    n: rs.length, winA: share('a'), winB: share('b'), none: share('none'), t25: quantile(t, 0.25), t50: quantile(t, 0.5), t75: quantile(t, 0.75), tMean: mean(t),
    a, b, exchange: a.lost > 0 ? b.lost / a.lost : Infinity, margin: mean(m), marginSe: stdErr(m),
    footMoving: movingShare(rs.map((r) => r.foot)), vehMoving: movingShare(rs.map((r) => r.veh)),
  };
}

/** Same seeds with and without a change: mean change of the margin over its standard error (|z| above about 2.5: not luck). */
export function pairedZ(base: readonly FightResult[], other: readonly FightResult[]): { readonly diff: number; readonly z: number } {
  if (base.length !== other.length) throw new Error('pairedZ: the two runs have different numbers of fights');
  const d = base.map((r, i) => marginOf(other[i]) - marginOf(r));
  const se = stdErr(d);
  const diff = mean(d);
  return { diff, z: se > 0 ? diff / se : diff === 0 ? 0 : Math.sign(diff) * Infinity };
}
