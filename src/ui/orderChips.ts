import type { World } from '../sim/world';
import type { GameContext } from './context';
import { h, setText } from './dom';
import { natoSymbol } from './icons';
import { t, unitShortName } from './i18n';
import { objectiveLabel } from './labels';
import { orderGroups, type OrderGroup, type Reason } from './productionView';

/** A reason of the scheduler in words. */
export function whyText(why: Reason): string {
  if ((why.k === 'savingFor' || why.k === 'room') && !why.for) return t(`why.${why.k}Other`);
  return t(`why.${why.k}`, { unit: why.for ? unitShortName(why.for) : '' });
}

interface Chip { readonly el: HTMLButtonElement; readonly name: HTMLElement; readonly bar: HTMLElement; group: OrderGroup }

/**
 * The production queue: one chip for each type, his own orders first; a click takes one back. A chip stays the same element
 * while its numbers change, so that a click is never lost to a rebuild.
 */
export class OrderChips {
  readonly el: HTMLElement;
  private readonly chips = new Map<string, Chip>();
  private readonly empty: HTMLElement | null;

  /** `placeId`: only the orders at that place; `empty`: say so when there are none. */
  constructor(private readonly ctx: GameContext, cls: string, private readonly placeId?: string, empty = false) {
    this.empty = empty ? h('span', { class: 'small' }) : null;
    this.el = h('div', { class: cls }, this.empty);
  }

  private make(g: OrderGroup): Chip {
    const name = h('span', {});
    const bar = h('div', { class: 'tbar-fill' });
    const chip: Chip = {
      name, bar, group: g,
      el: h('button', {
        class: `qitem ${g.kind === 'waiting' ? 'pending' : ''}`, 'data-chip': g.key,
        onclick: () => this.ctx.issue(chip.group.kind === 'waiting' ? { type: 'cancelQueued', queueId: chip.group.takeId } : { type: 'cancelOrder', orderId: chip.group.takeId }),
      }, natoSymbol(g.unitId), name, g.kind === 'waiting' ? null : h('div', { class: 'tbar q' }, bar)),
    };
    return chip;
  }

  private title(w: World, g: OrderGroup): string {
    const at = this.placeId === undefined && g.places.size > 0 ? `${t('prod.at', { place: [...g.places].map(([p, n]) => (n > 1 ? `${objectiveLabel(w, p)} ×${n}` : objectiveLabel(w, p))).join(t('list.sep')) })} · ` : '';
    if (g.kind === 'waiting') return `${at}${g.why ? `${whyText(g.why)} · ` : ''}${t('prod.cancelQueued')}`;
    return `${at}${t(g.kind === 'own' ? 'prod.cancelOwn' : 'prod.cancel')}`;
  }

  refresh(): void {
    const w = this.ctx.match.world;
    const f = w.factions[this.ctx.playerId];
    const groups = f ? orderGroups(f, this.placeId) : [];
    const keys = new Set(groups.map((g) => g.key));
    for (const [k, c] of this.chips) if (!keys.has(k)) { c.el.remove(); this.chips.delete(k); }
    let at = 0;
    for (const g of groups) {
      let c = this.chips.get(g.key);
      if (!c) this.chips.set(g.key, (c = this.make(g)));
      c.group = g;
      if (this.el.children[at] !== c.el) this.el.insertBefore(c.el, this.el.children[at] ?? null);
      at++;
      const many = `${unitShortName(g.unitId)}${g.kind === 'own' ? ' ✱' : ''}${g.n > 1 ? ` ×${g.n}` : ''}`;
      setText(c.name, g.kind === 'waiting' ? `${many} · ${g.why ? whyText(g.why) : t('prod.waits')}` : many);
      c.bar.style.transform = `scaleX(${g.done})`;
      const title = this.title(w, g);
      if (c.el.title !== title) c.el.title = title;
    }
    if (this.empty) {
      setText(this.empty, t('town.queueEmpty'));
      this.empty.style.display = groups.length ? 'none' : '';
    }
  }
}
