import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { airSecond, airTick, airfield, inTheAir, observePlanes, planeFor, planesOf, raidsShown, sendRaid, sendPlane, type Plane } from '../src/sim/air';
import { dumpCap } from '../src/sim/convoy';
import { dumpAt, dumpsOf } from '../src/sim/supplyDumps';
import { hiddenPlace, raidTarget, strikeTarget, thinkAir } from '../src/sim/airPlan';
import { AIR } from '../src/sim/airTable';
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

/** An empty war (nobody but who is put there), the clock past the unlock, and an open place far from both capitals. */
function empty(): Match {
  const x = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 5, difficulty: 'normal', playerSlot: 0, spectate: false });
  for (const u of x.world.aliveUnits) u.hp = 0;
  x.world.removeDead();
  x.world.tick = (AIR.rows.attack.unlockS + 1) * x.world.tickHz;
  for (const f of x.world.factions) { f.p = 5000; f.m = 5000; f.air = { auto: false, recon: null, strike: null, raid: null }; }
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
const ready = (x: Match, kind: 'recon' | 'attack'): Plane => {
  expect(cmd(x, { type: 'buyPlane', kind }).ok).toBe(true);
  const p = planesOf(x.world, 0, kind).at(-1)!;
  fly(x, AIR.rows[kind].refitS + 2, () => p.state === 'ready');
  expect(p.state).toBe('ready');
  return p;
};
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
    expect(cmd(x, { type: 'buyPlane', kind: 'recon' })).toMatchObject({ ok: false, reason: 'LOCKED' });
    x.world.tick = (AIR.rows.recon.unlockS + 1) * x.world.tickHz;
    expect(cmd(x, { type: 'buyPlane', kind: 'attack' })).toMatchObject({ ok: false, reason: 'LOCKED' }); // (one to look with comes first)
    x.world.tick = (AIR.rows.attack.unlockS + 1) * x.world.tickHz;
    expect(cmd(x, { type: 'buyPlane', kind: 'recon' }).ok).toBe(true);
    expect(f.m).toBeCloseTo(5000 - AIR.rows.recon.buyM, 6);
    for (let n = 1; n < AIR.rows.recon.most; n++) expect(cmd(x, { type: 'buyPlane', kind: 'recon' }).ok).toBe(true);
    expect(cmd(x, { type: 'buyPlane', kind: 'recon' })).toMatchObject({ ok: false, reason: 'MAX_LEVEL' });
    f.m = 0;
    expect(cmd(x, { type: 'buyPlane', kind: 'attack' })).toMatchObject({ ok: false, reason: 'INSUFFICIENT_M' });
    expect(cmd(x, { type: 'flyStrike', at: field })).toMatchObject({ ok: false, reason: 'NO_PLANE' });
    expect(cmd(x, { type: 'flyRecon', at: { x: -5, z: 9 } })).toMatchObject({ ok: false, reason: 'OUT_OF_BOUNDS' });
  });

  it('a recon aircraft shows its side what stands under it, and the guns may fire at it, as long as it is there', () => {
    const x = fresh();
    const w = x.world;
    const foe = put(x, 1, 'howitzer', field);
    foe.setup = 'packed';
    const p = ready(x, 'recon');
    expect(shellable(w, 0, foe)).toBe(false);
    expect(placeSeen(w, 0, field)).toBe(false);
    expect(cmd(x, { type: 'flyRecon', at: field }).ok).toBe(true);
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
    x.world.factions[0].air.recon = null;
    fly(x, 120, () => p.state === 'refit');
    expect(p.state).toBe('refit');
    expect(p.left).toBeLessThanOrEqual(AIR.rows.recon.refitS);
    expect(dist(p, airfield(w, { id: 0, owner: 0, ship: null }))).toBeLessThan(1);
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
    sendPlane(p, t.pos, t.id, false);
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
    expect(strikeTarget(w, w.factions[0], p)).toBe(d);
    w.factions[0].air.auto = true;
    thinkAir(w, w.factions[0]);
    expect([p.state, p.dump]).toEqual(['out', d.id]);
    fly(x, 100, () => p.state === 'refit');
    expect(dumpsOf(w)).toEqual([]);
  });

  it('turns back from a dump that nobody sees any more, that is empty, or whose side is spared by now; one aircraft goes for it, not two', () => {
    for (const how of ['unseen', 'empty', 'spared'] as const) {
      const x = fresh();
      const w = x.world;
      const [p, q] = [ready(x, 'attack'), ready(x, 'attack')];
      const d = dumpAt(w, 1, 'lab', field, 1);
      d.stock = dumpCap(w, 1);
      for (let k = 0; k < 16 && !placeSeen(w, 0, field); k++) {
        for (const u of w.unitsOf(0)) u.hp = 0;
        put(x, 0, 'infantry', field, Math.cos(k * 0.393) * 84, Math.sin(k * 0.393) * 84);
        w.spatial.rebuild(w.aliveUnits);
      }
      w.factions[0].air.auto = true;
      thinkAir(w, w.factions[0]);
      expect([p, q].map((a) => a.state).sort(), how).toEqual(['out', 'ready']);
      w.factions[0].air.auto = false;
      if (how === 'unseen') for (const u of w.unitsOf(0)) u.hp = 0;
      else if (how === 'empty') d.stock = 0;
      else w.hostile[0][1] = w.hostile[1][0] = false;
      const up = p.state === 'out' ? p : q;
      fly(x, 100, () => up.state === 'refit' || up.state === 'home');
      expect([up.state === 'out', up.bombs, dumpsOf(w).length], how).toEqual([false, AIR.bombs, 1]);
    }
  }, 60_000);

  it('takes its bombs home when the enemy is gone or our own men are beside him, also at the place the player named', () => {
    const x = fresh();
    const w = x.world;
    const foe = put(x, 1, 'medium_tank', field);
    const p = ready(x, 'attack');
    sendPlane(p, field, foe.id, false); // (nobody sees him)
    fly(x, 60, () => p.state === 'home');
    expect(p.bombs).toBe(AIR.bombs);
    fly(x, 200, () => p.state === 'ready');
    always = [foe.id];
    put(x, 0, 'infantry', field, 30, 0);
    fly(x, 1);
    expect(strikeTarget(w, w.factions[0], p)).toBeNull();
    sendPlane(p, field, foe.id, false);
    fly(x, 60, () => p.state === 'home');
    expect(p.bombs).toBe(AIR.bombs);
    expect(foe.hp).toBe(foe.def.maxHp);
    fly(x, 200, () => p.state === 'ready');
    always = [];
    expect(cmd(x, { type: 'flyStrike', at: field }).ok).toBe(true);
    fly(x, 80, () => p.state === 'home');
    expect(p.bombs).toBe(AIR.bombs);
    expect(w.log.some((l) => l.key === 'log.bombsHeld' && l.faction === 0)).toBe(true);
    for (const u of w.aliveUnits) if (u.owner === 0) u.hp = 0;
    fly(x, 200, () => p.state === 'ready');
    expect(cmd(x, { type: 'flyStrike', at: field }).ok).toBe(true);
    fly(x, 80, () => w.bombs.length > 0);
    // (shot down now, its bombs still fall)
    p.hp = 0;
    fly(x, 3);
    expect(w.planes.length).toBe(0);
    expect(w.bombs.length).toBe(0);
    expect(foe.hp).toBeLessThan(foe.def.maxHp);
  });

  it("the player's strike comes before the staff's: one on its way turns to it, else the next to be ready goes", () => {
    const x = fresh();
    const w = x.world;
    const f = w.factions[0];
    const guns = [0, 1, 2, 3].map((i) => put(x, 1, 'howitzer', field, i * 15, 0));
    const p = ready(x, 'attack');
    f.p = f.m = f.incomeP = f.incomeM = 100000;
    f.air = { auto: true, recon: null, strike: null, raid: null };
    always = guns.map((g) => g.id);
    fly(x, 3, () => p.state === 'out');
    expect(p.ordered).toBe(false);
    const mine = { x: field.x + 200, z: field.z };
    expect(cmd(x, { type: 'flyStrike', at: mine }).ok).toBe(true);
    expect(p).toMatchObject({ state: 'out', ordered: true, aim: mine });
    expect(cmd(x, { type: 'flyStrike', at: field }).ok).toBe(true);
    expect(f.air.strike).toEqual(field);
    fly(x, 60, () => p.state === 'home');
    // (either of them: the staff has bought a second one meanwhile)
    let went = false;
    fly(x, 200, () => (went ||= planesOf(w, 0, 'attack').some((o) => o.state === 'out' && o.ordered && o.aim!.x === field.x)));
    expect(went).toBe(true);
    expect(f.air.strike).toBeNull();
  });

  it('there are anti-aircraft guns from the first enemy aircraft on, and one brings an attacker down or home hurt', () => {
    const x = fresh();
    const w = x.world;
    const f = w.factions[1];
    expect(targetArmy(w, f).get('aa_gun')).toBeUndefined();
    const guns = [-1, 0, 1].map((i) => put(x, 1, 'aa_gun', field, i * 30, 60));
    for (const g of guns) g.setup = 'set';
    const p = ready(x, 'attack');
    cmd(x, { type: 'flyStrike', at: field });
    fly(x, 80, () => p.state !== 'out');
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
    f.incomeP = f.incomeM = 300;
    const at: Record<string, number> = {};
    for (let s = 0; s < 900 && Object.keys(at).length < 2; s++) {
      f.p += f.incomeP / 60; f.m += f.incomeM / 60;
      f.p = Math.min(f.p, 100); f.m = Math.min(f.m, 100); // (the army spends the rest)
      w.tick += w.tickHz;
      airSecond(w);
      for (const p of w.planes) if (p.owner === 0) at[p.kind] ??= w.time;
    }
    expect(at.recon).toBeLessThan(AIR.rows.recon.unlockS + 60);
    expect(at.attack).toBeLessThan(AIR.rows.attack.unlockS + 150);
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
    expect(cmd(x, { type: 'buyPlane', kind: 'bomber' }).ok).toBe(true);
    const ps = planesOf(w, 0, 'bomber');
    expect(ps.length).toBe(AIR.rows.bomber.wing);
    expect(f.m).toBeCloseTo(5000 - AIR.rows.bomber.buyM * ps.length, 6);
    fly(x, AIR.rows.bomber.refitS + 2, () => ps.every((p) => p.state === 'ready'));
    const stops = raidTarget(w, f, ps.length)!;
    expect(stops.length).toBeGreaterThanOrEqual(2);
    const men = stops.map((s) => put(x, 1, 'infantry', s, 10, 0));
    const ours = put(x, 0, 'infantry', stops[1], -15, 0);
    const hp0 = [...men, ours].map((u) => u.hp);
    expect(cmd(x, { type: 'flyRaid', at: stops[0] }).ok).toBe(true);
    const fell: V2[] = [];
    const seen = new Set<unknown>();
    fly(x, 330, () => { for (const b of w.bombs) if (!seen.has(b)) { seen.add(b); fell.push(b); } return ps.every((p) => p.state === 'refit'); });
    expect(ps.every((p) => p.state === 'refit' && p.raid === null)).toBe(true);
    const at = (s: V2): number => fell.filter((b) => dist(b, s) < 200).length;
    expect(at(stops[0])).toBeGreaterThanOrEqual(20);
    expect(fell.every((b) => dist(b, ours.pos) > AIR.safeM - 20)).toBe(true);
    expect(men[0].hp).toBeLessThan(hp0[0]);
    if (stops[2]) expect(at(stops[2])).toBeGreaterThanOrEqual(15);
    expect(w.log.some((l) => l.key === 'log.raidInbound' && l.faction === 1)).toBe(true);
    // off the towns no bomb falls
    expect(fell.every((b) => stops.some((s) => dist(s, b) < 260))).toBe(true);
  }, 60_000);

  it('his place for the recon aircraft is for whichever is ready; the second relieves the first', () => {
    const x = fresh();
    const w = x.world;
    cmd(x, { type: 'setAutoAir', on: false });
    w.tick = (AIR.rows.recon.unlockS + 1) * w.tickHz;
    cmd(x, { type: 'buyPlane', kind: 'recon' });
    cmd(x, { type: 'buyPlane', kind: 'recon' });
    const [a, b] = planesOf(w, 0, 'recon');
    expect(b).toBeTruthy();
    a.left = 1e6;
    b.state = 'ready';
    expect(cmd(x, { type: 'flyRecon', at: field }).ok).toBe(true);
    airSecond(w);
    expect([a.state, b.state, b.ordered]).toEqual(['refit', 'out', true]);
    a.state = 'ready';
    airSecond(w);
    expect(a.state).toBe('ready'); // (one is there)
    b.state = 'home';
    airSecond(w);
    expect(a.state).toBe('out');
  });

  it('a raid under way passes over a town that is ours by now, and the enemy is shown only his own towns of it', () => {
    const x = fresh();
    const w = x.world;
    w.tick = (AIR.rows.bomber.unlockS + 1) * w.tickHz;
    for (const p of w.places) if (p.objIdx >= 0) w.objectives[p.objIdx].owner = 1;
    cmd(x, { type: 'buyPlane', kind: 'bomber' });
    const ps = planesOf(w, 0, 'bomber');
    fly(x, AIR.rows.bomber.refitS + 2, () => ps.every((p) => p.state === 'ready'));
    const stops = raidTarget(w, w.factions[0], ps.length)!;
    expect(cmd(x, { type: 'flyRaid', at: { ...w.cityOf(0).exit } })).toMatchObject({ ok: false, reason: 'TOO_CLOSE' });
    sendRaid(w, ps, stops, true);
    const first = w.places.find((p) => dist(p.pos, stops[0]) < 5)!;
    w.objectives[first.objIdx].owner = 0;
    const seen = planeFor(w, 1, ps[0]).raid!.stops;
    expect(seen.length).toBe(stops.length - 1);
    expect(raidsShown(w, 1)[0]?.stops.length ?? 0).toBe(stops.length - 1);
    expect(raidsShown(w, 0)[0].stops.length).toBe(stops.length);
    const fell: V2[] = [];
    fly(x, 200, () => { for (const b of w.bombs) if (!fell.includes(b)) fell.push(b); return ps.every((p) => p.state === 'refit'); });
    expect(fell.length).toBeGreaterThan(20);
    expect(fell.every((b) => dist(b, stops[0]) > 130)).toBe(true);
  }, 60_000);

  it('a gun on the ground fires at one aircraft of a formation at a time', () => {
    const x = fresh();
    const w = x.world;
    w.tick = (AIR.rows.bomber.unlockS + 1) * w.tickHz;
    cmd(x, { type: 'buyPlane', kind: 'bomber' });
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
    cmd(x, { type: 'flyRecon', at: field });
    fly(x, 90, () => p.state === 'over');
    const hp = p.hp;
    fly(x, 5);
    expect(p.hp).toBeLessThan(hp);
    p.hp = 0.5;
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
    f.air = { auto: true, recon: null, strike: null, raid: null };
    const kinds = new Set<string>();
    fly(x, 200, () => { for (const p of w.planes) if (inTheAir(p)) kinds.add(p.kind); return kinds.size === 2; });
    expect([...kinds].sort()).toEqual(['attack', 'recon']);
  });
});
