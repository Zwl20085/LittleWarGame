import { OTHER, WORKS, type WarRecord } from './record';
import { tablesOf, type Table } from './tables';

/** What stands out in a set of wars, worst first: one Chinese sentence each. A pointer to the tables, not a verdict. */
export const FINDINGS = {
  max: 12,
  /** Fewer units fielded (sum over sides, per war) than this say nothing about a class. */
  minFielded: 8,
  /** Far from the rest: below `low` or above `high` times the median of the fighting classes. */
  low: 0.25, high: 3,
  /** With an enemy in range for `inRange` of its time it fires in less than `used` of that. */
  inRange: 0.05, used: 0.25,
  minLost: 10, kl: 0.25,
  killShare: 0.35,
  /** From the first round to the first kill; places held unchanged (s). */
  firstKillS: 90, stillS: 300,
  own: 0.03, dry: 0.1, over: 0.3,
} as const;

/** They are not on the field to destroy: not measured against the fighting classes. */
const HELPERS: ReadonlySet<string> = new Set(['engineer', 'recon', 'supply_truck', 'commander', 'train', WORKS, OTHER]);

const median = (v: readonly number[]): number => { const s = [...v].sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN; };
const pct = (x: number): string => `${(100 * x).toFixed(x < 0.1 ? 1 : 0)} %`;
const min = (s: number): string => (s >= 120 ? `${(s / 60).toFixed(s % 60 ? 1 : 0)} 分钟` : `${Math.round(s)} 秒`);

export function findings(rs: readonly WarRecord[], nameOf: (cls: string) => string, sideOf: (side: string) => string): string[] {
  const tables = new Map(tablesOf(rs).map((t) => [t.id, t]));
  const at = (id: string, row: string, col: string): number => {
    const t: Table | undefined = tables.get(id);
    return t?.rows.find((r) => r.key.join('|') === row)?.cells[t.cols.findIndex((c) => c.key === col)] ?? NaN;
  };
  const F = FINDINGS;
  const out: { w: number; s: string }[] = [];
  const say = (w: number, s: string): void => { out.push({ w, s }); };
  const classes = (tables.get('class')?.rows ?? []).map((r) => r.key[0]).filter((c) => !HELPERS.has(c) && c !== 'total' && at('class', c, 'start') + at('class', c, 'came') >= F.minFielded);

  const far = (table: string, col: string, title: string, show: (x: number) => string): void => {
    const v = classes.map((c) => [c, at(table, c, col)] as const).filter(([, x]) => Number.isFinite(x));
    const m = median(v.map(([, x]) => x));
    if (v.length < 4 || !(m > 0)) return;
    for (const [c, x] of v) {
      if (x < m * F.low) say(Math.min(20, m / Math.max(x, m / 20)), `${nameOf(c)}的${title}只有 ${show(x)}，各兵种中位数为 ${show(m)}。`);
      else if (x > m * F.high) say(x / m, `${nameOf(c)}的${title}高达 ${show(x)}，是中位数（${show(m)}）的 ${(x / m).toFixed(1)} 倍。`);
    }
  };
  far('dps', 'aliveOf', '在场 DPS（占面板）', pct);
  far('class', 'perCost', '每点造价伤害', (x) => x.toFixed(1));

  const doing: readonly (readonly [string, string])[] = [['moving', '移动'], ['setup', '架设'], ['noTarget', '附近有敌无目标'], ['aiming', '有目标未开火'], ['supp', '被压制/溃散'], ['dry', '无弹药']];
  for (const c of classes) {
    const near = at('time', c, 'inRange');
    const used = at('time', c, 'used');
    if (near >= F.inRange && used < F.used) {
      // Records of the first version have no table of what it did meanwhile: then its whole time.
      const t = tables.has('chance') ? 'chance' : 'time';
      const top = doing.map(([k, zh]) => [zh, at(t, c, k)] as const).sort((a, b) => b[1] - a[1]).slice(0, 2);
      say(F.used / Math.max(used, 0.02) + 4 * near, `${nameOf(c)}有 ${pct(near)} 的时间射程内有敌，其中仅 ${pct(used)} 在开火；${t === 'time' ? '全程' : '其间'}主要在${top.map(([zh, x]) => `${zh}（${pct(x)}）`).join('、')}。`);
    }
    const lost = at('class', c, 'lost');
    const kills = at('class', c, 'kills');
    if (lost >= F.minLost && kills < lost * F.kl) say(Math.min(12, (F.kl * lost) / Math.max(kills, 1)) + 1, `${nameOf(c)}损失 ${Math.round(lost)}，只击毁 ${Math.round(kills)}。`);
    const shot = at('first', c, 'shot');
    const kill = at('first', c, 'kill');
    if (Number.isFinite(shot) && !Number.isFinite(kill)) say(5, `${nameOf(c)}开过火，但整局没有任何击毁。`);
    else if (kill - shot > F.firstKillS) say((kill - shot) / F.firstKillS, `${nameOf(c)}首次开火后过了 ${min(kill - shot)} 才有首个击毁。`);
    if (at('time', c, 'dry') > F.dry) say(10 * at('time', c, 'dry') + 1, `${nameOf(c)}有 ${pct(at('time', c, 'dry'))} 的时间没有弹药。`);
    if (at('class', c, 'over') > F.over) say(2, `${nameOf(c)}的伤害有 ${pct(at('class', c, 'over'))} 溢出（目标已只剩少量生命）。`);
  }
  for (const c of classes) if (at('casualty', c, 'share') > F.killShare) say(10 * at('casualty', c, 'share'), `${nameOf(c)}一个兵种造成了 ${pct(at('casualty', c, 'share'))} 的全部损失。`);
  if (at('casualty', 'friendly', 'share') > F.own) say(50 * at('casualty', 'friendly', 'share'), `误伤占全部损失的 ${pct(at('casualty', 'friendly', 'share'))}。`);
  if (at('casualty', 'evacuated', WORKS) > 0) say(3, `${Math.round(at('casualty', 'evacuated', WORKS))} 个固定工事守备组未经战斗就撤离了。`);

  // Per side: the longest stretch without a change in the places it holds (single wars: a mean of several hides it).
  for (const r of rs) for (let side = 0; side < r.sides; side++) {
    const v = Object.entries(r.ground).map(([k, x]) => [k.split('|').map(Number), x[0]] as const).filter(([k]) => k[1] === side).sort((a, b) => a[0][0] - b[0][0]);
    let from = 0;
    let best = 0;
    let when = 0;
    for (let i = 1; i <= v.length; i++) if (i === v.length || v[i][1] !== v[from][1]) { if (i - 1 - from > best) { best = i - 1 - from; when = from; } from = i; }
    if (best * r.binS >= F.stillS && v[when][1] > 0) say((best * r.binS) / F.stillS, `${rs.length > 1 ? `种子 ${r.seed}：` : ''}${sideOf(String(side))}从 ${min((when + 1) * r.binS)}起连续 ${min(best * r.binS)}据点数没有变化（一直是 ${v[when][1]} 个）。`);
  }
  return out.sort((a, b) => b.w - a.w).slice(0, F.max).map((x) => x.s);
}
