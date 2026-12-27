import { ARROW6 } from '../sim/groups/playerOrders';
import type { PlanMemory } from '../sim/groups/forcePlan';
import { autoCommandActive, autoResumeAt, autoResumeS } from '../sim/directive';
import { navyOf, shipsOf } from '../sim/naval/ships';
import { RAID } from '../sim/groups/raidInput';
import { raidersOf } from '../sim/groups/raiders';
import { SALVO, salvosOf } from '../sim/groups/salvoPlan';
import { homeArrival, type HomeArrival } from '../sim/capitalState';
import type { OrderKind } from '../render/orderLines';
import type { Directive, DirectiveKind, Faction } from '../sim/types';
import { dist, type V2 } from '../sim/vec';
import type { World } from '../sim/world';
import type { GameContext } from './context';
import { airRow, airSig } from './airPanel';
import { fmtTime, h, PressGuard } from './dom';
import { t } from './i18n';
import { localizeParams, logPosition, objectiveLabel } from './labels';
import { ZonesSection } from './zones';
import { TrenchLinesSection } from './trenchLines';

/**
 * The supreme-HQ panel (left column): the HQ card with the directive in force and its palette, the fortified zones and
 * trench lines, the opening briefing and the event log. The list of the battle
 * groups (ui/groupsPanel.ts) is mounted under the HQ card (`mount`).
 */

/** The five directives: palette order, hotkey (input.ts DIRECTIVE_KEYS), glyph and the order colour they read as. */
export const DIRECTIVES: readonly { kind: DirectiveKind; key: string; glyph: string; tone: OrderKind }[] = [
  { kind: 'offensive', key: 'Z', glyph: '➤', tone: 'attack' },
  { kind: 'advance', key: 'X', glyph: '✥', tone: 'auto' },
  { kind: 'defend', key: 'C', glyph: '┳', tone: 'defend' },
  { kind: 'fortify', key: 'V', glyph: '♜', tone: 'fortify' },
  { kind: 'contract', key: 'B', glyph: '↶', tone: 'fallBack' },
];
export const DIRECTIVE_TONE = Object.fromEntries(DIRECTIVES.map((d) => [d.kind, d.tone])) as Record<DirectiveKind, OrderKind>;
/** Directives that take an optional place after the button: an axis click, or (fortify) a dragged line. */
const PLACED = new Set<DirectiveKind>(['offensive', 'defend', 'fortify']);
/** Game seconds the opening briefing stays up (unless dismissed or a directive is given). */
const BRIEFING_S = 150;
/** Game seconds the line about an enemy army on its way outlasts the last look that saw it march. */
const ARRIVAL_KEEP_S = 12;
/** Name of the settlement nearest `p` (for axis / line captions). */
function placeNear(w: World, p: V2): string {
  let best = '';
  let bd = Infinity;
  for (const o of w.objectives) {
    const d = dist(o.pos, p);
    if (d < bd) { bd = d; best = o.id; }
  }
  return best ? objectiveLabel(w, best) : '—';
}

export class HqPanel {
  readonly el: HTMLElement;
  private readonly command: HTMLElement;
  /** Opening briefing slip (mounted by the HUD, bottom centre). */
  readonly briefing: HTMLElement;
  private readonly log: HTMLElement;
  readonly guard: PressGuard;
  private lastLogSig = '';
  private cmdSig = '';
  private briefingDone = false;
  /** Fortified-zone list on the supreme-HQ card (2.1). */
  private readonly zones: ZonesSection;
  /** Trench lines with their levels (5.2). */
  private readonly lines: TrenchLinesSection;
  /** 3.0 HUD toggle 强制执行 / Force: directives are issued forced (compliance.ts): the plan begins the operation in the named direction whatever its ratio. */
  private forceOn = false;

  constructor(private readonly ctx: GameContext) {
    this.command = h('section', { class: 'hq-card orders panel paper-stack' });
    this.briefing = h('div', { class: 'briefing panel' });
    this.log = h('div', { class: 'eventlog' });
    this.zones = new ZonesSection(ctx);
    this.lines = new TrenchLinesSection(ctx);
    this.el = h('aside', { class: 'left' }, this.command, this.log);
    this.guard = new PressGuard(this.el);
  }

  dispose(): void {
    this.guard.dispose();
  }

  /** Puts a list between the HQ card and the log (the groups list; the old front cards while they exist), in the order of the calls. */
  mount(el: HTMLElement): void {
    this.log.before(el);
  }

  relabel(): void {
    this.cmdSig = '';
    this.lastLogSig = '';
    this.briefing.innerHTML = '';
    this.zones.relabel();
    this.lines.relabel();
  }

  /**
   * Palette / hotkey: the directive is issued at once; offensive / defend / fortify then wait for an
   * optional place on the map (the same key again, Esc or RMB ends the placing).
   */
  pickDirective(kind: DirectiveKind): void {
    const f = this.ctx.match.world.factions[this.ctx.playerId];
    if (!f || this.ctx.spectator) return;
    const m = this.ctx.mode;
    if (m.kind === 'directive' && m.directive === kind) {
      this.ctx.mode = { kind: 'normal' };
      return;
    }
    this.ctx.issue({ type: 'setDirective', kind, ...this.forceFlag() }); // (the same one again keeps the direction already named: commands/directive.ts)
    this.sent = { kind, at: this.ctx.match.world.time };
    this.ctx.toast(t('dir.issued', { dir: t(`dir.${kind}`) }));
    this.briefingDone = true;
    this.ctx.mode = PLACED.has(kind) ? { kind: 'directive', directive: kind } : { kind: 'normal' };
    this.cmdSig = '';
  }

  /** The last directive he gave here, and when. */
  private sent: { kind: DirectiveKind; at: number } | null = null;

  /** `force` for a setDirective: the toggle's state once used (unset = the re-issue-within-30-s rule). */
  forceFlag(): { force?: boolean } {
    return this.forceOn ? { force: true } : {};
  }

  /** Toggle 强制执行: re-issues the directive in force with the new flag so it applies at once. */
  private toggleForce(): void {
    const f = this.ctx.match.world.factions[this.ctx.playerId];
    if (!f || this.ctx.spectator) return;
    this.forceOn = !this.forceOn;
    // (what he has ordered since the panel last heard from the simulation counts: in a pause it hears nothing)
    const d = f.directive;
    const kind = this.sent && this.sent.at >= d.issuedAt ? this.sent.kind : d.manual ? d.kind : null;
    if (kind && kind !== 'advance') this.ctx.issue({ type: 'setDirective', kind, force: this.forceOn });
    this.ctx.toast(t(this.forceOn ? 'dir.forceOn' : 'dir.forceOff'));
    this.cmdSig = '';
  }

  /** The enemy army on its way to our capital, while the HQ holds it for a threat (homeThreat.alert): the card never warns of what the HQ does not meet. Kept for ARRIVAL_KEEP_S when it halts for a moment, its time running on: the line does not blink. */
  private come: { a: HomeArrival; at: number } | null = null;
  private arrival(w: World): HomeArrival | null {
    if (this.ctx.spectator || !w.factions[this.ctx.playerId].command?.homeThreat.alert) return (this.come = null);
    // (in our ground alone: on the line both armies face each other's capitals all the time)
    const field = this.ctx.match.frontView ?? this.ctx.match.front;
    const now = homeArrival(w, this.ctx.playerId, (p) => field.ownerAt(p) === this.ctx.playerId);
    if (now) this.come = { a: now, at: w.time };
    else if (this.come && (w.time - this.come.at > ARRIVAL_KEEP_S || w.time < this.come.at)) this.come = null;
    return this.come && { ...this.come.a, etaS: Math.max(0, this.come.a.etaS - (w.time - this.come.at)) };
  }

  /** The input controller placed the directive's axis / line (the command is already issued). */
  placed(kind: DirectiveKind, at: V2, line: boolean): void {
    const w = this.ctx.match.world;
    this.ctx.toast(line ? t('dir.lineSet', { place: placeNear(w, at) }) : t('dir.axisSet', { dir: t(`dir.${kind}`), place: placeNear(w, at) }));
  }

  /** Mode hint while a directive's place is being picked. */
  modeHint(): string {
    const m = this.ctx.mode;
    return m.kind === 'directive' ? t(`dir.pick.${m.directive}`) : '';
  }

  refresh(): void {
    const w = this.ctx.match.world;
    const f = w.factions[this.ctx.playerId];
    const hide = !f || this.ctx.spectator;
    this.command.style.display = hide ? 'none' : '';
    if (hide) this.briefing.style.display = 'none';
    // Never replace the panel's elements under a pressed pointer (the click would be lost).
    if (this.guard.held) return;
    if (!hide) {
      this.renderCommand();
      this.zones.refresh();
      this.lines.refresh();
      this.renderBriefing();
    }
    this.renderLog();
  }

  /** Caption of the directive in force: its axis / line and when it was issued. */
  private directiveRow(w: World, d: Directive): HTMLElement {
    const tone = DIRECTIVE_TONE[d.kind];
    const where = d.line ? t('dir.line', { place: placeNear(w, { x: (d.line.a.x + d.line.b.x) / 2, z: (d.line.a.z + d.line.b.z) / 2 }) })
      : d.axis ? t(d.kind === 'offensive' ? 'dir.axis' : 'dir.threat', { place: placeNear(w, d.axis) }) : '';
    const focus = d.line ? { x: (d.line.a.x + d.line.b.x) / 2, z: (d.line.a.z + d.line.b.z) / 2 } : d.axis;
    return h('button', {
      class: `hq-row dir-now k-${tone}`, title: focus ? t('hq.goto') : t(`dir.tip.${d.kind}`),
      onclick: () => { if (focus) this.ctx.renderer.rig.lookAt(focus.x, focus.z); },
    },
    h('span', { class: 'hq-kind' }, t('dir.current')),
    h('span', { class: 'hq-obj' }, `${t(`dir.${d.kind}`)}${where ? ` · ${where}` : ''}`),
    h('span', { class: 'hq-n' }, d.manual ? fmtTime(d.issuedAt) : t('dir.byAi')));
  }

  /** 3.0.1 自动统帅 / Auto HQ: the toggle and what the HQ is doing (its directive, or the pause left on your order). */
  private autoRow(w: World, f: Faction): HTMLElement {
    const on = f.autoCommand;
    const active = autoCommandActive(w, f);
    const status = !on ? '' : active ? t('auto.cmdNow', { dir: t(`dir.${f.directive.kind}`) })
      : t(f.directive.forced ? 'auto.cmdPausedForced' : 'auto.cmdPaused', { t: fmtTime(Math.ceil(Math.max(0, autoResumeAt(w, f) - w.time) / 10) * 10) });
    return h('div', { class: 'auto-hq' },
      h('div', { class: 'row hq-toggles' }, this.forceButton(f), h('button', {
        class: `btn ${on ? 'on' : ''}`, 'aria-pressed': String(on), title: t('auto.cmdTip', { min: Math.round(autoResumeS(w) / 60) }),
        onclick: () => this.ctx.issue({ type: 'setAutoCommand', on: !on }),
      }, t(on ? 'auto.cmdOn' : 'auto.cmdOff'))),
      status ? h('span', { class: 'small' }, status) : null,
      this.countRow('raid', raidersOf(w, f.id).length, f.raidGroups, RAID.groupsMax, (n) => this.ctx.issue({ type: 'setRaidGroups', n })),
      this.countRow('salvo', salvosOf(w, f.id).length, f.salvoGroups, SALVO.playerMost, (n) => this.ctx.issue({ type: 'setSalvoGroups', n })),
      this.fleetRow(w, f), airRow(w, f, this.ctx));
  }

  /** A kind of group the commander numbers himself (raiders, rocket batteries): automatic (the number there is), or the player's number by the stepper; the name in the middle hands it back. */
  private countRow(key: 'raid' | 'salvo', has: number, n: number | undefined, most: number, set: (n: number | null) => void): HTMLElement {
    const step = (d: number): HTMLElement => {
      const to = (n ?? has) + d;
      return h('button', { class: 'btn', style: 'flex: 0 0 30px', disabled: to < 0 || to > most, 'aria-label': t(`hq.${key}${d < 0 ? 'Less' : 'More'}`), onclick: () => set(to) }, d < 0 ? '−' : '+');
    };
    return h('div', { class: 'row hq-toggles' }, step(-1), h('button', {
      class: `btn ${n === undefined ? 'on' : ''}`, 'aria-pressed': String(n === undefined), title: t(`hq.${key}Tip`), onclick: () => set(null),
    }, t(`hq.${key}${n === undefined ? 'Auto' : 'Set'}`, { n: n ?? has, has })), step(1));
  }

  /** The fleet: led by the fleet command or by the player; the button beside it goes from ship to ship. */
  private fleetRow(w: World, f: Faction): HTMLElement | null {
    if (!w.map.sea) return null;
    const on = navyOf(f).auto;
    const n = shipsOf(w, f.id).length;
    return h('div', { class: 'row hq-toggles' },
      h('button', { class: `btn ${on ? 'on' : ''}`, 'aria-pressed': String(on), title: t('fleet.tip'), onclick: () => this.ctx.issue({ type: 'setAutoFleet', on: !on }) }, t(on ? 'fleet.auto' : 'fleet.manual', { n })),
      h('button', { class: 'btn', style: 'flex: 0 0 30px', disabled: n === 0, title: t('fleet.next'), 'aria-label': t('fleet.next'), onclick: () => this.nextShip() }, '⚓'));
  }

  private nextShip(): void {
    const sel = this.ctx.renderer.units.selected;
    const own = shipsOf(this.ctx.match.world, this.ctx.playerId);
    if (own.length === 0) return;
    const u = own[(own.findIndex((s) => sel.has(s.id)) + 1) % own.length];
    sel.clear();
    sel.add(u.id);
    this.ctx.renderer.rig.lookAt(u.pos.x, u.pos.z);
  }

  /** 强制执行: the plan begins the operation in the named direction although its ratio is too low (directiveInput.ts `force`). */
  private forceButton(f: Faction): HTMLElement {
    return h('button', {
      class: `btn force-toggle ${this.forceOn ? 'on' : ''} ${f.directive.forced ? 'forced' : ''}`, 'aria-pressed': String(this.forceOn), title: t('dir.forceTip'),
      onclick: () => this.toggleForce(),
    }, t('dir.force'));
  }

  /** Supreme-HQ card: title, capital alert, staff notes, the directive in force and the directive palette. */
  private renderCommand(): void {
    const w = this.ctx.match.world;
    const f = w.factions[this.ctx.playerId];
    const home = f.command?.homeThreat;
    const d = f.directive;
    const m = this.ctx.mode;
    const armed = m.kind === 'directive' ? m.directive : null;
    const autoLeft = f.autoCommand && !autoCommandActive(w, f) ? Math.ceil((autoResumeAt(w, f) - w.time) / 10) : -1;
    const op = d.forced ? (f as { forcePlan?: PlanMemory }).forcePlan?.op : null;
    const opEnemy = op ? op.option.enemy + (op.option.kind === 'envelop' ? op.option.enemy2 ?? 0 : 0) : 0;
    const forcedRatio = op && op.force !== undefined && opEnemy > 0 ? Math.round((op.force / opEnemy) * 10) / 10 : null;
    const come = this.arrival(w);
    const eta = come ? Math.round(come.etaS / 5) * 5 : -1;
    const sig = JSON.stringify([forcedRatio, armed, d, this.forceOn, f.autoCommand, f.raidGroups, raidersOf(w, f.id).length, f.salvoGroups, salvosOf(w, f.id).length, w.map.sea ? [navyOf(f).auto, shipsOf(w, f.id).length] : 0, autoLeft, home?.alert, eta, come?.units, airSig(w, f, this.ctx)]);
    if (sig === this.cmdSig) return;
    this.cmdSig = sig;
    this.command.innerHTML = '';
    this.command.append(h('div', { class: 'hq-head' },
      h('span', { class: 'hq-title' }, t('hq.supreme')),
      h('span', { class: 'hq-sub' }, t('dir.title'))));
    if (home?.alert) {
      const at = come ? come.at : w.hqPos(this.ctx.playerId);
      this.command.append(h('button', { class: 'hq-row k-defend alert', title: t('hq.goto'), onclick: () => this.ctx.renderer.rig.lookAt(at.x, at.z) },
        h('span', { class: 'hq-kind' }, t('hq.home')), come ? h('span', { class: 'hq-obj' }, t('hq.arrival', { n: come.units, t: fmtTime(eta) })) : null));
    }
    if (forcedRatio !== null) {
      // (the answer to a forced directive: the ratio the operation went with, as a warning and never a refusal)
      const weak = forcedRatio < ARROW6.weakBelow;
      this.command.append(h('div', { class: `hq-row ${weak ? 'k-defend alert' : ''}` }, h('span', { class: 'hq-obj' }, t(weak ? 'hq.forcedWeak' : 'hq.forced', { ratio: forcedRatio < 0.1 ? '< 0.1' : forcedRatio.toFixed(1) }))));
    }
    this.command.append(
      this.directiveRow(w, d),
      h('div', { class: 'order-palette directive-palette', role: 'toolbar', 'aria-label': t('dir.title') },
        ...DIRECTIVES.map((o) => h('button', {
          class: `obtn k-${o.tone} ${armed === o.kind ? 'armed' : ''} ${d.kind === o.kind ? 'active' : ''}`,
          'data-directive': o.kind,
          title: `${t(`dir.${o.kind}`)} — ${t(`dir.tip.${o.kind}`)} (${o.key})`,
          'aria-pressed': String(d.kind === o.kind),
          onclick: () => this.pickDirective(o.kind),
        }, h('span', { class: 'og', 'aria-hidden': 'true' }, o.glyph), h('span', { class: 'on' }, t(`dir.short.${o.kind}`)), h('kbd', {}, o.key)))),
      this.autoRow(w, f),
      h('div', { class: 'order-how' }, armed ? t(`dir.pick.${armed}`) : t('dir.how')),
      this.zones.el,
      this.lines.el,
    );
  }

  private renderBriefing(): void {
    const w = this.ctx.match.world;
    const show = !this.briefingDone && w.time < BRIEFING_S && !this.ctx.spectator;
    this.briefing.style.display = show ? '' : 'none';
    if (!show || this.briefing.childElementCount > 0) return;
    this.briefing.append(
      h('div', { class: 'brief-head' }, h('span', { class: 'stamp' }, t('brief.stamp')), h('b', {}, t('brief.title')),
        h('button', { class: 'btn icon close', 'aria-label': '×', onclick: () => { this.briefingDone = true; this.briefing.style.display = 'none'; } }, '×')),
      // (6.0: one sentence and three short lines, key first; the rest is on the help page)
      h('div', { class: 'brief-body', style: 'white-space:pre-line' }, t('brief.body6')));
  }

  private renderLog(): void {
    const w = this.ctx.match.world;
    const last = w.log[w.log.length - 1];
    const sig = last ? `${w.log.length}|${last.tick}|${last.key}` : '';
    if (sig === this.lastLogSig) return;
    this.lastLogSig = sig;
    const pid = this.ctx.playerId;
    const mine = w.log.filter((l) => (this.ctx.spectator ? l.severity !== 'info' || l.key === 'log.pointTaken' : l.faction === pid)).slice(-6);
    this.log.innerHTML = '';
    for (const l of mine.reverse()) {
      const pos = logPosition(w, l.faction, l.params);
      const item = h('div', {
        class: `ev ${l.severity}`,
        style: pos ? 'cursor:pointer' : '',
        onclick: pos ? () => this.ctx.renderer.rig.lookAt(pos.x, pos.z) : undefined,
      }, h('span', { class: 'ts' }, fmtTime(l.tick / w.tickHz)), ' ', t(l.key, localizeParams(w, l.params)));
      this.log.append(item);
    }
  }
}
