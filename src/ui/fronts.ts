import { frontById, frontGroups } from '../sim/fronts';
import type { Front } from '../sim/types';
import type { World } from '../sim/world';
import type { GameContext } from './context';
import { fmtTime, h } from './dom';
import type { HqPanel } from './hqPanel';
import { t } from './i18n';
import { factionLabel, frontLabel, localizeParams, objectiveLabel } from './labels';
import { inPosition } from './zones';

/** More fronts than this: collapsed cards shrink to one row (the expanded one keeps the detail). */
const COMPACT_OVER = 3;

/** `{place}` for a front's response: its objective, an enemy capital, else '—'. */
function responseText(w: World, s: Front): string {
  if (!s.response) return '';
  const p = s.responseParams;
  const place = typeof p.city === 'number' ? factionLabel(w, p.city) : typeof p.point === 'string' && p.point ? objectiveLabel(w, p.point) : '—';
  return t(s.response, { ...p, place });
}

/**
 * Left column (2.2, docs/V22_SPEC.md §1): the player is the supreme HQ and gives ONE directive — a
 * five-button palette (Z X C V B) with an optional axis click / fortify line on the map. Fronts are
 * opened, merged and closed by the theatre; their cards are read-only dossiers: the commander's
 * response to the directive and its reason, the commander, troops and (expanded) the plan.
 * Re-rendered only when the content signature changes and never while a pointer is pressed on the
 * panel (PressGuard: a rebuild between press and release swallowed clicks in 2.1).
 */
/**
 * The cards of the OLD fronts under the supreme-HQ card (mounted under it, ui/hqPanel.ts `mount`). Not used with
 * the 6.0 battle groups (ui/groupsPanel.ts takes their place): this file goes with the fronts.
 */
export class FrontCards {
  readonly el: HTMLElement;
  private expanded: number | null = null;
  /** Front the directive's place under the cursor would go to (nearest front), for highlighting. */
  previewTarget: number | null = null;
  private sig = '';
  /** Last seen order per front (`issuedAt|kind`) to stamp fresh orders. */
  private seenOrders = new Map<number, string>();
  private fresh = new Map<number, number>();
  /** Front last scrolled into view (only a newly expanded card is scrolled to). */
  private scrolledTo: number | null = null;

  constructor(private readonly ctx: GameContext, private readonly hq: HqPanel) {
    // 3.0: double-click a front card → the camera follows that front (cards rebuild, so delegate).
    this.el = h('div', { class: 'front-cards', ondblclick: (e: Event) => this.followFrom(e) });
    hq.mount(this.el);
  }

  private followFrom(e: Event): void {
    const id = Number((e.target as HTMLElement | null)?.closest?.('[data-front]')?.getAttribute('data-front'));
    if (!Number.isFinite(id) || !this.ctx.camera) return;
    this.expanded = id;
    this.sig = '';
    this.ctx.camera.followFront?.(id);
  }

  /** Front whose card is expanded (3.0: F follows it with the camera). */
  get expandedFront(): number | null {
    return this.expanded;
  }

  /** Expand / collapse a front's dossier. */
  toggle(id: number | null): void {
    this.expanded = this.expanded === id ? null : id;
    if (this.expanded === null) this.scrolledTo = null;
    this.sig = '';
  }

  relabel(): void {
    this.sig = '';
  }

  refresh(): void {
    const w = this.ctx.match.world;
    const f = w.factions[this.ctx.playerId];
    const hide = !f || this.ctx.spectator;
    this.el.style.display = hide ? 'none' : '';
    if (hide || this.hq.guard.held) return;
    {
      if (this.expanded !== null && !frontById(f, this.expanded)) this.expanded = null;
      this.announce();
      // One pass over the units for every card (3.0: unlimited fronts — no per-front scan).
      const groups = frontGroups(w, f);
      const counts = f.fronts.map((s) => groups.get(s.id)?.length ?? 0);
      const openFront = this.expanded !== null ? frontById(f, this.expanded) : undefined;
      const pos = openFront ? inPosition(w, f, openFront) : null;
      const now = w.time;
      const sig = JSON.stringify([
        f.fronts.map((s) => {
          const c = w.unitAlive(s.commanderId);
          return [s.id, s.name, s.order.kind, s.order.issuedAt, s.order.manual, s.response, s.responseParams, s.reason, s.reasonParams, s.op, s.opPhase, s.posture,
            c ? Math.round((c.hp / c.def.maxHp) * 20) : -1, c?.status, s.commanderLostAt >= 0 && !c ? Math.round(now - s.commanderLostAt) : 0,
            this.fresh.has(s.id), s.tier, s.stretched, s.obey, s.compliance];
        }),
        f.mainFront, counts, this.expanded, this.previewTarget, pos,
      ]);
      if (sig !== this.sig) {
        this.sig = sig;
        this.renderCards(counts);
      }
    }
  }

  /** Stamp: "奉命 · 突击" for an order under the player's directive (binding), "自主 · …" for the commander's own; 3.0 "拒绝" / "强制". */
  private stampText(s: Front): string {
    if (s.order.kind === 'auto') return t('order.stampAuto');
    const order = t(`order.short.${s.order.kind}`);
    if (s.obey === 'declined') return t('resp.stampDeclined', { order });
    if (s.obey === 'forced' && s.order.manual) return t('resp.stampForced', { order });
    return t(s.order.manual ? 'resp.stampBound' : 'resp.stampOwn', { order });
  }

  /** Stamp animation when a front's commander changes its order. */
  private announce(): void {
    const f = this.ctx.match.world.factions[this.ctx.playerId];
    const first = this.seenOrders.size === 0;
    for (const s of f.fronts) {
      const key = `${s.order.issuedAt}|${s.order.kind}`;
      const prev = this.seenOrders.get(s.id);
      this.seenOrders.set(s.id, key);
      if (!first && prev !== undefined && prev !== key) this.fresh.set(s.id, performance.now());
    }
    for (const [id, at] of this.fresh) if (performance.now() - at > 1600) this.fresh.delete(id);
  }

  private renderCards(counts: number[]): void {
    const w = this.ctx.match.world;
    const f = w.factions[this.ctx.playerId];
    this.el.innerHTML = '';
    this.el.classList.toggle('compact', f.fronts.length > COMPACT_OVER);
    // Many fronts: the supreme-HQ card drops its tutorial line and staff notes to leave room for the cards.
    this.hq.el.classList.toggle('busy', f.fronts.length > COMPACT_OVER);
    f.fronts.forEach((s, i) => {
      const main = s.id === f.mainFront;
      const open = this.expanded === s.id;
      const aimed = this.ctx.mode.kind === 'directive' && this.previewTarget === s.id;
      const card = h('div', {
        class: `front-card panel k-${s.order.kind} ${open ? 'open' : ''} ${main ? 'main' : ''} ${aimed ? 'aimed' : ''} ${this.fresh.has(s.id) ? 'fresh' : ''}`,
        role: 'button', tabindex: 0, 'data-front': s.id,
        title: t('front.cardTip'),
        onclick: () => this.select(s),
        onkeydown: (e: Event) => { if ((e as KeyboardEvent).key === 'Enter') this.select(s); },
      },
      h('div', { class: 'fc-top' },
        h('span', { class: 'fc-idx num', title: i < 8 ? t('front.hotkeyTip', { n: i + 1 }) : '' }, String(i + 1)),
        h('b', { class: 'fc-name' }, frontLabel(w, f.id, s.id)),
        s.tier > 0 ? h('span', { class: `fc-tier t${s.tier}`, title: t('front.tierTip', { n: [0, ...w.data.rules.fronts.tiers.map((x) => x.min_units)][s.tier] }) }, t(`front.tier${s.tier}`)) : null,
        s.stretched ? h('span', { class: 'fc-stretched', title: t('front.stretchedTip') }, t('front.stretched')) : null,
        main ? h('span', { class: 'fc-main', title: t('front.mainTip') }, '★') : null,
        h('span', { class: 'fc-mini num', title: t('front.troopsTip') }, String(counts[i])),
        h('span', { class: `order-stamp k-${s.order.kind} ${s.order.manual ? 'manual' : 'own'}` }, this.stampText(s))),
      h('div', { class: `fc-resp ${s.obey}` }, responseText(w, s), s.compliance >= 0 ? h('span', { class: 'fc-comply num', title: t('front.complianceTip') }, ` · ${t('front.compliance', { p: Math.round(s.compliance * 100) })}`) : null),
      this.commanderRow(s, counts[i]),
      h('div', { class: 'fc-reason' }, this.reasonText(s)));
      this.el.append(card);
      if (open) {
        card.append(this.detail(s));
        // Keep the expanded front in view when the list scrolls (8 fronts on a short screen).
        if (this.scrolledTo !== s.id) requestAnimationFrame(() => card.scrollIntoView({ block: 'nearest' }));
        this.scrolledTo = s.id;
      }
    });
  }

  private select(s: Front): void {
    const opening = this.expanded !== s.id;
    this.toggle(s.id);
    if (!opening) return;
    const c = this.ctx.match.world.unitAlive(s.commanderId);
    const p = c ? c.pos : s.front;
    this.ctx.renderer.rig.lookAt(p.x, p.z);
  }

  private reasonText(s: Front): string {
    const w = this.ctx.match.world;
    const c = w.unitAlive(s.commanderId);
    if (!c && s.commanderLostAt >= 0) {
      const left = Math.max(0, Math.round(w.data.rules.command.commander_respawn_seconds - (w.time - s.commanderLostAt)));
      return t('front.noCommander', { s: left });
    }
    return s.reason ? t(s.reason, localizeParams(w, s.reasonParams)) : '';
  }

  /** Commander pennant + HP bar + status, and the troop count. */
  private commanderRow(s: Front, troops: number): HTMLElement {
    const w = this.ctx.match.world;
    const c = w.unitAlive(s.commanderId);
    const frac = c ? Math.max(0, Math.min(1, c.hp / c.def.maxHp)) : 0;
    return h('div', { class: 'fc-cmd' },
      h('span', { class: `fc-flag ${c ? '' : 'lost'}`, title: t('front.commander'), style: `--fc:${w.factions[this.ctx.playerId].color}` }),
      h('span', { class: 'fc-hp', title: c ? `${Math.round(c.hp)} HP` : '' }, h('i', { style: `transform:scaleX(${frac.toFixed(2)})`, class: frac < 0.35 ? 'low' : '' })),
      h('span', { class: 'fc-status' }, c ? t(c.status || 'status.commanderPost') : t('front.leaderless')),
      h('span', { class: 'fc-troops num' }, t('front.units', { n: troops })));
  }

  /** Expanded dossier (read-only): the commander's plan, how long its action has stood, troops in position, locate. */
  private detail(s: Front): HTMLElement {
    const w = this.ctx.match.world;
    const f = w.factions[this.ctx.playerId];
    const stop = (fn: () => void) => (e: Event): void => { e.stopPropagation(); fn(); };
    const plan = `${t(`op.${s.op}`)}${s.opPhase ? ` · ${t(`phase.${s.opPhase}`)}` : ''} · ${t(`posture.${s.posture}`)}`;
    const since = s.order.kind === 'auto' ? '' : t('front.orderSince', { t: fmtTime(Math.max(0, w.time - s.order.issuedAt)), who: s.order.manual ? t('front.byYou') : t('front.byHq') });
    const pos = inPosition(w, f, s);
    return h('div', { class: 'fc-detail' },
      h('div', { class: 'kv plan' }, h('span', {}, t('front.plan')), h('b', { title: t(`op.${s.op}Tip`) }, plan)),
      since ? h('div', { class: 'kv' }, h('span', {}, t('front.order')), h('b', {}, since)) : null,
      pos && pos.total > 0 ? h('div', { class: 'kv obey', title: t('front.inPositionTip') },
        h('span', {}, t('front.inPosition')),
        h('span', { class: 'obey-bar', 'aria-hidden': 'true' }, h('i', { style: `transform:scaleX(${(pos.at / pos.total).toFixed(3)})` })),
        h('b', { class: 'num' }, `${pos.at}/${pos.total}`)) : null,
      h('div', { class: 'row' },
        h('button', { class: 'btn', onclick: stop(() => this.ctx.renderer.rig.lookAt(s.targetPos.x, s.targetPos.z)) }, t('front.gotoObjective'))),
    );
  }
}
