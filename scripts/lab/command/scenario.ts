import type { GameData } from '../../../src/data/types';
import { DOCTRINE_IDS } from '../../../src/sim/doctrines';
import { BASE_KEYS, baseOf, type BaseScenario } from '../core/family';
import { choice, known, numberOf, obj, type Obj } from '../core/parse';

/**
 * Command scenarios (scripts/lab/scenarios/command): two preset armies on a small map, run by the sim's own step
 * with its HQ and front planners. Places are in metres from the map's middle: x toward faction 1's capital
 * (east), z along the line between the two sides.
 */
export const MAPS = ['open', 'river', 'village'] as const;
export type MapKind = (typeof MAPS)[number];
export const SHAPES = ['blob', 'line'] as const;

export interface Army {
  /** 0: the western side, 1: the eastern side. */
  readonly side: 0 | 1;
  /** Unit id -> how many. */
  readonly units: Readonly<Record<string, number>>;
  /** blob: a filled disc round `at`. line: one rank through `at` along z, `lengthM` long. */
  readonly shape: (typeof SHAPES)[number];
  readonly at: { readonly x: number; readonly z: number };
  readonly lengthM: number;
}

export interface Scenario extends BaseScenario {
  /** open: fields. river: a river down the middle with one bridge (z 0) and one ford (z `fordZ`). village: a neutral village with houses in the middle. */
  readonly map: MapKind;
  readonly riverM: number;
  readonly fordZ: number;
  /** Game seconds run. */
  readonly durationS: number;
  /** Army scale of the match (the HQ's thresholds scale with it); 0: as shipped. */
  readonly armyScale: number;
  /** The doctrine of the western and of the eastern HQ (src/sim/doctrines.ts DOCTRINE_IDS); the same for both unless given. */
  readonly doctrines: readonly [string, string];
  readonly armies: readonly Army[];
}

export const LIMITS = { maxUnits: 320, halfX: 900, halfZ: 700 } as const;
const DEFAULTS = { map: 'open', riverM: 40, fordZ: 400, durationS: 180, armyScale: 0, shape: 'blob', lengthM: 1200 } as const;
const KEYS = new Set([...BASE_KEYS, 'map', 'riverM', 'fordZ', 'durationS', 'armyScale', 'doctrines', 'armies']);
const ARMY_KEYS = new Set(['side', 'units', 'shape', 'at', 'lengthM']);

function army(v: unknown, data: GameData, at: string): Army {
  const o = obj(v, at);
  known(o, ARMY_KEYS, at);
  const units: Record<string, number> = {};
  for (const [id, n] of Object.entries(obj(o.units ?? {}, `${at}.units`))) {
    if (!data.units.has(id)) throw new Error(`${at}.units: unknown unit "${id}"`);
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) throw new Error(`${at}.units.${id}: expected a whole number above 0`);
    units[id] = n;
  }
  if (Object.keys(units).length === 0) throw new Error(`${at}: no units`);
  const p = obj(o.at, `${at}.at`);
  known(p, new Set(['x', 'z']), `${at}.at`);
  const side = numberOf(o, 'side', -1, 0, 1, at);
  if (side !== 0 && side !== 1) throw new Error(`${at}.side: 0 or 1`);
  return {
    side, units, shape: choice(o, 'shape', DEFAULTS.shape, SHAPES, at), lengthM: numberOf(o, 'lengthM', DEFAULTS.lengthM, 40, 2 * LIMITS.halfZ, at),
    at: { x: numberOf(p, 'x', 0, -LIMITS.halfX, LIMITS.halfX, `${at}.at`), z: numberOf(p, 'z', 0, -LIMITS.halfZ, LIMITS.halfZ, `${at}.at`) },
  };
}

function doctrinesOf(v: unknown, at: string): [string, string] {
  if (v === undefined) return ['builder', 'builder'];
  if (!Array.isArray(v) || v.length !== 2 || !v.every((d) => (DOCTRINE_IDS as readonly string[]).includes(d as string))) throw new Error(`${at}.doctrines: expected two of ${DOCTRINE_IDS.join(', ')}`);
  return [v[0] as string, v[1] as string];
}

export const countOf = (a: Army): number => Object.values(a.units).reduce((x, y) => x + y, 0);

export function parseScenario(raw: unknown, data: GameData, group = 'file'): Scenario {
  const o: Obj = obj(raw, 'scenario');
  const base = baseOf({ budgetS: 15, ...o }, 'command', group);
  known(o, KEYS, base.id);
  if (!Array.isArray(o.armies) || o.armies.length === 0) throw new Error(`${base.id}.armies: expected a list of armies`);
  const sc: Scenario = {
    ...base, map: choice(o, 'map', DEFAULTS.map, MAPS, base.id), riverM: numberOf(o, 'riverM', DEFAULTS.riverM, 12, 120, base.id),
    fordZ: numberOf(o, 'fordZ', DEFAULTS.fordZ, -LIMITS.halfZ + 60, LIMITS.halfZ - 60, base.id), durationS: numberOf(o, 'durationS', DEFAULTS.durationS, 20, 300, base.id),
    armyScale: numberOf(o, 'armyScale', DEFAULTS.armyScale, 0, 100, base.id), doctrines: doctrinesOf(o.doctrines, base.id), armies: o.armies.map((a, i) => army(a, data, `${base.id}.armies[${i}]`)),
  };
  const n = sc.armies.reduce((a, g) => a + countOf(g), 0);
  if (n > LIMITS.maxUnits) throw new Error(`${sc.id}: ${n} units, the command lab takes ${LIMITS.maxUnits} (it must stay a run of seconds)`);
  for (const s of [0, 1]) if (!sc.armies.some((a) => a.side === s)) throw new Error(`${sc.id}: side ${s} has no army`);
  return sc;
}
