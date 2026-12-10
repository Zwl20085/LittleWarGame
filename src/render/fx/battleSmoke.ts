import { BATTLE_RECIPES, COLUMN } from './battleLook';
import { pageSeason } from './chimneyLooks';
import type { ChimneyLayer } from './chimneyLayer';
import { CoverageBudget, lastingCost, lastingLife } from './coverageBudget';
import type { FxSystem } from './fxSystem';
import type { Recipe } from './recipeTypes';
import type { Streams } from './streams';
import type { BurnBuilding, BurnLedger, BurnLook, TownFires } from './towns';

export const BATTLE = {
  /**
   * Coverage budget of lasting event smoke in the view: summed frame fraction x opacity
   * (coverageBudget.ts). Tuned in the survey view (town under attack, close zoom).
   */
  coverageCap: 0.35,
  /** Events whose lasting stages go through the budget (columns of towns and wrecks never do). */
  gated: ['impact.ground', 'impact.building', 'impact.air', 'collapse', 'haze'] as readonly string[],
} as const;

/**
 * The battle-smoke look switch and its coverage budget (5.0 battle-smoke pass), owned by FxRouter:
 * `setLook('new' | 'old')` swaps the recipe set (battleLook.ts), the town fires (columns on burning
 * buildings vs fixed spots), the wreck smoke rate and the chimney suppression in hot towns, so the
 * old and new look run in one page for the A/B. `gate` is called for every spawn with the
 * shared context set; `frame` once per frame with the view.
 */
export class BattleSmoke {
  readonly budget = new CoverageBudget(BATTLE.coverageCap);
  look: 'old' | 'new' = 'new';
  private hotSeen = -1;
  private readonly gated = new Set(BATTLE.gated);
  /** Per recipe: lasting cost at 1 px/m over a 1 px² frame, and lasting life (cached). */
  private readonly costs = new Map<Recipe, { k: number; life: number }>();
  private readonly suppress = (x: number, z: number): boolean => this.towns.isHot(x, z);

  constructor(private readonly sys: FxSystem, private readonly towns: TownFires, private readonly streams: Streams, private readonly chimneys: ChimneyLayer) {
    this.setLook('new');
  }

  setLook(mode: 'old' | 'new'): void {
    this.look = mode;
    this.sys.recipes = mode === 'old' ? BATTLE_RECIPES.old : pageSeason() === 'winter' ? BATTLE_RECIPES.newWinter : BATTLE_RECIPES.new;
    this.towns.look = mode;
    this.streams.smokeRateK = mode === 'new' ? COLUMN.wreckRateK : 1;
    this.chimneys.smoke.suppress = mode === 'new' ? this.suppress : null;
    this.chimneys.smoke.invalidate();
  }

  /** The buildings' damage ledger and footprints (renderer; null: no authored buildings). */
  /** look: the buildings' burning look (BuildingArt.setBurning), driven from the town fires (null: none). */
  setBurnSource(ledger: BurnLedger | null, buildings: readonly BurnBuilding[], look: BurnLook | null = null): void {
    this.towns.setBurnSource(ledger, buildings, look);
  }

  /** Per frame, before the spawns: the view for the budget; re-read chimney pots when towns turn hot or cool. */
  frame(cx: number, cz: number, ext: number, ppm: number, screenArea: number): void {
    this.budget.setView(cx, cz, ext, ppm, screenArea);
    this.towns.setView(cx, cz, ext);
    if (this.towns.hotVersion !== this.hotSeen) {
      this.hotSeen = this.towns.hotVersion;
      this.chimneys.smoke.invalidate();
    }
  }

  /** After the spawn context is set for `recipe` at (x, z): skip its lasting stages if the budget is full. */
  gate(recipe: string, scale: number, x: number, z: number): void {
    const ctx = this.sys.ctx;
    ctx.skipLong = false;
    if (this.look !== 'new' || !this.gated.has(recipe)) return;
    const r = this.sys.recipes.get(recipe);
    if (!r) return;
    let c = this.costs.get(r);
    if (!c) {
      c = { k: lastingCost(r, 1, 1, 1), life: lastingLife(r) };
      this.costs.set(r, c);
    }
    if (c.life <= 0) return;
    const b = this.budget;
    // lastingCost scales with ppm² and 1 / area; the ordnance scale is applied exactly below.
    const cost = scale === 1 ? (c.k * b.ppm * b.ppm) / b.screenArea : lastingCost(r, scale, b.ppm, b.screenArea);
    ctx.skipLong = !b.admit(this.sys.now, x, z, cost, this.sys.now + c.life);
  }
}
