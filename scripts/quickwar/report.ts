import { layout } from '../lab/battle/table';
import type { WarResult } from './probe';

/** Tables of the quick war: one row per seed, one pooled row per variant, home places over time. */
const RIFLE = ['infantry', 'engineer'];
const TANKS = ['light_tank', 'medium_tank', 'heavy_tank'];
const ARTY = ['howitzer', 'mortar'];

export interface Pooled {
  readonly n: number;
  readonly wins: number;
  readonly captures300: number;
  readonly out: number;
  readonly firstOut: number;
  readonly killsPerMin: number;
  readonly rifle: number;
  readonly mg: number;
  readonly tank: number;
  readonly arty: number;
  readonly disc: number;
  readonly footMoving: number;
}

const killsOf = (r: WarResult, ids?: readonly string[]): number => Object.entries(r.kills).reduce((n, [id, k]) => n + (!ids || ids.includes(id) ? k[0] : 0), 0);
const avg = (v: readonly number[]): number => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);

export function pool(rs: readonly WarResult[]): Pooled {
  const all = rs.reduce((n, r) => n + killsOf(r), 0) || 1;
  const share = (ids: readonly string[]): number => rs.reduce((n, r) => n + killsOf(r, ids), 0) / all;
  const outs = rs.map((r) => r.eliminatedAt.filter((t): t is number => t !== null));
  return {
    n: rs.length, wins: rs.filter((r) => r.winner !== null).length, captures300: avg(rs.map((r) => r.captures300)), out: avg(outs.map((o) => o.length)),
    firstOut: avg(outs.filter((o) => o.length > 0).map((o) => Math.min(...o))), killsPerMin: avg(rs.map((r) => (killsOf(r) / Math.max(1, r.endS)) * 60)),
    rifle: share(RIFLE), mg: share(['mg']), tank: share(TANKS), arty: share(ARTY), disc: Math.max(...rs.map((r) => r.disc.n)),
    footMoving: rs.reduce((n, r) => n + r.foot[1], 0) / Math.max(1, rs.reduce((n, r) => n + r.foot[0], 0)),
  };
}

const pct = (x: number): string => (100 * x).toFixed(1);
const int = (x: number): string => (Number.isNaN(x) ? '-' : x.toFixed(0));
const HEAD = ['run', 'end s', 'result', 'sides out at s', 'capt 300', 'kills/min', 'rifle%', 'mg%', 'tank%', 'arty%', 'disc', 'mv% foot', 'wall s'];

export function warTable(byVariant: readonly { readonly name: string; readonly rs: readonly WarResult[] }[]): string {
  const rows = byVariant.flatMap(({ name, rs }) => {
    const one = rs.map((r) => {
      const p = pool([r]);
      return [`${name} s${r.seed}`, String(r.endS), r.winner ? `side ${r.winner.join('+')}` : 'open', r.eliminatedAt.map((t) => t ?? '-').join('/'), String(r.captures300), int(p.killsPerMin), pct(p.rifle), pct(p.mg), pct(p.tank), pct(p.arty), `${r.disc.n} @${r.disc.t}`, pct(p.footMoving), int(r.wallS)];
    });
    const p = pool(rs);
    return [...one, [`${name} ALL`, '', `${p.wins}/${p.n} won`, `${p.out.toFixed(1)} out, first ${int(p.firstOut)}`, p.captures300.toFixed(1), p.killsPerMin.toFixed(1), pct(p.rifle), pct(p.mg), pct(p.tank), pct(p.arty), String(p.disc), pct(p.footMoving), int(Math.max(...rs.map((r) => r.wallS)))]];
  });
  return layout(HEAD, rows, HEAD.map((_, i) => i === 0));
}

/** Kills made / units lost by type, all seeds together. */
export function typeTable(byVariant: readonly { readonly name: string; readonly rs: readonly WarResult[] }[]): string {
  const ids = [...new Set(byVariant.flatMap((v) => v.rs.flatMap((r) => Object.keys(r.kills))))].filter((id) => id !== 'train').sort();
  const cell = (rs: readonly WarResult[], id: string): string => [0, 1].map((k) => rs.reduce((n, r) => n + (r.kills[id]?.[k] ?? 0), 0)).join('/');
  return layout(['kills/losses', ...ids], byVariant.map((v) => [v.name, ...ids.map((id) => cell(v.rs, id))]), [true, ...ids.map(() => false)]);
}

const MARKS = [60, 120, 180, 300, 600, 900, 1200, 1800, 2400, 3000];

/** Places a side holds near home over time: rear held/of | home held/of | all, for every side still in the war. */
export function homeTable(name: string, rs: readonly WarResult[]): string {
  const times = MARKS.filter((t) => rs.some((r) => r.endS >= t));
  const rows = rs.flatMap((r) => r.homeOf.map((of, f) => [`${name} s${r.seed} side ${f}`, ...times.map((t) => {
    const s = r.samples.find((x) => x.t === t);
    const out = r.eliminatedAt[f];
    return !s || (out !== null && out <= t) ? '-' : `${s.held[f].rear}/${of.rear} ${s.held[f].home}/${of.home} ${s.held[f].all}`;
  })]));
  return layout(['rear held/of  home held/of  all held', ...times.map((t) => `${t} s`)], rows, [true, ...times.map(() => false)]);
}
