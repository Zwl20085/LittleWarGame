import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { fogVeilOn, linearVeilAlpha, paintVeil, veilDiscs, type VeilDisc } from '../src/render/fogVeil';
import { createMatch } from '../src/sim/sim';
import { Ground } from '../src/sim/terrain';
import { observerOf } from '../src/sim/terrainrules';
import type { MatchConfig, Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import { capitalVisionRadius } from '../src/sim/visionSettlements';
import type { World } from '../src/sim/world';
import { defaultState, quickConfig, spectateConfig, toConfig } from '../src/ui/menu/setupState';

/** 5.1 fog veil: start-path flag, which observers clear the veil, and the disc painting. */
const INK = { color: [10, 14, 22] as const, alpha: 0.6 };
const A = Math.round(0.6 * 255);

describe('fog veil: painting', () => {
  const nx = 20;
  const nz = 10;
  const cell = 16;
  const alphaAt = (px: Uint8Array, i: number, j: number): number => px[(j * nx + i) * 4 + 3];

  it('fills the ink everywhere when nothing is seen', () => {
    const px = new Uint8Array(nx * nz * 4);
    paintVeil(px, nx, nz, cell, [], INK);
    for (let k = 0; k < nx * nz; k++) expect([px[k * 4], px[k * 4 + 1], px[k * 4 + 2], px[k * 4 + 3]]).toEqual([10, 14, 22, A]);
  });

  it('clears exactly the texels whose centre lies inside a disc (edge inclusive), clipped to the grid', () => {
    const px = new Uint8Array(nx * nz * 4);
    const discs: VeilDisc[] = [{ x: 5 * cell, z: 5 * cell, r: 2 * cell }, { x: -10, z: -10, r: 20 }];
    paintVeil(px, nx, nz, cell, discs, INK);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const in1 = (i - 5) ** 2 + (j - 5) ** 2 <= 4;
        const in2 = (i * cell + 10) ** 2 + (j * cell + 10) ** 2 <= 400;
        expect(alphaAt(px, i, j), `texel ${i},${j}`).toBe(in1 || in2 ? 0 : A);
      }
    }
    expect(alphaAt(px, 7, 5)).toBe(0);
    expect(alphaAt(px, 8, 5)).toBe(A);
  });

  it('linearVeilAlpha: a black veil at that linear alpha leaves (1 - shown) of the displayed brightness', () => {
    for (const s of [0, 0.3, 0.6, 1]) {
      const a = linearVeilAlpha(s);
      // Displayed brightness of a linear value L under the veil, relative to without: ((1 - a) L)^(1/2.2) / L^(1/2.2).
      expect((1 - a) ** (1 / 2.2)).toBeCloseTo(1 - s, 6);
    }
    expect(linearVeilAlpha(0.6)).toBeCloseTo(0.867, 3);
    expect(linearVeilAlpha(-1)).toBe(0);
    expect(linearVeilAlpha(2)).toBe(1);
  });

  it('repaints from scratch: a disc that moved leaves no hole behind; zero and NaN radii clear nothing', () => {
    const px = new Uint8Array(nx * nz * 4);
    paintVeil(px, nx, nz, cell, [{ x: 3 * cell, z: 3 * cell, r: cell }], INK);
    expect(alphaAt(px, 3, 3)).toBe(0);
    paintVeil(px, nx, nz, cell, [{ x: 15 * cell, z: 3 * cell, r: cell }, { x: 3 * cell, z: 3 * cell, r: 0 }, { x: 3 * cell, z: 3 * cell, r: Number.NaN }], INK);
    expect(alphaAt(px, 3, 3)).toBe(A);
    expect(alphaAt(px, 15, 3)).toBe(0);
  });
});

describe('fog veil: start-path flag (regression: the veil follows the match config into game.ts)', () => {
  // `?quick` (main.ts) builds its config inline; mirrored here field by field.
  const quickUrl = (q: string): MatchConfig => {
    const p = new URLSearchParams(q);
    return { mapId: 'generated', mapSize: 'medium', factions: 4, teams: 'ffa', infoMode: p.get('fog') !== null ? 'fog' : 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: p.has('spectate') };
  };

  it('a player in fog mode gets the veil on every start path', () => {
    expect(fogVeilOn(quickConfig(defaultState()), false)).toBe(true);
    expect(fogVeilOn(toConfig({ ...defaultState(), infoMode: 'fog' }), false)).toBe(true);
    expect(fogVeilOn(quickUrl('?quick&map=gen&seed=7&fog'), false)).toBe(true);
  });

  it('open mode, spectators and the attract battle get none', () => {
    expect(fogVeilOn(toConfig(defaultState()), false)).toBe(false);
    expect(fogVeilOn(spectateConfig(defaultState()), false)).toBe(false);
    expect(fogVeilOn(toConfig({ ...defaultState(), infoMode: 'fog', spectate: true }), false)).toBe(false);
    expect(fogVeilOn(quickUrl('?quick&map=gen&fog&spectate'), false)).toBe(false);
    expect(fogVeilOn(quickUrl('?quick&map=gen'), false)).toBe(false);
    expect(fogVeilOn(quickConfig(defaultState()), true)).toBe(false);
  });

  it('game.ts sets the renderer flag through fogVeilOn', () => {
    const src = readFileSync(new URL('../src/game.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/this\.renderer\.fog = fogVeilOn\(config, this\.attract\);/);
  });
});

describe('fog veil: which observers clear it', () => {
  const data = loadGameData();
  const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'fog', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 });
  const w = m.world;
  const HILL: V2 = { x: 1500, z: 1500 };
  const PLAIN: V2 = { x: 1500, z: 600 };
  const t = w.terrain;
  t.heights.fill(0);
  t.ground.fill(Ground.Open);
  t.bldH.fill(0);
  for (let j = 0; j < t.nz; j++) {
    for (let i = 0; i < t.nx; i++) {
      const d = Math.hypot(i * t.cell - HILL.x, j * t.cell - HILL.z);
      t.heights[j * t.nx + i] = 40 * Math.max(0, 1 - d / 150);
    }
  }
  const put = (owner: number, id: string, p: V2): Unit => {
    const u = w.spawnUnit(owner, id, p, 0);
    u.y = t.heightAt(p.x, p.z);
    w.spatial.rebuild(w.aliveUnits);
    return u;
  };
  const near = (ds: readonly VeilDisc[], p: V2): VeilDisc | undefined => ds.find((d) => Math.abs(d.x - p.x) < 1e-6 && Math.abs(d.z - p.z) < 1e-6);
  beforeEach(() => {
    for (const u of w.aliveUnits) u.hp = 0;
    w.removeDead();
    for (const o of w.objectives) o.owner = -1;
  });

  it('own units at their observer radius; enemies and the dead clear nothing; the capital ring is 900 m', () => {
    const own = put(0, 'infantry', PLAIN);
    const foe = put(1, 'infantry', { x: 2000, z: 600 });
    const dead = put(0, 'infantry', { x: 2200, z: 900 });
    dead.hp = 0;
    const ds = veilDiscs(w as World, 0, 180);
    expect(near(ds, own.pos)?.r).toBe(observerOf(w, own).r);
    expect(near(ds, foe.pos)).toBeUndefined();
    expect(near(ds, dead.pos)).toBeUndefined();
    const hq = w.hqPos(0);
    expect(near(ds, hq)?.r).toBe(900);
    expect(capitalVisionRadius(w)).toBe(900);
  });

  // 5.1 tactics round 2 (graded optics, rules vision.artillery.optics_curve): the hilltop disc is
  // unchanged (35 m advantage: 552 m); a gun on a gentle rise (3-6 m above its optics ring) now clears
  // a middle-sized disc (172-285 m) where before it cleared only its 95 m eyesight.
  it('a gun on the hilltop clears a larger disc than the same gun on the plain; on a low rise, one in between', () => {
    const hill = put(0, 'howitzer', HILL);
    const plain = put(0, 'howitzer', PLAIN);
    let lowP: V2 = HILL;
    for (let d = 0; d <= 400; d += 2) {
      const p = { x: HILL.x, z: HILL.z - d };
      const a = observerOf(w, put(0, 'howitzer', p));
      if (a.r > 95 && a.r < 230) { lowP = p; break; }
    }
    const low = put(0, 'howitzer', lowP);
    const ds = veilDiscs(w as World, 0, 180);
    const rh = near(ds, hill.pos)!.r;
    const rp = near(ds, plain.pos)!.r;
    const rl = near(ds, low.pos)!.r;
    process.stdout.write(`veil disc: howitzer hilltop ${rh.toFixed(0)} m, low rise ${rl.toFixed(0)} m, plain ${rp.toFixed(0)} m\n`);
    expect(rh).toBeGreaterThan(rp * 1.3);
    expect(rl).toBeGreaterThanOrEqual(230 * 0.75 - 1e-6);
    expect(rl).toBeLessThan(rh);
  });

  it('held settlements clear their watch radius; unheld and enemy-held ones do not', () => {
    const towns = w.objectives.filter((o) => o.kind !== 'point');
    expect(towns.length).toBeGreaterThan(2);
    const [mine, theirs, free] = towns;
    mine.owner = 0;
    theirs.owner = 1;
    const ds = veilDiscs(w as World, 0, 180);
    expect(near(ds, mine.pos)?.r).toBeGreaterThan(0);
    expect(near(ds, theirs.pos)).toBeUndefined();
    expect(near(ds, free.pos)).toBeUndefined();
  });
});
