import { diplomacyOf } from '../sim/pacts';
import { creditOf, leaveBlock, nextChangeIn, type DiplomacyRules, type Pact, type PactState } from '../sim/pactRules';
import type { World } from '../sim/world';
import type { GameContext } from './context';
import { fmtTime, h, PressGuard } from './dom';
import { t } from './i18n';
import { cityLabel, factionLabel } from './labels';

/** How long the slip with a piece of news stays (s of real time), when nobody closes it. */
const NEWS_S = 20;
/** ... and the slip of a notice, in seconds of the war (the line on top goes on counting). */
const SLIP_S = 60;

/** The war after a notice: at the earliest in `a`, at the latest in `b` (the same once its hour is set). */
function warIn(p: Pact, r: DiplomacyRules, now: number): { a: string; b: string } {
  const n = p.notice!;
  const b = n.warAt ?? n.at + r.notice_s;
  const a = n.warAt ?? Math.min(b, Math.max(n.at + r.notice_min_s, now + r.war_in_s));
  const left = (at: number): string => fmtTime(Math.max(0, Math.ceil(at - now)));
  return { a: left(a), b: left(b) };
}

/**
 * 6.0 pacts (sim/pacts.ts). One line under the top bar says who is allied against whom, and opened (a click on it) lists the sides the
 * player may ask and what the limit leaves him. What CHANGES comes on a slip in the middle of the screen, which nobody can overlook:
 * an offer with its two keys, a pact made (with him or against him), its end and the war after it.
 */
export class PactPanel {
  readonly el = h('div', { class: 'pact-panel plate' });
  readonly slip = h('div', { class: 'pact-slip panel paper-stack', role: 'alert' });
  private readonly guard = new PressGuard(this.el);
  private readonly slipGuard = new PressGuard(this.slip);
  private open = false;
  private sig = '';
  private slipSig = '';
  /** What the last look saw, to tell what is new. */
  private seen: { key: string; pact: Pact | null } | null = null;
  /** The notice whose slip he has closed. */
  private closed: number | null = null;
  private news: { kind: 'ally' | 'foe' | 'others' | 'war' | 'eased'; pact: Pact; until: number } | null = null;

  constructor(private readonly ctx: GameContext) {}

  refresh(): void {
    const w = this.ctx.match.world;
    const st = w.pacts;
    const r = diplomacyOf(w);
    this.el.style.display = st && r && !w.result ? '' : 'none';
    if (st && r && !w.result) this.refreshSlip(w, st, r); else this.slip.style.display = 'none';
    if (!st || !r || this.guard.held) return;
    const me = this.ctx.playerId;
    const mine = !this.ctx.spectator && !!w.factions[me]?.alive;
    const names = (m: readonly number[]): string => m.map((s) => (mine && s === me ? t('pact.you') : w.factions[s].roman)).join(' + ');
    const p = st.pact;
    const head = !p ? t('pact.none')
      : p.notice ? t(p.notice.warAt === undefined ? 'pact.notice' : 'pact.noticeAt', { sides: names(p.members), ...warIn(p, r, w.time) })
      : t('pact.with', { sides: names(p.members), foe: w.factions[p.against].roman });
    const member = mine && !!p && !p.notice && p.members.includes(me);
    const endS = member ? Math.max(p.since + r.pact_min_s - w.time, ...p.members.map((m) => nextChangeIn(st, r, m, w.time))) : 0;
    const wait = mine ? nextChangeIn(st, r, me, w.time) : 0;
    const left = mine ? r.changes_max - st.sides[me].used : 0;
    const rows: (HTMLElement | null)[] = [h('div', { class: 'pact-line', title: t('pact.tip'), onclick: () => { this.open = !this.open; this.refresh(); } },
      h('span', { class: 'lbl' }, `⚭ ${t('pact.title')}`), h('span', { class: p ? 'pact-on' : '' }, head), h('span', { class: 'pact-fold' }, this.open ? '▴' : '▾'))];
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
    this.el.replaceChildren(...rows.filter((x): x is HTMLElement => !!x));
  }

  /** The slip: an offer or a notice as long as it runs, a piece of news for a while. */
  private refreshSlip(w: World, st: PactState, r: DiplomacyRules): void {
    const me = this.ctx.playerId;
    const mine = !this.ctx.spectator && !!w.factions[me]?.alive;
    const p = st.pact;
    const now = performance.now() / 1000;
    const key = p ? `${p.members.join('-')}>${p.against}${p.notice ? '!' : ''}` : '';
    if (this.seen && this.seen.key !== key) {
      const was = this.seen.pact;
      if (p && !p.notice && was && !was.notice && p.members.every((m) => was.members.includes(m))) { /* (a member has fallen: the same pact goes on) */ }
      else if (p && !p.notice) this.news = { kind: !mine ? 'others' : p.members.includes(me) ? 'ally' : p.against === me ? 'foe' : 'others', pact: p, until: now + NEWS_S };
      else if (p?.notice && mine && p.against === me) this.news = { kind: 'eased', pact: p, until: now + NEWS_S };
      else if (!p && was && !(mine && was.against === me && was.notice)) this.news = mine && was.members.includes(me) && was.members.some((m) => m !== me && w.factions[m].alive) ? { kind: 'war', pact: was, until: now + NEWS_S } : null;
      else if (p) this.news = null;
    }
    this.seen = { key, pact: p };
    if (this.news && now > this.news.until) this.news = null;
    if (this.slipGuard.held) return;
    const side = (s: number): HTMLElement => h('span', { class: 'pact-side' }, h('span', { class: 'roman', style: `background:${w.factions[s].color}` }, w.factions[s].roman), ' ', cityLabel(w, s));
    const sides = (m: readonly number[]): HTMLElement[] => m.map(side);
    const look = (s: number): HTMLElement => h('button', { class: 'btn', onclick: () => { const at = w.hqPos(s); this.ctx.renderer.rig.lookAt(at.x, at.z); } }, t('pact.look', { roman: w.factions[s].roman }));
    const slip = (tone: string, title: string, who: HTMLElement[], body: string, ...keys: HTMLElement[]): HTMLElement[] => {
      this.slip.dataset.tone = tone;
      return [h('div', { class: 'title' }, title), h('div', { class: 'pact-who' }, ...who), h('div', {}, body), h('div', { class: 'row' }, ...keys)];
    };
    const close = h('button', { class: 'btn', onclick: () => { this.news = null; this.slip.style.display = 'none'; } }, t('pact.close'));
    const offer = mine && st.offer?.to === me ? st.offer : null;
    const others = (m: readonly number[]): number[] => m.filter((x) => x !== me);
    let rows: HTMLElement[] | null = null;
    if (offer) {
      const auto = w.factions[me].autoCommand;
      const joins = p?.members.includes(me) ? offer.members.filter((m) => !p.members.includes(m)) : null; // (a further side would enter his own pact)
      const who = joins ?? others(offer.members);
      rows = slip('offer', t(joins ? 'pact.slip.joins' : 'pact.slip.offer'), sides(who),
        `${t('pact.slip.against', { foe: factionLabel(w, offer.against) })}${t(auto ? 'pact.slip.offerAuto' : 'pact.slip.offerOwn', { s: Math.max(0, Math.ceil(offer.until - w.time)) })}`,
        h('button', { class: 'btn primary', onclick: () => this.say('accept') }, t('pact.yes')), h('button', { class: 'btn', onclick: () => this.say('refuse') }, t('pact.no')), look(who[0]));
    } else if (mine && p?.notice && p.members.includes(me) && (p.notice.warAt ?? p.notice.at) !== this.closed && w.time < (p.notice.warAt ?? p.notice.at + SLIP_S)) {
      const at = p.notice.warAt ?? p.notice.at; // (closed once, it comes again when the hour is set)
      const soon = p.notice.warAt !== undefined;
      const inS = warIn(p, r, w.time);
      rows = slip('war', t(soon ? 'pact.slip.soon' : 'pact.slip.end'), sides(others(p.members)), soon ? t('pact.slip.soonBody', { ...inS, p: r.pass_s }) : `${t(`pact.slip.why.${p.notice.reason}`)}${t('pact.slip.home', inS)}`,
        h('button', { class: 'btn', onclick: () => { this.closed = at; this.slip.style.display = 'none'; } }, t('pact.close')));
    } else if (this.news) {
      const n = this.news;
      rows = n.kind === 'ally' ? slip('ally', t('pact.slip.ally'), sides(others(n.pact.members)), `${t('pact.slip.against', { foe: factionLabel(w, n.pact.against) })}${t('pact.slip.allyBody')}`, look(others(n.pact.members)[0]), close)
        : n.kind === 'eased' ? slip('info', t('pact.slip.eased'), sides(n.pact.members), t('pact.slip.easedBody'), close)
        : n.kind === 'foe' ? slip('war', t('pact.slip.foe'), sides(n.pact.members), t('pact.slip.foeBody'), close)
        : n.kind === 'war' ? slip('war', t('pact.slip.war'), sides(others(n.pact.members).filter((m) => w.factions[m].alive)), t('pact.slip.warBody'), close)
        : slip('info', t('pact.slip.others'), sides(n.pact.members), t('pact.slip.against', { foe: factionLabel(w, n.pact.against) }), close);
    }
    this.slip.style.display = rows ? '' : 'none';
    const sig = rows ? rows.map((x) => x.outerHTML).join('') : '';
    if (sig === this.slipSig) return;
    this.slipSig = sig;
    this.slip.replaceChildren(...(rows ?? []));
  }

  private say(act: 'ask' | 'accept' | 'refuse' | 'end', to?: number): void {
    this.ctx.issue({ type: 'pact', act, ...(to === undefined ? {} : { to }) });
  }

  dispose(): void { this.guard.dispose(); this.slipGuard.dispose(); }
}
