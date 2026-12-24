import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { COMMAND6_AB, type Area, type UnitPurpose } from '../src/sim/groups/contracts';
import { groupOf, setTask, thinkGroups } from '../src/sim/groups/battleGroups';
import { inArea } from '../src/sim/groups/groupExec';
import { nameEnemy, orderedTarget } from '../src/sim/groups/fireOrder';
import { foesInReachOf, PLACE_AB } from '../src/sim/groups/proposePlace';
import { look } from '../src/sim/groups/unitContext';
import { assignJob, dropJob } from '../src/sim/structures';
import { supplyTick } from '../src/sim/supply';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import { loadGameData } from '../src/data';
import { at, clear, openField, run, squad, work, type Field } from './fixtures/firefight';

/** 6.0 command structure: what a unit does with a UnitTask (groups/unitAction.ts), on hand-made tasks. East (+x) is toward side 1. */
const f: Field = openField(loadGameData());
beforeEach(() => { clear(f); COMMAND6_AB.on = true; });
afterEach(() => { COMMAND6_AB.on = false; Object.assign(PLACE_AB, { atWorks: false, errand: false }); });

let rev = 1;
const give = (u: Unit, purpose: UnitPurpose, area: Area, facing = 0): void => { u.order6 = { groupId: 1, role: purpose === 'take' ? 'assault' : 'line', purpose, area, facing, revision: rev++ }; };
const disc = (p: V2, r: number): Area => ({ a: p, b: p, depthM: r });
const line = (x: number, z0: number, z1: number, depthM: number): Area => ({ a: at(f, x, z0), b: at(f, x, z1), depthM });

/** Counts what the goal trace counts: goals over 60 m from the last one, and those that go back to the one before within 60 s. */
function trace(us: readonly Unit[], on: Field = f): { jumps: number; back: number; outside: number; units: number; each: () => void } {
  const last = new Map<number, { p: V2; prev: V2 | null; at: number }>();
  const r = { jumps: 0, back: 0, outside: 0, units: us.length, each: () => {
    for (const u of us) {
      const p = u.act6?.p.to;
      if (u.hp <= 0 || !p) continue;
      const l = last.get(u.id);
      if (!l) { last.set(u.id, { p: { ...p }, prev: null, at: on.world.time }); continue; }
      if (dist(p, l.p) <= 60) continue;
      if (['rout', 'survive'].includes(u.act6!.p.kind)) { last.set(u.id, { p: { ...p }, prev: l.p, at: on.world.time }); continue; }
      r.jumps++;
      if (l.prev && dist(p, l.prev) <= 60 && on.world.time - l.at < 60) r.back++;
      // (going for ammunition may lead out of the area too)
      if (u.order6 && !inArea(p, u.order6.area) && !['rout', 'survive', 'refit'].includes(u.act6!.p.kind)) r.outside++;
      last.set(u.id, { p: { ...p }, prev: l.p, at: on.world.time });
    }
  } };
  return r;
}

describe('6.0 unitAction: march and place', () => {
  it('a squad marches a leg, then takes one place in its area and stays there', () => {
    const u = squad(f, 0, 'infantry', at(f, -100));
    const tr = trace([u]);
    give(u, 'move', disc(at(f, -20), 40));
    run(f, 90, () => u.act6?.settled === true, tr.each);
    expect(u.act6?.settled).toBe(true);
    give(u, 'hold', line(40, -30, 30, 40));
    run(f, 90, undefined, tr.each);
    expect(inArea(u.pos, u.order6!.area)).toBe(true);
    expect(u.act6?.p.kind).toBe('idle');
    const p = { ...u.pos };
    run(f, 60, undefined, tr.each);
    expect(dist(u.pos, p)).toBeLessThan(1);
    expect(tr.jumps).toBeLessThanOrEqual(1);
    expect(tr.outside).toBe(0);
  });

  it('squads with one area take different places in it, and the bay when there is one', () => {
    work(f, 0, 'trench', at(f, 0, 10), 0);
    const us = [0, 1, 2].map((i) => squad(f, 0, 'infantry', at(f, -80, i * 15 - 15)));
    for (const u of us) give(u, 'hold', line(0, -50, 50, 50));
    run(f, 120);
    for (const u of us) expect(inArea(u.pos, u.order6!.area)).toBe(true);
    expect(us.some((u) => dist(u.pos, at(f, 0, 10)) < 12)).toBe(true);
    for (const a of us) for (const b of us) if (a !== b) expect(dist(a.pos, b.pos)).toBeGreaterThan(8);
  });

  it('without a task it stays, and defends itself', () => {
    const u = squad(f, 0, 'infantry', at(f, 0));
    run(f, 10);
    expect(dist(u.pos, at(f, 0))).toBeLessThan(2);
    const foe = squad(f, 1, 'infantry', at(f, 90));
    run(f, 20);
    expect(f.shots.some((s) => s.u === u && s.target === foe)).toBe(true);
  });
});

describe('6.0 unitAction: fight', () => {
  it('squads hold an area under fire: nearly no goal jumps, none outside but to survive', () => {
    const us = [-40, 0, 40].map((z) => squad(f, 0, 'infantry', at(f, -60, z)));
    for (const [i, u] of us.entries()) { work(f, 0, 'trench', at(f, -50, i * 40 - 40), 0); give(u, 'hold', line(-50, -60, 60, 60)); }
    const foes = [-40, 0, 40, 20].map((z) => squad(f, 1, 'infantry', at(f, 110, z)));
    for (const e of foes) give(e, 'take', line(-50, -60, 60, 60), Math.PI);
    const tr = trace(us);
    const s = run(f, 180, () => foes.every((e) => e.hp <= 0 || e.routing), tr.each);
    expect(f.shots.some((x) => us.includes(x.u))).toBe(true);
    expect(tr.outside).toBe(0);
    expect(tr.jumps / ((us.length * Math.max(60, s)) / 60)).toBeLessThan(0.5);
    expect(us.filter((u) => u.hp > 0 && !u.routing).length).toBeGreaterThanOrEqual(2);
  });

  it('squads take a place from a weaker enemy', () => {
    const us = [-40, -15, 15, 40].map((z) => squad(f, 0, 'infantry', at(f, -100, z)));
    const mg = squad(f, 0, 'mg', at(f, -100));
    give(mg, 'denyFoot', line(-40, -40, 40, 60));
    for (const u of us) give(u, 'take', disc(at(f, 60), 60));
    const foe = squad(f, 1, 'infantry', at(f, 60));
    give(foe, 'hold', disc(at(f, 60), 40), Math.PI);
    // (whether he breaks or falls back in order hangs on the dice; the place is taken either way)
    const gone = (): boolean => foe.hp <= 0 || foe.routing || !inArea(foe.pos, us[0].order6!.area);
    run(f, 240, () => gone() && us.filter((u) => u.hp > 0 && inArea(u.pos, u.order6!.area)).length >= 2);
    expect(gone()).toBe(true);
    expect(us.filter((u) => u.hp > 0 && inArea(u.pos, u.order6!.area)).length).toBeGreaterThanOrEqual(2);
  });

  it('an anti-tank gun denies a direction: one place, set up, and it fires at the tank from it (whatever the dice)', () => {
    // A field of its own and set dice: what the other tests here fire does not reach this one.
    const own = openField(loadGameData());
    for (let seed = 1; seed <= 8; seed++) {
      clear(own);
      for (const rng of [own.world.rngCombat, own.world.rngScatter, own.world.rngAi]) Object.assign(rng, { state: seed * 7919 });
      const g = squad(own, 0, 'at_gun', at(own, -100));
      give(g, 'denyArmour', { a: at(own, -60, -50), b: at(own, -60, 50), depthM: 60 });
      const tr = trace([g], own);
      run(own, 150, () => g.setup === 'set' && g.act6?.settled === true, tr.each);
      expect(g.setup).toBe('set');
      const p = { ...g.pos };
      const t = squad(own, 1, 'light_tank', at(own, 115, 10));
      t.primary = null; // (the gun's place is the question, not the duel)
      give(t, 'take', disc(at(own, -60), 60), Math.PI);
      let moved = 0; // (a gun that is overrun may break and run)
      run(own, 60, () => t.hp <= 0 || g.routing || g.hp <= 0, () => { tr.each(); if (!g.routing && g.hp > 0) moved = Math.max(moved, dist(g.pos, p)); });
      expect(own.shots.some((s) => s.u === g && s.target === t), `dice ${seed}`).toBe(true);
      expect(moved, `dice ${seed}`).toBeLessThan(5);
      expect(tr.jumps, `dice ${seed}`).toBeLessThanOrEqual(1);
    }
  });

  it('an anti-tank gun without armour to shoot at goes for guns and works, not for foot far off', () => {
    PLACE_AB.atWorks = true;
    const g = squad(f, 0, 'at_gun', at(f, -100));
    give(g, 'fireSupport', line(-60, -50, 50, 60));
    const foot = squad(f, 1, 'infantry', at(f, 30, 30));
    const mg = squad(f, 1, 'mg', at(f, 30, -30));
    foot.ammo = 0;
    mg.ammo = 0;
    Object.assign(mg, { fixed: true }); // (or it goes back for ammunition)
    run(f, 2);
    const seen = foesInReachOf(look(f.world, g));
    expect(seen.map((e) => e.id)).toEqual([mg.id]);
    run(f, 120, () => f.shots.some((s) => s.u === g));
    expect(f.shots.some((s) => s.u === g)).toBe(true);
  });

  it('an anti-tank gun in a duel: it stays on the gun and shoots; only losing badly takes it off', () => {
    let hits = 0;
    let fled = 0;
    for (let i = 0; i < 6; i++) {
      clear(f);
      const g = squad(f, 0, 'at_gun', at(f, -100));
      give(g, 'denyArmour', line(-80, -50, 50, 60));
      run(f, 150, () => g.setup === 'set' && g.act6?.settled === true);
      const p = { ...g.pos };
      const t = squad(f, 1, 'light_tank', at(f, 115, 10));
      give(t, 'take', disc(at(f, -80), 60), Math.PI);
      let healthy = true;
      run(f, 60, () => t.hp <= 0 || g.hp <= 0, () => {
        const steady = g.hp > g.def.maxHp * 0.7 && !g.routing && g.moraleState === 'normal' && !g.wavering;
        if (steady && healthy && dist(g.pos, p) > 5) fled++;
        healthy = steady;
      });
      if (t.hp < t.def.maxHp) hits++;
    }
    expect(fled).toBe(0);
    expect(hits).toBeGreaterThanOrEqual(4);
  });

  it('a squad that holds stays in the trench it is in; one free place beside it does not draw it out', () => {
    work(f, 0, 'trench', at(f, 0, 0), 0);
    const u = squad(f, 0, 'infantry', at(f, 0));
    run(f, 3);
    const p = { ...u.pos };
    give(u, 'hold', disc(at(f, 0), 60));
    run(f, 40);
    expect(dist(u.pos, p)).toBeLessThan(5);
  });

  it('a base of fire with nobody in reach looks again when an enemy comes into reach of its area, and fires', () => {
    const u = squad(f, 0, 'infantry', at(f, -100));
    give(u, 'fireSupport', line(-60, -20, 20, 60));
    run(f, 60, () => u.act6?.settled === true);
    u.pos.x = at(f, -110).x; // (stands at the back edge of its area)
    const foe = squad(f, 1, 'infantry', at(f, 25));
    foe.ammo = 0;
    Object.assign(foe, { fixed: true }); // (or it goes back for ammunition)
    run(f, 60, () => f.shots.some((s) => s.u === u));
    expect(f.shots.some((s) => s.u === u && s.target === foe)).toBe(true);
    expect(inArea(u.pos, u.order6!.area)).toBe(true);
  });

  it('a badly hurt squad of a group that goes back goes to its area behind, not home', () => {
    const u = squad(f, 0, 'infantry', at(f, 60));
    u.hp = u.def.maxHp * 0.15;
    give(u, 'withdraw', disc(at(f, -60), 40));
    run(f, 120, () => u.act6?.settled === true);
    expect(inArea(u.pos, u.order6!.area)).toBe(true);
    run(f, 10);
    expect(inArea(u.pos, u.order6!.area)).toBe(true);
    give(u, 'hold', disc(at(f, -60), 40));
    run(f, 2);
    expect(u.act6?.p.by).toBe('survive.retire'); // (once it is over it goes to be mended)
  });

  it('a badly hurt squad of a supplied group mends behind its place, not at the capital, and comes back', () => {
    const u = squad(f, 0, 'infantry', at(f, 60));
    const w = f.world;
    w.factions[0].p = 1000; w.factions[0].m = 1000;
    const near = w.frontInfo[0].enemyDist[0];
    w.frontInfo[0].enemyDist[0] = 1e6; // (no enemy about)
    thinkGroups(w, w.factions[0]);
    const g = groupOf(w, u)!;
    expect(g).toBeDefined();
    setTask(w, g, { kind: 'hold', area: line(60, -20, 20, 60), facing: 0, fallback: disc(at(f, -80), 40), level: 2, byPlayer: false });
    give(u, 'hold', line(60, -20, 20, 60));
    u.hp = u.def.maxHp * 0.15;
    run(f, 120, () => u.act6?.p.by === 'survive.retire' && u.act6.p.to === null);
    w.frontInfo[0].enemyDist[0] = near;
    expect(u.pos.x).toBeLessThan(at(f, 0).x);
    expect(u.pos.x).toBeGreaterThan(at(f, -130).x);
    u.supplied = true; u.supplyRatio = 1; u.lastDamagedAt = -1e9;
    for (let i = 0; i < 60; i++) supplyTick(w, u, 1);
    expect(u.hp).toBeGreaterThan(u.def.maxHp * 0.7);
    run(f, 90, () => inArea(u.pos, u.order6!.area));
    expect(inArea(u.pos, u.order6!.area)).toBe(true);
  });

  it('a squad on a line deploys over the width its group gives it, in the middle of its lane, and closes up to leave', () => {
    const u = squad(f, 0, 'infantry', at(f, -60, 30));
    give(u, 'hold', line(-40, -40, 40, 60));
    u.order6!.frontageM = 80;
    run(f, 90, () => u.frontageM !== undefined);
    expect(u.frontageM).toBe(80);
    expect(Math.abs(u.pos.z - at(f, 0).z)).toBeLessThan(35);
    give(u, 'move', disc(at(f, -100), 20));
    run(f, 2);
    expect(u.frontageM).toBeUndefined();
  });

  it('a body on the march does not stop for an enemy that does not shoot at it', () => {
    const u = squad(f, 0, 'infantry', at(f, -100));
    const foe = squad(f, 1, 'infantry', at(f, 40, 55));
    foe.ammo = 0;
    give(u, 'move', disc(at(f, 60, -40), 30));
    let stops = 0;
    run(f, 60, undefined, () => { if (u.act6?.p.kind === 'fight') stops++; });
    expect(stops).toBe(0);
    expect(dist(u.pos, at(f, 60, -40))).toBeLessThan(120);
  });
});

describe('6.0 fire orders (groups/fireOrder.ts)', () => {
  it('a lane names the enemy most of its squads can fire at, and keeps the name while he is pinned', () => {
    const a = squad(f, 0, 'infantry', at(f, 0, 0));
    const b = squad(f, 0, 'infantry', at(f, 0, 30));
    const both = squad(f, 1, 'infantry', at(f, 80, 15));
    squad(f, 1, 'infantry', at(f, 20, -100)); // (nearer to the first, out of range of the second)
    const lane = { members: [a.id, b.id], dir: 0 };
    run(f, 2);
    expect(nameEnemy(f.world, 0, lane, undefined)).toBe(both.id);
    both.suppression = 100;
    both.moraleState = 'pinned';
    expect(nameEnemy(f.world, 0, lane, both.id)).toBe(both.id);
  });

  it('the name ends when he breaks, or when the whole lane is beyond him; one of two squads beyond is not enough', () => {
    const a = squad(f, 0, 'infantry', at(f, 0));
    const b = squad(f, 0, 'infantry', at(f, 60));
    const foe = squad(f, 1, 'infantry', at(f, 30, 20));
    run(f, 1);
    a.pos = { ...a.pos, ...at(f, 0) };
    const lane = { members: [a.id, b.id], dir: 0 };
    expect(nameEnemy(f.world, 0, lane, foe.id)).toBe(foe.id);
    expect(nameEnemy(f.world, 0, { members: [b.id], dir: 0 }, foe.id)).toBe(undefined);
    foe.routing = true;
    expect(nameEnemy(f.world, 0, lane, foe.id)).toBe(undefined);
  });

  it('a weapon takes a named enemy that is not held down before one that is', () => {
    const mg = squad(f, 0, 'mg', at(f, 0));
    const near = squad(f, 1, 'infantry', at(f, 60, -10));
    const far = squad(f, 1, 'infantry', at(f, 90, 10));
    run(f, 1);
    near.moraleState = 'normal'; far.moraleState = 'normal';
    expect(orderedTarget(f.world, mg, null, [near.id, far.id])?.id).toBe(near.id);
    near.moraleState = 'pinned';
    expect(orderedTarget(f.world, mg, null, [near.id, far.id])?.id).toBe(far.id);
    expect(orderedTarget(f.world, mg, null, [])).toBe(null);
  });
});

describe('6.0 unitAction: engineers', () => {
  it("an engineer's job outside his area is his place while it lasts; then his area calls him back", () => {
    PLACE_AB.errand = true;
    const u = squad(f, 0, 'engineer', at(f, 60));
    give(u, 'standBy', disc(at(f, -60), 30));
    const fort = work(f, 0, 'trench', at(f, 62), 0);
    fort.progress = 0.2;
    assignJob(f.world, u, fort, 'rear', true);
    run(f, 2, undefined, () => expect(u.act6?.p.by).not.toBe('place.area'));
    dropJob(u);
    run(f, 60, () => inArea(u.pos, u.order6!.area));
    expect(inArea(u.pos, u.order6!.area)).toBe(true);
  });
});

describe('6.0 unitAction: rout, orders', () => {
  it('a broken squad runs, gathers itself, and comes back to its area', () => {
    const u = squad(f, 0, 'infantry', at(f, 0));
    give(u, 'hold', disc(at(f, 0), 50));
    run(f, 20);
    u.routing = true;
    u.morale = 10;
    run(f, 3);
    expect(u.act6?.p.kind).toBe('rout');
    expect(u.behavior).toBe('routing');
    run(f, 400, () => !u.routing && u.act6?.settled === true && inArea(u.pos, u.order6!.area));
    expect(u.routing).toBe(false);
    expect(inArea(u.pos, u.order6!.area)).toBe(true);
  });

  it("the player's order comes first; then it returns to its task", () => {
    const u = squad(f, 0, 'infantry', at(f, 0));
    give(u, 'hold', disc(at(f, 0), 30));
    run(f, 10);
    u.manual = { type: 'move', dest: at(f, 90, 30), arrivedAt: null, hold: false } as unknown as Unit['manual'];
    run(f, 3);
    expect(u.act6?.p.kind).toBe('orders');
    run(f, 90, () => u.manual === null);
    expect(u.manual).toBe(null);
    run(f, 90);
    expect(inArea(u.pos, u.order6!.area)).toBe(true);
  });
});
