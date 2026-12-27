import type { MapFeature } from './mapdef';
import { Rng } from './rng';
import { clamp, dist, type V2 } from './vec';

/**
 * 6.3 the wonder of a generated map: one very large thing from before anybody's memory (the skeleton of a dragon, a broken
 * ring of a lost machine, a stepped temple), named on the map and to be seen from far off. It has no rule of its own: its
 * massive parts are ground, raised so steep that nobody can stand there (so paths, sight and shells know them as they know
 * any crag), and between the thin ones (ribs, pillars) everybody passes. The model over it is render/wonder.ts.
 */
export type WonderLook = 'dragon' | 'ring' | 'temple';
export interface Wonder { readonly look: WonderLook; readonly turn: number }

const LOOKS: readonly { readonly look: WonderLook; readonly r: number; readonly zh: string; readonly en: string }[] = [
  { look: 'dragon', r: 92, zh: '巨龙遗骨', en: 'The Dragon’s Bones' },
  { look: 'ring', r: 66, zh: '断天环', en: 'The Broken Ring' },
  { look: 'temple', r: 68, zh: '沉眠神殿', en: 'The Sleeping Temple' },
];

/** The ground is levelled under the wonder and runs out into the land round it over this width (m). */
export const WONDER_BANK_M = 24;
/** Half the temple's base, half its top and its height (m). The ground under its steps runs up to a point: nobody stands on top. */
export const TEMPLE = { baseM: 46, topM: 13, highM: 36, tiers: 5 } as const;
/** The dragon's skull lies at this place of its own axes (m), on a boss of rock of this radius and height. */
export const SKULL = { x: 78, z: -13, r: 13, highM: 8 } as const;
/** The ring, how far it leans (radians), and its two footings (across its plane's middle) with the rubble in them (m). */
export const RING = { r: 50, lean: 0.55, footX: 37, footR: 13, highM: 10 } as const;

/** Height (m) of the ground raised at (u, v) of the wonder's own axes. */
function raisedM(look: WonderLook, u: number, v: number): number {
  const boss = (x: number, z: number, r: number, h: number): number => {
    const d = Math.hypot(u - x, v - z) / r;
    return d >= 1 ? 0 : h * Math.min(1, (1 - d) * 2.2);
  };
  if (look === 'dragon') return boss(SKULL.x, SKULL.z, SKULL.r, SKULL.highM);
  if (look === 'ring') return Math.max(boss(-RING.footX, 0, RING.footR, RING.highM), boss(RING.footX, 0, RING.footR, RING.highM));
  const d = Math.max(Math.abs(u), Math.abs(v));
  return TEMPLE.highM * clamp((TEMPLE.baseM - d) / TEMPLE.baseM, 0, 1);
}

export interface WonderSite {
  readonly width: number;
  readonly depth: number;
  readonly seed: number;
  /** Metres from here to the nearest thing it must keep off (roads, water, places); negative: inside. */
  clearM(p: V2): number;
  slopeDeg(p: V2): number;
}

/** Where the wonder stands: level open ground, as near the middle of the map as there is. Null: nowhere. Draws from an RNG of its own. */
export function siteWonder(s: WonderSite): MapFeature | null {
  const rng = new Rng((s.seed * 97 + 0x3e1d) >>> 0);
  const first = Math.floor(rng.next() * LOOKS.length);
  const turned = rng.next();
  const middle = { x: s.width / 2, z: s.depth / 2 };
  const edge = LOOKS[first].r + 60;
  const places: V2[] = [];
  for (let z = edge; z < s.depth - edge; z += 24) for (let x = edge; x < s.width - edge; x += 24) places.push({ x, z });
  places.sort((a, b) => dist(a, middle) - dist(b, middle) || a.z - b.z || a.x - b.x);
  const level = (p: V2, r: number, most: number): boolean => {
    if (s.slopeDeg(p) >= most) return false;
    for (let k = 0; k < 24; k++) {
      const a = (k * Math.PI) / 6;
      const d = k < 12 ? r * 0.45 : r * 0.9;
      if (s.slopeDeg({ x: p.x + Math.cos(a) * d, z: p.z + Math.sin(a) * d }) >= most) return false;
    }
    return true;
  };
  // Level ground first; where a map has none, a gentle slope is levelled, or a smaller wonder stands there.
  for (let k = 0; k < LOOKS.length; k++) {
    const { look, r, zh, en } = LOOKS[(first + k) % LOOKS.length];
    for (const most of [6, 11, 16]) {
      const pos = places.find((p) => level(p, r, most) && s.clearM(p) >= r + WONDER_BANK_M);
      // (the ring leans north, so its open face is to be seen from above and the south: it turns only a little)
      if (pos) return { kind: 'wonder', name: { zh, en }, pos, radius: r, wonder: { look, turn: look === 'ring' ? (turned - 0.5) * 1.1 : turned * Math.PI * 2 } };
    }
  }
  return null;
}

/** Level the ground of wonder `f` in a heightfield of `cell` m, and raise what is under its massive parts. */
export function raiseWonder(f: MapFeature, h: Float32Array, nx: number, nz: number, cell: number): void {
  const w = f.wonder;
  if (!w) return;
  const cs = Math.cos(w.turn);
  const sn = Math.sin(w.turn);
  const reach = f.radius + WONDER_BANK_M;
  const over = (each: (k: number, dx: number, dz: number, d: number) => void): void => {
    for (let j = Math.max(0, Math.floor((f.pos.z - reach) / cell)); j <= Math.min(nz - 1, (f.pos.z + reach) / cell); j++) {
      for (let i = Math.max(0, Math.floor((f.pos.x - reach) / cell)); i <= Math.min(nx - 1, (f.pos.x + reach) / cell); i++) {
        const dx = i * cell - f.pos.x;
        const dz = j * cell - f.pos.z;
        const d = Math.hypot(dx, dz);
        if (d < reach) each(j * nx + i, dx, dz, d);
      }
    }
  };
  let sum = 0;
  let n = 0;
  over((k, _dx, _dz, d) => { if (d <= f.radius) { sum += h[k]; n++; } });
  const base = sum / n;
  over((k, dx, dz, d) => {
    const t = clamp((reach - d) / (reach - f.radius * 0.95), 0, 1);
    h[k] += (base - h[k]) * t * t * (3 - 2 * t) + raisedM(w.look, dx * cs + dz * sn, -dx * sn + dz * cs);
  });
}
