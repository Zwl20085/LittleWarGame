import type { Unit } from './types';

/**
 * The battle group a starting squad was placed with: written by opening.ts, read once by the first deal (groups/battleGroups.ts).
 * A module of its own, for the two would import each other otherwise.
 */
const BODY_OF = new WeakMap<Unit, string>();
/** '' for a unit that was not placed with a body. */
export const openingBody = (u: Unit): string => BODY_OF.get(u) ?? '';
export const setOpeningBody = (u: Unit, body: string): void => { BODY_OF.set(u, body); };
