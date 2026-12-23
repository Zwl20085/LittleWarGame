import { CROSSING } from './crossingTable';
import { overRiver } from './deckGeom';
import type { Bridge } from './terrain';
import type { Unit } from './types';
import type { V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage C: the deck of an engineer pontoon on the terrain, laid and taken away again. `Terrain.addBridge` turns
 * the water under the deck into road cells and appends the deck to `terrain.bridges`; this file keeps what those
 * cells were, so a destroyed pontoon gives the river back exactly (as bridgeCut.ts does for a fixed bridge), and
 * knows which decks are pontoons that stand (their speed row: crossingTable.ts CROSSING.pontoon).
 * No sim logic: engineering.ts (5.0 group pontoons) and pontoon.ts (ordered ones) both lay their decks through it.
 */
interface Laid {
  readonly bridge: Bridge;
  readonly idx: Int32Array;
  readonly ground: Uint8Array;
  readonly height: Float32Array;
  readonly a: V2;
  readonly b: V2;
}

const laid = new WeakMap<World, Map<number, Laid>>();

/** Lay the deck of pontoon `fortId` from bank a to bank b; navigation refreshes round it. */
export function layDeck(world: World, fortId: number, a: V2, b: V2, width: number): void {
  const t = world.terrain;
  const pad = width / 2 + 2 + 2 * t.cell;
  const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - pad) / t.cell));
  const i1 = Math.min(t.nx - 1, Math.ceil((Math.max(a.x, b.x) + pad) / t.cell));
  const j0 = Math.max(0, Math.floor((Math.min(a.z, b.z) - pad) / t.cell));
  const j1 = Math.min(t.nz - 1, Math.ceil((Math.max(a.z, b.z) + pad) / t.cell));
  const w = i1 - i0 + 1;
  const n = w * (j1 - j0 + 1);
  const g0 = new Uint8Array(n);
  const h0 = new Float32Array(n);
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const k = (j - j0) * w + (i - i0);
    g0[k] = t.ground[j * t.nx + i];
    h0[k] = t.heights[j * t.nx + i];
  }
  const before = t.bridges.length;
  t.addBridge(a, b, width);
  const idx: number[] = [];
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const k = (j - j0) * w + (i - i0);
    const c = j * t.nx + i;
    if (t.ground[c] !== g0[k] || t.heights[c] !== h0[k]) idx.push(c);
  }
  const bridge = t.bridges[before];
  if (bridge) {
    let m = laid.get(world);
    if (!m) laid.set(world, (m = new Map()));
    m.set(fortId, {
      bridge, idx: Int32Array.from(idx), a, b,
      ground: Uint8Array.from(idx, (c) => g0[(Math.floor(c / t.nx) - j0) * w + ((c % t.nx) - i0)]),
      height: Float32Array.from(idx, (c) => h0[(Math.floor(c / t.nx) - j0) * w + ((c % t.nx) - i0)]),
    });
    relist(world);
  }
  world.onTerrainChanged?.(a, b);
}

/** Take the deck of pontoon `fortId` away: the river is back as it was; navigation refreshes. Returns the deck, or null (none laid). */
export function liftDeck(world: World, fortId: number): Bridge | null {
  const m = laid.get(world);
  const d = m?.get(fortId);
  if (!m || !d) return null;
  const t = world.terrain;
  d.idx.forEach((c, n) => {
    t.ground[c] = d.ground[n];
    t.heights[c] = d.height[n];
  });
  if (d.idx.length > 0) t.surfaceRev++;
  t.removeBridge(d.bridge);
  m.delete(fortId);
  relist(world);
  world.onTerrainChanged?.(d.a, d.b);
  return d.bridge;
}

/** The standing pontoon decks of a world (usually none). */
export const pontoonDecks = (world: World): readonly Bridge[] => lists.get(world) ?? NONE;
const NONE: readonly Bridge[] = [];
const lists = new WeakMap<World, readonly Bridge[]>();
const relist = (world: World): void => { lists.set(world, [...(laid.get(world)?.values() ?? [])].map((d) => d.bridge)); };

export const hasDeck = (world: World, fortId: number): boolean => laid.get(world)?.has(fortId) ?? false;

/** Speed of `u` on a pontoon deck (the pontoon row of crossingTable.ts; 1 off one). Read by the one speed hook (minefields.mineSpeedMul). */
export function pontoonSpeedMul(world: World, u: Unit): number {
  const decks = pontoonDecks(world);
  if (decks.length === 0) return 1;
  for (const b of decks) {
    if (Math.abs(u.pos.x - b.x) > b.length || Math.abs(u.pos.z - b.z) > b.length) continue;
    if (overRiver(b, u.pos.x, u.pos.z)) return u.def.kind === 'vehicle' ? CROSSING.pontoon.vehicleSpeedMul : CROSSING.pontoon.footSpeedMul;
  }
  return 1;
}

