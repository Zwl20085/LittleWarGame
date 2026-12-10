import { DEFAULT_SCALE, LONG_LIFE_S, type Recipe } from './recipeTypes';

/**
 * Coverage budget of lasting battle smoke in the view (5.0 battle-smoke pass): every event with
 * long-lived stages (impact settle / linger, building dust, collapse, haze) asks before it adds
 * them. Its cost is the screen area x opacity its lasting puffs will hold (a fraction of the
 * frame); the budget keeps the sum of the costs still alive in the view under a cap, so a heavy
 * barrage keeps its flashes, plumes and short dust but stops burying the town in lasting smoke.
 * Out-of-view events are always admitted and not counted. Pure bookkeeping, no allocation.
 */
export class CoverageBudget {
  private readonly cost: Float32Array;
  private readonly until: Float32Array;
  private n = 0;
  private cx = 0;
  private cz = 0;
  private ext = 0;
  ppm = 1;
  screenArea = 1;

  /** `cap`: summed frame fraction x opacity allowed alive at once in the view. */
  constructor(public cap: number, slots = 1024) {
    this.cost = new Float32Array(slots);
    this.until = new Float32Array(slots);
  }

  /** The view: centre and half extent on the ground (m), px per metre, frame area (px²). */
  setView(cx: number, cz: number, ext: number, ppm: number, screenArea: number): void {
    this.cx = cx; this.cz = cz; this.ext = ext; this.ppm = ppm; this.screenArea = Math.max(1, screenArea);
  }

  /** Sum of the live costs in the view at `now` (drops the expired ones). */
  load(now: number): number {
    let s = 0;
    let w = 0;
    for (let i = 0; i < this.n; i++) {
      if (this.until[i] <= now) continue;
      this.cost[w] = this.cost[i];
      this.until[w] = this.until[i];
      s += this.cost[w];
      w++;
    }
    this.n = w;
    return s;
  }

  /** May an event at (x, z) add lasting smoke of `cost` until `until`? Counts it if admitted in view. */
  admit(now: number, x: number, z: number, cost: number, until: number): boolean {
    if (Math.abs(x - this.cx) > this.ext || Math.abs(z - this.cz) > this.ext) return true;
    if (this.load(now) + cost > this.cap) return false;
    if (this.n < this.cost.length) {
      this.cost[this.n] = cost;
      this.until[this.n] = until;
      this.n++;
    }
    return true;
  }
}

/**
 * Frame fraction x opacity the long-lived stages of `recipe` hold on average at ordnance `scale`,
 * `ppm` px per metre and a frame of `screenArea` px²: count x (mean size)² x mean opacity x 0.5
 * (the fade over the life) per stage. 0 for recipes without lasting stages.
 */
export function lastingCost(recipe: Recipe, scale: number, ppm: number, screenArea: number): number {
  let c = 0;
  for (const st of recipe.stages) {
    if (st.pool !== 'smoke' || (st.band ?? (st.life[1] > LONG_LIFE_S ? 'long' : 'short')) !== 'long') continue;
    const s = Math.max(0.05, scale);
    const count = ((st.count[0] + st.count[1]) / 2) * s ** (st.scale?.count ?? DEFAULT_SCALE.count);
    const size = ((st.size0[0] + st.size0[1] + st.size1[0] + st.size1[1]) / 4) * s ** (st.scale?.size ?? DEFAULT_SCALE.size);
    const alpha = (st.alpha[0] + st.alpha[1]) / 2;
    c += (count * (size * ppm) ** 2 * alpha * 0.5) / Math.max(1, screenArea);
  }
  return c;
}

/** Longest life of the long-lived stages of `recipe` (s), for the budget's expiry. */
export function lastingLife(recipe: Recipe): number {
  let l = 0;
  for (const st of recipe.stages) if (st.pool === 'smoke' && (st.band ?? (st.life[1] > LONG_LIFE_S ? 'long' : 'short')) === 'long') l = Math.max(l, st.life[1] + (st.delay?.[1] ?? 0));
  return l;
}
