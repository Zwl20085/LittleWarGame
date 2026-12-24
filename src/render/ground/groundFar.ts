/**
 * The ground's far level. The ground mesh is one quad per 4 m cell everywhere: at the whole-map zoom
 * a cell is about a pixel, yet the ground was 70 to 85 % of the triangles drawn there, growing with
 * the map's area. The far mesh merges squares of 2, 4 .. FAR_BLOCK cells in which every vertex
 * attribute runs straight (within its tolerance), so roads, banks, field and wood edges keep their
 * full mesh and open ground takes a few triangles.
 *
 * No cracks: a square's border keeps every vertex a neighbour uses (it is then drawn as a fan around
 * its centre), over tile borders as well. Pure; terrainView.ts builds the meshes and picks the level.
 */

/** Below this many pixels per metre the far ground is drawn; back to the full mesh above FAR_PPM * FAR_BACK. */
export const FAR_PPM = 0.4;
const FAR_BACK = 1.15;
/** Largest merged square, and the side of a far mesh (cells; the mesh side is a multiple of the square). */
export const FAR_BLOCK = 16;
export const FAR_TILE_CELLS = 256;

export interface FarChannel {
  readonly data: ArrayLike<number>;
  readonly size: number;
  /** Largest allowed difference between a dropped vertex and the merged square's surface. */
  readonly tol: number;
}

/** What the ground carries per grid vertex, as the far mesh compares it. */
export interface FarSource {
  readonly heights: ArrayLike<number>;
  readonly normal: ArrayLike<number>;
  readonly color: ArrayLike<number>;
  readonly farm: ArrayLike<number>;
  readonly ga: ArrayLike<number>;
  readonly gb: ArrayLike<number>;
  readonly shore: { readonly level: ArrayLike<number>; readonly dist: ArrayLike<number>; readonly width: ArrayLike<number> } | null;
}

/**
 * Tolerances of a merged square: heights stay under the gap the flat map markings are drawn above
 * the ground with. Weights may miss by more: a cell is at most two pixels there, and it is single
 * cells at a wood's or a field's edge that miss. Left out: roads and fields (textures draw them) and
 * the town coordinates (read by the near path only).
 */
export function farChannels(s: FarSource): FarChannel[] {
  return [
    { data: s.heights, size: 1, tol: 0.15 }, { data: s.normal, size: 3, tol: 0.08 }, { data: s.color, size: 3, tol: 0.06 },
    { data: s.farm, size: 1, tol: 0.4 }, { data: s.ga, size: 4, tol: 0.4 }, { data: s.gb, size: 4, tol: 0.4 },
    ...(s.shore ? [{ data: s.shore.level, size: 1, tol: 0.1 }, { data: s.shore.dist, size: 1, tol: 0.5 }, { data: s.shore.width, size: 1, tol: 0.5 }] : []),
  ];
}

export interface FarTile {
  /** Grid indices (j * nx + i) of the vertices used, and triangles over that list. */
  readonly verts: Uint32Array;
  readonly index: Uint32Array;
}

/** Hysteresis of the level: true = far ground. */
export function farGround(ppm: number, was: boolean): boolean {
  return ppm < (was ? FAR_PPM * FAR_BACK : FAR_PPM);
}

/** Does the square of side `s` at (i0, j0) lose nothing visible when drawn as two triangles? */
function flat(ch: readonly FarChannel[], nx: number, i0: number, j0: number, s: number): boolean {
  for (const c of ch) {
    const { data, size, tol } = c;
    for (let q = 0; q < size; q++) {
      const at = (i: number, j: number): number => data[((j0 + j) * nx + i0 + i) * size + q];
      const h00 = at(0, 0), h10 = at(s, 0), h01 = at(0, s), h11 = at(s, s);
      for (let j = 0; j <= s; j++) {
        for (let i = 0; i <= s; i++) {
          const u = i / s, v = j / s;
          const p = u + v <= 1 ? h00 + (h10 - h00) * u + (h01 - h00) * v : h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
          if (!(Math.abs(at(i, j) - p) <= tol)) return false;
        }
      }
    }
  }
  return true;
}

/** Side (cells) of the leaf square starting at each cell, 0 where a larger square covers the cell. */
function leaves(ch: readonly FarChannel[], nx: number, nz: number): Uint8Array {
  const w = nx - 1, d = nz - 1;
  const side = new Uint8Array(w * d).fill(1);
  for (let s = 2; s <= FAR_BLOCK; s *= 2) {
    const h = s / 2;
    for (let j = 0; j + s <= d; j += s) {
      for (let i = 0; i + s <= w; i += s) {
        const a = j * w + i, b = a + h, c = a + h * w, e = c + h;
        if (side[a] !== h || side[b] !== h || side[c] !== h || side[e] !== h || !flat(ch, nx, i, j, s)) continue;
        side[a] = s;
        side[b] = side[c] = side[e] = 0;
      }
    }
  }
  return side;
}

/** The far meshes of a grid of nx x nz vertices, FAR_TILE_CELLS cells a side. */
export function farTiles(ch: readonly FarChannel[], nx: number, nz: number): FarTile[] {
  const w = nx - 1, d = nz - 1;
  const side = leaves(ch, nx, nz);
  const used = new Uint8Array(nx * nz);
  for (let j = 0; j < d; j++) {
    for (let i = 0; i < w; i++) {
      const s = side[j * w + i];
      if (s === 0) continue;
      const k = j * nx + i;
      used[k] = used[k + s] = used[k + s * nx] = used[k + s * nx + s] = 1;
    }
  }
  const out: FarTile[] = [];
  const slot = new Int32Array(nx * nz).fill(-1);
  const ring: number[] = [];
  for (let tj = 0; tj < d; tj += FAR_TILE_CELLS) {
    for (let ti = 0; ti < w; ti += FAR_TILE_CELLS) {
      const verts: number[] = [];
      const index: number[] = [];
      const v = (k: number): number => {
        if (slot[k] < 0) slot[k] = verts.push(k) - 1;
        return slot[k];
      };
      for (let j = tj; j < Math.min(d, tj + FAR_TILE_CELLS); j++) {
        for (let i = ti; i < Math.min(w, ti + FAR_TILE_CELLS); i++) {
          const s = side[j * w + i];
          if (s === 0) continue;
          const k = j * nx + i;
          // The border's used vertices in the winding of the full mesh: down, right, up, left.
          ring.length = 0;
          for (let n = 0; n < s; n++) if (used[k + n * nx]) ring.push(k + n * nx);
          for (let n = 0; n < s; n++) if (used[k + s * nx + n]) ring.push(k + s * nx + n);
          for (let n = s; n > 0; n--) if (used[k + n * nx + s]) ring.push(k + n * nx + s);
          for (let n = s; n > 0; n--) if (used[k + n]) ring.push(k + n);
          if (ring.length === 4) {
            const a = v(k), b = v(k + s), c = v(k + s * nx), e = v(k + s * nx + s);
            index.push(a, c, b, b, c, e);
            continue;
          }
          const mid = v(k + (s / 2) * nx + s / 2);
          for (let n = 0; n < ring.length; n++) index.push(mid, v(ring[n]), v(ring[(n + 1) % ring.length]));
        }
      }
      for (const k of verts) slot[k] = -1;
      out.push({ verts: Uint32Array.from(verts), index: Uint32Array.from(index) });
    }
  }
  return out;
}

/** `data` (size values per grid vertex) at the vertices of a far tile. */
export function pickVerts(data: ArrayLike<number>, size: number, verts: Uint32Array): Float32Array {
  const out = new Float32Array(verts.length * size);
  for (let v = 0; v < verts.length; v++) for (let q = 0; q < size; q++) out[v * size + q] = data[verts[v] * size + q];
  return out;
}
