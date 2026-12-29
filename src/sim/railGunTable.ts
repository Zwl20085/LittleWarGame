import type { UnitDef } from '../data/types';
import type { Takes } from './targetWorth';
import type { V2 } from './vec';

/** The three railway guns, one row each (what they are and cost: units.csv, weapons.csv). `docs/RAIL_GUNS.md`. */
export interface RailGunRow extends Takes {
  /** A side has no more of them than this; the HQ builds up to `auto`. */
  readonly most: number;
  readonly auto: number;
  /** One shell, in M: paid while it is loaded (how many are aboard: weapons.csv ammo_cost). */
  readonly shellM: number;
  /** It stands no nearer than this to ground the enemy holds (m). */
  readonly enemyM: number;
  /** After so many shells from one place it moves on along the line (its place is known by then). */
  readonly volley: number;
  /** What a shell is worth: what it takes (targetWorth.ts) of whatever stands within fullM of the aim, falling to none at noneM; it is fired for minWorth. */
  readonly fullM: number;
  readonly noneM: number;
  readonly minWorth: number;
  /** Our own are kept clear of where they will be this long from now (s): the flight of the shell. */
  readonly aheadS: number;
  /** The mounting turns so many deg/s. */
  readonly swingDeg: number;
  /** Its side is told when it opens fire from a new place. */
  readonly tells: boolean;
  /** The carriage: its length, and how far before its middle and over the ground the muzzle is (m). */
  readonly lengthM: number;
  readonly muzzleM: number;
  readonly muzzleUpM: number;
}
export const RAIL_GUNS: Readonly<Record<string, RailGunRow>> = {
  rail_gun_light: { most: 4, auto: 2, shellM: 10, enemyM: 260, volley: 9, lossShare: 0.7, armourShare: 0.2, fullM: 16, noneM: 26, minWorth: 25, aheadS: 14, swingDeg: 16, tells: false, lengthM: 17, muzzleM: 7.5, muzzleUpM: 11 },
  rail_gun_heavy: { most: 3, auto: 2, shellM: 25, enemyM: 420, volley: 6, lossShare: 0.8, armourShare: 0.35, fullM: 28, noneM: 45, minWorth: 50, aheadS: 18, swingDeg: 10, tells: true, lengthM: 27, muzzleM: 13, muzzleUpM: 18 },
  rail_gun_super: { most: 1, auto: 1, shellM: 120, enemyM: 600, volley: 4, lossShare: 0.9, armourShare: 0.6, fullM: 80, noneM: 120, minWorth: 160, aheadS: 20, swingDeg: 6, tells: true, lengthM: 42, muzzleM: 19, muzzleUpM: 29 },
};
export const RAIL_GUN_IDS = Object.keys(RAIL_GUNS);
export const railGunRow = (d: UnitDef): RailGunRow | undefined => RAIL_GUNS[d.id];
export const isRailGun = (u: { readonly def: UnitDef }): boolean => u.def.role === 'rail';

export const RAIL_GUN = {
  /** Places along the lines that are looked at (m apart), and how far from a station they keep. */
  stepM: 110,
  /** What is known of his is summed up by squares of this size, for the choice of one (m). */
  squareM: 150,
  stationM: 70,
  /** Two guns stand at least so far apart; a gun that moves on goes `awayM` if the railway is long enough, else `apartM` (m). */
  apartM: 140,
  awayM: 380,
  /** The siding: so far off the track (m), half its whole length and the length of the curve at either end; its ground is no higher or lower than sidingStepM, and it is free so far beyond its middle. */
  sidingOffM: 7,
  sidingM: 55,
  switchM: 30,
  sidingStepM: 1.6,
  sidingHalfM: 5,
  /** A click of the player's names the track within this (m). */
  clickM: 450,
  /** It looks for a better place this often (s), and leaves a place with nothing in reach after idleS. */
  lookS: 6,
  idleS: 15,
  reach: 0.96,
  /** The mounting is turned from `trainS` before the next shell is ready; it fires within `aimDeg`. A target right behind it counts for `swingCost` less. */
  trainS: 18,
  aimDeg: 3,
  swingCost: 0.3,
  /** So near to where the player sent it (m) it is there: the siding lies beside the track. */
  thereM: 30,
  /** A finished gun without a railway to leave by is given back after so long (s). */
  noYardS: 60,
  /** What a place that is far away along the line costs in the choice: one whole target share for so many metres. */
  travelM: 5000,
  /** It comes back to a place it has fired from only when nothing else serves (that share is taken off). */
  usedCost: 0.35,
  /** Mended in a station of ours, share of its hit points a second. */
  mendShare: 0.004,
  /** A place the player names: shelled so long after the first gun is ready (s), in a circle no wider than this (m). */
  playerFireS: 240,
  maxSpreadM: 200,
  /** So many aims are looked at closely in a second. */
  tries: 8,
} as const;

/** Where on the net: a line and how far along it. */
export interface TrackPos { readonly line: number; readonly s: number }

/** What a gun is doing (`Unit.railGun`; written by railGuns.ts alone). */
export interface RailGunState {
  /** Where it stands on the net; line −1: on none. */
  line: number;
  s: number;
  /** The way still to go, leg by leg: along that line to that metre of it. */
  legs: TrackPos[];
  /** Where it is to stand, the way it points there and on which siding (−1: on the line); null: it stays. */
  goal: { line: number; s: number; heading: number; siding: number } | null;
  /** The siding (TransportState.sidings) it is on, or is just running onto or off; −1: on the line. */
  at: number;
  /** Laid since. */
  since: number;
  /** Shells fired from here. */
  fired: number;
  /** Places it has fired from, the last ones. */
  used: V2[];
  lookAt: number;
  /** Laid, its mounting turns to this place (it fires when it points there), or the way the player has said. */
  aim: V2 | null;
  face: number | null;
  /** The booking it is kept for (RailBook.id); 0: none. */
  book: number;
}
/** A new one: it looks for the track under it in its first second. */
export const newRailGun = (): RailGunState => ({ line: -1, s: 0, legs: [], goal: null, at: -1, since: 0, fired: 0, used: [], lookAt: 0, aim: null, face: null, book: 0 });

/** A place that is to be shelled at a time (bookRail): by the artillery preparation, or the player. */
export interface RailBook {
  readonly id: number;
  at: V2;
  spread: number;
  /** Match seconds; no `from`: they stand ready and wait. */
  from?: number;
  until: number;
  readonly byPlayer?: boolean;
}

/** What a gun can do at a place: how soon, how often, with what (railCan). */
export interface RailCan { readonly unit: number; readonly inS: number; readonly everyS: number; readonly rounds: number; readonly damage: number; readonly blastM: number }
