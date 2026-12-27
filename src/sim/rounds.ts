import type { Unit } from './types';
import type { World } from './world';

/**
 * 6.0 stage E, few-round weapons (docs/STAGE_E_SPEC.md section 1). `Unit.ammo` stays the main weapon's; grenades and
 * rockets are whole rounds counted beside it (`Unit.nades`, `Unit.rockets`). None of the readers of `Unit.ammo` (supply denial,
 * the walk back to rearm, a truck's list of the needy, mission need) looks at them: a squad out of rockets stays in
 * the line and calls no truck. ONE writer per direction: `spendRound` and `giveRounds` (and `fillRounds` where a unit is made).
 */
export const ROUNDS = {
  grenades: {
    /** Volleys a squad carries (one throw of the squad = one), by unit type; not listed: none. */
    max: { infantry: 6, motor_inf: 6, engineer: 4 } as Readonly<Record<string, number>>,
    /** Supply a round costs, rounds handed to one squad a second, and who hands them out. */
    sp: 0.05,
    perS: 0.5,
    from: ['truck', 'town'] as readonly RoundSource[],
  },
  rockets: {
    /** Rockets a squad with a launcher carries. */
    max: { infantry: 2, motor_inf: 2 } as Readonly<Record<string, number>>,
    sp: 1.5,
    perS: 0.1,
    // (from the towns alone nearly every launcher at the front was empty: a tank had to fear only the first two rockets of a squad's life)
    from: ['truck', 'town'] as readonly RoundSource[],
  },
} as const;

/**
 * Switches (lab: `--ab ROUNDS_AB.grenades=off`): `on` off: the 5.2 rules (13 m throws paid from the magazine, no counters, no rockets);
 * `grenades` off: squads have none (what are they worth?); `rockets` off: no launcher fires; `closeDefence`: defenders throw too.
 */
export const ROUNDS_AB = { on: true, grenades: true, rockets: true, closeDefence: true };

export type RoundKind = 'grenades' | 'rockets';
/** truck: a supply truck or a forward dump; town: an own town, city or capital stock (its muster field too). */
export type RoundSource = 'truck' | 'town';

const have = (u: Unit, kind: RoundKind): number => (kind === 'grenades' ? u.nades : u.rockets);

/** Most rounds of `kind` that `u` can carry (0: it does not carry them). */
export function roundsMax(u: Unit, kind: RoundKind): number {
  if (u.fixed || !ROUNDS_AB.on || !ROUNDS_AB[kind] || (kind === 'rockets' && !u.launcher)) return 0;
  return ROUNDS[kind].max[u.def.id] ?? 0;
}

/** Rounds of `kind` that `u` lacks and `source` hands out. */
export const roundsNeed = (u: Unit, source: RoundSource, kind: RoundKind): number =>
  ROUNDS[kind].from.includes(source) ? Math.max(0, roundsMax(u, kind) - have(u, kind)) : 0;

/** Does `source` have anything to give `u` beside ammunition? */
export const wantsRounds = (u: Unit, source: RoundSource): boolean => roundsNeed(u, source, 'grenades') > 0 || roundsNeed(u, source, 'rockets') > 0;

export const nadesLeft = (u: Unit): number => (ROUNDS_AB.on && ROUNDS_AB.grenades ? u.nades : 0);

/** A squad whose launcher can fire: a round left, not told to hold it (the player's toggle). */
export const rocketReady = (u: Unit): boolean => u.launcher && u.rockets > 0 && !u.holdRockets && ROUNDS_AB.on && ROUNDS_AB.rockets;

/** One round used; false: none left. */
export function spendRound(u: Unit, kind: RoundKind): boolean {
  if (have(u, kind) <= 0) return false;
  if (kind === 'grenades') u.nades--;
  else u.rockets--;
  return true;
}

/** A full load of what the unit carries (match start), or none (a unit fresh from production). */
export function fillRounds(u: Unit, full = true): void {
  u.nades = full ? roundsMax(u, 'grenades') : 0;
  u.rockets = full ? roundsMax(u, 'rockets') : 0;
}

/** Part of a round handed over and paid for so far (one hand-over a second a unit, however many trucks stand round it). */
interface Credit { at: number; grenades: number; rockets: number }
const credits = new WeakMap<Unit, Credit>();

/**
 * One second of `source` handing `u` rounds, out of `budgetSp` supply; returns the supply taken. Ammunition comes first: the
 * callers pass what is left of the second's budget once every unit in reach has had its share of that.
 */
export function giveRounds(world: World, u: Unit, source: RoundSource, budgetSp: number): number {
  if (!wantsRounds(u, source)) return 0;
  let c = credits.get(u);
  if (!c) credits.set(u, (c = { at: -1, grenades: 0, rockets: 0 }));
  if (c.at === world.tick) return 0;
  c.at = world.tick;
  let taken = 0;
  for (const kind of ['grenades', 'rockets'] as const) {
    const need = roundsNeed(u, source, kind);
    if (need <= 0) continue;
    const row = ROUNDS[kind];
    // (paid for as it is handed over: a rocket costs more than a small stock gives out in one second)
    const part = Math.min(row.perS, need - c[kind], Math.max(0, budgetSp - taken) / row.sp);
    if (part <= 0) continue;
    taken += part * row.sp;
    c[kind] += part;
    const n = Math.floor(c[kind] + 1e-9);
    if (n <= 0) continue;
    c[kind] = Math.max(0, c[kind] - n);
    if (kind === 'grenades') u.nades += n;
    else u.rockets += n;
  }
  return taken;
}

/** The counters in one number of the packed unit record (snapshot.ts): grenades 0-15, rockets 0-15, launcher, held. */
export const packRounds = (u: Unit): number => u.nades + 16 * u.rockets + (u.launcher ? 256 : 0) + (u.holdRockets ? 512 : 0);
export function unpackRounds(u: Unit, v: number): void {
  u.nades = v & 15;
  u.rockets = (v >> 4) & 15;
  u.launcher = (v & 256) !== 0;
  u.holdRockets = (v & 512) !== 0;
}
