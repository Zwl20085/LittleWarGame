import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CLOD_TRIS, clodGeometries, HEIGHT_K } from '../src/render/ground/cover/clodShapes';
import { blobMatrix, CLOD_COLORS, CLODS, Clods, clodMatrix } from '../src/render/ground/cover/clods';
import { CLOD_SHAPES, craterDebris, DEBRIS, type DebrisSurface } from '../src/render/ground/cover/craterDebris';

/** Crater debris: low irregular chunks and paving fragments, placed by the landing surface. */

const earth = (): DebrisSurface => 'earth';
const paved = (): DebrisSurface => 'paved';

describe('clod shapes', () => {
  const geos = clodGeometries();
  it('four base shapes, each at most 20 triangles, unit footprint, base on y = 0, low', () => {
    expect(geos).toHaveLength(CLOD_SHAPES.length);
    geos.forEach((g, i) => {
      const tris = g.getAttribute('position').count / 3;
      expect(tris).toBe(CLOD_TRIS[i]);
      expect(tris).toBeLessThanOrEqual(20);
      const b = g.boundingBox as THREE.Box3;
      expect(b.min.y).toBeCloseTo(0, 5);
      expect(Math.max(b.max.x - b.min.x, b.max.z - b.min.z)).toBeCloseTo(1, 5);
      expect(b.max.y).toBeCloseTo(HEIGHT_K[i], 5);
      expect(g.getAttribute('normal')).toBeDefined();
    });
  });

  it('placed pieces: height <= 0.45 x largest horizontal extent (own frame) for every shape x seed sample; resting on the ground', () => {
    const v = new THREE.Vector3();
    const m = new THREE.Matrix4();
    let n = 0, worst = 0;
    for (let seed = 0; seed < 60; seed++) {
      for (const surf of [earth, paved]) {
        for (const p of craterDebris(seed * 13, seed * 7, 2 + (seed % 5), seed, surf)) {
          const g = geos[p.shape];
          const pos = g.getAttribute('position');
          const box = (q: typeof p) => {
            clodMatrix(q, 10, HEIGHT_K[q.shape], m);
            const lo = new THREE.Vector3(Infinity, Infinity, Infinity), hi = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
            for (let i = 0; i < pos.count; i++) { v.fromBufferAttribute(pos, i).applyMatrix4(m); lo.min(v); hi.max(v); }
            return { lo, hi };
          };
          // The piece's own proportions (untilted).
          const flat = box({ ...p, tilt: 0 });
          worst = Math.max(worst, (flat.hi.y - flat.lo.y) / Math.max(flat.hi.x - flat.lo.x, flat.hi.z - flat.lo.z));
          // As placed (tilted): touches the ground, wedged in a little, never floating or buried.
          const { lo, hi } = box(p);
          expect(lo.y).toBeLessThanOrEqual(10);
          expect(lo.y).toBeGreaterThan(10 - 0.3 * p.size);
          expect(hi.y).toBeGreaterThan(10);
          expect(p.tilt).toBeLessThanOrEqual(0.35);
          n++;
        }
      }
    }
    expect(n).toBeGreaterThan(1000);
    expect(worst).toBeLessThanOrEqual(0.45);
  });
});

describe('crater debris placement', () => {
  it('is deterministic by seed and position', () => {
    expect(craterDebris(100, 50, 4, 9, earth)).toEqual(craterDebris(100, 50, 4, 9, earth));
    expect(craterDebris(100, 50, 4, 10, earth)).not.toEqual(craterDebris(100, 50, 4, 9, earth));
    expect(craterDebris(0, 0, 0.5, 1, earth)).toHaveLength(0);
  });

  it('chooses material and shape by the landing surface; none on water or in buildings', () => {
    const e = Array.from({ length: 40 }, (_, s) => craterDebris(s * 11, 5, 4, s, earth)).flat();
    const p = Array.from({ length: 40 }, (_, s) => craterDebris(s * 11, 5, 4, s, paved)).flat();
    const share = (a: typeof e, f: (x: (typeof e)[number]) => boolean): number => a.filter(f).length / a.length;
    // Earth: earth clods (chunks, sheared, wedges) and ~15 % pale stones; no paving.
    expect(share(e, (x) => x.stuff === 'paving')).toBe(0);
    expect(share(e, (x) => x.stuff === 'stone')).toBeGreaterThan(0.08);
    expect(share(e, (x) => x.stuff === 'stone')).toBeLessThan(0.22);
    expect(share(e, (x) => x.stuff === 'earth' && x.shape === 3)).toBe(0);
    // Paved: mostly paving fragments, mostly slabs and wedges; a little earth; no field stones.
    expect(share(p, (x) => x.stuff === 'paving')).toBeGreaterThan(0.65);
    expect(share(p, (x) => x.stuff === 'stone')).toBe(0);
    expect(share(p.filter((x) => x.stuff === 'paving'), (x) => x.shape === 3 || x.shape === 2)).toBeGreaterThan(0.8);
    // Water / building: nothing lands. A half-and-half surface drops about half.
    expect(craterDebris(100, 50, 4, 9, () => 'none')).toHaveLength(0);
    const half = craterDebris(100, 50, 6, 3, (x) => (x < 100 ? 'none' : 'earth'));
    expect(half.every((q) => q.x >= 100)).toBe(true);
    // The same piece keeps its place and size whatever lands beside it.
    const all = craterDebris(100, 50, 6, 3, earth);
    for (const q of half) expect(all.some((a) => a.x === q.x && a.z === q.z && a.size === q.size)).toBe(true);
  });

  it('densest at the rim, thinning out to ~2.7 radii; lumps at the rim, crumbs further out', () => {
    const R = 5;
    const pts = Array.from({ length: 80 }, (_, s) => craterDebris(1000, 1000, R, s, earth)).flat();
    const d = pts.map((q) => Math.hypot(q.x - 1000, q.z - 1000) / R);
    expect(Math.min(...d)).toBeGreaterThanOrEqual(DEBRIS.reach[0] - 1e-9);
    expect(Math.max(...d)).toBeLessThanOrEqual(DEBRIS.reach[1] + 1e-9);
    const band = (a: number, b: number): number => d.filter((x) => x >= a && x < b).length / (b * b - a * a);
    expect(band(0.8, 1.2)).toBeGreaterThan(band(1.2, 1.8) * 1.5);
    expect(band(1.2, 1.8)).toBeGreaterThan(band(1.8, 2.7));
    const mean = (a: number[]): number => a.reduce((x, y) => x + y, 0) / a.length;
    const rim = pts.filter((_, k) => d[k] < 1.2).map((q) => q.size);
    const far = pts.filter((_, k) => d[k] > 1.9).map((q) => q.size);
    expect(mean(rim)).toBeGreaterThan(2 * mean(far));
    expect(rim.filter((s) => s >= 0.2).length / rim.length).toBeGreaterThan(0.3);
    expect(Math.max(...far)).toBeLessThanOrEqual(0.2);
    expect(Math.max(...pts.map((q) => q.size))).toBeLessThanOrEqual(DEBRIS.maxSize);
  });

  it('earth: 6-10 big rim lumps (0.3-0.5 m) per crater plus a third of the crumbs', () => {
    for (let seed = 0; seed < 30; seed++) {
      const R = 3, cx = 5000 + seed * 40;
      const pts = craterDebris(cx, 500, R, seed, earth);
      const lumps = pts.filter((q) => q.size >= 0.3 - 1e-9);
      expect(lumps.length).toBeGreaterThanOrEqual(DEBRIS.lumps[0]);
      expect(lumps.length).toBeLessThanOrEqual(DEBRIS.lumps[1]);
      for (const q of lumps) {
        const d = Math.hypot(q.x - cx, q.z - 500) / R;
        expect(d).toBeGreaterThanOrEqual(DEBRIS.lumpBand[0] - 1e-9);
        expect(d).toBeLessThanOrEqual(DEBRIS.lumpBand[1] + 1e-9);
        expect(q.size).toBeLessThanOrEqual(DEBRIS.lumpSize[1] + 1e-9);
      }
      const crumbs = pts.filter((q) => q.size < 0.3);
      // A third of the 12 scattered pieces: 4, small.
      expect(crumbs.length).toBe(4);
      for (const q of crumbs) expect(q.size).toBeLessThanOrEqual(DEBRIS.farSize[1] + 1e-9);
    }
  });

  it('paved ground: twice the pieces in the rim band, larger, rim slabs heaved and leaning outward', () => {
    const R = 4;
    const inRim = (surf: () => DebrisSurface) => Array.from({ length: 40 }, (_, s) => craterDebris(2000, 2000, R, s, surf)).flat().filter((q) => Math.hypot(q.x - 2000, q.z - 2000) / R <= DEBRIS.rimBand);
    const e = inRim(earth), p = inRim(paved);
    expect(p.length).toBeGreaterThan(1.8 * e.length);
    const mean = (a: number[]): number => a.reduce((x, y) => x + y, 0) / a.length;
    expect(mean(p.filter((q) => q.stuff === 'paving').map((q) => q.size))).toBeGreaterThan(0.15);
    const heaved = p.filter((q) => q.stuff === 'paving' && q.shape !== 0);
    expect(heaved.length).toBeGreaterThan(20);
    const m = new THREE.Matrix4();
    const up = new THREE.Vector3();
    for (const q of heaved) {
      expect(q.tilt).toBeGreaterThanOrEqual(DEBRIS.rimTilt[0]);
      expect(q.tilt).toBeLessThanOrEqual(DEBRIS.rimTilt[1]);
      // The piece's up axis leans away from the crater centre.
      clodMatrix(q, 0, HEIGHT_K[q.shape], m);
      up.set(m.elements[4], m.elements[5], m.elements[6]).normalize();
      const rx = q.x - 2000, rz = q.z - 2000;
      expect(up.x * rx + up.z * rz).toBeGreaterThan(0);
    }
    // Loose earth pieces barely tilt.
    expect(Math.max(...e.map((q) => q.tilt))).toBeLessThanOrEqual(DEBRIS.tilt);
  });

  it('earth clods are mid-brown (not near-black, not pale); paving mixes buff, cobble grey and a few stained pieces', () => {
    const lum = (c: THREE.Color): number => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    // Mid-brown: not near-black (the round-1 balls were ~0.03), not pale.
    for (const c of CLOD_COLORS.earth) { expect(lum(c)).toBeGreaterThan(0.08); expect(lum(c)).toBeLessThan(0.2); }
    const pv = CLOD_COLORS.paving.map(lum);
    expect(Math.max(...pv) - Math.min(...pv)).toBeGreaterThan(0.2);
  });
});

describe('clods mesh', () => {
  it('keeps the 12000 cap over the four shape rings, one blob per piece, and grows in over the zoom band (no pop)', () => {
    const c = new Clods(CLODS.cap);
    expect(c.meshes).toHaveLength(4);
    expect(c.capacity).toBeGreaterThanOrEqual(CLODS.cap);
    expect(c.capacity).toBeLessThanOrEqual(CLODS.cap + 4);
    const pts = craterDebris(50, 50, 5, 1, earth);
    c.add(pts, () => 0);
    // One contact blob per piece.
    c.update(20, true);
    expect(c.blobMeshes.reduce((n, m) => n + m.count, 0)).toBe(pts.length);
    expect(c.meshes.reduce((n, m) => n + m.count, 0)).toBe(pts.length);
    const k = (ppm: number): number => {
      c.update(ppm, true);
      return (c as unknown as { fade: { value: number } }).fade.value;
    };
    expect(k(5)).toBe(0);
    expect(c.meshes.some((m) => m.visible)).toBe(false);
    const mid = k(CLODS.fromPpm * (1 + CLODS.fadeFrom) / 2);
    expect(mid).toBeGreaterThan(0.2);
    expect(mid).toBeLessThan(0.8);
    expect(c.meshes.some((m) => m.visible)).toBe(true);
    expect(k(CLODS.fromPpm)).toBe(1);
    expect(k(30)).toBe(1);
  });

  it('blob layers: one instance per piece (strong on earth ground, weak on paved ground incl. its earth pieces), centred under it, flat just above the ground, wider than the piece', () => {
    const c = new Clods(CLODS.cap);
    const ground = (x: number, z: number): number => 5 + 0.01 * x - 0.02 * z;
    const pts = [...craterDebris(300, 300, 4, 7, earth), ...craterDebris(320, 300, 3, 8, paved)];
    c.add(pts, ground);
    c.update(20, true);
    const [strong, weak] = c.blobMeshes;
    const strongPts = pts.filter((p) => !p.onPaving), weakPts = pts.filter((p) => p.onPaving);
    // Earth thrown onto paving takes the weak blob too.
    expect(weakPts.some((p) => p.stuff === 'earth')).toBe(true);
    expect(strongPts.every((p) => p.stuff !== 'paving')).toBe(true);
    expect(strongPts.length).toBeGreaterThan(5);
    expect(weakPts.length).toBeGreaterThan(5);
    expect(strong.count).toBe(strongPts.length);
    expect(weak.count).toBe(weakPts.length);
    expect(strong.material).toMatchObject({ transparent: true, depthWrite: false, opacity: CLODS.blobStrong.opacity });
    expect(weak.material).toMatchObject({ transparent: true, depthWrite: false, opacity: CLODS.blobWeak.opacity });
    expect(strong.visible && weak.visible).toBe(true);
    const geo = strong.geometry;
    const m = new THREE.Matrix4(), v = new THREE.Vector3();
    // Ring order is piece order within each layer (no wrap here).
    const placed = [...strongPts.map((p, i) => [p, strong, i] as const), ...weakPts.map((p, i) => [p, weak, i] as const)];
    placed.forEach(([p, mesh, i]) => {
      mesh.getMatrixAt(i, m);
      // Stored as float32: equal to the double-precision matrix to float precision.
      blobMatrix(p, ground(p.x, p.z)).elements.forEach((e, k) => expect(m.elements[k]).toBeCloseTo(e, 3));
      const pos = geo.getAttribute('position');
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, cx = 0, cz = 0;
      for (let k = 0; k < pos.count; k++) {
        v.fromBufferAttribute(pos, k).applyMatrix4(m);
        x0 = Math.min(x0, v.x); x1 = Math.max(x1, v.x); y0 = Math.min(y0, v.y); y1 = Math.max(y1, v.y);
        cx += v.x / pos.count; cz += v.z / pos.count;
      }
      expect(cx).toBeCloseTo(p.x, 3);
      expect(cz).toBeCloseTo(p.z, 3);
      // Horizontal, CLODS.blobLift above the ground at the piece.
      expect(y1 - y0).toBeLessThan(1e-6);
      expect(y0).toBeCloseTo(ground(p.x, p.z) + CLODS.blobLift, 5);
      // Wider than the piece's footprint.
      expect(x1 - x0).toBeGreaterThan(0.8 * p.size);
    });
  });
});
