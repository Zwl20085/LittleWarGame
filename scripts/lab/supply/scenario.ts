import type { GameData } from '../../../src/data/types';
import { BASE_KEYS, baseOf, type BaseScenario } from '../core/family';
import { choice, known, numberOf, obj, type Obj } from '../core/parse';

/**
 * Supply scenarios (scripts/lab/scenarios/supply): one side's stock (its capital), fronts short of ammunition, a
 * truck fleet and the sim's own convoy logic. Places are in metres from the capital: x east along the main road,
 * z across it.
 */
export const RIVERS = ['none', 'bridge', 'two-bridges'] as const;

export interface FrontSpec {
  /** Unit id -> how many. They stand in a block `widthM` wide (z) whose rear rank is at `x`, `gapM` apart. */
  readonly units: Readonly<Record<string, number>>;
  readonly x: number;
  readonly z: number;
  readonly widthM: number;
  readonly gapM: number;
  /** Ammunition at the start (share of a full load). */
  readonly ammo: number;
  /** Share of a full load every unit of the front uses up per minute (a fight that goes on), 0: none. */
  readonly burnPerMin: number;
  /** Mortars / howitzers stand this far behind the line (as crewai puts them in a game: at 0.75 / 0.7 of their range from the enemy). */
  readonly mortarBackM: number;
  readonly howitzerBackM: number;
  /** 6.0 stage D: the front is a PARTY (an arm of an operation: its groups carry an attack task, so supply feeds it as its own mission); from `advanceFromS` it goes east `advanceM` at `advanceSpeed` m/s. */
  readonly party: boolean;
  readonly advanceM: number;
  readonly advanceFromS: number;
  readonly advanceSpeed: number;
}

/** Enemy units standing in a block round a point (for a contested crossing). */
export interface EnemySpec {
  readonly units: Readonly<Record<string, number>>; readonly x: number; readonly z: number;
  /** 6.0 stage D: they appear at `atS` (0: from the start); in a north-south line `lineM` long (0: a block), or on a ring of radius `ringM` round the point with a gap of `gapDeg` degrees toward the capital (closed at `closeAtS`, 0: never). */
  readonly atS: number; readonly lineM: number; readonly ringM: number; readonly gapDeg: number; readonly closeAtS: number;
}

export interface Scenario extends BaseScenario {
  /** bridge: a river crosses the main road `riverX` m from the capital, `riverM` wide; the road's bridge is the only way over. two-bridges: a second road leaves the main road 300 m before the river, crosses it `bridge2Z` m to the side and joins it again 300 m beyond. */
  readonly river: (typeof RIVERS)[number];
  readonly riverX: number;
  readonly riverM: number;
  readonly bridge2Z: number;
  /** The main road's bridge is blown at this second (0: never). */
  readonly blowAtS: number;
  readonly durationS: number;
  /** Army scale of the match (truck load, hand-over rates and area caps scale with it); 0: as shipped. */
  readonly armyScale: number;
  /** Loaded trucks standing at the capital's truck park at the start. */
  readonly trucks: number;
  readonly fronts: readonly FrontSpec[];
  readonly enemy: readonly EnemySpec[];
}

export const LIMITS = { maxUnits: 480, maxX: 3400, maxZ: 800 } as const;
const DEFAULTS = { river: 'none', riverX: 600, riverM: 40, bridge2Z: 400, durationS: 420, armyScale: 0, widthM: 200, gapM: 10, ammo: 0.6, burnPerMin: 0 } as const;
const KEYS = new Set([...BASE_KEYS, 'river', 'riverX', 'riverM', 'bridge2Z', 'blowAtS', 'durationS', 'armyScale', 'trucks', 'fronts', 'enemy']);
const FRONT_KEYS = new Set(['units', 'x', 'z', 'widthM', 'gapM', 'ammo', 'burnPerMin', 'party', 'advanceM', 'advanceFromS', 'advanceSpeed', 'mortarBackM', 'howitzerBackM']);
const ENEMY_KEYS = new Set(['units', 'x', 'z', 'atS', 'lineM', 'ringM', 'gapDeg', 'closeAtS']);

function unitsOf(v: unknown, data: GameData, at: string): Record<string, number> {
  const units: Record<string, number> = {};
  for (const [id, n] of Object.entries(obj(v ?? {}, `${at}.units`))) {
    if (!data.units.has(id)) throw new Error(`${at}.units: unknown unit "${id}"`);
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) throw new Error(`${at}.units.${id}: expected a whole number above 0`);
    units[id] = n;
  }
  if (Object.keys(units).length === 0) throw new Error(`${at}: no units`);
  return units;
}

function front(v: unknown, data: GameData, at: string): FrontSpec {
  const o = obj(v, at);
  known(o, FRONT_KEYS, at);
  return {
    units: unitsOf(o.units, data, at), x: numberOf(o, 'x', NaN, 300, LIMITS.maxX, at), z: numberOf(o, 'z', 0, -LIMITS.maxZ, LIMITS.maxZ, at),
    widthM: numberOf(o, 'widthM', DEFAULTS.widthM, 20, 1400, at), gapM: numberOf(o, 'gapM', DEFAULTS.gapM, 4, 60, at),
    ammo: numberOf(o, 'ammo', DEFAULTS.ammo, 0, 1, at), burnPerMin: numberOf(o, 'burnPerMin', DEFAULTS.burnPerMin, 0, 2, at), mortarBackM: numberOf(o, 'mortarBackM', 0, 0, 600, at), howitzerBackM: numberOf(o, 'howitzerBackM', 0, 0, 600, at),
    party: o.party === true || numberOf(o, 'advanceM', 0, 0, 3000, at) > 0, advanceM: numberOf(o, 'advanceM', 0, 0, 3000, at), advanceFromS: numberOf(o, 'advanceFromS', 0, 0, 1200, at), advanceSpeed: numberOf(o, 'advanceSpeed', 1.2, 0.2, 10, at),
  };
}

function enemy(v: unknown, data: GameData, at: string): EnemySpec {
  const o = obj(v, at);
  known(o, ENEMY_KEYS, at);
  return {
    units: unitsOf(o.units, data, at), x: numberOf(o, 'x', NaN, 300, LIMITS.maxX, at), z: numberOf(o, 'z', 0, -LIMITS.maxZ, LIMITS.maxZ, at),
    atS: numberOf(o, 'atS', 0, 0, 1200, at), lineM: numberOf(o, 'lineM', 0, 0, 2000, at), ringM: numberOf(o, 'ringM', 0, 0, 800, at), gapDeg: numberOf(o, 'gapDeg', 0, 0, 180, at), closeAtS: numberOf(o, 'closeAtS', 0, 0, 1200, at),
  };
}

export const countOf = (u: Readonly<Record<string, number>>): number => Object.values(u).reduce((a, b) => a + b, 0);

export function parseScenario(raw: unknown, data: GameData, group = 'file'): Scenario {
  const o: Obj = obj(raw, 'scenario');
  const base = baseOf({ budgetS: 15, ...o }, 'supply', group);
  known(o, KEYS, base.id);
  if (!Array.isArray(o.fronts) || o.fronts.length === 0) throw new Error(`${base.id}.fronts: expected a list of fronts`);
  if (o.enemy !== undefined && !Array.isArray(o.enemy)) throw new Error(`${base.id}.enemy: expected a list`);
  const sc: Scenario = {
    ...base, river: choice(o, 'river', DEFAULTS.river, RIVERS, base.id), riverX: numberOf(o, 'riverX', DEFAULTS.riverX, 350, LIMITS.maxX, base.id), riverM: numberOf(o, 'riverM', DEFAULTS.riverM, 12, 120, base.id), bridge2Z: numberOf(o, 'bridge2Z', DEFAULTS.bridge2Z, -700, 700, base.id), blowAtS: numberOf(o, 'blowAtS', 0, 0, 1200, base.id),
    durationS: numberOf(o, 'durationS', DEFAULTS.durationS, 30, 1200, base.id), armyScale: numberOf(o, 'armyScale', DEFAULTS.armyScale, 0, 100, base.id), trucks: numberOf(o, 'trucks', NaN, 1, 120, base.id),
    fronts: o.fronts.map((f, i) => front(f, data, `${base.id}.fronts[${i}]`)), enemy: ((o.enemy as unknown[] | undefined) ?? []).map((e, i) => enemy(e, data, `${base.id}.enemy[${i}]`)),
  };
  const n = sc.trucks + sc.fronts.reduce((a, f) => a + countOf(f.units), 0) + sc.enemy.reduce((a, e) => a + countOf(e.units), 0);
  if (n > LIMITS.maxUnits) throw new Error(`${sc.id}: ${n} units, the supply lab takes ${LIMITS.maxUnits} (it must stay a run of seconds)`);
  return sc;
}
