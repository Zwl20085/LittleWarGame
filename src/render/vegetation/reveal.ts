import * as THREE from 'three';

/**
 * Canopy reveal (5.0 vegetation, stage 2): a small map of where infantry stands, in a window that
 * follows the view, so foliage above head height thins out (dithered) over soldiers in a wood and
 * the figures stay visible at the mid and close zoom. Byte per texel; the vegetation shaders read
 * it through `uReveal` / `uRevealXf` (window origin x, z, 1 / window size m, strength).
 */

export const REVEAL = {
  /** Radius (m) of the clearing over a unit. */
  radius: 6,
  /** The clearing also reaches this far toward the camera (m): the crowns that hide a unit from a
   * 35-70 degree view stand between it and the camera. */
  towardCamera: 6,
  /** Foliage below this height over the plant's base (m) is kept (trunks, undergrowth, hedges). */
  above: 2.2,
  /** Non-zero: the reveal is on (uRevealXf.w). */
  strength: 1,
} as const;

export interface RevealPoint {
  readonly x: number;
  readonly z: number;
}

export class RevealMap {
  readonly data: Uint8Array;
  readonly texture: THREE.DataTexture;
  /** (origin x, origin z, 1 / window size, strength). */
  readonly xf = new THREE.Vector4(0, 0, 1, 0);
  readonly origin = { x: 0, z: 0 };
  /** Texels marked by the last update (cleared by the next one): reused, no per-call array. */
  private readonly marked: Int32Array;
  private nMarked = 0;
  /** Signature of the last update (window, heading, unit count and positions): unchanged = no upload. */
  private sigOx = NaN;
  private sigOz = NaN;
  private sigN = -1;
  private sigH = 0;
  private sigFx = 0;
  private sigFz = 0;
  /** Scratch for update() (tests, tools): the per-frame caller fills its own array (updateXZ). */
  private scratch = new Float32Array(64);

  constructor(readonly size = 256, readonly texel = 2) {
    this.data = new Uint8Array(size * size);
    this.marked = new Int32Array(size * size);
    this.texture = new THREE.DataTexture(this.data, size, size, THREE.RedFormat, THREE.UnsignedByteType);
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.needsUpdate = true;
  }

  /** As updateXZ, from points (not for per-frame use: it walks an iterable). */
  update(cx: number, cz: number, points: Iterable<RevealPoint>, forward?: RevealPoint): void {
    let n = 0;
    for (const p of points) {
      if (2 * n + 2 > this.scratch.length) { const b = new Float32Array(this.scratch.length * 2); b.set(this.scratch); this.scratch = b; }
      this.scratch[2 * n] = p.x;
      this.scratch[2 * n + 1] = p.z;
      n++;
    }
    this.updateXZ(cx, cz, this.scratch, n, forward?.x ?? 0, forward?.z ?? 0, forward !== undefined);
  }

  /**
   * Re-centre the window on (cx, cz) and mark the clearings of `count` units at xz[2i], xz[2i+1]
   * (previous marks cleared); (fx, fz) is the camera's horizontal view direction (unit length) when
   * `hasForward`. Allocation-free; an unchanged signature returns before touching the texture.
   */
  updateXZ(cx: number, cz: number, xz: Float32Array, count: number, fx: number, fz: number, hasForward: boolean): void {
    const n = this.size, t = this.texel;
    const ox = Math.round((cx - (n * t) / 2) / t) * t, oz = Math.round((cz - (n * t) / 2) / t) * t;
    let h = 0;
    for (let i = 0; i < count; i++) h = (h * 31 + Math.round(xz[2 * i] * 4) * 7 + Math.round(xz[2 * i + 1] * 4)) | 0;
    const qx = hasForward ? Math.round(fx * 50) : 0, qz = hasForward ? Math.round(fz * 50) : 0;
    if (ox === this.sigOx && oz === this.sigOz && count === this.sigN && h === this.sigH && qx === this.sigFx && qz === this.sigFz) return;
    this.sigOx = ox; this.sigOz = oz; this.sigN = count; this.sigH = h; this.sigFx = qx; this.sigFz = qz;
    for (let i = 0; i < this.nMarked; i++) this.data[this.marked[i]] = 0;
    this.nMarked = 0;
    this.origin.x = ox;
    this.origin.z = oz;
    const rt = REVEAL.radius / t;
    const r = Math.ceil(rt);
    const back = hasForward ? REVEAL.towardCamera : 0;
    const bx = hasForward ? fx * back : 0, bz = hasForward ? fz * back : 0;
    for (let i = 0; i < count; i++) {
      const x = xz[2 * i], z = xz[2 * i + 1];
      this.disc(x, z, r, rt);
      if (back > 0) {
        this.disc(x - bx * 0.5, z - bz * 0.5, r, rt);
        this.disc(x - bx, z - bz, r, rt);
      }
    }
    this.xf.set(this.origin.x, this.origin.z, 1 / (n * t), REVEAL.strength);
    this.texture.needsUpdate = true;
  }

  /** Mark a disc of `rt` texels (radius `r` rounded up) centred on world (px, pz). */
  private disc(px: number, pz: number, r: number, rt: number): void {
    const n = this.size, t = this.texel;
    const i0 = Math.floor((px - this.origin.x) / t), j0 = Math.floor((pz - this.origin.z) / t);
    if (i0 < -r || j0 < -r || i0 >= n + r || j0 >= n + r) return;
    for (let dj = -r; dj <= r; dj++) {
      for (let di = -r; di <= r; di++) {
        const i = i0 + di, j = j0 + dj;
        if (i < 0 || j < 0 || i >= n || j >= n) continue;
        const d = Math.sqrt(di * di + dj * dj) / rt;
        if (d > 1) continue;
        const k = j * n + i;
        const v = Math.round(255 * Math.min(1, 1.6 * (1 - d)));
        if (v > this.data[k]) {
          if (this.data[k] === 0) this.marked[this.nMarked++] = k;
          this.data[k] = v;
        }
      }
    }
  }

  dispose(): void {
    this.texture.dispose();
  }
}

/**
 * GLSL (vertex stage): is the plant standing at world (x, z) inside a clearing? Plants switch whole
 * (their crown is removed, trunk and undergrowth stay), so there is no screen-door stipple.
 */
export const REVEAL_GLSL = /* glsl */ `
uniform sampler2D uReveal;
uniform vec4 uRevealXf;
bool vegRevealed(vec2 xz) {
  if (uRevealXf.w <= 0.0) return false;
  vec2 uv = (xz - uRevealXf.xy) * uRevealXf.z;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return false;
  return textureLod(uReveal, uv, 0.0).r > 0.35;
}
`;
