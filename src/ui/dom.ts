type Child = Node | string | null | undefined | false;

/** Tiny hyperscript helper. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | boolean | ((e: Event) => void) | undefined> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, '').toLowerCase(), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'style') el.setAttribute('style', String(v));
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

type Attrs = Parameters<typeof h>[1];

/** A button that is on or off (`on`: its look, and what a screen reader is told). `attrs.class` stands in for `btn`. */
export const toggle = (on: boolean, label: Child | readonly Child[], onclick: (e: Event) => void, attrs: Attrs = {}): HTMLButtonElement =>
  h('button', { ...attrs, class: `${attrs.class ?? 'btn'} ${on ? 'on' : ''}`, 'aria-pressed': String(on), onclick }, ...(Array.isArray(label) ? (label as readonly Child[]) : [label as Child]));
/** The same for one that stays and changes. */
export function setOn(el: HTMLElement, on: boolean): void {
  if (el.getAttribute('aria-pressed') === String(on)) return; // (some are asked every frame)
  el.classList.toggle('on', on);
  el.setAttribute('aria-pressed', String(on));
}

/** A line of a card: a name and what it is (`cls`: of the value). */
export const kv = (label: string, value: Child | readonly Child[], cls = ''): HTMLElement =>
  h('div', { class: 'kv' }, h('span', {}, label), h('b', { class: cls }, ...(Array.isArray(value) ? (value as readonly Child[]) : [value as Child])));

/** A price. */
export const price = (p: number, m: number): string => `${p}P · ${m}M`;

/**
 * Holds DOM rebuilds of a panel while a pointer is pressed inside it. A `click` needs the same
 * element under the pointer at press and release: a panel that re-renders (5 Hz HUD refresh, its
 * signature changed) between pointerdown and pointerup replaces that element and the browser drops
 * the click — the 2.1 "assigning commands by click sometimes does not work" bug. Release is caught
 * on the window in the capture phase, before `click` fires, and the deferred render runs on the
 * next refresh, after the click has been handled.
 */
export class PressGuard {
  private down = false;
  private readonly press = (): void => {
    this.down = true;
    // Only while pressed: a listener left on the window would keep the panel, and the whole match behind it, in memory.
    window.addEventListener('pointerup', this.release, true);
    window.addEventListener('pointercancel', this.release, true);
    window.addEventListener('blur', this.release);
  };
  private readonly release = (): void => {
    this.down = false;
    window.removeEventListener('pointerup', this.release, true);
    window.removeEventListener('pointercancel', this.release, true);
    window.removeEventListener('blur', this.release);
  };

  constructor(private readonly el: HTMLElement) {
    el.addEventListener('pointerdown', this.press, true);
  }

  /** A pointer is down inside the panel: do not replace its elements now. */
  get held(): boolean {
    return this.down;
  }

  dispose(): void {
    this.el.removeEventListener('pointerdown', this.press, true);
    this.release();
  }
}

/** Replace children only when content key changed (avoids layout thrash on refresh). */
export function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

export function fmtTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
