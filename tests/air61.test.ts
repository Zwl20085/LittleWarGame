import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { airSecond, airTick, inTheAir, observePlanes, planeFor, planesIn, planesOf, raidsShown, sendRaid, sendPlane, wingsOf, type Plane, type Wing } from '../src/sim/air';
import { dumpCap } from '../src/sim/convoy';
import { dumpAt, dumpsOf } from '../src/sim/supplyDumps';
import { hiddenPlace, raidRoute, raidTarget, strikeTarget, thinkAir } from '../src/sim/airPlan';
import { airfield } from '../src/sim/airfields';
import { AIR, AIRFIELD, type PlaneKind } from '../src/sim/airTable';
import { targetArmy } from '../src/sim/groups/groupProduction';
import { CommandBus, type Command, type CommandOutcome } from '../src/sim/commands';
import { placeSeen } from '../src/sim/fireMission';
import { shellable } from '../src/sim/observation';
import { createMatch, type Match } from '../src/sim/sim';
import { Ground } from '../src/sim/terrain';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';

const data = loadGameData();
let m: Match;
let field: V2;
/** On its way out: rolling to the runway, or in the air. */
const gone = (p: Plane): boolean => p.state === 'takeoff' || p.state === 'out';
/** On the ground again. */
const landed = (p: Plane): boolean => p.state === 'refit' || p.state === 'ready';

/** An empty war (nobody but who is put there), the clock past the unlock, and an open place far from both capitals. */
function empty(): Match {
  const x = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 5, difficulty: 'normal', playerSlot: 0, spectate: false });
  for (const u of x.world.aliveUnits) u.hp = 0;
  x.world.removeDead();
  x.world.tick = (AIR.rows.attack.unlockS + 1) * x.world.tickHz;
  for (const f of x.world.factions) { f.p = 5000; f.m = 5000; f.air = { auto: false, without: [] }; }
  return x;
}
const open = (x: Match): V2 => {
  const t = x.world.terrain;
  const a = x.world.hqPos(0);
  const b = x.world.hqPos(1);
  let best: V2 | null = null;
  let bd = Infinity;
  for (let i = 300; i < t.width - 300; i += 40) for (let j = 300; j < t.depth - 300; j += 40) {
    const p = { x: i, z: j };
    if (dist(p, a) < 600 || dist(p, b) < 600) continue;
    let ok = !t.buildings.some((q) => dist(q, p) < 60); // (a house hides who stands behind it)
    for (let k = -2; k <= 2 && ok; k++) for (let l = -2; l <= 2 && ok; l++) ok = t.groundAt(i + k * 30, j + l * 30) === Ground.Open && Math.abs(t.heightAt(i + k * 30, j + l * 30) - t.heightAt(i, j)) < 5;
    const d = Math.abs(dist(p, a) - dist(p, b));
    if (ok && d < bd) { bd = d; best = p; }
  }
  return best!;
};
const cmd = (x: Match, c: Command): CommandOutcome => {
  const bus = new CommandBus();
  let out: CommandOutcome | null = null;
  bus.onResult = (_e, o) => { out = o; };
  bus.issue(x, 0, c);
  bus.flush(x);
  return out!;
};
function fly(x: Match, seconds: number, until?: () => boolean): void {
  const w = x.world;
  for (let i = 0; i < seconds * w.tickHz; i++) {
    w.spatial.rebuild(w.aliveUnits);
    airTick(w);
    if (w.tick % 10 === 0) for (const f of [0, 1]) { w.visibleTo[f].clear(); observePlanes(w, f, w.visibleTo[f]); for (const id of always) if (w.unitAlive(id)) w.visibleTo[0].add(id); }
    if (w.tick % w.tickHz === 0) airSecond(w);
    w.tick++;
    if (until?.()) return;
  }
}
/** Enemies somebody on the ground sees all the time. */
let always: number[] = [];
/** A squadron of the first side, complete with `n` aircraft that stand ready. */
const wing = (x: Match, kind: PlaneKind, n: number = AIR.rows[kind].wing): Wing => {
  x.world.tick = Math.max(x.world.tick, (AIR.rows[kind].unlockS + 1) * x.world.tickHz);
  expect(cmd(x, { type: 'raiseWing', kind }).ok).toBe(true);
  const g = wingsOf(x.world, 0, kind).at(-1)!;
  (g as { size: number }).size = n;
  fly(x, AIR.rows[kind].refitS + n + 4, () => planesIn(x.world, g).length === n && planesIn(x.world, g).every((p) => p.state === 'ready'));
  expect(planesIn(x.world, g).map((p) => p.state)).toEqual(Array(n).fill('ready'));
  return g;
};
const ready = (x: Match, kind: 'recon' | 'attack'): Plane => planesIn(x.world, wing(x, kind, 1))[0];
const go = (x: Match, p: Plane | Wing, pos: V2 | null): CommandOutcome => cmd(x, { type: 'wingOrder', wingIds: [wingId(p)], ...(pos ? { order: 'go' as const, pos } : { order: 'resume' as const }) });
const wingId = (p: Plane | Wing): number => ('wing' in p ? p.wing : p.id);
const put = (x: Match, owner: number, id: string, at: V2, dx = 0, dz = 0): Unit => {
  const u = x.world.spawnUnit(owner, id, { x: at.x + dx, z: at.z + dz });
  u.ammo = 1;
  if (u.def.setupSeconds > 0) u.setup = 'set';
  return u;
};

describe('6.1 aircraft', () => {
  beforeAll(() => { m = empty(); field = open(m); });
  const fresh = (): Match => { always = []; return empty(); };

  it('are bought at a price, only after the unlock and up to their number', () => {
    const x = fresh();
    const f = x.world.factions[0];
    x.world.tick = 0;
    const raise = (kind: PlaneKind): CommandOutcome => cmd(x, { type: 'raiseWing', kind });
    expect(raise('recon')).toMatchObject({ ok: false, reason: 'LOCKED' });
    x.world.tick = (AIR.rows.recon.unlockS + 1) * x.world.tickHz;
    expect(raise('attack')).toMatchObject({ ok: false, reason: 'LOCKED' }); // (one to look with comes first)
    x.world.tick = (AIR.rows.attack.unlockS + 1) * x.world.tickHz;
    expect(raise('recon').ok).toBe(true);
    expect(f.m).toBeCloseTo(5000 - AIR.rows.recon.buyM, 6);
    for (let n = 1; n < AIRFIELD.capitalStands; n++) { f.m = 5000; expect(raise('recon').ok).toBe(true); }
    expect(raise('recon')).toMatchObject({ ok: false, reason: 'NO_STANDS' });
    x.world.wings.pop();
    expect(raise('attack')).toMatchObject({ ok: false, reason: 'NO_STANDS' }); // (there must be stands for all of it)
    x.world.wings.length = 0;
    f.m = 0;
    expect(raise('attack')).toMatchObject({ ok: false, reason: 'INSUFFICIENT_M' });
    f.m = 5000;
    expect(raise('recon').ok).toBe(true);
    const g = wingsOf(x.world, 0, 'recon')[0];
    expect(go(x, g, { x: -5, z: 9 })).toMatchObject({ ok: false, reason: 'OUT_OF_BOUNDS' });
    x.world.wings.length = 0;
    expect(go(x, g, field)).toMatchObject({ ok: false, reason: 'NO_PLANE' });
  });

  it('a squadron is made complete one after the other, good again after a loss, and gone when it is given up', () => {
    const x = fresh();
    const w = x.world;
    const g = wing(x, 'attack');
    expect(w.factions[0].m).toBeCloseTo(5000 - 4 * AIR.rows.attack.buyM, 6);
    w.factions[0].m = 0;
    planesIn(w, g)[2].hp = 0;
    fly(x, 1.1);
    expect(planesIn(w, g).length).toBe(3);
    w.factions[0].m = 5000;
    fly(x, 1.1);
    expect(planesIn(w, g).length).toBe(4);
    sendPlane(x.world, planesIn(w, g)[0], field, null, true);
    fly(x, 15);
    expect(cmd(x, { type: 'wingOrder', wingIds: [g.id], order: 'disband' }).ok).toBe(true);
    fly(x, 1.1);
    expect(planesIn(w, g).map((p) => p.state)).toEqual(['home']);
    fly(x, 120, () => w.wings.length === 0);
    expect([w.wings.length, w.planes.length]).toEqual([0, 0]);
  });

  it('an order holds: the staff leaves the squadron alone, a sortie of the player is flown together, and it is the staff that sends it again when he hands it back', () => {
    const x = fresh();
    const w = x.world;
    const guns = [0, 1, 2, 3, 4].map((i) => put(x, 1, 'howitzer', field, i * 15, 0));
    const g = wing(x, 'attack');
    w.factions[0].m = 1e5;
    always = guns.map((u) => u.id);
    w.factions[0].air.auto = true;
    expect(cmd(x, { type: 'wingOrder', wingIds: [g.id], order: 'ground' }).ok).toBe(true);
    fly(x, 5);
    expect(planesIn(w, g).every((p) => p.state === 'ready')).toBe(true);
    const mine = { x: field.x + 120, z: field.z };
    expect(go(x, g, mine).ok).toBe(true);
    fly(x, 1.1);
    expect(planesIn(w, g).every((p) => gone(p) && p.ordered && dist(p.aim!, mine) < 60)).toBe(true);
    // (their aims lie side by side)
    expect(new Set(planesIn(w, g).map((p) => Math.round(p.aim!.x * 10) * 1e5 + Math.round(p.aim!.z * 10))).size).toBe(4);
    expect(g.order).toBeNull();
    expect(cmd(x, { type: 'wingOrder', wingIds: [g.id], order: 'target', targetId: guns[4].id }).ok).toBe(true);
    fly(x, 1.1);
    expect(planesIn(w, g).every((p) => p.targetId === guns[4].id)).toBe(true);
    fly(x, 60, () => planesIn(w, g).every((p) => p.state === 'out'));
    expect(cmd(x, { type: 'wingOrder', wingIds: [g.id], order: 'home' }).ok).toBe(true);
    expect(planesIn(w, g).every((p) => p.state === 'home' && p.bombs === AIR.bombs)).toBe(true);
    let sent = false;
    fly(x, 300, () => (sent = planesIn(w, g).some((p) => gone(p) && !p.ordered)));
    expect(sent).toBe(true);
  });

  it('whom he has named is bombed where he was last seen, by the whole squadron once all of it is ready, on his word till it is down', () => {
    const x = fresh();
    const w = x.world;
    const foe = put(x, 1, 'infantry', field);
    const g = wing(x, 'attack');
    planesIn(w, g).forEach((p, i) => { p.state = 'refit'; p.paid = true; p.left = [2, 2, 5, 9][i]; });
    expect(cmd(x, { type: 'wingOrder', wingIds: [g.id], order: 'target', targetId: foe.id }).ok).toBe(true);
    fly(x, 6);
    expect(planesIn(w, g).some(gone)).toBe(false);
    expect(g.order).not.toBeNull();
    fly(x, 5);
    expect(planesIn(w, g).map((p) => [gone(p), p.ordered])).toEqual(Array(4).fill([true, true]));
    fly(x, 100, () => foe.hp < foe.def.maxHp);
    expect(foe.hp).toBeLessThan(foe.def.maxHp);
  });

  it('called home, it is his until all of it is down; given up, the staff raises none of its kind till he does or lets it', () => {
    const x = fresh();
    const w = x.world;
    const f = w.factions[0];
    const g = wing(x, 'attack');
    f.air.auto = true;
    f.p = f.m = 1e5;
    sendPlane(x.world, planesIn(w, g)[0], field, null, true);
    fly(x, 5);
    expect(cmd(x, { type: 'wingOrder', wingIds: [g.id], order: 'home' }).ok).toBe(true);
    fly(x, 1.1);
    expect([g.order, planesIn(w, g).filter((p) => p.state === 'ready').length]).toEqual([{ kind: 'home' }, 3]);
    fly(x, 60, () => g.order === null);
    expect(g.order).toBeNull();
    expect(cmd(x, { type: 'wingOrder', wingIds: [g.id], order: 'disband' }).ok).toBe(true);
    fly(x, 30);
    expect(wingsOf(w, 0, 'attack').length).toBe(0);
    expect(cmd(x, { type: 'raiseWing', kind: 'attack' }).ok).toBe(true);
    expect(f.air.without).toEqual([]);
  });

  it('bombers wait until there are enough of them, and one that is too near a new place does not drop beside it', () => {
    const x = fresh();
    const w = x.world;
    w.tick = (AIR.rows.bomber.unlockS + 1) * w.tickHz;
    w.factions[0].m = AIR.rows.bomber.buyM;
    expect(cmd(x, { type: 'raiseWing', kind: 'bomber' }).ok).toBe(true);
    const g = wingsOf(w, 0, 'bomber')[0];
    expect(go(x, g, field).ok).toBe(true);
    fly(x, 100);
    expect([planesIn(w, g).map((p) => p.state), g.order?.kind]).toEqual([['ready'], 'place']);
    w.factions[0].m = 5000;
    fly(x, 100, () => g.order === null);
    expect(planesIn(w, g).every(gone)).toBe(true);
    const lead = planesIn(w, g)[0];
    fly(x, 80, () => lead.raid!.formed);
    const beside = { x: lead.x - Math.sin(lead.heading) * 100, z: lead.z + Math.cos(lead.heading) * 100 };
    g.order = { kind: 'place', at: beside };
    fly(x, 4);
    expect([w.bombs.length, g.order, lead.raid!.stops[0]]).toEqual([0, { kind: 'place', at: beside }, field]);
  });

  it('a recon aircraft shows its side what stands under it, and the guns may fire at it, as long as it is there', () => {
    const x = fresh();
    const w = x.world;
    const foe = put(x, 1, 'howitzer', field);
    foe.setup = 'packed';
    const p = ready(x, 'recon');
    expect(shellable(w, 0, foe)).toBe(false);
    expect(placeSeen(w, 0, field)).toBe(false);
    expect(go(x, p, field).ok).toBe(true);
    fly(x, 90, () => p.state === 'over');
    expect(p.state).toBe('over');
    fly(x, 1);
    expect(shellable(w, 0, foe)).toBe(true);
    expect(placeSeen(w, 0, field)).toBe(true);
    expect(w.visibleTo[1].size).toBe(0);
    // it circles its place, and goes home when the fuel is just enough for that
    let far = 0;
    fly(x, 200, () => { if (p.state === 'over') far = Math.max(far, dist(p, field)); return p.state === 'home'; });
    expect(far).toBeLessThan(AIR.orbitM * 1.6);
    go(x, p, null);
    fly(x, 120, () => p.state === 'refit');
    expect(p.state).toBe('refit');
    expect(p.left).toBeLessThanOrEqual(AIR.rows.recon.refitS);
    expect(dist(p, airfield(w, p))).toBeLessThan(90);
    expect(p.y).toBeCloseTo(w.terrain.heightAt(p.x, p.z), 3);
    expect(placeSeen(w, 0, field)).toBe(false);
  });

  it('a strike destroys what it finds at its aim, and the refit is paid', () => {
    const x = fresh();
    const w = x.world;
    const guns = [put(x, 1, 'howitzer', field), put(x, 1, 'howitzer', field, 9, 4)];
    const p = ready(x, 'attack');
    expect(strikeTarget(w, w.factions[0], p)).toBeNull(); // (nobody has seen them yet)
    always = guns.map((g) => g.id);
    fly(x, 1);
    const t = strikeTarget(w, w.factions[0], p)!;
    expect(always).toContain(t.id);
    sendPlane(x.world, p, t.pos, t.id, false);
    const before = guns.reduce((n, g) => n + g.hp, 0);
    fly(x, 100, () => p.state === 'refit' && p.paid);
    expect(guns.reduce((n, g) => n + Math.max(0, g.hp), 0)).toBeLessThan(before * 0.6);
    expect(w.factions[0].m).toBeCloseTo(5000 - AIR.rows.attack.buyM - AIR.rows.attack.refitM, 6);
    expect(p.bombs).toBe(0);
  });

  it('goes for a lone missile truck before a battery of guns, once it is seen', () => {
    const x = fresh();
    const w = x.world;
    const guns = [put(x, 1, 'howitzer', field), put(x, 1, 'howitzer', field, 9, 4), put(x, 1, 'howitzer', field, -9, 4)];
    const truck = put(x, 1, 'tactical_launcher', field, 220, 0);
    const p = ready(x, 'attack');
    always = guns.map((g) => g.id);
    fly(x, 1);
    expect(always).toContain((strikeTarget(w, w.factions[0], p) as { id: number }).id);
    always.push(truck.id);
    fly(x, 1);
    expect(strikeTarget(w, w.factions[0], p)).toBe(truck);
    // (nor does it bomb the squad beside the truck, where more stands within the circle)
    always.push(put(x, 1, 'infantry', field, 220, 26).id, put(x, 1, 'infantry', field, 220, 50).id);
    fly(x, 1);
    expect(strikeTarget(w, w.factions[0], p)).toBe(truck);
  });

  it('goes for a forward dump of his that is seen, and blows it up', () => {
    const x = fresh();
    const w = x.world;
    const p = ready(x, 'attack');
    const d = dumpAt(w, 1, 'lab', field, 1);
    d.stock = dumpCap(w, 1);
    expect(strikeTarget(w, w.factions[0], p)).toBeNull();
    // (a squad that sees it, on whichever side the ground does not hide it)
    for (let k = 0; k < 16 && !placeSeen(w, 0, field); k++) {
      for (const u of w.unitsOf(0)) u.hp = 0;
      put(x, 0, 'infantry', field, Math.cos(k * 0.393) * 84, Math.sin(k * 0.393) * 84);
      w.spatial.rebuild(w.aliveUnits);
    }
    expect(placeSeen(w, 0, field)).toBe(true);
    expect(strikeTarget(w, w.factions[0], p)).toMatchObject({ what: 'dump', id: d.id });
    w.factions[0].air.auto = true;
    thinkAir(w, w.factions[0]);
    expect([p.state, p.goal]).toEqual(['takeoff', { what: 'dump', id: d.id }]);
    fly(x, 100, () => p.state === 'refit');
    expect(dumpsOf(w)).toEqual([]);
  });

  it('finds a dump that nobody on the ground sees any more; turns back from one that is empty, or whose side is spared by now; one aircraft goes for it, not two', () => {
    for (const how of ['unseen', 'empty', 'spared'] as const) {
      const x = fresh();
      const w = x.world;
      const [p, q] = planesIn(w, wing(x, 'attack', 2));
      const d = dumpAt(w, 1, 'lab', field, 1);
      d.stock = dumpCap(w, 1);
      for (let k = 0; k < 16 && !placeSeen(w, 0, field); k++) {
        for (const u of w.unitsOf(0)) u.hp = 0;
        put(x, 0, 'infantry', field, Math.cos(k * 0.393) * 84, Math.sin(k * 0.393) * 84);
        w.spatial.rebuild(w.aliveUnits);
      }
      w.factions[0].air.auto = true;
      thinkAir(w, w.factions[0]);
      expect([p, q].map((a) => a.state).sort(), how).toEqual(['ready', 'takeoff']);
      w.factions[0].air.auto = false;
      if (how === 'unseen') for (const u of w.unitsOf(0)) u.hp = 0;
      else if (how === 'empty') d.stock = 0;
      else w.hostile[0][1] = w.hostile[1][0] = false;
      const up = gone(p) ? p : q;
      fly(x, 130, () => up.state === 'refit' || up.state === 'home');
      fly(x, 4);
      expect([gone(up), up.bombs, dumpsOf(w).length], how).toEqual(how === 'unseen' ? [false, 0, 0] : [false, AIR.bombs, 1]);
    }
  }, 60_000);

  it('takes its bombs home when the enemy is gone or our own men are beside him, also at the place the player named', () => {
    const x = fresh();
    const w = x.world;
    const foe = put(x, 1, 'medium_tank', field);
    const p = ready(x, 'attack');
    foe.pos.x += 500; // (he has driven on, and nobody sees him)
    sendPlane(x.world, p, field, foe.id, false);
    let nearest = Infinity;
    fly(x, 60, () => { nearest = Math.min(nearest, dist(p, field)); return p.state === 'home'; });
    expect(p.bombs).toBe(AIR.bombs);
    expect(nearest).toBeLessThan(120); // (it had a look first)
    foe.pos.x -= 500;
    fly(x, 200, () => p.state === 'ready');
    always = [foe.id];
    put(x, 0, 'infantry', field, 30, 0);
    fly(x, 1);
    expect(strikeTarget(w, w.factions[0], p)).toBeNull();
    sendPlane(x.world, p, field, foe.id, false);
    fly(x, 60, () => p.state === 'home');
    expect(p.bombs).toBe(AIR.bombs);
    expect(foe.hp).toBe(foe.def.maxHp);
    fly(x, 200, () => p.state === 'ready');
    always = [];
    expect(go(x, p, field).ok).toBe(true);
    fly(x, 80, () => p.state === 'home');
    expect(p.bombs).toBe(AIR.bombs);
    expect(w.log.some((l) => l.key === 'log.bombsHeld' && l.faction === 0)).toBe(true);
    for (const u of w.aliveUnits) if (u.owner === 0) u.hp = 0;
    fly(x, 200, () => p.state === 'ready');
    expect(go(x, p, field).ok).toBe(true);
    fly(x, 80, () => w.bombs.length > 0);
    // (shot down now, its bombs still fall)
    p.hp = 0;
    w.factions[0].m = 0; // (or another is made for it)
    fly(x, 3);
    expect(w.planes.length).toBe(0);
    expect(w.bombs.length).toBe(0);
    expect(foe.hp).toBeLessThan(foe.def.maxHp);
  });

  it('looks for whom nobody sees any more where he was seen last: bombs him if he is still there, else another near by', () => {
    for (const how of ['there', 'other', 'friends'] as const) {
      const x = fresh();
      const w = x.world;
      w.factions[0].air.auto = true; // (it is the staff's to choose)
      const foe = put(x, 1, 'howitzer', field);
      for (let i = 1; i < 4; i++) put(x, 1, 'howitzer', field, i * 12, 0);
      const p = ready(x, 'attack');
      if (how !== 'there') for (const u of w.unitsOf(1)) u.pos.z += 125; // (they have moved: outside the reach of the aim)
      if (how === 'friends') { put(x, 0, 'infantry', field, 0, -20); put(x, 1, 'medium_tank', field, 0, -20); }
      sendPlane(w, p, field, foe.id, false);
      fly(x, 120, () => w.bombs.length > 0); // (time to come round once more)
      expect(w.bombs.length, how).toBe(AIR.bombs);
      expect(Math.min(...w.bombs.map((b) => Math.min(...w.unitsOf(1).filter((u) => u.def.id === 'howitzer').map((u) => dist(b, u.pos))))), how).toBeLessThan(30);
    }
  }, 60_000);

  it('an attacker comes over a place however near it lies and whichever way it takes off', () => {
    const x = fresh();
    const w = x.world;
    const p = ready(x, 'attack');
    const b = { x: p.x, z: p.z };
    const never: string[] = [];
    for (const d of [300, 400, 500, 600, 800]) for (let a = 0; a < 360; a += 20) {
      const at = { x: b.x + Math.cos((a * Math.PI) / 180) * d, z: b.z + Math.sin((a * Math.PI) / 180) * d };
      if (!w.terrain.inBounds(at.x, at.z)) continue;
      Object.assign(p, { state: 'ready', x: b.x, z: b.z, bombs: AIR.bombs, hp: 1e6, slot: 0 });
      w.bombs.length = 0;
      sendPlane(w, p, at, null, true);
      const t0 = w.time;
      fly(x, 110, () => w.bombs.length > 0);
      if (w.bombs.length === 0) never.push(`${d} m, ${a} deg`);
      expect(w.time - t0).toBeGreaterThan(5);
    }
    expect(never).toEqual([]);
  }, 60_000);

  it('finds a target under trees, and does not fly on to one that is known to be down', () => {
    const x = fresh();
    const w = x.world;
    const t = w.terrain;
    let wood: V2 | null = null;
    for (let i = 400; i < t.width - 400 && !wood; i += 30) for (let j = 400; j < t.depth - 400 && !wood; j += 30) if (dist({ x: i, z: j }, w.hqPos(0)) < 1500 && dist({ x: i, z: j }, w.hqPos(0)) > 700 && [[0, 0], [20, 0], [-20, 0], [0, 20], [0, -20]].every(([a, b]) => t.groundAt(i + a, j + b) === Ground.Forest)) wood = { x: i, z: j };
    const foe = put(x, 1, 'howitzer', wood!);
    const p = ready(x, 'attack');
    sendPlane(w, p, wood!, foe.id, false);
    fly(x, 120, () => w.bombs.length > 0 || p.state === 'home');
    expect(w.bombs.length).toBe(AIR.bombs);
    fly(x, 200, () => p.state === 'ready');
    const other = put(x, 1, 'howitzer', field);
    sendPlane(w, p, field, other.id, false);
    fly(x, 60, () => p.state === 'out');
    other.hp = 0;
    w.removeDead();
    fly(x, 1);
    expect([p.state, p.bombs]).toEqual(['home', AIR.bombs]);
  }, 60_000);

  it('takes no other target when the player keeps the staff out of it, has an order for the squadron, or when it is badly hit', () => {
    for (const how of ['free', 'off', 'order', 'hurt'] as const) {
      const x = fresh();
      const w = x.world;
      const g = wing(x, 'attack', 1);
      const p = planesIn(w, g)[0];
      const foe = put(x, 1, 'howitzer', field);
      for (let i = 0; i < 4; i++) always.push(put(x, 1, 'howitzer', field, i * 12, 250).id);
      sendPlane(w, p, field, foe.id, false);
      Object.assign(p, { state: 'out', x: field.x - 900, z: field.z, y: w.terrain.heightAt(field.x, field.z) + 60, heading: 0, left: 200 });
      fly(x, 1);
      foe.hp = 0;
      w.removeDead();
      w.factions[0].air = { auto: how !== 'off', without: ['recon', 'fighter', 'attack', 'bomber'] };
      if (how === 'order') g.order = { kind: 'place', at: { x: field.x, z: field.z + 900 } };
      if (how === 'hurt') p.hp = AIR.rows.attack.hp * 0.5;
      const seen: string[] = [];
      for (let i = 0; i < 12; i++) { w.tick++; airTick(w); seen.push(p.state); }
      expect(seen.at(-1), how).toBe(how === 'free' ? 'out' : 'home');
      always = [];
    }
  }, 60_000);

  it("the player's strike comes before the staff's: one on its way turns to it, else the next to be ready goes", () => {
    const x = fresh();
    const w = x.world;
    const f = w.factions[0];
    const guns = [0, 1, 2, 3].map((i) => put(x, 1, 'howitzer', field, i * 15, 0));
    const p = ready(x, 'attack');
    f.p = f.m = f.incomeP = f.incomeM = 100000;
    f.air = { auto: true, without: [] };
    always = guns.map((g) => g.id);
    fly(x, 30, () => p.state === 'out');
    expect([p.state, p.ordered]).toEqual(['out', false]);
    const mine = { x: field.x + 200, z: field.z };
    expect(go(x, p, mine).ok).toBe(true);
    fly(x, 1.1);
    expect(p).toMatchObject({ state: 'out', ordered: true, aim: mine });
    fly(x, 60, () => p.state === 'home');
    const g = wingsOf(w, 0, 'attack')[0];
    expect(g.order).toBeNull();
    expect(go(x, p, field).ok).toBe(true);
    fly(x, 1.1);
    expect(g.order).toEqual({ kind: 'place', at: field }); // (it waits till the squadron is ready)
    fly(x, 300, () => gone(p));
    expect([p.ordered, p.aim, g.order]).toEqual([true, field, null]);
  });

  it('there are anti-aircraft guns from the first enemy aircraft on, and one brings an attacker down or home hurt', () => {
    const x = fresh();
    const w = x.world;
    const f = w.factions[1];
    expect(targetArmy(w, f).get('aa_gun')).toBeUndefined();
    const guns = [-1, 0, 1].map((i) => put(x, 1, 'aa_gun', field, i * 30, 60));
    for (const g of guns) g.setup = 'set';
    const p = ready(x, 'attack');
    go(x, p, field);
    fly(x, 1.1);
    fly(x, 120, () => !gone(p));
    expect(p.hp).toBeLessThan(AIR.rows.attack.hp * 0.8);
    expect(guns[0].ammo).toBeLessThan(1);
    expect(f.airMet).toBe(true);
    expect(targetArmy(w, f).get('aa_gun')).toBeGreaterThan(0);
    expect(w.factions[0].airMet).toBeFalsy();
  });

  it('the staff has its first aircraft when their time comes, on the income of a war, and what it saved goes back when he takes them over', () => {
    const x = fresh();
    const w = x.world;
    const f = w.factions[0];
    f.air.auto = true;
    w.tick = (AIR.rows.recon.unlockS - AIR.plan.saveS) * w.tickHz;
    f.p = f.m = 0;
    f.incomeP = f.incomeM = 1200;
    const at: Record<string, number> = {};
    for (let s = 0; s < 900 && Object.keys(at).length < 3; s++) {
      f.p += f.incomeP / 60; f.m += f.incomeM / 60;
      f.p = Math.min(f.p, 100); f.m = Math.min(f.m, 100); // (the army spends the rest)
      w.tick += w.tickHz;
      airSecond(w);
      for (const p of w.planes) if (p.owner === 0) at[p.kind] ??= w.time;
    }
    expect(at.recon).toBeLessThan(AIR.rows.recon.unlockS + 60);
    expect(at.fighter).toBeLessThan(AIR.rows.fighter.unlockS + 60);
    expect(at.attack).toBeLessThan(AIR.rows.attack.unlockS + 260); // (a squadron of fighters comes first)
    f.airFund.m = 80;
    f.m = 0;
    f.air.auto = false;
    airSecond(w);
    expect([f.airFund.m, f.m]).toEqual([0, 80]);
  });

  it('the bombers are bought as a wing, go together over two or three towns of his, warn him, and spare a town our own stand in', () => {
    const x = fresh();
    const w = x.world;
    const f = w.factions[0];
    w.tick = (AIR.rows.bomber.unlockS + 1) * w.tickHz;
    const his = w.places.filter((p) => p.kind !== 'capital' && dist(p.pos, w.hqPos(0)) < dist(p.pos, w.hqPos(1)) + 500);
    for (const p of w.places) if (p.objIdx >= 0) w.objectives[p.objIdx].owner = his.includes(p) ? 1 : 0;
    const g = wing(x, 'bomber');
    const ps = planesOf(w, 0, 'bomber');
    expect(ps.length).toBe(AIR.rows.bomber.wing);
    const stops = raidTarget(w, f, ps.length)!;
    expect(stops.length).toBeGreaterThanOrEqual(2);
    const men = stops.map((s) => put(x, 1, 'infantry', s, 10, 0));
    const ours = put(x, 0, 'infantry', stops[1], -15, 0);
    const hp0 = [...men, ours].map((u) => u.hp);
    expect(go(x, g, stops[0]).ok).toBe(true);
    const fell: V2[] = [];
    const seen = new Set<unknown>();
    fly(x, 1.1);
    fly(x, 420, () => { for (const b of w.bombs) if (!seen.has(b)) { seen.add(b); fell.push(b); } return ps.every(landed); });
    expect(ps.every((p) => landed(p) && p.raid === null)).toBe(true);
    const at = (s: V2): number => fell.filter((b) => dist(b, s) < 200).length;
    expect(at(stops[0])).toBeGreaterThanOrEqual(20);
    expect(fell.every((b) => dist(b, ours.pos) > AIR.safeM - 20)).toBe(true);
    expect(men[0].hp).toBeLessThan(hp0[0]);
    if (stops[2]) expect(at(stops[2])).toBeGreaterThanOrEqual(15);
    expect(w.log.some((l) => l.key === 'log.raidInbound' && l.faction === 1)).toBe(true);
    // off the towns no bomb falls
    expect(fell.every((b) => stops.some((s) => dist(s, b) < 260))).toBe(true);
  }, 60_000);

  it('a recon squadron goes back to his place after every refit, until he hands it back; bombers on their way turn to another town', () => {
    const x = fresh();
    const w = x.world;
    const p = ready(x, 'recon');
    expect(go(x, p, field).ok).toBe(true);
    airSecond(w);
    expect([p.state, p.ordered]).toEqual(['takeoff', true]);
    p.state = 'refit'; p.left = 1; p.paid = true;
    airSecond(w);
    expect([p.state, p.aim]).toEqual(['takeoff', field]);
    go(x, p, null);
    p.state = 'refit'; p.left = 1; p.paid = true;
    airSecond(w);
    expect(p.state).toBe('ready');
    for (const q of w.places) if (q.objIdx >= 0) w.objectives[q.objIdx].owner = 1;
    const g = wing(x, 'bomber');
    const far = w.places.filter((q) => q.capitalOf < 0 && dist(q.pos, w.cityOf(0).exit) > 900);
    go(x, g, far[0].pos);
    fly(x, 5);
    expect(planesIn(w, g).every((q) => dist(q.raid!.stops[0], far[0].pos) < 1)).toBe(true);
    const sides = planesIn(w, g).map((q) => q.raid!.side);
    go(x, g, far[1].pos);
    airSecond(w);
    expect(planesIn(w, g).every((q) => dist(q.raid!.stops[0], far[1].pos) < 1)).toBe(true);
    expect(planesIn(w, g).map((q) => q.raid!.side)).toEqual(sides);
  });

  it('a raid under way passes over a town that is ours by now, and the enemy is shown only his own towns of it', () => {
    const x = fresh();
    const w = x.world;
    w.tick = (AIR.rows.bomber.unlockS + 1) * w.tickHz;
    for (const p of w.places) if (p.objIdx >= 0) w.objectives[p.objIdx].owner = 1;
    const g = wing(x, 'bomber');
    const ps = planesOf(w, 0, 'bomber');
    const from = airfield(w, ps[0]);
    const near = w.places.filter((p) => p.objIdx >= 0 && dist(p.pos, from) > 1200).sort((a, b) => dist(a.pos, from) - dist(b.pos, from))[0];
    const stops = raidRoute(w, w.factions[0], near.pos, from);
    expect(stops.length).toBeGreaterThanOrEqual(2);
    expect(go(x, g, { ...airfield(w, ps[0]) })).toMatchObject({ ok: false, reason: 'TOO_CLOSE' });
    sendRaid(w, ps, stops, true);
    expect(raidsShown(w, 1)).toEqual([]); // (nobody has seen them yet)
    fly(x, 40, () => ps.some((p) => p.state === 'out') && w.wings.find((q) => q.id === g.id)!.warned.length > 0);
    const first = w.places.find((p) => dist(p.pos, stops[0]) < 5)!;
    w.objectives[first.objIdx].owner = 0;
    const seen = planeFor(w, 1, ps[0]).raid!.stops;
    expect(seen.length).toBe(stops.length - 1);
    expect(raidsShown(w, 1)[0]?.stops.length ?? 0).toBe(stops.length - 1);
    expect(raidsShown(w, 0)[0].stops.length).toBe(stops.length);
    const fell: V2[] = [];
    fly(x, 420, () => { for (const b of w.bombs) if (!fell.includes(b)) fell.push(b); return ps.every(landed); });
    expect(fell.length).toBeGreaterThan(20);
    expect(fell.every((b) => dist(b, stops[0]) > 130)).toBe(true);
  }, 60_000);

  it('a gun on the ground fires at one aircraft of a formation at a time', () => {
    const x = fresh();
    const w = x.world;
    w.tick = (AIR.rows.bomber.unlockS + 1) * w.tickHz;
    wing(x, 'bomber');
    const ps = planesOf(w, 0, 'bomber');
    put(x, 1, 'aa_gun', field);
    w.spatial.rebuild(w.aliveUnits);
    for (const p of ps) { p.state = 'out'; p.x = field.x + 20; p.z = field.z; p.y = 200; }
    airSecond(w);
    expect(ps.filter((p) => p.hp < AIR.rows.bomber.hp).length).toBe(1);
  });

  it('is shot at from the ground, and lost for good', () => {
    const x = fresh();
    const w = x.world;
    const p = ready(x, 'recon');
    for (let i = 0; i < 6; i++) put(x, 1, 'mg', field, (i - 3) * 12, 0);
    go(x, p, field);
    fly(x, 90, () => p.state === 'over');
    const hp = p.hp;
    fly(x, 5);
    expect(p.hp).toBeLessThan(hp);
    p.hp = 0.5;
    w.factions[0].m = 0;
    fly(x, 40, () => w.planes.length === 0);
    expect(w.planes.length).toBe(0);
    expect(w.log.some((l) => l.key === 'log.planeLost' && l.faction === 0)).toBe(true);
    expect(w.log.some((l) => l.key === 'log.planeDowned' && l.faction === 1)).toBe(true);
  });

  it('the staff buys, looks where the most is hidden and strikes by itself; off, it does nothing', () => {
    const x = fresh();
    const w = x.world;
    const f = w.factions[0];
    for (let i = 0; i < 4; i++) put(x, 1, 'howitzer', field, i * 15, 0);
    put(x, 1, 'infantry', field, 0, 500);
    fly(x, 5);
    expect(planesOf(w, 0).length).toBe(0);
    expect(dist(hiddenPlace(w, f)!, field)).toBeLessThan(60);
    f.incomeP = f.incomeM = 100000;
    f.air = { auto: true, without: [] };
    const kinds = new Set<string>();
    fly(x, 200, () => { for (const p of w.planes) if (inTheAir(p)) kinds.add(p.kind); return kinds.size === 2; });
    expect([...kinds].sort()).toEqual(['attack', 'recon']);
  });
});
