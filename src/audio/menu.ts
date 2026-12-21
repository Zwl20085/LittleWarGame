/**
 * Start-screen theme arc (pure): the title score breathes from calm to a stirring climax and
 * back over MENU_PERIOD seconds, so an idle start screen never sits on one loop.
 */

export const MENU_PERIOD = 100;
const LOW = 0.08;
const HIGH = 0.62;

/** Score intensity (0–1) at `t` seconds since the menu theme started. */
export function menuIntensity(t: number): number {
  const u = (Math.max(0, t) % MENU_PERIOD) / MENU_PERIOD;
  return LOW + (HIGH - LOW) * 0.5 * (1 - Math.cos(2 * Math.PI * u));
}
