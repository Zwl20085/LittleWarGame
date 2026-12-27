import { beforeEach, describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { buildingsNear, isCollapsed } from '../src/sim/buildings';
import { thinkGroups } from '../src/sim/groups/battleGroups';
import { ARMS, beforeMain, orderSalvo, salvosBuilt, salvosOf, thinkSalvo } from '../src/sim/groups/salvoPlan';
import { HEAVY, heavyAt, heavySecond } from '../src/sim/heavyAmmo';
import { fireAtPlace, hasIndirectSolution } from '../src/sim/combat';
import { underMissile } from '../src/sim/missileNote';
import { createMatch, step, type Match } from '../src/sim/sim';
import type { Faction, Place, Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';

/** The ballistic missile (docs/SALVO_DESIGN.md 7): the second arm of the rocket batteries' plan. */
const data = loadGameData();
const places: LabPlace[] = [{ id: 'west', pos: { x: 900, z: 1500 }, kind: 'city', owner: 0 }, { id: 'east', pos: { x: 2900, z: 1500 }, kind: 'town', owner: 1 }];
const map = labMap({ id: 'lab_missile', width: 4500, depth: 3000, capitals: [{ x: 60, z: 1500 }, { x: 4440, z: 1500 }], places, roads: [[{ x: 60, z: 1500 }, { x: 4440, z: 1500 }]], rivers: [] });
let match: Match;
let world: World;
let me: Faction;
const put = (owner: number, id: string, x: number, z: number): Unit => world.spawnUnit(owner, id, { x, z });
const settle = (): void => { world.spatial.rebuild(world.aliveUnits); thinkGroups(world, me); };
const truck = (x = 1500, z = 1500): Unit => { const u = put(0, 'missile_launcher', x, z); u.ammo = 1; u.setup = 'set'; return u; };
const crowd = (x: number, z: number, n = 16): Unit[] => Array.from({ length: n }, (_, i) => { const u = put(1, 'infantry', x + (i % 4) * 20 - 30, z + Math.floor(i / 4) * 20 - 30); world.visibleTo[0].add(u.id); return u; });
const told = (f: number): string[] => world.log.filter((l) => l.faction === f).map((l) => l.key);

beforeEach(() => {
  match = emptyMatch(data, map, places, 1, 1200, 1);
  world = match.world;
  me = world.factions[0];
  me.p = me.m = 5000;
});

describe('the missile', () => {
  it('is paid for second by second while it is made: nobody at war has its price over at once', () => {
    const p: Place = world.places.find((x) => x.id === 'west')!;
    p.stock = 200;
    me.m = 40;
    const want = () => [{ kind: 'missile' as const, at: p, n: 1 }];
    let paid = 0;
    for (let s = 0; s <= HEAVY.missile.makeS; s++) { const m0 = me.m; heavySecond(world, (_w, f) => (f.id === 0 ? want() : [])); paid += m0 - me.m; me.m = 40; }
    expect(heavyAt(p, 'missile')).toBe(1);
    expect(paid).toBeCloseTo(HEAVY.missile.m, 5);
  });
  it('is fired at a crowd by the staff; he who stands under it is told where, and it lays the place waste', () => {
    const u = truck();
    const foes = crowd(2500, 1500);
    settle();
    thinkSalvo(world, me);
    expect(u.fireOrder).toBeTruthy();
    expect(told(0)).toEqual([]); // (nothing is told before it has gone up)
    for (let i = 0; i < 10 * world.tickHz && world.projectiles.length === 0; i++) step(match);
    expect(world.projectiles.length).toBe(1);
    expect(told(0)).toContain('log.missileAway');
    expect(told(1)).toContain('log.missileInbound');
    expect([underMissile(world, 1, { x: 2500, z: 1500 }), underMissile(world, 1, { x: 2000, z: 700 })]).toEqual([true, false]);
    const hp0 = foes.reduce((n, f) => n + f.hp, 0);
    for (const f of foes) f.manual = { type: 'hold', pos: { ...f.pos } };
    for (let i = 0; i < 60 * world.tickHz; i++) step(match);
    expect(u.ammo).toBeLessThan(0.1);
    expect(foes.reduce((n, f) => n + Math.max(0, f.hp), 0)).toBeLessThan(hp0 * 0.3);
  });
  it('what is said to have a way out goes up, in the streets of a town too', () => {
    match = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 5, difficulty: 'normal', playerSlot: 0, armyScale: 1 });
    world = match.world;
    let n = 0;
    for (const p of world.places.filter((x) => x.kind === 'city' || x.kind === 'capital')) for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      const q = world.nav(true, 20, true).nearestPassable({ x: p.pos.x + Math.cos(a) * (20 + k * 3), z: p.pos.z + Math.sin(a) * (20 + k * 3) }, 40);
      const at = { x: world.terrain.width / 2 + Math.sin(k) * 200, z: world.terrain.depth / 2 + Math.cos(k) * 200 };
      const d = q ? Math.hypot(at.x - q.x, at.z - q.z) : 0;
      if (!q || d < 750 || d > 2500) continue;
      const u = truck(q.x, q.z);
      u.heading = u.turret = Math.atan2(at.z - q.z, at.x - q.x);
      if (hasIndirectSolution(world, u, u.primary!, at)) { n++; expect(fireAtPlace(world, u, u.primary!, at, 0), `${p.id} ${k}`).toBe(true); }
    }
    expect(n).toBeGreaterThan(20);
  });
  it('is not spent on a squad, and never with ours near', () => {
    const u = truck();
    crowd(2500, 1500, 1);
    settle();
    thinkSalvo(world, me);
    expect(u.fireOrder).toBeUndefined();
    crowd(2500, 1500);
    for (const [x, z] of [[2420, 1500], [2580, 1500], [2500, 1420], [2500, 1580]]) put(0, 'infantry', x, z);
    settle();
    thinkSalvo(world, me);
    expect(u.fireOrder).toBeUndefined();
  });
  it('breaks every house within its wide blast', () => {
    match = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 3, difficulty: 'normal', playerSlot: 0, armyScale: 1 });
    world = match.world;
    me = world.factions[0];
    world.tick = 1200 * world.tickHz;
    // (the town with the most houses that lies in range of ground of ours)
    const c = world.hqPos(0);
    const all = world.places.filter((p) => p.capitalOf < 0).sort((a, b) => buildingsNear(world.terrain, b.pos, 45).length - buildingsNear(world.terrain, a.pos, 45).length);
    const at = all.find((p) => Math.hypot(p.pos.x - c.x, p.pos.z - c.z) > 900 && Math.hypot(p.pos.x - c.x, p.pos.z - c.z) < 2200)!.pos;
    const u = truck(world.cityOf(0).exit.x, world.cityOf(0).exit.z);
    settle();
    const near = buildingsNear(world.terrain, at, 45);
    expect(near.length).toBeGreaterThan(3);
    expect(orderSalvo(world, me, { a: at, b: at, halfW: 10 }, 'missile').ok).toBe(true);
    thinkSalvo(world, me);
    expect(u.fireOrder).toBeTruthy();
    const alive = (): number => near.filter((k) => !isCollapsed(world, k)).length;
    const n0 = alive();
    for (let i = 0; i < 60 * world.tickHz; i++) step(match);
    expect(n0).toBe(near.length);
    expect(alive()).toBeLessThan(n0 * 0.6);
  });
  it('has one truck built by the staff, up to three by the player, and none for a small army', () => {
    expect(salvosBuilt(world, me, 'missile')).toBe(0);
    for (let i = 0; i < 60; i++) put(0, 'infantry', 1200 + (i % 10) * 40, 1200 + Math.floor(i / 10) * 90);
    settle();
    expect(salvosBuilt(world, me, 'missile')).toBe(1);
    me.missileGroups = 3;
    truck();
    settle();
    expect(salvosOf(world, 0, 'missile').length).toBe(1);
    expect(salvosBuilt(world, me, 'missile')).toBe(2);
    expect(ARMS.missile.playerMost).toBe(3);
  });
  it('knows the ground before the main attack', () => {
    me.forcePlan = { op: { option: { entry: { x: 2000, z: 1500 }, ground: { x: 2300, z: 1500 } } } } as unknown as typeof me.forcePlan;
    expect([beforeMain(me, { x: 2350, z: 1500 }, 100), beforeMain(me, { x: 2000, z: 1900 }, 100)]).toEqual([true, false]);
  });
});
