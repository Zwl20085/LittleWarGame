/**
 * 6.1 AIRCRAFT (docs/V6_DESIGN.md 5.3): squadrons, no units. Every number of them is here. Starting values, for the numbers round.
 */
import type { Takes } from './targetWorth';

export type PlaneKind = 'recon' | 'fighter' | 'attack' | 'bomber';
export const PLANE_KINDS: readonly PlaneKind[] = ['recon', 'fighter', 'attack', 'bomber'];

export interface PlaneRow {
  /** Can be bought from here on (s). */
  readonly unlockS: number;
  /** So many make a squadron; they are paid for and made one after the other, each at the price below. */
  readonly wing: number;
  /** Bought once at the capital; `refit`: munitions for getting it ready again (fuel, bombs, repairs), paid before the work begins. */
  readonly buyP: number;
  readonly buyM: number;
  readonly refitM: number;
  readonly refitS: number;
  readonly speed: number;
  /** Rate of turn (deg/s): with the speed it gives the turning circle. */
  readonly turnDegps: number;
  readonly altM: number;
  readonly hp: number;
  /** Fuel for so long in the air (s): enough for the far side of the largest map and back. It always gets home: with what it takes to fly there left, it turns back. */
  readonly fuelS: number;
  /** So far from its field it is sent (m); how many squadrons a side has depends on the stands of its fields. */
  readonly radiusM: number;
  /** Climbs and sinks so fast (m/s). */
  readonly climb: number;
  /** Its guns against fighters (null: none). */
  readonly rear: { readonly rangeM: number; readonly dps: number } | null;
}

/** Airfields (airfields.ts); the ground of one: airstrip.ts; its price and strength: rules.json econ.buildings.airfield. */
export const AIRFIELD = {
  capitalStands: 16,
  townStands: 8,
  /** So many a side may build beside the capital's. */
  most: 3,
  /** One aircraft on the runway every so many seconds, on a deck every so many. */
  gapS: 4.4,
  deckGapS: 3,
  /** It rolls at this speed (m/s), and gathers and loses it at this rate; back on its stand it swings its nose round in so many seconds. On a deck it takes so long to its place or from it. */
  rollMps: 9,
  rollAcc: 3.5,
  swingS: 3.5,
  deckS: 5,
  /** Shares of its flying speed: when it touches down; on the average of its way in, and behind others down to the last one. It comes in on a slope of so much. */
  touchSpeed: 0.55,
  landSpeed: 0.79,
  slowSpeed: 0.56,
  glide: 0.17,
  /** Under this share of its strength nobody takes off. It mends so much a second; all of a town's costs so many munitions. */
  craterShare: 0.5,
  repairPerS: 0.005,
  repairM: 240,
  /** What it takes of a blast that falls on it: craters over a wide field, not a wall. */
  blastShare: 0.07,
  /** The enemy so near to it shoots up what stands there, so much a second each. */
  stormM: 40,
  stormDps: 70,
  /** Worth of the runway to those who fire at it, and what they take of the price of the aircraft on it. */
  worth: 170,
  takes: 0.5,
  /** The staff builds one only so far from the enemy, and from the next one of its own (m). */
  safeM: 650,
  apartM: 700,
} as const;

export const AIR = {
  rows: {
    recon: { unlockS: 600, wing: 1, buyP: 30, buyM: 160, refitM: 30, refitS: 15, speed: 60, turnDegps: 30, altM: 95, hp: 420, fuelS: 300, radiusM: Infinity, climb: 14, rear: null },
    fighter: { unlockS: 720, wing: 4, buyP: 30, buyM: 140, refitM: 20, refitS: 20, speed: 80, turnDegps: 42, altM: 100, hp: 280, fuelS: 280, radiusM: 1500, climb: 24, rear: null },
    attack: { unlockS: 900, wing: 4, buyP: 40, buyM: 220, refitM: 60, refitS: 35, speed: 62, turnDegps: 27, altM: 60, hp: 320, fuelS: 230, radiusM: 2200, climb: 14, rear: { rangeM: 90, dps: 4 } },
    bomber: { unlockS: 1200, wing: 6, buyP: 15, buyM: 75, refitM: 35, refitS: 65, speed: 52, turnDegps: 15, altM: 125, hp: 460, fuelS: 360, radiusM: Infinity, climb: 14, rear: { rangeM: 150, dps: 4 } },
  } as Readonly<Record<PlaneKind, PlaneRow>>,
  /** The recon aircraft circles its place at this radius and sees so far round itself, on its way too; troops under trees only from close by. */
  orbitM: 130,
  sightM: 330,
  forestSightM: 140,
  /** The pilot of an attacker sees so far, he has other things to do: enough to find on the spot whom he was sent for, before he is so near that the bombs are due. */
  pilotSightM: 250,
  pilotForestM: 160,
  /** Bombs of one sortie: let go one after the other, so many m apart along the way in; `fallS` in the air. */
  bombs: 4,
  bombGapM: 15,
  /** An attacker that has to come round turns in when it will have so long a straight run at its aim (m). */
  runInM: 260,
  /** Off the ground it climbs straight on for so long, and then turns ever more sharply, as sharply as it can after so much longer (s). */
  straightS: 2.5,
  easeS: 4,
  bombFallS: 1.8,
  bombSigmaM: 6,
  bombPower: 1000,
  bombRadiusM: 22,
  bombSuppression: 70,
  /**
   * A RAID: the bombers fly in formation along up to `legs` towns of his that lie on one way, and lay bombs over each. They go together, at least `least` of them.
   * runM: the stretch over a town on which the bombs fall; perTown: of one aircraft. sideM, backM: the places in the formation; it forms up `joinM` from the field. nextM: no farther to the next
   * town, turning by no more than turnRad. fieldMul: an airfield counts for so much of its worth (airfields.fieldWorth). strayM: off its line by more it keeps its bombs; scatterM: how far a bomb falls from where it is due; ownM: no raid so near our own airfield.
   */
  raid: { legs: 3, least: 3, joinM: 450, runM: 230, perTown: 5, sideM: 34, backM: 30, nextM: 1100, turnRad: 1.15, strayM: 70, scatterM: 11, ringM: 135, townM: 130, townWorth: 220, fieldMul: 1.6, ownM: 350, mainMul: 2, paysMul: 1.5 },
  /** Nobody of ours or of an ally nearer than this to the aim when the bombs are let go. */
  safeM: 78,
  /** Its guns, on the way in: from `fromM` before the aim it rakes the ground ahead of it, `everyTicks`; a burst harms enemies on the ground round its point, and pins them. */
  guns: { fromM: 330, aheadM: 75, everyTicks: 3, radiusM: 9, power: 45, suppression: 14, vehicleMul: 0.25 },
  /** The target has moved: the aim goes with it, as long as somebody sees it. A place without anybody within this is no target any more. */
  aimReachM: 45,
  /** Attackers sent to one place by the player: the aims lie so far apart. A recon aircraft that follows a unit goes on when he is so far from its circle's middle (m). */
  besideM: 30,
  followM: 60,
  /** Anti-aircraft fire: range over ground (m), damage a second to one aircraft, the share of the ammunition a second. */
  aa: {
    aa_gun: { rangeM: 340, dps: 16, ammo: 0.012 },
    mg: { rangeM: 150, dps: 1.6, ammo: 0.004 },
  } as Readonly<Record<string, { rangeM: number; dps: number; ammo: number } | undefined>>,
  /**
   * AIR COMBAT (airCombat.ts). Fighters fire at `dps` within `rangeM` when he is no more than `cone` (rad) off their nose and `levelM` above or below; behind him they keep `tailM` off, never
   * slower than `slowest` of their speed. They look round every `thinkTicks`, as far as `seeM` (after a squadron they are sent at: farM). A patrol goes for whoever is within `patrolM` of its
   * place, an escort within `guardM` of those it guards, both for whoever is within nearM of themselves. What counts for one, in metres he may be farther off: `first` by kind, `namedM` one of the
   * squadron it is sent at, `afterM` one that goes for it or for those it guards, `keepM` the one it is at; against: `sharedM` for each other one of ours at him.
   * They break off under `breakHp` of their strength or against more than `breakOdds` to one within countM. A squadron nobody sees is given up lostM from where it was last.
   */
  fight: {
    rangeM: 105, cone: 0.17, levelM: 32, dps: 34, everyTicks: 4, tailM: 60, slowest: 0.6, thinkTicks: 10,
    seeM: 600, farM: 1400, patrolM: 600, guardM: 420, nearM: 260,
    first: { recon: 0, fighter: 0, attack: 60, bomber: 120 } as Readonly<Record<PlaneKind, number>>,
    namedM: 300, afterM: 480, keepM: 120, sharedM: 170,
    breakHp: 0.4, breakOdds: 2, countM: 500, lostM: 200,
    besideM: 42, aheadM: 30, aboveM: 14, rearTicks: 10,
    /** Those that cannot fight: an attacker of the staff's turns home before a fighter so near unless it is nearly there; a recon aircraft of the staff's, slower and there to look out, from farther off. */
    fleeM: 330, throughM: 450, scoutFleeM: 580,
    /** Under this share of its strength a recon aircraft has seen enough, and an attacker looks for no second target. */
    hurtHp: 0.6,
  },
  /** An aircraft is heard and seen from the ground at this distance (fog mode); from another aircraft: fight.seeM; from an airfield: */
  heardM: 420,
  fieldHearsM: 1200,
  /** The staff's choices (airPlan.ts). */
  /** What the staff has, one after the other: a squadron of a kind, or a field for more (what cannot be had yet is passed over). */
  staff: ['recon', 'fighter', 'attack', 'bomber', 'recon', 'field', 'attack', 'fighter', 'field', 'attack', 'fighter', 'field', 'bomber'] as readonly (PlaneKind | 'field')[],
  plan: {
    /** Munitions left in the stock before the staff pays for aircraft out of it at once. */
    stockM: 600,
    /** The attackers go in so many together at least, if the squadron has as many, at targets no farther apart than this (m). */
    packN: 2,
    packM: 140,
    /** Recon: cells of this size, and what is hidden there must be worth this much. */
    cellM: 120,
    hiddenMin: 260,
    /** Known guns that can reach the place count its worth so many times. */
    gunsMul: 2,
    gunReachM: 840,
    /** Strike: the worth within the bombs' reach must beat the price of the sortie so many times. */
    paysMul: 1.2,
    /** Looked at closely: the units in so many cells of this size, those with the most in them. */
    strikeCellM: 30,
    strikeCells: 8,
    /** What a sortie takes, about (targetWorth.ts): guns before all (they stand still and cost most); a missile truck the bombs are laid on counts for more than it costs (it is seen for a moment only, and nothing else takes so much). */
    takes: { lossShare: 0.55, armourShare: 0.495, gunShare: 0.88, follows: true } as Takes,
    launcher: { missile: 2.2, tactical: 3.8 },
    /** Every known anti-aircraft gun that covers the place leaves this share of its worth. */
    aaMul: 0.45,
    /** Fighters: a squadron of his is met with so many for each of his at least; one that does not bomb only over men or ships of ours (overM) or a town (townM). Such a one that only looks is let go once it is offM farther away than that. A place loses so much of its worth by each fighter of his known within skyM; no scout is sent there. An aircraft that looks from the side of the guns looks from asideM off. */
    meetShare: 0.6,
    /** (bombers come on: they are met from so many times the radius) */
    meetFar: 1.8,
    overM: 350,
    townM: 700,
    offM: 350,
    skyM: 800,
    skyMul: 0.75,
    asideM: 230,
    /** No look at the ground before our attack where so many of his guns are known to cover it. */
    coverAa: 3,
    /** The staff saves for the next aircraft, or for the refit of one that is back, from so long before it can be bought (s); how much: purse.AIR_SHARE. */
    saveS: 200,
    /** A recon aircraft that comes over its place and finds so many whom nobody had seen says so. */
    tellFrom: 3,
  },
} as const;
