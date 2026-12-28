import type { Terrain } from '../sim/terrain';
import { clearanceM, flownRound } from '../sim/wonder';

/**
 * How high what flies is DRAWN. The camera looks down at about 45 degrees and comes down with the zoom: a bomber 125 m up stands
 * 88 m further up the picture than the ground below it, so from about zoom 1.8 on it is above the upper edge, and from about zoom 6 on
 * above the camera, while the guns under it fire at nothing. So the closer the view, the lower the aircraft are drawn: never more
 * than CEILING of the half picture above the ground looked at, but CLEAR_M at least (which from about zoom 8 on is itself above the edge:
 * there one machine is wider than the picture) and over a wonder, which they climb over in the war too. From afar nothing changes. What is fired at them and what they drop goes
 * through the same function, so it still meets them. Only the picture: the war knows the true height.
 */
export const CEILING = 0.5;
/** They stay this far (m) above the land or the sea below them: over the trees, the houses and the ships. (The tallest towers of a capital reach higher.) */
export const CLEAR_M = 24;
/** Up to this share of the ceiling the height is the true one; above it, it is pressed together (the higher one stays the higher one). */
const TRUE_SHARE = 0.6;
/** How fast the height over a wonder falls off beside it (m per m). */
const WONDER_SLOPE = 0.5;

export class AirHeight {
  private ceiling = Infinity;
  private base = 0;
  private readonly wonder: { readonly y: number; readonly over: (x: number, z: number) => number } | null;

  constructor(private readonly terrain: Pick<Terrain, 'heightAt' | 'surfaceAt' | 'def'>) {
    const f = terrain.def.features?.find((q) => q.kind === 'wonder');
    this.wonder = f && !flownRound(f) ? { y: terrain.heightAt(f.pos.x, f.pos.z), over: (x, z) => clearanceM(f, x, z, WONDER_SLOPE) } : null;
  }

  /** Every frame: half the height of the picture at the target (m), the pitch of the camera, the place it looks at. */
  setView(halfHeight: number, elevationDeg: number, x: number, z: number): void {
    this.ceiling = Math.max(CLEAR_M, (CEILING * halfHeight) / Math.cos((elevationDeg * Math.PI) / 180));
    this.base = this.terrain.surfaceAt(x, z);
  }

  /** The height to draw what is at (x, y, z); near the ground, `y` itself. */
  drawn(x: number, y: number, z: number): number {
    const knee = this.ceiling * TRUE_SHARE;
    const over = y - this.base - knee;
    if (!(over > 0) || this.ceiling === Infinity) return y;
    const room = this.ceiling - knee;
    const low = this.base + knee + room * (1 - Math.exp(-over / room));
    const beside = this.wonder ? this.wonder.y + this.wonder.over(x, z) : -Infinity;
    return Math.min(y, Math.max(low, this.terrain.surfaceAt(x, z) + CLEAR_M, beside));
  }
}
