import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { loadGameData } from '../src/data';
import { updateProjectiles, updateWeapons } from '../src/sim/combat';
import { cancelMission, fireBoard, openMission } from '../src/sim/fireMission';
import { createFireBoard, FIRE, FIRE_AB, FIRE_COUNT, missionLive, resetFireCount, type FireMission } from '../src/sim/fireTable';
import { COMMAND6_AB, type Area, type BattleGroup, type GroupKind, type GroupTask, type GroupTaskKind } from '../src/sim/groups/contracts';
import { inArea } from '../src/sim/groups/groupExec';
import { firingArea, preparationOf, proposeGun, thinkGroupFires } from '../src/sim/groups/groupFires';
import { OPS } from '../src/sim/operations';
import { updateVisibility } from '../src/sim/sim';
import { noteShellBurst } from '../src/sim/shelter';
import { TACTICS } from '../src/sim/tacticsTable';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import { at, clear, openField, squad } from './fixtures/firefight';

/** 6.0 command structure: an artillery group with a `support` task (groups/groupFires.ts), on hand-made groups. East (+x) is toward the enemy. */
const f = openField(loadGameData());
const w = f.world;
const me = w.factions[0];
const AB = { ...FIRE_AB };
let seq = 1;
beforeEach(() => {
  clear(f);
  COMMAND6_AB.on = true;
  me.command.fire = createFireBoard();
  me.groups = { seq: 1, taskSeq: 1, named: { infantry: 0, armour: 0, artillery: 0, guard: 0 }, rev: seq * 1000, list: [] };
  w.batteryReveals.length = 0;
  resetFireCount();
});
afterEach(() => { COMMAND6_AB.on = false; me.groups = undefined; Object.assign(FIRE_AB, AB); });

const put = (id: string, x: number, z = 0, owner: 0 | 1 = 0): Unit => squad(f, owner, id, at(f, x, z));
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
    if (w.tick % w.tickHz === 0) { updateVisibility(w); each(); thinkGroupFires(w, me); }
    for (const u of w.aliveUnits) if (u.def.id === 'howitzer') { u.moving = false; u.setup = 'set'; updateWeapons(w, u); }
    updateProjectiles(w);
  }
}
const live = (kind: FireMission['kind']): FireMission | undefined => fireBoard(me).missions.find((m) => m.kind === kind && missionLive(m));

describe('where the guns stand', () => {
  const range = 560;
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
  it('preparation: from ready until go, on its objective, one for the task', () => {
    enemies();
    const s = attack();
    guns(s);
    run(2);
    expect(live('preparation')).toBeUndefined();
    expect(preparationOf(w, s.id)).toBe('none');
    s.state = 'ready';
    expect(preparationOf(w, s.id)).toBe('firing'); // not looked at yet: the HQ waits for the answer
    run(12);
    const m = live('preparation')!;
    expect(m.fired).toBeGreaterThan(0);
    expect(m.forGroup).toBe(s.id);
    expect(m.spots!.every((p) => dist(p, at(f, 110)) < 40)).toBe(true);
    expect(preparationOf(w, s.id)).toBe('firing');
    s.task = { ...s.task!, go: true, revision: 1 };
    run(2);
    expect(live('preparation')).toBeUndefined();
    expect(preparationOf(w, s.id)).toBe('over');
    s.task = { ...s.task!, go: false, revision: 2 };
    run(3);
    expect(FIRE_COUNT.opened.preparation).toBe(1);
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
  it('the way to the objective is long: the battery follows the group it supports, a bound at a time, not into ground nobody of ours stands on', () => {
    const near = w.frontInfo[0].enemyDist[0];
    onTestFinished(() => { w.frontInfo[0].enemyDist[0] = near; });
    w.frontInfo[0].enemyDist[0] = 400;
    const inf = put('infantry', -60);
    const s = group('infantry', [inf], task('attack', strip(700, 20), { axis: [at(f, -60), at(f, 700)], go: true }), 'moving');
    const { g } = guns(s, -170);
    g.task = task('support', { a: { x: -500, z: -500 }, b: { x: -500, z: -460 }, depthM: 40 }, { supports: s.id }); // (nowhere to stand in it)
    run(3);
    const b = fireBoard(me).batteries[0];
    const first = { ...b.post! };
    expect(dist(first, s.centre)).toBeLessThan(FIRE.backM[0] + 45);
    s.centre = at(f, 0);
    run(2);
    expect(b.post).toEqual(first); // less than a bound
    s.centre = at(f, 190);
    run(2);
    expect(dist(b.post!, at(f, 700))).toBeLessThan(dist(first, at(f, 700)) - FIRE.counter.shiftM);
  });
  it('during our attack the enemy battery that fires on it comes first, and is a reason to go forward; it is fired at only when seen', () => {
    const near = w.frontInfo[0].enemyDist[0];
    onTestFinished(() => { w.frontInfo[0].enemyDist[0] = near; });
    w.frontInfo[0].enemyDist[0] = 400;
    const s = group('infantry', [put('infantry', 11.5)], task('attack', strip(110, 20), { axis: [at(f, 0), at(f, 110)], go: true }), 'moving');
    const { us, g } = guns(s, -300);
    g.task = task('support', { a: at(f, -300, -20), b: at(f, -300, 20), depthM: 80 }, { supports: s.id });
    enemies(60);
    const gun = put('howitzer', 330, 0, 1);
    run(3);
    const b = fireBoard(me).batteries[0];
    const before = { ...b.post! };
    const heard = (): void => { w.batteryReveals.length = 0; w.batteryReveals.push({ pos: { ...gun.pos }, until: w.time + OPS.batteryRevealSeconds, by: 1 }); };
    run(3, heard);
    expect(dist(before, gun.pos)).toBeGreaterThan(560 * FIRE.reach);
    expect(dist(b.post!, gun.pos)).toBeLessThanOrEqual(560 * FIRE.reach);
    for (const u of us) u.pos = { ...(proposeGun(w, u)?.to ?? u.pos) };
    run(6, heard);
    expect(live('counterBattery')).toBeUndefined(); // heard, not seen
    put('infantry', 236);
    run(6, heard);
    console.log('DBG', JSON.stringify(b.post), JSON.stringify(gun.pos), JSON.stringify(fireBoard(me).fixes), us.map((u) => Math.round(dist(u.pos, gun.pos))), JSON.stringify(fireBoard(me).missions.map((m) => [m.kind, m.state, m.reason])), JSON.stringify(FIRE_COUNT), w.visibleTo[0].has(gun.id), b.leaving, fireBoard(me).counterFirst, openMission(w, me, { kind: 'counterBattery', shape: { a: gun.pos, b: gun.pos, halfW: 20 } }));
    expect(live('counterBattery')).toBeDefined();
    expect(fireBoard(me).counterFirst).toBe(true);
  });
  it('the HQ waits for guns that are coming and can be in their post in time, not for guns that cannot', () => {
    const far = w.frontInfo[0].enemyDist[0];
    w.frontInfo[0].enemyDist[0] = 400;
    enemies();
    const s = attack();
    s.state = 'ready';
    const { us } = guns(s);
    run(3);
    const b = fireBoard(me).batteries[0];
    expect(b.post).not.toBeNull();
    const seats = us.map((u) => ({ ...u.pos }));
    const away = (m: number): void => us.forEach((u, i) => { const h = Math.atan2(seats[i].z - at(f, 110).z, seats[i].x - at(f, 110).x); u.pos = { x: seats[i].x + Math.cos(h) * m, z: seats[i].z + Math.sin(h) * m }; });
    // (in reach of nothing, on the way to the post laid for this task)
    for (const [m, says] of [[60, 'firing'], [800, 'over']] as const) {
      s.task = { ...s.task!, id: seq++ };
      const post = { ...b.post! };
      b.guns = us.map((u) => u.id);
      us.forEach((u) => { u.ammo = 0; });
      away(m);
      thinkGroupFires(w, me);
      expect(b.post).toEqual(post);
      w.tick += w.tickHz;
      thinkGroupFires(w, me);
      expect(preparationOf(w, s.id)).toBe(says);
    }
    w.frontInfo[0].enemyDist[0] = far;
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

describe('the player and the switch', () => {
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
  it('off: no batteries of groups, no proposals', () => {
    const { us } = guns(null);
    COMMAND6_AB.on = false;
    run(3);
    expect(fireBoard(me).batteries.length).toBe(0);
    expect(proposeGun(w, us[0])).toBeNull();
  });
});
