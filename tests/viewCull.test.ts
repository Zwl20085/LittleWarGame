import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ObjectiveMarkers } from '../src/render/objectiveMarkers';
import { headquartersGeometry } from '../src/render/headquarters';
import { buildWaterArrays, simplifyWater, waterTiles, WATER_TILE } from '../src/render/water/waterMesh';
import type { Terrain } from '../src/sim/terrain';
import type { Faction, Objective } from '../src/sim/types';

/** 6.4 rendering round: what is outside the view is not drawn. */
const flat = { heightAt: () => 0 } as unknown as Terrain;
const factions = [{ color: '#ff0000' }, { color: '#0000ff' }] as unknown as Faction[];
const objective = (id: string, x: number, z: number): Objective => ({ id, pos: { x, z }, owner: -1, contested: false, progress: {} }) as unknown as Objective;
const cameraOver = (x: number, z: number): THREE.PerspectiveCamera => {
  const c = new THREE.PerspectiveCamera(40, 16 / 9, 1, 3000);
  c.position.set(x, 200, z + 200);
  c.lookAt(x, 0, z);
  c.updateMatrixWorld(true);
  c.matrixWorldInverse.copy(c.matrixWorld).invert();
  return c;
};

describe('objective markers', () => {
  const os = [objective('a', 0, 0), objective('b', 1500, 0), objective('c', 1540, 20)];
  const make = (): { m: ObjectiveMarkers; im: THREE.InstancedMesh[] } => {
    const m = new ObjectiveMarkers(os, flat);
    return { m, im: m.group.children as THREE.InstancedMesh[] };
  };

  it('draws only the markers near the view, each at its place in its colour', () => {
    const { m, im: [poles, flags, rings, arcs] } = make();
    os[1].owner = 1;
    os[2].owner = 0;
    m.sync(os, factions, () => 10);
    m.cull(cameraOver(0, 0));
    expect([poles.count, flags.count, rings.count, arcs.count]).toEqual([1, 1, 1, 0]);
    m.cull(cameraOver(1500, 0));
    expect(poles.count).toBe(2);
    const at = new THREE.Matrix4(), c = new THREE.Color();
    flags.getMatrixAt(0, at);
    expect(at.elements[12]).toBeCloseTo(1500);
    flags.getColorAt(0, c);
    expect([c.r, c.b]).toEqual([0, 1]);
    flags.getColorAt(1, c);
    expect([c.r, c.b]).toEqual([1, 0]);
  });

  it('an arc is drawn only for a capture under way, and nothing is uploaded while nothing changes', () => {
    const { m, im: [, flags, , arcs] } = make();
    const cam = cameraOver(1500, 0);
    (os[2] as { progress: Record<number, number> }).progress = { 1: 5 };
    m.sync(os, factions, () => 10);
    m.cull(cam);
    expect(arcs.count).toBe(1);
    expect((arcs.geometry.getAttribute('aFrac') as THREE.BufferAttribute).getX(0)).toBeCloseTo(0.5);
    const v = flags.instanceMatrix.version;
    m.sync(os, factions, () => 10);
    m.cull(cam);
    expect(flags.instanceMatrix.version).toBe(v);
  });
});

describe('water tiles', () => {
  it('hold every triangle of the sheet once, each in the tile of its middle', () => {
    const n = 200, cell = 4;
    const position = new Float32Array((n + 1) * (n + 1) * 3);
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) position.set([i * cell, 0, j * cell], (j * (n + 1) + i) * 3);
    const index: number[] = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const a = j * (n + 1) + i; index.push(a, a + n + 1, a + 1, a + 1, a + n + 1, a + n + 2); }
    const tiles = waterTiles({ position, index: new Uint32Array(index) });
    expect(tiles.length).toBe(Math.ceil((n * cell) / WATER_TILE) ** 2);
    expect(tiles.reduce((s, t) => s + t.length, 0)).toBe(index.length);
    for (const t of tiles) {
      const xs = Array.from(t, (v) => position[v * 3]);
      expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(WATER_TILE + 2 * cell);
    }
  });
});

describe('merged water', () => {
  // A lake 600 m wide with a shelving bed, a channel in it and an island: straight and crooked parts.
  const nx = 200, nz = 200, cell = 4;
  const ground = new Array(nx * nz).fill(0), waterSurface = new Array(nx * nz).fill(Number.NaN);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const r = Math.hypot(i - 100, j - 100), isle = Math.hypot(i - 130, j - 90);
    ground[j * nx + i] = Math.max(-8, Math.min(2, (r - 75) * 0.5), 2 - isle * 0.6);
    if (ground[j * nx + i] < 0) waterSurface[j * nx + i] = 0;
  }
  const full = buildWaterArrays({ nx, nz, cell, ground, waterSurface }, ground, [], [])!;
  const few = simplifyWater(full, nx, nz, cell);
  const area = (a: typeof full): number => {
    let s = 0;
    for (let k = 0; k < a.index.length; k += 3) {
      const [p, q, r] = [0, 1, 2].map((n) => [a.position[a.index[k + n] * 3], a.position[a.index[k + n] * 3 + 2]]);
      s += ((q[0] - p[0]) * (r[1] - p[1]) - (r[0] - p[0]) * (q[1] - p[1])) / 2;
    }
    return s;
  };

  it('covers the same ground, the same way up, with a fraction of the triangles', () => {
    expect(few.index.length).toBeLessThan(full.index.length * 0.6);
    expect(area(few)).toBeCloseTo(area(full), 3);
  });

  it('leaves no gap: every edge inside the sheet belongs to two triangles', () => {
    const rim = (a: typeof full): number => {
      const n = new Map<string, number>();
      for (let k = 0; k < a.index.length; k += 3) for (let e = 0; e < 3; e++) {
        const [u, v] = [a.index[k + e], a.index[k + ((e + 1) % 3)]];
        const key = u < v ? `${u},${v}` : `${v},${u}`;
        n.set(key, (n.get(key) ?? 0) + 1);
      }
      return [...n.values()].filter((c) => c !== 2).length;
    };
    // Only the outline of the sheet, which is the same in both.
    expect(rim(few)).toBe(rim(full));
  });
});

describe('headquarters', () => {
  it('one geometry of a few thousand triangles inside its old footprint', () => {
    const g = headquartersGeometry(new THREE.Color('#446688'));
    g.computeBoundingBox();
    const b = g.boundingBox!;
    expect(g.getAttribute('position').count / 3).toBeLessThan(3500);
    expect(b.max.x - b.min.x).toBeLessThan(26);
    expect(b.max.y).toBeLessThan(33);
    expect(Number.isFinite(g.boundingSphere!.radius)).toBe(true);
  });
});
