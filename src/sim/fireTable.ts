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
  prepTailM: 200,
  prepNearM: 150,
  prepSpots: 3,
  prepMassM: 60,
  prepS: 45,
  prepMaxS: 60,
  /** ROLLING: a line rollWideM wide this far ahead of the foremost squad (seen / map fire), only where a known enemy is within rollEnemyM of it; it ends rollStopM before the far side of the objective, or when the party halts for rollHaltS. */
  rollWideM: 120,
  rollLeadM: 110,
  rollLeadMapM: 150,
  rollEnemyM: 150,
  rollStopM: 80,
  rollHaltS: 30,
  /** COUNTER-BATTERY: a circle round the fix (its error is up to 60 m each way); one fix is not shelled again for cbRestS. Four guns at three, 40 missions each: 6 rounds in 30 m kill 0.50 of a gun and take 36 % of their strength, 3 rounds in 60 m 0.07 and 20 %. */
  cbR: 30,
  cbRestS: 60,
  cbAskS: 10,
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
 * mission rarely finds a mass, and a counter-battery one never a gun in range; it does no harm and no good yet (docs/STAGE_E_SPEC.md 5.10).
 * Off, the guns pick their targets as ever and a battery is made up only for the player's barrage.
 */
export const FIRE_AB = { on: true, hq: false, defensive: true, preparation: true, rolling: true, counterBattery: true, interdiction: true, beaten: true };

/** Lab / test counters (reset by the caller): missions opened, rounds fired and missions refused, by kind or reason. */
export const FIRE_COUNT = { opened: {} as Record<string, number>, rounds: {} as Record<string, number>, refused: {} as Record<string, number>, tooNear: 0, holdS: 0, holds: 0 };
export function resetFireCount(): void {
  Object.assign(FIRE_COUNT, { opened: {}, rounds: {}, refused: {}, tooNear: 0, holdS: 0, holds: 0 });
}
export const countFire = (m: Record<string, number>, k: string): void => { m[k] = (m[k] ?? 0) + 1; };

/** A line a - b, halfW to each side; a = b: a circle (a square of aim points) of radius halfW. */
export interface FireShape { a: V2; b: V2; halfW: number }
export type FireFail = 'BAD_VALUE' | 'OUT_OF_BOUNDS' | 'NO_GUNS' | 'OUT_OF_RANGE' | 'TOO_CLOSE' | 'NO_AMMO' | 'FIRE_OFF';

export interface FireMission {
  readonly id: number;
  readonly kind: FireKind;
  shape: FireShape;
  /** Preparation: separate places instead of the shape's own aim points. */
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
}

export interface Battery {
  readonly id: number;
  guns: number[];
  post: V2 | null;
  facing: number;
  movedAt: number;
  mission: number | null;
  /** Since when none of its guns has had anything to shoot at. */
  quietAt: number;
}

export interface FireBoard {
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
  /** Sound-ranged places already shelled. */
  shelled: { p: V2; at: number }[];
}

export const createFireBoard = (): FireBoard => ({ seq: 1, missions: [], batteries: [], taskId: 0, auto: true, playerUntil: 0, sp: FIRE.spPerMin, stepAt: 0, groupAt: 0, routeAt: 0, defended: {}, shelled: [] });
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
