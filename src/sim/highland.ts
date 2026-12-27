import { ValueNoise } from './noise';
import { Rng } from './rng';
import { clamp, dist, type V2 } from './vec';

/**
 * The land of peaks (MatchConfig.land 'mountains'): not ranges set on a plain, but mountains everywhere with a net of valleys cut
 * between them. The net comes first (basins, the valleys and the passes that join them), so every part of the map can be reached
 * whatever the ridges do; the ground rises with the distance from it. In the middle stands one summit above all others, with a
 * road that winds up it; mapgen.ts sets the obelisk there (wonder.ts). Deterministic, with an RNG and noise of its own.
 */
export const HIGHLAND = {
  /** Basins: this far apart at least, as wide as this (radius), and this far from the shore (m). */
  basinApartM: 400, basinM: [90, 145], basinShoreM: 240,
  /** Half the width of a valley's floor (m), and how far its middle swings aside. */
  valleyM: [44, 78], swingM: 95,
  /** Neighbouring basins that no valley needs to join: share joined by one all the same, share joined by a pass over the ridge. */
  valleyP: 0.42, passP: 0.36,
  /** The saddle of a pass (m over the valleys), and how fast the ridge rises beside its road. */
  passM: 24, passRise: 0.5,
  /** The ridges: the height they tend to far from any valley (m), and how fast they rise from the valley floor. */
  ridgeM: 205, rise: 0.82,
  /** Valley walls wander by this much (m). */
  warpM: 42,
  /** The coast is open ground for so far inland (m): here and there a headland closes it. */
  coastM: [30, 160],
  /** The mountains end so far from the edge of the land frame (m): beyond it the coast is drawn from the edge. */
  edgeM: 150,
  /** Capitals keep open ground round them (m). */
  capitalM: 560,
  /** The summit in the middle: its foot (radius), the ring of valleys round it, its height over the valleys, the level place on top, and how far off the rivers keep (m). */
  peak: { footM: 520, ringM: 610, highM: 245, topM: 98, riverM: 640 },
  /** The road up: times round the mountain, where it starts (radius), its bed and the slope beside it (half widths, m). */
  climb: { turns: 1.35, fromM: 505, bedM: 12, sideM: 38 },
  /** No river is wider here (m). */
  riverM: 46,
  /** A station stands on ground no steeper than this (deg). */
  stationDeg: 12,
} as const;

interface Way { readonly pts: V2[]; readonly half: number; readonly pass: boolean; readonly x0: number; readonly x1: number; readonly z0: number; readonly z1: number }

export interface Highland {
  /** How high the mountains stand over the low ground at each node of the map grid (m), before erosion. */
  readonly lift: Float32Array;
  readonly summit: V2;
  /** The road up the summit, from its foot to the level place on top. */
  readonly climb: V2[];
  /** The saddles of the passes, and the highest tops between the valleys. */
  readonly passes: V2[];
  readonly tops: V2[];
  /** Lay the level top and the bed of the road up in the heightfield. */
  shape(h: Float32Array): void;
}

const REACH = 520;

function segDist(x: number, z: number, a: V2, b: V2): number {
  const vx = b.x - a.x;
  const vz = b.z - a.z;
  const t = clamp(((x - a.x) * vx + (z - a.z) * vz) / (vx * vx + vz * vz || 1), 0, 1);
  return Math.hypot(x - a.x - vx * t, z - a.z - vz * t);
}

export function highland(o: { readonly width: number; readonly depth: number; readonly cell: number; readonly seed: number; readonly capitals: readonly V2[]; readonly shoreAt: (p: V2) => number }): Highland {
  const { width: W, depth: D, cell, capitals, shoreAt } = o;
  const M = HIGHLAND;
  const rng = new Rng((o.seed * 131 + 0x51a7) >>> 0);
  const noise = new ValueNoise(o.seed + 909);
  const summit = { x: W / 2, z: D / 2 };

  // --- the basins: the capitals, a ring round the summit, and as many more as find room ---
  const basins: { p: V2; r: number }[] = capitals.map((p) => ({ p, r: M.capitalM }));
  const ringN = 7;
  const a0 = rng.range(0, Math.PI * 2);
  const ring: number[] = [];
  for (let k = 0; k < ringN; k++) {
    const a = a0 + ((k + rng.range(-0.15, 0.15)) / ringN) * Math.PI * 2;
    const r = M.peak.ringM + rng.range(-20, 50);
    ring.push(basins.length);
    basins.push({ p: { x: summit.x + Math.cos(a) * r, z: summit.z + Math.sin(a) * r }, r: rng.range(70, 100) });
  }
  for (let tries = 0; tries < 1500; tries++) {
    const p = { x: rng.range(0, W), z: rng.range(0, D) };
    const r = rng.range(M.basinM[0], M.basinM[1]);
    if (shoreAt(p) < M.basinShoreM || dist(p, summit) < M.peak.ringM + 260 || capitals.some((c) => dist(c, p) < M.capitalM + 170)) continue;
    if (basins.some((b, k) => k >= capitals.length && dist(b.p, p) < M.basinApartM)) continue;
    basins.push({ p, r });
  }

  // --- the ways: neighbours (no third basin in the circle over the two), a tree of valleys through all of them, more of either kind ---
  const near: { a: number; b: number; d: number }[] = [];
  for (let a = 0; a < basins.length; a++) for (let b = a + 1; b < basins.length; b++) {
    const [p, q] = [basins[a].p, basins[b].p];
    const d = dist(p, q);
    const mid = { x: (p.x + q.x) / 2, z: (p.z + q.z) / 2 };
    if (segDist(summit.x, summit.z, p, q) < M.peak.footM - 40 || basins.some((c, k) => k !== a && k !== b && dist(c.p, mid) < d / 2)) continue;
    near.push({ a, b, d });
  }
  near.sort((x, y) => x.d - y.d || x.a - y.a || x.b - y.b);
  const root = basins.map((_, k) => k);
  const find = (k: number): number => { while (root[k] !== k) k = root[k] = root[root[k]]; return k; };
  const ways: Way[] = [];
  const passes: V2[] = [];
  const join = (a: number, b: number, pass: boolean): void => {
    root[find(a)] = find(b);
    const [p, q] = [basins[a].p, basins[b].p];
    const d = dist(p, q);
    const nrm = { x: -(q.z - p.z) / d, z: (q.x - p.x) / d };
    const round = ring.includes(a) && ring.includes(b);
    const pts: V2[] = [];
    const s1 = rng.range(-1, 1) * (round ? 0.2 : 1);
    const s2 = rng.range(-1, 1) * (round ? 0.2 : 1);
    for (let k = 0; k <= 8; k++) {
      const t = k / 8;
      const off = M.swingM * Math.min(1, d / 500) * (s1 * Math.sin(Math.PI * t) + 0.6 * s2 * Math.sin(2 * Math.PI * t));
      pts.push({ x: p.x + (q.x - p.x) * t + nrm.x * off, z: p.z + (q.z - p.z) * t + nrm.z * off });
    }
    const [x, z] = [pts.map((v) => v.x), pts.map((v) => v.z)];
    ways.push({ pts, half: rng.range(M.valleyM[0], M.valleyM[1]), pass, x0: Math.min(...x) - REACH, x1: Math.max(...x) + REACH, z0: Math.min(...z) - REACH, z1: Math.max(...z) + REACH });
    // (one that comes out on a capital's plain is no pass to speak of)
    if (pass && !capitals.some((c) => dist(c, pts[4]) < M.capitalM + 120)) passes.push(pts[4]);
  };
  for (let k = 0; k < ringN; k++) join(ring[k], ring[(k + 1) % ringN], false);
  for (const e of near) {
    if (ring.includes(e.a) && ring.includes(e.b)) continue;
    if (find(e.a) !== find(e.b)) join(e.a, e.b, false);
    else {
      const roll = rng.next();
      const capital = e.a < capitals.length || e.b < capitals.length;
      if (roll < M.valleyP || (capital && roll < 0.7)) join(e.a, e.b, false);
      else if (roll < M.valleyP + M.passP || capital) join(e.a, e.b, true);
    }
  }

  // --- the ground: how far from the net, on every second node, the rest between them ---
  const nx = Math.floor(W / cell) + 1;
  const nz = Math.floor(D / cell) + 1;
  const step = cell * 2;
  const cx = Math.ceil(W / step) + 1;
  const cz = Math.ceil(D / step) + 1;
  const coarse = new Float32Array(cx * cz);
  for (let j = 0; j < cz; j++) for (let i = 0; i < cx; i++) {
    const [px, pz] = [i * step, j * step];
    const x = px + (noise.fbm(px / 170, pz / 170, 3) - 0.5) * 2 * M.warpM;
    const z = pz + (noise.fbm(px / 170 + 60, pz / 170 + 9, 3) - 0.5) * 2 * M.warpM;
    let off = REACH as number;
    let cap = Infinity;
    for (const b of basins) off = Math.min(off, Math.hypot(x - b.p.x, z - b.p.z) - b.r);
    for (const w of ways) {
      if (x < w.x0 || x > w.x1 || z < w.z0 || z > w.z1) continue;
      let d = Infinity;
      for (let s = 0; s + 1 < w.pts.length; s++) d = Math.min(d, segDist(x, z, w.pts[s], w.pts[s + 1]));
      if (w.pass) cap = Math.min(cap, M.passM + Math.max(0, d - 22) * M.passRise);
      else off = Math.min(off, d - w.half);
    }
    const shore = shoreAt({ x: px, z: pz });
    off = Math.min(off, shore - (M.coastM[0] + (M.coastM[1] - M.coastM[0]) * clamp((noise.fbm(px / 420 + 7, pz / 420 + 3, 2) - 0.3) * 2.4, 0, 1)));
    let up = 0;
    if (off > 0) {
      const crest = 0.72 + 0.56 * noise.fbm(px / 240 + 21, pz / 240 + 5, 2);
      up = Math.min(cap, M.ridgeM * crest * (1 - Math.exp((-off * M.rise) / M.ridgeM)));
    }
    const r = Math.hypot(px - summit.x, pz - summit.z) + (noise.fbm(px / 130 + 3, pz / 130 + 70, 2) - 0.5) * 60;
    if (r < M.peak.footM) up = Math.max(up, M.peak.highM * Math.min(1, ((M.peak.footM - r) / (M.peak.footM - M.peak.topM)) ** 1.2));
    coarse[j * cx + i] = up * clamp(Math.min(px, pz, W - px, D - pz) / M.edgeM - 0.1, 0, 1);
  }
  const lift = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = (j >> 1) * cx + (i >> 1);
    const [a, b] = [i & 1, (j & 1) * cx];
    lift[j * nx + i] = (coarse[k] + coarse[k + a] + coarse[k + b] + coarse[k + a + b]) / 4;
  }

  // (the saddle itself: the most level place about there, for the ground was warped)
  const flat = (p: V2): V2 => {
    let best = p;
    let bs = Infinity;
    for (let j = Math.round((p.z - 64) / step); j <= (p.z + 64) / step; j++) for (let i = Math.round((p.x - 64) / step); i <= (p.x + 64) / step; i++) {
      if (i < 1 || j < 1 || i > cx - 2 || j > cz - 2) continue;
      const k = j * cx + i;
      const s = Math.hypot(coarse[k + 1] - coarse[k - 1], coarse[k + cx] - coarse[k - cx]);
      if (s < bs) { bs = s; best = { x: i * step, z: j * step }; }
    }
    return best;
  };

  // --- the tops between the valleys, for their names ---
  const tops: V2[] = [];
  const high: { p: V2; h: number }[] = [];
  for (let j = 10; j < cz - 10; j += 8) for (let i = 10; i < cx - 10; i += 8) {
    const p = { x: i * step, z: j * step };
    if (coarse[j * cx + i] > 85 && dist(p, summit) > M.peak.ringM) high.push({ p, h: coarse[j * cx + i] });
  }
  high.sort((a, b) => b.h - a.h || a.p.z - b.p.z || a.p.x - b.p.x);
  for (const q of high) if (tops.length < 9 && !tops.some((t) => dist(t, q.p) < 520)) tops.push(q.p);

  // --- the road up: a spiral from the ring of valleys to the top ---
  const climb: V2[] = [];
  const C = M.climb;
  const way = rng.chance(0.5) ? 1 : -1;
  const n = 90;
  // (it arrives from the south, where the camera stands)
  const end = Math.PI / 2;
  for (let k = 0; k <= n; k++) {
    const t = k / n;
    const r = C.fromM + (M.peak.topM - 14 - C.fromM) * t;
    const a = end - way * C.turns * Math.PI * 2 * (1 - t);
    climb.push({ x: summit.x + Math.cos(a) * r, z: summit.z + Math.sin(a) * r });
  }

  const shape = (h: Float32Array): void => {
    const at = (p: V2): number => h[clamp(Math.round(p.z / cell), 0, nz - 1) * nx + clamp(Math.round(p.x / cell), 0, nx - 1)];
    const top = at(climb[0]) + M.peak.highM;
    const from = at(climb[0]);
    // The level place on top first, then the bed: at every node the nearest stretch of the road says how high it lies there.
    const R = C.fromM + C.sideM + 20;
    const was = h.slice();
    for (let j = Math.max(0, Math.floor((summit.z - R) / cell)); j <= Math.min(nz - 1, (summit.z + R) / cell); j++) {
      for (let i = Math.max(0, Math.floor((summit.x - R) / cell)); i <= Math.min(nx - 1, (summit.x + R) / cell); i++) {
        const p = { x: i * cell, z: j * cell };
        const r = dist(p, summit);
        if (r > R) continue;
        const k = j * nx + i;
        const flat = clamp((M.peak.topM + 60 - r) / 60, 0, 1);
        let g = was[k] + (top - was[k]) * flat * flat * (3 - 2 * flat);
        let best = Infinity;
        let y = 0;
        for (let s = 0; s < n; s++) {
          const [a, b] = [climb[s], climb[s + 1]];
          const l2 = (b.x - a.x) ** 2 + (b.z - a.z) ** 2;
          const t = clamp(((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / l2, 0, 1);
          const d = Math.hypot(p.x - a.x - (b.x - a.x) * t, p.z - a.z - (b.z - a.z) * t);
          if (d < best) { best = d; y = from + (top - from) * ((s + t) / n); }
        }
        const w = clamp((C.bedM + C.sideM - best) / C.sideM, 0, 1);
        g += (y - g) * w * w * (3 - 2 * w);
        h[k] = g;
      }
    }
  };
  return { lift, summit, climb, passes: passes.map(flat), tops, shape };
}
