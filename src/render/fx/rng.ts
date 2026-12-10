/**
 * Deterministic randomness for effects: every event gets a seed from what the simulation emitted
 * (tick, position, kind), so a replay or a clip recorded from the same tick looks the same.
 * Nothing in the effects system calls Math.random.
 */

/** A seeded generator: `next()` in [0, 1). */
export interface Rng {
  next(): number;
  /** Uniform in [a, b). */
  range(a: number, b: number): number;
  /** Integer in [a, b] inclusive. */
  int(a: number, b: number): number;
}

/** mulberry32: 32-bit state, fast, good enough for visuals. */
export function makeRng(seed: number): Rng {
  let s = seed >>> 0;
  const next = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    range: (a, b) => a + (b - a) * next(),
    int: (a, b) => a + Math.floor(next() * (b - a + 1)),
  };
}

/** Mix one 32-bit word into a hash (murmur3 finaliser style). */
export function hashMix(h: number, v: number): number {
  let k = Math.imul(v | 0, 0xcc9e2d51);
  k = (k << 15) | (k >>> 17);
  k = Math.imul(k, 0x1b873593);
  let x = (h ^ k) >>> 0;
  x = (x << 13) | (x >>> 19);
  return (Math.imul(x, 5) + 0xe6546b64) >>> 0;
}

/** Final avalanche of a hash. */
export function hashFinal(h: number): number {
  let x = h >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return x >>> 0;
}

/** Positions are quantised to this (m) before hashing: interpolation noise does not change the seed. */
const SEED_QUANT = 0.25;

/** Seed of one effect event from the tick it was emitted on, its order in that tick, position and kind. */
export function eventSeed(tick: number, index: number, x: number, y: number, z: number, kindCode: number): number {
  let h = 0x9e3779b9;
  h = hashMix(h, tick);
  h = hashMix(h, index);
  h = hashMix(h, Math.round(x / SEED_QUANT));
  h = hashMix(h, Math.round(y / SEED_QUANT));
  h = hashMix(h, Math.round(z / SEED_QUANT));
  h = hashMix(h, kindCode);
  return hashFinal(h);
}

/** A string's stable 32-bit code (recipe ids, weapon ids). */
export function strCode(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h >>> 0;
}
