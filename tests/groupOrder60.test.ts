import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { CommandBus, type Command, type CommandOutcome } from '../src/sim/commands';
import { GROUP_ORDER, assignSlots, groupGoals, groupOffsets } from '../src/sim/groupOrder';
import { createMatch, type Match } from '../src/sim/sim';
import { standPoint } from '../src/sim/standPoint';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';
import { setLang } from '../src/ui/i18n';
import { orderSkippedText } from '../src/ui/orderSkipped';

/**
 * 6.0 stage A (docs/V6_DESIGN.md 3.3): one group order for a selection of any size. Up to 6.0 an order naming more
 * than 64 units was refused whole (`BAD_VALUE`, "invalid value"): a large box selection could not be commanded.
 */
let match: Match;
let w: World;
let bus: CommandBus;

beforeAll(() => {
  match = createMatch(loadGameData(), { mapId: 'generated', factions: 2, infoMode: 'open', seed: 13, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: 1 });
  w = match.world;
  bus = new CommandBus();
});
afterEach(() => {
  for (const u of w.units.values()) u.hp = 0;
  w.removeDead();
});

const run = (cmd: Command, actor = 0): CommandOutcome => {
  let out: CommandOutcome = { ok: true };
  bus.onResult = (_e, o) => { out = o; };
  bus.issue(match, actor, cmd);
  bus.flush(match);
  return out;
};

/** Points on the main ground of `kind` round `at`, `stepM` apart (a crowd to select). */
function crowd(kind: string, n: number, at: V2, stepM = 10): Unit[] {
  const out: Unit[] = [];
  const front = w.factions[0].fronts[0].id;
  const probe = w.spawnUnit(0, kind, { ...at }, front);
  const nav = w.navFor(probe);
  probe.hp = 0;
  w.removeDead();
  for (let r = 0; r < 1200 && out.length < n; r += stepM) {
    const steps = Math.max(1, Math.floor((2 * Math.PI * r) / stepM));
    for (let k = 0; k < steps && out.length < n; k++) {
      const a = (k / steps) * Math.PI * 2;
      const p = { x: at.x + Math.cos(a) * r, z: at.z + Math.sin(a) * r };
      const reg = nav.regionAt(p);
      if (reg === 0 || nav.regionCells(reg) < 4000 || !w.terrain.inBounds(p.x, p.z) || w.terrain.buildingH(p.x, p.z) > 0) continue;
      out.push(w.spawnUnit(0, kind, p, front));
    }
  }
  if (out.length < n) throw new Error('no room for the crowd');
  return out;
}

/** Open ground of both classes some way from the capital (the order's point). */
function target(units: readonly Unit[]): V2 {
  const hq = w.hqPos(0);
  for (let r = 500; r < 1500; r += 40) for (let a = 0; a < 6.28; a += 0.3) {
    const p = { x: hq.x + Math.cos(a) * r, z: hq.z + Math.sin(a) * r };
    if (!w.terrain.inBounds(p.x, p.z)) continue;
    if (units.every((u) => standPoint(w, u, p).verdict === 'ok')) return p;
  }
  throw new Error('no target');
}

const dests = (units: readonly Unit[]): V2[] => units.map((u) => {
  const m = u.manual;
  if (!m || (m.type !== 'move' && m.type !== 'attackMove')) throw new Error(`unit ${u.id} got no goal`);
  return m.dest;
});

describe('group order slots (groupOrder.ts)', () => {
  it('there is a slot for every unit of a group of any size, none shared', () => {
    for (const n of [1, 2, 64, 65, 200, 2000]) {
      const offs = groupOffsets(n);
      expect(offs.length).toBe(n);
      let min = Infinity;
      for (let i = 0; i < n; i++) for (let j = i + 1; j < Math.min(n, i + 400); j++) min = Math.min(min, dist(offs[i], offs[j]));
      if (n > 1) expect(min).toBeGreaterThan(GROUP_ORDER.ringM * 0.9);
      // The block grows with the group: about ringM * sqrt(n) across.
      expect(Math.max(...offs.map((o) => Math.hypot(o.x, o.z)))).toBeLessThan((GROUP_ORDER.ringM + 1) * Math.sqrt(n) + 1);
    }
  });

  it('every unit takes its own slot and the group keeps its sides', () => {
    const at: V2[] = Array.from({ length: 300 }, (_, i) => ({ x: (i % 20) * 15, z: Math.floor(i / 20) * 15 }));
    const offs = groupOffsets(at.length);
    const slotOf = assignSlots(at, offs);
    expect(new Set(slotOf).size).toBe(at.length);
    const cx = at.reduce((s, p) => s + p.x, 0) / at.length;
    const left = at.map((p, i) => ({ p, s: offs[slotOf[i]] })).filter((e) => e.p.x < cx - 60);
    const right = at.map((p, i) => ({ p, s: offs[slotOf[i]] })).filter((e) => e.p.x > cx + 60);
    const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean(left.map((e) => e.s.x))).toBeLessThan(mean(right.map((e) => e.s.x)) - 50);
  });
});

describe('unitOrder to a large selection (commands/units.ts)', () => {
  it('200 selected units all get a goal of their own that they can stand on', () => {
    const hq = w.hqPos(0);
    const units = [...crowd('infantry', 150, hq), ...crowd('medium_tank', 50, { x: hq.x + 40, z: hq.z + 40 }, 14)];
    const pos = target([units[0], units[150]]);
    const t0 = performance.now();
    expect(run({ type: 'unitOrder', unitIds: units.map((u) => u.id), order: 'move', pos })).toEqual({ ok: true });
    expect(performance.now() - t0).toBeLessThan(500);
    const d = dests(units);
    expect(d.length).toBe(200);
    units.forEach((u, i) => expect(standPoint(w, u, d[i]).verdict).toBe('ok'));
    // The goals form a block round the point, not a heap on it.
    expect(new Set(d.map((p) => `${Math.round(p.x)},${Math.round(p.z)}`)).size).toBeGreaterThan(190);
    for (const p of d) expect(dist(p, pos)).toBeLessThan(GROUP_ORDER.ringM * Math.sqrt(200) + 200);
  });

  it('the other orders take a large selection as well', () => {
    const units = crowd('infantry', 200, w.hqPos(0));
    const ids = units.map((u) => u.id);
    const pos = target([units[0]]);
    expect(run({ type: 'unitOrder', unitIds: ids, order: 'attackMove', pos })).toEqual({ ok: true });
    expect(units.every((u) => u.manual?.type === 'attackMove')).toBe(true);
    expect(run({ type: 'unitOrder', unitIds: ids, order: 'moveHold', pos, queue: true })).toEqual({ ok: true });
    expect(units.every((u) => u.queue.length === 1)).toBe(true);
    expect(run({ type: 'unitOrder', unitIds: ids, order: 'hold' })).toEqual({ ok: true });
    expect(units.every((u) => u.manual?.type === 'hold')).toBe(true);
    expect(run({ type: 'unitOrder', unitIds: ids, order: 'retreat' })).toEqual({ ok: true });
    expect(units.every((u) => u.manual?.type === 'retreat')).toBe(true);
    expect(run({ type: 'unitOrder', unitIds: ids, order: 'resume' })).toEqual({ ok: true });
    expect(units.every((u) => u.manual === null)).toBe(true);
    const foe = w.spawnUnit(1, 'infantry', { ...pos }, w.factions[1].fronts[0].id);
    expect(run({ type: 'focus', unitIds: ids, targetId: foe.id })).toEqual({ ok: true });
    expect(units.every((u) => u.manual?.type === 'focus')).toBe(true);
  });

  it('units that cannot obey are left out and counted; the rest obey', () => {
    const units = crowd('infantry', 120, w.hqPos(0));
    const pos = target([units[0]]);
    for (const u of units.slice(0, 7)) u.routing = true;
    // Dead, foreign and repeated ids are not part of the order.
    const foe = w.spawnUnit(1, 'infantry', { ...pos }, w.factions[1].fronts[0].id);
    const ids = [...units.map((u) => u.id), units[50].id, foe.id, 99999999];
    expect(run({ type: 'unitOrder', unitIds: ids, order: 'move', pos })).toEqual({ ok: true, skipped: { of: 120, routing: 7, unreachable: 0 } });
    expect(units.slice(0, 7).every((u) => u.manual === null)).toBe(true);
    expect(dests(units.slice(7)).length).toBe(113);
    expect(foe.manual).toBeNull();
    // Retreat is the one order routing units take.
    expect(run({ type: 'unitOrder', unitIds: ids, order: 'retreat' })).toEqual({ ok: true });
    for (const u of units) u.routing = true;
    expect(run({ type: 'unitOrder', unitIds: ids, order: 'move', pos })).toEqual({ ok: false, reason: 'ROUTING' });
  });

  it('a unit with no ground near the point is reported, the others go', () => {
    const squads = crowd('infantry', 30, w.hqPos(0));
    const tanks = crowd('medium_tank', 10, w.hqPos(0), 14);
    // A point a squad can stand on and no tank can get near (nor near any slot of the block round it).
    const tankNav = w.navFor(tanks[0]);
    const tankGround = tankNav.regionFrom(tanks[0].pos);
    let pos: V2 | null = null;
    for (let x = 160; x < w.terrain.width - 160 && !pos; x += 24) for (let z = 160; z < w.terrain.depth - 160 && !pos; z += 24) {
      const p = { x, z };
      if (!tankNav.reachableNear(p, tankGround, 200) && standPoint(w, squads[0], p).verdict === 'ok') pos = p;
    }
    if (!pos) {
      // No such ground on this map: the contract itself, on a point nobody reaches.
      const g = groupGoals(w, squads, { x: -5000, z: -5000 });
      expect(g.goals.size + g.unreachable.length).toBe(squads.length);
      return;
    }
    const out = run({ type: 'unitOrder', unitIds: [...squads, ...tanks].map((u) => u.id), order: 'move', pos });
    expect(out.ok).toBe(true);
    const skipped = out.ok ? out.skipped : undefined;
    expect(skipped?.of).toBe(40);
    expect(skipped?.routing).toBe(0);
    expect(skipped?.unreachable).toBeGreaterThanOrEqual(10);
    const left = [...squads, ...tanks].filter((u) => u.manual === null);
    expect(left.length).toBe(skipped!.unreachable);
    expect(tanks.every((u) => u.manual === null)).toBe(true);
    // Nobody can: the order fails and says why.
    expect(run({ type: 'unitOrder', unitIds: tanks.map((u) => u.id), order: 'move', pos })).toEqual({ ok: false, reason: 'UNREACHABLE' });
  });
});

describe('the player is told (ui/orderSkipped.ts)', () => {
  it('says how many could not obey and why, in both languages', () => {
    const g = globalThis as { document?: unknown };
    const had = g.document;
    // setLang tags <html lang>; give the node test a stand-in document.
    if (!had) g.document = { documentElement: {} };
    try {
      setLang('en');
      expect(orderSkippedText({ of: 200, routing: 3, unreachable: 5 })).toBe('8 of 200 units could not obey (3 routing, 5 cannot reach it)');
      expect(orderSkippedText({ of: 200, routing: 0, unreachable: 5 })).toBe('5 of 200 units could not obey (5 cannot reach it)');
      setLang('zh');
      expect(orderSkippedText({ of: 200, routing: 3, unreachable: 5 })).toBe('200 支部队中有 8 支无法执行命令（溃退 3，无法到达 5）');
    } finally {
      if (!had) delete g.document;
    }
  });
});
