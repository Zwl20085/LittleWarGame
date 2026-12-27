import { createHash } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deserialize, serialize } from 'node:v8';
import { deflateSync, inflateSync } from 'node:zlib';
import type { MapDef } from '../../src/sim/mapdef';
import type { GenOptions } from '../../src/sim/mapgen';
import type { Terrain } from '../../src/sim/terrain';

/**
 * The test side of the map cache (what and why: plugin.ts). Imports nothing of src at run time: src/sim modules import THIS.
 */
type Note = Parameters<NonNullable<GenOptions['onRailApproach']>>[0];
interface Rural { statsOf: WeakMap<object, unknown>; wornOf: WeakMap<object, unknown>; lanesOf: WeakMap<object, unknown>; siteOf: WeakMap<object, unknown> }

let fresh = 0;
let tables: () => object[] = () => [];
let rural: Rural | null = null;

/** Everything `make` generates is generated, not read: for a test OF the generation (same seed, same map). */
export function freshMaps<T>(make: () => T): T {
  fresh++;
  try { return make(); } finally { fresh--; }
}

/** The modules the generation is made of (their exported tables are part of every key). Called by the hook in mapgen.ts. */
export const setTables = (t: () => object[]): void => { tables = t; };
/** The private books of countryside.ts, which hold what the terrain's own fields do not. Called by the hook there. */
export const hookRural = (r: Rural): void => { rural = r; };

/** The exported tables as they stand NOW: tests turn switches (COUNTRYSIDE_AB) and change figures. */
function tableState(): string {
  return JSON.stringify(tables().map((mod) => Object.entries(mod).filter(([, v]) => typeof v !== 'function')));
}

const fileOf = (kind: string, ...parts: (string | Uint8Array)[]): string => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p).update('\0');
  return join(process.env.LWG_MAP_CACHE_DIR!, `${kind}-${h.digest('hex').slice(0, 24)}`);
};

/**
 * A typed array out of deserialize is a view into the file's bytes; the game's own arrays own their buffer. (One array under
 * two names stays one: a terrain without rivers has its `heights` as `visualHeights`.)
 */
function own<T extends object>(o: T): T {
  const copies = new Map<unknown, unknown>();
  for (const [k, v] of Object.entries(o)) {
    if (!ArrayBuffer.isView(v)) continue;
    if (!copies.has(v)) copies.set(v, (v as Uint8Array).slice());
    (o as Record<string, unknown>)[k] = copies.get(v);
  }
  return o;
}

function load<T>(file: string): T | null {
  return existsSync(file) ? deserialize(inflateSync(readFileSync(file))) as T : null;
}

/** What a map says, whoever made the object (v8's bytes of a map read back differ from those of the map it was written from). */
function defState({ heightfield, ...rest }: MapDef): (string | Uint8Array)[] {
  return [JSON.stringify(rest), heightfield ? new Uint8Array(heightfield.buffer, heightfield.byteOffset, heightfield.byteLength) : ''];
}

function save(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.${Math.floor(performance.now() * 1000)}`;
  writeFileSync(tmp, deflateSync(serialize(value), { level: 1 })); // (a terrain: 13 MB, 4 MB packed, 0.03 s to read)
  renameSync(tmp, file); // (another worker may be writing the same map: the last one wins, both are the same)
}

export function cachedMap(opt: GenOptions, generate: (opt: GenOptions) => MapDef): MapDef {
  if (fresh) return generate(opt);
  const { onRailApproach, ...plain } = opt;
  const file = fileOf('map', JSON.stringify(plain), String(!!onRailApproach), tableState());
  const hit = load<{ map: MapDef; notes: Note[] }>(file);
  if (hit) {
    for (const n of hit.notes) onRailApproach?.(n);
    return own(hit.map);
  }
  const notes: Note[] = [];
  const map = generate(onRailApproach ? { ...plain, onRailApproach: (n) => { notes.push(n); onRailApproach(n); } } : opt);
  save(file, { map, notes });
  return map;
}

const STEPS = ['buildHeights', 'paintGround', 'carveRivers', 'scatterProps', 'rasterizeBuildings'] as const;
type Steps = Record<(typeof STEPS)[number], () => void>;
interface Kept { fields: Record<string, unknown>; stats: unknown; worn: unknown; lanes: unknown; sites: unknown[] }

/** The constructor of Terrain runs the five STEPS in this order. Known ground: the first fills everything in and the others do nothing. */
export function hookTerrain(T: { prototype: Terrain }): void {
  const proto = T.prototype as unknown as Steps;
  const real = {} as Steps;
  for (const s of STEPS) {
    if (typeof proto[s] !== 'function') throw new Error(`tests/mapCache/store.ts: Terrain has no ${s}() any more; adapt STEPS`);
    real[s] = proto[s];
  }
  const running = new WeakMap<object, { file: string; hit: boolean }>();
  const first = STEPS[0];
  const last = STEPS[STEPS.length - 1];
  for (const s of STEPS) {
    proto[s] = function (this: Terrain): void {
      if (s === first && !fresh) {
        const file = fileOf('terrain', ...defState(this.def), tableState());
        const kept = load<Kept>(file);
        running.set(this, { file, hit: kept !== null });
        if (kept) fill(this, kept);
      }
      const run = running.get(this);
      if (!run?.hit) real[s].call(this);
      if (s === last && run) {
        running.delete(this);
        if (!run.hit) save(run.file, keep(this));
      }
    };
  }
}

function keep(t: Terrain): Kept {
  const { def: _def, ...fields } = t as unknown as Record<string, unknown>;
  return { fields, stats: rural!.statsOf.get(t), worn: rural!.wornOf.get(t), lanes: rural!.lanesOf.get(t), sites: t.buildings.map((b) => rural!.siteOf.get(b)) };
}

function fill(t: Terrain, k: Kept): void {
  Object.assign(t, own(k.fields));
  own(k);
  if (k.stats) rural!.statsOf.set(t, k.stats);
  if (k.worn) rural!.wornOf.set(t, k.worn);
  if (k.lanes) rural!.lanesOf.set(t, k.lanes);
  k.sites.forEach((s, i) => { if (s) rural!.siteOf.set(t.buildings[i], s); });
}
