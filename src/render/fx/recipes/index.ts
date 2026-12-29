import type { Recipe } from '../recipeTypes';
import { CHIMNEY, COLLAPSE, GROUND_FIRE, HAZE, INFANTRY_DOWN, SMOULDER, TRACK_DUST, WORK_SITE } from './ambient';
import { blastRecipes, SOIL } from './blast';
import { COLUMN_RECIPES } from './columns';
import { muzzleRecipes } from './guns';
import { IMPACT_FLAK, IMPACT_RICOCHET, IMPACT_SMALL, IMPACT_SPLASH } from './impacts';
import { WRECK_BLAZE, WRECK_FLAME, WRECK_POP } from './vehicles';

const set = (winter: boolean): ReadonlyMap<string, Recipe> => new Map([
  ...blastRecipes(winter ? SOIL.winter : SOIL.summer), ...muzzleRecipes(winter), ...COLUMN_RECIPES,
  IMPACT_SMALL, IMPACT_SPLASH, IMPACT_RICOCHET, IMPACT_FLAK, COLLAPSE,
  WRECK_BLAZE, WRECK_FLAME, WRECK_POP, GROUND_FIRE, SMOULDER, HAZE, INFANTRY_DOWN, TRACK_DUST, CHIMNEY, WORK_SITE,
].map((r) => [r.id, r]));

/** Every effect recipe by id, as it looks in summer and over snow. */
export const RECIPES = set(false);
export const RECIPES_WINTER = set(true);
