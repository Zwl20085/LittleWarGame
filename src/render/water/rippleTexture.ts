/**
 * The river's one texture, made at load (no download): a tileable RGBA8 square.
 *   RG  ripple slope (d height / dx, dz), encoded 0.5 + 0.5 x slope, from a sum of short, sharp
 *       crested waves on integer wave vectors (so the square tiles) in many directions;
 *   B   foam / breakup noise (tileable value noise, 4 octaves);
 *   A   a second, independent noise (flow phase jitter, ice).
 */

export const RIPPLE_SIZE = 256;

/** Small deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Periodic value noise on an n x n lattice over the unit square, sampled at (u, v) in [0, 1). */
function lattice(n: number, r: () => number): (u: number, v: number) => number {
  const g = new Float32Array(n * n);
  for (let k = 0; k < g.length; k++) g[k] = r();
  return (u, v) => {
    const x = u * n;
    const y = v * n;
    const i = Math.floor(x);
    const j = Math.floor(y);
    let fx = x - i;
    let fy = y - j;
    fx = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
    fy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
    const at = (a: number, b: number): number => g[((b % n) + n) % n * n + (((a % n) + n) % n)];
    const a0 = at(i, j) + (at(i + 1, j) - at(i, j)) * fx;
    const a1 = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * fx;
    return a0 + (a1 - a0) * fy;
  };
}

function fbm(seed: number, base: number): (u: number, v: number) => number {
  const r = rng(seed);
  const oct = [lattice(base, r), lattice(base * 2, r), lattice(base * 4, r), lattice(base * 8, r)];
  return (u, v) => (oct[0](u, v) * 0.53 + oct[1](u, v) * 0.27 + oct[2](u, v) * 0.13 + oct[3](u, v) * 0.07);
}

export function makeRipplePixels(size = RIPPLE_SIZE, seed = 1913): Uint8Array {
  const r = rng(seed);
  // Waves: integer wave vectors with |k| in 2..14 (texture repeats), amplitude ~ |k|^-1.4.
  const waves: { kx: number; kz: number; amp: number; ph: number }[] = [];
  while (waves.length < 28) {
    const kx = Math.round((r() * 2 - 1) * 14);
    const kz = Math.round((r() * 2 - 1) * 14);
    const k = Math.hypot(kx, kz);
    if (k < 2 || k > 14) continue;
    waves.push({ kx, kz, amp: Math.pow(k, -1.4), ph: r() * Math.PI * 2 });
  }
  const sinT = new Float32Array(waves.length * size);
  const cosT = new Float32Array(waves.length * size);
  waves.forEach((w, q) => {
    for (let m = 0; m < size; m++) {
      sinT[q * size + m] = Math.sin((2 * Math.PI * m) / size + w.ph);
      cosT[q * size + m] = Math.cos((2 * Math.PI * m) / size + w.ph);
    }
  });
  const foam = fbm(seed + 1, 4);
  const other = fbm(seed + 2, 3);
  const out = new Uint8Array(size * size * 4);
  const sx = new Float32Array(size * size);
  const sz = new Float32Array(size * size);
  let sq = 0;
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let dx = 0;
      let dz = 0;
      for (let q = 0; q < waves.length; q++) {
        // Sharp-crested wave: height (1 - |sin|)^2 shape, slope from its derivative. Integer wave
        // vectors: the phase is a whole number of 1/size turns, so it is a table lookup.
        const w = waves[q];
        const m = ((((w.kx * i + w.kz * j) % size) + size) % size) + q * size;
        const sn = sinT[m];
        const d = -2 * (1 - Math.abs(sn)) * Math.sign(sn) * cosT[m] * w.amp * 2 * Math.PI;
        dx += d * w.kx;
        dz += d * w.kz;
      }
      const k = j * size + i;
      sx[k] = dx;
      sz[k] = dz;
      sq += dx * dx + dz * dz;
    }
  }
  // Normalise to 2.5 x the RMS slope (the few steeper crests clip); the shader scales it.
  const peak = 2.5 * Math.sqrt(sq / (2 * size * size));
  const enc = (x: number): number => Math.round(127.5 + 127.5 * Math.max(-1, Math.min(1, x / peak)));
  for (let k = 0; k < size * size; k++) {
    const i = k % size;
    const j = (k - i) / size;
    out[k * 4] = enc(sx[k]);
    out[k * 4 + 1] = enc(sz[k]);
    out[k * 4 + 2] = Math.round(255 * Math.min(1, Math.max(0, (foam(i / size, j / size) - 0.2) / 0.6)));
    out[k * 4 + 3] = Math.round(255 * Math.min(1, Math.max(0, (other(i / size, j / size) - 0.2) / 0.6)));
  }
  return out;
}
