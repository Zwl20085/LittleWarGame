// Part of the Rust core (scripts/quickwar/watched.ts): after a change run `npm run core:check` (docs/CORE.md).
/**
 * What the war recorder keeps of one run (recorder.ts writes it, tables.ts reads it). Plain JSON: sparse tables of sums,
 * their keys joined with "|". A side is a faction number; -1 is nobody. A class is a unit type of units.csv, or WORKS for
 * the crew of a fixed work (pillbox ring, machine-gun nest, casemate), or OTHER for a mine, a collapse, a hit without a shooter.
 */
export const WORKS = 'works';
export const OTHER = 'other';
export const RECORD_VERSION = 1;

/** Upper ends (m) of the range bands; the last band is open. */
export const BANDS: readonly number[] = [25, 50, 75, 100, 150, 200, 300, 400];
export const bandOf = (d: number): number => { const i = BANDS.findIndex((b) => d < b); return i < 0 ? BANDS.length : i; };
export const bandName = (i: number): string => (i < 0 ? '?' : i === BANDS.length ? `${BANDS[i - 1]}+` : `${i ? BANDS[i - 1] : 0}-${BANDS[i]}`);

/** What shelters a unit (first match): inside a pillbox / bunker, in a house, in a trench or behind a work, in a gun pit, near a wall or in a wood, riding, nothing. */
export const PLACES = ['pillbox', 'house', 'trench', 'pit', 'near', 'riding', 'open'] as const;
export type PlaceOf = (typeof PLACES)[number];
/** What it is doing (first match): broken and running; going back (order, reflex or hurt); any other movement; still, or gone to ground (`down`). */
export const MOTIONS = ['fleeing', 'back', 'moving', 'standing', 'down'] as const;
export type Motion = (typeof MOTIONS)[number];

/**
 * What a living unit does at a sample, first match wins: broken (routing), firing (a round within its cooldown), dry (not
 * one round left), pinned (held down, not firing), moving (walking or riding), setup (packing or setting up), aiming (has a
 * target, has not fired: laying, blocked, too far), noTarget (an enemy it could hurt is near, none chosen), reserve (no enemy
 * within RESERVE of its weapon range), unarmed. "Suppressed" of the tables is broken + pinned.
 */
export const STATES = ['broken', 'firing', 'dry', 'pinned', 'moving', 'setup', 'aiming', 'noTarget', 'reserve', 'unarmed'] as const;
export type State = (typeof STATES)[number];
/** An enemy is "near" within `rangeMul` x the weapon's range, at least `minM`. */
export const RESERVE = { rangeMul: 1.5, minM: 300 } as const;

export type Sums = Record<string, number[]>;

export interface ClassMeta { readonly cost: number; /** Damage a second when every round hits an open target: damage x tempo / interval, both weapons, units.csv without upgrades. */ readonly nominal: number }
export interface WeaponMeta { readonly zh: string; readonly nominal: number; readonly damage: number }

export interface WarRecord {
  readonly v: number;
  readonly seed: number;
  readonly sides: number;
  readonly seconds: number;
  readonly binS: number;
  readonly classes: Readonly<Record<string, ClassMeta>>;
  readonly weapons: Readonly<Record<string, WeaponMeta>>;
  /** bin | attacker side | attacker class | weapon | victim side | victim class -> [damage events, raw damage, damage done, overkill, kills] */
  readonly hits: Sums;
  /** bin | side | class | weapon -> [rounds, ammunition (loads), rounds that struck an enemy, of these bounced] */
  readonly shots: Sums;
  /** side | class | weapon | band -> [rounds fired at a target in the band, rounds that struck, damage done to enemies, kills] */
  readonly bands: Sums;
  /** victim side | victim class | place | motion | weapon -> [damage events, raw, done, kills] (enemy fire only) */
  readonly victims: Sums;
  /** attacker side | attacker class | weapon | victim class | plate -> [hits, bounced, damage done by the round itself] */
  readonly plates: Sums;
  /** bin | side | class -> [unit-seconds, sum of ammunition x s, seconds with an enemy in range, unit-seconds of each of STATES ..., the same of the seconds with an enemy in range ...] */
  readonly alive: Sums;
  /** side | class | place | motion -> [unit-seconds] */
  readonly where: Sums;
  /** bin | side | class | cause | captor side -> [units] : lost without damage (surrendered, evacuated) */
  readonly removed: Sums;
  /** bin | side | class -> [units produced] (stats.ts) */
  readonly built: Sums;
  /** side | class -> [on the field at the start, came later, vanished (a work's crew dropped with it, a train that left), alive at the end, summed life s of the lost, units lost] */
  readonly units: Sums;
  /** side | class -> [first seen, first round, first kill] in s, -1: never */
  readonly firsts: Sums;
  /** bin | side -> [places held at the end of the bin, P income, M income] */
  readonly ground: Sums;
}

export const bump = (s: Sums, key: string, add: readonly number[]): void => {
  const r = s[key];
  if (!r) { s[key] = [...add]; return; }
  for (let i = 0; i < add.length; i++) r[i] += add[i];
};
export const defaultBin = (seconds: number): number => (seconds <= 120 ? 10 : seconds <= 300 ? 30 : 60);
