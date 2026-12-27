/**
 * Bus levels of the mix (linear gain on top of the squared volume sliders). Measured with
 * `scripts/audio-render.mjs` (`mix-*`) at the default sliders: a battle in view about -16 LUFS, quiet
 * country about -42, music about -38 in quiet hours and 8 dB less under heavy fire. Until 6.2 the
 * battle ran at -10 LUFS, flat against the limiter, and the music at -49, under the wind.
 */
export const LEVELS = {
  /** Music; the battle ducks it (mixer.musicDuckGain). */
  music: 1.4,
  /** One-shot effects (shots, bursts): a single gun must have room above the din. */
  sfx: 0.22,
  /** Looped layers (engines, ambience, distant beds), on top of `sfx`. */
  loops: 2,
  ui: 0.6,
  /** A report's tail after its body: relative level and fade constant (s), so shots stay separate. */
  tail: 0.3,
  tailFadeS: 0.25,
  /** Music while the pause menu is open. */
  pausedMusic: 0.5,
} as const;
