import type { Unit } from './types';

export const isTank = (u: Unit): boolean => u.def.arm === 'tank' && !u.fixed;



// ---------------------------------------------------------------- pacing (spearheads, manoeuvre)


// ---------------------------------------------------------------- concentration at the main effort

