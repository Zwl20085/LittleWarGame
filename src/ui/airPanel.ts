import { baseOf, fieldFor, fieldsOf, freeStands, isHome, stormed } from '../sim/airfields';
import { inTheAir, planesIn, raidsShown, wingsFor, type Plane, type PlaneState, type Wing } from '../sim/air';
import { AIR, PLANE_KINDS, type PlaneKind } from '../sim/airTable';
import type { EconBuilding, Faction } from '../sim/types';
import type { World } from '../sim/world';
import type { GameContext } from './context';
import { fmtTime, h } from './dom';
import { t } from './i18n';
import { objectiveLabel } from './labels';

/** (`unpaid`: the work on it has not begun, for want of munitions) */
const stateOf = (p: Plane): PlaneState | 'unpaid' => (p.state === 'refit' && !p.paid ? 'unpaid' : p.state);
/** What a squadron is doing, in one word: what the most active of its aircraft does. */
const ACTIVE = ['over', 'out', 'takeoff', 'home', 'landing', 'taxi', 'falling', 'ready', 'refit', 'unpaid'] as const;
const doing = (ps: readonly Plane[]): (typeof ACTIVE)[number] | 'none' => ACTIVE.find((s) => ps.some((p) => stateOf(p) === s)) ?? 'none';
const soon = (ps: readonly Plane[]): number => Math.ceil(Math.min(...ps.filter((p) => stateOf(p) === 'refit').map((p) => p.left)) / 5) * 5;
const stateText = (ps: readonly Plane[]): string => { const s = doing(ps); return t(`air.state.${s}`, s === 'refit' ? { s: soon(ps) } : {}); };
/** The player's: he has an order for it, or aircraft of it are out on his word. */
const isHis = (g: Wing, ps: readonly Plane[]): boolean => g.order !== null || ps.some((p) => p.ordered && (inTheAir(p) || p.state === 'takeoff'));

/** The field a squadron would be raised at, as the simulation sees it. */
const bestField = (w: World, f: Faction, ctx: GameContext, k: PlaneKind): EconBuilding | null => fieldFor(w, f.id, k, (b) => !ctx.match.supplyViews[f.id]?.unfedFields.includes(b.id));

/** What the rows of the aircraft show (the HQ card redraws when this changes). */
export function airSig(w: World, f: Faction, ctx: GameContext): unknown[] {
  return [f.air, [...ctx.renderer.planes.selected], PLANE_KINDS.map((k) => [w.time >= AIR.rows[k].unlockS, bestField(w, f, ctx, k)?.id ?? 0, f.p >= AIR.rows[k].buyP && f.m >= AIR.rows[k].buyM]),
    wingsFor(w, f.id).map((g) => { const ps = planesIn(w, g); return [g.id, ps.length, stateText(ps), isHis(g, ps)]; })];
}

/** 6.1 the aircraft in the HQ card: who decides, a row for each squadron that selects it, and a button for each kind that raises one. */
export function airRow(w: World, f: Faction, ctx: GameContext): HTMLElement {
  const auto = f.air.auto;
  return h('div', { class: 'air-hq' },
    h('div', { class: 'row hq-toggles' }, h('button', {
      class: `btn ${auto ? 'on' : ''}`, 'aria-pressed': String(auto), title: t('air.autoTip'), onclick: () => ctx.issue({ type: 'setAutoAir', on: !auto }),
    }, t(auto ? 'air.auto' : 'air.manual'))),
    ...wingsFor(w, f.id).map((g) => wingButton(w, g, ctx)),
    h('div', { class: 'row hq-toggles' }, ...PLANE_KINDS.map((k) => raiseButton(w, f, ctx, k))));
}

function wingButton(w: World, g: Wing, ctx: GameContext): HTMLElement {
  const ps = planesIn(w, g);
  const on = ctx.renderer.planes.selected.has(g.id);
  return h('button', {
    class: `btn air-wing ${on ? 'on' : ''}`, 'aria-pressed': String(on), 'data-wing': g.id, title: `${t('air.wingTip')}${t('air.baseTip')}`,
    onclick: (e: Event) => {
      const sel = ctx.renderer.planes.selected;
      const more = (e as MouseEvent).shiftKey;
      if (!more) sel.clear();
      ctx.renderer.units.selected.clear();
      if (on) sel.delete(g.id); else sel.add(g.id);
      const p = ps.find(inTheAir) ?? ps[0];
      if (p && !on && !more) ctx.renderer.rig.lookAt(p.x, p.z);
    },
  }, h('span', {}, `${isHis(g, ps) ? '★ ' : ''}${t(`air.${g.kind}`)}${g.ship === null ? '' : ` · ${t('air.aboard')}`} ${ps.length}/${g.size}`), h('span', { class: 'small' }, stateText(ps)));
}

/** `at`: at this airfield; else where the squadron serves best. */
export function raiseButton(w: World, f: Faction, ctx: GameContext, kind: PlaneKind, at?: EconBuilding): HTMLElement {
  const r = AIR.rows[kind];
  const open = w.time >= r.unlockS;
  const name = t(`air.${kind}`);
  const room = at ? fieldsOf(w, f.id).includes(at) && freeStands(w, at) >= r.wing && !stormed(w, at) : bestField(w, f, ctx, kind) !== null;
  return h('button', {
    class: 'btn', disabled: !open || !room || f.p < r.buyP || f.m < r.buyM, 'data-plane': kind, title: t('air.raiseTip', { n: r.wing, p: r.buyP, m: r.buyM, r: r.refitM, what: t(`air.${kind}What`) }) + (open && !room ? ` — ${t(at && stormed(w, at) ? 'fail.FIELD_STORMED' : 'fail.NO_STANDS')}` : ''),
    onclick: () => ctx.issue({ type: 'raiseWing', kind, ...(at ? { placeId: at.placeId } : {}) }),
  }, open ? t('air.raise', { kind: name }) : t('air.locked', { kind: name, t: fmtTime(r.unlockS) }));
}

/** What a field is called. */
const baseName = (w: World, b: EconBuilding): string => (isHome(b) ? t('air.base.capital') : t('air.base.at', { place: objectiveLabel(w, b.placeId) }));

export function wingSig(w: World, g: Wing): unknown[] {
  const ps = planesIn(w, g);
  return [g.id, g.base, g.order, isHis(g, ps), ps.map((p) => [stateOf(p), Math.round(p.hp / 10), p.bombs, inTheAir(p) ? Math.ceil(p.left / 5) : p.state === 'refit' ? Math.ceil(p.left / 5) : 0])];
}

/** The card of the squadrons that are selected: how many aircraft, what they do and on whose word, and what the player can tell them. */
export function wingCard(w: World, wings: readonly Wing[], ctx: GameContext): HTMLElement[] {
  const kv = (label: string, v: string, cls = ''): HTMLElement => h('div', { class: `kv ${cls}` }, h('span', {}, label), h('b', {}, v));
  const order = (o: 'home' | 'ground' | 'resume' | 'disband'): void => ctx.issue({ type: 'wingOrder', wingIds: wings.map((g) => g.id), order: o });
  const out: HTMLElement[] = [];
  for (const g of wings) {
    const ps = planesIn(w, g);
    const up = ps.filter(inTheAir);
    out.push(
      h('div', { class: 'title stencil-head' }, `${t(`air.${g.kind}`)}${g.ship === null ? '' : ` · ${t('air.aboard')}`}`),
      kv(t('air.has'), `${ps.length} / ${g.size}`),
      kv(t('air.does'), stateText(ps)),
      ...((b) => (b ? [kv(t('air.base'), baseName(w, b))] : []))(baseOf(w, g)),
      ...(ps.length > 0 ? [kv(t('air.hp'), `${Math.round((100 * ps.reduce((n, p) => n + p.hp, 0)) / (ps.length * AIR.rows[g.kind].hp))}%`)] : []),
      ...(up.length > 0 ? [kv(t('air.fuel'), t('air.sec', { s: Math.ceil(Math.min(...up.map((p) => p.left)) / 5) * 5 }))] : []),
      kv(t('sel.mode'), t(g.order ? `air.order.${g.order.kind}` : isHis(g, ps) ? 'air.order.his' : 'air.order.staff'), g.order || isHis(g, ps) ? 'manual' : ''));
  }
  const kinds = new Set(wings.map((g) => g.kind));
  out.push(
    h('div', { class: 'btn-grid cmds' },
      h('button', { class: 'btn', title: t('air.homeTip'), onclick: () => order('home') }, t('air.home')),
      h('button', { class: 'btn', title: t('air.groundTip'), onclick: () => order('ground') }, t('air.ground')),
      h('button', { class: 'btn primary', title: t('air.resumeTip'), onclick: () => order('resume') }, t('air.resume')),
      ...(wings.every((g) => g.ship === null) ? [h('button', { class: 'btn danger', title: t('air.disbandTip'), onclick: () => order('disband') }, t('air.disband'))] : [])),
    h('div', { class: 'hint' }, kinds.size === 1 ? t(`air.${wings[0].kind}Tip`, { safe: AIR.safeM }) : t('air.hint')),
    ...(wings.some((g) => g.ship === null) ? [h('div', { class: 'hint' }, t('air.baseTip'))] : []));
  return out;
}

/** The aircraft on the small map: a little cross that points where it flies. `side`: whose map it is (null: the spectator's). */
export function drawPlanes(g: CanvasRenderingContext2D, w: World, k: number, side: number | null): void {
  // the way a raid still has to go (an enemy's: to the towns of ours)
  for (const { p, stops } of raidsShown(w, side)) {
    g.beginPath();
    g.moveTo(p.x * k, p.z * k);
    for (const s of stops) g.lineTo(s.x * k, s.z * k);
    g.strokeStyle = w.factions[p.owner].color;
    g.setLineDash([4, 3]);
    g.lineWidth = 1.2;
    g.stroke();
    g.setLineDash([]);
  }
  for (const p of w.planes) {
    if (!inTheAir(p)) continue;
    // what a recon aircraft of ours sees
    if (p.kind === 'recon' && (side === null || p.owner === side)) {
      g.beginPath();
      g.arc(p.x * k, p.z * k, AIR.sightM * k, 0, Math.PI * 2);
      g.strokeStyle = w.factions[p.owner].color;
      g.globalAlpha = 0.55;
      g.lineWidth = 1;
      g.stroke();
      g.globalAlpha = 1;
    }
    g.save();
    g.translate(p.x * k, p.z * k);
    g.rotate(p.heading);
    for (const [style, width] of [['#1f231e', 3.4], [w.factions[p.owner].color, 1.6]] as const) {
      g.strokeStyle = style;
      g.lineWidth = width;
      g.beginPath();
      g.moveTo(5, 0); g.lineTo(-4, 0);
      g.moveTo(1, -5); g.lineTo(1, 5);
      g.moveTo(-3.5, -2); g.lineTo(-3.5, 2);
      g.stroke();
    }
    g.restore();
  }
}
