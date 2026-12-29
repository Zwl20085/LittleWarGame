import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch, step } from '../src/sim/sim';
import { FORCE } from '../src/sim/groups/forcePlan';
import { groupsOf, regroup, setTask, thinkGroups } from '../src/sim/groups/battleGroups';
import { thinkForce } from './helpers/command';
import { dist, type V2 } from '../src/sim/vec';
import type { MatchConfig, Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';

/**
 * THE CAPITAL ALARM IN A WHOLE SIDE'S PLAN, on the two real maps (1v1 and four sides): the army is at the front, an enemy force marches on the
 * capital from the side where no stretch is held and can be there before help. It rings, part of the army comes home, the rest stays,
 * and it ends when the danger is gone. The race by itself: forcePlanInput60.test.ts.
 */
const data = loadGameData();

const scene = (mapId: MatchConfig['mapId'], factions: number): { w: World; hq: V2; put: (owner: number, c: V2, n: number) => Unit[]; think: () => void } => {
  const w = createMatch(data, { mapId, factions, infoMode: 'open', seed: 1, difficulty: 'normal', playerSlot: 0, spectate: true }).world;
  for (const u of w.units.values()) u.hp = 0;
  w.removeDead();
  w.tick = 300 * w.tickHz;
  const put = (owner: number, c: V2, n: number): Unit[] => {
    const out = Array.from({ length: n }, (_, i) => w.spawnUnit(owner, 'infantry', { x: c.x + (i % 5) * 12, z: c.z + Math.floor(i / 5) * 12 }));
    w.spatial.rebuild(w.aliveUnits);
    return out;
  };
  const think = (): void => { w.tick += w.tickHz; w.spatial.rebuild(w.aliveUnits); thinkGroups(w, w.factions[0]); thinkForce(w, w.factions[0]); };
  return { w, hq: { ...w.hqPos(0) }, put, think };
};

describe('a force that can be at the capital before help', () => {
  for (const [mapId, factions] of [['greystone_pinecreek', 2], ['four_cities', 4]] as const) {
    it(`${factions} sides: it rings, part of the army comes home and the rest stays, and it ends when the danger is gone`, () => {
      const { w, hq, put, think } = scene(mapId, factions);
      const f = w.factions[0];
      const east = hq.x < w.terrain.width / 2 ? 1 : -1;
      // (the army at the front; opposite it the enemy, as strong; a third side, where there is one, in its own base)
      for (const z of [-200, -100, 0, 100, 200]) { put(0, { x: hq.x + east * 420, z: hq.z + z }, 15); put(1, { x: hq.x + east * 720, z: hq.z + z }, 15); }
      if (factions > 2) put(2, w.hqPos(2), 40);
      for (let i = 0; i < 5; i++) think();
      const home = (): number => groupsOf(w, 0).filter((g) => g.task && dist(g.task.area.a, hq) < 50 && g.task.kind !== 'reserve').length;
      expect([f.command.homeThreat.alert, home()]).toEqual([false, 0]); // (his whole army known, a few hundred metres off: no alarm; and five groups leave none at the command post in peace)
      const raid = put(1, { x: hq.x - 20, z: hq.z - 300 }, 20);
      const march = (heading: number): void => { for (const u of raid) { u.moving = true; u.heading = heading; } };
      march(Math.PI / 2);
      think();
      const all = groupsOf(w, 0).length;
      const n = home();
      expect(f.command.homeThreat.alert).toBe(true);
      expect(f.command.homeThreat.bearing).toBeCloseTo(-Math.PI / 2, 0);
      expect(n).toBeGreaterThan(1); // (a body of him: more than one group comes home)
      expect(n).toBeLessThan(all / 2);
      // (enough: what comes home weighs what comes on, to within the slack of a row, half a mean group: whole groups are dealt)
      const homeMen = groupsOf(w, 0).filter((g) => f.forcePlan!.given[g.id] === 'hold:-1').reduce((x, g) => x + g.members.length, 0);
      expect(homeMen).toBeGreaterThanOrEqual(raid.length - (FORCE.slack * groupsOf(w, 0).reduce((x, g) => x + g.members.length, 0)) / all);
      // turned away: over, and the groups are free again; the same when they are dead
      march(-Math.PI / 2);
      for (const u of raid) u.pos.z = hq.z - 330;
      think();
      expect(f.command.homeThreat.alert).toBe(false);
      march(Math.PI / 2);
      think();
      expect(f.command.homeThreat.alert).toBe(true);
      for (const u of raid) u.hp = 0;
      w.removeDead();
      think();
      expect(f.command.homeThreat.alert).toBe(false);
    });
  }

  it('who happens to face the capital from far before the line does not ring it; through the line and still coming he does', () => {
    const { w, hq, put, think } = scene('four_cities', 4);
    const f = w.factions[0];
    const east = hq.x < w.terrain.width / 2 ? 1 : -1;
    const south = hq.z < w.terrain.depth / 2 ? 1 : -1;
    // (a small army at the front in the east, and nobody before the great army in the south)
    for (const z of [-60, 0, 60]) put(0, { x: hq.x + east * 420, z: hq.z + z }, 10);
    const army = put(1, { x: hq.x, z: hq.z + south * 1500 }, 60);
    for (const u of army) { u.moving = true; u.heading = (south * -Math.PI) / 2; }
    for (let i = 0; i < 5; i++) { think(); expect(f.command.homeThreat.alert).toBe(false); }
    for (const u of army) u.pos.z -= south * 1050;
    think();
    expect(f.command.homeThreat.alert).toBe(true);
  });

  // FEWER THAN A BODY (homeFew): they win the war as well when nobody stands at the post
  const small = (): { w: World; hq: V2; put: (owner: number, c: V2, n: number) => Unit[]; think: () => void; east: number; f: World['factions'][number]; home: () => number } => {
    const s = scene('greystone_pinecreek', 2);
    const east = s.hq.x < s.w.terrain.width / 2 ? 1 : -1;
    for (const z of [-200, 0, 200]) { s.put(0, { x: s.hq.x + east * 420, z: s.hq.z + z }, 9); s.put(1, { x: s.hq.x + east * 720, z: s.hq.z + z }, 9); }
    return { ...s, east, f: s.w.factions[0], home: () => Object.values(s.w.factions[0].forcePlan!.given).filter((k) => k === 'hold:-1').length };
  };
  const at = (us: Unit[], heading: number): void => { for (const u of us) { u.moving = true; u.heading = heading; } };

  it('a besieged capital is threatened, also by who stands before it and does not come on; the siege over, so is the alert', () => {
    const { w, hq, put, think } = scene('four_cities', 4);
    const f = w.factions[0];
    put(0, { x: hq.x + 40, z: hq.z }, 30);
    put(1, { x: hq.x, z: hq.z - 430 }, 12);
    for (let i = 0; i < 3; i++) think();
    expect(f.command.homeThreat.alert).toBe(false);
    f.besieged = true;
    think();
    expect(f.command.homeThreat.alert).toBe(true);
    expect(f.command.homeThreat.enemy).toBeGreaterThan(0);
    expect(f.command.homeThreat.bearing).toBeCloseTo(-Math.PI / 2, 0);
    f.besieged = false;
    think();
    expect(f.command.homeThreat.alert).toBe(false);
  });

  it('three groups, nobody at the post, ONE squad coming: one group holds the post, no alert; it turns away: over', () => {
    const { w, hq, put, think, f, home } = small();
    for (let i = 0; i < 3; i++) think();
    expect(groupsOf(w, 0).length).toBe(3);
    expect(home()).toBe(0); // (three groups leave none there in peace)
    const one = put(1, { x: hq.x, z: hq.z - 300 }, 1);
    at(one, Math.PI / 2);
    think();
    expect([home(), f.command.homeThreat.alert]).toEqual([1, false]);
    at(one, -Math.PI / 2);
    one[0].pos.z = hq.z - 330;
    think();
    expect(Object.keys(f.forcePlan!.homeBody!).length).toBe(0);
    think();
    expect(home()).toBe(0); // (whom the alarm fetched is free again)
  });

  it('a group at the post and two squads coming: neither a holder is fetched nor an alert given', () => {
    const { hq, put, think, f } = small();
    put(0, { x: hq.x - 24, z: hq.z }, 8);
    for (let i = 0; i < 3; i++) think();
    at(put(1, { x: hq.x, z: hq.z - 300 }, 2), Math.PI / 2);
    think();
    expect(Object.keys(f.forcePlan!.homeBody!).length).toBe(0);
    expect(f.command.homeThreat.alert).toBe(false);
  });

  for (const [name, dz, guns] of [['north', -600, 0], ['south', 600, 0], ['north', -600, 4]] as const) it(`played out: two squads walk in from the ${name}${guns ? ', a battery beside the post (it is no help),' : ''} on a side of three groups, each with a task of its own: one group is sent at once and they never hold the post`, () => {
    const m = createMatch(data, { mapId: 'greystone_pinecreek', factions: 2, infoMode: 'open', seed: 1, difficulty: 'normal', playerSlot: 0, spectate: true });
    const w = m.world;
    for (const u of w.units.values()) u.hp = 0;
    w.removeDead();
    const f = w.factions[0];
    const hq = { ...w.hqPos(0) };
    const east = hq.x < w.terrain.width / 2 ? 1 : -1;
    const put = (o: number, c: V2, n: number): Unit[] => Array.from({ length: n }, (_, i) => { const u = w.spawnUnit(o, 'infantry', { x: c.x + (i % 5) * 12, z: c.z + Math.floor(i / 5) * 12 }); u.ammo = 1; return u; });
    for (const z of [-200, 0, 200]) { put(0, { x: hq.x + east * 420, z: hq.z + z }, 9); put(1, { x: hq.x + east * 1000, z: hq.z + z }, 9); }
    for (let i = 0; i < guns; i++) w.spawnUnit(0, 'howitzer', { x: hq.x + 120, z: hq.z + i * 15 }).ammo = 1;
    w.factions[1].autoCommand = false;
    w.spatial.rebuild(w.aliveUnits);
    // (no recruits: what stands at the post is what the plan sends there)
    const run = (): void => { for (const x of w.factions) { x.p = 0; x.m = 0; } step(m); w.fx.length = 0; };
    const t0 = w.time;
    while (w.time - t0 < 20) run();
    const holders = (): number => Object.values(f.forcePlan!.given).filter((k) => k === 'hold:-1').length;
    expect(holders()).toBe(0);
    const raid = put(1, { x: hq.x - 20, z: hq.z + dz }, 2);
    for (const u of raid) u.manual = { type: 'attackMove', dest: { ...hq } } as Unit['manual'];
    const t1 = w.time;
    let sent = Infinity;
    let most = 0;
    let held = 0;
    let alert = false;
    let army = false;
    while (w.time - t1 < 300 && f.alive && raid.some((u) => u.hp > 0 && !u.routing)) {
      run();
      held = Math.max(held, ...Object.values(f.hqProgress));
      most = Math.max(most, holders());
      if (holders() > 0) sent = Math.min(sent, w.time - t1);
      // (an alert on THEIR account: not once a body of the enemy's army has broken in at the front, which rightly gives one)
      army ||= Object.keys(f.forcePlan!.homeBody ?? {}).some((id) => !raid.some((u) => u.id === Number(id)));
      alert ||= !army && f.command.homeThreat.alert;
    }
    expect(f.alive).toBe(true);
    expect(sent).toBeLessThan(10);
    expect([most, alert]).toEqual([1, false]);
    expect(held).toBeLessThan(w.data.rules.victory.command_capture_seconds / 2);
    expect(raid.every((u) => u.hp <= 0 || u.routing)).toBe(true);
  }, 120_000);

  // WHO COMES TO HELP: a group near the capital that is not coming does not keep the alarm quiet
  it('fast groups on the way are help; the raiders, and a group the player leads, are not', () => {
    const rangAt = (kind: 'none' | 'armour' | 'raiders' | 'player'): number => {
      const { w, hq, put, think } = scene('greystone_pinecreek', 2);
      const f = w.factions[0];
      const east = hq.x < w.terrain.width / 2 ? 1 : -1;
      for (const z of [-200, -100, 0, 100, 200]) { put(0, { x: hq.x + east * 1900, z: hq.z + z }, 9); put(1, { x: hq.x + east * 2200, z: hq.z + z }, 9); }
      const lights = kind === 'none' ? [] : Array.from({ length: 12 }, (_, i) => w.spawnUnit(0, 'light_tank', { x: hq.x + east * 700 + (i % 3) * 12, z: hq.z + Math.floor(i / 3) * 12 }));
      w.spatial.rebuild(w.aliveUnits);
      think();
      if (kind !== 'none') for (const us of [lights.slice(0, 6), lights.slice(6)]) {
        const g = regroup(w, f, us, kind === 'raiders' ? 'raiders' : 'armour');
        if (kind === 'player') setTask(w, g, { kind: 'hold', area: { a: { ...g.centre }, b: { ...g.centre }, depthM: 100 }, facing: 0, level: 1, byPlayer: true });
      }
      if (kind === 'raiders') f.groupsSaid = { raid: 2 };
      for (let i = 0; i < 3; i++) think();
      const raid = put(1, { x: hq.x - 20, z: hq.z - 900 }, 9);
      for (const u of raid) { u.moving = true; u.heading = Math.PI / 2; }
      for (let k = 0; k < 60; k++) {
        for (const u of raid) u.pos.z += 4;
        think();
        if (f.command.homeThreat.alert) return Math.round(hq.z - raid[0].pos.z);
      }
      return 0;
    };
    const alone = rangAt('none');
    expect(alone).toBeGreaterThan(0);
    expect(rangAt('armour')).toBeLessThan(alone);
    expect([rangAt('raiders'), rangAt('player')]).toEqual([alone, alone]);
  }, 60_000);
});
