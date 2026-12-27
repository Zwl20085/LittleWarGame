import { economyRates } from '../sim/economy';
import { econCounts } from '../sim/econ';
import { portsOf } from '../sim/naval/seaSupply';
import { tradeIncome } from '../sim/naval/seaTrade';
import { stockSummary } from '../sim/settlements';
import type { GameContext } from './context';
import { h, PressGuard } from './dom';
import { t } from './i18n';
import { spreadShares } from './productionView';
import { autoResearchRow } from './upgrades';

/** Layer-3 popover: labour shares, locks, steward toggle and its reason (§6.2). */
export class EconomyPanel {
  readonly el: HTMLElement;
  private open = false;
  private sig = '';
  /** Income and the investment fund change every second: hold rebuilds while a button is pressed. */
  private readonly guard: PressGuard;

  constructor(private readonly ctx: GameContext, private readonly onEngineering: () => void = () => {}) {
    this.el = h('div', { class: 'eco panel' });
    this.el.style.display = 'none';
    this.guard = new PressGuard(this.el);
  }

  dispose(): void {
    this.guard.dispose();
  }

  toggle(): void {
    this.open = !this.open;
    this.sig = '';
  }

  relabel(): void {
    this.sig = '';
  }

  refresh(): void {
    const w = this.ctx.match.world;
    const f = w.factions[this.ctx.playerId];
    if (!this.open || !f) {
      this.el.style.display = 'none';
      return;
    }
    this.el.style.display = '';
    const sig = JSON.stringify([f.alloc.map((a) => Math.round(a * 100)), f.locks, f.autoEconomy, f.autoInvest, f.autoResearch, f.upgrades?.want, Math.round((f.upgrades?.fundP ?? 0) + (f.upgrades?.fundM ?? 0)), Math.round(f.econFund.p), Math.round(f.econFund.m), f.stewardReason, f.stewardParams, Math.round(f.incomeP), Math.round(f.incomeM), Math.round(f.econP), Math.round(f.econM), Math.round(f.depot / 10), econCounts(w, f.id)]);
    if (sig === this.sig || this.guard.held) return;
    this.sig = sig;
    const rates = economyRates(f.alloc, w.data.rules);
    const names = ['eco.mobil', 'eco.industry', 'eco.logistics'];
    const outputs = [`+${Math.round(f.incomeP)} P${t('hud.perMin')}`, `+${Math.round(f.incomeM)} M${t('hud.perMin')}`, `L ${Math.round(rates.logistics)}`];
    this.el.innerHTML = '';
    this.el.append(
      h('div', { class: 'title' }, t('eco.title'), h('button', { class: 'btn icon close', onclick: () => this.toggle() }, '×')),
      h('div', { class: 'row' },
        h('button', { class: `btn ${f.autoEconomy ? 'on' : ''}`, onclick: () => this.ctx.issue({ type: 'setAuto', on: !f.autoEconomy }) }, f.autoEconomy ? t('eco.autoOn') : t('eco.autoOff')),
        h('button', { class: 'btn', title: t('eco.resetTip'), onclick: () => {
          // (the steward goes on from there: the locks come off too)
          f.locks.forEach((on, index) => { if (on) this.ctx.issue({ type: 'setLock', index, locked: false }); });
          this.ctx.issue({ type: 'resetAlloc' });
        } }, t('eco.reset')),
        this.ctx.match.world.transport ? h('button', { class: 'btn', onclick: () => this.onEngineering() }, t('eng.btn')) : null),
      // 2.2.1: the steward invests in economic buildings unless the player takes it over.
      h('div', { class: 'row' },
        h('button', { class: `btn ${f.autoInvest ? 'on' : ''}`, title: t('eco.investTip'), onclick: () => this.ctx.issue({ type: 'setAutoInvest', on: !f.autoInvest }) }, f.autoInvest ? t('eco.investOn') : t('eco.investOff')),
        f.autoInvest && (f.econFund.p >= 1 || f.econFund.m >= 1) ? h('span', { class: 'small' }, t('eco.investFund', { p: Math.round(f.econFund.p), m: Math.round(f.econFund.m) })) : null),
      // 3.0.1: auto research sits next to auto invest (the same toggle as the Upgrades panel's).
      ...(w.data.rules.upgrades?.enabled && f.upgrades ? [autoResearchRow(f, (on) => this.ctx.issue({ type: 'setAutoResearch', on }))] : []),
      ...f.alloc.map((a, i) => {
        const slider = h('input', { type: 'range', min: 0, max: 100, value: Math.round(a * 100),
          onchange: (e: Event) => {
            // (a locked share is not moved by another one's slider)
            const next = spreadShares(f.alloc, f.locks, i, Number((e.target as HTMLInputElement).value) / 100);
            this.sig = '';
            if (!next) {
              this.ctx.toast(t('eco.allLocked'), 'warn');
              return;
            }
            this.ctx.issue({ type: 'setAlloc', alloc: next });
            if (f.autoEconomy) this.ctx.issue({ type: 'setLock', index: i, locked: true });
          } });
        return h('div', { class: 'alloc' },
          h('span', { class: 'lbl' }, t(names[i])), slider, h('span', { class: 'num' }, `${Math.round(a * 100)}%`),
          h('label', { class: 'lock' }, h('input', { type: 'checkbox', checked: f.locks[i], onchange: (e: Event) => this.ctx.issue({ type: 'setLock', index: i, locked: (e.target as HTMLInputElement).checked }) }), t('eco.lock')),
          h('span', { class: 'small' }, outputs[i]));
      }),
      h('div', { class: 'small' }, t('eco.buildMul', { v: rates.buildTimeMul.toFixed(2) })),
      // 2.2: economic buildings and the settlement supply stocks.
      (() => {
        const c = econCounts(w, f.id);
        return h('div', { class: 'small' }, t('eco.buildings', { f: c.factory, r: c.recruit, d: c.depot, p: Math.round(f.econP), m: Math.round(f.econM) }));
      })(),
      ...(w.map.sea ? [(() => {
        const s = tradeIncome(f);
        const under = w.ships.filter((u) => u.owner === f.id && u.hp > 0 && u.ship?.task.kind === 'trade').length;
        return h('div', { class: 'small', title: t('port.tradeTip') }, t('eco.trade', { p: Math.round(s.p), m: Math.round(s.m), n: portsOf(w, f.id).length, s: under }));
      })()] : []),
      (() => {
        const s = stockSummary(w, f);
        return h('div', { class: 'small' }, t('eco.stock', { s: Math.round(s.stock), c: Math.round(s.cap) }));
      })(),
      h('div', { class: 'reason' }, f.autoEconomy ? (f.locks.filter(Boolean).length > 1 ? t('steward.locked') : t(f.stewardReason, f.stewardParams)) : t('steward.manual')),
    );
  }
}
