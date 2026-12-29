import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { fireAtPlace } from '../src/sim/combat';
import { CommandBus, type Command } from '../src/sim/commands';
import { thinkGroups } from '../src/sim/groups/battleGroups';
import { ARMS, thinkSalvo } from '../src/sim/groups/salvoPlan';
import { COAST_MISSILE, aheadOf, hitOf, menaces, stops } from '../src/sim/naval/coastMissile';
import { launch, setTask } from '../src/sim/naval/navalExec';
import { nearestWater } from '../src/sim/naval/seaNav';
import { portsOf } from '../src/sim/naval/seaSupply';
import { dived, harbourOf, navyOf, type ShipType } from '../src/sim/naval/ships';
import { createMatch, step, type Match } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';

/** The tactical missile against ships (docs/SALVO_DESIGN.md 9). */
const data = loadGameData();
const match = (): Match => {
  const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 1, difficulty: 'normal', playerSlot: 0, spectate: false, armyScale: 1 } as Parameters<typeof createMatch>[1]);
  for (const f of m.world.factions) navyOf(f).auto = false;
  for (const p of m.world.places) if (p.battery) { p.battery = { ...p.battery, home: -1 }; p.battery.hp = -1e9; }
  return m;
};
const run = (m: Match, s: number): void => { for (let i = 0; i < s * m.world.tickHz; i++) { step(m); m.world.fx.length = 0; } };
const home = (m: Match) => harbourOf(m.world, portsOf(m.world, 0)[0].id)!;
const out = (m: Match, d: number, side = 0): V2 => {
  const h = home(m);
  const a = Math.atan2(h.exit.z - h.quay.z, h.exit.x - h.quay.x);
  return nearestWater(m.world, { x: h.exit.x + Math.cos(a) * d - Math.sin(a) * side, z: h.exit.z + Math.sin(a) * d + Math.cos(a) * side }, 500, 24)!;
};
const ship = (m: Match, type: ShipType, at: V2): Unit => {
  const u = launch(m.world, m.world.factions[1], type, portsOf(m.world, 1)[0].id)!;
  u.pos.x = u.prev.x = at.x;
  u.pos.z = u.prev.z = at.z;
  setTask(m.world, u, { kind: 'hold' });
  m.world.visibleTo[0].add(u.id);
  return u;
};
/** Loaded trucks inland of the port, `d` metres from it. */
const trucks = (m: Match, n: number, d = 350): Unit[] => {
  const h = home(m);
  const a = Math.atan2(h.quay.z - h.exit.z, h.quay.x - h.exit.x);
  return Array.from({ length: n }, (_, i) => {
    const p = { x: h.quay.x + Math.cos(a) * d - Math.sin(a) * (i - n / 2) * 60, z: h.quay.z + Math.sin(a) * d + Math.cos(a) * (i - n / 2) * 60 };
    const q = m.world.nav(true, 20, true).nearestPassable(p, 200) ?? p;
    const u = m.world.spawnUnit(0, 'tactical_launcher', q);
    u.ammo = 1;
    u.setup = 'set';
    return u;
  });
};
const shoot = (m: Match, u: Unit, t: Unit): boolean => { u.heading = u.turret = Math.atan2(t.pos.z - u.pos.z, t.pos.x - u.pos.x); return fireAtPlace(m.world, u, u.primary!, aheadOf(t), 3, t.id); };

describe('a missile at a ship', () => {
  it('is led to a ship that sails on, and three of them sink a destroyer; one does not sink a sound troop ship', () => {
    const m = match();
    const [a] = trucks(m, 1);
    a.ammo = 0; // (what flies is what the test fires)
    const t = ship(m, 'destroyer', out(m, 350, -100));
    setTask(m.world, t, { kind: 'move', at: out(m, 350, 300) });
    t.ship!.flakAt = Infinity;
    run(m, 6);
    const p0 = { ...t.pos };
    expect(shoot(m, a, t)).toBe(true);
    run(m, 35);
    expect(dist(p0, t.pos)).toBeGreaterThan(40);
    expect(t.def.maxHp - t.hp).toBeCloseTo(hitOf(m.world), 0);
    const men = ship(m, 'troop_ship', out(m, 350, 100));
    expect(shoot(m, a, men)).toBe(true);
    t.ship!.flakAt = Infinity;
    run(m, 35);
    expect(men.hp).toBeCloseTo(men.def.maxHp - hitOf(m.world), 0);
    expect(Math.ceil(data.units.get('destroyer')!.maxHp / hitOf(m.world))).toBe(3);
    expect(hitOf(m.world)).toBeLessThan(data.units.get('troop_ship')!.maxHp);
  });
  it('is mostly shot down when it comes alone to a squadron; a volley gets through', () => {
    const m = match();
    const us = trucks(m, 6);
    const ts = [0, 1, 2, 3].map((i) => ship(m, 'destroyer', out(m, 380, i * 90 - 130)));
    const lost = (): number => ts.reduce((n, t) => n + (t.def.maxHp - t.hp), 0) / hitOf(m.world);
    expect(stops(m.world, 0, ts[1])).toBeCloseTo(1.8, 5);
    for (const u of us) u.ammo = 0; // (what flies is what the test fires)
    let one = 0;
    for (let i = 0; i < 10; i++) {
      for (const t of ts) t.hp = t.def.maxHp;
      us[0].ammo = 1;
      shoot(m, us[0], ts[1]);
      us[0].ammo = 0;
      run(m, 36);
      one += lost();
    }
    for (const t of ts) t.hp = t.def.maxHp;
    for (const u of us) { u.ammo = 1; shoot(m, u, ts[1]); shoot(m, u, ts[2]); u.ammo = 0; }
    const up = m.world.projectiles.filter((p) => p.targetId !== null).length;
    expect(up).toBeGreaterThanOrEqual(8); // (a truck among the houses may find no way out)
    run(m, 40);
    expect(one / 10).toBeLessThan(0.4);
    expect(lost() / up).toBeGreaterThan(0.4);
  });
  it('is not for a submarine under water', () => {
    const m = match();
    const [a] = trucks(m, 1);
    const t = ship(m, 'submarine', out(m, 500));
    run(m, 25);
    expect(dived(m.world, t)).toBe(true);
    t.lastFiredAt = m.world.time;
    m.world.visibleTo[0].add(t.id);
    expect(menaces(m.world, 0)).toEqual([]);
    const at = aheadOf(t);
    a.heading = a.turret = Math.atan2(at.z - a.pos.z, at.x - a.pos.x);
    expect(fireAtPlace(m.world, a, a.primary!, at, 0, t.id)).toBe(true);
    run(m, 35);
    expect(t.hp).toBe(t.def.maxHp);
  });
});

describe('who fires at ships', () => {
  const ask = (m: Match): void => { const w = m.world; w.spatial.rebuild(w.aliveUnits); thinkGroups(w, w.factions[0]); thinkSalvo(w, w.factions[0]); };
  it('the staff, as many trucks together as the escort calls for, at one that fights us; one that passes is let pass', () => {
    const m = match();
    const w = m.world;
    const us = trucks(m, 8, 200);
    const quays = portsOf(w, 0).map((p) => harbourOf(w, p.id)!.quay);
    const far = [-1200, -1000, 1000, 1200, 1400, -1400].map((s) => nearestWater(w, out(m, 300, s), 300, 24)).find((p) => p && quays.every((q) => dist(q, p) > COAST_MISSILE.portM + 100) && dist(p, us[0].pos) < 1400)!;
    expect(far).toBeTruthy();
    const t = ship(m, 'destroyer', far);
    ship(m, 'destroyer', { x: far.x + 90, z: far.z });
    for (const q of w.ships) q.lastFiredAt = -999;
    expect(menaces(w, 0)).toEqual([]);
    ask(m);
    ask(m);
    expect(us.filter((u) => u.fireOrder?.ship !== undefined).length).toBe(0);
    t.lastFiredAt = w.time;
    expect(menaces(w, 0)).toEqual([t]);
    ask(m);
    const on = us.filter((u) => u.fireOrder?.ship === t.id);
    expect(on.length).toBe(2);
    ask(m); // (no second volley on top of it)
    expect(us.filter((u) => u.fireOrder?.ship !== undefined).length).toBe(on.length);
  });
  it('no more than a third of the trucks are kept for the coast, and none are when they are too few for the escort', () => {
    const m = match();
    const w = m.world;
    const us = trucks(m, 3, 200);
    for (let i = 0; i < 4; i++) ship(m, 'destroyer', out(m, 380, i * 90 - 130)).lastFiredAt = w.time;
    ask(m);
    ask(m);
    expect(us.filter((u) => u.fireOrder).length).toBe(0);
  });
  it('not at one that is out of reach: the trucks go on with what is on land', () => {
    const m = match();
    const w = m.world;
    const us = trucks(m, 2, 200);
    const t = ship(m, 'destroyer', out(m, 380));
    t.pos = { x: us[0].pos.x + (us[0].pos.x > 1800 ? -2900 : 2900), z: us[0].pos.z };
    t.lastFiredAt = w.time;
    const at = [200, 500, 800, 1000].map((d) => ({ x: us[0].pos.x, z: us[0].pos.z - 500 - d })).find((p) => w.terrain.inBounds(p.x, p.z)) ?? { x: us[0].pos.x, z: us[0].pos.z + 700 };
    for (let i = 0; i < 8; i++) w.visibleTo[0].add(w.spawnUnit(1, 'infantry', { x: at.x + (i % 4) * 18, z: at.z + (i >> 2) * 18 }).id);
    ask(m);
    ask(m);
    expect(menaces(w, 0)).toEqual([t]);
    const on = us.filter((u) => u.fireOrder);
    expect(on.length).toBeGreaterThan(0);
    expect(on.every((u) => u.fireOrder!.ship === undefined)).toBe(true);
  });
  it('the player, by pointing at her', () => {
    const m = match();
    const [a] = trucks(m, 1, 200);
    const t = ship(m, 'destroyer', out(m, 380));
    const bus = new CommandBus();
    let ok = false;
    bus.onResult = (_e, o) => { ok = o.ok; };
    bus.issue(m, 0, { type: 'focus', unitIds: [a.id], targetId: t.id } as Command);
    bus.flush(m);
    expect(ok).toBe(true);
    for (let i = 0; i < 20 * m.world.tickHz && !a.fireOrder; i++) step(m);
    expect(a.fireOrder?.ship).toBe(t.id);
    expect(ARMS.tactical.weapon).toBe('tactical_missile');
  });
});
