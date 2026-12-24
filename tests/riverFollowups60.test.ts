import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { Ground } from '../src/sim/terrain';
import { NavGrid } from '../src/sim/nav';
import { RIVER, wadesFords } from '../src/sim/riverProfile';
import { FORD_BLEND, FORD_CODE, WATER_CODE, fordBlend } from '../src/render/water/waterField';

/** 6.0 stage C follow-ups: who wades, no land cut off by water, the look of a ford's edge. */
describe('6.0 rivers: follow-ups', () => {
  const data = loadGameData();
  const match = createMatch(data, { mapId: 'generated', mapSize: 'medium', factions: 2, infoMode: 'open', seed: 256, difficulty: 'normal', playerSlot: 0, spectate: true });
  const w = match.world;
  const t = w.terrain;

  it('men on foot wade; vehicles, squads on their trucks and towed guns do not (one rule, one nav grid each)', () => {
    let ford: { x: number; z: number } | null = null;
    for (let k = 0; k < t.ground.length && !ford; k++) if (t.ground[k] === Ground.Ford) ford = { x: (k % t.nx) * t.cell, z: Math.floor(k / t.nx) * t.cell };
    expect(ford).not.toBeNull();
    const at = w.cityOf(0).exit;
    const unit = (id: string) => w.spawnUnit(0, id, at, w.factions[0].mainFront);
    const inf = unit('infantry');
    const mg = unit('mg');
    const gun = unit('at_gun');
    const how = unit('howitzer');
    const tank = unit('medium_tank');
    const motor = unit('motor_inf');
    expect([inf, mg, motor].map((u) => wadesFords(u))).toEqual([true, true, true]);
    expect([gun, how, tank].map((u) => wadesFords(u))).toEqual([false, false, false]);
    // A ford cell well inside the water: on the grid of those who wade, off the grid of those who do not.
    const inWater = (() => {
      for (let k = 0; k < t.ground.length; k++) {
        if (t.ground[k] !== Ground.Ford) continue;
        const p = { x: (k % t.nx) * t.cell, z: Math.floor(k / t.nx) * t.cell };
        if ([-8, 8].every((d) => t.groundAt(p.x + d, p.z) === Ground.Ford && t.groundAt(p.x, p.z + d) === Ground.Ford)) return p;
      }
      return ford!;
    })();
    expect(w.navFor(inf).passable(inWater)).toBe(true);
    expect(w.navFor(mg).passable(inWater)).toBe(true);
    expect(w.navFor(gun).passable(inWater)).toBe(false);
    expect(w.navFor(how).passable(inWater)).toBe(false);
    expect(w.navFor(tank).passable(inWater)).toBe(false);
    expect(w.navFor(motor).passable(inWater)).toBe(true);
    motor.mounted = true;
    expect(wadesFords(motor)).toBe(false);
    expect(w.navFor(motor).passable(inWater)).toBe(false);
    motor.mounted = false;
    expect(w.navFor(motor).passable(inWater)).toBe(true);
    for (const u of [inf, mg, gun, how, tank, motor]) u.hp = 0;
    w.removeDead();
  });

  it('seed 256 (two islands of 6.0 and 3.7 ha before): no dry land of pocketMinHa or more is cut off from the capitals for a truck by water', () => {
    const g = new NavGrid(t, { vehicle: true, maxSlopeDeg: 31 });
    const home = g.regionAt(g.nearestPassable(w.cityOf(0).exit, 80)!);
    expect(g.regionAt(g.nearestPassable(w.cityOf(1).exit, 80)!)).toBe(home);
    const cell = 8;
    const size = new Map<number, { n: number; wet: number }>();
    for (let z = 0; z < t.depth; z += cell) for (let x = 0; x < t.width; x += cell) {
      const r = g.regionAt({ x, z });
      if (r === 0 || r === home) continue;
      const a = size.get(r) ?? { n: 0, wet: 0 };
      a.n++;
      for (const [dx, dz] of [[cell, 0], [-cell, 0], [0, cell], [0, -cell]]) {
        const gr = t.inBounds(x + dx, z + dz) ? t.groundAt(x + dx, z + dz) : Ground.Open;
        if (gr === Ground.Water || gr === Ground.Ford) a.wet++;
      }
      size.set(r, a);
    }
    // Cut off by water: a fifth or more of its edge cells look on the river (a yard walled in by houses or a top ringed by slopes does not).
    const islands = [...size.values()].filter((a) => a.n * cell * cell >= RIVER.pocketMinHa * 1e4 && a.wet >= 20).map((a) => `${((a.n * cell * cell) / 1e4).toFixed(1)} ha`);
    expect(islands).toEqual([]);
  });

  it('the ford look fades into deep water over a band, with no ruled seam; a map without fords costs one scan', () => {
    const nx = 60;
    const nz = 24;
    const cell = 4;
    const ground = new Uint8Array(nx * nz);
    // A river along x, 12 cells wide (rows 6-17): fordable for x < 30 cells, deep beyond.
    for (let j = 6; j < 18; j++) for (let i = 0; i < nx; i++) ground[j * nx + i] = i < 30 ? FORD_CODE : WATER_CODE;
    const f = fordBlend({ nx, nz, cell, ground, waterSurface: new Float32Array(nx * nz) });
    const row = (j: number): number[] => Array.from({ length: nx }, (_, i) => f[j * nx + i]);
    const mid = row(12);
    const far = Math.ceil((FORD_BLEND.halfM + FORD_BLEND.noiseM + FORD_BLEND.biasM) / cell) + 1;
    for (let i = 0; i < 30 - far; i++) expect(mid[i]).toBe(1);
    for (let i = 30 + far; i < nx; i++) expect(mid[i]).toBe(0);
    // Across the boundary: no step of a whole cell (the old flag went 1 -> 0 between two vertices).
    let step = 0;
    for (let i = 1; i < nx; i++) step = Math.max(step, Math.abs(mid[i] - mid[i - 1]));
    expect(step).toBeLessThan(0.45);
    // Ragged: the half-way point is not at the same x on every row.
    const half = (j: number): number => row(j).findIndex((v) => v < 0.5);
    expect(new Set([7, 9, 11, 13, 15, 17].map(half)).size).toBeGreaterThan(1);
    // The wadeable cells keep at least half the ford look (what looks shallow is shallow).
    expect(Math.min(...[8, 12, 16].map((j) => f[j * nx + 28]))).toBeGreaterThanOrEqual(0.5);
    expect(fordBlend({ nx, nz, cell, ground: new Uint8Array(nx * nz).fill(WATER_CODE), waterSurface: new Float32Array(nx * nz) }).every((v) => v === 0)).toBe(true);
  });
});
