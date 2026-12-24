import type { GameData } from '../../../src/data/types';
import { DOCTRINE_IDS } from '../../../src/sim/doctrines';
import { BASE_KEYS, baseOf, type BaseScenario } from '../core/family';
import { choice, known, numberOf, obj, type Obj } from '../core/parse';

/**
 * Command scenarios (scripts/lab/scenarios/command): two preset armies on a small map, run by the sim's own step
 * with its HQ and front planners. Places are in metres from the map's middle: x toward faction 1's capital
 * (east), z along the line between the two sides.
 */
export const MAPS = ['open', 'river', 'village', 'wide', 'hills'] as const;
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
  /** A "hold here" detachment: its units are under a standing direct order (manual, behaviour hold) and stay where they were put, whatever happens round them (a body that lets itself be cut off: a real pocket). */
  readonly passive: boolean;
}

export interface Scenario extends BaseScenario {
  /** open: fields. river: a river down the middle with one bridge (z 0) and one ford (z `fordZ`). village: a neutral village with houses in the middle. */
  readonly map: MapKind;
  readonly riverM: number;
  readonly fordZ: number;
  /** Game seconds run. */
  readonly durationS: number;
  /** 6.0 stage D: real supply: ammunition is NOT put back every second (there are no trucks: what the units carry is all they have), and every unit starts with `startAmmo` of a load. An arm then culminates and the HQ's reaction can be watched. */
  /** 6.0 stage D: the economy runs: units are produced (nothing is paused) and the treasuries are NOT put back; with realSupply the supply is bought. The economy columns then mean something. */
  readonly production: boolean;
  readonly realSupply: boolean;
  readonly startAmmo: number;
  /** Every own place's stock at the start, as a share of its cap (-1: as the game seeds it). 1 = full: the supply spend is then what the army uses, not what fills the stores. */
  readonly startStock: number;
  /** Game second the run starts at (unlock times count from 0). Below 60 it is the opening of a match: no gun is unlocked yet. */
  readonly startS: number;
  /** Army scale of the match (the HQ's thresholds scale with it); 0: as shipped. */
  readonly armyScale: number;
  /** A war in its middle: the two-sided match is NOT read as the end-game duel (warFocus FOCUS_AB off for the run: no duel leader with a capital offensive, no trailer that contracts onto its capital). */
  readonly midWar: boolean;
  /** The doctrine of the western and of the eastern HQ (src/sim/doctrines.ts DOCTRINE_IDS); the same for both unless given. */
  readonly doctrines: readonly [string, string];
  /** Meter the artillery: kills by arm, the guns' time (core/fires.ts). */
  readonly fires: boolean;
  /** Keep a war record (scripts/lab/record); --record sets it. */
  readonly record: boolean;
  readonly armies: readonly Army[];
  /** Places whose owner differs from the arena's (place id -> side): a salient. Ids: v<side>_<0..4> north to south. */
  readonly placeOwners: Readonly<Record<string, number>>;
  /** Scripted operations (the same calls the HQ's planner makes): at `atS`, `side` attacks with `share` of its attack force. */
  readonly orders: readonly Order[];
}

/** axis: from `from` to `to`. pincer: two arms from `from` and `from2` that meet at `to`. Metres from the map's middle. */
export interface Order {
  readonly side: 0 | 1;
  readonly atS: number;
  readonly kind: 'axis' | 'pincer';
  readonly from: { readonly x: number; readonly z: number };
  readonly from2: { readonly x: number; readonly z: number };
  readonly to: { readonly x: number; readonly z: number };
  readonly share: number;
}

/** (halfZ: of the `wide` map; a scenario on the 1600 m maps keeps within 700) */
export const LIMITS = { maxUnits: 320, halfX: 900, halfZ: 1500 } as const;
const DEFAULTS = { map: 'open', riverM: 40, fordZ: 400, durationS: 180, startS: 300, armyScale: 0, shape: 'blob', lengthM: 1200 } as const;
const KEYS = new Set([...BASE_KEYS, 'map', 'riverM', 'fordZ', 'durationS', 'armyScale', 'doctrines', 'armies', 'placeOwners', 'orders', 'realSupply', 'startAmmo', 'production', 'midWar', 'startStock', 'startS', 'fires', 'record']);
const ORDER_KEYS = new Set(['side', 'atS', 'kind', 'from', 'from2', 'to', 'share']);
const ARMY_KEYS = new Set(['side', 'units', 'shape', 'at', 'lengthM', 'passive']);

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
    side, units, passive: o.passive === true, shape: choice(o, 'shape', DEFAULTS.shape, SHAPES, at), lengthM: numberOf(o, 'lengthM', DEFAULTS.lengthM, 40, 2 * LIMITS.halfZ, at),
    at: { x: numberOf(p, 'x', 0, -LIMITS.halfX, LIMITS.halfX, `${at}.at`), z: numberOf(p, 'z', 0, -LIMITS.halfZ, LIMITS.halfZ, `${at}.at`) },
  };
}

function doctrinesOf(v: unknown, at: string): [string, string] {
  if (v === undefined) return ['builder', 'builder'];
  if (!Array.isArray(v) || v.length !== 2 || !v.every((d) => (DOCTRINE_IDS as readonly string[]).includes(d as string))) throw new Error(`${at}.doctrines: expected two of ${DOCTRINE_IDS.join(', ')}`);
  return [v[0] as string, v[1] as string];
}

function order(v: unknown, at: string): Order {
  const o = obj(v, at);
  known(o, ORDER_KEYS, at);
  const pt = (k: string): { x: number; z: number } => {
    const p = obj(o[k] ?? {}, `${at}.${k}`);
    return { x: numberOf(p, 'x', 0, -1400, 1400, `${at}.${k}`), z: numberOf(p, 'z', 0, -LIMITS.halfZ, LIMITS.halfZ, `${at}.${k}`) };
  };
  const side = numberOf(o, 'side', 0, 0, 1, at);
  return { side: side === 1 ? 1 : 0, atS: numberOf(o, 'atS', 20, 0, 300, at), kind: choice(o, 'kind', 'axis', ['axis', 'pincer'] as const, at), from: pt('from'), from2: pt('from2'), to: pt('to'), share: numberOf(o, 'share', 0.6, 0.05, 1, at) };
}

function owners(v: unknown, at: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, n] of Object.entries(obj(v ?? {}, at))) {
    if (!/^v[01]_[0-4]$/.test(id) || (n !== 0 && n !== 1)) throw new Error(`${at}.${id}: expected v<0|1>_<0..4>: 0 or 1`);
    out[id] = n;
  }
  return out;
}

export const countOf = (a: Army): number => Object.values(a.units).reduce((x, y) => x + y, 0);

export function parseScenario(raw: unknown, data: GameData, group = 'file'): Scenario {
  const o: Obj = obj(raw, 'scenario');
  const base = baseOf({ budgetS: 15, ...o }, 'command', group);
  known(o, KEYS, base.id);
  if (!Array.isArray(o.armies) || o.armies.length === 0) throw new Error(`${base.id}.armies: expected a list of armies`);
  const sc: Scenario = {
    ...base, map: choice(o, 'map', DEFAULTS.map, MAPS, base.id), riverM: numberOf(o, 'riverM', DEFAULTS.riverM, 12, 120, base.id),
    fordZ: numberOf(o, 'fordZ', DEFAULTS.fordZ, -LIMITS.halfZ + 60, LIMITS.halfZ - 60, base.id), durationS: numberOf(o, 'durationS', DEFAULTS.durationS, 20, 480, base.id), realSupply: o.realSupply === true, production: o.production === true, midWar: o.midWar === true, startAmmo: numberOf(o, 'startAmmo', 1, 0, 1, base.id), startStock: numberOf(o, 'startStock', -1, -1, 1, base.id), startS: numberOf(o, 'startS', DEFAULTS.startS, 0, 3600, base.id),
    armyScale: numberOf(o, 'armyScale', DEFAULTS.armyScale, 0, 100, base.id), doctrines: doctrinesOf(o.doctrines, base.id), armies: o.armies.map((a, i) => army(a, data, `${base.id}.armies[${i}]`)),
    fires: o.fires === true, record: o.record === true, placeOwners: owners(o.placeOwners, `${base.id}.placeOwners`), orders: Array.isArray(o.orders) ? o.orders.map((x, i) => order(x, `${base.id}.orders[${i}]`)) : [],
  };
  const n = sc.armies.reduce((a, g) => a + countOf(g), 0);
  if (n > LIMITS.maxUnits) throw new Error(`${sc.id}: ${n} units, the command lab takes ${LIMITS.maxUnits} (it must stay a run of seconds)`);
  for (const s of [0, 1]) if (!sc.armies.some((a) => a.side === s)) throw new Error(`${sc.id}: side ${s} has no army`);
  return sc;
}
