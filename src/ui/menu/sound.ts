/**
 * Start-screen sound. The title theme comes from src/audio (`playMenuTheme`, safe before the
 * first gesture: the engine starts it on unlock) and fades out when the screen closes (a match
 * starts). Button clicks are already voiced by the audio engine's own document listener. A hover
 * cue is called only if src/audio exports one (none today), and only after a user gesture.
 */
import * as audioModule from '../../audio';

type Fn = () => void;

/** Optional hover cue export names on src/audio (first match wins). */
export const HOVER_HOOKS: readonly string[] = ['playUiHover', 'uiHover'];
/** Theme fade when the start screen closes (s). */
const THEME_FADE_S = 1.2;

/** First exported function among `names` on a module namespace, or null. */
export function pickHook(mod: Readonly<Record<string, unknown>>, names: readonly string[]): Fn | null {
  for (const n of names) {
    const f = mod[n];
    if (typeof f === 'function') return f as Fn;
  }
  return null;
}

export class MenuSound {
  private readonly hoverFn = pickHook(audioModule as unknown as Record<string, unknown>, HOVER_HOOKS);
  private gestured = false;
  private readonly onGesture = (): void => {
    this.gestured = true;
    window.removeEventListener('pointerdown', this.onGesture, true);
    window.removeEventListener('keydown', this.onGesture, true);
  };

  constructor() {
    window.addEventListener('pointerdown', this.onGesture, true);
    window.addEventListener('keydown', this.onGesture, true);
    try {
      audioModule.playMenuTheme();
    } catch (err: unknown) {
      console.warn('Menu theme failed to start', err);
    }
  }

  hover(): void {
    if (!this.gestured || !this.hoverFn) return;
    try {
      this.hoverFn();
    } catch (err: unknown) {
      console.warn('Menu hover cue failed', err);
    }
  }

  dispose(): void {
    window.removeEventListener('pointerdown', this.onGesture, true);
    window.removeEventListener('keydown', this.onGesture, true);
    try {
      audioModule.stopMenuTheme(THEME_FADE_S);
    } catch (err: unknown) {
      console.warn('Menu theme failed to stop', err);
    }
  }
}
