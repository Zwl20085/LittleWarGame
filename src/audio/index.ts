/** The game's sound: recorded effects and music on Web Audio (engine.ts has the entry points). */
import { audio } from './engine';

export { audio, AudioSession, type SessionOptions } from './engine';

/** Start-screen music; safe before the first user gesture. */
export function playMenuTheme(): void {
  audio.playMenuTheme();
}

/** Fade the start-screen music out. */
export function stopMenuTheme(): void {
  audio.stopMenuTheme();
}
