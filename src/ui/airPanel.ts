import { inTheAir, mostPlanes, planesFor, planesOf, raidsShown, wingOf, type Plane, type PlaneState } from '../sim/air';
import { AIR, PLANE_KINDS, type PlaneKind } from '../sim/airTable';
import type { Faction } from '../sim/types';
import type { World } from '../sim/world';
import type { GameContext } from './context';
import { fmtTime, h } from './dom';
import { t } from './i18n';

/** (`unpaid`: the work on it has not begun, for want of munitions) */
const stateOf = (p: Plane): PlaneState | 'unpaid' => (p.state === 'refit' && !p.paid ? 'unpaid' : p.state);

/** What the row of the aircraft shows (the HQ card redraws when this changes). */
export function airSig(w: World, f: Faction, ctx: GameContext): unknown[] {
  return [f.air, ctx.mode.kind === 'air' ? ctx.mode.plane : null, PLANE_KINDS.map((k) => [w.time >= AIR.rows[k].unlockS,  f.p >= AIR.rows[k].buyP * wingOf(w, f.id, k) && f.m >= AIR.rows[k].buyM * wingOf(w, f.id, k)]),
    ...PLANE_KINDS.flatMap((k) => planesFor(w, f.id, k)).map((p) => [p.kind, stateOf(p), p.state === 'refit' ? Math.ceil(p.left / 5) : 0])];
}

/** 6.1 the aircraft in the HQ card: who decides, and a button for each kind that buys it, tells its state, and sends it to a place. */
export function airRow(w: World, f: Faction, ctx: GameContext): HTMLElement {
  const auto = f.air.auto;
  return h('div', { class: 'air-hq' },
    h('div', { class: 'row hq-toggles' }, h('button', {
      class: `btn ${auto ? 'on' : ''}`, 'aria-pressed': String(auto), title: t('air.autoTip'), onclick: () => ctx.issue({ type: 'setAutoAir', on: !auto }),
    }, t(auto ? 'air.auto' : 'air.manual'))),
    h('div', { class: 'row hq-toggles' }, planeButton(w, f, ctx, 'recon'), more(w, f, ctx, 'recon'), planeButton(w, f, ctx, 'attack'), more(w, f, ctx, 'attack')),
    h('div', { class: 'row hq-toggles' }, planeButton(w, f, ctx, 'bomber'), more(w, f, ctx, 'bomber')));
}

/** The player's order for each kind, and where the side keeps it. */
const ORDER = { recon: { type: 'flyRecon', said: 'recon' }, attack: { type: 'flyStrike', said: 'strike' }, bomber: { type: 'flyRaid', said: 'raid' } } as const;

function planeButton(w: World, f: Faction, ctx: GameContext, kind: PlaneKind): HTMLElement {
  const r = AIR.rows[kind];
  const name = t(`air.${kind}`);
  const mine = planesFor(w, f.id, kind);
  const n = wingOf(w, f.id, kind);
  if (!mine.length) {
    const open = w.time >= r.unlockS;
    return h('button', {
      class: 'btn', disabled: !open || f.p < r.buyP * n || f.m < r.buyM * n, 'data-plane': kind, title: t('air.buyTip', { p: r.buyP * n, m: r.buyM * n, r: r.refitM * n }),
      onclick: () => ctx.issue({ type: 'buyPlane', kind }),
    }, open ? t('air.buy', { kind: name, p: r.buyP * n, m: r.buyM * n }) : t('air.locked', { kind: name, t: fmtTime(r.unlockS) }));
  }
  const armed = ctx.mode.kind === 'air' && ctx.mode.plane === kind;
  const his = f.air[ORDER[kind].said] !== null;
  // the one that can go next, or else the one that is back first
  const p = mine.find((x) => x.state === 'ready') ?? mine.find((x) => x.state === 'refit') ?? mine[0];
  const state = his && (kind !== 'recon' || p.state !== 'refit') ? t(`air.${kind}Set`) : t(`air.state.${stateOf(p)}`, { kind: name, s: Math.ceil(p.left / 5) * 5, m: r.refitM });
  return h('button', {
    class: `btn ${armed || his ? 'on' : ''}`, 'aria-pressed': String(armed || his), 'data-plane': kind,
    title: t(`air.${kind}Tip`, { m: r.refitM * (kind === 'bomber' ? mine.length : 1), safe: AIR.safeM }),
    onclick: () => {
      if (his) ctx.issue({ type: ORDER[kind].type, at: null });
      else ctx.mode = armed ? { kind: 'normal' } : { kind: 'air', plane: kind };
    },
  }, state);
}

function more(w: World, f: Faction, ctx: GameContext, kind: PlaneKind): HTMLElement | null {
  const r = AIR.rows[kind];
  const has = planesOf(w, f.id, kind).length;
  if (!planesFor(w, f.id, kind).length || has >= mostPlanes(w, f.id, kind)) return null;
  const n = wingOf(w, f.id, kind);
  const tip = t('air.buyMore', { kind: t(`air.${kind}`), p: r.buyP * n, m: r.buyM * n });
  return h('button', {
    class: 'btn', style: 'flex: 0 0 30px', disabled: f.p < r.buyP * n || f.m < r.buyM * n, title: tip, 'aria-label': tip,
    onclick: () => ctx.issue({ type: 'buyPlane', kind }),
  }, '+');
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
