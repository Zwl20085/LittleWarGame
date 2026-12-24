import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { removeUnit } from '../src/sim/damage';
import { auditGroups, fieldUnit, groupById, groupOf, GROUPS, groupsOf, kindOf, nameParts, setTask, thinkGroups } from '../src/sim/groups/battleGroups';
import { COMMAND6_AB } from '../src/sim/groups/contracts';
import { makeSnapshot, newCursor } from '../src/sim/snapshot';
import type { Match } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 6.0 the register of battle groups (src/sim/groups/battleGroups.ts; docs/ARCHITECTURE_6.md 3.1). */
const data = loadGameData();
const W = 6000;
const D = 3000;
const places: LabPlace[] = [{ id: 'west', pos: { x: 900, z: 1500 }, kind: 'town', owner: 0 }, { id: 'east', pos: { x: 5000, z: 1500 }, kind: 'town', owner: 1 }];
const map = labMap({ id: 'lab_groups60', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [], rivers: [] });

function field(): { match: Match; world: World } {
  const match = emptyMatch(data, map, places, 1, 300, 1);
  return { match, world: match.world };
}
const put = (world: World, owner: number, id: string, p: V2, fixed = false): Unit => world.spawnUnit(owner, id, p, world.factions[owner].fronts[0].id, fixed ? { fixed: true } : {});
/** `n` units of `id` round `c`. */
const body = (world: World, owner: number, id: string, c: V2, n: number): Unit[] => Array.from({ length: n }, (_, i) => put(world, owner, id, { x: c.x + (i % 5) * 14, z: c.z + Math.floor(i / 5) * 14 }));
const think = (world: World): void => { for (const f of world.factions) thinkGroups(world, f); };
const roll = (world: World, owner: number): string => JSON.stringify(groupsOf(world, owner).map((g) => [g.id, g.name, g.kind, g.members]));

beforeEach(() => { COMMAND6_AB.on = true; });
afterEach(() => { COMMAND6_AB.on = false; });

describe('battle groups: the register', () => {
  it('off: nothing; on: every field unit is in exactly one group of its kind, trucks and commanders in none', () => {
    const { world } = field();
    const a = { x: 800, z: 1200 };
    body(world, 0, 'infantry', a, 18);
    body(world, 0, 'mg', a, 4);
    body(world, 0, 'at_gun', a, 3);
    body(world, 0, 'mortar', a, 2);
    body(world, 0, 'engineer', a, 2);
    body(world, 0, 'medium_tank', a, 7);
    body(world, 0, 'howitzer', a, 5);
    const truck = put(world, 0, 'supply_truck', a);
    const fixed = put(world, 0, 'mg', { x: 700, z: 1300 }, true);
    COMMAND6_AB.on = false;
    think(world);
    expect(groupsOf(world, 0)).toHaveLength(0);
    COMMAND6_AB.on = true;
    think(world);
    expect(auditGroups(world)).toEqual([]);
    const gs = groupsOf(world, 0);
    expect(gs.filter((g) => g.kind === 'infantry')).toHaveLength(2);
    expect(gs.filter((g) => g.kind === 'armour')).toHaveLength(2);
    expect(gs.filter((g) => g.kind === 'artillery')).toHaveLength(2);
    expect(gs.filter((g) => g.kind === 'guard')).toHaveLength(1);
    expect(groupOf(world, truck)).toBeUndefined();
    expect(fieldUnit(truck)).toBe(false);
    expect(groupOf(world, fixed)!.kind).toBe('guard');
    // an infantry group has its own MGs, AT guns, mortars and engineers
    for (const g of gs.filter((x) => x.kind === 'infantry')) {
      const types = g.members.map((id) => world.units.get(id)!.def.id);
      expect(types.filter((t) => t === 'infantry')).toHaveLength(9);
      for (const t of ['mg', 'at_gun', 'mortar', 'engineer']) expect(types).toContain(t);
      expect(g.strength).toBeGreaterThan(0.9);
      expect(groupById(world, g.id)).toBe(g);
    }
    // names: unique on the side, the UI's parts
    expect(new Set(gs.map((g) => g.name)).size).toBe(gs.length);
    expect(nameParts(gs[0])).toEqual({ kind: gs[0].kind, n: 1 });
    // a second look changes nothing
    const before = roll(world, 0);
    const rev = world.factions[0].groups!.rev;
    think(world);
    expect(roll(world, 0)).toBe(before);
    expect(world.factions[0].groups!.rev).toBe(rev);
  });

  it('birth: a new unit goes to the group that needs it most (the gap, then the distance); far from all it founds one', () => {
    const { world } = field();
    const north = body(world, 0, 'infantry', { x: 800, z: 600 }, 9);
    const south = body(world, 0, 'infantry', { x: 800, z: 1900 }, 5);
    think(world);
    expect(groupsOf(world, 0)).toHaveLength(2);
    const gN = groupOf(world, north[0])!;
    const gS = groupOf(world, south[0])!;
    // a squad born between them, nearer the full one: the short one gets it
    const born = put(world, 0, 'infantry', { x: 800, z: 1150 });
    const mg = put(world, 0, 'mg', { x: 800, z: 700 });
    think(world);
    expect(groupOf(world, born)).toBe(gS);
    expect(groupOf(world, mg)).toBe(gN);
    // the others stayed where they were
    for (const u of north) expect(groupOf(world, u)).toBe(gN);
    // far from everybody: a group of its own; an attached weapon far away too (never without a group)
    const far = put(world, 0, 'infantry', { x: 800 + GROUPS.reachM + 900, z: 1200 });
    const gun = put(world, 0, 'at_gun', { x: 5000, z: 2600 });
    think(world);
    expect(groupsOf(world, 0)).toHaveLength(4);
    expect(groupOf(world, far)!.members).toEqual([far.id]);
    expect(groupOf(world, gun)!.members).toEqual([gun.id]);
    expect(auditGroups(world)).toEqual([]);
  });

  it('death, surrender, capture: gone from the roll at the next look; a remnant merges into its neighbour; an empty group ends', () => {
    const { world } = field();
    const a = body(world, 0, 'infantry', { x: 800, z: 1000 }, 9);
    const b = body(world, 0, 'infantry', { x: 1100, z: 1000 }, 9);
    const mg = put(world, 0, 'mg', { x: 1100, z: 1040 });
    think(world);
    const gA = groupOf(world, a[0])!;
    const gB = groupOf(world, b[0])!;
    expect(gA).not.toBe(gB);
    setTask(world, gA, { kind: 'hold', area: { a: { x: 700, z: 900 }, b: { x: 900, z: 1100 }, depthM: 200 }, facing: 0, level: 1, byPlayer: false });
    // losses in B: dead, surrendered; it is still above the remnant line
    b[0].hp = 0;
    removeUnit(world, b[1], 'surrendered', 1);
    world.removeDead();
    think(world);
    expect(auditGroups(world)).toEqual([]);
    expect(gB.members).toHaveLength(8);
    expect(gB.strength).toBeLessThan(0.6);
    // A is cut down to a remnant (2 of 16): together they fit one establishment, the larger keeps name and task
    for (const u of a.slice(2)) u.hp = 0;
    world.removeDead();
    think(world);
    expect(auditGroups(world)).toEqual([]);
    expect(groupsOf(world, 0)).toHaveLength(1);
    expect(groupsOf(world, 0)[0]).toBe(gB);
    expect(groupOf(world, a[0])).toBe(gB);
    expect(groupOf(world, mg)).toBe(gB);
    expect(groupById(world, gA.id)).toBeUndefined();
    // everybody dead: no group left, and the names are not given again
    for (const u of world.unitsOf(0)) u.hp = 0;
    world.removeDead();
    think(world);
    expect(groupsOf(world, 0)).toHaveLength(0);
    const again = put(world, 0, 'infantry', { x: 800, z: 1000 });
    think(world);
    expect(groupOf(world, again)!.name).toBe('infantry:3');
    expect(auditGroups(world)).toEqual([]);
  });

  it('a task: an id, a revision that counts up when the same task changes, the state for the executor', () => {
    const { world } = field();
    body(world, 0, 'infantry', { x: 800, z: 1000 }, 9);
    body(world, 1, 'infantry', { x: 5000, z: 1000 }, 9);
    think(world);
    const g = groupsOf(world, 0)[0];
    const h = groupsOf(world, 1)[0];
    expect(g.id).not.toBe(h.id);
    const area = { a: { x: 700, z: 900 }, b: { x: 900, z: 1100 }, depthM: 200 };
    setTask(world, g, { kind: 'hold', area, facing: 0, level: 1, byPlayer: false });
    setTask(world, h, { kind: 'hold', area, facing: 0, level: 1, byPlayer: false });
    expect(g.task!.id).not.toBe(h.task!.id);
    expect([g.task!.revision, g.state, g.reason]).toEqual([0, 'gathering', 'group.newTask']);
    area.a.x = 0; // (the register keeps its own copy)
    expect(g.task!.area.a.x).toBe(700);
    g.state = 'ready';
    setTask(world, g, { ...g.task!, facing: 1 });
    expect([g.task!.revision, g.task!.facing, g.state]).toEqual([1, 1, 'ready']);
    setTask(world, g, { kind: 'attack', area: g.task!.area, facing: 0, level: 2, byPlayer: true });
    expect([g.task!.revision, g.state]).toEqual([0, 'gathering']);
    setTask(world, g, null);
    expect(g.task).toBeNull();
  });

  it('save and load: the register is plain data in the snapshot; determinism: the same units give the same roll', () => {
    const build = (): World => {
      const { world } = field();
      for (const [id, n] of [['infantry', 31], ['mg', 7], ['at_gun', 5], ['mortar', 4], ['engineer', 3], ['medium_tank', 9], ['howitzer', 6]] as const) {
        body(world, 0, id, { x: 700, z: 800 }, Math.ceil(n / 2));
        body(world, 0, id, { x: 1500, z: 2200 }, Math.floor(n / 2));
      }
      think(world);
      return world;
    };
    const w1 = build();
    const w2 = build();
    expect(roll(w1, 0)).toBe(roll(w2, 0));
    expect(auditGroups(w1)).toEqual([]);
    // through the snapshot and back: equal, and the index answers from it
    const { match } = field();
    Object.assign(match, { world: w1 });
    const snap = structuredClone(makeSnapshot(match, newCursor(), 0));
    const reg = snap.factions![0].groups!;
    expect(JSON.stringify(reg)).toBe(JSON.stringify(w1.factions[0].groups));
    expect(JSON.parse(JSON.stringify(reg))).toEqual(reg);
    w2.factions[0].groups = reg;
    expect(roll(w2, 0)).toBe(roll(w1, 0));
    expect(groupOf(w2, reg.list[0].members[0])!.id).toBe(reg.list[0].id);
    // the order of the unit list does not matter
    const w3 = build();
    w3.factions[0].groups = undefined;
    (w3.byOwner[0] as Unit[]).reverse();
    think(w3);
    expect(roll(w3, 0)).toBe(roll(w1, 0));
  });

  it('cost: one look at 375 units in about 30 groups, in CPU time', () => {
    const { world } = field();
    for (let k = 0; k < 20; k++) {
      const c = { x: 500 + (k % 5) * 700, z: 400 + Math.floor(k / 5) * 600 };
      body(world, 0, 'infantry', c, 9); body(world, 0, 'mg', c, 2); body(world, 0, 'at_gun', c, 2); body(world, 0, 'mortar', c, 2); body(world, 0, 'engineer', c, 1);
      if (k % 2 === 0) body(world, 0, 'medium_tank', c, 6);
      if (k % 4 === 0) body(world, 0, 'howitzer', c, 4);
    }
    const c0 = process.cpuUsage();
    think(world);
    const first = process.cpuUsage(c0);
    const n = groupsOf(world, 0).length;
    const c1 = process.cpuUsage();
    for (let i = 0; i < 100; i++) thinkGroups(world, world.factions[0]);
    const c = process.cpuUsage(c1);
    let hits = 0;
    const c2 = process.cpuUsage();
    for (let i = 0; i < 100; i++) for (const u of world.unitsOf(0)) if (groupOf(world, u)) hits++;
    const q = process.cpuUsage(c2);
    const ms = (x: NodeJS.CpuUsage): number => (x.user + x.system) / 1000;
    process.stdout.write(`BATTLE GROUPS cost: ${world.unitsOf(0).length} units, ${n} groups; first look ${ms(first).toFixed(2)} CPU ms, a standing look ${(ms(c) / 100).toFixed(3)} CPU ms, groupOf for every unit ${(ms(q) / 100).toFixed(3)} CPU ms\n`);
    expect(auditGroups(world)).toEqual([]);
    expect(n).toBeGreaterThanOrEqual(30);
    expect(hits).toBe(100 * world.unitsOf(0).length);
    expect(ms(c) / 100).toBeLessThan(2);
  });

  it('kinds', () => {
    const { world } = field();
    expect(kindOf(put(world, 0, 'recon', { x: 800, z: 1000 }))).toBe('infantry');
    expect(kindOf(put(world, 0, 'heavy_tank', { x: 800, z: 1000 }))).toBe('armour');
    expect(kindOf(put(world, 0, 'howitzer', { x: 800, z: 1000 }))).toBe('artillery');
    expect(kindOf(put(world, 0, 'at_gun', { x: 800, z: 1000 }, true))).toBe('guard');
  });
});
