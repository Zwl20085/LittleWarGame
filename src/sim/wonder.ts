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

/** Half the temple's base, half its top and its height; the steps of the model lie just over this pyramid (m). */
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
  return TEMPLE.highM * clamp((TEMPLE.baseM - d) / (TEMPLE.baseM - TEMPLE.topM), 0, 1);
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
  const { look, r, zh, en } = LOOKS[Math.floor(rng.next() * LOOKS.length)];
  // (the ring leans north, so its open face is to be seen from above and the south: it turns only a little)
  const turn = look === 'ring' ? (rng.next() - 0.5) * 1.1 : rng.next() * Math.PI * 2;
  const middle = { x: s.width / 2, z: s.depth / 2 };
  const places: V2[] = [];
  for (let z = r + 60; z < s.depth - r - 60; z += 24) for (let x = r + 60; x < s.width - r - 60; x += 24) places.push({ x, z });
  places.sort((a, b) => dist(a, middle) - dist(b, middle) || a.z - b.z || a.x - b.x);
  // (the bones lie on level ground, the others stand on their own footing)
  const most = look === 'dragon' ? 9 : 12;
  const level = (p: V2): boolean => {
    if (s.slopeDeg(p) >= most) return false;
    for (let k = 0; k < 24; k++) {
      const a = (k * Math.PI) / 6;
      const d = k < 12 ? r * 0.45 : r * 0.9;
      if (s.slopeDeg({ x: p.x + Math.cos(a) * d, z: p.z + Math.sin(a) * d }) >= most) return false;
    }
    return true;
  };
  const pos = places.find((p) => level(p) && s.clearM(p) >= r);
  return pos ? { kind: 'wonder', name: { zh, en }, pos, radius: r, wonder: { look, turn } } : null;
}

/** Raise the ground under the massive parts of wonder `f` in a heightfield of `cell` m. */
export function raiseWonder(f: MapFeature, h: Float32Array, nx: number, nz: number, cell: number): void {
  if (!f.wonder) return;
  const cs = Math.cos(f.wonder.turn);
  const sn = Math.sin(f.wonder.turn);
  const at = (x: number, z: number): number => h[clamp(Math.round(z / cell), 0, nz - 1) * nx + clamp(Math.round(x / cell), 0, nx - 1)];
  const base = at(f.pos.x, f.pos.z);
  for (let j = Math.max(0, Math.floor((f.pos.z - f.radius) / cell)); j <= Math.min(nz - 1, (f.pos.z + f.radius) / cell); j++) {
    for (let i = Math.max(0, Math.floor((f.pos.x - f.radius) / cell)); i <= Math.min(nx - 1, (f.pos.x + f.radius) / cell); i++) {
      const dx = i * cell - f.pos.x;
      const dz = j * cell - f.pos.z;
      const up = raisedM(f.wonder.look, dx * cs + dz * sn, -dx * sn + dz * cs);
      if (up <= 0) continue;
      // (a temple is built level: its steps start from one height)
      const k = j * nx + i;
      h[k] = f.wonder.look === 'temple' ? Math.max(h[k], base + up) : h[k] + up;
    }
  }
}
