import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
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

type Modules = () => Record<string, object>;

/** What this worker took from the cache and put there (mapCache.test.ts: a cache that is off unseen would only be slow). */
export const cacheUse = { read: 0, written: 0 };
let fresh = 0;
/** Source file -> hash of its text as this worker loaded it. */
const loaded = new Map<string, string>();
let rural: Rural | null = null;

/** Everything `make` generates is generated, not read: for a test OF the generation (same seed, same map). */
export function freshMaps<T>(make: () => T): T {
  fresh++;
  try { return make(); } finally { fresh--; }
}

/** Called at the end of every file of the generation. */
export const noteSource = (name: string, hash: string): void => { loaded.set(name, hash); };
/** The private books of countryside.ts, which hold what the terrain's own fields do not. Called by the hook there. */
export const hookRural = (r: Rural): void => { rural = r; };

const used = new Set<string>();

/**
 * Where a map or terrain lies: the directory by the source of the `modules` that make it, the name by what was asked for (`parts`)
 * and by the modules' exported tables as they stand NOW (tests turn switches, COUNTRYSIDE_AB, and change figures).
 */
function fileOf(kind: string, modules: Record<string, object>, parts: (string | Uint8Array)[]): string {
  const source = createHash('sha256').update(process.env.LWG_MAP_CACHE_FORMAT!);
  for (const name of Object.keys(modules)) source.update(`\0${name} ${loaded.get(name)}`);
  const dir = join(process.env.LWG_MAP_CACHE_DIR!, `${kind}-${source.digest('hex').slice(0, 16)}`);
  const key = createHash('sha256').update(JSON.stringify(Object.values(modules).map((m) => Object.entries(m).filter(([, v]) => typeof v !== 'function'))));
  for (const p of parts) key.update('\0').update(p);
  if (!used.has(dir)) {
    used.add(dir);
    try {
      mkdirSync(dir, { recursive: true });
      utimesSync(dir, new Date(), new Date()); // (plugin.ts sweeps what nobody uses)
    } catch { /* no cache then */ }
  }
  return join(dir, key.digest('hex').slice(0, 24));
}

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

/** The cache is a help, never a condition: what cannot be read is generated, what cannot be written is not kept. */
function load<T>(file: string): T | null {
  try {
    if (!existsSync(file)) return null;
    const value = deserialize(inflateSync(readFileSync(file))) as T;
    cacheUse.read++;
    return value;
  } catch {
    return null;
  }
}

/** What a map says, whoever made the object (v8's bytes of a map read back differ from those of the map it was written from). */
function defState({ heightfield, ...rest }: MapDef): (string | Uint8Array)[] {
  return [JSON.stringify(rest), heightfield ? new Uint8Array(heightfield.buffer, heightfield.byteOffset, heightfield.byteLength) : ''];
}

function save(file: string, value: unknown): void {
  const tmp = `${file}.${process.pid}.${Math.floor(performance.now() * 1000)}`;
  try {
    writeFileSync(tmp, deflateSync(serialize(value), { level: 1 })); // (a terrain: 13 MB, 4 MB packed, 0.03 s to read)
    renameSync(tmp, file); // (another worker may be writing the same map: both are the same)
    cacheUse.written++;
  } catch {
    try { rmSync(tmp, { force: true }); } catch { /* left for the sweep */ }
  }
}

export function cachedMap(opt: GenOptions, generate: (opt: GenOptions) => MapDef, modules: Modules): MapDef {
  if (fresh) return generate(opt);
  const { onRailApproach, ...plain } = opt;
  const file = fileOf('map', modules(), [JSON.stringify(plain), String(!!onRailApproach)]);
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
export function hookTerrain(T: { prototype: Terrain }, modules: Modules): void {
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
        const file = fileOf('terrain', modules(), defState(this.def));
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
