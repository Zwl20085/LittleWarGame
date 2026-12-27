import { afterEach, describe, expect, it, vi } from 'vitest';
import { PressGuard } from '../src/ui/dom';

afterEach(() => { vi.unstubAllGlobals(); });

/** An EventTarget that counts what is listening on it. */
class Counted extends EventTarget {
  readonly on = new Set<unknown>();
  override addEventListener(type: string, f: EventListener): void { this.on.add(f); super.addEventListener(type, f); }
  override removeEventListener(type: string, f: EventListener): void { this.on.delete(f); super.removeEventListener(type, f); }
}

describe('the press guard of a panel', () => {
  it('holds the panel while pressed, and leaves nothing on the window after it (6.2: every match played stayed in memory)', () => {
    const win = new Counted();
    vi.stubGlobal('window', win);
    const el = new Counted();
    const guard = new PressGuard(el as unknown as HTMLElement);
    expect(win.on.size).toBe(0);
    el.dispatchEvent(new Event('pointerdown'));
    expect(guard.held).toBe(true);
    win.dispatchEvent(new Event('pointerup'));
    expect(guard.held).toBe(false);
    expect(win.on.size).toBe(0);
    el.dispatchEvent(new Event('pointerdown'));
    guard.dispose();
    expect(win.on.size + el.on.size).toBe(0);
  });
});
