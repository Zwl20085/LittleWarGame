import { populationCap, unitCount } from '../sim/production';
import { templateWeights } from '../sim/template';
import type { Faction } from '../sim/types';
import type { GameContext } from './context';
import { h, setText } from './dom';
import { natoSymbol, silhouette } from './icons';
import { t, unitName, unitShortName, weaponName } from './i18n';
import { OrderChips, whyText } from './orderChips';
import { templateText } from './templateText';
import { typedNumber, typeState } from './productionView';

interface Card {
  el: HTMLButtonElement;
  name: HTMLElement;
  cost: HTMLElement;
  auto: HTMLElement;
  waits: HTMLElement;
  count: HTMLElement;
  state: HTMLElement;
  bar: HTMLElement;
}

interface NumField { readonly el: HTMLInputElement; show(v: number): void }

/** A value he has sent stands in its field this long before the one in force is shown again (ms). */
const SENT_MS = 1000;

/** Bottom bar: unit cards (always on), production queue thumbnails, card popover, stat tooltips. */
export class ProductionBar {
  readonly el: HTMLElement;
  /** Hover/focus tooltip; mounted by the HUD outside any transformed panel. */
  readonly tip: HTMLElement;
  private readonly cards = new Map<string, Card>();
  private readonly grid: HTMLElement;
  private readonly queue: OrderChips;
  private readonly pop: HTMLElement;
  private openUnit: string | null = null;
  private tipUnit: string | null = null;
  /** The card the popup is built for ('' = build it anew). */
  private popSig = '';
  private popParts: { weight: NumField; cap: NumField; hint: HTMLElement; reset: HTMLElement; pause: HTMLElement } | null = null;
  private readonly presetSel: HTMLSelectElement;
  private readonly titleEl: HTMLElement;

  constructor(private readonly ctx: GameContext) {
    const data = ctx.match.world.data;
    this.grid = h('div', { class: 'cards' });
    this.tip = h('div', { class: 'unit-tip panel', role: 'tooltip' });
    this.tip.style.display = 'none';
    for (const id of data.unitOrder) {
      if (id === data.rules.command.commander_unit || !data.units.get(id)?.producible) continue; // appointed by the supreme HQ, not bought
      const name = h('span', { class: 'cname' });
      const cost = h('span', { class: 'ccost num' });
      const auto = h('b', {});
      const waits = h('span', { class: 'cwaits' });
      const count = h('span', { class: 'ccount num' });
      const state = h('div', { class: 'cstate' });
      const bar = h('div', { class: 'cbar' });
      const el = h('button', {
        class: 'card', 'data-u': id,
        onclick: () => this.open(id),
        onmouseenter: () => this.showTip(id),
        onmouseleave: () => this.hideTip(),
        onfocus: () => this.showTip(id),
        onblur: () => this.hideTip(),
      },
      h('div', { class: 'ctop' }, natoSymbol(id), name),
      h('div', { class: 'csil' }, silhouette(id), count),
      h('div', { class: 'cfoot' }, cost, h('span', { class: 'cauto' }, auto, waits)),
      state,
      h('div', { class: 'cbarwrap' }, bar));
      this.grid.append(el);
      this.cards.set(id, { el, name, cost, auto, waits, count, state, bar });
    }
    this.queue = new OrderChips(ctx, 'queue');
    this.pop = h('div', { class: 'card-pop panel' });
    this.pop.style.display = 'none';
    this.presetSel = h('select', { class: 'sel', onchange: () => this.applyPreset(this.presetSel.value) });
    this.titleEl = h('span', { class: 'stencil-head' });
    const page = (dir: number): HTMLButtonElement =>
      h('button', { class: 'btn icon pager', 'aria-label': dir < 0 ? '‹' : '›', onclick: () => this.grid.scrollBy({ left: dir * this.grid.clientWidth * 0.8, behavior: 'smooth' }) }, dir < 0 ? '‹' : '›');
    this.el = h('footer', { class: 'bottom panel paper-stack' },
      h('div', { class: 'bottom-head' }, this.titleEl, this.presetSel, this.queue.el),
      h('div', { class: 'cards-wrap' }, page(-1), this.grid, page(1)),
      this.pop);
    this.relabel();
  }

  relabel(): void {
    for (const [id, c] of this.cards) {
      setText(c.name, unitShortName(id));
      c.el.setAttribute('aria-label', unitName(id));
    }
    setText(this.titleEl, t('prod.title'));
    this.presetSel.innerHTML = '';
    this.presetSel.append(h('option', { value: '' }, `${t('prod.preset')}…`));
    this.presetSel.append(h('option', { value: 'reset' }, t('prod.resetAll')));
    const rules = this.ctx.match.world.data.rules.templates;
    rules.sets.forEach((_, i) => this.presetSel.append(h('option', { value: String(i + 1), title: templateText(rules, i + 1) }, t('tpl.set', { n: i + 1 }))));
    this.popSig = '';
    if (this.tipUnit) this.showTip(this.tipUnit);
  }

  /** The production mix of a configuration of the tactical template, or back to the automatic. */
  private applyPreset(p: string): void {
    if (!p) return;
    if (p === 'reset') this.ctx.issue({ type: 'resetProduction' });
    else for (const [id, v] of Object.entries(templateWeights(this.ctx.match.world, { ...this.ctx.match.world.data.rules.templates.base, ...this.ctx.match.world.data.rules.templates.sets[Number(p) - 1] }))) if (id !== 'supply_truck') this.ctx.issue({ type: 'setWeight', unitId: id, weight: v });
    this.presetSel.value = '';
  }

  /** The weight the automatic starts from: that of the configuration he chose before the war, else the plain one. */
  private startWeight(id: string): number {
    const w = this.ctx.match.world;
    const f: Faction & { startWeights?: Readonly<Record<string, number>> } = w.factions[this.ctx.playerId];
    return f.startWeights?.[id] ?? w.data.rules.proposed_defaults.production_unit_weights[id] ?? 0;
  }

  /** He has changed nothing of this type: weight, cap and pause are the automatic's. */
  private untouched(id: string): boolean {
    const w = this.ctx.match.world;
    const f = w.factions[this.ctx.playerId];
    const d = w.data.rules.proposed_defaults;
    return !f.paused[id] && f.weights[id] === this.startWeight(id) && f.caps[id] === (d.production_unit_caps[id] ?? 0) && f.declined?.[id] === undefined;
  }

  open(id: string | null): void {
    this.openUnit = this.openUnit === id ? null : id;
    this.popSig = '';
    this.hideTip();
  }

  private showTip(id: string): void {
    if (this.openUnit === id) return;
    const card = this.cards.get(id);
    const w = this.ctx.match.world;
    const def = w.data.units.get(id);
    if (!card || !def) return;
    const f = w.factions[this.ctx.playerId];
    this.tipUnit = id;
    const primary = def.primaryWeapon ? w.data.weapons.get(def.primaryWeapon) : null;
    const row = (k: string, v: string): HTMLElement => h('div', { class: 'kv' }, h('span', {}, t(k)), h('b', { class: 'num' }, v));
    this.tip.innerHTML = '';
    const parts: (HTMLElement | null)[] = [
      h('div', { class: 'tip-head' }, natoSymbol(id), h('div', {}, h('div', { class: 'tip-name' }, unitName(id)), h('div', { class: 'tip-cost num' }, `${def.costP} P · ${def.costM} M`))),
      h('div', { class: 'tip-sil' }, silhouette(id)),
      row('tip.hp', `${def.maxHp}${def.memberCount > 1 ? ` · ${def.memberCount}×` : ''}`),
      row('tip.speed', `${Math.round(def.speed * 10) / 10} m/s`),
      primary ? row('tip.weapon', weaponName(primary.id)) : null,
      primary ? row('tip.range', `${primary.minRange > 0 ? `${primary.minRange}–` : ''}${primary.range} m`) : null,
      def.armorFront > 0 ? row('tip.armor', `${def.armorFront}/${def.armorSide}/${def.armorRear} mm`) : null,
      row('tip.vision', `${def.vision} m`),
      def.setupSeconds > 0 ? row('tip.setup', `${def.setupSeconds} s`) : null,
      row('tip.pop', String(def.population)),
      row('tip.build', `${def.buildSeconds} s`),
      typeState(f, id, unitCount(w, f, id) - Math.round(f.army?.[id] ?? 0)).surplus ? h('div', { class: 'hint' }, t('prod.surplusTip')) : null,
      h('div', { class: 'hint' }, t('tip.click')),
    ];
    this.tip.append(...parts.filter((x): x is HTMLElement => x !== null));
    this.tip.style.display = '';
    const r = card.el.getBoundingClientRect();
    const tw = this.tip.offsetWidth;
    const left = Math.max(8, Math.min(window.innerWidth - tw - 8, r.left + r.width / 2 - tw / 2));
    this.tip.style.left = `${left}px`;
    this.tip.style.bottom = `${window.innerHeight - r.top + 10}px`;
  }

  private hideTip(): void {
    this.tipUnit = null;
    this.tip.style.display = 'none';
  }

  refresh(): void {
    const w = this.ctx.match.world;
    const f = w.factions[this.ctx.playerId];
    if (!f || !f.alive || this.ctx.spectator) {
      this.el.style.display = 'none';
      return;
    }
    const army = f.army ?? {}; // (what the automatic builds toward: groups/groupProduction.ts, sent with the side)
    for (const [id, c] of this.cards) {
      const def = w.data.units.get(id)!;
      const n = unitCount(w, f, id);
      setText(c.cost, `${def.costP}·${def.costM}`);
      setText(c.count, `${n}/${Math.round(army[id] ?? 0)}`);
      const o = typeState(f, id, n - Math.round(army[id] ?? 0));
      // (his own that wait stand in the place of auto / own: the popup says that one too)
      setText(c.auto, o.waiting > 0 ? `＋${o.waiting}` : this.untouched(id) ? t('prod.auto') : t('prod.own'));
      c.auto.classList.toggle('waits', o.waiting > 0);
      setText(c.waits, o.waiting > 0 ? t('prod.waits') : '');
      const why = f.why?.[id];
      let state = '';
      let cls = '';
      if (w.time < def.unlockSeconds) {
        state = t('prod.unlockShort', { s: Math.ceil(def.unlockSeconds - w.time) });
        cls = 'locked';
      } else if (o.building !== null || o.ready > 0) {
        const out = o.besieged ? t('prod.besieged') : o.ready === 1 && o.building === null ? t('prod.gate') : t('prod.gateN', { n: o.ready });
        const p = Math.floor((o.building ?? 0) * 100);
        state = o.building === null ? out : o.ready > 0 ? `${p}% · ${out}` : f.paused[id] ? `${p}%` : t(o.surplus ? 'prod.surplus' : 'prod.building', { p });
        if (f.paused[id]) state = `${t('prod.paused')} · ${state}`;
        cls = f.paused[id] ? 'paused' : 'building';
      } else if (o.waiting > 0 && o.why) {
        state = whyText(o.why);
        cls = o.why.k === 'start' ? '' : 'blocked';
      } else if (f.paused[id]) {
        state = t('prod.paused');
        cls = 'paused';
      } else {
        if (why) state = whyText(why);
        cls = !why || why.k === 'enough' || why.k === 'start' ? '' : why.k === 'saving' ? 'protect' : 'blocked';
      }
      setText(c.state, state);
      let title = o.waiting > 0 ? `${state} · ${t('prod.waitN', { n: o.waiting })}${o.why ? `${t('list.colon')}${whyText(o.why)}` : ''}` : state;
      if (o.surplus) title += `\n${t('prod.surplusTip')}`;
      if (c.state.title !== title) c.state.title = title;
      const nextCls = `card ${cls} ${this.openUnit === id ? 'open' : ''}`;
      if (c.el.className !== nextCls) c.el.className = nextCls;
      c.bar.style.transform = `scaleX(${o.building ?? (o.ready > 0 ? 1 : 0)})`;
    }
    this.queue.refresh();
    this.renderPop();
  }

  /** A card is open (the briefing slip makes room for it). */
  get popOpen(): boolean {
    return this.openUnit !== null && this.pop.style.display !== 'none';
  }

  /** The popup is built once for a card; its numbers and buttons change in place, so nothing he types or presses is lost. */
  private renderPop(): void {
    const id = this.openUnit;
    const w = this.ctx.match.world;
    const f = w.factions[this.ctx.playerId];
    if (!id) {
      this.pop.style.display = 'none';
      return;
    }
    if (this.popSig !== id) {
      this.popSig = id;
      this.buildPop(id);
    }
    const p = this.popParts!;
    const def = w.data.units.get(id)!;
    const cap = f.caps[id] ?? 0;
    p.weight.show(f.weights[id] ?? 0);
    p.cap.show(cap);
    p.cap.el.max = String(Math.max(cap, Math.floor(populationCap(w, f) / def.population)));
    setText(p.hint, t(id === 'supply_truck' ? 'prod.weightTruck' : 'prod.weightTip', { n: Math.round(f.army?.[id] ?? 0), d: this.startWeight(id) }));
    p.reset.style.display = this.untouched(id) ? 'none' : '';
    setText(p.pause, f.paused[id] ? t('prod.resume') : t('prod.pause'));
  }

  private buildPop(id: string): void {
    const w = this.ctx.match.world;
    const def = w.data.units.get(id)!;
    const weight = this.field((v) => this.ctx.issue({ type: 'setWeight', unitId: id, weight: v }));
    const cap = this.field((v) => this.ctx.issue({ type: 'setCap', unitId: id, cap: Math.round(v) }));
    const hint = h('div', { class: 'hint' });
    const reset = h('button', { class: 'btn', onclick: () => this.ctx.issue({ type: 'resetProduction', unitId: id }) }, t('prod.reset'));
    const pause = h('button', { class: 'btn', onclick: () => this.ctx.issue({ type: 'togglePause', unitId: id }) });
    this.popParts = { weight, cap, hint, reset, pause };
    const primary = def.primaryWeapon ? w.data.weapons.get(def.primaryWeapon) : null;
    this.pop.innerHTML = '';
    this.pop.style.display = '';
    const card = this.cards.get(id)?.el;
    if (card) {
      const host = this.el.getBoundingClientRect();
      const r = card.getBoundingClientRect();
      this.pop.style.left = `${Math.max(8, Math.min(host.width - 330, r.left - host.left))}px`;
    }
    this.pop.append(
      h('div', { class: 'title' }, natoSymbol(id), unitName(id), h('button', { class: 'btn icon close', 'aria-label': '×', onclick: () => this.open(null) }, '×')),
      h('div', { class: 'stats num' },
        `${t('prod.cost')} ${def.costP}P / ${def.costM}M · HP ${def.maxHp} · ${Math.round(def.speed * 10) / 10} m/s`,
        primary ? ` · ${primary.range} m` : '',
        def.armorFront > 0 ? ` · ${def.armorFront}/${def.armorSide}/${def.armorRear} mm` : ''),
      h('label', { class: 'row' }, h('span', { class: 'lbl' }, t('prod.weight')), weight.el),
      h('label', { class: 'row' }, h('span', { class: 'lbl' }, t('prod.cap')), cap.el),
      hint,
      h('div', { class: 'row' }, reset, pause,
        h('button', { class: 'btn primary', onclick: () => this.ctx.issue({ type: 'queueUnit', unitId: id }) }, `＋ ${t('prod.addOne')}`)),
    );
  }

  /**
   * A number field. It is sent by Enter or by leaving it, never while he types; an empty or refused value goes back to the one in
   * force, Esc too. `show` writes the value in force unless he is typing, or has just sent one that the war has not answered yet.
   */
  private field(send: (v: number) => void): NumField {
    let typing = false;
    let sentAt = -Infinity;
    let now = 0;
    const back = (): void => { typing = false; el.value = String(now); };
    const el = h('input', {
      type: 'number', min: 0, step: 1, class: 'numin',
      oninput: () => { typing = true; },
      onblur: () => { typing = false; },
      onkeydown: (e: Event) => {
        if ((e as KeyboardEvent).key !== 'Escape') return;
        e.stopPropagation();
        back();
        el.blur();
      },
      onchange: () => {
        const v = typedNumber(el.value);
        if (v === null) {
          if (el.value.trim() !== '') this.ctx.toast(t('fail.BAD_VALUE'), 'warn');
          back();
          return;
        }
        typing = false;
        if (v === now) return;
        sentAt = performance.now();
        send(v);
      },
    });
    return {
      el,
      show: (v) => {
        if (v !== now) sentAt = -Infinity;
        now = v;
        if (typing || performance.now() - sentAt < SENT_MS) return;
        if (el.value !== String(v)) el.value = String(v);
      },
    };
  }
}
