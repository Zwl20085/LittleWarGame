import type { MatchConfig } from '../../src/sim/types';

/** A whole-war run: same AI, same rules, different size and length. */
export interface Preset {
  readonly mapSize: NonNullable<MatchConfig['mapSize']>;
  /** Multiplies population, income, stocks, slots and caps together (src/sim/scale.ts); null = the shipped 36. */
  readonly armyScale: number | null;
  readonly untilS: number;
  readonly seeds: readonly number[];
  readonly note: string;
}

/** The five seeds of the 5.1 gates. */
export const SEEDS: readonly number[] = [3, 5, 7, 11, 13];

export const PRESETS: Readonly<Record<string, Preset>> = {
  quick: { mapSize: 'medium', armyScale: 18, untilS: 1200, seeds: SEEDS, note: 'shipped map, half the armies, 20 minutes' },
  full: { mapSize: 'medium', armyScale: null, untilS: 3000, seeds: SEEDS, note: 'the game as shipped: the 5.1 gate' },
  war: { mapSize: 'medium', armyScale: null, untilS: 1800, seeds: [7], note: 'the comparison war (owner, 2026-12-24): as shipped, 30 minutes, long enough for the middle war to show' },
  smoke: { mapSize: 'medium', armyScale: null, untilS: 300, seeds: [7], note: 'one shipped game to 300 s: does it still run' },
};
