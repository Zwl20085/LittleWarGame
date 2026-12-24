import { nextLevel } from '../sim/orderPriority';
import { bridgeView } from '../sim/bridgeDamage';
import { bridgeSites } from '../sim/bridgeSites';
import { DEMOLITION, ENGINEER_AB, PONTOON_ORDER } from '../sim/engineerTable';
import { PONTOON } from '../sim/engineering';
import type { EngineerJobView } from '../sim/engineerJobs';
import { stationOwner } from '../sim/rail';
import type { World } from '../sim/world';
import type { GameContext } from './context';
import { h, PressGuard } from './dom';
import { lang, t } from './i18n';

/** Station label: its settlement's name, or its capital's. */
export function stationName(w: World, placeIdx: number): string {
  if (placeIdx >= 0) return w.objectives[placeIdx]?.name[lang()] ?? '?';
  return w.map.cities[-1 - placeIdx]?.name[lang()] ?? '?';
}

/** Open jobs as the mirror knows them (snapshot job view; the worker's own list when run in-process). */
const jobsOf = (w: World): readonly { kind: string; lineId: number; owner: number; worker: number }[] => w.transport?.jobView ?? w.transport?.jobs ?? [];

/** Engineers that are free to take a job: not on a manual order, not riding, not already a transport worker (review MEDIUM 11). */
function freeEngineers(w: World, owner: number): number {
  const busy = new Set(jobsOf(w).filter((j) => j.owner === owner).map((j) => j.worker));
  let n = 0;
  for (const u of w.aliveUnits) if (u.owner === owner && u.hp > 0 && u.def.id === 'engineer' && !u.manual && !u.rail && !busy.has(u.id)) n++;
  return n;
}

/**
 * 3.0 Engineering popover (V30_SPEC section 10): build a road (two map points), rebuild a cut own
 * rail line (list), extend the rail from a station to a town (two clicks). The map clicks are
 * handled by the input controller through `ctx.mode = { kind: 'engineer', ... }`.
 */
export class EngineeringPanel {
  readonly el: HTMLElement;
  private open = false;
  private sig = '';
  private readonly guard: PressGuard;

  constructor(private readonly ctx: GameContext) {
    this.el = h('div', { class: 'eco eng panel' });
    this.el.style.display = 'none';
    this.guard = new PressGuard(this.el);
  }

  dispose(): void {
    this.guard.dispose();
  }

  /** Hotkeys P / N: take up the pontoon or the demolition tool (the same again puts it down). */
  pickTool(tool: 'pontoon' | 'demolish'): void {
    const m = this.ctx.mode;
    this.ctx.mode = m.kind === 'engineer' && m.tool === tool ? { kind: 'normal' } : { kind: 'engineer', tool };
    this.sig = '';
  }

  /** Bridges with the player's charges: site id, place, progress 0..255 (255 = ready). */
  private charges(w: World): { id: number; x: number; z: number; v: number }[] {
    const v = bridgeView(w);
    const sites = bridgeSites(w.terrain);
    const out: { id: number; x: number; z: number; v: number }[] = [];
    for (let i = 0; i < sites.length; i++) if (v.charge[i] > 0 && v.chargeOwner[i] === this.ctx.playerId) out.push({ id: i, x: Math.round(sites[i].x), z: Math.round(sites[i].z), v: v.charge[i] });
    return out;
  }

  toggle(): void {
    this.open = !this.open;
    this.sig = '';
    if (!this.open && this.ctx.mode.kind === 'engineer') this.ctx.mode = { kind: 'normal' };
  }

  relabel(): void {
    this.sig = '';
  }

  /** Map-pick hint for the HUD mode strip ('' when not picking). */
  modeHint(): string {
    const m = this.ctx.mode;
    if (m.kind !== 'engineer') return '';
    if (m.tool === 'road') return t(m.a ? 'eng.pickRoadB' : 'eng.pickRoadA');
    const k = this.ctx.match.world.data.rules.proposed_defaults.army_scale ?? 1;
    if (m.tool === 'pontoon') return t('eng.pickPontoon', { m: PONTOON_ORDER.maxWidthM, cost: Math.round(PONTOON.costM * k) });
    if (m.tool === 'demolish') return t('eng.pickBridge', { cost: Math.round(DEMOLITION.costM * k) });
    return t(m.station === null ? 'eng.pickStation' : 'eng.pickTown');
  }

  private cutLines(w: World): { id: number; a: number; b: number; held: boolean; busy: boolean }[] {
    const st = w.transport;
    const me = this.ctx.playerId;
    if (!st) return [];
    const repairing = new Set(jobsOf(w).filter((j) => j.kind === 'rail' && j.lineId >= 0).map((j) => j.lineId));
    const out: { id: number; a: number; b: number; held: boolean; busy: boolean }[] = [];
    for (const l of st.lines) {
      if (!l.cut) continue;
      const sa = st.stations[l.a];
      const sb = st.stations[l.b];
      const oa = stationOwner(w, sa);
      const ob = stationOwner(w, sb);
      if (oa !== me && ob !== me) continue;
      out.push({ id: l.id, a: sa.placeIdx, b: sb.placeIdx, held: oa === me && ob === me, busy: repairing.has(l.id) });
    }
    return out;
  }

  refresh(): void {
    const w = this.ctx.match.world;
    if (!this.open || this.ctx.spectator) {
      this.el.style.display = 'none';
      return;
    }
    this.el.style.display = '';
    const cuts = this.cutLines(w);
    const eng = freeEngineers(w, this.ctx.playerId);
    const m = this.ctx.mode;
    const tool = m.kind === 'engineer' ? m.tool : '';
    const me = w.factions[this.ctx.playerId];
    const charges = this.charges(w);
    const jobs: readonly EngineerJobView[] = me?.engJobs ?? [];
    const pct = (x: number): number => Math.round(Math.max(0, Math.min(1, x)) * 100);
    const sig = JSON.stringify([cuts, eng, tool, lang(), me?.autoEngineering, me?.autoEngReason, charges, jobs.map((j) => [j.kind, j.id, Math.round(j.progress * 20), j.workers, j.ready, j.level])]);
    if (sig === this.sig || this.guard.held) return;
    this.sig = sig;
    const pick = (mode: typeof m): void => { this.ctx.mode = mode; this.sig = ''; };
    this.el.innerHTML = '';
    this.el.append(
      h('div', { class: 'title' }, t('eng.title'), h('button', { class: 'btn icon close', onclick: () => this.toggle() }, '×')),
      // 3.0.1: the engineers work on their own unless the player takes them over.
      ...(me ? [h('div', { class: 'row' },
        h('button', { class: `btn ${me.autoEngineering ? 'on' : ''}`, title: t('auto.engTip'), 'aria-pressed': String(me.autoEngineering), onclick: () => this.ctx.issue({ type: 'setAutoEngineering', on: !me.autoEngineering }) },
          t(me.autoEngineering ? 'auto.engOn' : 'auto.engOff')),
        me.autoEngineering && me.autoEngReason ? h('span', { class: 'small' }, t(me.autoEngReason)) : null)] : []),
      ...(w.transport ? [h('div', { class: 'row' },
        h('button', { class: `btn ${tool === 'road' ? 'on' : ''}`, onclick: () => pick(tool === 'road' ? { kind: 'normal' } : { kind: 'engineer', tool: 'road', a: null }) }, t('eng.road')),
        h('button', { class: `btn ${tool === 'extend' ? 'on' : ''}`, onclick: () => pick(tool === 'extend' ? { kind: 'normal' } : { kind: 'engineer', tool: 'extend', station: null }) }, t('eng.extend')))] : []),
      // 6.0 stage C: pontoons and bridge demolition.
      h('div', { class: 'row' },
        ...(ENGINEER_AB.pontoon ? [h('button', { class: `btn ${tool === 'pontoon' ? 'on' : ''}`, title: t('eng.pontoonTip'), onclick: () => pick(tool === 'pontoon' ? { kind: 'normal' } : { kind: 'engineer', tool: 'pontoon' }) }, t('eng.pontoon'))] : []),
        ...(ENGINEER_AB.demolition ? [h('button', { class: `btn ${tool === 'demolish' ? 'on' : ''}`, title: t('eng.demolishTip'), onclick: () => pick(tool === 'demolish' ? { kind: 'normal' } : { kind: 'engineer', tool: 'demolish' }) }, t('eng.demolish'))] : [])),
      h('div', { class: 'small' }, t('eng.engineers', { n: eng })),
      ...(eng === 0 ? [h('div', { class: 'small' }, t('eng.noEngineer'))] : []),
      ...(charges.length > 0 ? [h('div', { class: 'title small' }, t('eng.charges'))] : []),
      ...charges.map((c) => h('div', { class: 'row' },
        h('span', { class: 'small', style: 'cursor:pointer', onclick: () => this.ctx.renderer.orderMarker({ x: c.x, z: c.z }, '#e0563a') }, `${t('eng.chargeRow', { x: c.x, z: c.z })} · ${c.v >= 255 ? t('eng.chargeReady') : t('eng.chargeLaying', { p: Math.round((c.v / 255) * 100) })}`),
        h('button', { class: 'btn danger', title: t('eng.blowTip'), onclick: () => this.ctx.issue({ type: 'blowBridge', site: c.id }) }, t(c.v >= 255 ? 'eng.blow' : 'eng.blowWhenReady')),
        h('button', { class: 'btn', onclick: () => this.ctx.issue({ type: 'cancelDemolition', site: c.id }) }, t('eng.chargeCancel')))),
      h('div', { class: 'title small' }, t('eng.jobs')),
      ...(jobs.length === 0 ? [h('div', { class: 'small' }, t('eng.noJobs'))] : []),
      ...jobs.map((j) => h('div', { class: 'row' },
        h('span', { class: 'small', style: 'cursor:pointer', title: t('eng.jobGo'), onclick: () => this.ctx.renderer.orderMarker({ x: j.x, z: j.z }, '#d9c27a') },
          t('eng.jobRow', { kind: t(`eng.job.${j.kind}`), p: pct(j.progress), n: j.workers })),
        // (command priority: the job's level, one click to the next; a drawn line's is set in the drawing panel)
        ...(j.kind === 'drawn' ? [] : [h('button', { class: `btn dr-level lv-${j.level ?? 'normal'}`, title: t('prio.tip'), onclick: () => { this.ctx.issue({ type: 'setPriority', target: 'job', kind: j.kind, id: j.id, level: nextLevel(j.level) }); this.sig = ''; } }, t(`prio.${j.level ?? 'normal'}`))]))),
      h('div', { class: 'small' }, t('eng.idle')),
      ...(w.transport ? [h('div', { class: 'title small' }, t('eng.repair'))] : []),
      ...(w.transport && cuts.length === 0 ? [h('div', { class: 'small' }, t('eng.noCut'))] : []),
      ...cuts.map((c) => h('div', { class: 'row' },
        h('span', { class: 'small' }, t('eng.line', { n: c.id + 1, a: stationName(w, c.a), b: stationName(w, c.b) }), c.held ? '' : ` ${t('eng.notHeld')}`),
        h('button', { class: 'btn', disabled: !c.held || c.busy, onclick: () => this.ctx.issue({ type: 'repairRail', lineId: c.id }) }, t(c.busy ? 'eng.repairing' : 'eng.fix')))),
    );
  }
}
