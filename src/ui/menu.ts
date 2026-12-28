/**
 * 5.1 start screen. The background is the game itself (a live diorama on a fixed generated map,
 * still-first, see menu/backdrop.ts); the foreground is a title lock-up, a narrow menu column
 * and panels (skirmish setup, labs, settings) laid over the same background. Every 5.0 entry
 * is kept: quick battle (Start), custom battle (Skirmish setup), spectate, settings, language,
 * version and update notice; labs and Quit (desktop app) are new.
 */
import type { GameData } from '../data/types';
import type { MatchConfig } from '../sim/types';
import { h, setText } from './dom';
import { lang, onLangChange, setLang } from './i18n';
import { settingsFields } from './pause';
import { prefersReducedMotion } from './settings';
import { updateWidgets } from './update';
import { shellBridge } from '../update/shell';
import { ATTRACT } from './menu/attract';
import { Backdrop } from './menu/backdrop';
import { menuItems, type MenuItemId, type MenuPanelId } from './menu/items';
import { labHref, labsPanel } from './menu/labs';
import { sheetFrame, titleLockup } from './menu/lockup';
import { MapPreview } from './menu/mapPreview';
import { MenuNav } from './menu/nav';
import { setupSheet, type SetupActions } from './menu/setupPanel';
import { loadState, quickConfig, saveState, spectateConfig, toConfig, type SetupState } from './menu/setupState';
import { MenuSound } from './menu/sound';
import { mt } from './menu/text';
import './menu/menu.css';
import './menu/menuPanels.css';

/** The intro reveal runs once; later re-renders (language, panels) must not replay it. */
const INTRO_MS = 1400;

interface MenuParts {
  readonly el: HTMLElement;
  readonly lockHost: HTMLElement;
  readonly panel: HTMLElement;
  readonly keys: HTMLElement;
  readonly langBtn: HTMLButtonElement;
}

function buildShell(backdrop: Backdrop, nav: MenuNav, upd: ReturnType<typeof updateWidgets>, toggleLang: () => void): MenuParts {
  const lockHost = h('div', { class: 'mn-lock-host' });
  const panel = h('section', { class: 'mn-panel', 'aria-live': 'polite' });
  const keys = h('span', { class: 'mn-keys' });
  const langBtn = h('button', { class: 'mn-lang', onclick: toggleLang });
  const el = h('div', { class: `mn-screen intro ${prefersReducedMotion() ? 'still' : ''}` },
    backdrop.el,
    h('div', { class: 'mn-grade' }), h('div', { class: 'mn-vignette' }), h('div', { class: 'mn-grain' }),
    sheetFrame(),
    h('div', { class: 'mn-ui' },
      h('div', { class: 'mn-left' }, lockHost, nav.el),
      panel,
      upd.notice,
      h('footer', { class: 'mn-foot' },
        h('span', { class: 'mn-live' }, h('span', { class: 'mn-rec' }), backdrop.caption),
        keys, upd.version, langBtn)));
  return { el, lockHost, panel, keys, langBtn };
}

/** One start screen: owns its backdrop, panels, sound hooks and listeners until disposed. */
class StartScreen {
  private state: SetupState = loadState();
  private open: MenuPanelId | null = null;
  private readonly sound = new MenuSound();
  private readonly preview = new MapPreview();
  private readonly upd = updateWidgets();
  private readonly backdrop: Backdrop;
  private readonly nav: MenuNav;
  private readonly parts: MenuParts;
  private readonly offLang: () => void;
  private readonly timers: number[] = [];
  private readonly onKey = (e: KeyboardEvent): void => this.key(e);

  constructor(root: HTMLElement, data: GameData, private readonly onStart: (cfg: MatchConfig) => void) {
    this.backdrop = new Backdrop(data, (live) => this.parts.el.classList.toggle('live', live));
    const items = menuItems({ desktop: shellBridge() !== null, dev: import.meta.env.DEV || new URLSearchParams(location.search).has('dev') });
    this.nav = new MenuNav(items, { act: (id) => this.act(id), hover: () => this.sound.hover() });
    this.parts = buildShell(this.backdrop, this.nav, this.upd, () => this.toggleLang());
    root.append(this.parts.el);
    this.backdrop.mount();
    window.addEventListener('keydown', this.onKey);
    this.relabel();
    this.offLang = onLangChange(() => this.relabel());
    this.timers.push(
      window.setTimeout(() => this.nav.focusActive(), prefersReducedMotion() ? 0 : 500),
      window.setTimeout(() => this.parts.el.classList.remove('intro'), INTRO_MS));
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKey);
    for (const t of this.timers) clearTimeout(t);
    this.offLang();
    this.upd.dispose();
    this.sound.dispose();
    this.preview.dispose();
    this.backdrop.dispose();
    this.parts.el.remove();
  }

  private toggleLang(): void {
    setLang(lang() === 'zh' ? 'en' : 'zh');
  }

  private start(cfg: MatchConfig): void {
    saveState(this.state);
    this.onStart(cfg);
  }

  private act(id: MenuItemId): void {
    switch (id) {
      case 'start': this.start(quickConfig(this.state)); return;
      case 'spectate': this.start(spectateConfig(this.state)); return;
      case 'setup': case 'labs': case 'settings': this.openPanel(this.open === id ? null : id); return;
      case 'language': this.toggleLang(); return;
      case 'quit': shellBridge()?.quit(); return;
    }
  }

  private openPanel(p: MenuPanelId | null): void {
    this.open = p;
    this.parts.el.dataset.panel = p ?? '';
    this.parts.el.classList.toggle('panel-open', p !== null);
    this.backdrop.setCovered(p === 'setup' || p === 'settings');
    this.renderPanel();
    this.nav.render(this.open);
    if (p) (this.parts.panel.querySelector('.mn-panel-body button, .mn-panel-body input') as HTMLElement | null)?.focus({ preventScroll: true });
    else this.nav.focusActive();
  }

  private setupActions(): SetupActions {
    return {
      get: () => this.state,
      set: (s, rerender = true) => { this.state = s; saveState(s); if (rerender) this.rerenderSetup(); },
      start: () => this.start(toConfig(this.state)),
      back: () => this.openPanel(null),
    };
  }

  /** Re-render after a setup change, keeping the focus on the option that was pressed. */
  private rerenderSetup(): void {
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.v;
    this.renderPanel();
    if (focused) (this.parts.panel.querySelector(`.btn.seg[data-v="${CSS.escape(focused)}"]`) as HTMLElement | null)?.focus({ preventScroll: true });
  }

  private panelBody(p: MenuPanelId): HTMLElement {
    if (p === 'setup') return setupSheet(this.setupActions(), this.preview);
    if (p === 'labs') return labsPanel((e) => location.assign(labHref(e)));
    return h('div', { class: 'mn-settings' }, settingsFields(() => this.relabel()));
  }

  private renderPanel(): void {
    const p = this.open;
    this.parts.panel.replaceChildren();
    if (!p) return;
    const titleKey = p === 'setup' ? 'mn.setupTitle' : p === 'labs' ? 'mn.labsTitle' : 'mn.settingsTitle';
    const kicker = p === 'setup' ? mt('mn.setupKicker') : p === 'labs' ? mt('mn.labsKicker') : '';
    this.parts.panel.append(
      h('div', { class: 'mn-panel-head' },
        h('div', {}, h('div', { class: 'mn-panel-k' }, kicker), h('h2', { class: 'mn-panel-t' }, mt(titleKey))),
        h('button', { class: 'mn-close', 'aria-label': mt('mn.back'), title: 'Esc', onclick: () => this.openPanel(null) }, '×')),
      h('div', { class: 'mn-panel-body' }, this.panelBody(p)));
    this.preview.relabel();
  }

  private relabel(): void {
    const parts = this.parts;
    parts.lockHost.replaceChildren(titleLockup(ATTRACT.seed));
    setText(parts.keys, mt('mn.keys'));
    setText(parts.langBtn, lang() === 'zh' ? 'EN' : '中文');
    parts.langBtn.setAttribute('aria-label', mt('set.lang'));
    this.upd.relabel();
    this.backdrop.relabel();
    this.nav.render(this.open);
    this.renderPanel();
  }

  private key(e: KeyboardEvent): void {
    if (e.key === 'Escape' && this.open) {
      e.preventDefault();
      this.openPanel(null);
      return;
    }
    if (this.open && this.parts.panel.contains(e.target as Node)) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === 'INPUT' || tag === 'SELECT') return;
    if (this.nav.key(e, this.open)) e.preventDefault();
  }
}

/** Shows the start screen; returns its close function (main.ts calls it before a match starts). */
export function showTitle(root: HTMLElement, data: GameData, onStart: (cfg: MatchConfig) => void): () => void {
  const screen = new StartScreen(root, data, onStart);
  return () => screen.dispose();
}
