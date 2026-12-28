/**
 * How high what flies is DRAWN. The camera looks down at about 45 degrees and comes down with the zoom: a bomber 125 m up stands
 * 88 m further up the picture than the ground below it, so from about zoom 1.8 on it is above the upper edge, and from about zoom 6 on
 * above the camera, while the guns under it fire at nothing. So the closer the view, the lower the aircraft are drawn: never more
 * than CEILING of the half picture above the ground looked at. From afar nothing changes. What is fired at them and what they drop goes
 * through the same function, so it still meets them. Only the picture: the war knows the true height.
 */
export const CEILING = 0.5;
/** They stay this far (m) above the ground below them: over the trees and roofs. */
export const CLEAR_M = 24;
/** Up to this share of the ceiling the height is the true one; above it, it is pressed together (the higher one stays the higher one). */
const TRUE_SHARE = 0.6;

export class AirHeight {
  private ceiling = Infinity;
  private base = 0;

  /** Every frame: half the height of the picture at the target (m), the pitch of the camera, the height of the ground it looks at. */
  setView(halfHeight: number, elevationDeg: number, targetY: number): void {
    this.ceiling = Math.max(CLEAR_M, (CEILING * halfHeight) / Math.cos((elevationDeg * Math.PI) / 180));
    this.base = targetY;
  }

  /** The height to draw what is at `y` over ground of height `ground`; near the ground, `y` itself. */
  drawn(y: number, ground: number): number {
    const knee = this.ceiling * TRUE_SHARE;
    const over = y - this.base - knee;
    if (!(over > 0) || this.ceiling === Infinity) return y;
    const room = this.ceiling - knee;
    return Math.min(y, Math.max(this.base + knee + room * (1 - Math.exp(-over / room)), ground + CLEAR_M));
  }
}
