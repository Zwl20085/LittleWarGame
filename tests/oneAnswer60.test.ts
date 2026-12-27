import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { armies } from '../src/sim/armyWorth';
import { CommandBus, type Command } from '../src/sim/commands';
import { knownEnemyMix } from '../src/sim/cityai';
import { groundSeenBy } from '../src/sim/frontline';
import { thinkInvestment } from '../src/sim/econai';
import { thinkCommanders } from '../src/sim/groups/groupCommanders';
import { groupsOf } from '../src/sim/groups/battleGroups';
import { createMatch, step, type Match } from '../src/sim/sim';
import { supplyTick } from '../src/sim/supply';
import { stopAutoResearch } from '../src/sim/upgrades';
import type { InfoMode, Unit } from '../src/sim/types';

/** 6.0: questions that had two answers, an old one and a new one (docs/SYSTEMS.md): each has one now. */
const data = loadGameData();
const make = (infoMode: InfoMode = 'open', factions = 2): Match => {
  const m = createMatch(data, { mapId: 'generated', factions, infoMode, seed: 21, difficulty: 'normal', playerSlot: 0, spectate: false });
  m.world.spatial.rebuild(m.world.aliveUnits);
  return m;
};
const issue = (m: Match, ...cs: Command[]): void => { const bus = new CommandBus(); for (const c of cs) bus.issue(m, 0, c); bus.flush(m); };
const squad = (m: Match): Unit => m.world.unitsOf(0).find((u) => u.def.id === 'infantry')!;
const run = (m: Match, s: number): void => { for (let i = 0; i < s * m.world.tickHz; i++) step(m); };

describe('the player\'s orders to a unit', () => {
  it('a target to fire at throws away what was queued before it, and keeps what is queued after it', () => {
    const m = make();
    const u = squad(m);
    const e = m.world.unitsOf(1)[0];
    const at = (dx: number) => ({ x: u.pos.x + dx, z: u.pos.z });
    issue(m, { type: 'unitOrder', unitIds: [u.id], order: 'move', pos: at(5) }, { type: 'unitOrder', unitIds: [u.id], order: 'move', pos: at(10), queue: true });
    expect(u.queue).toHaveLength(1);
    issue(m, { type: 'focus', unitIds: [u.id], targetId: e.id });
    expect(u.queue).toEqual([]);
    issue(m, { type: 'unitOrder', unitIds: [u.id], order: 'hold', queue: true });
    expect(u.manual?.type).toBe('focus');
    expect(u.queue.map((q) => q.type)).toEqual(['hold']);
  });

  it('back at the capital it goes on with what was queued behind the retreat', () => {
    const m = make();
    const u = squad(m);
    u.pos = { ...m.world.hqPos(0) };
    issue(m, { type: 'unitOrder', unitIds: [u.id], order: 'retreat' }, { type: 'unitOrder', unitIds: [u.id], order: 'hold', queue: true });
    run(m, 3);
    expect(u.manual?.type).toBe('hold');
  });

  it('sent back a little hurt it is mended before it returns to its group; told to resume, it goes at once', () => {
    for (const resume of [false, true]) {
      const m = make();
      const w = m.world;
      const u = squad(m);
      u.pos = { ...w.hqPos(0) };
      u.hp = u.def.maxHp * 0.6; // (above what sends it back by itself, below what lets it go)
      issue(m, { type: 'unitOrder', unitIds: [u.id], order: 'retreat' });
      run(m, 3);
      expect(u.manual).toBeNull();
      expect(u.behavior).toBe('recover');
      if (resume) {
        issue(m, { type: 'unitOrder', unitIds: [u.id], order: 'resume' });
        run(m, 2);
        expect(u.behavior).toBe('advance');
        continue;
      }
      const hp = u.hp;
      run(m, 3);
      expect(u.behavior).toBe('recover');
      expect(u.hp).toBeGreaterThan(hp);
      u.hp = u.def.maxHp * 0.95;
      u.morale = 100;
      run(m, 2);
      expect(u.behavior).toBe('advance');
      u.hp = u.def.maxHp * 0.6; // (hurt again out there: that is no order any more)
      run(m, 2);
      expect(u.behavior).toBe('advance');
    }
  });
});

describe('a unit he sent back to be mended', () => {
  const back = (def: string): { m: Match; u: Unit } => {
    const m = make();
    const u = m.world.unitsOf(0).find((x) => x.def.id === def)!;
    u.pos = { ...m.world.hqPos(0) };
    u.hp = u.def.maxHp * 0.6;
    issue(m, { type: 'unitOrder', unitIds: [u.id], order: 'retreat' });
    run(m, 2);
    expect(u.act6?.sentBack).toBe(true);
    return { m, u };
  };
  it('obeys the newer order that names it: a line for the engineer, an arrow for the squad', () => {
    const h = (m: Match) => m.world.hqPos(0);
    const mid = (m: Match, k: number) => { const a = h(m); const b = m.world.hqPos(1); return { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k }; };
    const e = back('engineer');
    const p = mid(e.m, 0.2);
    issue(e.m, { type: 'drawDefenceLine', points: [{ x: p.x - 60, z: p.z + 60 }, { x: p.x + 60, z: p.z - 60 }], template: 'trench1', unitIds: [e.u.id] });
    expect(e.m.world.factions[0].drawn?.lines).toHaveLength(1);
    expect(e.u.act6?.sentBack ?? false).toBe(false);
    run(e.m, 2);
    expect(e.u.behavior).toBe('advance');
    const s = back('infantry');
    issue(s.m, { type: 'drawAttackArrow', points: [mid(s.m, 0.1), mid(s.m, 0.4)], unitIds: [s.u.id] });
    expect(s.u.act6?.sentBack ?? false).toBe(false);
    run(s.m, 2);
    expect(s.u.behavior).toBe('advance');
    // (still on its way back: the arrow counts too)
    issue(s.m, { type: 'unitOrder', unitIds: [s.u.id], order: 'retreat' }, { type: 'drawAttackArrow', points: [mid(s.m, 0.1), mid(s.m, 0.4)], unitIds: [s.u.id] });
    expect(s.u.manual).toBeNull();
    // (and a bridge to be made ready to blow)
    const b = back('engineer');
    for (let site = 0; b.u.act6?.sentBack && site < 200; site++) issue(b.m, { type: 'prepareDemolition', site, unitIds: [b.u.id] });
    expect(b.u.act6?.sentBack ?? false).toBe(false);
  });
  it('takes its place again when the capital is besieged', () => {
    const { m, u } = back('infantry');
    for (let i = 0; i < 2 * m.world.tickHz; i++) { m.world.factions[0].besieged = true; step(m); }
    expect(u.act6?.sentBack).toBe(false);
    expect(u.behavior).toBe('advance');
  });
});

describe('in fog', () => {
  it('an army that is not in sight is reckoned with, by a side without any pacts too', () => {
    const m = make('fog');
    const w = m.world;
    run(m, 2);
    const a = armies(w, w.factions[0]);
    expect(Object.keys(w.factions[0].command.defence?.known ?? {})).toHaveLength(0);
    expect(a.mine).toBeGreaterThan(0);
    expect(a.top).toBeGreaterThan(a.mine * 0.6);
    expect(a.top).toBeLessThan(a.mine * 1.6);
  });

  it('a tank that was met is remembered in what is built against it', () => {
    const m = make('fog');
    const w = m.world;
    run(m, 2);
    const hub = w.hqPos(1);
    const tank = w.spawnUnit(1, 'medium_tank', { ...hub });
    w.factions[0].command.defence = { ...(w.factions[0].command.defence ?? {}), known: { [tank.id]: { ...hub, v: 100 } } } as never;
    expect(w.knows(0, tank)).toBe(false);
    expect(knownEnemyMix(w, 0)).toEqual({ armor: 1, total: 1 });
  });

  it('what the player draws and builds is judged by the ground as he sees it', () => {
    const m = make('fog');
    expect(groundSeenBy(m, 0)).toBe(m.frontView);
    expect(groundSeenBy(m, 1)).toBe(m.front);
    const w = m.world;
    let judged = 0;
    // (the true field says no everywhere: he is not told)
    const own = m.frontView!.ownerAt.bind(m.frontView);
    m.frontView!.ownerAt = (p) => { judged++; return own(p); };
    m.front.ownerAt = () => { throw new Error('the true field'); };
    const h = w.hqPos(0);
    issue(m, { type: 'buildZone', pos: { x: h.x + 200, z: h.z } }, { type: 'layMines', pos: { x: h.x + 200, z: h.z }, facing: 0 },
      { type: 'drawDefenceLine', points: [{ x: h.x + 150, z: h.z - 100 }, { x: h.x + 150, z: h.z + 100 }], template: 'trench1' });
    expect(judged).toBeGreaterThan(2);
  });
});

describe('the purse', () => {
  it('a new commander and the mending of the hurt leave what is saved for a unit', () => {
    const m = make();
    const w = m.world;
    const f = w.factions[0];
    run(m, 3);
    const u = squad(m);
    u.pos = { ...w.hqPos(0) };
    u.hp = u.def.maxHp * 0.5;
    u.moving = false;
    u.lastDamagedAt = -100;
    f.p = 100; f.m = 100;
    f.saving = { ...(f.saving ?? {}), for: 'medium_tank', p: 100, m: 100 } as typeof f.saving;
    supplyTick(w, u, 1);
    expect([f.p, f.m]).toEqual([100, 100]);
    const spent = f.spentTotalP;
    f.saving = null as unknown as typeof f.saving;
    supplyTick(w, u, 1);
    expect(f.p).toBeLessThan(100);
    expect(f.spentTotalP).toBeGreaterThan(spent);
  });

  it('a commander is paid for like everything else', () => {
    const m = make();
    const w = m.world;
    const f = w.factions[0];
    run(m, 3);
    const g = groupsOf(w, 0).find((x) => x.commanderId !== undefined && x.commanderId !== null && w.unitAlive(x.commanderId))!;
    expect(g).toBeDefined();
    const c = w.unitAlive(g.commanderId!)!;
    c.hp = 0;
    w.removeDead();
    f.p = 5000;
    thinkCommanders(w, f);
    w.tick += 100000 * w.tickHz;
    f.saving = { for: 'medium_tank', p: 5000, m: 0 } as typeof f.saving;
    const spent = f.spentTotalP;
    thinkCommanders(w, f);
    expect(f.p).toBe(5000);
    f.saving = null as unknown as typeof f.saving;
    thinkCommanders(w, f);
    expect(f.p).toBeLessThan(5000);
    expect(f.spentTotalP - spent).toBeCloseTo(5000 - f.p);
  });

  it('what was set aside is not lost at a full stock, and a building takes only its price from it', () => {
    const m = make();
    const w = m.world;
    const f = w.factions[0];
    const { cap_p, cap_m } = w.data.rules.economy;
    w.objectives.find((o) => o.kind === 'town')!.owner = f.id; // (whether a town is his from the start depends on the map)
    f.p = cap_p - 30; f.m = cap_m;
    f.upgrades.fundP = 100; f.upgrades.fundM = 50;
    stopAutoResearch(w, f);
    expect([f.p, f.upgrades.fundP, f.m, f.upgrades.fundM]).toEqual([cap_p, 70, cap_m, 50]);
    f.p = cap_p; f.m = cap_m;
    f.econFund = { p: 3000, m: 3000, active: true };
    const before = f.econInvested;
    thinkInvestment(w, f);
    const paid = f.econInvested - before;
    expect(paid).toBeGreaterThan(0);
    expect(f.econFund.p + f.econFund.m).toBeCloseTo(6000 - paid);
    expect([f.p, f.m]).toEqual([cap_p, cap_m]);
  });
});
