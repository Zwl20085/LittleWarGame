import { HEAVY, HEAVY_KINDS, heavyAt } from '../sim/heavyAmmo';
import type { EconKind } from '../data/types';
import { buildCost, buildingsAt, canBuild, ECON_KINDS, econRules, freeEconSlot } from '../sim/econ';
import { freeStands, isField, runwayWhole, standsOf, stormed } from '../sim/airfields';
import { AIR, AIRFIELD, PLANE_KINDS } from '../sim/airTable';
import { placeSlots } from '../sim/production';
import { drawRadius, placeById, placeContested, placeOwner, stockCap } from '../sim/settlements';
import type { EconBuilding, Place } from '../sim/types';
import { dist, type V2 } from '../sim/vec';
import { raiseButton } from './airPanel';
import type { GameContext } from './context';
import { h, PressGuard, setText, price } from './dom';
import { natoSymbol } from './icons';
import { t, unitShortName } from './i18n';
import { factionLabel, objectiveLabel } from './labels';
import { portSection, portSig } from './portPanel';
import { OrderChips } from './orderChips';

const FACILITIES = ['barracks', 'vehicle', 'support'] as const;

/**
 * 2.2 town panel (V22_SPEC §4–5): click a capital / city / town on the map → its supply stock,
 * production queue and slots, economic buildings and build buttons. Its DOM is rebuilt only when
 * the structure changes (buildings, affordability, unlocks) and never while a pointer is down in it; the queue, bars and numbers update in place, so
 * a click is never lost to a rebuild between pointerdown and pointerup.
 */
export class TownPanel {
  readonly el: HTMLElement;
  private placeId: string | null = null;
  private sig = '';
  private readonly live: { el: HTMLElement; read: () => string }[] = [];
  private readonly bars: { el: HTMLElement; read: () => number }[] = [];
  private chips: OrderChips | null = null;
  private readonly guard: PressGuard;

  constructor(private readonly ctx: GameContext) {
    this.el = h('div', { class: 'town panel paper-stack', role: 'dialog' });
    this.el.style.display = 'none';
    this.guard = new PressGuard(this.el);
  }

  dispose(): void {
    this.guard.dispose();
  }

  get open(): boolean {
    return this.placeId !== null;
  }

  /** Map click on empty ground: open the place under the click, or close when there is none. */
  pickAt(p: V2 | null): boolean {
    const w = this.ctx.match.world;
    let best: Place | null = null;
    if (p) {
      let bd = Infinity;
      for (const q of w.places) {
        const r = q.objIdx >= 0 ? Math.max(60, w.objectives[q.objIdx].radius * 1.3) : 140;
        const d = dist(q.pos, p);
        if (d <= r && d < bd) {
          bd = d;
          best = q;
        }
      }
    }
    this.show(best?.id ?? null);
    return best !== null;
  }

  show(placeId: string | null): void {
    this.placeId = placeId;
    this.sig = '';
    this.refresh();
  }

  relabel(): void {
    this.sig = '';
  }

  private place(): Place | null {
    return this.placeId ? placeById(this.ctx.match.world, this.placeId) ?? null : null;
  }

  refresh(): void {
    const p = this.place();
    if (!p) {
      this.el.style.display = 'none';
      return;
    }
    this.el.style.display = '';
    const sig = this.structureSig(p);
    if (sig !== this.sig && !this.guard.held) {
      this.sig = sig;
      this.build(p);
    }
    this.chips?.refresh();
    for (const l of this.live) setText(l.el, l.read());
    for (const b of this.bars) b.el.style.transform = `scaleX(${Math.max(0, Math.min(1, b.read()))})`;
  }

  private mine(p: Place): boolean {
    return !this.ctx.spectator && placeOwner(this.ctx.match.world, p) === this.ctx.playerId;
  }

  private structureSig(p: Place): string {
    const w = this.ctx.match.world;
    const f = w.factions[this.ctx.playerId];
    const open = w.data.unitOrder.filter((id) => w.time >= w.data.units.get(id)!.unlockSeconds).length;
    const blds = buildingsAt(w, p.id).map((b) => `${b.id}${b.kind}${b.ruined ? 'x' : ''}${b.progress >= 1 ? 'd' : ''}`);
    const can = f && this.mine(p) ? ECON_KINDS.map((k) => canBuild(w, f, p, k) ?? 'ok') : [];
    const field = f && this.mine(p) ? buildingsAt(w, p.id).filter(isField).map((b) => PLANE_KINDS.map((k) => [w.time >= AIR.rows[k].unlockS, freeStands(w, b) >= AIR.rows[k].wing && !stormed(w, b), f.p >= AIR.rows[k].buyP && f.m >= AIR.rows[k].buyM])) : [];
    return JSON.stringify([p.id, placeOwner(w, p), placeContested(w, p), open, blds, can, field, this.ctx.playerId, this.mine(p) ? portSig(this.ctx, p) : 0]);
  }

  private build(p: Place): void {
    const w = this.ctx.match.world;
    const f = w.factions[this.ctx.playerId];
    const owner = placeOwner(w, p);
    const mine = this.mine(p);
    this.live.length = 0;
    this.bars.length = 0;
    this.chips = null;
    const liveText = (read: () => string, cls = ''): HTMLElement => this.liveSpan(read, cls);
    const bar = (read: () => number, cls = ''): HTMLElement => this.bar(read, cls);
    const name = objectiveLabel(w, p.id);
    const kind = t(`town.kind.${p.kind}`);
    const head = h('div', { class: 'title' },
      h('span', {}, `${name} · ${kind}`),
      h('button', { class: 'btn icon close', 'aria-label': '×', onclick: () => this.show(null) }, '×'));
    const ownerLine = h('div', { class: 'small' }, owner >= 0 ? factionLabel(w, owner) : t('town.neutral'), placeContested(w, p) ? ` · ${t('town.contested')}` : '');
    // Supply stock.
    const stock = h('div', { class: 'tsec' },
      h('div', { class: 'tsec-h' }, t('town.stock'), liveText(() => `${Math.round(p.stock)} / ${Math.round(stockCap(w, p))}`, 'num')),
      bar(() => p.stock / Math.max(1, stockCap(w, p)), 'stock'),
      ...(this.ctx.spectator || owner === this.ctx.playerId ? HEAVY_KINDS.filter((k) => HEAVY[k].cap[p.kind]).map((k) => h('div', { class: 'tsec-h', title: t(`town.${k}Tip`) }, t(`town.${k}`), liveText(() => `${Math.floor(heavyAt(p, k))} / ${HEAVY[k].cap[p.kind]}`, 'num'))) : []),
      h('div', { class: 'small' }, t('town.stockTip', { r: Math.round(drawRadius(w, p)) })));
    this.el.innerHTML = '';
    this.el.append(head, ownerLine, stock);
    const port = portSection(this.ctx, p, mine && !!f, (r, c) => this.liveSpan(r, c), (r, c) => this.bar(r, c));
    if (port) this.el.append(port);
    if (mine && f) this.el.append(this.productionSection(p), this.buildingSection(p, true));
    else this.el.append(this.buildingSection(p, false));
    const field = buildingsAt(w, p.id).find((b) => isField(b) && !b.ruined && b.progress >= 1);
    if (field && (mine || this.ctx.spectator)) this.el.append(this.fieldSection(field.id, mine));
  }

  private productionSection(p: Place): HTMLElement {
    const w = this.ctx.match.world;
    const slots = FACILITIES.map((fac) => ({ fac, n: placeSlots(w, p, fac) })).filter((s) => s.n > 0);
    const sec = h('div', { class: 'tsec' }, h('div', { class: 'tsec-h' }, t('town.queue'),
      this.liveSpan(() => slots.map((s) => `${t(`town.fac.${s.fac}`)} ${this.ctx.match.world.factions[this.ctx.playerId].orders.filter((o) => o.placeId === p.id && o.facility === s.fac).length}/${s.n}`).join(' · '), 'small')));
    if (slots.length === 0) {
      sec.append(h('div', { class: 'small' }, t('town.noSlots')));
      return sec;
    }
    this.chips = new OrderChips(this.ctx, 'tqueue', p.id, true);
    sec.append(this.chips.el);
    // Queue a unit here: every unit type whose facility has a slot at this place.
    const facs = new Set(slots.map((s) => s.fac));
    const add = h('div', { class: 'tadd' });
    for (const id of w.data.unitOrder) {
      const def = w.data.units.get(id)!;
      if (id === w.data.rules.command.commander_unit || !def.producible || !facs.has(def.facility as (typeof FACILITIES)[number])) continue;
      const locked = w.time < def.unlockSeconds;
      add.append(h('button', {
        class: 'btn tunit', disabled: locked, title: `${unitShortName(id)} · ${price(def.costP, def.costM)}`,
        onclick: () => this.ctx.issue({ type: 'queueUnit', unitId: id, placeId: p.id }),
      }, natoSymbol(id), unitShortName(id)));
    }
    // 5.1 muster rule: a forward place is capacity; its units still come out of the capital.
    if (p.capitalOf < 0 && w.data.rules.muster?.all_from_capital) sec.append(h('div', { class: 'small' }, t('town.musterNote')));
    sec.append(h('div', { class: 'small' }, t('town.queueHere')), add);
    return sec;
  }

  private bar(read: () => number, cls: string): HTMLElement {
    const el = h('div', { class: 'tbar-fill' });
    this.bars.push({ el, read });
    return h('div', { class: `tbar ${cls}` }, el);
  }

  private liveSpan(read: () => string, cls: string): HTMLElement {
    const el = h('span', { class: cls });
    this.live.push({ el, read });
    return el;
  }

  /** The airfield of the place: its stands, what is wrong with it, and what can be raised here. */
  private fieldSection(id: number, mine: boolean): HTMLElement {
    const at = (): EconBuilding | undefined => this.ctx.match.world.econ.find((b) => b.id === id);
    const w = this.ctx.match.world;
    const b = at()!;
    const f = w.factions[this.ctx.playerId];
    return h('div', { class: 'tsec' },
      h('div', { class: 'tsec-h' }, t('town.airfield'), this.liveSpan(() => { const x = at(); return x ? t('town.stands', { n: standsOf(x) - Math.max(0, freeStands(this.ctx.match.world, x)), of: standsOf(x) }) : ''; }, 'small')),
      h('div', {}, this.liveSpan(() => { const x = at(); return !x ? '' : !runwayWhole(x) ? t('town.runway.cratered') : this.ctx.match.supplyViews[x.owner]?.unfedFields.includes(x.id) ? t('town.runway.unfed') : ''; }, 'small')),
      ...(mine && f ? [h('div', { class: 'small' }, t('town.raiseHere')), h('div', { class: 'tadd' }, ...PLANE_KINDS.map((k) => raiseButton(w, f, this.ctx, k, b)))] : []));
  }

  private buildingSection(p: Place, mine: boolean): HTMLElement {
    const w = this.ctx.match.world;
    const r = econRules(w);
    const sec = h('div', { class: 'tsec' }, h('div', { class: 'tsec-h' }, t('town.buildings'), h('span', { class: 'small' }, `${buildingsAt(w, p.id).filter((b) => !b.ruined && !isField(b)).length}/${p.slotPos.length}`)));
    if (!r || p.capitalOf >= 0 || (p.slotPos.length === 0 && !p.strip)) {
      sec.append(h('div', { class: 'small' }, t(p.capitalOf >= 0 ? 'town.capitalNoBuild' : 'town.noBuildSlots')));
      return sec;
    }
    for (const b of buildingsAt(w, p.id).sort((a, c) => a.slot - c.slot)) {
      // Snapshots replace the building records: always read the current one by id.
      const live = (): typeof b => this.ctx.match.world.econ.find((x) => x.id === b.id) ?? b;
      const state = (): string => {
        const x = live();
        return x.ruined ? t('town.ruin') : x.progress < 1 ? t('town.building', { p: Math.floor(x.progress * 100) }) : t('town.hp', { p: Math.round((100 * x.hp) / x.maxHp) });
      };
      const out = (): string => {
        const x = live();
        if (x.ruined || x.progress < 1) return '';
        const d = r.buildings[x.kind];
        const k = (w.data.rules.proposed_defaults.army_scale ?? 1) * (w.data.rules.proposed_defaults.army_scale_income_factor ?? 1);
        const h2 = x.hp / x.maxHp;
        if (x.kind === 'airfield') return '';
        if (x.kind === 'factory') return `+${Math.round(d.m_per_min_k * k * h2)} M${t('hud.perMin')}`;
        if (x.kind === 'recruit') return `+${Math.round(d.p_per_min_k * k * h2)} P${t('hud.perMin')}`;
        return t('town.depotOut');
      };
      const row = h('div', { class: `tbld ${b.ruined ? 'ruin' : ''}` },
        h('span', { class: 'tbld-k' }, t(`econ.${b.kind}`)),
        this.liveSpan(state, 'small'),
        this.liveSpan(out, 'small num'));
      sec.append(row);
    }
    if (!mine) return sec;
    const f = w.factions[this.ctx.playerId];
    const btns = h('div', { class: 'tadd' });
    for (const k of ECON_KINDS) {
      const why = canBuild(w, f, p, k);
      const slot = freeEconSlot(w, p, k);
      const cost = slot >= 0 ? buildCost(w, p, k, slot) : { p: r.buildings[k].cost_p, m: r.buildings[k].cost_m };
      btns.append(h('button', {
        class: 'btn tbuild', disabled: why !== null,
        title: `${t(`econ.${k}Tip`, { n: AIRFIELD.townStands })}${why ? ` — ${t(`town.fail.${why}`, { n: AIRFIELD.most })}` : ''}`,
        onclick: () => this.ctx.issue({ type: 'buildEcon', placeId: p.id, kind: k as EconKind }),
      }, h('b', {}, t(`econ.${k}`)), h('span', { class: 'small num' }, `${price(cost.p, cost.m)} · ${r.buildings[k].build_seconds}s`)));
    }
    sec.append(btns);
    return sec;
  }
}
