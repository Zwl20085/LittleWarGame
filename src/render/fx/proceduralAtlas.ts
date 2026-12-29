/**
 * Procedural stand-ins for the effect atlases, baked at startup in a few tens of milliseconds:
 * the system runs on these until the simulated flipbooks (assets-src/fx/bake) under `public/assets/fx/` have
 * loaded (or for good, if they are missing). Layouts match the shipped atlases exactly
 * (ATLAS in fxTextures.ts). Pixels are RGBA8, row 0 of the grid at the top of the image.
 */

/** Smoke: 16 × 8 frames, four variants of 32. Fire: 8 × 8, four variants of 16. (What they are: assets-src/fx/bake.) */
export const ATLAS = {
  smoke: { grid: 16, rows: 8, frames: 32 },
  fire: { grid: 8, rows: 8, frames: 16 },
} as const;

/** Fire atlas variants. */
export const FIRE_VARIANT = { fireball: 0, fireball2: 1, flame: 2, flash: 3 } as const;
/** Smoke atlas variants: soft, rolling and dense, pulled into threads, thrown up out of the ground (upright). */
export const SMOKE_VARIANT = { billow: 0, burst: 1, wisp: 2, jet: 3 } as const;

const hash2 = (x: number, y: number, s: number): number => {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(s | 0, 982451653)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

function vnoise(x: number, y: number, s: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(xi, yi, s);
  const b = hash2(xi + 1, yi, s);
  const c = hash2(xi, yi + 1, s);
  const d = hash2(xi + 1, yi + 1, s);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm(x: number, y: number, s: number, oct: number): number {
  let v = 0;
  let amp = 0.5;
  let f = 1;
  for (let i = 0; i < oct; i++) {
    v += amp * vnoise(x * f, y * f, s + i * 17);
    f *= 2.03;
    amp *= 0.5;
  }
  return v;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const smooth = (a: number, b: number, v: number): number => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Density of a smoke puff at frame-local (u, v in -1..1), life fraction t, variant. */
function puffDensity(u: number, v: number, t: number, variant: number): number {
  const clumpy = variant === SMOKE_VARIANT.burst;
  if (variant === SMOKE_VARIANT.jet) {
    // (stands on its foot, 0.31 cells under the middle, and grows inside the part of the cell that SMOKE_VERT draws)
    const tall = Math.max(0.05, (Math.min(0.92, 0.2 + 1.5 * Math.max(0, t - 0.025)) - 0.19) / 0.73);
    v = -0.62 + (v + 0.62) / tall;
    u = u / Math.min(1, 0.28 + 1.7 * Math.max(0, t - 0.165)) * (2.1 - 0.9 * (v + 0.62));
    v = (v + 0.05) * 1.1;
  }
  const r = variant === SMOKE_VARIANT.jet ? 0.6 : 0.55 + 0.3 * t;
  const sc = clumpy ? 3.2 : 2.2;
  const wx = fbm(u * 1.5 + 3.1, v * 1.5 + t * 0.6, 11 + variant, 3) - 0.5;
  const wy = fbm(u * 1.5 - 7.3, v * 1.5 - t * 0.6, 23 + variant, 3) - 0.5;
  const n = fbm((u + wx * 0.8) * sc + 5, (v + wy * 0.8) * sc - t * 0.8, 31 + variant * 7, 4);
  const d = Math.hypot(u, v * (clumpy ? 1.05 : 1)) / r;
  const edge = 1 - d + (n - 0.5) * (clumpy ? 1.5 : 1.1);
  const body = smooth(0, clumpy ? 0.25 : 0.45, edge);
  return clamp01(body * (0.55 + 0.6 * n) * (1 - 0.35 * t));
}

/** Six-way light maps (P = +x, +y, front; N = -x, -y, back; density in P.a) of the smoke atlas, `size` px wide. N.a (its own heat) stays 0. */
export function bakeSmokeSixWay(size: number): { p: Uint8Array; n: Uint8Array; height: number } {
  const { grid, rows, frames } = ATLAS.smoke;
  const cell = size / grid;
  const height = cell * rows;
  const p = new Uint8Array(size * height * 4);
  const n = new Uint8Array(size * height * 4);
  const dens = new Float32Array(cell * cell);
  for (let f = 0; f < grid * rows; f++) {
    const variant = Math.floor(f / frames);
    const t = (f % frames) / (frames - 1);
    for (let y = 0; y < cell; y++) {
      for (let x = 0; x < cell; x++) {
        const u = ((x + 0.5) / cell) * 2 - 1;
        const v = 1 - ((y + 0.5) / cell) * 2;
        dens[y * cell + x] = puffDensity(u, v, t, variant);
      }
    }
    const col = f % grid;
    const row = Math.floor(f / grid);
    for (let y = 0; y < cell; y++) {
      for (let x = 0; x < cell; x++) {
        const d = dens[y * cell + x];
        const dl = dens[y * cell + Math.max(0, x - 1)];
        const dr = dens[y * cell + Math.min(cell - 1, x + 1)];
        const du = dens[Math.max(0, y - 1) * cell + x];
        const dd = dens[Math.min(cell - 1, y + 1) * cell + x];
        // Density as a height field: its slope is the puff's surface normal.
        let nx = (dl - dr) * cell * 0.12;
        let ny = (dd - du) * cell * 0.12;
        let nz = 1;
        const l = Math.hypot(nx, ny, nz);
        nx /= l; ny /= l; nz /= l;
        const shadow = 1 - 0.55 * d;
        // Square-root encoded like the shipped atlas (SMOKE_FRAG squares it back).
        const lam = (k: number): number => Math.sqrt(clamp01(0.15 + 0.85 * Math.max(0, k)) * shadow);
        const px = col * cell + x;
        const py = row * cell + y;
        const o = (py * size + px) * 4;
        p[o] = lam(nx) * 255;
        p[o + 1] = lam(ny) * 255;
        p[o + 2] = lam(nz) * 255;
        p[o + 3] = d * 255;
        n[o] = lam(-nx) * 255;
        n[o + 1] = lam(-ny) * 255;
        n[o + 2] = Math.sqrt(clamp01((1 - d) * 0.8 + 0.1)) * 255;
        n[o + 3] = 0;
      }
    }
  }
  return { p, n, height };
}

/** Fire atlas: R temperature, A density (fireballs, a looping flame, flash stars). */
export function bakeFire(size: number): Uint8Array {
  const { grid, frames } = ATLAS.fire;
  const cell = size / grid;
  const out = new Uint8Array(size * size * 4);
  for (let f = 0; f < grid * grid; f++) {
    const variant = Math.floor(f / frames);
    const k = f % frames;
    const t = k / (frames - 1);
    const col = f % grid;
    const row = Math.floor(f / grid);
    for (let y = 0; y < cell; y++) {
      for (let x = 0; x < cell; x++) {
        const u = ((x + 0.5) / cell) * 2 - 1;
        const v = 1 - ((y + 0.5) / cell) * 2;
        let temp = 0;
        let a = 0;
        if (variant <= 1) {
          const n = fbm(u * 3 + variant * 9, v * 3 - t * 1.5, 41 + variant, 4);
          const r = 0.45 + 0.45 * t;
          const e = 1 - Math.hypot(u, v) / r + (n - 0.5) * 1.2;
          a = smooth(0, 0.3, e);
          temp = clamp01(smooth(0, 0.8, e) * (1.15 - t * 1.05) + (n - 0.5) * 0.4);
        } else if (variant === 2) {
          const ph = (k / frames) * Math.PI * 2;
          const yy = (v + 1) / 2;
          const n = fbm(u * 3 + Math.cos(ph) * 0.6, v * 2.2 - k * 0.25, 57, 4);
          const width = 0.55 * (1 - yy) ** 0.7 + 0.04;
          const e = 1 - Math.abs(u + (n - 0.5) * 0.5 * yy) / width + (n - 0.5) * 0.7;
          a = smooth(0, 0.35, e) * smooth(1, 0.55, yy) * smooth(-0.02, 0.1, yy);
          temp = clamp01(smooth(0, 1, e) * (1.1 - yy * 0.7));
        } else {
          const ang = Math.atan2(v, u);
          const rr = Math.hypot(u, v);
          const spikes = 0.35 + 0.65 * fbm(Math.cos(ang) * 4 + k * 3.7, Math.sin(ang) * 4, 71 + k, 2) ** 2;
          const e = 1 - rr / (0.25 + 0.7 * spikes);
          a = smooth(0, 0.5, e);
          temp = clamp01(smooth(0, 0.6, e) * 1.1);
        }
        const o = ((row * cell + y) * size + col * cell + x) * 4;
        out[o] = temp * 255;
        out[o + 1] = temp * 255;
        out[o + 2] = temp * 255;
        out[o + 3] = a * 255;
      }
    }
  }
  return out;
}

/**
 * Scorch decals, 2 × 2 variants: R soot darkness, G thrown earth, A coverage. A dark core, a
 * broken ring of earth thrown out of the crater, splattered fingers and loose flecks.
 */
export function bakeDecals(size: number): Uint8Array {
  const cell = size / 2;
  const out = new Uint8Array(size * size * 4);
  for (let vI = 0; vI < 4; vI++) {
    const col = vI % 2;
    const row = Math.floor(vI / 2);
    for (let y = 0; y < cell; y++) {
      for (let x = 0; x < cell; x++) {
        const u = ((x + 0.5) / cell) * 2 - 1;
        const v = ((y + 0.5) / cell) * 2 - 1;
        const r = Math.hypot(u, v);
        const ang = Math.atan2(v, u);
        const fingers = fbm(Math.cos(ang) * 3 + vI * 5, Math.sin(ang) * 3, 91 + vI, 3);
        const n = fbm(u * 6 + vI * 3, v * 6, 101 + vI, 4);
        const reach = 0.45 + 0.45 * fingers ** 1.5;
        const soot = smooth(reach, reach * 0.35, r + (n - 0.5) * 0.25);
        const ring = smooth(0.18, 0, Math.abs(r - 0.42 - (n - 0.5) * 0.2)) * smooth(0.95, 0.6, r);
        const fleck = hash2(Math.floor(u * 40), Math.floor(v * 40), 131 + vI) > 0.93 && r < 0.95 ? 1 : 0;
        const earth = clamp01(ring * (0.5 + n) + fleck * 0.8);
        const a = clamp01(Math.max(soot, earth) * smooth(1, 0.85, r));
        const o = ((row * cell + y) * size + col * cell + x) * 4;
        out[o] = clamp01(soot * (0.6 + 0.6 * n)) * 255;
        out[o + 1] = earth * 255;
        out[o + 2] = 0;
        out[o + 3] = a * 255;
      }
    }
  }
  return out;
}
