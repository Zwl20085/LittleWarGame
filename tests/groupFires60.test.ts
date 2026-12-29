import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { loadGameData } from '../src/data';
import type { WeaponDef } from '../src/data/types';
import { updateProjectiles, updateWeapons } from '../src/sim/combat';
import { applyDrawn } from '../src/sim/commands/drawn';
import { cancelMission, fireBoard, openMission } from '../src/sim/fireMission';
import { createFireBoard, FIRE, FIRE_AB, FIRE_COUNT, missionLive, resetFireCount, type FireMission } from '../src/sim/fireTable';
import { type Area, type BattleGroup, type GroupKind, type GroupTask, type GroupTaskKind } from '../src/sim/groups/contracts';
import { inArea } from '../src/sim/groups/groupExec';
import { PREP, thinkPrep } from '../src/sim/groups/prepPlan';
import { firingArea, firingGround, gunsWay, preparationOf, proposeGun, thinkGroupFires } from '../src/sim/groups/groupFires';
import { enemyDistance } from '../src/sim/frontai';
import { OPS } from '../src/sim/operations';
import { updateVisibility, type Match } from '../src/sim/sim';
import { noteShellBurst } from '../src/sim/shelter';
import { TACTICS } from '../src/sim/tacticsTable';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import { at, clear, openField, squad } from './fixtures/firefight';

/** 6.0 command structure: an artillery group with a `support` task (groups/groupFires.ts), on hand-made groups. East (+x) is toward the enemy. */
// (the distances below are laid out for a gun that reaches 560 m)
const data = loadGameData();
(data.weapons as Map<string, WeaponDef>).set('howitzer_shell', { ...data.weapons.get('howitzer_shell')!, range: 560 });
const f = openField(data);
const w = f.world;
const me = w.factions[0];
const AB = { ...FIRE_AB };
let seq = 1;
beforeEach(() => {
  clear(f);
  me.command.fire = createFireBoard();
  me.groups = { seq: 1, taskSeq: 1, named: { infantry: 0, armour: 0, raiders: 0, artillery: 0, salvo: 0, tactical: 0, missile: 0, guard: 0 }, rev: seq * 1000, list: [] };
  w.batteryReveals.length = 0;
  resetFireCount();
});
afterEach(() => { me.groups = undefined; Object.assign(FIRE_AB, AB); });

const put = (id: string, x: number, z = 0, owner: 0 | 1 = 0): Unit => { const u = squad(f, owner, id, at(f, x, z)); delete u.order6; return u; }; // (its orders come from its group)
const task = (kind: GroupTaskKind, area: Area, more: Partial<GroupTask> = {}): GroupTask => ({ id: seq++, kind, area, facing: 0, level: 1, byPlayer: false, revision: 0, ...more });
const strip = (x: number, half: number, depthM = 60): Area => ({ a: at(f, x, -half), b: at(f, x, half), depthM });
const group = (kind: GroupKind, us: Unit[], t: GroupTask, state: BattleGroup['state'] = 'ready'): BattleGroup => {
  const g: BattleGroup = { id: seq++, owner: 0, kind, name: `${kind}:1`, members: us.map((u) => u.id), task: t, state, reason: '', stateAt: 0, centre: { ...us[0].pos }, strength: 1, have: {}, refill: 1, merged: [] };
  me.groups!.list.push(g);
  me.groups!.rev++;
  return g;
};
/** Four howitzers set up, supporting group `s`, their area round where they stand. */
const guns = (s: BattleGroup | null, x = -110): { us: Unit[]; g: BattleGroup } => {
  const us = [-30, -10, 10, 30].map((z) => { const u = put('howitzer', x, z); u.setup = 'set'; u.ammo = 1; return u; });
  return { us, g: group('artillery', us, task('support', { a: at(f, x, -20), b: at(f, x, 20), depthM: 80 }, { supports: s?.id })) };
};
const enemies = (x = 110): Unit[] => [-6, 0, 6].map((z) => put('infantry', x, z, 1));
function run(s: number, each: () => void = () => undefined): void {
  w.spatial.rebuild(w.aliveUnits);
  for (let i = 0; i < s * w.tickHz; i++) {
    w.tick++;
    if (w.tick % w.tickHz === 0) { updateVisibility(w); each(); thinkPrep(w, me); thinkGroupFires(w, me); }
    for (const u of w.aliveUnits) if (u.def.id === 'howitzer') { u.moving = false; u.setup = 'set'; updateWeapons(w, u); }
    updateProjectiles(w);
  }
}
const live = (kind: FireMission['kind']): FireMission | undefined => fireBoard(me).missions.find((m) => m.kind === kind && missionLive(m));

describe('where the guns stand', () => {
  const range = 560;
  describe('on ground of ours', () => {
    /** Distance to ground the enemy holds, by place (m east and north of the middle). */
    const held = (d: (x: number, z: number) => number): void => {
      const was = w.frontInfo[0];
      const cell = 40;
      const nx = Math.ceil(w.terrain.width / cell);
      const nz = Math.ceil(w.terrain.depth / cell);
      const enemyDist = Float32Array.from({ length: nx * nz }, (_, k) => Math.max(0, d(((k % nx) + 0.5) * cell - f.c.x, (Math.floor(k / nx) + 0.5) * cell - f.c.z)));
      w.frontInfo[0] = { ...was!, enemyDist, nx, nz, cell } as never;
      onTestFinished(() => { w.frontInfo[0] = was; });
    };
    const ed = (p: V2): number => enemyDistance(w, 0, p);
    const attack = (): GroupTask => task('attack', strip(300, 80, 100), { axis: [at(f, 0), at(f, 300)] });

    it('the usual place while that is ours; else the nearest one that is, still in reach of the objective; none: no place', () => {
      const t = attack();
      held(() => 900);
      expect(firingGround(w, me, t, range)).toEqual(firingArea(t, range, w.terrain));
      // (he holds the ground south of a line just beside the start line)
      held((_, z) => z + 100);
      const u = firingArea(t, range, w.terrain);
      expect(Math.min(ed(u.a), ed(u.b))).toBeLessThan(FIRE.enemyM);
      const a = firingGround(w, me, t, range)!;
      expect(Math.min(ed(a.a), ed(a.b), ed({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 }))).toBeGreaterThanOrEqual(FIRE.enemyM);
      expect(Math.max(dist(a.a, at(f, 300)), dist(a.b, at(f, 300)))).toBeLessThanOrEqual(range * FIRE.reach);
      held(() => 60);
      expect(firingGround(w, me, t, range)).toBeNull();
      held(() => 120); // (too near to be sent there, not to stay with it)
      expect([firingGround(w, me, t, range), firingGround(w, me, t, range, true)]).toEqual([null, u]);
    });

    it('not where a known enemy can fire at it', () => {
      const t = attack();
      held(() => 900);
      const u = firingArea(t, range, w.terrain);
      const m = { x: (u.a.x + u.b.x) / 2, z: (u.a.z + u.b.z) / 2 };
      put('mg', m.x + 60 - f.c.x, m.z - f.c.z, 1);
      w.spatial.rebuild(w.aliveUnits);
      const a = firingGround(w, me, t, range)!;
      expect(dist({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 }, { x: m.x + 60, z: m.z })).toBeGreaterThan(w.data.weapons.get('mg')!.range);
    });

    it('a way that runs past the enemy is no way; one that leads out of his reach is', () => {
      const from = at(f, -100);
      const to: Area = { a: at(f, 110), b: at(f, 110), depthM: 20 };
      held(() => 900);
      expect(gunsWay(w, me, { centre: from }, to)).toBe(true);
      held((x) => Math.abs(x)); // (he holds a strip across the middle)
      expect(gunsWay(w, me, { centre: from }, to)).toBe(false);
      // (one of his in reach of the road: no way to set out on; but who is on it does not turn back for him)
      held(() => 900);
      const his = put('infantry', 0, 0, 1);
      w.spatial.rebuild(w.aliveUnits);
      expect([gunsWay(w, me, { centre: at(f, -118) }, to), gunsWay(w, me, { centre: at(f, -118) }, to, true)]).toEqual([false, true]);
      his.hp = 0;
      held((x) => x + 130); // (it stands at the edge of what he holds, and drives away from it)
      expect(gunsWay(w, me, { centre: from }, to)).toBe(true);
    });
  });

  it('firingArea: behind the line or the start line, never on the supported ground, its objective in range from all of it', () => {
    const hold = task('hold', { a: { x: 1000, z: 700 }, b: { x: 1000, z: 1300 }, depthM: 80 });
    const near = task('attack', { a: { x: 1000, z: 1000 }, b: { x: 1000, z: 1000 }, depthM: 100 }, { axis: [{ x: 700, z: 1000 }, { x: 1000, z: 1000 }] });
    const far = task('attack', near.area, { axis: [{ x: 1000, z: 300 }, { x: 1000, z: 1000 }] });
    for (const t of [hold, near, far]) {
      const a = firingArea(t, range);
      const c = { x: 1000, z: 1000 };
      for (const p of [a.a, a.b]) {
        expect(dist(p, c) + a.depthM).toBeLessThanOrEqual(range * FIRE.reach + 1e-6);
        expect(dist(p, c) - a.depthM).toBeGreaterThan(120); // the howitzer's least range
      }
    }
    expect(firingArea(hold, range).a.x).toBeCloseTo(1000 - FIRE.backM[1]);
    expect(firingArea(near, range).a.x).toBeLessThan(700); // behind the start line
    expect(firingArea(far, range).a.z).toBeLessThan(1000); // on the axis' own side, not by `facing`
  });
  it('a gun away from its place proposes to go there, inside the area; one on the spot waits', () => {
    const far = w.frontInfo[0].enemyDist[0];
    w.frontInfo[0].enemyDist[0] = 400; // (the fixture says enemy ground is 100 m away everywhere)
    const { us, g } = guns(null, -110);
    g.task = task('support', { a: at(f, -20, -20), b: at(f, -20, 20), depthM: 40 });
    run(1);
    const p = proposeGun(w, us[0])!;
    expect(p.kind).toBe('place');
    expect(inArea(fireBoard(me).batteries[0].post!, g.task.area)).toBe(true);
    const post = fireBoard(me).batteries[0].post;
    run(3);
    expect(fireBoard(me).batteries[0].post).toBe(post); // kept until an event
    us[0].pos = { ...p.to! };
    expect(proposeGun(w, us[0])!.kind).toBe('idle');
    w.frontInfo[0].enemyDist[0] = far;
  });
});

describe('a gun stands where it has work', () => {
  const open = (): void => { const near = w.frontInfo[0].enemyDist[0]; w.frontInfo[0].enemyDist[0] = 400; onTestFinished(() => { w.frontInfo[0].enemyDist[0] = near; }); };
  it('arrived, with nobody known in reach, it looks for a place of its area from which one is; else it stays', () => {
    open();
    const s = group('infantry', [put('infantry', 0)], task('hold', strip(0, 40)));
    const { us, g } = guns(s, -330);
    g.task = task('support', { a: at(f, -330, -20), b: at(f, -330, 20), depthM: 100 }, { supports: s.id });
    run(2);
    const b = fireBoard(me).batteries[0];
    const post = b.post!;
    run(5);
    expect(b.post).toBe(post);
    for (const u of us) u.pos = { ...(proposeGun(w, u)?.to ?? u.pos) }; // (arrived)
    const range = us[0].primary!.range * FIRE.reach;
    const foe = put('infantry', 0, 0, 1);
    foe.pos = { x: post.x + range + 25, z: post.z };
    w.visibleTo[0].add(foe.id);
    put('infantry', 0).pos = { x: foe.pos.x - 90, z: foe.pos.z };
    run(3);
    expect(b.post).not.toBe(post);
    expect(dist(b.post!, foe.pos)).toBeLessThanOrEqual(range);
  });
  it('short of its post, but with the supported ground and somebody to shell in reach: it has arrived; with nobody left it goes on', () => {
    open();
    const s = group('infantry', [put('infantry', 11.5)], task('hold', strip(0, 40)));
    const { us, g } = guns(s, -200);
    g.task = task('support', { a: at(f, -350, -20), b: at(f, -350, 20), depthM: 60 }, { supports: s.id });
    FIRE_AB.defensive = false; // (no mission holds the guns)
    const foes = enemies();
    run(2);
    const b = fireBoard(me).batteries[0];
    const post = b.post;
    expect(dist(post!, us[0].pos)).toBeGreaterThan(100);
    expect(proposeGun(w, us[0])).toMatchObject({ kind: 'fight', to: null });
    g.task = { ...g.task!, area: { a: at(f, -400, -20), b: at(f, -400, 20), depthM: 60 }, revision: 1 };
    run(2);
    expect(b.post).toBe(post); // no other place is looked for
    // (it cannot fire at them at this moment: it stays on the gun)
    us[0].ammo = 0;
    expect(proposeGun(w, us[0])!.kind).toBe('idle');
    us[0].ammo = 1;
    for (const u of foes) u.hp = 0;
    run(2);
    expect(proposeGun(w, us[0])).toMatchObject({ kind: 'place', by: 'groupFires.place' });
    expect(b.leaving ?? []).toEqual([]);
  });
  it('on its truck it drives past targets while the ground it is wanted for is out of reach, and stops for them when it is not', () => {
    open();
    const s = group('infantry', [put('infantry', 11.5)], task('hold', strip(430, 40)));
    const { us, g } = guns(s, -110);
    g.task = task('support', { a: at(f, 20, -20), b: at(f, 20, 20), depthM: 40 }, { supports: s.id });
    enemies();
    run(2);
    us[0].mounted = true;
    expect(proposeGun(w, us[0])).toMatchObject({ kind: 'place', by: 'groupFires.place' });
    us[0].mounted = false;
    expect(proposeGun(w, us[0])).toMatchObject({ kind: 'fight', to: null }); // (by hand it takes what it meets)
    us[0].mounted = true;
    us[0].pos = { ...at(f, -60) };
    w.spatial.rebuild(w.aliveUnits);
    expect(proposeGun(w, us[0])).toMatchObject({ kind: 'fight', to: null });
  });
  it('it leaves its post without looking for targets when an enemy we know of has it in the range of his direct weapon, not for one farther off', () => {
    open();
    const s = group('infantry', [put('infantry', 0)], task('hold', strip(0, 40)));
    const { us, g } = guns(s, -300);
    g.task = task('support', { a: at(f, -300, -200), b: at(f, -300, 200), depthM: 60 }, { supports: s.id });
    run(2);
    const b = fireBoard(me).batteries[0];
    for (const u of us) u.pos = { ...(proposeGun(w, u)?.to ?? u.pos) };
    run(2);
    const post = b.post!;
    const tank = put('medium_tank', 0, 0, 1);
    const reach = tank.primary!.range;
    tank.pos = { x: post.x + reach + 60, z: post.z };
    w.visibleTo[0].add(tank.id);
    put('infantry', 0).pos = { x: tank.pos.x - 60, z: tank.pos.z };
    run(3);
    expect(b.post).toBe(post);
    tank.pos = { x: post.x + reach - 30, z: post.z };
    run(2);
    expect(b.post).not.toBe(post);
    expect(dist(b.post!, tank.pos)).toBeGreaterThan(reach);
    expect(inArea(b.post!, g.task.area)).toBe(true);
    expect(proposeGun(w, us[0])).toMatchObject({ by: 'groupFires.leave' });
  });
  it('a post with an enemy in range is kept when the plan lays the area anew for the same group; with nobody there it is not', () => {
    open();
    const s = group('infantry', [put('infantry', 0)], task('hold', strip(0, 40)));
    const { g } = guns(s, -150);
    const foes = enemies();
    run(2);
    const b = fireBoard(me).batteries[0];
    const post = b.post;
    const moved = { a: at(f, -300, -20), b: at(f, -300, 20), depthM: 60 };
    g.task = { ...g.task!, area: moved, revision: 1 };
    run(2);
    expect(b.post).toBe(post);
    for (const u of foes) u.hp = 0;
    run(2);
    expect(inArea(b.post!, moved)).toBe(true);
  });
  it('on flat ground it takes the nearest place, and leaves it when enemy ground comes near', () => {
    open();
    // Flat it is: whether a fold is a height a gun crew sees from hangs on the country 1 km round it.
    const h = w.terrain.heights;
    const was = h.slice();
    onTestFinished(() => { h.set(was); });
    h.fill(w.terrain.heightAt(f.c.x, f.c.z));
    const s = group('infantry', [put('infantry', 0)], task('hold', strip(0, 40)));
    const { us, g } = guns(s, -150);
    g.task = task('support', { a: at(f, -150, -150), b: at(f, -150, 150), depthM: 40 }, { supports: s.id });
    run(3);
    const b = fireBoard(me).batteries[0];
    const post = b.post!;
    const c = us.reduce((q, u) => ({ x: q.x + u.pos.x / us.length, z: q.z + u.pos.z / us.length }), { x: 0, z: 0 });
    expect(dist(post, c)).toBeLessThan(20);
    // (enemy ground within reach of the middle of the area, not of its ends)
    const info = w.frontInfo[0];
    onTestFinished(() => { w.frontInfo[0] = info; });
    const cell = 20;
    const nx = Math.ceil(w.terrain.width / cell);
    const nz = Math.ceil(w.terrain.depth / cell);
    const enemyDist = new Float32Array(nx * nz);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) enemyDist[j * nx + i] = 60 + 2 * Math.hypot((i + 0.5) * cell - post.x, (j + 0.5) * cell - post.z);
    w.frontInfo[0] = { ...info, enemyDist, nx, nz, cell };
    run(2);
    expect(b.post).not.toBe(post);
    expect(inArea(b.post!, g.task.area)).toBe(true);
    expect(dist(b.post!, post)).toBeGreaterThan(30);
  });
  it('of two places that reach alike it takes the height a gun crew sees from', () => {
    open();
    const h = w.terrain.heights;
    const was = h.slice();
    onTestFinished(() => { h.set(was); });
    const top = at(f, -150, 60);
    for (let j = 0; j < w.terrain.nz; j++) for (let i = 0; i < w.terrain.nx; i++) {
      const d = Math.hypot(i * w.terrain.cell - top.x, j * w.terrain.cell - top.z);
      if (d < 150) h[j * w.terrain.nx + i] += 25 * (1 - d / 150);
    }
    const s = group('infantry', [put('infantry', 0)], task('hold', strip(0, 40)));
    const { g } = guns(s, -150);
    g.task = task('support', { a: at(f, -150, -90), b: at(f, -150, 90), depthM: 40 }, { supports: s.id });
    run(1);
    expect(dist(fireBoard(me).batteries[0].post!, top)).toBeLessThan(45);
  });
});

describe('a battery that is answered', () => {
  const setup = (): { us: Unit[]; g: BattleGroup; s: BattleGroup } => {
    w.frontInfo[0].enemyDist[0] = 400;
    enemies();
    const s = group('infantry', [put('infantry', 11.5)], task('hold', strip(11.5, 40)));
    const { us, g } = guns(s, -100);
    g.task = task('support', { a: at(f, -100, -90), b: at(f, -100, 90), depthM: 30 }, { supports: s.id });
    return { us, g, s };
  };
  const shells = (p: V2, n = TACTICS.beatenBursts): void => { for (let i = 0; i < n; i++) noteShellBurst(w, p); };
  afterEach(() => { w.frontInfo[0].enemyDist[0] = 100; });
  it('fired and shelled: it breaks off, goes to another place in its area, and fires again from there', () => {
    const { us, g } = setup();
    run(8);
    const b = fireBoard(me).batteries[0];
    const post = b.post!;
    const m = live('defensive')!;
    expect(m.fired).toBeGreaterThan(0);
    run(20);
    expect(b.post).toBe(post); // firing alone does not move it, however long
    shells(us[0].pos);
    run(1);
    expect(b.post).not.toBe(post);
    expect(inArea(b.post!, g.task!.area)).toBe(true);
    expect(dist(b.post!, post)).toBeGreaterThanOrEqual(TACTICS.displaceGunM);
    const p = proposeGun(w, us[0])!;
    expect(p).toMatchObject({ kind: 'fight', by: 'groupFires.leave', targetId: null });
    const next = b.post;
    for (const u of us) u.pos = { ...(proposeGun(w, u)?.to ?? u.pos) };
    run(2);
    expect(b.leaving).toEqual([]);
    expect(b.post).toBe(next);
    expect(proposeGun(w, us[0])!.by).not.toBe('groupFires.leave');
  });
  it('not before it has fired; and the player\'s barrage is fired first', () => {
    const { us, s } = setup();
    w.unitAlive(s.members[0])!.hp = 0;
    for (const u of us) u.ammo = 0;
    run(2);
    const b = fireBoard(me).batteries[0];
    const post = b.post;
    shells(us[0].pos);
    run(2);
    expect(b.post).toBe(post);
    for (const u of us) u.ammo = 1;
    const p = at(f, 110, 50);
    const r = openMission(w, me, { kind: 'player', shape: { a: p, b: p, halfW: 20 }, rounds: 2 });
    if (!r.ok) throw new Error(r.reason);
    run(40, () => { if (r.mission.fired > 0) { if (missionLive(r.mission)) expect(b.post).toBe(post); shells(us[0].pos); } });
    expect(r.mission.fired).toBe(8);
    expect(b.post).not.toBe(post);
  });
});

describe('fires for the supported group', () => {
  const attack = (over: Partial<GroupTask> = {}): BattleGroup => group('infantry', [put('infantry', 11.5)], task('attack', strip(110, 20), { axis: [at(f, 0), at(f, 110)], go: false, ...over }), 'gathering');
  it('covering fire: from ready on, on who stands in the way, on over the go for as long as somebody stands there', () => {
    enemies();
    const s = attack();
    guns(s);
    run(2);
    expect(live('preparation')).toBeUndefined();
    expect(preparationOf(w, s.id)).toBe('none'); // (gathering: nobody is held for the guns)
    s.state = 'ready';
    run(12);
    const m = live('preparation')!;
    expect(m.fired).toBeGreaterThan(0);
    expect(m.battery).toBe(fireBoard(me).batteries[0].id);
    expect(m.spots!.every((p) => dist(p, at(f, 110)) < 40)).toBe(true);
    expect(preparationOf(w, s.id)).toBe('over'); // it has opened
    s.task = { ...s.task!, go: true, revision: 1 };
    run(2);
    expect(live('preparation')).toBeDefined(); // (it covers the approach)
    run(FIRE.kinds.preparation.maxS);
    expect(w.aliveUnits.filter((u) => u.owner === 1 && u.hp > 0)).toEqual([]); // (what it took: 24 rounds)
    enemies();
    for (const u of w.unitsOf(0)) u.ammo = 1;
    run(3);
    expect(FIRE_COUNT.opened.preparation).toBeGreaterThan(1); // (somebody stands there still)
    expect(preparationOf(w, s.id)).toBe('over');
    s.state = 'done';
    run(2);
    expect(live('preparation')).toBeUndefined();
  });
  it('covering fire: two batteries take two circles, not the same one', () => {
    enemies();
    for (const z of [-90, -80, -70]) put('infantry', 110, z, 1);
    put('infantry', 11.5, -80);
    const s = attack({ area: strip(110, 100) });
    guns(s);
    guns(s);
    s.state = 'ready';
    run(4);
    const ms = fireBoard(me).missions.filter((m) => m.kind === 'preparation' && missionLive(m));
    expect(me.prep![0].circles.length).toBe(2);
    expect(new Set(ms.map((m) => m.battery)).size).toBe(2);
    expect(dist(ms[0].spots![0], ms[1].spots![0])).toBeGreaterThan(60);
  });
  it('covering fire the player has called off does not come again for that attack; the next attack has its own', () => {
    enemies();
    const s = attack({ area: strip(110, 100) });
    guns(s);
    s.state = 'ready';
    run(4);
    const m = live('preparation')!;
    expect(m).toBeDefined();
    expect(applyDrawn({ world: w } as Match, me, { type: 'cancelBarrage', player: 0, missionId: m.id } as Parameters<typeof applyDrawn>[2]).ok).toBe(true);
    run(12);
    expect(live('preparation')).toBeUndefined();
    expect(preparationOf(w, s.id)).toBe('over'); // (nobody waits for it either)
    s.task = { ...s.task!, id: seq++ };
    enemies();
    for (const u of w.unitsOf(0)) u.ammo = 1;
    run(4);
    expect(live('preparation')).toBeDefined();
  });
  it('an attack of the player that is stopped takes nothing from the others: every attack has its circles, a battery fires for its own first', () => {
    enemies();
    put('infantry', 110, 500, 1);
    put('infantry', 60, 500);
    const his = attack({ byPlayer: true, area: { a: at(f, 110, 490), b: at(f, 110, 510), depthM: 80 }, axis: [at(f, 0, 500), at(f, 110, 500)] });
    his.state = 'blocked';
    const s = attack();
    s.state = 'ready';
    guns(s);
    run(4);
    expect(me.prep!.map((p) => p.groups)).toEqual([[his.id], [s.id]]);
    expect(dist(live('preparation')!.spots![0], me.prep![1].circles[0].at)).toBeLessThan(PREP.circleM);
    expect(preparationOf(w, s.id)).toBe('over');
  });
  it('the waiting ends with the first mission that got no round away', () => {
    enemies();
    const s = attack({ area: strip(110, 100) });
    guns(s);
    s.state = 'ready';
    run(2);
    for (let i = 0; i < 3; i++) { for (const m of fireBoard(me).missions) if (m.fired === 0) m.until = w.time; run(2); }
    expect(me.prep![0].begun).toBe(true);
    expect(preparationOf(w, s.id)).toBe('over');
  });
  it('the HQ never waits for guns that cannot fire: none with the kind off, over without shells', () => {
    enemies();
    const s = attack();
    s.state = 'ready';
    const { us } = guns(s);
    for (const u of us) u.ammo = 0;
    run(3);
    expect(preparationOf(w, s.id)).toBe('over');
    FIRE_AB.preparation = false;
    s.task = { ...s.task!, id: seq++ };
    run(3);
    expect(preparationOf(w, s.id)).toBe('none');
  });
  it('during our attack the enemy battery that fires on it comes first, and is a reason to go forward; it is fired at only when seen', () => {
    const near = w.frontInfo[0].enemyDist[0];
    onTestFinished(() => { w.frontInfo[0].enemyDist[0] = near; });
    w.frontInfo[0].enemyDist[0] = 400;
    const s = group('infantry', [put('infantry', -60)], task('attack', strip(60, 20), { axis: [at(f, 0), at(f, 60)], go: true }), 'moving');
    const { us, g } = guns(s, -430);
    g.task = task('support', { a: at(f, -430, -20), b: at(f, -430, 20), depthM: 80 }, { supports: s.id });
    const gun = put('howitzer', 150, 0, 1);
    run(3);
    const b = fireBoard(me).batteries[0];
    const before = { ...b.post! };
    const heard = (): void => { w.batteryReveals.length = 0; w.batteryReveals.push({ pos: { ...gun.pos }, until: w.time + OPS.batteryRevealSeconds, by: 1 }); };
    run(3, heard);
    expect(dist(before, gun.pos)).toBeGreaterThan(560 - FIRE.gunGapM);
    expect(dist(b.post!, gun.pos)).toBeLessThanOrEqual(560 - FIRE.gunGapM);
    for (const u of us) u.pos = { ...(proposeGun(w, u)?.to ?? u.pos) };
    run(6, heard);
    expect(live('counterBattery')).toBeUndefined(); // heard, not seen
    put('infantry', 60);
    run(6, heard);
    expect(live('counterBattery')).toBeDefined();
    expect(fireBoard(me).counterFirst).toBe(true);
  });
  it('a battery with work where it stands is not called forward for an enemy battery out of its range', () => {
    const near = w.frontInfo[0].enemyDist[0];
    onTestFinished(() => { w.frontInfo[0].enemyDist[0] = near; });
    w.frontInfo[0].enemyDist[0] = 400;
    const s = group('infantry', [put('infantry', -60)], task('attack', strip(60, 20), { axis: [at(f, 0), at(f, 60)], go: true }), 'moving');
    const { g } = guns(s, -430);
    g.task = task('support', { a: at(f, -430, -20), b: at(f, -430, 20), depthM: 80 }, { supports: s.id });
    enemies(50);
    const gun = put('howitzer', 150, 0, 1);
    run(3);
    const b = fireBoard(me).batteries[0];
    const before = b.post;
    run(6, () => { w.batteryReveals.length = 0; w.batteryReveals.push({ pos: { ...gun.pos }, until: w.time + OPS.batteryRevealSeconds, by: 1 }); });
    expect(b.post).toBe(before);
    expect(b.leaving ?? []).toEqual([]);
  });
  it('a place nobody is known to hold waits for no gun; nor does one out of range of the post', () => {
    const s = attack();
    s.state = 'ready';
    const { us } = guns(s);
    us.forEach((u) => { u.pos = { ...at(f, -400, u.pos.z - at(f, 0).z) }; });
    run(3);
    expect(preparationOf(w, s.id)).toBe('over');
    enemies();
    s.state = 'done';
    const far = attack();
    far.state = 'ready';
    guns(far, -700);
    run(3);
    expect(preparationOf(w, far.id)).toBe('over');
  });
  it('nothing in sight to fire at: over at once, so the attack does not wait', () => {
    put('infantry', 100, 0, 1);
    const s = group('infantry', [put('infantry', -60)], task('attack', strip(100, 20), { go: false }));
    guns(s);
    run(2);
    expect(live('preparation')).toBeUndefined();
    expect(preparationOf(w, s.id)).toBe('over');
  });
  it('defensive fire before a group that holds; not for one it does not support; not unseen', () => {
    enemies();
    const s = group('infantry', [put('infantry', 11.5)], task('hold', strip(11.5, 40)));
    const other = group('infantry', [put('infantry', -80)], task('reserve', strip(-80, 40)));
    const { g } = guns(other);
    run(3);
    expect(live('defensive')).toBeUndefined();
    g.task = { ...g.task!, supports: s.id, revision: 1 };
    run(8);
    expect(live('defensive')!.forGroup).toBe(s.id);
    expect(live('defensive')!.fired).toBeGreaterThan(0);
    // the eyes are gone: no further round
    const n = FIRE_COUNT.rounds.defensive;
    w.unitAlive(s.members[0])!.hp = 0;
    run(20);
    expect(FIRE_COUNT.rounds.defensive).toBe(n);
    expect(live('defensive')).toBeUndefined();
  });
  it('counter-battery on a battery heard twice and seen', () => {
    group('infantry', [put('infantry', 11.5)], task('reserve', strip(0, 40)));
    guns(null);
    run(6, () => { w.batteryReveals.length = 0; w.batteryReveals.push({ pos: at(f, 110), until: w.time + OPS.batteryRevealSeconds, by: 1 }); });
    expect(FIRE_COUNT.opened.counterBattery).toBe(1);
  });
});

describe('the player', () => {
  it('the barrage needs no eyes, takes the group from its other mission, and keeps the HQ quiet', () => {
    enemies();
    const s = group('infantry', [put('infantry', 11.5)], task('hold', strip(11.5, 40)));
    const { us } = guns(s);
    run(3);
    expect(live('defensive')).toBeDefined();
    const p: V2 = at(f, 110, 50);
    w.unitAlive(s.members[0])!.hp = 0;
    const r = openMission(w, me, { kind: 'player', shape: { a: p, b: p, halfW: 20 }, rounds: 2 });
    if (!r.ok) throw new Error(r.reason);
    run(3);
    expect(live('defensive')).toBeUndefined();
    expect(proposeGun(w, us[0])).toMatchObject({ kind: 'fight', to: null, by: 'groupFires.mission' });
    run(25);
    expect(r.mission.fired).toBe(8);
    expect(cancelMission(w, me, r.mission.id)).toBe(false); // it is done
  });
});
