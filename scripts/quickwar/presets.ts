import type { MatchConfig } from '../../src/sim/types';

/** A whole-war run: same AI, same rules, different size and length. */
export interface Preset {
  readonly mapSize: NonNullable<MatchConfig['mapSize']>;
  /** Sides; a side less saves more time than fewer units do (every side thinks for itself). */
  readonly factions: MatchConfig['factions'];
  /** Multiplies population, income, stocks, slots and caps together (src/sim/scale.ts); null = the shipped 36. */
  readonly armyScale: number | null;
  readonly untilS: number;
  readonly seeds: readonly number[];
  /** Configuration of the tactical template of each side (absent: drawn from the seed). */
  readonly templates?: MatchConfig['templates'];
  readonly note: string;
}

/** The five seeds of the 5.1 gates. */
export const SEEDS: readonly number[] = [3, 5, 7, 11, 13];

export const PRESETS: Readonly<Record<string, Preset>> = {
  duel: { mapSize: 'medium', factions: 2, armyScale: 9, untilS: 900, seeds: SEEDS, note: 'two sides, a quarter of the armies, 15 minutes: the fastest whole war, for tactics' },
  quick: { mapSize: 'medium', factions: 4, armyScale: 18, untilS: 1200, seeds: SEEDS, note: 'shipped map, half the armies, 20 minutes' },
  full: { mapSize: 'medium', factions: 4, armyScale: null, untilS: 3000, seeds: SEEDS, note: 'the game as shipped: the 5.1 gate' },
  war: { mapSize: 'medium', factions: 4, armyScale: null, untilS: 1800, seeds: [7], note: 'the comparison war (owner, 2026-12-24): as shipped, 30 minutes, long enough for the middle war to show' },
  smoke: { mapSize: 'medium', factions: 4, armyScale: null, untilS: 300, seeds: [7], note: 'one shipped game to 300 s: does it still run' },
};
