import type { Unit } from './types';

const TANK_IDS = new Set(['light_tank', 'medium_tank', 'heavy_tank']);
export const isTank = (u: Unit): boolean => TANK_IDS.has(u.def.id) && !u.fixed;



// ---------------------------------------------------------------- pacing (spearheads, manoeuvre)


// ---------------------------------------------------------------- concentration at the main effort

