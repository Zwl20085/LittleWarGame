import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { DEFENCE, threatAsksDemolition, threatsOf } from '../src/sim/defenceTable';
import { converging } from '../src/sim/defence';
import { SECTORS } from '../src/sim/sectorTable';
import { sectorsOf, lookSectors, type Sector } from '../src/sim/sectors';
import type { Match } from '../src/sim/sim';
import type { Faction, Unit } from '../src/sim/types';
import { type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0: the threat records (defence.ts): the pocket of a sector that gave way and its shoulders, the pincer seen (two
 * penetrations, and by converging direction), the demolition hook. The map of ops60.test.ts.
 */
const data = loadGameData();
const W = 4000;
const D = 1600;
const ZS = [200, 600, 1000, 1400];
const places: LabPlace[] = [
  ...ZS.map((z, i): LabPlace => ({ id: `w${i}`, pos: { x: 1700, z }, kind: 'town', owner: 0 })),
  ...ZS.map((z, i): LabPlace => ({ id: `e${i}`, pos: { x: 2300, z }, kind: 'town', owner: 1 })),
];
const def = labMap({ id: 'lab_ops_b', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [], rivers: [] });

function field(): { match: Match; world: World; f: Faction } {
  const match = emptyMatch(data, def, places, 1, 300, 1);
  return { match, world: match.world, f: match.world.factions[0] };
}
function blob(world: World, owner: number, c: V2, n: number, id = 'infantry'): Unit[] {
  const out: Unit[] = [];
  for (let i = 0; i < n; i++) {
    const u = world.spawnUnit(owner, id, { x: c.x + ((i % 5) - 2) * 14, z: c.z + (Math.floor(i / 5) - 2) * 14 });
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
const again = (world: World, f: Faction, s: number = SECTORS.contactEveryS + 1): readonly Sector[] => {
  world.tick += s * world.tickHz;
  lookSectors(world, f);
  return sectorsOf(f);
};
const nearest = (list: readonly Sector[], z: number): Sector => list.reduce((best, x) => (Math.abs(x.mid.z - z) < Math.abs(best.mid.z - z) ? x : best));
const put = (world: World, us: readonly Unit[], p: V2): void => { us.forEach((u, i) => { u.pos.x = p.x + ((i % 5) - 2) * 10; u.pos.z = p.z + (Math.floor(i / 5) - 1) * 10; }); world.spatial.rebuild(world.aliveUnits); };

/** A threat opposite the sector at `z`, then a penetration: the sector has given way `back` m and the mass stands inside our line. */
function penetrate(world: World, f: Faction, zs: readonly number[], n: number, back = 225): { secs: Sector[]; foes: Unit[][] } {
  const list = look(world, f);
  const secs = zs.map((z) => nearest(list, z));
  const foes = secs.map((s) => blob(world, 1, { x: s.mid.x + 500, z: s.mid.z }, n));
  again(world, f);
  secs.forEach((s, k) => { put(world, foes[k], { x: s.mid.x - 170, z: s.mid.z }); s.shiftM = -back; });
  // (our men of those lanes are back with the line: nothing but where they stand keeps it there)
  for (const u of world.unitsOf(0)) { const s = secs.find((x) => Math.abs(u.pos.z - x.mid.z) < 250); if (s) u.pos.x = s.mid.x - back - 80; }
  world.spatial.rebuild(world.aliveUnits);
  again(world, f);
  return { secs, foes };
}

describe("what the records say of a sector that gave way", () => {
  it('a sector that gave way is the pocket, its neighbours are the shoulders', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 30);
    const { secs: [s] } = penetrate(world, f, [800], 12);
    const list = sectorsOf(f);
    const i = list.indexOf(s);
    const th = threatsOf(f)[0];
    expect(th.pocket).toEqual([s.id]);
    expect(th.shoulders).toEqual([list[i - 1].id, list[i + 1].id]);
    expect(th.depthM).toBeGreaterThan(100);
    expect(th.inPocket).toBeGreaterThan(0);
  });

  it('a pincer is seen (two penetrations on one line) and the salient between them, and how fast the neck closes', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 40);
    const { secs, foes } = penetrate(world, f, [359, 1241], 10);
    const d = f.command.defence!;
    const list = sectorsOf(f);
    expect(threatsOf(f).length).toBe(2);
    expect(d.pincer).not.toBeNull();
    expect(d.pincersSeen).toBe(1);
    const between = list.slice(list.indexOf(secs[0]) + 1, list.indexOf(secs[1])).map((x) => x.id);
    expect(between.length).toBeGreaterThan(0);
    expect(d.pincer!.salient).toEqual(between);
    expect(d.noBlow).toEqual([]); // (no crossing on the salient's feed route on this map; with one, it is listed: defence.pincer)
    // The arms turn inward (each still in its own lanes): the neck closes.
    put(world, foes[0], { x: secs[0].mid.x - 170, z: secs[0].mid.z + 80 });
    put(world, foes[1], { x: secs[1].mid.x - 170, z: secs[1].mid.z - 80 });
    again(world, f);
    expect(d.pincer!.closing).toBeGreaterThan(1);
    expect(d.pincer!.salient).toEqual(between);
    expect(d.pincersSeen).toBe(1);
    expect(d.noBlow).toEqual([]);
  });

  it('a sector that slid back with the enemy in the ground it left, is a pocket too', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 30);
    blob(world, 0, { x: 1450, z: 800 }, 6, 'medium_tank');
    const list = look(world, f);
    const s = nearest(list, 800);
    const foe = blob(world, 1, { x: s.mid.x + 500, z: s.mid.z }, 12);
    again(world, f);
      // The mass walks in behind the line; nobody of ours is left on it: the sector slides back.
    put(world, foe, { x: s.mid.x - 160, z: s.mid.z });
    for (const u of world.unitsOf(0)) if (Math.abs(u.pos.z - s.mid.z) < 120 && u.pos.x > s.mid.x - 320) { u.pos.x = s.mid.x - 420; }
    world.spatial.rebuild(world.aliveUnits);
    again(world, f);
    again(world, f);
    expect(s.shiftM).toBeLessThanOrEqual(-SECTORS.shiftStepM);
    const th = threatsOf(f).find((t) => t.sectors.includes(s.id))!;
    expect(th.pocket).toContain(s.id);
    expect(th.depthM).toBeGreaterThan(0);
  });

  it('pincer by converging direction: two heads that go toward each other; not two that go straight on or apart', () => {
    const a = { leadPos: { x: 1800, z: 400 }, headDir: Math.PI / 2 * 0.8 };
    const c = { leadPos: { x: 1800, z: 1200 }, headDir: -Math.PI / 2 * 0.8 };
    expect(converging(a, c)).toBe(true);
    // Straight on (both west): no. Apart: no. One only: no. No heading yet: no.
    expect(converging({ ...a, headDir: Math.PI }, { ...c, headDir: Math.PI })).toBe(false);
    expect(converging({ ...a, headDir: -Math.PI / 2 }, { ...c, headDir: Math.PI / 2 })).toBe(false);
    expect(converging(a, { ...c, headDir: Math.PI })).toBe(false);
    expect(converging(a, { leadPos: c.leadPos, headDir: undefined })).toBe(false);
    expect(DEFENCE.convergeDepthShare).toBeLessThan(1);
  });

  it('the demolition hook: a serious threat in a bridge\'s lane asks for it; never for the way out of a salient (noBlow)', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 30);
    const { secs: [s] } = penetrate(world, f, [800], 12);
    expect(threatsOf(f)[0].level).toBeGreaterThanOrEqual(DEFENCE.demolitionLevel);
    const at = { x: s.standMid.x + 40, z: s.standMid.z };
    expect(threatAsksDemolition(f, at)).toBe(true);
    expect(threatAsksDemolition(f, { x: at.x, z: at.z + DEFENCE.demolitionM + 400 })).toBe(false);
    f.command.defence!.noBlow = [{ x: at.x + 30, z: at.z }];
    expect(threatAsksDemolition(f, at)).toBe(false);
    f.command.defence!.noBlow = [];
  });
});

