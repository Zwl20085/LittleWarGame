import { inTheAir, planesOf, type Plane, type PlaneState } from '../sim/air';
import { AIR, type PlaneKind } from '../sim/airTable';
import type { Faction } from '../sim/types';
import type { World } from '../sim/world';
import type { GameContext } from './context';
import { fmtTime, h } from './dom';
import { t } from './i18n';

/** (`unpaid`: the work on it has not begun, for want of munitions) */
const stateOf = (p: Plane): PlaneState | 'unpaid' => (p.state === 'refit' && !p.paid ? 'unpaid' : p.state);

/** What the row of the aircraft shows (the HQ card redraws when this changes). */
export function airSig(w: World, f: Faction, ctx: GameContext): unknown[] {
  return [f.air, ctx.mode.kind === 'air' ? ctx.mode.plane : null, w.time >= AIR.unlockS, (['recon', 'attack'] as const).map((k) => f.p >= AIR.rows[k].buyP && f.m >= AIR.rows[k].buyM),
    ...planesOf(w, f.id).map((p) => [p.kind, stateOf(p), p.state === 'refit' ? Math.ceil(p.left / 5) : 0])];
}

/** 6.1 the aircraft in the HQ card: who decides, and a button for each kind that buys it, tells its state, and sends it to a place. */
export function airRow(w: World, f: Faction, ctx: GameContext): HTMLElement {
  const auto = f.air.auto;
  return h('div', { class: 'air-hq' },
    h('div', { class: 'row hq-toggles' }, h('button', {
      class: `btn ${auto ? 'on' : ''}`, 'aria-pressed': String(auto), title: t('air.autoTip'), onclick: () => ctx.issue({ type: 'setAutoAir', on: !auto }),
    }, t(auto ? 'air.auto' : 'air.manual'))),
    h('div', { class: 'row hq-toggles' }, planeButton(w, f, ctx, 'recon'), planeButton(w, f, ctx, 'attack'), more(w, f, ctx)));
}

function planeButton(w: World, f: Faction, ctx: GameContext, kind: PlaneKind): HTMLElement {
  const r = AIR.rows[kind];
  const name = t(`air.${kind}`);
  const mine = planesOf(w, f.id, kind);
  if (!mine.length) {
    const open = w.time >= AIR.unlockS;
    return h('button', {
      class: 'btn', disabled: !open || f.p < r.buyP || f.m < r.buyM, 'data-plane': kind, title: t('air.buyTip', { p: r.buyP, m: r.buyM, r: r.refitM }),
      onclick: () => ctx.issue({ type: 'buyPlane', kind }),
    }, open ? t('air.buy', { kind: name, p: r.buyP, m: r.buyM }) : t('air.locked', { kind: name, t: fmtTime(AIR.unlockS) }));
  }
  const armed = ctx.mode.kind === 'air' && ctx.mode.plane === kind;
  const his = kind === 'recon' && f.air.recon !== null;
  // the one that can go next, or else the one that is back first
  const p = mine.find((x) => x.state === 'ready') ?? mine.find((x) => x.state === 'refit') ?? mine[0];
  const state = his && p.state !== 'refit' ? t('air.reconSet') : t(`air.state.${stateOf(p)}`, { kind: name, s: Math.ceil(p.left / 5) * 5, m: r.refitM });
  return h('button', {
    class: `btn ${armed || his ? 'on' : ''}`, 'aria-pressed': String(armed || his), 'data-plane': kind,
    // (the recon aircraft takes a place at any time; a strike needs one that is ready)
    disabled: kind === 'attack' && !armed && p.state !== 'ready',
    title: t(`air.${kind}Tip`, { m: r.refitM, safe: AIR.safeM }),
    onclick: () => {
      if (his) ctx.issue({ type: 'flyRecon', at: null });
      else ctx.mode = armed ? { kind: 'normal' } : { kind: 'air', plane: kind };
    },
  }, state);
}

function more(w: World, f: Faction, ctx: GameContext): HTMLElement | null {
  const r = AIR.rows.attack;
  const n = planesOf(w, f.id, 'attack').length;
  if (!n || n >= r.most) return null;
  return h('button', {
    class: 'btn', style: 'flex: 0 0 30px', disabled: f.p < r.buyP || f.m < r.buyM, title: t('air.buyMore', { p: r.buyP, m: r.buyM }), 'aria-label': t('air.buyMore', { p: r.buyP, m: r.buyM }),
    onclick: () => ctx.issue({ type: 'buyPlane', kind: 'attack' }),
  }, '+');
}

/** The aircraft on the small map: a little cross that points where it flies. */
export function drawPlanes(g: CanvasRenderingContext2D, w: World, k: number): void {
  for (const p of w.planes) {
    if (!inTheAir(p)) continue;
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
