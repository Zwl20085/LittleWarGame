/** Bus levels of the mix (linear gain on top of the squared volume sliders). */
export const LEVELS = {
  /**
   * The score sits well under the battle: with the slider default 0.3 (settings.ts, squared) the
   * default music is 17.8 dB lower than in 5.1.0 (0.9 at 0.55) and 8 dB lower than the first 5.1.1 cut.
   */
  music: 0.39,
  /**
   * One-shot effects (shots, bursts). Lower than 5.1.0's 0.7 because every shot now has its own voice at
   * two to four times the gain; the room keeps the reports from flattening in the limiter.
   */
  sfx: 0.5,
  /** Looped layers (engines, ambience, distant beds), on top of `sfx`: their level is as in 5.1.0 (0.7 / 0.5). */
  loops: 1.4,
  ui: 0.9,
  /** A report's tail after its body: relative level and fade constant (s), so shots stay separate. */
  tail: 0.3,
  tailFadeS: 0.25,
  /** Music while the pause menu is open. */
  pausedMusic: 0.35,
} as const;
