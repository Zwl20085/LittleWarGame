import { unitShortName } from '../../../src/ui/i18n';
import { compareWars, type Diff, type DiffTable } from './compare';
import { findings } from './findings';
import { fmt } from './print';
import { bump, OTHER, WORKS, type Sums, type WarRecord } from './record';
import { tablesOf, type Col, type KeyKind, type Table } from './tables';

/** The static report: one HTML file, inline SVG, nothing loaded from anywhere. Text in Chinese, class names as in the game. */
export interface WarSet { readonly name: string; readonly rs: readonly WarRecord[] }

const esc = (s: string): string => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI'];
const SIDE = (s: string): string => (s === '-1' ? '无' : `${ROMAN[Number(s)] ?? s} 方`);
const NAMES: Readonly<Record<string, string>> = {
  [WORKS]: '固定工事', [OTHER]: '坍塌', friendly: '友军误伤', surrendered: '投降', evacuated: '撤离', collapse: '坍塌', grenade: '手榴弹', ap_grenade: '反坦克手榴弹', total: '合计',
  foot: '步兵类', tank: '坦克', rest: '其他',
  pillbox: '碉堡内', house: '房屋内', near: '墙边/林地', riding: '乘车', open: '开阔地', moving: '移动', fleeing: '溃逃', back: '后撤', standing: '静止', down: '卧倒', front: '正面', side: '侧面', rear: '背面',
};
const HEADS: Readonly<Record<KeyKind, string>> = { killer: '攻击方', class: '兵种', weapon: '武器', band: '距离 m', place: '掩护', motion: '状态', plate: '部位', cause: '原因', side: '阵营', time: '起始' };
const clock = (s: number): string => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;

type Label = (k: string, kind: KeyKind) => string;
const labeler = (r: WarRecord): Label => (k, kind) => (kind === 'time' ? clock(Number(k)) : kind === 'side' ? SIDE(k) : kind === 'weapon' ? NAMES[k] ?? r.weapons[k]?.zh ?? k : NAMES[k] ?? unitShortName(k));
const headOf = (c: Col, l: Label): string => (c.of ? l(c.key, c.of) : c.zh);

// ------------------------------------------------------------------ charts

/** Classes drawn as one line, with a fixed colour each: eight colours are all that stay apart. */
const FOLD: Readonly<Record<string, string>> = { infantry: 'foot', motor_inf: 'foot', recon: 'foot', engineer: 'foot', light_tank: 'tank', medium_tank: 'tank', heavy_tank: 'tank', supply_truck: 'rest', commander: 'rest', train: 'rest', aa_gun: 'rest', salvo_launcher: 'rest', tactical_launcher: 'rest', missile_launcher: 'rest', rail_gun_light: 'rest', rail_gun_heavy: 'rest', rail_gun_super: 'rest', [OTHER]: 'rest' };
const SLOT: Readonly<Record<string, number>> = { foot: 1, howitzer: 2, mg: 3, at_gun: 4, mortar: 5, tank: 6, works: 7, rest: 8 };
const ORDER = Object.keys(SLOT);
const fold = (c: string): string => FOLD[c] ?? (c in SLOT ? c : 'rest');

function folded(r: WarRecord): WarRecord {
  const map = (s: Sums, at: readonly number[]): Sums => { const out: Sums = {}; for (const [k, v] of Object.entries(s)) { const p = k.split('|'); for (const i of at) p[i] = fold(p[i]); bump(out, p.join('|'), v); } return out; };
  return { ...r, hits: map(r.hits, [2, 5]), shots: map(r.shots, [2]), alive: map(r.alive, [2]), removed: map(r.removed, [2]), built: map(r.built, [2]), units: map(r.units, [1]), bands: {}, victims: {}, plates: {}, where: {}, firsts: {} };
}

interface Series { readonly name: string; readonly slot: number; readonly v: readonly number[]; readonly dash?: boolean }
interface Chart { readonly title: string; readonly times: readonly number[]; readonly binS: number; readonly endS: number; readonly series: readonly Series[]; readonly stacked?: boolean; readonly pct?: boolean; readonly d?: number }

const nice = (m: number): number => { if (!(m > 0)) return 1; const p = 10 ** Math.floor(Math.log10(m)); return p * ([1, 1.5, 2, 3, 4, 5, 8, 10].find((k) => k * p >= m) ?? 10); };
const short = (x: number, d = 0): string => (Number.isNaN(x) ? '-' : Math.abs(x) >= 10000 ? `${(x / 1000).toFixed(0)}K` : Number.isInteger(x) ? String(x) : x.toFixed(Math.max(d, Math.abs(x) < 10 ? 1 : 0)));

const W = 520;
const H = 220;
const P = { l: 44, r: 12, t: 8, b: 24 };

function chart(c: Chart): string {
  const k = c.pct ? 100 : 1;
  const n = c.times.length;
  const val = (s: Series, i: number): number => s.v[i] * k;
  const top = nice(Math.max(...c.times.map((_, i) => (c.stacked ? c.series.reduce((a, s) => a + (val(s, i) || 0), 0) : Math.max(0, ...c.series.map((s) => val(s, i) || 0))))));
  const y = (v: number): number => P.t + (H - P.t - P.b) * (1 - v / top);
  const x0 = (t: number): number => P.l + ((W - P.l - P.r) * t) / c.endS;
  const mid = (i: number): number => (x0(c.times[i]) + x0(Math.min(c.endS, c.times[i] + c.binS))) / 2;
  const grid = [0, 0.5, 1].map((g) => `<line class="${g ? 'grid' : 'axis'}" x1="${P.l}" x2="${W - P.r}" y1="${y(top * g)}" y2="${y(top * g)}"/><text class="tick" x="${P.l - 6}" y="${y(top * g) + 4}" text-anchor="end">${short(top * g)}${c.pct ? '%' : ''}</text>`).join('');
  const every = Math.max(1, Math.ceil(n / 6));
  const xs = c.times.map((t, i) => (i % every === 0 ? `<text class="tick" x="${x0(t)}" y="${H - 6}" text-anchor="${i ? 'middle' : 'start'}">${clock(t)}</text>` : '')).join('');
  let marks = '';
  if (c.stacked) {
    c.times.forEach((t, i) => {
      let base = 0;
      const wide = Math.min(24, x0(Math.min(c.endS, t + c.binS)) - x0(t) - 2);
      for (const s of c.series) {
        const v = val(s, i) || 0;
        if (v <= 0) continue;
        const h = y(base) - y(base + v);
        marks += `<rect x="${(mid(i) - wide / 2).toFixed(1)}" y="${(y(base + v) + 1).toFixed(1)}" width="${wide.toFixed(1)}" height="${Math.max(0.5, h - 2).toFixed(1)}" rx="1.5" fill="var(--s${s.slot})"/>`;
        base += v;
      }
    });
  } else {
    for (const s of c.series) {
      let d = '';
      let pen = false;
      s.v.forEach((_, i) => { const v = val(s, i); if (!Number.isFinite(v)) { pen = false; return; } d += `${pen ? 'L' : 'M'}${mid(i).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; });
      if (d) marks += `<path d="${d}" fill="none" stroke="var(--s${s.slot})" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"${s.dash ? ' stroke-dasharray="6 4"' : ''}/>`;
      if (n === 1 && Number.isFinite(val(s, 0))) marks += `<circle cx="${mid(0)}" cy="${y(val(s, 0))}" r="4" fill="var(--s${s.slot})"/>`;
    }
  }
  const tip = { x: c.times.map((_, i) => Number(mid(i).toFixed(1))), t: c.times.map((t) => `${clock(t)} – ${clock(Math.min(c.endS, t + c.binS))}`), s: c.series.map((s) => ({ n: s.name, c: s.slot, v: s.v.map((_, i) => `${fmtVal(val(s, i), c.d ?? 0)}${c.pct ? '%' : ''}`) })) };
  const legend = c.series.length > 1 ? `<div class="legend">${c.series.map((s) => `<span><i class="${c.stacked ? 'box' : 'key'}${s.dash ? ' dash' : ''}" style="--c:var(--s${s.slot})"></i>${esc(s.name)}</span>`).join('')}</div>` : '';
  return `<figure><figcaption>${esc(c.title)}</figcaption>${legend}<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(c.title)}" data-tip="${esc(JSON.stringify(tip))}">${grid}${xs}${marks}<line class="cross" y1="${P.t}" y2="${H - P.b}" x1="0" x2="0"/></svg></figure>`;
}
const fmtVal = (x: number, d: number): string => (Number.isNaN(x) ? '-' : x.toFixed(Number.isInteger(x) ? 0 : Math.max(1, d)));

function fromTable(t: Table, r: WarRecord, l: Label, stacked: boolean): string {
  const cols = t.cols.map((c, i) => ({ c, i })).filter(({ c }) => c.key !== 'total');
  if (cols[0]?.c.of === 'class') cols.sort((a, b) => ORDER.indexOf(a.c.key) - ORDER.indexOf(b.c.key));
  return chart({
    title: t.zh, times: t.rows.map((x) => Number(x.key[0])), binS: r.binS, endS: r.seconds, stacked, pct: t.cols[0]?.pct, d: t.cols[0]?.d,
    series: cols.map(({ c, i }) => ({ name: headOf(c, l), slot: c.of === 'side' ? Number(c.key) + 1 : SLOT[c.key] ?? 8, v: t.rows.map((x) => x.cells[i]) })),
  });
}

// ------------------------------------------------------------------ tables

function tableHtml(t: Table, l: Label, mean: boolean): string {
  const body = t.heat ? t.rows.filter((r) => r.key[0] !== 'total') : t.rows;
  const inner = t.cols.length - 2;
  const max = t.heat ? Math.max(1e-9, ...body.flatMap((r) => r.cells.slice(0, inner))) : 1;
  const td = (x: number, i: number, last: boolean): string => {
    const heat = t.heat && !last && i < inner && x > 0 ? ` style="background:color-mix(in srgb,var(--heat) ${Math.round(8 + 52 * Math.sqrt(x / max))}%,transparent)"` : '';
    return `<td${heat}>${t.heat && x === 0 ? '<span class="nil">·</span>' : fmt(t.cols[i], x, mean)}</td>`;
  };
  return `<div class="scroll"><table><thead><tr>${t.keys.map((k) => `<th class="k">${HEADS[k]}</th>`).join('')}${t.cols.map((c) => `<th>${esc(headOf(c, l))}</th>`).join('')}</tr></thead><tbody>${t.rows.map((r) => `<tr${r.key[0] === 'total' ? ' class="sum"' : ''}>${r.key.map((k, i) => `<th class="k">${esc(l(k, t.keys[i]))}</th>`).join('')}${r.cells.map((x, i) => td(x, i, r.key[0] === 'total')).join('')}</tr>`).join('')}</tbody></table></div>`;
}
const block = (title: string, body: string, note = ''): string => `<section><h2>${esc(title)}</h2>${note ? `<p class="note">${esc(note)}</p>` : ''}${body}</section>`;
const more = (title: string, body: string): string => `<details><summary>${esc(title)}</summary>${body}</details>`;

const NOTES: Readonly<Record<string, string>> = {
  casualty: '每格为单位数，颜色越深越多。“坍塌”没有击毁兵种；投降、撤离不是火力造成的损失。火力占比不含误伤、投降、撤离。固定工事的守军单列。',
  damage: '只计实际扣除的生命值，溢出不计；友军误伤单列一行。',
  class: '投入 = 开局以后上场的单位（生产、任命、工事守军）；命中 % = 打到敌人的发数 / 发数（炮弹：伤到至少一个敌人）；溢出 % = 超出目标剩余生命的部分；伤害/造价 = 伤害 ÷ 开局与投入单位的总造价。',
  dps: '在场 DPS = 伤害 ÷ 单位在场秒数；开火 DPS = 伤害 ÷ 开火（含装填间隔）秒数；面板 DPS = 伤害 × 节奏系数 ÷ 间隔，主副武器相加，每发必中、目标无掩护；“生效 %”= 命中的弹药实际造成的伤害 ÷ 面板伤害。火炮一发可伤多个目标，所以可以超过 100 %。',
  time: '每秒取样一次，各状态互斥，相加为 100 %。“射程内有敌”单独统计；“有敌时开火率”= 开火时间 ÷ 射程内有敌的时间。',
  chance: '只统计射程内有可伤害敌人的时间：机枪、火炮在此处“移动”“架设”的比例，就是到了射程却打不出去的时间。',
  victim: '“每百秒承伤”= 该状态下每个单位每 100 秒承受的伤害：越高越危险；“卧倒”是中弹后的反应，数值自然偏高；不足 30 秒的状态不列。“生效 %”= 实际造成的伤害 ÷ 弹药面板伤害：低于 100 % 是掩护、护甲、爆炸衰减、射手减员所致，步枪机枪打开阔地可高于 100 %。',
};

function scope(set: WarSet, side: number | null): string {
  const r = set.rs[0];
  const l = labeler(r);
  const mean = set.rs.length > 1;
  const ts = new Map(tablesOf(set.rs, side).map((t) => [t.id, t]));
  const fs = new Map(tablesOf(set.rs.map(folded), side).map((t) => [t.id, t]));
  const end = { ...r, seconds: set.rs.reduce((a, x) => a + x.seconds, 0) / set.rs.length };
  const draw = (id: string, stacked = false): string => { const t = fs.get(id); return t && t.cols.length > 0 ? fromTable(t, end, l, stacked) : ''; };
  const tab = (id: string): string => { const t = ts.get(id); return t && t.rows.length > 0 ? block(t.zh, tableHtml(t, l, mean), NOTES[id]) : ''; };
  const small = (id: string): string => { const t = ts.get(id); return t && t.rows.length > 0 ? more(t.zh, tableHtml(t, l, mean)) : ''; };
  const all = ts.get('class')!.rows.at(-1)!;
  const at = (k: string): number => all.cells[ts.get('class')!.cols.findIndex((c) => c.key === k)];
  const cas = ts.get('casualty')!;
  const share = (ids: readonly string[]): number => cas.rows.filter((x) => ids.includes(x.key[0])).reduce((n, x) => n + x.cells.at(-1)!, 0);
  const tile = (name: string, v: string): string => `<div class="tile"><b>${v}</b><span>${name}</span></div>`;
  const tiles = [tile('击毁', fmt({ key: '', en: '', zh: '', d: 0 }, at('kills'))), tile('损失', at('lost').toFixed(0)), tile('造成伤害', short(at('dmg'))), tile('迫击炮击毁占比', `${(100 * share(['mortar'])).toFixed(1)}%`), tile('榴弹炮', `${(100 * share(['howitzer'])).toFixed(1)}%`), tile('机枪', `${(100 * share(['mg'])).toFixed(1)}%`), tile('步兵', `${(100 * share(['infantry', 'engineer', 'recon', 'motor_inf'])).toFixed(1)}%`), tile('坦克', `${(100 * share(['light_tank', 'medium_tank', 'heavy_tank'])).toFixed(1)}%`)].join('');
  const curveTables = [...ts.keys()].filter((k) => /^[ts][A-Z]/.test(k)).map(small).join('');
  return `<div class="tiles">${tiles}</div>
${tab('casualty')}${tab('losses')}${tab('class')}
${block('随时间变化', `<div class="charts">${draw('tSize', true)}${draw('tKills', true)}${draw('tLost', true)}${draw('tDamage')}${draw('tShare')}${draw('tDps')}${draw('tFire')}${draw('tFiring')}${draw('tAmmo')}${draw('tBuilt', true)}</div>${more('各兵种逐时段数据表', curveTables)}`, `每段 ${r.binS} 秒。图中步兵、工兵合为“步兵类”，三种坦克合为“坦克”；分兵种数值见下方数据表。`)}
${side === null ? block('各方对比', `<div class="charts">${['sSize', 'sPlaces', 'sKills', 'sLost', 'sDamage', 'sIncome'].map((id) => draw(id)).join('')}</div>`) : ''}
${tab('dps')}${tab('time')}${tab('chance')}${tab('damage')}${tab('taken')}${tab('weapon')}${tab('range')}${tab('victim')}${tab('cover')}${tab('plate')}${tab('removal')}${tab('first')}`;
}

export function reportHtml(title: string, sets: readonly WarSet[]): string {
  const sides = Math.max(...sets.flatMap((s) => s.rs.map((r) => r.sides)));
  const scopes: (number | null)[] = [null, ...Array.from({ length: sides }, (_, i) => i)];
  const pick = (id: string, name: string, opts: readonly string[]): string => `<label>${name} <select id="${id}">${opts.map((o, i) => `<option value="${i}">${esc(o)}</option>`).join('')}</select></label>`;
  const bar = `<div class="bar">${sets.length > 1 ? pick('v', '方案', sets.map((s) => s.name)) : ''}${pick('s', '范围', ['全部阵营', ...scopes.slice(1).map((s) => SIDE(String(s)))])}</div>`;
  const facts = sets.map((s) => `${sets.length > 1 ? `${s.name}：` : ''}种子 ${s.rs.map((r) => r.seed).join(', ')}；${s.rs.length} 局，平均 ${clock(s.rs.reduce((a, r) => a + r.seconds, 0) / s.rs.length)}`).join('　');
  const notable = sets.map((s) => { const l = labeler(s.rs[0]); const f = findings(s.rs, (c) => l(c, 'class'), SIDE); return f.length ? `<section><h2>值得注意${sets.length > 1 ? `：${esc(s.name)}` : ''}</h2><ul class="find">${f.map((x) => `<li>${esc(x)}</li>`).join('')}</ul><p class="note">按偏离程度自动列出，全部阵营合计；只是线索，原因请看下面的表。</p></section>` : ''; }).join('');
  const divs = sets.map((s, i) => scopes.map((k, j) => `<div class="scope" data-v="${i}" data-s="${j}"${i + j ? ' hidden' : ''}>${scope(s, k)}</div>`).join('')).join('');
  return page(title, `<p class="note">${esc(facts)}${sets.some((s) => s.rs.length > 1) ? '。数值为每局平均。' : ''}</p>${notable}${bar}${divs}`);
}

// ------------------------------------------------------------------ comparison

function diffHtml(t: DiffTable, l: Label, nA: number, nB: number): string {
  const max = Math.max(1e-9, ...t.rows.filter((r) => r.key[0] !== 'total').flatMap((r) => r.cells.slice(0, -2).map((d) => Math.abs(d.d) || 0)));
  const td = (d: Diff, c: Col, i: number, sum: boolean): string => {
    if (d.a === d.b && (d.a === 0 || Number.isNaN(d.a))) return '<td><span class="nil">·</span></td>';
    const heat = t.table.heat && !sum && i < t.table.cols.length - 2 && d.d ? ` style="background:color-mix(in srgb,var(${d.d > 0 ? '--up' : '--down'}) ${Math.round(50 * Math.sqrt(Math.abs(d.d) / max))}%,transparent)"` : '';
    const out = d.noise === false;
    const delta = Number.isNaN(d.d) ? '' : `<em class="${out ? 'real' : 'noise'}">${d.d > 0 ? '+' : ''}${fmt(c, d.d, nA + nB > 2)}${out ? ' ★' : d.noise === null ? ' ?' : ''}</em>`;
    const sd = (s: number): string => (Number.isFinite(s) ? `±${fmt(c, s, true)}` : '');
    return `<td${heat} title="A ${fmt(c, d.a, nA > 1)}${sd(d.sa)}　B ${fmt(c, d.b, nB > 1)}${sd(d.sb)}">${fmt(c, d.a, nA > 1)} → ${fmt(c, d.b, nB > 1)}${delta}</td>`;
  };
  return `<div class="scroll"><table><thead><tr>${t.table.keys.map((k) => `<th class="k">${HEADS[k]}</th>`).join('')}${t.table.cols.map((c) => `<th>${esc(headOf(c, l))}</th>`).join('')}</tr></thead><tbody>${t.rows.map((r) => `<tr${r.key[0] === 'total' ? ' class="sum"' : ''}>${r.key.map((k, i) => `<th class="k">${esc(l(k, t.table.keys[i]))}</th>`).join('')}${r.cells.map((d, i) => td(d, t.table.cols[i], i, r.key[0] === 'total')).join('')}</tr>`).join('')}</tbody></table></div>`;
}

export function compareHtml(a: WarSet, b: WarSet): string {
  const r = a.rs[0];
  const l = labeler(r);
  const ds = new Map(compareWars(a.rs, b.rs).map((t) => [t.table.id, t]));
  const show = (id: string): string => { const t = ds.get(id); return t && t.rows.length ? block(t.table.zh, diffHtml(t, l, a.rs.length, b.rs.length)) : ''; };
  const endS = Math.max(...[...a.rs, ...b.rs].map((x) => x.seconds));
  const pair = (id: string, key: string, title: string): string => {
    const t = ds.get(id);
    const i = t?.table.cols.findIndex((c) => c.key === key) ?? -1;
    if (!t || i < 0) return '';
    const line = (f: (d: Diff) => number): number[] => t.rows.map((x) => f(x.cells[i]));
    return chart({ title, times: t.rows.map((x) => Number(x.key[0])), binS: r.binS, endS, pct: t.table.cols[i].pct, d: t.table.cols[i].d, series: [{ name: `A ${a.name}`, slot: 1, v: line((d) => d.a) }, { name: `B ${b.name}`, slot: 2, v: line((d) => d.b), dash: true }] });
  };
  const same = r.binS === b.rs[0].binS;
  const classes = ds.get('tDamage')?.table.cols.filter((c) => c.of === 'class').map((c) => c.key) ?? [];
  const charts = same ? `<div class="charts">${pair('tSize', 'total', '在场单位总数')}${pair('tKills', 'total', '击毁总数')}${classes.map((c) => pair('tDamage', c, `${l(c, 'class')}：造成伤害`)).join('')}</div>` : '<p class="note">两组的时间分段不同，曲线无法并列。</p>';
  const list = (s: WarSet): string => `${s.name}（${s.rs.length} 局，种子 ${s.rs.map((x) => x.seed).join(', ')}）`;
  return page(`对比：${a.name} → ${b.name}`, `<p class="note">A = ${esc(list(a))}；B = ${esc(list(b))}。每格为 A → B 与差值。★ 表示差异超出噪声（多局：两组平均的 95 % t 检验；单局：仅计数类，按计数误差估计）；? 表示只有一局，无法判断；其余差异在噪声之内。表格格数多，每 20 格约有 1 格会偶然出现 ★。悬停可看标准差。</p>
${show('casualty')}${show('class')}${show('dps')}${show('time')}${show('chance')}${show('damage')}${block('随时间变化', charts)}${show('weapon')}${more('射击距离、状态与掩护', `${show('range')}${show('cover')}${show('victim')}`)}`);
}

function page(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>
:root{color-scheme:light;--page:#f9f9f9;--card:#fff;--ink:#191919;--ink2:#666;--grid:#e7e7e7;--axis:#c2c2c2;--s1:#257de0;--s2:#f47230;--s3:#00b894;--s4:#f2a600;--s5:#ee7fac;--s6:#008a17;--s7:#6a4ce2;--s8:#ec4647;--heat:#257de0;--up:#ec4647;--down:#257de0}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--page:#0b0b0b;--card:#191919;--ink:#efefef;--ink2:#9c9c9c;--grid:#303030;--axis:#474747;--s1:#338ced;--s2:#e76624;--s3:#00a888;--s4:#d28e05;--s5:#e24d8b;--s6:#0aac23;--s7:#9887ef;--s8:#eb6263;--heat:#338ced;--up:#eb6263;--down:#338ced}}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;background:var(--page);color:var(--ink);font:14px/1.5 system-ui,-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
main{max-width:1240px;margin:0 auto;padding:24px 16px 64px}h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:0 0 6px}.note{color:var(--ink2);margin:0 0 10px;max-width:90ch}
section{background:var(--card);border-radius:8px;padding:16px;margin:16px 0}.find{margin:0 0 8px;padding-left:20px}.bar{display:flex;gap:16px;margin:12px 0}select{font:inherit;padding:4px 8px;background:var(--card);color:var(--ink);border:1px solid var(--axis);border-radius:6px}
.tiles{display:flex;flex-wrap:wrap;gap:12px 32px;margin:16px 0}.tile b{display:block;font-size:24px;font-weight:600;line-height:1.2}.tile span{color:var(--ink2)}
.scroll{overflow-x:auto}table{border-collapse:collapse;font-variant-numeric:tabular-nums}th,td{padding:4px 9px;text-align:right;white-space:nowrap;border-bottom:1px solid var(--grid)}thead th{color:var(--ink2);font-weight:500}th.k{text-align:left;font-weight:500}.sum td,.sum th{font-weight:600;border-top:1px solid var(--axis)}.nil{color:var(--ink2);opacity:.5}
.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr));gap:24px 28px}figure{margin:0;min-width:0}figcaption{font-weight:600}svg{width:100%;height:auto;display:block;touch-action:pan-y}.grid{stroke:var(--grid)}.axis{stroke:var(--axis)}.tick{fill:var(--ink2);font-size:11px;font-variant-numeric:tabular-nums}.cross{stroke:var(--axis);visibility:hidden}
.legend{display:flex;flex-wrap:wrap;gap:2px 14px;color:var(--ink2);font-size:12px;margin:2px 0 6px}.legend i,#tip i{display:inline-block;width:14px;height:0;border-top:2px solid var(--c);vertical-align:middle;margin-right:5px}.legend i.dash{border-top-style:dashed}.legend i.box{height:10px;width:10px;border:0;border-radius:2px;background:var(--c)}
details{margin-top:12px}summary{cursor:pointer;padding:4px 0}td em{display:block;font-style:normal;font-size:12px}.noise{color:var(--ink2)}.real{font-weight:700}
#tip{position:fixed;pointer-events:none;background:var(--card);color:var(--ink);border:1px solid var(--axis);border-radius:6px;padding:8px 10px;font-size:12px;box-shadow:0 4px 16px #0003;z-index:9}#tip div{display:flex;gap:6px;align-items:center}#tip b{margin-left:auto;padding-left:14px;font-variant-numeric:tabular-nums}
@media print{section{break-inside:avoid}.bar{display:none}}
</style></head><body><main><h1>${esc(title)}</h1>${body}</main><div id="tip" hidden></div><script>
const q=(s)=>[...document.querySelectorAll(s)],tip=document.getElementById('tip'),v=document.getElementById('v'),s=document.getElementById('s');
const sync=()=>q('.scope').forEach((d)=>{d.hidden=d.dataset.v!==(v?v.value:'0')||d.dataset.s!==s.value});
[v,s].forEach((e)=>e&&e.addEventListener('change',sync));if(s)sync();
q('svg[data-tip]').forEach((g)=>{const d=JSON.parse(g.dataset.tip),c=g.querySelector('.cross');
g.addEventListener('pointermove',(e)=>{const b=g.getBoundingClientRect(),x=(e.clientX-b.left)*${W}/b.width;let i=0;d.x.forEach((p,k)=>{if(Math.abs(p-x)<Math.abs(d.x[i]-x))i=k});
c.setAttribute('x1',d.x[i]);c.setAttribute('x2',d.x[i]);c.style.visibility='visible';tip.replaceChildren(document.createTextNode(d.t[i]));
d.s.forEach((r)=>{const l=document.createElement('div'),k=document.createElement('i'),n=document.createElement('span'),m=document.createElement('b');k.style.setProperty('--c','var(--s'+r.c+')');n.textContent=r.n;m.textContent=r.v[i];l.append(k,n,m);tip.append(l)});
tip.hidden=false;const w=tip.offsetWidth,h=tip.offsetHeight;tip.style.left=Math.max(4,e.clientX+16+w>innerWidth?e.clientX-w-16:e.clientX+16)+'px';tip.style.top=Math.max(4,Math.min(innerHeight-h-4,e.clientY+12))+'px'});
g.addEventListener('pointerleave',()=>{tip.hidden=true;c.style.visibility='hidden'})});
</script></body></html>
`;
}
