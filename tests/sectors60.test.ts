import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { frontRuns } from '../src/sim/sectorLine';
import { SECTORS } from '../src/sim/sectorTable';
import { sectorsOf, lookSectors, type Sector } from '../src/sim/sectors';
import { step, type Match } from '../src/sim/sim';
import type { Faction, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0 stage B: the continuous front (docs/V6_DESIGN.md section 3.1; sectors.ts). A hand-made level map: two capitals on
 * the west and east edges, a column of four towns each 600 m apart, so the front is one straight north-south line of
 * about 1.66 km (7 sectors) half-way between the columns.
 */
const data = loadGameData();
const W = 4000;
const D = 1600;
const ZS = [200, 600, 1000, 1400];
const places: LabPlace[] = [
  ...ZS.map((z, i): LabPlace => ({ id: `w${i}`, pos: { x: 1700, z }, kind: 'town', owner: 0 })),
  ...ZS.map((z, i): LabPlace => ({ id: `e${i}`, pos: { x: 2300, z }, kind: 'town', owner: 1 })),
];
const def = labMap({ id: 'lab_sectors', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [], rivers: [] });

function field(): { match: Match; world: World; f: Faction } {
  const match = emptyMatch(data, def, places, 1, 300, 1);
  return { match, world: match.world, f: match.world.factions[0] };
}

/** `n` rifle squads of `owner` in a blob round `c`. */
function blob(world: World, owner: number, c: V2, n: number): Unit[] {
  const out: Unit[] = [];
  for (let i = 0; i < n; i++) {
    const u = world.spawnUnit(owner, 'infantry', { x: c.x + ((i % 5) - 2) * 14, z: c.z + (Math.floor(i / 5) - 2) * 14 });
    u.behavior = 'advance';
    out.push(u);
  }
  world.spatial.rebuild(world.aliveUnits);
  return out;
}

const look = (world: World, f: Faction): readonly Sector[] => {
  if (f.command.sectors) f.command.sectors.cutAt = 0;
  lookSectors(world, f);
  return sectorsOf(f);
};
describe('the line and its sectors', () => {
  it('is cut into sectors of about 250 m', () => {
    const { world, f } = field();
    const runs = frontRuns(world, 0);
    expect(runs.length).toBe(1);
    expect(runs[0].lengthM).toBeGreaterThan(1500);
    const list = look(world, f);
    expect(list.length).toBe(Math.round(runs[0].lengthM / SECTORS.lengthM));
    for (const s of list) {
      expect(s.lengthM).toBeGreaterThan(SECTORS.lengthM * 0.7);
      expect(s.lengthM).toBeLessThan(SECTORS.lengthM * 1.3);
      expect(Math.cos(s.facing)).toBeGreaterThan(0.9); // the enemy is to the east
    }
    // In order along the line, end to end.
    for (let i = 1; i < list.length; i++) expect(dist(list[i - 1].b, list[i].a)).toBeLessThan(1);
  });

  it('stays as it is while the line does, and keeps its ids where a place changes hands elsewhere', () => {
    const { world, f } = field();
    const before = look(world, f).map((s) => ({ id: s.id, a: { ...s.a }, b: { ...s.b } }));
    world.tick += 30 * world.tickHz;
    expect(look(world, f).map((s) => ({ id: s.id, a: s.a, b: s.b }))).toEqual(before);
    // A sector that has drifted less than the threshold is not cut again.
    const first = sectorsOf(f)[0];
    first.pts = first.pts.map((p) => ({ x: p.x - SECTORS.recutMoveM * 0.5, z: p.z }));
    look(world, f);
    expect(sectorsOf(f)[0]).toBe(first);
    expect(sectorsOf(f).length).toBe(before.length);
    // The northernmost enemy town falls: the line there swings east; the southern half is untouched.
    world.objectives.find((o) => o.id === 'e0')!.owner = 0;
    const after = look(world, f);
    const south = before.filter((s) => s.a.z > 900);
    expect(south.length).toBeGreaterThanOrEqual(2);
    for (const s of south) expect(after.find((x) => x.id === s.id)).toMatchObject({ a: s.a, b: s.b });
    expect(after.length).toBeGreaterThan(before.length);
  });
});

describe('coverage, with the whole planner (sim.step)', () => {
  /** Share of the points of the standing line of side `o` with a combat unit of its own near. */
  const covered = (world: World, o: number): number => {
    const pts = sectorsOf(world.factions[o]).flatMap((s) => s.stand);
    const ok = pts.filter((p) => world.aliveUnits.some((u) => u.owner === o && u.hp > 0 && u.def.role === 'combat' && dist(u.pos, p) <= SECTORS.coverRadiusM));
    return ok.length / Math.max(1, pts.length);
  };

  it('rises from a blob start to a manned line', () => {
    // Two blobs of 20 rifle squads 900 m apart; coverage of both sides' lines every 30 s for 5 minutes.
    const { match, world } = field();
    blob(world, 0, { x: 1550, z: 800 }, 20);
    blob(world, 1, { x: 2450, z: 800 }, 20);
    for (const f of world.factions) look(world, f);
    const rows = [[covered(world, 0), covered(world, 1)]];
    for (let k = 0; k < 10; k++) {
      for (let i = 0; i < 30 * world.tickHz; i++) step(match);
      rows.push([covered(world, 0), covered(world, 1)]);
    }
    console.log(`coverage side0/side1 every 30 s: ${rows.map((r) => r.map((x) => x.toFixed(2)).join('/')).join(' ')}`);
    expect(rows[0]).toEqual([0, 0]);
    expect(rows.slice(3, 6).flat().reduce((a, b) => a + b, 0) / 6).toBeGreaterThan(0.6);
  });
});
