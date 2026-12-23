import type { GameData } from '../../../src/data/types';
import { BASE_KEYS, baseOf, type BaseScenario } from '../core/family';
import { choice, known, numberOf, obj, type Obj } from '../core/parse';

/**
 * Movement scenarios (scripts/lab/scenarios/movement): columns drive and walk across a small map with a road,
 * a river, a bridge and a ford, or through a crossroads. Places are in metres from the map's middle: x along
 * the west-east road, z across it (the river and the second road run along z).
 */
export const MAPS = ['bridge', 'ford', 'stretch', 'junction'] as const;
export type MapKind = (typeof MAPS)[number];

export interface Point { readonly x: number; readonly z: number }

/** A column: it stands on `from` (its head) and stretches away from `to`; every unit is ordered to its place of a block around `to`. */
export interface Group {
  /** Unit id -> how many, in column order (the first type leads). */
  readonly units: Readonly<Record<string, number>>;
  readonly from: Point;
  readonly to: Point;
  /** Units side by side in the column, and the distance between its rows (m). */
  readonly abreast: number;
  readonly gapM: number;
}

export interface Scenario extends BaseScenario {
  /**
   * bridge: one road bridge over the river. ford: the same, and a ford point `fordZ` m down the river. stretch: a wide deep river,
   * narrow (`riverM`) at the bridge and along one fordable stretch `fordLenM` long around `fordZ`. junction: two roads cross, no river.
   */
  readonly map: MapKind;
  readonly riverM: number;
  readonly fordZ: number;
  /** `stretch` only: the width of the deep water (m) and the length of the fordable stretch along the river (m). */
  readonly wideM: number;
  readonly fordLenM: number;
  /** Longest run (game s). */
  readonly durationS: number;
  /** A unit has arrived this close to its place (m). */
  readonly arriveM: number;
  readonly groups: readonly Group[];
}

export const LIMITS = { maxUnits: 160, halfX: 600, halfZ: 420 } as const;
const DEFAULTS = { map: 'bridge', riverM: 40, fordZ: 220, wideM: 110, fordLenM: 250, durationS: 420, arriveM: 30, abreast: 2, gapM: 10 } as const;
const KEYS = new Set([...BASE_KEYS, 'map', 'riverM', 'fordZ', 'wideM', 'fordLenM', 'durationS', 'arriveM', 'groups']);
const GROUP_KEYS = new Set(['units', 'from', 'to', 'abreast', 'gapM']);

function point(v: unknown, at: string): Point {
  const o = obj(v, at);
  known(o, new Set(['x', 'z']), at);
  return { x: numberOf(o, 'x', 0, -LIMITS.halfX, LIMITS.halfX, at), z: numberOf(o, 'z', 0, -LIMITS.halfZ, LIMITS.halfZ, at) };
}

function group(v: unknown, data: GameData, at: string): Group {
  const o = obj(v, at);
  known(o, GROUP_KEYS, at);
  const units: Record<string, number> = {};
  for (const [id, n] of Object.entries(obj(o.units ?? {}, `${at}.units`))) {
    if (!data.units.has(id)) throw new Error(`${at}.units: unknown unit "${id}"`);
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) throw new Error(`${at}.units.${id}: expected a whole number above 0`);
    units[id] = n;
  }
  if (Object.keys(units).length === 0) throw new Error(`${at}: no units`);
  const g: Group = { units, from: point(o.from, `${at}.from`), to: point(o.to, `${at}.to`), abreast: numberOf(o, 'abreast', DEFAULTS.abreast, 1, 6, at), gapM: numberOf(o, 'gapM', DEFAULTS.gapM, 4, 60, at) };
  if (Math.hypot(g.to.x - g.from.x, g.to.z - g.from.z) < 50) throw new Error(`${at}: "from" and "to" are less than 50 m apart`);
  return g;
}

export const countOf = (g: Group): number => Object.values(g.units).reduce((a, b) => a + b, 0);

export function parseScenario(raw: unknown, data: GameData, group_ = 'file'): Scenario {
  const o: Obj = obj(raw, 'scenario');
  const base = baseOf(o, 'movement', group_);
  known(o, KEYS, base.id);
  if (!Array.isArray(o.groups) || o.groups.length === 0) throw new Error(`${base.id}.groups: expected a list of columns`);
  const sc: Scenario = {
    ...base, map: choice(o, 'map', DEFAULTS.map, MAPS, base.id), riverM: numberOf(o, 'riverM', DEFAULTS.riverM, 12, 120, base.id),
    fordZ: numberOf(o, 'fordZ', DEFAULTS.fordZ, -LIMITS.halfZ + 60, LIMITS.halfZ - 60, base.id),
    wideM: numberOf(o, 'wideM', DEFAULTS.wideM, 12, 160, base.id), fordLenM: numberOf(o, 'fordLenM', DEFAULTS.fordLenM, 40, 400, base.id), durationS: numberOf(o, 'durationS', DEFAULTS.durationS, 10, 900, base.id),
    arriveM: numberOf(o, 'arriveM', DEFAULTS.arriveM, 5, 100, base.id), groups: o.groups.map((g, i) => group(g, data, `${base.id}.groups[${i}]`)),
  };
  const n = sc.groups.reduce((a, g) => a + countOf(g), 0);
  if (n > LIMITS.maxUnits) throw new Error(`${sc.id}: ${n} units, the movement lab takes ${LIMITS.maxUnits} (it must stay a run of seconds)`);
  return sc;
}
