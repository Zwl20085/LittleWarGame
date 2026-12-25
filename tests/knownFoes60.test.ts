import { beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { threatsOf } from '../src/sim/defenceTable';
import { knownFoes } from '../src/sim/knownFoes';
import { forceInput } from '../src/sim/groups/forcePlanInput';
import { newPlanMemory, type PlanMemory } from '../src/sim/groups/forcePlan';
import { lookSectors, sectorsOf, type Sector } from '../src/sim/sectors';
import { SECTORS } from '../src/sim/sectorTable';
import { Ground } from '../src/sim/terrain';
import { updateVisibility } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0 WHAT THE LINE READS OF THE ENEMY GOES BY FACTS, not by clocks (knownFoes.ts; defence.detect, sectorContact.contact): seen now;
 * out of sight still where he was last seen; gone when he is seen elsewhere, is dead, or his place is seen empty. One straight
 * line, ours in the west; the fog is on and `see` / `blind` say whom we see.
 */
const data = loadGameData();
const D = 1600;
const ZS = [200, 600, 1000, 1400];
const places: LabPlace[] = [
  ...ZS.map((z, i): LabPlace => ({ id: `w${i}`, pos: { x: 1700, z }, kind: 'town', owner: 0 })),
  ...ZS.map((z, i): LabPlace => ({ id: `e${i}`, pos: { x: 2300, z }, kind: 'town', owner: 1 })),
];
const def = labMap({ id: 'lab_known60', width: 4000, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: 3940, z: D / 2 }], places, roads: [], rivers: [] });

let world: World;
const f = () => world.factions[0];
const body = (owner: number, c: V2, n: number): Unit[] => {
  const out = Array.from({ length: n }, (_, i) => world.spawnUnit(owner, 'infantry', { x: c.x + ((i % 5) - 2) * 14, z: c.z + (Math.floor(i / 5) - 2) * 14 }));
  world.spatial.rebuild(world.aliveUnits);
  return out;
};
const see = (us: readonly Unit[]): void => { for (const u of us) { world.visibleTo[0].add(u.id); world.lastSeen[0].set(u.id, { tick: world.tick, pos: { ...u.pos } }); } };
const blind = (): void => { world.visibleTo[0].clear(); };
const shift = (us: readonly Unit[], dx: number, dz = 0): void => { for (const u of us) u.pos = { x: u.pos.x + dx, z: u.pos.z + dz }; world.spatial.rebuild(world.aliveUnits); };
const look = (s: number = SECTORS.contactEveryS): readonly Sector[] => { world.tick += s * world.tickHz; lookSectors(world, f()); return sectorsOf(f()); };
const at = (z: number): Sector => sectorsOf(f()).reduce((b, s) => (Math.abs(s.mid.z - z) < Math.abs(b.mid.z - z) ? s : b));

/** Our men along the whole line, so that it stands where they do. */
const line = (x: number): Unit[] => Array.from({ length: 16 }, (_, i) => body(0, { x, z: 50 + i * 100 }, 5)).flat();

beforeEach(() => {
  world = emptyMatch(data, def, places, 1, 300, 1).world;
  (world.config as { infoMode: string }).infoMode = 'fog';
  blind();
});

describe('a threat is the body that is known to be there', () => {
  it('it is one at the first look at which it is seen, and none before', () => {
    body(0, { x: 1400, z: 800 }, 6);
    look();
    const foe = body(1, { x: 2450, z: 600 }, 20);
    look();
    expect(threatsOf(f())).toHaveLength(0);
    see(foe);
    look();
    expect(threatsOf(f())).toHaveLength(1);
    expect(threatsOf(f())[0]).toMatchObject({ units: 20 });
  });

  it('out of sight it stays, however long, as one record of the same level; seen elsewhere it moves with him; dead it is over at the next look', () => {
    body(0, { x: 1400, z: 800 }, 6);
    look();
    const foe = body(1, { x: 2450, z: 400 }, 20);
    see(foe);
    look();
    const [t] = threatsOf(f());
    const { id, level, strength } = t;
    blind();
    for (let i = 0; i < 100; i++) { look(); expect(threatsOf(f()).map((x) => [x.id, x.level, x.strength])).toEqual([[id, level, strength]]); } // (400 s and forty new cuts of the line)
    shift(foe, 0, 500);
    look();
    expect(Math.abs(threatsOf(f())[0].pos.z - 400)).toBeLessThan(20); // (nobody saw that)
    see(foe);
    look();
    expect(threatsOf(f())).toHaveLength(1);
    expect(Math.abs(threatsOf(f())[0].pos.z - 900)).toBeLessThan(20);
    for (const u of foe) u.hp = 0;
    look();
    expect(threatsOf(f())).toHaveLength(0);
  });

  it('his place seen empty ends it at once; a place we cannot see into does not', () => {
    const mine = body(0, { x: 1400, z: 800 }, 6);
    look();
    const foe = body(1, { x: 2450, z: 600 }, 20);
    see(foe);
    look();
    blind();
    shift(foe, 1200);
    look();
    expect(threatsOf(f())).toHaveLength(1);
    // (one of ours goes and looks)
    mine[0].pos = { x: 2430, z: 590 };
    world.spatial.rebuild(world.aliveUnits);
    updateVisibility(world);
    look();
    expect(threatsOf(f())).toHaveLength(0);
    expect(Object.keys(knownFoes(world, f(), f().command.defence!))).toHaveLength(0);
  });

  it('who stands hidden in a wood is not taken for gone by one who looks at the wood from outside; at its edge he would be seen', () => {
    const t = world.terrain;
    const ground = t.groundAt.bind(t);
    const mine = body(0, { x: 2250, z: 600 }, 1);
    const [foe] = body(1, { x: 2400, z: 600 }, 1);
    look();
    const wood = { ...foe.pos };
    see([foe]);
    look();
    blind();
    foe.lastFiredAt = -1e9;
    const kept = (): boolean => { world.tick += world.tickHz; return foe.id in knownFoes(world, f(), f().command.defence!); };
    (t as { groundAt: (x: number, z: number) => number }).groundAt = (x, z) => (Math.hypot(x - wood.x, z - wood.z) < 30 ? Ground.Forest : ground(x, z));
    expect(kept()).toBe(true);
    foe.pos = { x: 3200, z: 600 };
    expect(kept()).toBe(true);
    mine[0].pos = { x: wood.x - 40, z: wood.z };
    expect(kept()).toBe(false);
  });

  it('a unit that dies or comes into sight makes no body "come closer"', () => {
    body(0, { x: 1400, z: 800 }, 30);
    look();
    const near = body(1, { x: 2350, z: 600 }, 6);
    const far = body(1, { x: 2560, z: 600 }, 6);
    see([...near, ...far]);
    look();
    for (const u of far) u.hp = 0;
    look();
    for (const l of Object.values(f().command.defence!.lanes)) expect(Math.abs(l.closing)).toBe(0);
    shift(near, -40);
    see(near);
    look();
    expect(Math.max(...Object.values(f().command.defence!.lanes).map((l) => l.closing))).toBeCloseTo(40 / SECTORS.contactEveryS, 0); // (the line stands a little slanted)
  });

  it('a break-in is over when he is out, not when his head is a step less deep', () => {
    line(1980);
    look();
    const s = at(600);
    const foe = body(1, { x: s.mid.x + 300, z: s.mid.z }, 20);
    const put = (x: number): void => { shift(foe, x - foe[2].pos.x); see(foe); look(); };
    put(s.mid.x + 60);
    const inside = (): number => threatsOf(f())[0].inPocket;
    expect(inside()).toBe(0);
    put(s.standMid.x - 170);
    for (const d of [-130, -100, -130, -90, -125, -80]) { put(s.standMid.x + d); expect(inside()).toBeGreaterThan(0); }
    put(s.standMid.x + 60);
    expect(inside()).toBe(0);
  });

  it('a break-in has its pocket, a shoulder on each side of it and a depth, and it is still known as one far behind the line', () => {
    line(1980);
    look();
    const s = at(600);
    const foe = body(1, { x: s.mid.x + 300, z: s.mid.z }, 20);
    for (const d of [60, -170]) { shift(foe, s.standMid.x + d - foe[2].pos.x); see(foe); look(); }
    const list = sectorsOf(f());
    const [t] = threatsOf(f());
    const i = t.pocket.map((id) => list.findIndex((x) => x.id === id));
    expect(i.length).toBeGreaterThan(0);
    expect(t.shoulders).toEqual([list[i[0] - 1]?.id ?? -1, list[i[i.length - 1] + 1]?.id ?? -1]);
    expect(t.depthM).toBeGreaterThan(100);
    for (const d of [-300, -450, -590, -700, -900]) { shift(foe, s.mid.x + d - foe[2].pos.x); see(foe); look(); expect([d, threatsOf(f()).length]).toEqual([d, 1]); expect(threatsOf(f())[0].inPocket).toBeGreaterThan(0); }
  });
});

describe('the line at contact', () => {
  it('it follows an advance at once and by whole steps, and what is known of the enemy holds it whether he is in sight or not', () => {
    const mine = line(1700); // (along the whole line: a sector alone goes no farther than its neighbours let it)
    look();
    const s = at(600);
    const go = (x: number): number => { shift(mine, x - mine[2].pos.x); look(SECTORS.contactEveryS); return at(600).shiftM; };
    const first = go(s.mid.x + 260);
    expect(first).toBeGreaterThanOrEqual(SECTORS.fwdStepM);
    expect(go(s.mid.x + 300)).toBe(first); // (less than a step)
    expect(go(s.mid.x + 440)).toBeGreaterThanOrEqual(first + SECTORS.fwdStepM); // (8 s later: no waiting time)
    const foe = body(1, { x: s.mid.x + 420, z: s.mid.z }, 3);
    see(foe);
    const met = go(s.mid.x + 100);
    blind();
    for (let i = 0; i < 20; i++) expect(go(s.mid.x + 100)).toBe(met);
  });

  it('with the enemy at the line it goes back to our foremost man once he stands, not to one who is still coming up or moving in the fight', () => {
    const mine = line(1700);
    look();
    const s = at(600);
    const foe = body(1, { x: s.mid.x + 40, z: s.mid.z }, 3);
    see(foe);
    shift(mine, s.mid.x - 300 - mine[2].pos.x);
    const go = (on: boolean): void => { for (const u of mine) u.moving = on; };
    go(true);
    for (let i = 0; i < 3; i++) { look(); expect(at(600).shiftM).toBe(0); }
    // (one stands far behind while others are ahead of him on the move: he is not where the line is)
    mine.filter((u) => u.pos.x < s.mid.x - 310).forEach((u) => { u.moving = false; });
    look();
    expect(at(600).shiftM).toBe(0);
    go(false);
    look();
    expect(at(600).shiftM).toBeLessThan(-200);
  });
});

describe('the plan reads the same knowledge (forceInput: the ledger and the home alarm)', () => {
  /** A wood round `c`: who stands in it is seen only from close by. */
  const wood = (c: V2): void => {
    const t = world.terrain;
    const ground = t.groundAt.bind(t);
    (t as { groundAt: (x: number, z: number) => number }).groundAt = (x, z) => (Math.hypot(x - c.x, z - c.z) < 30 ? Ground.Forest : ground(x, z));
  };
  const plan = (): PlanMemory => { look(); const m = (f().forcePlan ??= newPlanMemory()); forceInput(world, f(), m); return m; };

  it('the ledger keeps who went out of sight in a wood within somebody\'s radius; the same place in the open, seen empty, strikes him', () => {
    for (const hidden of [true, false]) {
      world = emptyMatch(data, def, places, 1, 300, 1).world;
      (world.config as { infoMode: string }).infoMode = 'fog';
      blind();
      body(0, { x: 1870, z: 800 }, 10); // (away from the towns: their watch sees into a wood too)
      const [foe] = body(1, { x: 2000, z: 800 }, 1);
      foe.lastFiredAt = -1e9;
      see([foe]);
      expect(plan().enemyAt?.[foe.id]).toBeDefined();
      blind();
      if (hidden) wood({ ...foe.pos });
      shift([foe], 1500);
      expect([hidden, !!plan().enemyAt?.[foe.id]]).toEqual([hidden, hidden]);
    }
  });
});
