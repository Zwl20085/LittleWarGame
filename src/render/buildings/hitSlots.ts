import type { Building } from '../../sim/terrain';

/**
 * Progressive battle damage per building (5.0 Phase 5, stage 3), between the sim-driven steps
 * intact -> damaged -> ruined. Every blast on or beside a footprint and every small-arms round
 * that ends at a wall leaves a mark in one of a few fixed slots per building: a world position
 * and an effect radius (negative for small-arms chips). A new mark close to an earlier one of the
 * same kind grows it; once the slots are full the oldest gives way. The table is laid out as a
 * float texture the building shaders read (materials.ts HITS_GLSL): per building one header texel
 * (mark count, world angle of the last blast side, burn level 0-2, 0) and HIT_SLOTS mark texels.
 */

/** Marks kept per building. */
export const HIT_SLOTS = 6;
/** Texels per building (header + slots, padded to a power of two). */
export const HIT_TEXELS = 8;
/** Texture width in texels (256 buildings per row). */
export const HIT_TEX_W = 2048;
/** Header angle when no blast side is known (the shaders test > 50). */
export const NO_HIT_ANGLE = 99;

export type HitKind = 'blast' | 'chip';
/** What add() did: a new mark, grew an earlier one, or nothing. */
export type AddResult = 'new' | 'merged' | 'none';

/** Most slots small-arms chips may hold: they never push blast marks out. */
export const CHIP_SLOTS = 3;

/** Effect radius limits (m): blasts mark up to their radius, capped; chips stay small. */
const BLAST_MIN = 1.2;
const BLAST_MAX = 8;
const BLAST_K = 0.65;
const CHIP_MIN = 0.35;
const CHIP_MAX = 2.4;

export interface HitPoint {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export class HitSlots {
  /** RGBA float texels, HIT_TEXELS per building, rows of HIT_TEX_W texels. */
  readonly data: Float32Array;
  readonly rows: number;
  /** Buildings whose texels changed since the last takeDirty() (the owner uploads only those). */
  private readonly touched = new Set<number>();

  /** Whether some building's texels changed since the last takeDirty(). */
  get dirty(): boolean {
    return this.touched.size > 0;
  }

  /** The buildings changed since the last call (cleared). */
  takeDirty(): number[] {
    const out = [...this.touched];
    this.touched.clear();
    return out;
  }
  private readonly age: Uint32Array;
  private tick = 0;

  constructor(readonly buildings: number) {
    const perRow = HIT_TEX_W / HIT_TEXELS;
    this.rows = Math.max(1, Math.ceil(buildings / perRow));
    this.data = new Float32Array(HIT_TEX_W * this.rows * 4);
    this.age = new Uint32Array(buildings * HIT_SLOTS);
    for (let k = 0; k < buildings; k++) this.data[k * HIT_TEXELS * 4 + 1] = NO_HIT_ANGLE;
  }

  count(k: number): number {
    return this.data[k * HIT_TEXELS * 4];
  }

  /** Record a mark on building `k` at world point p of blast radius `radius`, centre `c` of the building. */
  add(k: number, p: HitPoint, radius: number, kind: HitKind, c: { readonly x: number; readonly z: number }): AddResult {
    if (k < 0 || k >= this.buildings || !(radius > 0)) return 'none';
    const d = this.data;
    const h = k * HIT_TEXELS * 4;
    const r = kind === 'blast' ? clamp(radius * BLAST_K, BLAST_MIN, BLAST_MAX) : clamp(radius, CHIP_MIN, CHIP_MAX);
    const sign = kind === 'blast' ? 1 : -1;
    const n = d[h];
    this.tick++;
    if (kind === 'blast' && Math.hypot(p.x - c.x, p.z - c.z) > 0.5) d[h + 1] = Math.atan2(p.x - c.x, p.z - c.z);
    // Merge into a mark of the same kind that overlaps it.
    for (let j = 0; j < n; j++) {
      const o = h + (1 + j) * 4;
      const rj = d[o + 3];
      if (Math.sign(rj) !== sign) continue;
      const dist = Math.hypot(p.x - d[o], p.y - d[o + 1], p.z - d[o + 2]);
      if (dist > (Math.abs(rj) + r) * 0.5) continue;
      d[o] = (d[o] + p.x) / 2;
      d[o + 1] = (d[o + 1] + p.y) / 2;
      d[o + 2] = (d[o + 2] + p.z) / 2;
      const grown = Math.min(kind === 'blast' ? BLAST_MAX : CHIP_MAX, Math.hypot(rj, r * 0.6));
      d[o + 3] = sign * Math.max(Math.abs(rj), grown);
      this.age[k * HIT_SLOTS + j] = this.tick;
      this.touched.add(k);
      return 'merged';
    }
    let chips = 0;
    for (let i = 0; i < n; i++) if (d[h + (1 + i) * 4 + 3] < 0) chips++;
    let j = n;
    if (kind === 'chip' && chips >= CHIP_SLOTS) j = this.oldest(k, n, -1);
    else if (n < HIT_SLOTS) d[h] = n + 1;
    else j = chips > 0 ? this.oldest(k, n, -1) : this.oldest(k, n, 1);
    const o = h + (1 + j) * 4;
    d[o] = p.x;
    d[o + 1] = p.y;
    d[o + 2] = p.z;
    d[o + 3] = sign * r;
    this.age[k * HIT_SLOTS + j] = this.tick;
    this.touched.add(k);
    return 'new';
  }

  /** Oldest slot of building k among the first n holding marks of `sign` (blast 1, chip -1). */
  private oldest(k: number, n: number, sign: number): number {
    const h = k * HIT_TEXELS * 4;
    let best = -1;
    for (let i = 0; i < n; i++) {
      if (Math.sign(this.data[h + (1 + i) * 4 + 3]) !== sign) continue;
      if (best < 0 || this.age[k * HIT_SLOTS + i] < this.age[k * HIT_SLOTS + best]) best = i;
    }
    return best < 0 ? 0 : best;
  }

  /**
   * Burn level of building `k` (fx town fires): 0 none, 1 roof scorched, 2 roof open (burnt
   * through), fractions in between while fading (burnFades.ts). Kept in the header texel's z;
   * drawn by the building shaders (hitsGlsl.ts).
   */
  setBurn(k: number, level: number): void {
    if (k < 0 || k >= this.buildings || !Number.isFinite(level)) return;
    const v = Math.max(0, Math.min(2, level));
    const o = k * HIT_TEXELS * 4 + 2;
    if (this.data[o] === v) return;
    this.data[o] = v;
    this.touched.add(k);
  }

  burnOf(k: number): number {
    return k >= 0 && k < this.buildings ? this.data[k * HIT_TEXELS * 4 + 2] : 0;
  }

  /** Forget every mark of building `k` (a ruin keeps none; its modules show the damage). */
  clear(k: number): void {
    if (k < 0 || k >= this.buildings) return;
    const h = k * HIT_TEXELS * 4;
    const burn = this.data[h + 2];
    this.data.fill(0, h, h + HIT_TEXELS * 4);
    this.data[h + 1] = NO_HIT_ANGLE;
    this.data[h + 2] = burn;
    this.touched.add(k);
  }
}

/** Nearest point on the walls of `b` to (x, z) (from inside: the nearest wall). */
export function wallPoint(b: Building, x: number, z: number): { x: number; z: number } {
  const dx = x - b.x;
  const dz = z - b.z;
  const cs = Math.cos(b.rot);
  const sn = Math.sin(b.rot);
  let u = dx * cs - dz * sn;
  let v = dx * sn + dz * cs;
  const hu = b.w / 2;
  const hv = b.d / 2;
  if (Math.abs(u) <= hu && Math.abs(v) <= hv) {
    if (hu - Math.abs(u) < hv - Math.abs(v)) u = Math.sign(u || 1) * hu;
    else v = Math.sign(v || 1) * hv;
  } else {
    u = Math.max(-hu, Math.min(hu, u));
    v = Math.max(-hv, Math.min(hv, v));
  }
  return { x: b.x + u * cs + v * sn, z: b.z - u * sn + v * cs };
}

/** Horizontal gap (m) from (x, z) to the footprint of `b` (0 inside). */
export function footprintGap(b: Building, x: number, z: number): number {
  const dx = x - b.x;
  const dz = z - b.z;
  const cs = Math.cos(b.rot);
  const sn = Math.sin(b.rot);
  const u = Math.max(0, Math.abs(dx * cs - dz * sn) - b.w / 2);
  const v = Math.max(0, Math.abs(dx * sn + dz * cs) - b.d / 2);
  return Math.hypot(u, v);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** A run of texels in one row of the hit table. */
export interface TexelRun {
  readonly x: number;
  readonly y: number;
  readonly w: number;
}

/**
 * Row runs covering the texels of buildings `ks` (HIT_TEXELS each), adjacent buildings in a row
 * merged: one texSubImage2D per run instead of the whole table.
 */
export function hitRuns(ks: readonly number[]): TexelRun[] {
  const perRow = HIT_TEX_W / HIT_TEXELS;
  const sorted = [...new Set(ks)].sort((a, b) => a - b);
  const out: { x: number; y: number; w: number }[] = [];
  for (const k of sorted) {
    const y = Math.floor(k / perRow);
    const x = (k % perRow) * HIT_TEXELS;
    const last = out[out.length - 1];
    if (last && last.y === y && last.x + last.w === x) last.w += HIT_TEXELS;
    else out.push({ x, y, w: HIT_TEXELS });
  }
  return out;
}
