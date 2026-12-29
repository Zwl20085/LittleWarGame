import type { World } from '../sim/world';
import { fmtTime, h } from './dom';
import { t } from './i18n';

/**
 * The curves of the battle report (ui/battleReport.ts, live and at the end): six small charts on one clock, every side in each of them.
 * Fog hides where a side's men are, not how the war goes: the owner wants all sides' curves at any time.
 */
export type ReportSeriesMode = 'bucket' | 'cumulative';
export const CHARTS = ['held', 'value', 'units', 'income', 'lost', 'kills'] as const;
export type ChartKey = (typeof CHARTS)[number];

/** One side's curve; `end`: its last point (a side that is out has no line after its fall). */
export interface Curve { readonly f: number; readonly v: readonly number[]; readonly end: number }
export interface ChartData { readonly key: ChartKey; readonly t: readonly number[]; readonly curves: readonly Curve[]; readonly max: number }

/** Where the pointer stands on the clock (kept by the caller, so that a rebuild of the report does not lose it). */
export interface ChartHover { t: number | null }

/** A round number at or above `v` whose half is as readable. */
export function niceMax(v: number): number {
  if (v <= 2) return 2;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 1.2, 1.6, 2, 3, 4, 5, 6, 8, 10].map((k) => k * p).find((x) => x >= v && Number.isInteger(x / 2)) ?? 10 * p;
}

export function chartData(world: World, key: ChartKey, mode: ReportSeriesMode): ChartData {
  const s = world.stats;
  const fallen = (f: number): number => world.factions[f].eliminatedAt ?? Infinity;
  let t: number[];
  let row: (f: number) => number[];
  if (key === 'lost' || key === 'kills') {
    const b = s.report.bucketS;
    const n = Math.max(1, Math.ceil(world.time / b), ...s.report.f.map((r) => r.lostSeries.length));
    const cum = mode === 'cumulative';
    t = Array.from({ length: n + 1 }, (_, i) => Math.min(i * b, Math.max(world.time, (n - 1) * b)));
    row = (f) => {
      const src = key === 'lost' ? s.report.f[f].lostSeries : s.report.f[f].killSeries;
      let acc = 0;
      return t.map((_, i) => (i === 0 ? 0 : cum ? (acc += src[i - 1] ?? 0) : src[i - 1] ?? 0));
    };
  } else {
    t = s.timeline.map((p) => p.t);
    row = (f) => s.timeline.map((p) => { const x = p.f[f]; return key === 'income' ? x.incP + x.incM : x[key]; });
  }
  const curves = world.factions.filter((f) => s.report.f[f.id]).map((f) => {
    const i = t.findIndex((x) => x >= fallen(f.id));
    return { f: f.id, v: row(f.id), end: i < 0 ? t.length - 1 : i };
  });
  return { key, t, curves, max: niceMax(Math.max(0, ...curves.flatMap((c) => c.v.slice(0, c.end + 1)))) };
}

const W = 380;
const H = 132;
const PAD = { l: 34, r: 26, t: 10, b: 17 };
/** Bitmap pixels per unit: sharp on a high-density screen too. */
const DENSITY = 2;

const figure = (n: number): string => (n < 1000 ? String(Math.round(n)) : `${n < 9950 ? Number((n / 1000).toFixed(1)) : Math.round(n / 1000)}k`);
const xOf = (d: ChartData, at: number): number => PAD.l + ((at - d.t[0]) / Math.max(1, d.t[d.t.length - 1] - d.t[0])) * (W - PAD.l - PAD.r);
const nearest = (d: ChartData, at: number): number => d.t.reduce((b, x, i) => (Math.abs(x - at) < Math.abs(d.t[b] - at) ? i : b), 0);

function draw(canvas: HTMLCanvasElement, world: World, d: ChartData, hoverT: number | null): void {
  const g = canvas.getContext('2d');
  if (!g) return;
  g.setTransform(DENSITY, 0, 0, DENSITY, 0, 0);
  g.clearRect(0, 0, W, H);
  const ph = H - PAD.t - PAD.b;
  const y = (v: number): number => PAD.t + ph - (v / d.max) * ph;
  g.lineWidth = 1;
  g.font = '10px monospace';
  g.fillStyle = '#4f5647';
  g.strokeStyle = 'rgba(90,74,50,0.18)';
  g.textAlign = 'right';
  for (const v of [0, d.max / 2, d.max]) {
    g.beginPath(); g.moveTo(PAD.l, y(v)); g.lineTo(W - PAD.r, y(v)); g.stroke();
    g.fillText(figure(v), PAD.l - 4, y(v) + 3);
  }
  g.textAlign = 'left';
  g.fillText(fmtTime(d.t[0]), PAD.l, H - 4);
  g.textAlign = 'right';
  g.fillText(fmtTime(d.t[d.t.length - 1]), W - PAD.r, H - 4);
  // Pacts made (solid) and ended (dotted): most turns of the curves have to do with them.
  g.strokeStyle = 'rgba(39,44,39,0.45)';
  for (const c of world.pacts?.changes ?? []) {
    if (c.t < d.t[0] || c.t > d.t[d.t.length - 1]) continue;
    g.setLineDash(c.kind === 'enter' ? [] : [2, 3]);
    g.beginPath(); g.moveTo(xOf(d, c.t), PAD.t); g.lineTo(xOf(d, c.t), PAD.t + ph); g.stroke();
  }
  g.setLineDash([]);
  g.lineWidth = 2;
  g.lineJoin = 'round';
  for (const c of d.curves) {
    g.strokeStyle = world.factions[c.f].color;
    g.beginPath();
    for (let i = 0; i <= c.end; i++) { if (i === 0) g.moveTo(xOf(d, d.t[i]), y(c.v[i])); else g.lineTo(xOf(d, d.t[i]), y(c.v[i])); }
    g.stroke();
  }
  // Each line's numeral at its end, moved apart where they meet.
  const ends = d.curves.map((c) => ({ c, x: xOf(d, d.t[c.end]), y: y(c.v[c.end]) })).sort((a, b) => a.y - b.y);
  ends.forEach((e, i) => { if (i > 0) e.y = Math.max(e.y, ends[i - 1].y + 11); });
  for (let i = ends.length - 1, low = PAD.t + ph + 4; i >= 0; low = ends[i].y - 11, i--) ends[i].y = Math.min(ends[i].y, low);
  g.textAlign = 'left';
  g.font = 'bold 10px sans-serif';
  for (const e of ends) {
    g.fillStyle = world.factions[e.c.f].color;
    g.fillRect(e.x + 3, e.y - 4, 3, 8);
    g.fillStyle = '#272c27';
    g.fillText(world.factions[e.c.f].roman, e.x + 8, e.y + 3.5);
  }
  if (hoverT === null) return;
  const i = nearest(d, hoverT);
  const hx = xOf(d, d.t[i]);
  g.strokeStyle = 'rgba(39,44,39,0.7)';
  g.lineWidth = 1;
  g.beginPath(); g.moveTo(hx, PAD.t); g.lineTo(hx, PAD.t + ph); g.stroke();
  for (const c of d.curves) {
    if (i > c.end) continue;
    g.fillStyle = '#f4ecd9';
    g.beginPath(); g.arc(hx, y(c.v[i]), 4.5, 0, Math.PI * 2); g.fill();
    g.fillStyle = world.factions[c.f].color;
    g.beginPath(); g.arc(hx, y(c.v[i]), 3, 0, Math.PI * 2); g.fill();
  }
}

/** The six charts. The pointer on one shows the same moment in all: the figures of every side stand in each head. */
export function buildCharts(world: World, mode: ReportSeriesMode, hover: ChartHover): HTMLElement {
  const box = h('div', { class: 'rep-charts' });
  if (world.stats.timeline.length < 2) { box.append(h('div', { class: 'rep-note' }, t('rep.chartSoon'))); return box; }
  const charts = CHARTS.map((key) => {
    const d = chartData(world, key, mode);
    const canvas = h('canvas', { class: 'rep-chart', width: W * DENSITY, height: H * DENSITY });
    const read = h('span', { class: 'rep-read num' });
    canvas.addEventListener('mousemove', (e) => {
      const r = canvas.getBoundingClientRect();
      const k = Math.max(0, Math.min(1, (((e.clientX - r.left) / Math.max(1, r.width)) * W - PAD.l) / (W - PAD.l - PAD.r)));
      hover.t = d.t[0] + k * (d.t[d.t.length - 1] - d.t[0]);
      all();
    });
    canvas.addEventListener('mouseleave', () => { hover.t = null; all(); });
    const title = key === 'lost' || key === 'kills' ? `${t(`rep.chart.${key}`)} · ${mode === 'cumulative' ? t('rep.cumulative') : t('rep.perBucket', { s: world.stats.report.bucketS })}` : t(`rep.chart.${key}`);
    box.append(h('div', { class: 'rep-chart-box' }, h('div', { class: 'rep-chart-head' }, h('span', { class: 'lbl', title: t(`rep.chart.${key}Tip`) }, title), read), canvas));
    return { d, canvas, read };
  });
  const all = (): void => {
    for (const c of charts) {
      draw(c.canvas, world, c.d, hover.t);
      if (hover.t === null) { c.read.replaceChildren(); continue; }
      const i = nearest(c.d, hover.t);
      c.read.replaceChildren(h('span', {}, fmtTime(c.d.t[i])), ...c.d.curves.map((x) => h('span', {},
        h('i', { style: `background:${world.factions[x.f].color}` }), `${world.factions[x.f].roman} ${i > x.end ? '—' : figure(x.v[i])}`)));
    }
  };
  all();
  return box;
}
