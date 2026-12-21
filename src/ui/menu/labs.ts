/**
 * Labs panel: the developer scenes that are otherwise reached only by URL parameters
 * (main.ts: `?lab=fx`, `?lab=units`, `?quick`, `?stats`). Each entry reloads the page into it.
 */
import { h } from '../dom';
import { mt } from './text';

export interface LabEntry {
  readonly id: 'fx' | 'units' | 'quick' | 'stats';
  /** Query string the entry loads (main.ts reads it at boot). */
  readonly search: string;
}

export const LAB_ENTRIES: readonly LabEntry[] = [
  { id: 'fx', search: '?lab=fx' },
  { id: 'units', search: '?lab=units' },
  { id: 'quick', search: '?quick&map=gen' },
  { id: 'stats', search: '?quick&map=gen&stats' },
];

/** URL of a lab on the current page (keeps the path, so it works under file/app protocols too). */
export function labHref(entry: LabEntry, loc: Pick<Location, 'pathname'> = location): string {
  return `${loc.pathname}${entry.search}`;
}

export function labsPanel(onPick: (e: LabEntry) => void): HTMLElement {
  const rows = LAB_ENTRIES.map((e) => h('button', { class: 'mn-lab', 'data-lab': e.id, onclick: () => onPick(e) },
    h('span', { class: 'mn-lab-k' }, mt(`mn.lab.${e.id}`)),
    h('span', { class: 'mn-lab-d' }, mt(`mn.lab.${e.id}Desc`))));
  return h('div', { class: 'mn-labs' }, ...rows, h('p', { class: 'mn-note' }, mt('mn.lab.cli')));
}
