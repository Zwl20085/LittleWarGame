import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/sim/mapgen';
import { segDist } from '../src/sim/roadnet';
import { Ground, Terrain } from '../src/sim/terrain';
import { dist } from '../src/sim/vec';
import { GATE, HALL, TEMPLE, wonderSandM } from '../src/sim/wonder';

/** 6.3: the roads of a generated map are one net with its towns, and every map has its wonder on open ground. */
const MAPS = [
  { seed: 7, factions: 4, size: 'medium' }, { seed: 8, factions: 4, size: 'medium' }, { seed: 4, factions: 2, size: 'medium' }, { seed: 5, factions: 3, size: 'medium' },
  { seed: 2, factions: 2, size: 'medium' }, { seed: 3, factions: 2, size: 'medium' }, { seed: 5, factions: 2, size: 'medium' }, { seed: 10, factions: 2, size: 'medium' }, { seed: 6, factions: 2, size: 'medium' },
] as const;

describe.each(MAPS)('generated map $seed/$factions/$size', (opt) => {
  const def = generateMap(opt);
  const turnDeg = (a: { x: number; z: number }, b: { x: number; z: number }, c: { x: number; z: number }): number => {
    const d = Math.abs(Math.atan2(c.z - b.z, c.x - b.x) - Math.atan2(b.z - a.z, b.x - a.x));
    return (Math.min(d, Math.PI * 2 - d) * 180) / Math.PI;
  };

  it('has roads that bend instead of turning on the spot', () => {
    let sharp = 0;
    let joints = 0;
    for (const l of def.roads) for (let i = 1; i + 1 < l.length; i++) {
      joints++;
      if (turnDeg(l[i - 1], l[i], l[i + 1]) > 60) sharp++;
    }
    expect(joints).toBeGreaterThan(200);
    expect(sharp / joints).toBeLessThan(0.02);
  });

  it('turns its street grids to the roads that come in', () => {
    const big = def.towns.filter((t) => t.kind !== 'village');
    expect(big.length).toBeGreaterThan(2);
    const turned = big.filter((t) => t.streetAng !== undefined);
    expect(turned.length).toBeGreaterThan(big.length / 2);
    const grids = new Terrain(def).streetGrids;
    for (const t of turned) expect(grids.some((g) => dist(g, t) < 1 && Math.abs(Math.sin(g.ang - t.streetAng!)) < 1e-6)).toBe(true);
  });

  it('has one wonder, clear of roads, rails, places and water', () => {
    const all = (def.features ?? []).filter((f) => f.kind === 'wonder');
    expect(all.length).toBe(1);
    const [f] = all;
    const t = new Terrain(def);
    for (const l of [...def.roads, ...(def.rails ?? []).map((r) => r.pts)]) {
      for (let i = 1; i < l.length; i++) expect(segDist(f.pos, l[i - 1], l[i])).toBeGreaterThan(f.radius);
    }
    for (const c of def.towns) expect(dist(c, f.pos)).toBeGreaterThan(c.r + f.radius);
    for (const b of def.cities) expect(dist(b.hq, f.pos)).toBeGreaterThan(600);
    // Its ground is level (the dragon's: low dunes), and what is massive stands on the building raster: big, with a way round it.
    const at = (u: number, v: number): { x: number; z: number } => ({ x: f.pos.x + u * Math.cos(f.wonder!.turn) - v * Math.sin(f.wonder!.turn), z: f.pos.z + u * Math.sin(f.wonder!.turn) + v * Math.cos(f.wonder!.turn) });
    const level = f.wonder!.look === 'dragon' ? wonderSandM : (): number => 0;
    const ground: number[] = [];
    let solid = 0;
    let highest = 0;
    for (let u = -f.radius; u <= f.radius; u += 6) for (let v = -f.radius; v <= f.radius; v += 6) {
      const d = Math.hypot(u, v);
      const p = at(u, v);
      if (d < f.radius * 0.95) ground.push(t.heightAt(p.x, p.z) - level(u, v));
      const roof = t.buildingH(p.x, p.z);
      if (roof > 0) solid++;
      highest = Math.max(highest, roof);
      if (d > f.radius - 3 && d < f.radius) expect(roof).toBe(0);
    }
    expect(Math.max(...ground) - Math.min(...ground)).toBeLessThan(1.5);
    expect(solid * 36).toBeGreaterThan(1000);
    expect(highest).toBeGreaterThanOrEqual({ dragon: 20, ring: 40, temple: TEMPLE.highM, gate: GATE.highM, hall: HALL.bladeHighM, obelisk: 255 }[f.wonder!.look]);
    for (let a = 0; a < 12; a++) for (const k of [0.5, 1]) {
      const p = { x: f.pos.x + Math.cos(a) * f.radius * k, z: f.pos.z + Math.sin(a) * f.radius * k };
      expect(t.groundAt(p.x, p.z)).not.toBe(Ground.Water);
    }
  });
});
