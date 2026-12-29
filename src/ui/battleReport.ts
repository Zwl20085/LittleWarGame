import { OWN_FIRE, REPORT_CAUSES, type BattleReport, type FactionReport, type MatchStats } from '../sim/stats';
import { navyOf } from '../sim/naval/ships';
import type { World } from '../sim/world';
import type { GameContext } from './context';
import { fmtTime, h, PressGuard, setText } from './dom';
import { lang, t, unitShortName } from './i18n';
import { cityLabel, factionLabel, objectiveLabel } from './labels';
import { buildCharts, type ChartHover, type ReportSeriesMode } from './reportCharts';

/** Row order of the by-arm tables; unit types not listed here follow in the order they first appear. */
const ARM_ORDER = ['infantry', 'motor_inf', 'recon', 'engineer', 'mg', 'mortar', 'at_gun', 'aa_gun', 'howitzer', 'salvo_launcher', 'tactical_launcher', 'missile_launcher', 'rail_gun_light', 'rail_gun_heavy', 'rail_gun_super', 'light_tank', 'medium_tank', 'heavy_tank', 'supply_truck', 'commander', 'train', 'supply_ship', 'merchant_ship', 'destroyer', 'submarine', 'battleship', 'carrier'];
/** Captures listed (newest first). */
const CAPTURE_ROWS = 40;

export interface ReportView {
  /**
   * null: every side is shown (open information, spectating, or the match is over). A faction id:
   * fog of war, the tables show only that side's losses and its own confirmed kills. (The curves show every side always.)
   */
  readonly viewer: number | null;
  readonly mode: ReportSeriesMode;
  readonly final: boolean;
  readonly hover: ChartHover;
}

/** Who may see what: in a fog-of-war match a living player sees only its own side until the match ends. */
export function reportViewer(world: World, playerId: number, spectator: boolean): number | null {
  const me = world.factions[playerId];
  return world.config.infoMode === 'fog' && !spectator && !world.result && !!me?.alive ? playerId : null;
}

const armName = (id: string): string => (id === 'other' ? t('rep.cause.other') : id === '?' ? t('rep.mines') : id === OWN_FIRE ? t('rep.ownFire') : id === 'fixed' ? t('rep.fixed') : unitShortName(id));

/** 1234 -> 1.2k, 12345 -> 12k: the damage tables have up to fifteen columns. */
export const short = (n: number): string => (n < 1000 ? String(Math.round(n)) : n < 9950 ? `${(n / 1000).toFixed(1)}k` : `${Math.round(n / 1000)}k`);

/** What one class did, over the sides shown (stats.byType). */
export interface ClassRow { readonly id: string; readonly dmg: number; readonly share: number; readonly perS: number; readonly value: number; readonly spent: number }

/** Classes that did damage or were fielded with a weapon, the most damage first. `perS`: damage per second of one unit's time on the field. */
export function classRows(s: Pick<MatchStats, 'byType'>, ids: readonly number[]): ClassRow[] {
  const sum = new Map<string, { dmg: number; value: number; alive: number; spent: number }>();
  for (const f of ids) for (const [id, r] of Object.entries(s.byType[f] ?? {})) {
    let c = sum.get(id);
    if (!c) sum.set(id, (c = { dmg: 0, value: 0, alive: 0, spent: 0 }));
    c.dmg += r.dmgDealt;
    c.value += r.killValue;
    c.alive += r.aliveSeconds;
    c.spent += r.spent;
  }
  const total = [...sum.values()].reduce((n, c) => n + c.dmg, 0);
  return [...sum].filter(([, c]) => c.dmg > 0).sort((a, b) => b[1].dmg - a[1].dmg || (a[0] < b[0] ? -1 : 1))
    .map(([id, c]) => ({ id, dmg: c.dmg, share: c.dmg / total, perS: c.alive > 0 ? c.dmg / c.alive : NaN, value: c.value, spent: c.spent }));
}

/** Rows and columns of a pooled matrix (attacker class x victim class) that have something in them. */
export function crossTable(m: MatchStats['matrix'], what: 'kills' | 'dmg'): { readonly rows: string[]; readonly cols: string[]; readonly at: (row: string, col: string) => number } {
  const at = (row: string, col: string): number => m[row]?.[col]?.[what] ?? 0;
  const seen = [...new Set([...Object.keys(m), ...Object.values(m).flatMap((r) => Object.keys(r))])];
  const rank = (id: string): number => { const i = ARM_ORDER.indexOf(id); return i >= 0 ? i : 100 + ['fixed', '?', OWN_FIRE].indexOf(id); };
  const keys = seen.sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : 1));
  // Under one point of health is a rounding remainder, not a hit.
  const least = what === 'dmg' ? 0.5 : 1;
  return { rows: keys.filter((a) => keys.some((v) => at(a, v) >= least)), cols: keys.filter((v) => keys.some((a) => at(a, v) >= least)), at };
}

/** Kill / loss ratio text: "—" with nothing on either side, "∞" for kills without a loss. */
export function ratioText(kills: number, lost: number): string {
  if (kills === 0 && lost === 0) return '—';
  if (lost === 0) return '∞';
  return (kills / lost).toFixed(2);
}

/** Changes whenever the rendered report would: totals, capture count, timeline length, language. */
export function reportSignature(world: World, view: ReportView): string {
  const r = world.stats?.report;
  if (!r) return 'none';
  const parts: (string | number)[] = [lang(), view.viewer ?? -1, view.mode, view.final ? 1 : 0, r.captures.length, r.captures[r.captures.length - 1]?.t ?? 0];
  for (const f of r.f) parts.push(f.producedTotal, f.lostTotal, f.killsTotal, f.worksLost, f.worksKilled, f.captured, f.placesLost, f.prisonersTaken ?? 0, f.prisonersLost ?? 0, Math.round((f.supplyDelivered ?? 0) / 20), Math.round(f.supplyLost ?? 0));
  // The charts get a point with every sample, also with no new loss.
  parts.push(world.stats.timeline.length, world.pacts?.changes.length ?? 0);
  return parts.join(',');
}

interface Column {
  readonly head: HTMLElement | string;
  readonly get: (key: string) => number;
}

function sideBadge(world: World, f: number): HTMLElement {
  const fac = world.factions[f];
  if (!fac) return h('span', { class: 'rep-neutral' }, t('rep.neutral'));
  return h('span', { class: 'roman', style: `background:${fac.color}`, title: factionLabel(world, f) }, fac.roman);
}

/** A table with one row per key that has a non-zero cell, plus a totals row. */
function matrix(title: string, rowHead: string, keys: readonly string[], name: (key: string) => string, cols: readonly Column[]): HTMLElement | null {
  const rows = keys.filter((k) => cols.some((c) => c.get(k) > 0));
  if (rows.length === 0) return null;
  const cell = (n: number): HTMLElement => h('td', { class: `num ${n === 0 ? 'zero' : ''}` }, n === 0 ? '·' : String(n));
  return h('div', { class: 'rep-block' },
    h('div', { class: 'lbl' }, title),
    h('table', { class: 'rep-table' },
      h('thead', {}, h('tr', {}, h('th', {}, rowHead), ...cols.map((c) => h('th', { class: 'num' }, c.head)))),
      h('tbody', {},
        ...rows.map((k) => h('tr', {}, h('td', {}, name(k)), ...cols.map((c) => cell(c.get(k))))),
        h('tr', { class: 'rep-total' }, h('td', {}, t('rep.total')), ...cols.map((c) => cell(rows.reduce((n, k) => n + c.get(k), 0)))))));
}

function armKeys(sides: readonly FactionReport[], pick: (f: FactionReport) => Readonly<Record<string, number>>[]): string[] {
  const keys = [...ARM_ORDER];
  for (const f of sides) for (const tbl of pick(f)) for (const k of Object.keys(tbl)) if (!keys.includes(k) && k !== 'other') keys.push(k);
  keys.push('other');
  return keys;
}

function crossBlock(m: MatchStats['matrix'], what: 'kills' | 'dmg', title: string, tip: string): HTMLElement | null {
  const c = crossTable(m, what);
  if (c.rows.length === 0) return null;
  const least = what === 'dmg' ? 0.5 : 1;
  const max = Math.max(...c.rows.flatMap((a) => c.cols.map((v) => c.at(a, v))));
  const text = (n: number): string => (n < least ? '·' : what === 'dmg' ? short(n) : String(n));
  // Shade by share of the largest cell: the few that matter are found without reading every figure.
  const cell = (n: number): HTMLElement => h('td', { class: `num ${n < least ? 'zero' : ''}`, style: n >= least ? `background:rgba(150,60,40,${(0.05 + 0.3 * Math.sqrt(n / max)).toFixed(2)})` : undefined }, text(n));
  const add = (v: readonly number[]): number => v.reduce((a, b) => a + b, 0);
  const total = (n: number): HTMLElement => h('td', { class: 'num rep-sum' }, text(n));
  const colSum = c.cols.map((v) => add(c.rows.map((a) => c.at(a, v))));
  return h('div', { class: 'rep-block rep-cross' },
    h('div', { class: 'lbl', title: tip }, title),
    h('table', { class: 'rep-table' },
      h('thead', {}, h('tr', {}, h('th', {}, t('rep.byVictim')), ...c.cols.map((v) => h('th', { class: 'num' }, armName(v))), h('th', { class: 'num' }, t('rep.total')))),
      h('tbody', {},
        ...c.rows.map((a) => h('tr', {}, h('td', {}, armName(a)), ...c.cols.map((v) => cell(c.at(a, v))), total(add(c.cols.map((v) => c.at(a, v)))))),
        h('tr', { class: 'rep-total' }, h('td', {}, t('rep.total')), ...colSum.map(total), total(add(colSum))))));
}

function classBlock(rows: readonly ClassRow[]): HTMLElement | null {
  if (rows.length === 0) return null;
  const num = (s: string): HTMLElement => h('td', { class: 'num' }, s);
  const th = (key: string): HTMLElement => h('th', { class: 'num', title: t(`${key}Tip`) }, t(key));
  return h('div', { class: 'rep-block' },
    h('div', { class: 'lbl' }, t('rep.classes')),
    h('table', { class: 'rep-table' },
      h('thead', {}, h('tr', {}, h('th', {}, t('rep.arm')), th('rep.dmg'), th('rep.dmgShare'), th('rep.perS'), th('rep.destroyed'), th('rep.payback'))),
      h('tbody', {}, ...rows.map((r) => h('tr', {}, h('td', {}, armName(r.id)), num(short(r.dmg)), num(`${(100 * r.share).toFixed(1)}%`),
        num(Number.isNaN(r.perS) ? '—' : r.perS.toFixed(2)), num(short(r.value)), num(r.spent > 0 ? (r.value / r.spent).toFixed(2) : '—'))))));
}

/**
 * The report body shared by the live panel and the end-of-match screen: the curves of all sides, per-side summary, losses
 * by arm and by cause, kills by arm and the list of captures.
 * `onMode` switches the curves of losses and kills between per-bucket and cumulative.
 */
export function buildReportBody(world: World, view: ReportView, onMode: (m: ReportSeriesMode) => void): HTMLElement {
  const r: BattleReport | undefined = world.stats?.report;
  const body = h('div', { class: 'rep-body' });
  if (!r) return body;
  const viewer = view.viewer;
  const ids = world.factions.map((f) => f.id).filter((id) => r.f[id] && (viewer === null || id === viewer));
  const sides = ids.map((id) => r.f[id]);

  // The curves first: every side, whatever the fog.
  const modeBtn = (m: ReportSeriesMode, label: string): HTMLElement =>
    h('button', { class: `btn ${view.mode === m ? 'on' : ''}`, onclick: () => onMode(m) }, label);
  body.append(h('div', { class: 'rep-legends' },
    ...world.factions.map((f) => h('span', { class: `rep-legend ${f.alive ? '' : 'dead'}` }, sideBadge(world, f.id), ' ', cityLabel(world, f.id))),
    h('span', { class: 'rep-modes', title: t('rep.modeTip') }, modeBtn('bucket', t('rep.perBucket', { s: r.bucketS })), modeBtn('cumulative', t('rep.cumulative')))),
  buildCharts(world, view.mode, view.hover));
  if (world.pacts?.changes.length) body.append(h('div', { class: 'rep-note' }, t('rep.pactLines')));
  if (viewer !== null) body.append(h('div', { class: 'rep-note' }, t('rep.fogNote')));

  // Summary: one row per side.
  const th = (key: string, tip?: string): HTMLElement => h('th', { class: 'num', title: tip ? t(tip) : undefined }, t(key));
  body.append(h('table', { class: 'rep-table rep-summary' },
    h('thead', {}, h('tr', {}, h('th', {}, t('rep.side')), th('rep.produced'), th('rep.lost'), th('rep.kills'), th('rep.ratio', 'rep.ratioTip'), th('rep.value', 'rep.valueTip'), th('rep.places'), th('rep.works', 'rep.worksTip'), th('rep.prisoners', 'rep.prisonersTip'), th('rep.supply', 'rep.supplyTip'))),
    h('tbody', {}, ...ids.map((id) => {
      const f = r.f[id];
      const fac = world.factions[id];
      return h('tr', { class: fac.alive ? '' : 'dead' },
        h('td', {}, sideBadge(world, id), ' ', factionLabel(world, id)),
        h('td', { class: 'num' }, String(f.producedTotal)),
        h('td', { class: 'num' }, String(f.lostTotal)),
        h('td', { class: 'num' }, String(f.killsTotal)),
        h('td', { class: 'num' }, ratioText(f.killsTotal, f.lostTotal)),
        h('td', { class: 'num' }, String(Math.round(f.lostValue))),
        h('td', { class: 'num' }, `+${f.captured} / −${f.placesLost}`),
        h('td', { class: 'num' }, `${f.worksLost} / ${f.worksKilled}`),
        h('td', { class: 'num' }, `${f.prisonersTaken ?? 0} / ${f.prisonersLost ?? 0}`),
        h('td', { class: 'num' }, `${Math.round(f.supplyDelivered ?? 0)} / ${Math.round(f.supplyLost ?? 0)}`));
    }))));

  // At sea: what each side's ships carried, sank and lost.
  if (world.map.sea) {
    body.append(h('table', { class: 'rep-table rep-summary' },
      h('thead', {}, h('tr', {}, h('th', {}, t('rep.sea')), ...['rep.shipped', 'rep.seaTrucks', 'rep.sunkSp', 'rep.shipsSunk', 'rep.shipsLost', 'rep.trade', 'rep.tradeLost'].map((k) => h('th', { class: 'num' }, t(k))))),
      h('tbody', {}, ...ids.map((id) => {
        const n = navyOf(world.factions[id]).tally;
        return h('tr', {}, h('td', {}, sideBadge(world, id)), ...[n.shipped, n.trucks, n.sunkSp, n.sunk, n.lost, n.trade, n.tradeLost].map((v) => h('td', { class: 'num' }, String(Math.round(v)))));
      }))));
  }

  // In the air: flights, aircraft brought down and lost.
  if (ids.some((id) => { const n = world.factions[id].airTally; return n.sorties + n.downed + n.lost > 0; })) {
    body.append(h('table', { class: 'rep-table rep-summary' },
      h('thead', {}, h('tr', {}, h('th', {}, t('rep.air')), ...['rep.sorties', 'rep.downed', 'rep.planesLost'].map((k) => h('th', { class: 'num' }, t(k))))),
      h('tbody', {}, ...ids.map((id) => {
        const n = world.factions[id].airTally;
        return h('tr', {}, h('td', {}, sideBadge(world, id)), ...[n.sorties, n.downed, n.lost].map((v) => h('td', { class: 'num' }, String(v))));
      }))));
  }

  const sideCols = (pick: (f: FactionReport) => Readonly<Record<string, number | undefined>>): Column[] =>
    ids.map((id) => ({ head: sideBadge(world, id), get: (k: string) => pick(r.f[id])[k] ?? 0 }));
  const own = viewer !== null ? r.f[viewer] : undefined;
  const causeName = (k: string): string => t(`rep.cause.${k}`);
  const blocks = [
    matrix(t('rep.byArm'), t('rep.arm'), armKeys(sides, (f) => [f.lost, f.kills]), armName, own
      ? [{ head: t('rep.ownLost'), get: (k) => own.lost[k] ?? 0 }, { head: t('rep.ownKills'), get: (k) => own.kills[k] ?? 0 }]
      : sideCols((f) => f.lost)),
    matrix(t('rep.byCause'), t('rep.cause'), REPORT_CAUSES, causeName, own
      ? [{ head: t('rep.ownLost'), get: (k) => (own.lostByCause as Record<string, number | undefined>)[k] ?? 0 }, { head: t('rep.ownKills'), get: (k) => (own.killsByCause as Record<string, number | undefined>)[k] ?? 0 }]
      : sideCols((f) => f.lostByCause)),
    matrix(t('rep.killsByArm'), t('rep.arm'), armKeys(sides, (f) => [f.killsByArm]), armName, sideCols((f) => f.killsByArm)),
  ].filter((b): b is HTMLElement => b !== null);
  if (blocks.length > 0) body.append(h('div', { class: 'rep-grid' }, ...blocks));
  else body.append(h('div', { class: 'rep-note' }, t('rep.none')));

  // What each class did; who destroyed and damaged whom. The matrices pool all sides, so a fog player gets them when the match is over.
  const classes = classBlock(classRows(world.stats, ids));
  if (classes) body.append(classes);
  if (viewer === null) for (const [what, key] of [['kills', 'rep.crossKills'], ['dmg', 'rep.crossDmg']] as const) {
    const b = crossBlock(world.stats.matrix, what, t(key), t('rep.crossTip'));
    if (b) body.append(b);
  }

  // Captures, newest first.
  const caps = r.captures.filter((c) => viewer === null || c.from === viewer || c.to === viewer);
  const shown = caps.slice(-CAPTURE_ROWS).reverse();
  body.append(h('div', { class: 'rep-block' },
    h('div', { class: 'lbl' }, t('rep.captures'), caps.length > shown.length ? ` ${t('rep.more', { n: shown.length })}` : ''),
    shown.length === 0
      ? h('div', { class: 'rep-note' }, t('rep.noCaptures'))
      : h('div', { class: 'rep-captures' }, ...shown.map((c) => h('div', { class: 'rep-cap' },
        h('span', { class: 'num' }, fmtTime(c.t)),
        h('span', { class: 'rep-place' }, objectiveLabel(world, c.obj), h('span', { class: 'small' }, ` ${t(`rep.kind.${c.kind}`)}`)),
        h('span', { class: 'rep-hands' }, sideBadge(world, c.from), ' → ', sideBadge(world, c.to)))))));
  return body;
}

/**
 * 6.0 live battle report (docs/V6_DESIGN.md 3.4): a panel the player opens at any time (top-bar
 * button or J). It reads `world.stats.report`, which the worker sends with the rest of the stats
 * every 20th snapshot, and rebuilds only when the figures change.
 */
export class BattleReportPanel {
  readonly el: HTMLElement;
  private open = false;
  private sig = '';
  private mode: ReportSeriesMode = 'cumulative';
  private readonly hover: ChartHover = { t: null };
  private readonly guard: PressGuard;
  /** "as of mm:ss" in the title: follows the clock between rebuilds. */
  private readonly stamp = h('span', { class: 'small num' });

  constructor(private readonly ctx: GameContext) {
    this.el = h('div', { class: 'rep panel paper-stack' });
    this.el.style.display = 'none';
    this.guard = new PressGuard(this.el);
  }

  get isOpen(): boolean {
    return this.open;
  }

  toggle(): void {
    this.open = !this.open;
    this.hover.t = null;
    this.sig = '';
    this.refresh();
  }

  relabel(): void {
    this.sig = '';
  }

  refresh(): void {
    if (!this.open) {
      this.el.style.display = 'none';
      return;
    }
    this.el.style.display = '';
    const w = this.ctx.match.world;
    const view: ReportView = { viewer: reportViewer(w, this.ctx.playerId, this.ctx.spectator), mode: this.mode, final: !!w.result, hover: this.hover };
    setText(this.stamp, view.final ? t('rep.final') : t('rep.at', { t: fmtTime(w.time) }));
    const sig = reportSignature(w, view);
    if (sig === this.sig || this.guard.held) return;
    this.sig = sig;
    const scroll = this.el.querySelector('.rep-body')?.scrollTop ?? 0;
    const body = buildReportBody(w, view, (m) => {
      this.mode = m;
      this.sig = '';
    });
    this.el.replaceChildren(
      h('div', { class: 'title' }, t('rep.title'),
        this.stamp,
        h('button', { class: 'btn icon close', onclick: () => this.toggle() }, '×')),
      body);
    body.scrollTop = scroll;
  }

  dispose(): void {
    this.guard.dispose();
  }
}
