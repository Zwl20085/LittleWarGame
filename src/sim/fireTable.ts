import type { Level } from './orderPriority';
import type { V2 } from './vec';

/**
 * 6.0 stage E step 5: the HQ artillery group and its FIRE MISSIONS (docs/STAGE_E_SPEC.md section 5). One table, the plain
 * data and the switches; no sim logic, so any module may read it. The state machine is fireMission.ts, what opens
 * missions by itself is firePlan.ts, the round that is fired at a place is combat.fireAtPlace.
 */
export type FireKind = 'player' | 'defensive' | 'rolling' | 'preparation' | 'counterBattery' | 'interdiction';

export interface FireRow {
  /** A higher kind takes the battery from a lower one, after the salvo in the air. */
  readonly priority: number;
  /** Rounds a gun, at least this long between two rounds of one gun (s; 0: as fast as it loads), and the longest it may last (s). */
  readonly rounds: number;
  readonly everyS: number;
  readonly maxS: number;
  /** Rounds that must stay in every gun's load on top of the mission's own when it opens. */
  readonly reserve: number;
}

export const FIRE = {
  kinds: {
    player: { priority: 100, rounds: 6, everyS: 0, maxS: 180, reserve: 0 },
    defensive: { priority: 80, rounds: 4, everyS: 0, maxS: 60, reserve: 0 },
    rolling: { priority: 70, rounds: 12, everyS: 12, maxS: 180, reserve: 3 },
    preparation: { priority: 60, rounds: 6, everyS: 0, maxS: 75, reserve: 3 },
    counterBattery: { priority: 50, rounds: 6, everyS: 0, maxS: 60, reserve: 2 },
    interdiction: { priority: 20, rounds: 4, everyS: 25, maxS: 90, reserve: 3 },
  } as Record<FireKind, FireRow>,
  /** The board is looked at every stepS, the group is made up and its posts are laid again every groupS. */
  stepS: 1,
  groupS: 5,
  /** THE GROUP: this share of the side's howitzers, none below groupMin guns in it, groupMax at most; one battery, two from twoFrom guns on. For the player's own mission up to playerGuns howitzers are called when there is no group. */
  share: 0.6,
  groupMin: 3,
  groupMax: 8,
  twoFrom: 6,
  playerGuns: 4,
  gunGapM: 40,
  /** A battery's post (it must reach the ground 150 m before its sector, the first one's that entryM before the tail of our main effort): this far behind the stand line of its sector (m), off it by up to sideM, so far from ground the enemy holds, from the other battery and from a road (a wish). It moves at most every moveS and only when its task is out of reach x range, and only when none of its guns has had a target for quietS. */
  backM: [200, 260, 320] as readonly number[],
  sideM: [0, -120, 120, -240, 240] as readonly number[],
  enemyM: 150,
  apartM: 250,
  roadM: 60,
  moveS: 120,
  entryM: 200,
  reach: 0.92,
  /** A gun this near its place is there (m). */
  seatM: 40,
  /** Between missions it changes place after this many rounds, by scootM; in a mission only when hit within hitS (s). */
  scootRounds: 6,
  scootM: 80,
  hitS: 3,
  /** SCATTER of fire at a place: nobody sees it (map fire); seen: the first, second and later rounds of a gun on it. */
  mapSigma: 2.2,
  repeatSigma: [1, 0.85, 0.7] as readonly number[],
  /** Aim points stand this far apart (m). */
  aimStepM: 30,
  /** Nothing is aimed nearer own troops than TACTICS.howitzerSafeM + 2.45 sigma: the shape moves away from them by at most shiftM, else it is refused (TOO_CLOSE); a mission with no safe point for liftS ends. */
  shiftM: 60,
  shiftStepM: 20,
  liftS: 10,
  /** What the group's own missions (not the player's) may spend: SP a minute; and the longest line and widest shape that may be ordered (m). */
  spPerMin: 16,
  maxLineM: 400,
  maxHalfM: 100,
  maxRounds: 12,
  /** The player's drawn shapes: a click is a circle of clickR, a line lineHalfM to each side (m). */
  clickR: 40,
  lineHalfM: 20,
  minLineM: 25,
  /** The group stays the player's this long after his last mission (s; owner default 8). */
  playerS: 60,
  /** A finished mission stays on the board this long for the map (s). */
  keepS: 6,
  /** DEFENSIVE: a line this wide and half this deep across the way of the mass, moved ahead by flightS x its closing speed; a level-1 mass counts within nearM of the stand line. Repeated while the record stands; at a mass nobody sees (map fire), below level 3, only after defRestS, so that a standing contact does not keep the group from everything else. */
  defWideM: 120,
  defHalfM: 20,
  defNearM: 300,
  defRestS: 45,
  /**
   * WHAT IS WORTH A MISSION (the HQ's; the player may shell what he likes). The rules of a gun's own aim hold (artilleryAim.steadyWorth):
   * a broken or withdrawing squad counts nothing, one on the move half; vehicles count nothing. A defensive, preparing or rolling
   * mission opens at massWorth of them, and no round of the first two is laid where less than pointWorth is known within pointM.
   */
  massWorth: 2,
  pointWorth: 1,
  pointM: 45,
  flightS: 10,
  /** PREPARATION: opened when this share of a main effort is within prepTailM of its tail (before drawnAxis calls it ready: AXIS.formBodyShare); known enemies within prepNearM of its way, the prepSpots best of them; H-hour waits prepS, never more than prepMaxS after the body is ready (owner default 5). */
  prepPresent: 0.45,
  /** ... or it has been gathering this long (s): the body leaves by the clock or by its own slots as well. */
  prepAfterS: 20,
  prepTailM: 200,
  prepNearM: 150,
  prepSpots: 3,
  prepForce: 16,
  prepS: 45,
  prepMaxS: 60,
  /** ROLLING: a line rollWideM wide this far ahead of the foremost squad (seen / map fire), only where a known enemy is within rollEnemyM of it; it ends rollStopM before the far side of the objective, or when the party halts for rollHaltS. */
  rollWideM: 120,
  rollLeadM: 110,
  rollLeadMapM: 150,
  rollEnemyM: 150,
  rollStopM: 80,
  rollHaltS: 30,
  /**
   * THE COUNTER-BATTERY (fireCounter.ts). Fixes within mergeM are one battery, their mean over the last meanN, forgotten after
   * keepS; shelled from minFixes on, in a square of the error left (never under minHalfM), again only when it has fired since.
   * The forward battery: share of the howitzers within guns[0..1], of a side with fromHowitzers; backM behind the stand line of a
   * manned sector without threat (none level 2 within threatM), sideM off its middle, enemyM from enemy ground; it shifts by shiftM
   * after shiftRounds, for a fix in reach after moveS, never farther than tripM, and goes forward at all only where it reaches a fix; falls back fallBackM and waits calmS when its sector gives.
   */
  counter: {
    mergeM: 90, meanN: 6, keepS: 60, minFixes: 2, minHalfM: 20,
    fromHowitzers: 8, share: 0.3, guns: [4, 6] as readonly number[],
    backM: [110, 150] as readonly number[], sideM: [0, -80, 80, -160, 160] as readonly number[], enemyM: 90, threatM: 400, eyesM: 120,
    shiftM: 200, shiftRounds: 6, moveS: 40, fallBackM: 250, calmS: 45,
    fixWorth: 5, hiddenWorth: 4, tripWorth: 0.02, tripM: 700,
  },
  /** What a preparation is laid on: enemy positions that stand within prepPlaceM of the place to be taken (worth x prepPlaceMul) or prepNearM of the way to it, and works there. */
  prepPlaceM: 180,
  prepPlaceMul: 2,
  prepWorkWorth: 0.5,
  prepWorth: 1,
  /** Places of a defensive mission: the binM squares of worth round the head of the mass; laid again every respotS while it fires. */
  binM: 60,
  /** Range the scatter is reckoned for while planning (m). */
  planRangeM: 420,
  respotS: 5,
  /** INTERDICTION: after quietS with nothing to shoot at, with more than this share of a load; the enemy's feed route is asked every routeS; a bridge within routeKeepM of a planned way of our own is left alone (owner default 7). */
  quietS: 20,
  quietAmmo: 0.6,
  routeS: 30,
  routeKeepM: 60,
  /** No round of the HQ's is laid this near such a bridge. */
  bridgeM: 40,
  /** Ground under a mission counts as beaten for the enemy's supply until this long after its last round (s). */
  beatenS: 20,
} as const;

/** A/B switches (lab: `--ab FIRE_AB=off`, `--ab FIRE_AB.preparation=off` ...). `on` off: no group, no missions at all, the player's included.
 * `hq`: the standing group and the missions the HQ opens by itself. SHIPS OFF: with the guns' own rules of aim (2026-12-24) such a
 * mission hardly ever fires: nobody sees the place (docs/STAGE_E_SPEC.md 5.11). Its successor is groups/groupFires.ts.
 * Off, the guns pick their targets as ever and a battery is made up only for the player's barrage.
 * `awaitGuns` (6.0 battle groups): the go of an attack on defended ground waits until a battery is up (groupFires.coming). SHIPS OFF:
 * assaults form up 500-1000 m from their objective and a howitzer reaches 560 m, so the wait brought no preparation, only later attacks.
 */
export const FIRE_AB = { on: true, hq: false, defensive: true, preparation: true, rolling: true, counterBattery: true, interdiction: true, beaten: true, awaitGuns: false };

/**
 * Lab only. `sides`: the sides (bit f = faction f) whose HQ has a group and missions of its own, so that one side can be
 * compared with the other. `eyes`: every place counts as seen for a fire mission, what the best observer could give.
 */
export const FIRE_LAB = { sides: 255, eyes: false };

/** Lab / test counters (reset by the caller): missions opened, rounds fired and missions refused, by kind or reason. */
export const FIRE_COUNT = { opened: {} as Record<string, number>, rounds: {} as Record<string, number>, refused: {} as Record<string, number>, tooNear: 0, holdS: 0, holds: 0 };
export function resetFireCount(): void {
  Object.assign(FIRE_COUNT, { opened: {}, rounds: {}, refused: {}, tooNear: 0, holdS: 0, holds: 0 });
}
export const countFire = (m: Record<string, number>, k: string): void => { m[k] = (m[k] ?? 0) + 1; };

/** A line a - b, halfW to each side; a = b: a circle (a square of aim points) of radius halfW. */
export interface FireShape { a: V2; b: V2; halfW: number }
export type FireFail = 'BAD_VALUE' | 'OUT_OF_BOUNDS' | 'NO_GUNS' | 'OUT_OF_RANGE' | 'TOO_CLOSE' | 'NO_AMMO' | 'FIRE_OFF' | 'UNSEEN';

export interface FireMission {
  readonly id: number;
  readonly kind: FireKind;
  /** orderPriority.ts: the command's level (absent: normal); of two waiting missions of one kind the higher gets a battery first. */
  level?: Level;
  shape: FireShape;
  /** Preparation, defensive: separate places instead of the shape's own aim points. */
  spots?: V2[];
  /** Rounds a gun, of the whole mission (set when a battery takes it), and fired. */
  readonly perGun: number;
  rounds: number;
  fired: number;
  readonly openedAt: number;
  readonly notBefore: number;
  until: number;
  state: 'waiting' | 'firing' | 'done' | 'cancelled';
  reason: string;
  guns: number[];
  observed: boolean;
  lastShotAt: number;
  endedAt: number;
  /** No safe aim point since (0: there is one). */
  unsafeSince: number;
  /** The threat record or axis task it was opened for. */
  readonly ref?: number;
  /** Command structure 6.0: the battle group it is fired for; only a battery that supports that group takes it. */
  readonly forGroup?: number;
}

/** An enemy battery located by sound (fireCounter.ts): mean place, shots it is made of (at most FIRE.counter.meanN), last heard, last shelled. */
export interface Fix { p: V2; n: number; at: number; shelledAt: number }

export interface Battery {
  readonly id: number;
  guns: number[];
  post: V2 | null;
  facing: number;
  movedAt: number;
  mission: number | null;
  /** Since when none of its guns has had anything to shoot at. */
  quietAt: number;
  /** The forward battery (fireCounter.ts): the sector it stands behind (undefined: none, it is back or on its way), and not forward again before calmAt. */
  counter?: boolean;
  sector?: number;
  calmAt?: number;
  /** Command structure 6.0 (groups/groupFires.ts): the artillery group these guns are, the group it supports, and the task (id:revision) its post was chosen for. */
  group?: number;
  supports?: number;
  postFor?: string;
  /** Its guns still on their way to a post that replaced another within one task: they go there before they fire again. */
  leaving?: number[];
}

export interface FireBoard {
  /** The faction. */
  readonly side: number;
  seq: number;
  missions: FireMission[];
  batteries: Battery[];
  taskId: number;
  /** setAutoArtillery: the HQ opens missions by itself. */
  auto: boolean;
  /** The group is the player's until then. */
  playerUntil: number;
  /** SP the HQ's missions may spend now. */
  sp: number;
  stepAt: number;
  groupAt: number;
  routeAt: number;
  /** Threat record -> when its last defensive mission was opened. */
  defended: Record<number, number>;
  respotAt?: number;
  spotsAt?: number;
  /** Enemy batteries located by sound, and the last shot taken in. */
  fixes: Fix[];
  fixAt: number;
  /** Command structure 6.0: task of a supported group -> the preparation fired for it (0: looked at, nothing to fire at). */
  prepared?: Record<number, number>;
  /** ... and the guns its go waits for: those the batteries had when the attack was ordered (groupFires.coming). */
  awaited?: Record<number, number[]>;
  /** ... an attack that guns support is under way: the enemy's batteries are the first target (fireMission.mayTake). */
  counterFirst?: boolean;
}

export const createFireBoard = (side = 0): FireBoard => ({ side, seq: 1, missions: [], batteries: [], taskId: 0, auto: true, playerUntil: 0, sp: FIRE.spPerMin, stepAt: 0, groupAt: 0, routeAt: 0, defended: {}, fixes: [], fixAt: -1e9 });
export const missionLive = (m: FireMission): boolean => m.state === 'waiting' || m.state === 'firing';

/** What a gun of the group is to fire at next (Unit.fireOrder; sim side only). */
export interface FireOrder { readonly missionId: number; readonly at: V2; readonly sigma: number; readonly notBefore: number }

/** The aim points of a shape, spread evenly; neighbours are not taken one after the other. */
export function aimPoints(s: FireShape, step: number = FIRE.aimStepM): V2[] {
  const dx = s.b.x - s.a.x;
  const dz = s.b.z - s.a.z;
  const len = Math.hypot(dx, dz);
  const ux = len > 1 ? dx / len : 1;
  const uz = len > 1 ? dz / len : 0;
  const long = Math.max(len, 2 * s.halfW);
  const nl = Math.max(1, Math.round(long / step));
  const nw = Math.max(1, Math.round((2 * s.halfW) / step));
  const c = { x: (s.a.x + s.b.x) / 2, z: (s.a.z + s.b.z) / 2 };
  const all: V2[] = [];
  for (let i = 0; i < nl; i++) for (let j = 0; j < nw; j++) {
    const p = ((i + 0.5) / nl - 0.5) * long;
    const q = ((j + 0.5) / nw - 0.5) * 2 * s.halfW;
    if (len <= 1 && Math.hypot(p, q) > s.halfW) continue;
    all.push({ x: c.x + ux * p - uz * q, z: c.z + uz * p + ux * q });
  }
  if (all.length === 0) return [c];
  // Taken by a stride near 0.62 n that shares no factor with n: every point once a round, neighbours far apart in time.
  const gcd = (x: number, y: number): number => (y === 0 ? x : gcd(y, x % y));
  let st = Math.max(1, Math.round(all.length * 0.62));
  while (gcd(st, all.length) !== 1) st++;
  return all.map((_, k) => all[(k * st) % all.length]);
}
