import { GroupsPanel } from './groupsPanel';
import type { GameContext } from './context';
import { EconomyPanel } from './economy';
import { EngineeringPanel } from './engineering';
import { DrawTools } from './drawTools';
import { h } from './dom';
import { onLangChange, t } from './i18n';
import { MinimapPanel } from './minimap';
import { ProductionBar } from './production';
import { DIRECTIVE_TONE, HqPanel } from './hqPanel';
import { SelectionPanel } from './selection';
import { PactPanel } from './pactPanel';
import { TopBar } from './topbar';
import { TownPanel } from './town';
import { UpgradesPanel } from './upgrades';
import { BattleReportPanel } from './battleReport';
import { settings } from './settings';
import { WirePanel } from './wirePanel';

/** Assembles the layered war-room HUD over the canvas and refreshes it at ~5 Hz. */
export class Hud {
  readonly root: HTMLElement;
  readonly top: TopBar;
  /** The supreme-HQ card and the briefing (the groups list is mounted under it). */
  readonly hq: HqPanel;
  readonly production: ProductionBar;
  readonly selection: SelectionPanel;
  readonly minimap: MinimapPanel;
  readonly economy: EconomyPanel;
  readonly engineering: EngineeringPanel;
  /** 6.0 drawn orders: defence lines and attack arrows (toolbar strip + panel). */
  readonly draw: DrawTools;
  readonly groups: GroupsPanel;
  /** 2.2 town panel (stock, queue, economic buildings) for the place clicked on the map. */
  readonly town: TownPanel;
  /** 3.0 unit upgrades (research at the capital). */
  readonly upgrades: UpgradesPanel;
  /** 6.0 live battle report (top-bar key or J). */
  readonly report: BattleReportPanel;
  /** 6.0 pacts in wars of three and four sides. */
  readonly pacts: PactPanel;
  /** The wire on the right: the HQ's event log and the telegrams of the troops. */
  readonly wire: WirePanel;
  private readonly toasts: HTMLElement;
  private readonly modeHint: HTMLElement;
  private readonly help: HTMLElement;
  private readonly hiddenHint: HTMLElement;
  private readonly pausedBadge: HTMLElement;
  private readonly offLang: () => void;

  constructor(parent: HTMLElement, private readonly ctx: GameContext) {
    this.engineering = new EngineeringPanel(ctx);
    this.draw = new DrawTools(ctx);
    this.groups = new GroupsPanel(ctx);
    this.draw.onEngineerTool = (tool) => this.engineering.pickTool(tool);
    this.economy = new EconomyPanel(ctx, () => this.engineering.toggle());
    this.town = new TownPanel(ctx);
    this.upgrades = new UpgradesPanel(ctx);
    this.report = new BattleReportPanel(ctx);
    this.pacts = new PactPanel(ctx);
    this.wire = new WirePanel(ctx);
    this.help = h('div', { class: 'help panel paper-stack' });
    this.help.style.display = 'none';
    this.top = new TopBar(ctx, () => this.economy.toggle(), () => this.toggleHelp(), () => this.report.toggle());
    this.hq = new HqPanel(ctx);
    this.production = new ProductionBar(ctx);
    this.selection = new SelectionPanel(ctx);
    this.minimap = new MinimapPanel(ctx);
    this.toasts = h('div', { class: 'toasts' });
    this.modeHint = h('div', { class: 'mode-hint' });
    this.hiddenHint = h('div', { class: 'hidden-hint' }, t('hud.hideHint'));
    this.pausedBadge = h('div', { class: 'paused-badge' }, t('hud.paused'));
    this.root = h('div', { class: 'hud' },
      this.wire.el, this.top.el, this.pacts.el, this.pacts.slip, this.hq.el, this.selection.el, this.economy.el, this.engineering.el, this.town.el, this.upgrades.el, this.upgrades.button, this.report.el, this.draw.el, this.draw.panel, this.help,
      h('div', { class: 'bottom-row' }, this.production.el, this.minimap.el),
      this.toasts, this.modeHint, this.pausedBadge, this.production.tip, this.hq.briefing);
    // The groups panel stands in the left column, so the middle of the map stays free.
    this.hq.mount(this.groups.el);
    parent.append(this.root, this.hiddenHint);
    this.offLang = onLangChange(() => this.relabel());
    ctx.renderer.orderLines.zoneLabel = (_fid, z) => t('zone.mapLabel', { n: z.id + 1 });
    // Panel heights are followed by a ResizeObserver instead of reading offsetHeight in every
    // 5 Hz refresh (each read forced a full layout right after the panels' DOM writes).
    if (typeof ResizeObserver !== 'undefined') {
      this.sizeObserver = new ResizeObserver(() => this.syncStackHeights());
      this.sizeObserver.observe(this.minimap.el);
      this.sizeObserver.observe(this.production.el);
      this.sizeObserver.observe(this.root);
      this.sizeObserver.observe(this.selection.el);
      this.sizeObserver.observe(this.draw.panel);
    }
    this.refresh();
  }

  private readonly sizeObserver: ResizeObserver | null = null;

  /** Keep the selection dossier clear of the minimap stack, the wire clear of the dossier and the orders column clear of the production bar. */
  private syncStackHeights(): void {
    const miniH = `${Math.ceil(this.minimap.el.offsetHeight)}px`;
    if (this.root.style.getPropertyValue('--mini-h') !== miniH) this.root.style.setProperty('--mini-h', miniH);
    const botH = `${Math.ceil(this.production.el.offsetHeight)}px`;
    if (this.root.style.getPropertyValue('--bottom-h') !== botH) this.root.style.setProperty('--bottom-h', botH);
    const dossier = Math.max(this.selection.el.offsetHeight, this.draw.panel.offsetHeight);
    const dosH = `${Math.ceil(dossier)}px`;
    if (this.root.style.getPropertyValue('--dossier-h') !== dosH) this.root.style.setProperty('--dossier-h', dosH);
    // (a dossier that leaves no room under it: the wire stands beside it)
    this.wire.el.classList.toggle('beside', dossier > 0 && this.root.offsetHeight - this.minimap.el.offsetHeight - dossier < 300 * settings().uiScale + 26);
  }

  private toggleHelp(): void {
    this.help.textContent = `${t('help.body')}\n${t('draw.help')}`;
    this.help.style.display = this.help.style.display === 'none' ? '' : 'none';
  }

  private relabel(): void {
    this.top.relabel();
    this.hq.relabel();
    this.production.relabel();
    this.selection.relabel();
    this.minimap.relabel();
    this.economy.relabel();
    this.engineering.relabel();
    this.draw.relabel();
    this.town.relabel();
    this.upgrades.relabel();
    this.report.relabel();
    this.wire.relabel();
    this.hiddenHint.textContent = t('hud.hideHint');
    this.pausedBadge.textContent = t('hud.paused');
    if (this.help.style.display !== 'none') this.help.textContent = `${t('help.body')}\n${t('draw.help')}`;
    this.refresh();
  }

  toast(text: string, severity: 'info' | 'warn' | 'alert' = 'info'): void {
    const el = h('div', { class: `toast ${severity}` }, text);
    this.toasts.append(el);
    setTimeout(() => el.classList.add('out'), 2200);
    setTimeout(() => el.remove(), 2600);
    while (this.toasts.childElementCount > 4) this.toasts.firstElementChild?.remove();
  }

  refresh(): void {
    this.root.style.display = this.ctx.hudHidden ? 'none' : '';
    this.hiddenHint.style.display = this.ctx.hudHidden ? '' : 'none';
    // The pause menu carries its own stamp; only show the HUD badge for a plain (Space) pause.
    this.pausedBadge.style.display = this.ctx.paused && !document.querySelector('.pause-menu, .pause') ? '' : 'none';
    this.top.refresh();
    this.pacts.refresh();
    this.wire.refresh();
    this.hq.refresh();
    this.production.refresh();
    this.selection.refresh();
    this.minimap.refresh();
    this.economy.refresh();
    this.engineering.refresh();
    this.draw.refresh();
    this.groups.refresh();
    this.town.refresh();
    // (the briefing slip makes room for what he has opened)
    this.hq.briefing.style.visibility = this.production.popOpen || this.town.open ? 'hidden' : '';
    this.upgrades.refresh();
    this.report.refresh();
    this.top.setReportOpen(this.report.isOpen);
    // Without ResizeObserver, measure here (forces a synchronous layout after the DOM writes).
    if (!this.sizeObserver) this.syncStackHeights();
    const m = this.ctx.mode;
    const hint = m.kind === 'groupTask' ? t('group.pick') : m.kind === 'attackMove' ? t('cmd.pickAttack') : m.kind === 'landing' ? t('cmd.pickLand') : m.kind === 'engineer' ? this.engineering.modeHint() : m.kind === 'draw' ? this.draw.modeHint() : m.kind === 'air' ? t(`air.pick.${m.plane}`) : this.hq.modeHint();
    if (this.modeHint.textContent !== hint) this.modeHint.textContent = hint;
    this.modeHint.style.display = hint ? '' : 'none';
    this.modeHint.className = `mode-hint ${m.kind === 'directive' ? `order k-${DIRECTIVE_TONE[m.directive]}` : ''}`;
  }

  dispose(): void {
    this.sizeObserver?.disconnect();
    this.offLang();
    this.hq.dispose();
    this.economy.dispose();
    this.engineering.dispose();
    this.draw.dispose();
    this.groups.dispose();
    this.town.dispose();
    this.upgrades.dispose();
    this.report.dispose();
    this.pacts.dispose();
    this.ctx.renderer.orderLines.zoneLabel = null;
    this.root.remove();
    this.hiddenHint.remove();
  }
}
