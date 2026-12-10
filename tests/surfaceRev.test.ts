import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch, step, type Match } from '../src/sim/sim';
import { bridgeSites } from '../src/sim/bridgeSites';
import { cutCrossing, restoreCrossing } from '../src/sim/bridgeCut';
import { paintRoad } from '../src/sim/transportjobs';
import { Ground } from '../src/sim/terrain';
import { TerrainView } from '../src/render/terrainView';
import type { World } from '../src/sim/world';

/**
 * TerrainView.surfaceRev (units cache the ground under halted units): it changes exactly when a
 * value surfaceInto returns changes, for every runtime terrain writer, and never on plain frames.
 */

const cfg = { mapId: 'generated' as const, factions: 4, infoMode: 'open' as const, seed: 7, difficulty: 'normal' as const, playerSlot: 0, spectate: true };
let M: Match;
let view: TerrainView;
beforeAll(() => {
  M = createMatch(loadGameData(), cfg);
  const t = M.world.terrain;
  // The real methods on a bare instance (the constructor needs WebGL assets). Render heights and
  // shore levels are fixed after construction, so any fixed arrays stand in for them.
  view = Object.create(TerrainView.prototype) as TerrainView;
  Object.assign(view, { terrain: t, heights: t.visualHeights.slice(), shore: new Float32Array(t.nx * t.nz).fill(NaN), surfBuf: new Float64Array(3) });
}, 60000);

/** surfaceInto on a 1 m grid over the box (cx, cz) +- r. */
function sample(cx: number, cz: number, r: number): Float64Array {
  const n = Math.ceil(2 * r) + 1;
  const out = new Float64Array(n * n);
  const b = new Float64Array(3);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      b[0] = cx - r + i;
      b[1] = cz - r + j;
      view.surfaceInto(b, 0);
      out[j * n + i] = b[2];
    }
  }
  return out;
}

const differs = (a: Float64Array, b: Float64Array): boolean => a.some((v, k) => !Object.is(v, b[k]));

/** Run `change`; return whether the revision moved and whether any sampled height moved. */
function observe(cx: number, cz: number, r: number, change: () => void): { rev: boolean; surface: boolean } {
  const r0 = view.surfaceRev;
  const s0 = sample(cx, cz, r);
  change();
  return { rev: view.surfaceRev !== r0, surface: differs(s0, sample(cx, cz, r)) };
}

/** First cell matching `pred` (cell centre), scanning the map. */
function findCell(w: World, pred: (k: number, x: number, z: number) => boolean): { x: number; z: number } {
  const t = w.terrain;
  for (let j = 4; j < t.nz - 4; j++) {
    for (let i = 4; i < t.nx - 4; i++) {
      const x = i * t.cell, z = j * t.cell;
      if (pred(j * t.nx + i, x, z)) return { x, z };
    }
  }
  throw new Error('no such cell on this map');
}

describe('TerrainView.surfaceRev', () => {
  it('a road bridge cut and its repair (bridgeCut) both move the surface and the revision', () => {
    const w = M.world;
    const sites = bridgeSites(w.terrain);
    const i = sites.findIndex((s) => s.kind === 'road');
    expect(i).toBeGreaterThanOrEqual(0);
    const s = sites[i];
    const r = s.length / 2 + 12;
    const cut = observe(s.x, s.z, r, () => cutCrossing(w, i));
    expect(cut).toEqual({ rev: true, surface: true });
    const back = observe(s.x, s.z, r, () => restoreCrossing(w, i));
    expect(back).toEqual({ rev: true, surface: true });
    // Repeating either is a no-op (already restored): neither moves.
    expect(observe(s.x, s.z, r, () => restoreCrossing(w, i))).toEqual({ rev: false, surface: false });
  });

  it('a pontoon or a bridged gap (terrain.addBridge) moves both', () => {
    const w = M.world;
    const t = w.terrain;
    // Open water with water 12 m either side along x and no bridge or road near.
    const p = findCell(w, (k, x, z) => {
      for (let d = -12; d <= 12; d += 4) {
        if (t.groundAt(x + d, z) !== Ground.Water || Number.isNaN(t.waterSurface[k])) return false;
        if (t.groundAt(x + d, z + 6) === Ground.Road || t.groundAt(x + d, z - 6) === Ground.Road) return false;
      }
      return true;
    });
    const o = observe(p.x, p.z, 20, () => t.addBridge({ x: p.x - 10, z: p.z }, { x: p.x + 10, z: p.z }, 6));
    expect(o).toEqual({ rev: true, surface: true });
  });

  it('an engineer road (paintRoad): over a bank cell (water under it) moves both; on dry land neither', () => {
    const w = M.world;
    const t = w.terrain;
    const bank = findCell(w, (k, x, z) => {
      const g = t.ground[k];
      return (g === Ground.Open || g === Ground.Mud) && !Number.isNaN(t.waterSurface[k]) && t.buildingH(x, z) === 0;
    });
    expect(observe(bank.x, bank.z, 10, () => paintRoad(w, { x: bank.x - 1, z: bank.z }, { x: bank.x + 1, z: bank.z }, 2))).toEqual({ rev: true, surface: true });
    const dry = findCell(w, (k, x, z) => {
      for (let d = -16; d <= 16; d += 4) for (let e = -16; e <= 16; e += 4) {
        const kk = k + (e / t.cell) * t.nx + d / t.cell;
        if (!Number.isNaN(t.waterSurface[kk]) || t.ground[kk] !== Ground.Open || t.buildingH(x + d, z + e) > 0) return false;
      }
      return true;
    });
    expect(observe(dry.x, dry.z, 12, () => paintRoad(w, { x: dry.x - 4, z: dry.z }, { x: dry.x + 4, z: dry.z }, 3))).toEqual({ rev: false, surface: false });
  });

  it('plain sim frames move neither (no per-frame bumping)', () => {
    const w = M.world;
    const s = bridgeSites(w.terrain)[0];
    const r0 = view.surfaceRev;
    const o = observe(s.x, s.z, s.length / 2 + 12, () => { for (let k = 0; k < 40; k++) step(M); });
    expect(o).toEqual({ rev: false, surface: false });
    expect(view.surfaceRev).toBe(r0);
  });
});
