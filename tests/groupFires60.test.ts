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
  it('preparation: from ready on, on its objective, on over the go, one for the task', () => {
    enemies();
    const s = attack();
    guns(s);
    run(2);
    expect(live('preparation')).toBeUndefined();
    expect(preparationOf(w, s.id)).toBe('none'); // (gathering: nobody is held for the guns)
    FIRE_AB.awaitGuns = true;
    expect(preparationOf(w, s.id)).toBe('firing'); // (switched on: whenever the HQ asks, it waits until they have opened)
    FIRE_AB.awaitGuns = false;
    s.state = 'ready';
    run(12);
    const m = live('preparation')!;
    expect(m.fired).toBeGreaterThan(0);
    expect(m.forGroup).toBe(s.id);
    expect(m.spots!.every((p) => dist(p, at(f, 110)) < 40)).toBe(true);
    expect(preparationOf(w, s.id)).toBe('over'); // it has opened
    s.task = { ...s.task!, go: true, revision: 1 };
    run(2);
    expect(live('preparation')).toBeDefined(); // (it covers the approach)
    run(FIRE.kinds.preparation.maxS);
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
  it('during our attack the enemy battery that fires on it comes first, and is a reason to go forward; it is fired at only when seen', () => {
    const near = w.frontInfo[0].enemyDist[0];
    onTestFinished(() => { w.frontInfo[0].enemyDist[0] = near; });
    w.frontInfo[0].enemyDist[0] = 400;
    const s = group('infantry', [put('infantry', -60)], task('attack', strip(60, 20), { axis: [at(f, 0), at(f, 60)], go: true }), 'moving');
    const { us, g } = guns(s, -430);
    g.task = task('support', { a: at(f, -430, -20), b: at(f, -430, 20), depthM: 80 }, { supports: s.id });
    const gun = put('howitzer', 110, 0, 1);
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
    put('infantry', 20);
    run(6, heard);
    expect(live('counterBattery')).toBeDefined();
    expect(fireBoard(me).counterFirst).toBe(true);
  });
  it('the go waits for the guns by events: each it had when the attack was ordered is in its post or has given up; no clock', () => {
    FIRE_AB.awaitGuns = true;
    const near = w.frontInfo[0].enemyDist[0];
    onTestFinished(() => { w.frontInfo[0].enemyDist[0] = near; });
    w.frontInfo[0].enemyDist[0] = 400;
    enemies();
    const s = attack();
    s.state = 'ready';
    const { us, g } = guns(s);
    const seats = us.map((u) => ({ ...u.pos }));
    const back = (u: Unit, i: number, m: number): void => { const h = Math.atan2(seats[i].z - at(f, 110).z, seats[i].x - at(f, 110).x); u.pos = { x: seats[i].x + Math.cos(h) * m, z: seats[i].z + Math.sin(h) * m }; };
    us.forEach((u, i) => back(u, i, 700));
    run(FIRE.prepMaxS + 20);
    expect(live('preparation')).toBeUndefined();
    expect(preparationOf(w, s.id)).toBe('firing'); // (longer than the old limit: a gun on its way is waited for)
    // (an enemy in its range on the way does not stop it)
    const h = Math.atan2(us[0].pos.z - at(f, 110).z, us[0].pos.x - at(f, 110).x);
    const foe = put('infantry', 0, 0, 1);
    foe.pos = { x: us[0].pos.x + Math.cos(h) * 200, z: us[0].pos.z + Math.sin(h) * 200 };
    put('infantry', 0).pos = { x: foe.pos.x + 30, z: foe.pos.z };
    run(2);
    expect(proposeGun(w, us[0])).toMatchObject({ by: 'groupFires.awaited', kind: 'place', targetId: null });
    foe.hp = 0;
    // (a gun built since holds nobody up; one of four in reach is not a battery)
    const late = put('howitzer', -110);
    back(late, 0, 900);
    g.members.push(late.id);
    us[0].pos = { ...(proposeGun(w, us[0])?.to ?? us[0].pos) };
    run(3);
    expect(preparationOf(w, s.id)).toBe('firing');
    // (the others on their way: when half the battery has the objective within reach it opens)
    us.slice(1, 3).forEach((u) => { u.pos = { ...(proposeGun(w, u)?.to ?? u.pos) }; });
    run(12);
    expect(live('preparation')!.fired).toBeGreaterThan(0);
    expect(preparationOf(w, s.id)).toBe('over'); // it has opened: go
  });
  it('the go does not wait for guns that have given up: lost, or without rounds', () => {
    FIRE_AB.awaitGuns = true;
    const near = w.frontInfo[0].enemyDist[0];
    onTestFinished(() => { w.frontInfo[0].enemyDist[0] = near; });
    w.frontInfo[0].enemyDist[0] = 400;
    enemies();
    const s = attack();
    s.state = 'ready';
    const { us } = guns(s);
    const h = Math.atan2(us[0].pos.z - at(f, 110).z, us[0].pos.x - at(f, 110).x);
    us.forEach((u) => { u.pos = { x: u.pos.x + Math.cos(h) * 700, z: u.pos.z + Math.sin(h) * 700 }; });
    run(3);
    expect(preparationOf(w, s.id)).toBe('firing');
    us.slice(0, 2).forEach((u) => { u.hp = 0; });
    us.slice(2).forEach((u) => { u.ammo = 0; });
    run(3);
    expect(preparationOf(w, s.id)).toBe('over');
  });
  it('a place nobody is known to hold waits for no gun; nor does one out of range of the post', () => {
    const s = attack();
    s.state = 'ready';
    const { us } = guns(s);
    us.forEach((u) => { u.pos = { ...at(f, -400, u.pos.z - at(f, 0).z) }; });
    run(3);
    expect(preparationOf(w, s.id)).toBe('over');
    enemies();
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
