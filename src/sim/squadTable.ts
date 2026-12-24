import type { Unit } from './types';

/**
 * 5.2 infantry combat (docs/AI_DESIGN.md sections 2 and 4): every switch and every number of the squad
 * fight in one place. Leaf module. Distances in metres, times in seconds, angles in degrees.
 */

/** One reflex ladder for every foot squad and crew, whatever its role; combat state, positions, fire groups, close assault. */
export const LADDER_AB = { on: true };
/** One protection table and the flank multiplier (protection.ts). */
export const PROTECT_AB = { on: true };
/** Suppression that silences, squads that break at about half strength (squadMorale.ts, combat.ts). */
export const BREAK_AB = { on: true, sooner: true };

/** What a squad or crew is doing in the fight; in the snapshot, drawn by render/units/squadView.ts. `march`: no fight (halted or moving). */
export const COMBAT_STATES = ['march', 'advance', 'fire', 'bound', 'assault', 'pinned', 'withdraw', 'broken'] as const;
export type CombatState = (typeof COMBAT_STATES)[number];
/** What it is lying behind; the renderer lays the men along it. */
export const COVER_KINDS = ['none', 'wall', 'work', 'trench', 'crest', 'wood', 'pit', 'house'] as const;
export type CoverKind = (typeof COVER_KINDS)[number];

/** State machine: a state is kept at least this long, unless the new one is `urgent`. */
export const STATE = {
  minS: { march: 0, advance: 0.8, fire: 1.6, bound: 1.2, assault: 1.5, pinned: 1.5, withdraw: 2, broken: 1 } as Readonly<Record<CombatState, number>>,
  urgent: ['pinned', 'assault', 'broken', 'withdraw'] as readonly CombatState[],
  /** In the fight until this long after the last shot fired or received. */
  contactS: 5,
  /** The cover object is looked at again this often. */
  coverEveryS: 1,
} as const;

/**
 * What a role may set: how readily it breaks contact (x TACTICS.losingRatio), whether it wants to go forward in a
 * fight, and how far from its slot, post or place it may take a position. Never its own reflexes.
 */
export interface Aggression { readonly losingK: number; readonly presses: boolean; readonly leashM: number }
const CAREFUL: Aggression = { losingK: 1.2, presses: false, leashM: 35 };
const STEADY: Aggression = { losingK: 1, presses: true, leashM: 45 };
const BOLD: Aggression = { losingK: 0.7, presses: true, leashM: 45 };
/** By opRole; `spearhead`: a spearhead unit; `hold`: a line squad of a front that holds or withdraws. */
export const ROLES: Readonly<Record<Unit['opRole'] | 'spearhead' | 'hold', Aggression>> = {
  line: { losingK: 1, presses: true, leashM: 30 },
  hold: { losingK: 1, presses: false, leashM: 30 },
  spearhead: BOLD,
  maneuver: BOLD,
  infiltrate: BOLD,
  raid: BOLD,
  occupy: STEADY,
  hunt: STEADY,
  siege: CAREFUL,
  garrison: CAREFUL,
  screen: CAREFUL,
  rearguard: STEADY,
};

/** Reflexes (squadLadder.ts). */
export const REFLEX = {
  /** A binding order is carried out down to this strength; below it self-preservation comes first. */
  boundHp: 0.4,
  /** Under fire in the open: runs for cover at most this far, a pinned squad crawls at most `pinnedReachM`. */
  coverReachM: 60,
  pinnedReachM: 12,
  /** Rifle and MG fire sends a squad in the open into a house this near once its suppression reaches this. */
  houseM: 45,
  houseSuppression: 20,
  /** Shot at in the open with nothing to shoot back at for this long: back out of it by `outM`; then it waits `coolS`. */
  noReplyS: 12,
  outM: 55,
  coolS: 30,
  /** A holding squad that was in contact this recently keeps its position instead of going back to its slot. */
  keepS: 15,
  /** It halts to fire at this share of its weapon's range (5.1: 0.8; a standing defender fires to 1). */
  haltK: 0.97,
  /** The tank reaction leaves a manned trench bay only when the tank is this close. */
  bayTankM: 30,
} as const;

/** Position search (squadPosition.ts): score = protection + field of fire - costs. */
export const POSITION = {
  bearings: 8,
  /** Rings, as shares of the leash. */
  rings: [0.45, 0.9] as readonly number[],
  wCover: 1,
  wSee: 0.45,
  /** Cost of a run of coverReachM, and of standing a whole leash from the anchor. */
  wRun: 0.35,
  wAnchor: 0.2,
  /** Cost of coming nearer the enemy by the whole weapon range. */
  wCloser: 0.6,
  /** Hysteresis: a new spot must be this much better than where the squad is. */
  gain: 0.15,
  /** The spot keeps the target within this share of the weapon's range. */
  rangeK: 0.95,
  /** A crest: the ground falls at least this much within crestM toward the enemy; worth this share of protection. */
  crestDropM: 2,
  crestM: 25,
  crestWorth: 0.25,
  /** A squad searches again after this long; all squads together at most `perTick` searches in one tick. */
  everyS: 5,
  perTick: 4,
  /** A squad this near its position is on it. */
  hereM: 4,
} as const;

/** Fire groups (fireGroups.ts). */
export const GROUP = {
  /** Most squads in a group, its MG included; most MGs. */
  size: 4,
  mgs: 1,
  /** A squad joins a group this near (an MG: joinMgM) whose enemy is within sameEnemyM of its own; it leaves beyond leaveM. */
  joinM: 80,
  joinMgM: 130,
  leaveM: 150,
  sameEnemyM: 70,
  updateS: 1,
  /** A squad not heard of for this long is out of contact. */
  contactS: 3,
  /** Assault squads by group size (index); the rest is the base of fire. */
  assaultOf: [0, 1, 1, 1, 2] as readonly number[],
  /** An assault squad is fit from this strength; roles are kept at least roleS; keeping the role is worth `sticky`. */
  fitHp: 0.45,
  roleS: 8,
  sticky: 0.3,
  /** Enemies within this of the group's target count for the go / hold decision. */
  threatM: 70,
  /** What a suppressed / pinned enemy still counts. */
  suppressedK: 0.35,
  pinnedK: 0.1,
  /** Go: target suppressed, at most goActive of the enemy strength near it still firing, and we outweigh what fires by goRatio. Hold again above stayActive. */
  goActive: 0.5,
  stayActive: 0.7,
  goRatio: 1,
  /** Waiting this long for suppression: `blocked` is reported; after giveUpS the squads in the open go back and wait coolS. */
  stallS: 40,
  giveUpS: 80,
  coolS: 30,
  /** Target score bonus: the group's target for its own members; a blocked group's target for guns and tanks. */
  focusBonus: 0.25,
  supportBonus: 0.35,
  supportM: 40,
} as const;

/** Way of the assault element (assaultWay.ts). */
export const APPROACH = {
  /** Bearings tried off the straight line (deg); the assault starts `standM` off the enemy, the turn-in point lies `viaM` out. */
  angles: [0, 50, -50, 85, -85] as readonly number[],
  standM: 24,
  viaM: 75,
  /** A way may be at most this much longer than the straight one. */
  detourM: 120,
  /** Costs: per metre of way in the enemy's sight, per metre of way; worth of a full flank (90 deg off the way he faces). */
  wSeen: 1,
  wWay: 0.35,
  wFlank: 45,
  /** Against a work with an embrasure: worth of coming in through its blind arc, and further bearings tried for it. */
  wBlind: 90,
  workAngles: [120, -120] as readonly number[],
  stepM: 15,
  /** Another enemy this near the way costs `wOther` metres. */
  otherM: 60,
  wOther: 80,
  /** Two assault squads go this far apart. */
  apartM: 22,
  /** A way is kept this long while the enemy stays within moveM of where he was. */
  keepS: 20,
  moveM: 15,
} as const;

/** Suppressed and pinned squads and crews: hit chance and seconds between shots (5.1: hit x0.65 in both, pinned interval x1.5). */
export const SUPPRESSED = {
  suppressed: { hit: 0.6, interval: 1.6 },
  pinned: { hit: 0.4, interval: 3 },
} as const;

/** An MG whose target is held down at this suppression fires slower: enough to keep it down, and its belts last. */
export const SUSTAIN = { units: ['mg'] as readonly string[], from: 85, interval: 1.8 } as const;

/** Breaking (squadMorale.ts). */
export const BREAK = {
  /** Morale lost for a whole squad's strength (5.1: 25), per point of suppression added (5.1: 0.04). */
  hpLoss: 55,
  suppressionLoss: 0.08,
  /** Morale below which a squad breaks, by strength share: linear between the rows (5.1: 20 at any strength). */
  at: [[1, 20], [0.75, 38], [0.5, 60], [0.25, 74], [0, 80]] as readonly (readonly [number, number])[],
  /**
   * 6.0 (`BREAK_AB.sooner`): one rifle hit is a quarter of a squad, and a steady one still stood at 45 %; the next hit left
   * it 20 % and running, which the third one ended. It breaks at 45 % now, with two hits to spare on its way out.
   */
  atSooner: [[1, 20], [0.75, 38], [0.5, 66], [0.25, 76], [0, 80]] as readonly (readonly [number, number])[],
  /** Only under fire within this many seconds: a mauled squad resting behind the line does not run. */
  underFireS: 6,
  /** Steady again this much above that value (at least rules.morale.routing_exit), at most `steadyMax`. */
  exitAbove: 10,
  steadyMax: 88,
  /** Breaking shakes the suppression off to this: men who run are not pinned. */
  suppressionTo: 25,
  /** Steady hostile foot this near destroys a broken squad: share of full strength per second. */
  caughtM: 9,
  caughtPerS: 0.5,
} as const;

/** Fire from the side on foot troops: up to `deg` off the way they face (first row that fits). `morale`: extra BREAK.hpLoss. */
export interface FlankRow { readonly deg: number; readonly damage: number; readonly suppression: number; readonly morale: number }
export const FLANK: readonly FlankRow[] = [
  { deg: 55, damage: 1, suppression: 1, morale: 0 },
  { deg: 115, damage: 1.35, suppression: 1.5, morale: 25 },
  { deg: 180, damage: 1.6, suppression: 1.8, morale: 40 },
];
/** Off the trench's front by more than this the trench keeps only `share` of its protection. */
export const ENFILADE = { deg: 65, share: 0.4 } as const;

/** Close assault (closeAssault.ts). */
export const ASSAULT = {
  /** It starts this near a suppressed defender; grenades from throwM (6.0 stage E: a squad carries few, rounds.ts; 5.2 threw without end from 13 m). */
  startM: 40,
  throwM: 28,
  /** Full effect up to fullM, falling evenly to farShare at throwM; no throw with own foot (other than the thrower) within safeM of the target. */
  fullM: 15,
  farShare: 0.6,
  safeM: 12,
  /** Out of grenades, or against a work in a trench line: this near, and there it fights with its rifles at closeRifles x their damage. */
  closeM: 13,
  closeRifles: 1.3,
  /** One throw per squad every throwS: damage, suppression and morale at full strength; `through`: share of the defender's protection grenades ignore. */
  throwS: 2.5,
  damage: 105,
  suppression: 30,
  morale: 14,
  through: 0.8,
  /** The same for troops in a house, and in a pillbox or bunker (there only from fullM: through the slit). */
  throughHouse: 0.7,
  throughWork: 0.5,
  /** The 5.2 rules (ROUNDS_AB.on off): magazine share a throw cost, and their distances and interval. */
  ammo: 0.01,
  old: { startM: 32, throwM: 13, throwS: 1.3 },
  /** Share that reaches the crew of a fixed strongpoint. Works built into a trench line: beltWorks.closeCombat alone resolves them. */
  fixedMul: 0.5,
  /** Not over by then: beaten off, back by backM, no new one for coolS. */
  maxS: 16,
  /** The same for a work built into a trench line (its walls are worn down, not its crew). */
  workMaxS: 45,
  backM: 40,
  coolS: 20,
  /** A steady defender against troops coming at it within chargeM: hit and damage. */
  chargeM: 32,
  chargeHit: 1.25,
  chargeDamage: 1.3,
  /**
   * Close defence (stage E): a squad in position throws at a known foot enemy within throwM: every defenceS at most, at one
   * coming at it or within defenceNearM; the last defenceKeep throws are kept for enemies within fullM.
   */
  defenceS: 5,
  /** Effect of such a throw (snatched, at men on the move), x a throw of the assault. */
  defenceShare: 0.6,
  defenceNearM: 20,
  defenceKeep: 2,
  /** Works in a trench line (beltWorks.closeCombat): a squad at them uses one throw every workS; without grenades it does workBare of the damage. */
  workS: 5,
  workBare: 0.5,
} as const;

/** Tanks and the gun casemates of a trench line (beltTactics.ts). */
export const CASEMATE = {
  /** A work's gun from this penetration on is a casemate to a tank. */
  penetration: 60,
  blindBonus: 0.15,
  frontPenalty: 0.3,
  lookM: 320,
  /** In its reach: its range x this. */
  rangeK: 1.05,
  /** Firing place beside it: this far inside the blind arc, at the tank gun's range x standK (at least minM); at most detourM away. */
  insideDeg: 12,
  standK: 0.7,
  minM: 60,
  detourM: 330,
  driveS: 60,
  retryS: 8,
} as const;
