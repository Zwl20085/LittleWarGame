/**
 * Start-screen typography and map-table dressing: the title lock-up (system font stacks only,
 * stencil cut done in CSS), a strip of unit counters from the game's own NATO icon set, and the
 * survey-sheet frame with grid letters along its margins.
 */
import { h } from '../dom';
import { lang } from '../i18n';
import { natoSymbol } from '../icons';
import { mt } from './text';

/** Counters shown under the title (one per arm, read left to right like an order of battle). */
const STRIP: readonly string[] = ['infantry', 'mg', 'at_gun', 'medium_tank', 'howitzer', 'recon', 'engineer', 'supply_truck'];
const GRID_COLS = 'ABCDEFGHJK';
const GRID_ROWS = 6;

export function titleLockup(sheet: number): HTMLElement {
  const zh = lang() === 'zh';
  return h('header', { class: `mn-lockup ${zh ? 'zh' : 'en'}` },
    h('div', { class: 'mn-kicker' }, mt('mn.kicker', { n: String(sheet).padStart(3, '0') })),
    h('h1', { class: 'mn-title', 'data-text': mt('mn.name') }, mt('mn.name')),
    h('div', { class: 'mn-sub' },
      h('span', { class: 'mn-alt' }, mt('mn.nameAlt')),
      h('span', { class: 'mn-rule' }),
      h('span', { class: 'mn-tag' }, mt('mn.tagline'))),
    counterStrip());
}

export function counterStrip(): HTMLElement {
  return h('div', { class: 'mn-counters', 'aria-hidden': 'true' },
    ...STRIP.map((id, i) => {
      const c = h('span', { class: 'mn-counter', style: `--i:${i}` });
      c.append(natoSymbol(id));
      return c;
    }));
}

/** Thin sheet frame with grid references (pure decoration). */
export function sheetFrame(): HTMLElement {
  const cols = [...GRID_COLS].map((ch, i) => h('span', { style: `left:${((i + 0.5) / GRID_COLS.length) * 100}%` }, ch));
  const rows = Array.from({ length: GRID_ROWS }, (_, i) => h('span', { style: `top:${((i + 0.5) / GRID_ROWS) * 100}%` }, String(i + 1)));
  return h('div', { class: 'mn-frame', 'aria-hidden': 'true' },
    h('div', { class: 'mn-grid top' }, ...cols),
    h('div', { class: 'mn-grid bottom' }, ...cols.map((c) => c.cloneNode(true) as HTMLElement)),
    h('div', { class: 'mn-grid left' }, ...rows),
    h('div', { class: 'mn-grid right' }, ...rows.map((r) => r.cloneNode(true) as HTMLElement)),
    h('span', { class: 'mn-corner tl' }), h('span', { class: 'mn-corner tr' }),
    h('span', { class: 'mn-corner bl' }), h('span', { class: 'mn-corner br' }));
}

/** Small glyph for a menu entry (empty span when the entry has none, to keep the column aligned). */
export function entryGlyph(unitId: string): HTMLElement {
  const g = h('span', { class: 'mn-glyph', 'aria-hidden': 'true' });
  if (unitId) g.append(natoSymbol(unitId));
  return g;
}
