/**
 * 6.0 COMMAND PRIORITY (docs/AI_DESIGN.md section 1: the one place for the full table). ONE mechanism, one table,
 * behind `ORDER_AB.on`. It has three parts, and nothing else in the sim may rank commands:
 *
 *   1. LEVEL    every command carries a level: low, normal, high, urgent. The player sets it (command `setPriority`;
 *               default normal); the HQ sets its own (`hqLevel`: relief of a pocket and a counter-stroke urgent, a
 *               main effort and the reopening of a supply line high, a holding attack and a shoulder normal, a probe low).
 *   2. COMPARE  who may take a unit, or a scarce means, from whom: BAND first (unitIntent.OWNER_PRIORITY: who gives the
 *               command), then LEVEL, then the OLDER command keeps what it has. A level never lifts a command over a
 *               higher band: nothing of the HQ's beats the player's arrow, no arrow beats a direct order.
 *               TENURE: a higher band takes at once. Against a command of the SAME band that would win by its level
 *               a unit just given to its mission stays `tenureS`, unless that command is urgent (or of a band in
 *               `tenureExempt`). A mission's own re-dealing of its units is never delayed.
 *   3. REFLEX   one slot per unit (`reflex`). A reflex SUSPENDS the command and never changes the owner; it lasts at
 *               least its `minS`; a lower or equal one cannot take the slot from a reflex that is running, so two of
 *               them cannot alternate; the command goes on when the slot is free.
 *
 * This module imports nothing of the sim (unitIntent.ts, the door, reads it).
 */
export type Level = 'low' | 'normal' | 'high' | 'urgent';
export const LEVELS: readonly Level[] = ['low', 'normal', 'high', 'urgent'];

/** Off: levels are all `normal`, no tenure, every reflex may run (the build before the mechanism). */
export const ORDER_AB = { on: true, tenure: true, reflex: true };

export type ReflexKind = 'rout' | 'recallHome' | 'fallBack' | 'shellfire' | 'breakContact' | 'sightLine' | 'rearm' | 'hotSpot';

export const ORDER_PRIORITY = {
  level: { low: 0, normal: 1, high: 2, urgent: 3 } as Record<Level, number>,
  /** A unit given to a mission stays with it this long (s), unless the taker is urgent or of an exempt band. */
  tenureS: 45,
  /** Bands tenure does not hold against: the counter-stroke, the defence of the capital, the player's arrow and direct order. */
  tenureExempt: ['counter', 'home', 'arrow', 'player'] as readonly string[],
  /** A drawn command under this level does not take the capital's last guard (a garrison of the own capital). */
  lastGuardLevel: 'high' as Level,
  /**
   * Reflexes: rank (the higher takes the slot from a lower one at once) and the least time one lasts (s).
   *   rout         broken, surrendering (the morale machine; nothing takes the slot from it)
   *   recallHome   marching back to the capital on the home guard's recall (homeguardUnit.fallBackHome)
   *   fallBack     marching back on the front's fall-back order (behavior.fallingBack)
   *   shellfire    a crew leaves a beaten zone (tacticsCrew.crewReact)
   *   breakContact a squad backs out of a fight it is losing (the ladder)
   *   sightLine    a weapon shifts for a line of sight / of fire
   *   rearm        walking back to a truck or stock
   *   hotSpot      a crew goes to where its front's fight is (crewai.crewPost)
   */
  reflex: {
    rout: { rank: 100, minS: 0 }, recallHome: { rank: 80, minS: 10 }, fallBack: { rank: 70, minS: 8 }, shellfire: { rank: 60, minS: 8 },
    breakContact: { rank: 50, minS: 8 }, sightLine: { rank: 30, minS: 6 }, rearm: { rank: 20, minS: 10 }, hotSpot: { rank: 10, minS: 8 },
  } as Record<ReflexKind, { rank: number; minS: number }>,
  /** Scarce supply: a party's score for the next truck is multiplied by this for its command's level (convoy.pickMission). */
  supplyShare: { low: 0.7, normal: 1, high: 1.3, urgent: 1.7 } as Record<Level, number>,
  /** A reflex that was not asked for this long (s) has ended (thinks come every 0.5 s or so). */
  reflexQuietS: 1.5,
};

/** Counters (lab, tests; reset by the caller). */
export const ORDER_COUNT = { levelTakes: 0, keptByLevel: 0, tenureRefused: 0, lastGuardKept: 0, reflexTaken: 0, reflexRefused: 0, reflexPreempted: 0, shortStays: 0 };

export const levelOn = (l: Level | undefined): Level => (ORDER_AB.on ? l ?? 'normal' : 'normal');
export const levelNum = (l: Level | undefined): number => ORDER_PRIORITY.level[levelOn(l)];
export const isLevel = (x: unknown): x is Level => typeof x === 'string' && (LEVELS as readonly string[]).includes(x);
export const nextLevel = (l: Level | undefined): Level => LEVELS[(LEVELS.indexOf(l ?? 'normal') + 1) % LEVELS.length];

/** One side of a comparison: the band of who commands, the command's level, when it was given (game s). */
export interface Rank { readonly band: number; readonly level?: Level; readonly at?: number }

/**
 * THE comparison. > 0: `a` goes first (it takes, it is served first); < 0: `b`; 0 only for the same command.
 * Band, then level, then the older command.
 */
export function compareRank(a: Rank, b: Rank): number {
  if (a.band !== b.band) return a.band - b.band;
  const l = levelNum(a.level) - levelNum(b.level);
  if (l !== 0) return l;
  return (b.at ?? 0) - (a.at ?? 0);
}

/**
 * May `taker` take from `holder` what the holder has (a unit, a slot, an engineer)? A higher band always; the same band
 * only with a higher level (the older of two equal commands keeps what it has, and so does every command with the
 * mechanism off: equal never took).
 */
export function mayTake(taker: Rank, holder: Rank): boolean {
  if (taker.band !== holder.band) return taker.band > holder.band;
  return ORDER_AB.on && levelNum(taker.level) > levelNum(holder.level);
}

/** Does tenure still hold the unit against this taker? `since`: when its holder got it. */
export function tenureHolds(takerBandName: string, takerLevel: Level | undefined, since: number, now: number): boolean {
  if (!ORDER_AB.on || !ORDER_AB.tenure) return false;
  if (now - since >= ORDER_PRIORITY.tenureS) return false;
  return levelOn(takerLevel) !== 'urgent' && !ORDER_PRIORITY.tenureExempt.includes(takerBandName);
}

/** Sort scarce means' askers: the first is served first. Stable for equal commands by `id`. */
export function byRank<T>(xs: readonly T[], rank: (x: T) => Rank, id: (x: T) => number): T[] {
  return [...xs].sort((p, q) => compareRank(rank(q), rank(p)) || id(p) - id(q));
}

/**
 * The level the HQ gives its own operation (read off the task's own marks; a level somebody set stands). The fields
 * are tasks.Task's; typed loosely so that this module stays at the bottom.
 */
export interface LevelMarks { level?: Level; manual?: boolean; reliefOf?: number; mission?: string; holding?: string; shoulderOf?: number; reopen?: unknown; breakout?: boolean; exploit?: boolean; kind?: string }
export function hqLevel(t: LevelMarks): Level {
  if (!ORDER_AB.on) return 'normal';
  if (t.level) return t.level;
  if (t.manual) return 'normal';
  if (t.reliefOf !== undefined || t.breakout || t.mission === 'counter') return 'urgent';
  if (t.holding === 'probe') return 'low';
  if (t.holding === 'hold' || t.shoulderOf !== undefined) return 'normal';
  if (t.reopen) return 'high';
  if (t.kind === 'axis') return 'high';
  return 'normal';
}

// ---------------------------------------------------------------- reflexes

interface Slot { kind: ReflexKind; since: number; askedAt: number }
const slots = new WeakMap<object, Slot>();

const live = (s: Slot | undefined, now: number): s is Slot =>
  !!s && (now - s.since < ORDER_PRIORITY.reflex[s.kind].minS || now - s.askedAt <= ORDER_PRIORITY.reflexQuietS);

/**
 * A reflex of `kind` wants to run for `u` now. True: it has the slot (it was free, it is this reflex's already, or
 * this one outranks the one in it). False: another reflex is running; do NOT act, the caller falls through to what it
 * would do without this reflex. Call it only when the reflex's own condition holds.
 */
export function reflex(u: object, kind: ReflexKind, now: number): boolean {
  if (!ORDER_AB.on || !ORDER_AB.reflex) return true;
  const s = slots.get(u);
  if (live(s, now)) {
    if (s.kind === kind) { s.askedAt = now; return true; }
    if (ORDER_PRIORITY.reflex[kind].rank <= ORDER_PRIORITY.reflex[s.kind].rank) { ORDER_COUNT.reflexRefused++; return false; }
    ORDER_COUNT.reflexPreempted++;
  }
  slots.set(u, { kind, since: now, askedAt: now });
  ORDER_COUNT.reflexTaken++;
  return true;
}

/** The reflex that suspends `u`'s command now (null: none; the command runs). */
export function reflexOf(u: object, now: number): ReflexKind | null {
  const s = slots.get(u);
  return (ORDER_AB.on && ORDER_AB.reflex) && live(s, now) ? s.kind : null;
}

/** Is a reflex of at least `kind`'s rank running that is not `kind` itself (a command-level mover asks before it sends the unit somewhere)? */
export function suspendedFor(u: object, kind: ReflexKind, now: number): boolean {
  const r = reflexOf(u, now);
  return r !== null && r !== kind && ORDER_PRIORITY.reflex[r].rank >= ORDER_PRIORITY.reflex[kind].rank;
}

/** The capital's last guard: a garrison of the own capital (homeguard.toGuard). A drawn command under `lastGuardLevel` does not take it. */
export const lastGuard = (u: { opRole: string; opObjective: string | null; owner: number }): boolean => u.opRole === 'garrison' && u.opObjective === `hq:${u.owner}`;
/** May a player's drawn command of `level` take `u` (a unit he named)? */
export function drawnMayTake(u: { opRole: string; opObjective: string | null; owner: number }, level: Level | undefined): boolean {
  if (!ORDER_AB.on || !lastGuard(u) || levelNum(level) >= ORDER_PRIORITY.level[ORDER_PRIORITY.lastGuardLevel]) return true;
  ORDER_COUNT.lastGuardKept++;
  return false;
}

/** End the slot (the unit died, was given a direct order: the player's order is no reflex's to suspend). */
export const clearReflex = (u: object): void => { slots.delete(u); };
