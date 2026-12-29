import type { MapFeature } from './mapdef';
import { Rng } from './rng';
import { clamp, dist, type V2 } from './vec';

/**
 * 6.3 the wonder of a generated map: one gigantic thing from before anybody's memory, named on the map and to be seen from far
 * off. It takes its ground before the towns and roads do, so they lie round it. It has no rule of its own: what is massive in it
 * stands on the building raster (terrain.ts) and stops men, shells and sight as a house does, only that nobody enters or
 * destroys it; between the thin parts everybody passes. The model over it is render/wonder/wonder.ts, built from the measures here.
 */
export type WonderLook = 'dragon' | 'ring' | 'temple' | 'gate' | 'hall' | 'obelisk';
export interface Wonder { readonly look: WonderLook; readonly turn: number }

const LOOKS: readonly { readonly look: WonderLook; readonly r: number; readonly topM: number; readonly zh: string; readonly en: string }[] = [
  { look: 'dragon', r: 178, topM: 60, zh: '巨龙遗骨', en: 'The Dragon’s Bones' },
  { look: 'ring', r: 122, topM: 130, zh: '断天环', en: 'The Broken Ring' },
  { look: 'temple', r: 150, topM: 112, zh: '沉眠神殿', en: 'The Sleeping Temple' },
  { look: 'gate', r: 118, topM: 122, zh: '缄默之门', en: 'The Silent Gate' },
  { look: 'hall', r: 146, topM: 138, zh: '无日之殿', en: 'The Sunless Hall' },
];

/** The one on the summit of the land of peaks (highland.ts); it stands nowhere else. */
const OBELISK_LOOK = { look: 'obelisk', r: 80, topM: 375, zh: '通天碑', en: 'The Skyward Stone' } as const;

/** The ground is levelled under the wonder and runs out into the land round it over this width (m). */
export const WONDER_BANK_M = 56;

/** Half the temple's base, half its top, its height, its steps, and the needles about it (m). */
export const TEMPLE = { baseM: 100, topM: 26, highM: 84, tiers: 7, needles: [[-122, 62], [-122, -62], [122, -62], [62, -122]] } as const;
/** The ring's radius, how deep its middle lies under its own rim's foot (along its plane), how far it leans (rad), and how far south its feet stand (m). */
export const RING = { r: 100, up: 58, lean: 0.7, southM: 42, thickM: 15 } as const;
/** The gate: two slabs either side of a cleft; their thickness at the foot, height and length (m). */
export const GATE = { cleftM: 9, thickM: 50, highM: 122, longM: 74, plinthM: 14 } as const;
/** The obelisk: half its foot and half its shoulder, the height of its shaft and of its point, and the steps it stands on (m). */
export const OBELISK = { footM: 27, shoulderM: 16.5, shaftM: 310, pointM: 44, stepM: 48, stepHighM: 13 } as const;
/** The hall: a ribbed cone, its porches, and the blade that stands beside its eye (m). */
export const HALL = { footM: 104, topM: 58, highM: 52, eyeM: 30, porchM: 134, porchHalfM: 15, bladeX: -46, bladeZ: 40, bladeHighM: 138 } as const;
/** The dragon: its spine [x, y, z] from the tip of the tail to the skull (m), the ribs' share of it, and the skull from nape to nose. */
export const DRAGON = {
  spine: [[-161, -1, 54], [-140, 1.5, 42], [-108, 3, 20], [-76, 8, 3], [-44, 17, -6], [-10, 23, -7], [24, 22, 1], [54, 16, 13], [78, 11, 18], [98, 10, 14], [112, 11, 5]],
  ribs: 14, ribX0: -62, ribStepM: 8.4, skull: [110, 5], nose: [162, -38],
} as const;

/** Where rib `i` of the dragon comes out of the sand (`side` 1 or -1), and how wide the cage is there. */
export function ribAt(i: number, side: number): { readonly x: number; readonly y: number; readonly z: number; readonly half: number } {
  const x = DRAGON.ribX0 + i * DRAGON.ribStepM;
  const s = DRAGON.spine;
  let k = 0;
  while (k < s.length - 2 && s[k + 1][0] < x) k++;
  const t = (x - s[k][0]) / (s[k + 1][0] - s[k][0]);
  const half = 14 + 18 * Math.sin(((i + 1.2) / (DRAGON.ribs + 1)) * Math.PI);
  return { x, y: s[k][1] + (s[k + 1][1] - s[k][1]) * t, z: s[k][2] + (s[k + 1][2] - s[k][2]) * t + side * half, half };
}

/** How thick the dragon's body is, `t` of the way from its tail to its skull (radius in m). */
export const dragonBodyM = (t: number): number => 1.9 + 4 * Math.sin(Math.PI * clamp((t - 0.06) / 0.86, 0, 1)) ** 0.8;

/** How high over the ground at (x, z) an aircraft must be that is to clear wonder `f`, if it can climb (or sink) `rise` m for every metre it flies. */
export function clearanceM(f: MapFeature, x: number, z: number, rise: number): number {
  const top = [...LOOKS, OBELISK_LOOK].find((l) => l.look === f.wonder?.look)?.topM ?? 0;
  return top + 15 - Math.max(0, Math.hypot(x - f.pos.x, z - f.pos.z) - f.radius) * rise;
}

/** No aircraft climbs over the obelisk: this near its middle none comes (m), and so wide a way round it takes. */
const SHAFT = { keepM: OBELISK.footM * Math.SQRT2 + 12, roundM: 150 } as const;

export const flownRound = (f: MapFeature): boolean => f.wonder?.look === 'obelisk';

/** Where an aircraft at `p` steers on its way to `to`, if `f` stands in between: past the side it is on already. */
export function roundWonder(f: MapFeature, p: V2, to: V2): V2 {
  const c = { x: f.pos.x - p.x, z: f.pos.z - p.z };
  const way = { x: to.x - p.x, z: to.z - p.z };
  const [d, len] = [Math.hypot(c.x, c.z), Math.hypot(way.x, way.z)];
  const along = (c.x * way.x + c.z * way.z) / (len || 1);
  const across = (way.x * c.z - way.z * c.x) / (len || 1);
  // (a goal before it, behind the aircraft's back or beside its way: straight on)
  const R = Math.min(SHAFT.roundM, Math.max(SHAFT.keepM + 8, dist(to, f.pos)));
  if (along <= 0 || along >= len + R || Math.abs(across) >= R || d < 1) return to;
  const a = Math.atan2(c.z, c.x) - (across >= 0 ? 1 : -1) * Math.asin(Math.min(1, R / d));
  return { x: p.x + Math.cos(a) * d, z: p.z + Math.sin(a) * d };
}

/** `p` kept out of the shaft of `f`. */
export function besideWonder(f: MapFeature, p: V2): V2 {
  const d = dist(p, f.pos);
  if (d >= SHAFT.keepM) return p;
  const k = SHAFT.keepM / (d || 1);
  return d < 0.01 ? { x: f.pos.x + SHAFT.keepM, z: f.pos.z } : { x: f.pos.x + (p.x - f.pos.x) * k, z: f.pos.z + (p.z - f.pos.z) * k };
}

export interface WonderSite {
  readonly width: number;
  readonly depth: number;
  readonly seed: number;
  /** Metres from here to the nearest thing it must keep off (water, capitals); negative: inside. */
  clearM(p: V2): number;
  heightM(p: V2): number;
}

/** Where the wonder stands: open ground, as near the middle of the map as there is. Null: nowhere. Draws from an RNG of its own. */
export function siteWonder(s: WonderSite): MapFeature | null {
  const rng = new Rng((s.seed * 97 + 0x3e1d) >>> 0);
  const first = Math.floor(rng.next() * LOOKS.length);
  const turned = rng.next();
  const middle = { x: s.width / 2, z: s.depth / 2 };
  const places: V2[] = [];
  for (let z = 180; z < s.depth - 180; z += 24) for (let x = 180; x < s.width - 180; x += 24) places.push({ x, z });
  places.sort((a, b) => dist(a, middle) - dist(b, middle) || a.z - b.z || a.x - b.x);
  /** How far the ground rises and falls where a wonder of radius `r` would stand (m). */
  const rough = (p: V2, r: number): number => {
    let lo = Infinity;
    let hi = -Infinity;
    for (let k = 0; k < 25; k++) {
      const d = k === 0 ? 0 : k < 9 ? r * 0.5 : r;
      const h = s.heightM({ x: p.x + Math.cos(k * 0.7854) * d, z: p.z + Math.sin(k * 0.7854) * d });
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
    return hi - lo;
  };
  // Level ground first; where a map has none, rolling ground is levelled, or a smaller wonder stands there.
  for (const most of [9, 16, 26]) {
    for (let k = 0; k < LOOKS.length; k++) {
      const { look, r, zh, en } = LOOKS[(first + k) % LOOKS.length];
      const pos = places.find((p) => s.clearM(p) >= r + WONDER_BANK_M && rough(p, r) <= most);
      if (!pos) continue;
      // (these show their faces to the south, where the camera stands: they turn only a little)
      const faced = look === 'ring' || look === 'gate';
      return { kind: 'wonder', name: { zh, en }, pos, radius: r, wonder: { look, turn: faced ? (turned - 0.5) * 1.1 : turned * Math.PI * 2 } };
    }
  }
  return null;
}

/** The obelisk on `summit`. */
export function obeliskAt(summit: V2): MapFeature {
  const { look, r, zh, en } = OBELISK_LOOK;
  return { kind: 'wonder', name: { zh, en }, pos: { ...summit }, radius: r, wonder: { look, turn: 0 } };
}

/** Sand (m) over the level ground of the dragon at (u, v) of its own axes: low dunes, and a drift that lies against its body. */
export function wonderSandM(u: number, v: number): number {
  const d = Math.hypot(u, v) / 178;
  const dunes = 2.1 * (1 + Math.sin(u * 0.052 + Math.sin(v * 0.031) * 1.4)) * (1 + 0.5 * Math.sin(v * 0.043 + 1));
  const along = clamp(1 - Math.abs(u + 20) / 150, 0, 1);
  const drift = (9.5 * Math.exp(-(((v - 20) / 25) ** 2)) + 6 * Math.exp(-(((v + 34) / 20) ** 2))) * along + 5 * Math.exp(-(((u - 142) / 30) ** 2) - (((v + 2) / 20) ** 2));
  return (dunes + drift) * clamp((1 - d) * 3.2, 0, 1);
}

/** Every heightfield node (or raster cell) within `reach` of `f`: its index, and its place in the wonder's own axes. */
function over(f: MapFeature, reach: number, nx: number, nz: number, cell: number, each: (k: number, u: number, v: number) => void): void {
  const cs = Math.cos(f.wonder!.turn);
  const sn = Math.sin(f.wonder!.turn);
  for (let j = Math.max(0, Math.floor((f.pos.z - reach) / cell)); j <= Math.min(nz - 1, (f.pos.z + reach) / cell); j++) {
    for (let i = Math.max(0, Math.floor((f.pos.x - reach) / cell)); i <= Math.min(nx - 1, (f.pos.x + reach) / cell); i++) {
      const dx = i * cell - f.pos.x;
      const dz = j * cell - f.pos.z;
      if (dx * dx + dz * dz < reach * reach) each(j * nx + i, dx * cs + dz * sn, -dx * sn + dz * cs);
    }
  }
}

/** Level the ground of wonder `f` in a heightfield of `cell` m. */
export function levelWonder(f: MapFeature, h: Float32Array, nx: number, nz: number, cell: number): void {
  if (!f.wonder) return;
  const reach = f.radius + WONDER_BANK_M;
  let sum = 0;
  let n = 0;
  over(f, f.radius, nx, nz, cell, (k) => { sum += h[k]; n++; });
  const base = sum / Math.max(1, n);
  const dragon = f.wonder.look === 'dragon';
  over(f, reach, nx, nz, cell, (k, u, v) => {
    const t = clamp((reach - Math.hypot(u, v)) / (reach - f.radius * 0.97), 0, 1);
    h[k] += (base - h[k]) * t * t * (3 - 2 * t) + (dragon ? wonderSandM(u, v) : 0);
  });
}

/** A massive part on the ground: a round one (`v2` a second end: a bar with round ends), or a box `hu` x `hv` turned by `turn`; `high` m. */
interface Solid { readonly u: number; readonly v: number; readonly high: number; readonly r?: number; readonly to?: readonly [number, number]; readonly hu?: number; readonly hv?: number; readonly turn?: number }

function solidsOf(look: WonderLook): Solid[] {
  if (look === 'dragon') {
    const s = DRAGON.spine;
    const out: Solid[] = [
      { u: DRAGON.skull[0] + 8, v: DRAGON.skull[1] - 7, to: [DRAGON.nose[0] - 8, DRAGON.nose[1] + 7], r: 12, high: 20 },
      // hips, the drawn-up leg's foot, the other wing's arm, a hind leg
      { u: -68, v: 2, to: [-55, 21], r: 3.5, high: 14 }, { u: -68, v: 2, to: [-55, -17], r: 3.5, high: 14 },
      { u: -58, v: 58, to: [-65, 63], r: 3, high: 6 }, { u: 65, v: 23, to: [61, 35], r: 4, high: 10 }, { u: 40, v: 71, to: [36, 77], r: 4, high: 6 },
    ];
    // Its body, where it lies in the sand: not where that covers it, nor where a squad walks under it.
    for (let i = 0; i < 80; i++) {
      const at = (i / 80) * (s.length - 1);
      const k = Math.floor(at);
      const [u, y, v] = [0, 1, 2].map((n) => s[k][n] + (s[k + 1][n] - s[k][n]) * (at - k));
      const body = dragonBodyM(at / (s.length - 1));
      const over = y - wonderSandM(u, v);
      if (over + body > 1.5 && over - body < 2.5) out.push({ u, v, r: Math.max(3, body), high: over + body });
    }
    for (let i = 0; i < DRAGON.ribs; i++) for (const side of [-1, 1]) { const p = ribAt(i, side); out.push({ u: p.x, v: p.z, r: 2.4, high: 14 }); }
    return out;
  }
  if (look === 'ring') {
    const foot = Math.sqrt(RING.r ** 2 - RING.up ** 2);
    return [-1, 1].map((s): Solid => ({ u: s * foot, v: RING.southM, r: 21, high: 40 })).concat([{ u: 40, v: 78, hu: 26, hv: 9, turn: 0.35, high: 12 }]);
  }
  if (look === 'temple') {
    const { baseM, topM, highM, tiers } = TEMPLE;
    return [
      ...Array.from({ length: tiers }, (_, t): Solid => { const half = baseM - (t * (baseM - topM)) / tiers; return { u: 0, v: 0, hu: half, hv: half, high: ((t + 1) * highM) / tiers }; }),
      { u: 0, v: 0, hu: 13, hv: baseM + 10, high: 8 }, { u: 0, v: 0, hu: baseM + 10, hv: 13, high: 8 },
      ...TEMPLE.needles.map(([u, v]): Solid => ({ u, v, hu: 6, hv: 6, high: 40 })),
      { u: -115, v: -43, hu: 6, hv: 13, high: 5 }, // (the head of the snapped one)
    ];
  }
  if (look === 'gate') {
    const { cleftM, thickM, highM, longM, plinthM } = GATE;
    return [-1, 1].flatMap((s): Solid[] => [
      { u: s * (cleftM + thickM / 2 + 7), v: 0, hu: thickM / 2 + 7, hv: longM + 10, high: plinthM },
      { u: s * (cleftM + thickM / 2), v: 0, hu: thickM / 2, hv: longM, high: highM * 0.45 },
      { u: s * (cleftM + thickM / 4), v: 0, hu: thickM / 4, hv: longM * 0.9, high: highM },
    ]);
  }
  if (look === 'obelisk') {
    const { footM, shaftM, stepM, stepHighM } = OBELISK;
    return [{ u: 0, v: 0, hu: stepM, hv: stepM, high: stepHighM }, { u: 0, v: 0, hu: footM, hv: footM, high: shaftM }];
  }
  const { footM, highM, porchM, porchHalfM, bladeX, bladeZ, bladeHighM } = HALL;
  return [
    { u: 0, v: 0, r: footM - 3, high: highM * 0.5 }, { u: 0, v: 0, r: footM * 0.75, high: highM },
    ...[0, 1].map((k): Solid => ({ u: 0, v: 0, hu: k ? porchHalfM : porchM, hv: k ? porchM : porchHalfM, high: 26 })),
    ...[0, 1].map((k): Solid => ({ u: 0, v: 0, hu: k ? 19 : porchM + 7, hv: k ? porchM + 7 : 19, high: 4 })),
    { u: bladeX, v: bladeZ, hu: 9, hv: 26, turn: 0.72, high: bladeHighM },
  ];
}

/** Put what is massive in wonder `f` on the building raster (roof height in m per cell). */
export function stampWonder(f: MapFeature, roof: Uint8Array, nx: number, nz: number, cell: number): void {
  if (!f.wonder) return;
  const parts = solidsOf(f.wonder.look).map((s) => {
    const turn = s.turn ?? 0;
    return { ...s, cs: Math.cos(turn), sn: Math.sin(turn) };
  });
  over(f, f.radius + 10, nx, nz, cell, (k, u, v) => {
    for (const s of parts) {
      const du = u - s.u;
      const dv = v - s.v;
      let inside: boolean;
      if (s.r !== undefined) {
        const eu = s.to ? s.to[0] - s.u : 0;
        const ev = s.to ? s.to[1] - s.v : 0;
        const t = s.to ? clamp((du * eu + dv * ev) / (eu * eu + ev * ev), 0, 1) : 0;
        inside = Math.hypot(du - eu * t, dv - ev * t) <= s.r;
      } else inside = Math.abs(du * s.cs + dv * s.sn) <= s.hu! && Math.abs(-du * s.sn + dv * s.cs) <= s.hv!;
      if (inside) roof[k] = Math.max(roof[k], Math.min(255, Math.round(s.high)));
    }
  });
}
