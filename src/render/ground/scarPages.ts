import type { Bounds } from './scarMarks';

/**
 * Addressing of the scar map's two levels.
 *
 * Coarse: one render target over the whole map (every mark, forever).
 * Fine: a toroidal window of `n` x `n` square tiles around the camera, held in one atlas of
 * `n * tileTexels` texels per side. World tile (tx, tz) always lives in slot (tx mod n, tz mod n),
 * so the shader samples the atlas with `fract(world / (n * tile))` and REPEAT wrapping, with no
 * page table: neighbouring world tiles are neighbouring slots, bilinear filtering is seamless.
 * When the window moves, only the tiles that enter are redrawn (from the mark log).
 */

export interface TileId {
  readonly tx: number;
  readonly tz: number;
}

export interface FineLayout {
  /** Tile side (m). */
  readonly tile: number;
  /** Tiles per window side. */
  readonly n: number;
  /** Tiles across the map in x and z (the window never leaves the map). */
  readonly tilesX: number;
  readonly tilesZ: number;
}

/** Non-negative modulo. */
export function wrap(v: number, n: number): number {
  return ((v % n) + n) % n;
}

export function fineLayout(mapW: number, mapD: number, tile: number, n: number): FineLayout {
  return { tile, n, tilesX: Math.max(1, Math.ceil(mapW / tile)), tilesZ: Math.max(1, Math.ceil(mapD / tile)) };
}

export function tileOfPoint(x: number, z: number, tile: number): TileId {
  return { tx: Math.floor(x / tile), tz: Math.floor(z / tile) };
}

/** Slot index (0 .. n*n-1, row-major by z) of a world tile. */
export function slotOf(t: TileId, n: number): number {
  return wrap(t.tz, n) * n + wrap(t.tx, n);
}

/** Slot rectangle in atlas texels: [x, y, w, h] (y along world z). */
export function slotRect(slot: number, n: number, tileTexels: number): readonly [number, number, number, number] {
  return [(slot % n) * tileTexels, Math.floor(slot / n) * tileTexels, tileTexels, tileTexels];
}

/**
 * First tile of the window around (cx, cz): the camera sits in the middle of the window, which
 * is clamped to the map (a map smaller than the window starts at tile 0).
 */
export function windowOrigin(cx: number, cz: number, L: FineLayout): TileId {
  const fit = (c: number, tiles: number): number => {
    const t0 = Math.floor(c / L.tile - L.n / 2 + 0.5);
    return Math.max(0, Math.min(t0, tiles - L.n));
  };
  return { tx: fit(cx, L.tilesX), tz: fit(cz, L.tilesZ) };
}

/** Every tile of the window starting at `o`. */
export function windowTiles(o: TileId, n: number): TileId[] {
  const out: TileId[] = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) out.push({ tx: o.tx + i, tz: o.tz + j });
  return out;
}

/** Is world tile `t` inside the window starting at `o`? */
export function inWindow(t: TileId, o: TileId, n: number): boolean {
  return t.tx >= o.tx && t.tx < o.tx + n && t.tz >= o.tz && t.tz < o.tz + n;
}

/** Tiles of the window at `next` that the window at `prev` did not hold (null: all of them). */
export function enteringTiles(prev: TileId | null, next: TileId, n: number): TileId[] {
  return windowTiles(next, n).filter((t) => !prev || !inWindow(t, prev, n));
}

/** Tiles (of side `tile`) that bounds `b` overlaps, clipped to the map's tile range. */
export function tilesInBounds(b: Bounds, tile: number, tilesX: number, tilesZ: number): TileId[] {
  const x0 = Math.max(0, Math.floor(b[0] / tile));
  const z0 = Math.max(0, Math.floor(b[1] / tile));
  const x1 = Math.min(tilesX - 1, Math.floor(b[2] / tile));
  const z1 = Math.min(tilesZ - 1, Math.floor(b[3] / tile));
  const out: TileId[] = [];
  for (let tz = z0; tz <= z1; tz++) for (let tx = x0; tx <= x1; tx++) out.push({ tx, tz });
  return out;
}

/** Integer key of a tile (maps up to 65 536 tiles per side). */
export function tileKey(t: TileId): number {
  return t.tz * 65536 + t.tx;
}
