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
  /** The carriage: its length, and how far before its middle and over the ground the muzzle is (m). */
  readonly lengthM: number;
  readonly muzzleM: number;
  readonly muzzleUpM: number;
}
export const RAIL_GUNS: Readonly<Record<string, RailGunRow>> = {
  rail_gun_light: { most: 4, auto: 2, shellM: 12, enemyM: 320, volley: 14, lossShare: 0.7, armourShare: 0.2, fullM: 16, noneM: 26, minWorth: 40, aheadS: 14, lengthM: 17, muzzleM: 7.5, muzzleUpM: 11 },
  rail_gun_heavy: { most: 3, auto: 1, shellM: 45, enemyM: 520, volley: 8, lossShare: 0.8, armourShare: 0.35, fullM: 28, noneM: 45, minWorth: 130, aheadS: 20, lengthM: 27, muzzleM: 13, muzzleUpM: 18 },
  rail_gun_super: { most: 1, auto: 1, shellM: 260, enemyM: 900, volley: 4, lossShare: 0.9, armourShare: 0.6, fullM: 80, noneM: 120, minWorth: 600, aheadS: 26, lengthM: 42, muzzleM: 19, muzzleUpM: 29 },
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
  /** Two guns stand at least so far apart; a gun that moves on goes at least `awayM` (m). */
  apartM: 140,
  awayM: 380,
  /** The spur: its middle is so far off the main track (m), and no steeper than this (deg). */
  spurM: 6,
  spurDeg: 9,
  /** A click of the player's names the track within this (m). */
  clickM: 450,
  /** It looks for a better place this often (s), and leaves a place with nothing in reach after idleS. */
  lookS: 6,
  idleS: 25,
  reach: 0.96,
  /** The whole carriage is swung on its spur at so many deg/s, from `trainS` before the next shell is ready; it fires within `aimDeg`. A target right behind it counts for `swingCost` less. */
  swingDeg: 5,
  trainS: 12,
  aimDeg: 3,
  swingCost: 0.5,
  /** So near to where the player sent it (m) it is there: the spur stands off the track. */
  thereM: 45,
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
  /** Where it is to stand, and the way it faces there; null: it stays. */
  goal: { line: number; s: number; heading: number } | null;
  /** On its spur: the track it stands beside (`s`), and since when; null: on the main track. */
  since: number;
  /** Shells fired from here. */
  fired: number;
  /** Places it has fired from, the last ones. */
  used: V2[];
  lookAt: number;
  /** On its spur it is swung to point at this place (it fires when it does), or the way the player has said. */
  aim: V2 | null;
  face: number | null;
  /** The booking it is kept for (RailBook.id); 0: none. */
  book: number;
}
/** A new one: it looks for the track under it in its first second. */
export const newRailGun = (): RailGunState => ({ line: -1, s: 0, legs: [], goal: null, since: 0, fired: 0, used: [], lookAt: 0, aim: null, face: null, book: 0 });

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
