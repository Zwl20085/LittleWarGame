import { ValueNoise } from '../noise';
import { clamp, dist, type V2 } from '../vec';

/**
 * The sea round a generated battlefield (docs/NAVAL_DESIGN.md 2.1): the land is an island, `SEA.marginM` of water beyond the
 * generator's own frame on every side. The generator (mapgen.ts) works in that land frame, (0, 0) its corner, and asks this
 * file where the shore is; at the end `withSea` moves everything into the frame of the whole map.
 */
export const SEA = {
  /** Water beyond the land frame on each side (m; a multiple of every grid cell in use: 4, 8, 12, 16, 24). */
  marginM: 480,
  /** The land frame is this much larger on each side than before there was a sea (m): the ground between a capital and its coast. */
  landM: 200,
  /** The shore runs between these offsets from the land frame's edge (m; negative: a bay), its corners rounded with `cornerM`. */
  bayM: 200, headM: 130, cornerM: 620,
  /** Wavelength of bays and headlands (m). */
  waveM: 560,
  /** Within this distance of the shore the ground comes down to `beachM` (m). */
  taperM: 150, beachM: 2.5,
  /** The beach itself: from `beachM` down to the water over this width (m). */
  beachWidthM: 22,
  /** Shallow water no ship enters, off every shore (m), but for the channels to the harbours (`channelM` wide). */
  shoalM: 120, channelM: 64,
  /** No water a ship can reach lies nearer than this to an HQ (m): the longest naval gun does not reach it. */
  hqClearM: 900,
  /** Ships keep this far from the edge of the map (m). */
  borderM: 24,
  /** Depth of the bed (m): at the shoal's outer edge, and in open water. */
  shoalDepthM: 5, deepM: 16,
} as const;

/** Sea of a map, on the terrain's 4 m grid. */
export interface SeaDef {
  /** Surface height (m). */
  readonly level: number;
  /** Distance to the shore line (m, clamped to an Int8): positive on land, negative at sea. */
  readonly shore: Int8Array;
  /** 1: water a ship can sail in. */
  readonly open: Uint8Array;
  /** The land with its coast lies inside this rectangle; whoever keeps positions "on the map" keeps them in it. */
  readonly land: { readonly x0: number; readonly z0: number; readonly x1: number; readonly z1: number };
  readonly harbours: HarbourDef[];
}

export interface HarbourDef {
  /** Objective id of its town. */
  readonly place: string;
  /** Where a ship lies at the quay, and where the channel meets the open sea. */
  readonly berth: V2;
  readonly exit: V2;
  /** The shore end of the quay (dry ground). */
  readonly quay: V2;
}

const CELL = 4;

/** Two-pass chamfer distance (m) from every cell to the nearest cell where `seed` is 1. */
function chamfer(seed: Uint8Array, nx: number, nz: number): Float32Array {
  const d = new Float32Array(nx * nz).fill(1e6);
  for (let k = 0; k < d.length; k++) if (seed[k]) d[k] = 0;
  const a = CELL;
  const b = CELL * Math.SQRT2;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    let v = d[k];
    if (i > 0) v = Math.min(v, d[k - 1] + a);
    if (j > 0) {
      v = Math.min(v, d[k - nx] + a);
      if (i > 0) v = Math.min(v, d[k - nx - 1] + b);
      if (i < nx - 1) v = Math.min(v, d[k - nx + 1] + b);
    }
    d[k] = v;
  }
  for (let j = nz - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
    const k = j * nx + i;
    let v = d[k];
    if (i < nx - 1) v = Math.min(v, d[k + 1] + a);
    if (j < nz - 1) {
      v = Math.min(v, d[k + nx] + a);
      if (i < nx - 1) v = Math.min(v, d[k + nx + 1] + b);
      if (i > 0) v = Math.min(v, d[k + nx - 1] + b);
    }
    d[k] = v;
  }
  return d;
}

/** Marks what a flood over cells with `ok` reaches from `from`. */
function flood(nx: number, nz: number, from: readonly number[], ok: (k: number) => boolean): Uint8Array {
  const seen = new Uint8Array(nx * nz);
  const q = new Int32Array(nx * nz);
  let n = 0;
  const add = (k: number): void => { if (!seen[k] && ok(k)) { seen[k] = 1; q[n++] = k; } };
  for (const k of from) add(k);
  for (let h = 0; h < n; h++) {
    const k = q[h];
    const i = k % nx;
    if (i > 0) add(k - 1);
    if (i < nx - 1) add(k + 1);
    if (k >= nx) add(k - nx);
    if (k < nx * (nz - 1)) add(k + nx);
  }
  return seen;
}

/** The shore of a land frame `W` × `D`. All points are in the land frame; the grids cover the whole map. */
export class Coast {
  readonly nx: number;
  readonly nz: number;
  /** Signed distance to the shore (m), whole map. */
  readonly dist: Float32Array;

  constructor(readonly W: number, readonly D: number, seed: number, readonly capitals: readonly V2[]) {
    const S = SEA.marginM;
    const nx = (this.nx = Math.floor((W + 2 * S) / CELL) + 1);
    const nz = (this.nz = Math.floor((D + 2 * S) / CELL) + 1);
    const noise = new ValueNoise(seed + 303);
    let sea = new Uint8Array(nx * nz);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const x = i * CELL - S;
      const z = j * CELL - S;
      const R = SEA.cornerM;
      const ox = Math.abs(x - W / 2) - W / 2 + R;
      const oz = Math.abs(z - D / 2) - D / 2 + R;
      const out = (ox > 0 && oz > 0 ? Math.hypot(ox, oz) : Math.max(ox, oz)) - R;
      if (out < -SEA.bayM) continue;
      if (out > SEA.headM) { sea[j * nx + i] = 1; continue; }
      const v = clamp((noise.fbm(x / SEA.waveM + 11, z / SEA.waveM + 5, 4) - 0.5) * 2.4 + 0.5, 0, 1);
      if (out > -SEA.bayM + (SEA.bayM + SEA.headM) * v) sea[j * nx + i] = 1;
    }
    // One sea and one island: ponds behind the shore are land, islets off it are sea.
    sea = flood(nx, nz, [0], (k) => sea[k] === 1);
    const c = capitals[0];
    const land = flood(nx, nz, [Math.round((c.z + S) / CELL) * nx + Math.round((c.x + S) / CELL)], (k) => sea[k] === 0);
    for (let k = 0; k < sea.length; k++) sea[k] = land[k] ? 0 : 1;
    const toSea = chamfer(sea, nx, nz);
    const toLand = chamfer(land, nx, nz);
    this.dist = new Float32Array(nx * nz);
    for (let k = 0; k < sea.length; k++) this.dist[k] = land[k] ? toSea[k] - CELL / 2 : CELL / 2 - toLand[k];
  }

  /** Distance to the shore (m): positive inland, negative at sea. */
  at(x: number, z: number): number {
    const i = clamp(Math.round((x + SEA.marginM) / CELL), 0, this.nx - 1);
    const j = clamp(Math.round((z + SEA.marginM) / CELL), 0, this.nz - 1);
    return this.dist[j * this.nx + i];
  }

  /** Unit vector from the sea toward the land at `p`. */
  inland(p: V2): V2 {
    const e = 24;
    const gx = this.at(p.x + e, p.z) - this.at(p.x - e, p.z);
    const gz = this.at(p.x, p.z + e) - this.at(p.x, p.z - e);
    const l = Math.hypot(gx, gz) || 1;
    return { x: gx / l, z: gz / l };
  }

  /** Open water by depth and by the distance kept from the HQs and from the map's edge (channels apart). */
  private free(x: number, z: number): boolean {
    const m = SEA.marginM - SEA.borderM;
    return this.at(x, z) < -SEA.shoalM && x > -m && z > -m && x < this.W + m && z < this.D + m && this.capitals.every((c) => dist(c, { x, z }) >= SEA.hqClearM);
  }

  /** Sites for a harbour along the shore: the town `inM` behind the quay, a straight channel from the berth to open water. */
  sites(inM: number): { town: V2; quay: V2; berth: V2; exit: V2 }[] {
    const out: { town: V2; quay: V2; berth: V2; exit: V2 }[] = [];
    for (let j = 0; j < this.nz; j += 3) for (let i = 0; i < this.nx; i += 3) {
      const d = this.dist[j * this.nx + i];
      if (d < 0 || d > 3 * CELL) continue;
      const p = { x: i * CELL - SEA.marginM, z: j * CELL - SEA.marginM };
      const n = this.inland(p);
      const along = (m: number): V2 => ({ x: p.x + n.x * (m - d), z: p.z + n.z * (m - d) });
      const town = along(inM);
      const berth = along(-22);
      if (this.at(town.x, town.z) < inM * 0.75 || this.capitals.some((c) => dist(c, berth) < SEA.hqClearM)) continue;
      let exit: V2 | null = null;
      for (let m = -SEA.shoalM; m > -SEA.shoalM * 2.2 && !exit; m -= 8) {
        const q = along(m);
        if (this.capitals.some((c) => dist(c, q) < SEA.hqClearM)) break;
        if (this.free(q.x, q.z)) exit = along(m - 16);
      }
      if (exit) out.push({ town, quay: along(4), berth, exit });
    }
    return out;
  }

  /** The finished sea in the frame of the whole map. */
  def(harbours: readonly HarbourDef[]): SeaDef {
    const S = SEA.marginM;
    const shore = new Int8Array(this.dist.length);
    const open = new Uint8Array(this.dist.length);
    for (let j = 0; j < this.nz; j++) for (let i = 0; i < this.nx; i++) {
      const k = j * this.nx + i;
      shore[k] = clamp(Math.round(this.dist[k]), -127, 127);
      if (this.dist[k] < 0 && this.free(i * CELL - S, j * CELL - S)) open[k] = 1;
    }
    const half = SEA.channelM / 2;
    for (const h of harbours) {
      const L = dist(h.berth, h.exit);
      for (let m = 0; m <= L; m += CELL) {
        const x = h.berth.x + ((h.exit.x - h.berth.x) * m) / L + S;
        const z = h.berth.z + ((h.exit.z - h.berth.z) * m) / L + S;
        const r = Math.ceil(half / CELL);
        for (let b = -r; b <= r; b++) for (let a = -r; a <= r; a++) {
          const i = Math.round(x / CELL) + a;
          const j = Math.round(z / CELL) + b;
          const k = j * this.nx + i;
          if (i >= 0 && j >= 0 && i < this.nx && j < this.nz && Math.hypot(a, b) * CELL <= half && this.dist[k] < -10) open[k] = 1;
        }
      }
    }
    return {
      level: 0, shore, open,
      land: { x0: S - SEA.headM, z0: S - SEA.headM, x1: S + this.W + SEA.headM, z1: S + this.D + SEA.headM },
      harbours: harbours.map((h) => ({ place: h.place, berth: moved(h.berth), exit: moved(h.exit), quay: moved(h.quay) })),
    };
  }

  /** The land's height grid (4 m, land frame) laid into the whole map's; what lies outside it is beach level. */
  frame(H: Float32Array): Float32Array {
    const lnx = Math.floor(this.W / CELL) + 1;
    const lnz = Math.floor(this.D / CELL) + 1;
    const o = SEA.marginM / CELL;
    const out = new Float32Array(this.nx * this.nz).fill(SEA.beachM);
    for (let j = 0; j < lnz; j++) out.set(H.subarray(j * lnx, (j + 1) * lnx), (j + o) * this.nx + o);
    return out;
  }
}

/** A point of the land frame in the frame of the whole map. */
export const moved = (p: V2): V2 => ({ x: p.x + SEA.marginM, z: p.z + SEA.marginM });
