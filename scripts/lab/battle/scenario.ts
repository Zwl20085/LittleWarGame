import type { GameData, UnitDef } from '../../../src/data/types';
import { BASE_KEYS, baseOf, type BaseScenario } from '../core/family';
import { choice, known, numberOf, obj, type Obj } from '../core/parse';
import { TERRAINS, type TerrainKind } from './arena';

/** Scenario files: plain JSON, one scenario or a list per file (scripts/lab/scenarios, .probe/5.2/lab/README.md). */
export const COVERS = ['open', 'field_cover', 'trench'] as const;
export type Cover = (typeof COVERS)[number];
export const POSTURES = ['attack', 'hold'] as const;
export type Posture = (typeof POSTURES)[number];

/** `kind`: any structure of rules.json construction.defensive.structures; `crew`: the unit that mans it from the start. */
export interface Building { readonly kind: string; readonly n: number; readonly crew?: string }

export interface SideDef {
  /** Unit id -> how many; or `budget` (P + M) shared out by `mix` (unit id -> share of the money). */
  readonly units: Readonly<Record<string, number>>;
  readonly budget: number;
  readonly mix: Readonly<Record<string, number>>;
  readonly posture: Posture;
  readonly cover: Cover;
  /** Trench level (Fort.tier): 0 = as dug, 1 = fortified, ... */
  readonly level: number;
  readonly buildings: readonly Building[];
  /** Ammunition at the start (1 = full load). */
  readonly ammo: number;
  /** Stage E: every unit's hull is turned this many degrees off "nose to the enemy" at the start (90: side on, 180: tail on). */
  readonly facing: number;
  /** Stage E: the last `flankN` line units stand `flankDeg` degrees round the enemy line's centre (same distance), nose to it. */
  readonly flankN: number;
  readonly flankDeg: number;
  /** Stage E: crew-served weapons are set up at the start (a prepared position), not packed. */
  readonly ready: boolean;
  /** Stage E: how many of the side's rifle squads carry a rocket launcher (0; -1: one in three, ROCKET.share), and grenades at the start (-1: a full load). */
  readonly launchers: number;
  readonly nades: number;
  /** Suppression of the line units at the start (0-100): held down by a barrage that has just lifted. */
  readonly suppressed: number;
  /** Front width per line unit (m): LAYOUT.spacingM unless given (spreading out is the counter to shells). */
  readonly spacingM: number;
}

export interface Scenario extends BaseScenario {
  /** battle: two sides fight by the unit AI. range: side A stands and shoots at one squad of side B that stays put. */
  readonly mode: 'battle' | 'range';
  readonly terrain: TerrainKind;
  /** Distance between the two lines at the start (m), and how far behind its line a side's artillery stands (m). */
  readonly range: number;
  readonly gunsBack: number;
  /** Longest fight (s from the start). */
  readonly durationS: number;
  /** Meter the artillery: kills by arm, the guns' time (core/fires.ts). */
  readonly fires: boolean;
  /** Keep a war record (scripts/lab/record); --record sets it. */
  readonly record: boolean;
  readonly a: SideDef;
  readonly b: SideDef;
}

/** Front width one squad or vehicle gets (m), and the numbers a scenario may leave out. */
export const LAYOUT = { spacingM: 22, maxUnits: 60 } as const;
const DEFAULTS = { terrain: 'flat', range: 200, gunsBack: 250, durationS: 240, mode: 'battle' } as const;
const SCENARIO_KEYS = new Set([...BASE_KEYS, 'mode', 'terrain', 'range', 'gunsBack', 'durationS', 'fires', 'record', 'a', 'b']);
const SIDE_KEYS = new Set(['units', 'budget', 'mix', 'posture', 'cover', 'level', 'buildings', 'ammo', 'facing', 'flankN', 'flankDeg', 'ready', 'launchers', 'nades', 'suppressed', 'spacingM']);

function counts(o: Obj, key: string, data: GameData, at: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, n] of Object.entries(obj(o[key] ?? {}, `${at}.${key}`))) {
    if (!data.units.has(id)) throw new Error(`${at}.${key}: unknown unit "${id}"`);
    if (typeof n !== 'number' || !(n > 0)) throw new Error(`${at}.${key}.${id}: expected a number above 0`);
    if (key === 'units' && !Number.isInteger(n)) throw new Error(`${at}.${key}.${id}: expected a whole number`);
    out[id] = n;
  }
  return out;
}

function buildings(o: Obj, data: GameData, at: string): Building[] {
  const kinds = data.rules.construction.defensive.structures.map((s) => s.id);
  const list = o.buildings ?? [];
  if (!Array.isArray(list)) throw new Error(`${at}.buildings: expected a list`);
  return list.map((raw, i) => {
    const where = `${at}.buildings[${i}]`;
    const b = obj(raw, where);
    known(b, new Set(['kind', 'n', 'crew']), where);
    if (b.kind === undefined) throw new Error(`${where}.kind is missing`);
    if (b.crew !== undefined && !data.units.has(String(b.crew))) throw new Error(`${where}.crew: unknown unit "${String(b.crew)}"`);
    return { kind: choice<string>(b, 'kind', '', kinds, where), n: numberOf(b, 'n', 1, 1, 20, where), ...(b.crew !== undefined ? { crew: String(b.crew) } : {}) };
  });
}

function side(v: unknown, data: GameData, posture: Posture, at: string): SideDef {
  const o = obj(v, at);
  known(o, SIDE_KEYS, at);
  const units = counts(o, 'units', data, at);
  const mix = counts(o, 'mix', data, at);
  const budget = numberOf(o, 'budget', 0, 0, 1e6, at);
  if ((budget > 0) !== (Object.keys(mix).length > 0)) throw new Error(`${at}: "budget" and "mix" go together`);
  const list = buildings(o, data, at);
  if (budget === 0 && Object.keys(units).length === 0 && !list.some((b) => b.crew)) throw new Error(`${at}: no units`);
  return {
    units, mix, budget, buildings: list, posture: choice(o, 'posture', posture, POSTURES, at), cover: choice(o, 'cover', 'open', COVERS, at),
    level: numberOf(o, 'level', 0, 0, 10, at), ammo: numberOf(o, 'ammo', 1, 0, 1, at),
    facing: numberOf(o, 'facing', 0, -180, 180, at), flankN: numberOf(o, 'flankN', 0, 0, 60, at), flankDeg: numberOf(o, 'flankDeg', 90, -180, 180, at), ready: o.ready === true, launchers: numberOf(o, 'launchers', 0, -1, 60, at), nades: numberOf(o, 'nades', -1, -1, 15, at), suppressed: numberOf(o, 'suppressed', 0, 0, 100, at), spacingM: numberOf(o, 'spacingM', LAYOUT.spacingM, 5, 120, at),
  };
}

export function parseScenario(raw: unknown, data: GameData, group = 'file'): Scenario {
  const o = obj(raw, 'scenario');
  const base = baseOf(o, 'combat', group);
  known(o, SCENARIO_KEYS, base.id);
  const sc: Scenario = {
    ...base, mode: choice(o, 'mode', DEFAULTS.mode, ['battle', 'range'] as const, base.id),
    terrain: choice(o, 'terrain', DEFAULTS.terrain, TERRAINS, base.id), range: numberOf(o, 'range', DEFAULTS.range, 5, 600, base.id),
    gunsBack: numberOf(o, 'gunsBack', DEFAULTS.gunsBack, 0, 400, base.id), durationS: numberOf(o, 'durationS', DEFAULTS.durationS, 5, 3600, base.id), fires: o.fires === true, record: o.record === true,
    a: side(o.a, data, 'attack', `${base.id}.a`), b: side(o.b, data, 'hold', `${base.id}.b`),
  };
  if (sc.mode === 'range' && roster(sc.b, data).length !== 1) throw new Error(`${sc.id}: mode "range" needs exactly one unit on side b`);
  return sc;
}

/** A file's scenarios: one object or a list; ids unique. */
export function parseScenarios(json: string, data: GameData, group: string): Scenario[] {
  const raw = JSON.parse(json) as unknown;
  const list = (Array.isArray(raw) ? raw : [raw]).map((r) => parseScenario(r, data, group));
  const seen = new Set<string>();
  for (const s of list) {
    if (seen.has(s.id)) throw new Error(`${group}: scenario "${s.id}" appears twice`);
    seen.add(s.id);
  }
  return list;
}

export const costOf = (d: UnitDef): number => d.costP + d.costM;

/** The units of a side in line order (building crews last, not included here). A budget buys the nearest whole number of each type, at least one. */
export function roster(s: SideDef, data: GameData): string[] {
  const shares = Object.values(s.mix).reduce((x, y) => x + y, 0);
  const bought = Object.entries(s.mix).map(([id, k]): [string, number] => [id, Math.max(1, Math.round((s.budget * k) / shares / costOf(data.units.get(id)!)))]);
  const all = [...Object.entries(s.units), ...bought].flatMap(([id, n]) => Array.from({ length: n }, () => id));
  if (all.length > LAYOUT.maxUnits) throw new Error(`a side has ${all.length} units, the lab field holds ${LAYOUT.maxUnits}`);
  return all;
}
