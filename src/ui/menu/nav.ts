/**
 * The start screen's main column: large entries with index, counter glyph, label (and in
 * Chinese a small English caption), and a description revealed on hover/focus. Arrow keys move
 * the focus; Enter/Space activate (native buttons); Right opens an entry's panel.
 */
import { h } from '../dom';
import { lang } from '../i18n';
import type { MenuItemDef, MenuItemId, MenuPanelId } from './items';
import { entryGlyph } from './lockup';
import { MENU_EN, mt } from './text';

export interface NavHooks {
  readonly act: (id: MenuItemId) => void;
  readonly hover: () => void;
}

export class MenuNav {
  readonly el: HTMLElement;
  private active = 0;

  constructor(private readonly items: readonly MenuItemDef[], private readonly hooks: NavHooks) {
    this.el = h('nav', { class: 'mn-menu', 'aria-label': 'Main menu' });
  }

  render(open: MenuPanelId | null): void {
    this.el.replaceChildren(...this.items.map((it, i) => this.entry(it, i, open)));
  }

  buttons(): HTMLButtonElement[] {
    return [...this.el.querySelectorAll<HTMLButtonElement>('.mn-item')];
  }

  focusActive(): void {
    this.buttons()[this.active]?.focus({ preventScroll: true });
  }

  /** Arrow-key handling for the column; returns true when the key was used. */
  key(e: KeyboardEvent, open: MenuPanelId | null): boolean {
    const bs = this.buttons();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      this.active = (this.active + (e.key === 'ArrowDown' ? 1 : bs.length - 1)) % bs.length;
      bs[this.active]?.focus();
      this.hooks.hover();
      return true;
    }
    const it = this.items[this.active];
    if (e.key === 'ArrowRight' && it?.panel && open !== it.panel) {
      this.hooks.act(it.id);
      return true;
    }
    return false;
  }

  private entry(it: MenuItemDef, i: number, open: MenuPanelId | null): HTMLButtonElement {
    const zhCaption = lang() === 'zh' && it.id !== 'language' ? h('span', { class: 'mn-cap' }, MENU_EN[`mn.${it.id}`] ?? '') : null;
    const select = (): void => {
      if (this.active !== i) this.hooks.hover();
      this.active = i;
    };
    return h('button', {
      class: `mn-item ${it.panel && open === it.panel ? 'open' : ''} ${it.id === 'start' ? 'primary' : ''}`,
      style: `--i:${i}`, 'data-item': it.id,
      'aria-expanded': it.panel ? String(open === it.panel) : undefined,
      onclick: () => this.hooks.act(it.id), onfocus: select, onmouseenter: select,
    },
    h('span', { class: 'mn-idx' }, String(i + 1).padStart(2, '0')),
    entryGlyph(it.glyph),
    h('span', { class: 'mn-label' }, mt(`mn.${it.id}`), zhCaption),
    h('span', { class: 'mn-desc' }, mt(`mn.${it.id}Desc`)));
  }
}
