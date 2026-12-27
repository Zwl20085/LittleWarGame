import { diplomacyOf } from '../sim/pacts';
import { creditOf, leaveBlock, nextChangeIn } from '../sim/pactRules';
import type { GameContext } from './context';
import { fmtTime, h, PressGuard } from './dom';
import { t } from './i18n';

/**
 * 6.0 pacts (sim/pacts.ts): one line under the top bar. It says who is allied against whom and until when, brings an offer
 * with its two keys, and opened (a click on the line) it lists the sides the player may ask and what the limit leaves him.
 */
export class PactPanel {
  readonly el = h('div', { class: 'pact-panel plate' });
  private readonly guard = new PressGuard(this.el);
  private open = false;
  private sig = '';

  constructor(private readonly ctx: GameContext) {}

  refresh(): void {
    const w = this.ctx.match.world;
    const st = w.pacts;
    const r = diplomacyOf(w);
    this.el.style.display = st && r && !w.result ? '' : 'none';
    if (!st || !r || this.guard.held) return;
    const me = this.ctx.playerId;
    const mine = !this.ctx.spectator && !!w.factions[me]?.alive;
    const names = (m: readonly number[]): string => m.map((s) => w.factions[s].roman).join(' + ');
    const p = st.pact;
    const offer = mine && st.offer?.to === me ? st.offer : null;
    const head = !p ? t('pact.none')
      : p.notice ? t('pact.notice', { sides: names(p.members), s: Math.max(0, Math.ceil(p.notice.at + r.notice_s - w.time)) })
      : t('pact.with', { sides: names(p.members), foe: w.factions[p.against].roman });
    const member = mine && !!p && !p.notice && p.members.includes(me);
    const endS = member ? Math.max(p.since + r.pact_min_s - w.time, ...p.members.map((m) => nextChangeIn(st, r, m, w.time))) : 0;
    const wait = mine ? nextChangeIn(st, r, me, w.time) : 0;
    const left = mine ? r.changes_max - st.sides[me].used : 0;
    const rows: (HTMLElement | null)[] = [h('div', { class: 'pact-line', title: t('pact.tip'), onclick: () => { this.open = !this.open; this.refresh(); } },
      h('span', { class: 'lbl' }, `⚭ ${t('pact.title')}`), h('span', { class: p ? 'pact-on' : '' }, head), h('span', { class: 'pact-fold' }, this.open ? '▴' : '▾'))];
    if (offer) rows.push(h('div', { class: 'pact-offer' }, t('pact.offer', { sides: names(offer.members.filter((m) => m !== me)), foe: w.factions[offer.against].roman }),
      h('button', { class: 'btn', onclick: () => this.say('accept') }, t('pact.yes', { s: Math.max(0, Math.ceil(offer.until - w.time)) })),
      h('button', { class: 'btn', onclick: () => this.say('refuse') }, t('pact.no'))));
    if (this.open) {
      if (p && !p.notice) rows.push(h('div', { class: 'small' }, t('pact.ratio', { foe: w.factions[p.against].roman, ratio: p.ratio.toFixed(1) })));
      if (member) rows.push(h('button', { class: 'btn', disabled: leaveBlock(st, r, w.time) !== null, onclick: () => this.say('end') },
        leaveBlock(st, r, w.time) === null ? t('pact.end') : t('pact.endIn', { t: Number.isFinite(endS) ? fmtTime(endS) : '—' })));
      if (mine) {
        const others = w.factions.filter((f) => f.alive && f.id !== me && !(p?.members.includes(me) && p.members.includes(f.id)));
        if (!p?.notice) rows.push(h('div', { class: 'pact-asks' }, ...others.map((f) =>
          h('button', { class: 'btn', disabled: creditOf(st, r, me, w.time) < 1 || left < 2, onclick: () => this.say('ask', f.id) }, t('pact.ask', { roman: f.roman })))));
        rows.push(h('div', { class: 'small' }, `${t('pact.left', { n: left })}${left > 0 ? ` · ${wait > 0 ? t('pact.next', { t: fmtTime(wait) }) : t('pact.now')}` : ''}`));
      }
    }
    const sig = rows.map((x) => x?.outerHTML ?? '').join('');
    if (sig === this.sig) return;
    this.sig = sig;
    this.el.classList.toggle('asks', !!offer);
    this.el.replaceChildren(...rows.filter((x): x is HTMLElement => !!x));
  }

  private say(act: 'ask' | 'accept' | 'refuse' | 'end', to?: number): void {
    this.ctx.issue({ type: 'pact', act, ...(to === undefined ? {} : { to }) });
  }

  dispose(): void { this.guard.dispose(); }
}
