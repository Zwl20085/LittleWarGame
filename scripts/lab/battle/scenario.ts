import type { GameData, UnitDef } from '../../../src/data/types';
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
}

export interface Scenario {
  readonly id: string;
  readonly group: string;
  readonly note: string;
  /** battle: two sides fight by the unit AI. range: side A stands and shoots at one squad of side B that stays put. */
  readonly mode: 'battle' | 'range';
  readonly terrain: TerrainKind;
  /** Distance between the two lines at the start (m), and how far behind its line a side's artillery stands (m). */
  readonly range: number;
  readonly gunsBack: number;
  /** Longest fight (s from the start). */
  readonly durationS: number;
  readonly a: SideDef;
  readonly b: SideDef;
}

/** Front width one squad or vehicle gets (m), and the numbers a scenario may leave out. */
export const LAYOUT = { spacingM: 22, maxUnits: 60 } as const;
const DEFAULTS = { terrain: 'flat', range: 200, gunsBack: 250, durationS: 240, mode: 'battle' } as const;
const SCENARIO_KEYS = new Set(['id', 'group', 'note', 'mode', 'terrain', 'range', 'gunsBack', 'durationS', 'a', 'b']);
const SIDE_KEYS = new Set(['units', 'budget', 'mix', 'posture', 'cover', 'level', 'buildings', 'ammo']);

type Obj = Record<string, unknown>;

function obj(v: unknown, at: string): Obj {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error(`${at}: expected an object`);
  return v as Obj;
}

function known(o: Obj, keys: ReadonlySet<string>, at: string): void {
  for (const k of Object.keys(o)) if (!keys.has(k)) throw new Error(`${at}: unknown key "${k}" (known: ${[...keys].join(', ')})`);
}

function numberOf(o: Obj, key: string, def: number, lo: number, hi: number, at: string): number {
  const v = o[key] ?? def;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw new Error(`${at}.${key}: expected a number from ${lo} to ${hi}`);
  return v;
}

function choice<T extends string>(o: Obj, key: string, def: T, allowed: readonly T[], at: string): T {
  const v = o[key] ?? def;
  if (!allowed.includes(v as T)) throw new Error(`${at}.${key}: "${String(v)}" is not one of ${allowed.join(', ')}`);
  return v as T;
}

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
  };
}

export function parseScenario(raw: unknown, data: GameData, group = 'file'): Scenario {
  const o = obj(raw, 'scenario');
  if (typeof o.id !== 'string' || !/^[\w.-]+$/.test(o.id)) throw new Error('scenario: "id" must be a word (letters, digits, - _ .)');
  known(o, SCENARIO_KEYS, o.id);
  const sc: Scenario = {
    id: o.id, group: String(o.group ?? group), note: String(o.note ?? ''), mode: choice(o, 'mode', DEFAULTS.mode, ['battle', 'range'] as const, o.id),
    terrain: choice(o, 'terrain', DEFAULTS.terrain, TERRAINS, o.id), range: numberOf(o, 'range', DEFAULTS.range, 5, 600, o.id),
    gunsBack: numberOf(o, 'gunsBack', DEFAULTS.gunsBack, 0, 400, o.id), durationS: numberOf(o, 'durationS', DEFAULTS.durationS, 5, 3600, o.id),
    a: side(o.a, data, 'attack', `${o.id}.a`), b: side(o.b, data, 'hold', `${o.id}.b`),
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
