import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { CommandBus, type Command, type CommandOutcome } from '../src/sim/commands';
import { AXIS, cancelAxisTask, openAxisTask, reinforceAxis, stepAxisTasks } from '../src/sim/drawnAxis';
import { cancelDefenceLine, layoutDefenceLine, openDefenceLine, planDrawnLines } from '../src/sim/drawnLines';
import { attackAxes, defenceLines, DEFENCE_TEMPLATES, DRAWN, drawnLineNear, TEMPLATE_RULES, type DefenceTemplate } from '../src/sim/drawnOrders';
import { bayCostP } from '../src/sim/fieldworks';
import { tierRules } from '../src/sim/minefields';
import { wireCost } from '../src/sim/wire';
import { createMatch, step, type Match } from '../src/sim/sim';
import { jobOf, structureDef, structureSiteOk } from '../src/sim/structures';
import { Ground } from '../src/sim/terrain';
import type { Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 6.0 stage B: drawn defence lines and attack arrows (src/sim/drawnOrders.ts, drawnLines.ts, drawnAxis.ts). */
const data = loadGameData();
let match: Match;
let w: World;
let bus: CommandBus;
let ground: { mid: V2; facing: number };
/** Stock at the start of each test (under the economy caps: a refund never lifts the stock above them). */
const BANK = 1000;

const run = (cmd: Command, actor = 0): CommandOutcome => {
  let out: CommandOutcome = { ok: true };
  bus.onResult = (_e, o) => { out = o; };
  bus.issue(match, actor, cmd);
  bus.flush(match);
  return out;
};
const fails = (cmd: unknown, reason: string): void => expect(run(cmd as Command)).toEqual({ ok: false, reason });

/** Open, dry, gentle ground near faction 0's capital: 240 m along the line, 90 m deep (the generated map has little more in one piece). */
function openGround(world: World): { mid: V2; facing: number } {
  const hq = world.hqPos(0);
  const t = world.terrain;
  const on = (mid: V2, f: number, ahead: number, along: number): boolean => t.inBounds(mid.x + Math.cos(f) * ahead - Math.sin(f) * along, mid.z + Math.sin(f) * ahead + Math.cos(f) * along);
  // With the 6.0 rivers (45-140 m of water, riverProfile.ts) few such fields are left on this map: every place round
  // the capital is tried facing eight ways. The tests draw up to 400 m ahead of the line and 200 m behind it.
  for (let r = 260; r < 2400; r += 20) for (let a = 0; a < Math.PI * 2; a += 0.05) for (let f = 0; f < 8; f++) {
    const facing = (f * Math.PI) / 4;
    const mid = { x: hq.x + Math.cos(a) * r, z: hq.z + Math.sin(a) * r };
    if (!on(mid, facing, 410, 50) || !on(mid, facing, 290, 0) || !on(mid, facing, 210, -40) || !on(mid, facing, -210, 0) || !on(mid, facing, -110, 100) || !on(mid, facing, -70, -100)) continue;
    let ok = true;
    for (let s = -45; s <= 45 && ok; s += 15) for (let l = -120; l <= 120 && ok; l += 15) {
      const p = { x: mid.x + Math.cos(facing) * s - Math.sin(facing) * l, z: mid.z + Math.sin(facing) * s + Math.cos(facing) * l };
      const g = t.groundAt(p.x, p.z);
      ok = g !== Ground.Water && g !== Ground.Ford && g !== Ground.Road && g !== Ground.Forest && t.buildingH(p.x, p.z) === 0 && g !== Ground.Town && t.slopeAt(p.x, p.z) < 13;
    }
    if (ok && structureSiteOk(world, mid)) return { mid, facing };
  }
  throw new Error('no open ground on the test map');
}

/** A point `along` m along the test line and `ahead` m toward the enemy side. */
const at = (along: number, ahead = 0): V2 => ({
  x: ground.mid.x - Math.sin(ground.facing) * along + Math.cos(ground.facing) * ahead,
  z: ground.mid.z + Math.cos(ground.facing) * along + Math.sin(ground.facing) * ahead,
});
const line = (half = 80): V2[] => [at(-half), at(0), at(half)];

function spawn(id: string, p: V2): Unit {
  return w.spawnUnit(0, id, p, w.factions[0].fronts[0].id);
}

beforeAll(() => {
  match = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 3, difficulty: 'normal', playerSlot: 0, armyScale: 1 }); // seed 3: open fields near the capital (seed 7 has none of this size with the 6.0 rivers)
  w = match.world;
  bus = new CommandBus();
  ground = openGround(w);
}, 120_000);

beforeEach(() => {
  for (const u of w.units.values()) u.hp = 0;
  w.removeDead();
  w.forts.length = 0;
  w.tick += w.tickHz * 40;
  const f = w.factions[0];
  f.p = f.m = BANK;
  f.drawn = undefined;
  f.command.tasks.list = [];
});

// First in the file: the match is young (later the emptied capital's home guard calls every unit in).
describe('drawn orders in the running sim', () => {
  it('in the running sim the engineers walk to the sites and build; an arrow force marches', () => {
    const f = w.factions[0];
    const engs = [spawn('engineer', at(30, -25)), spawn('engineer', at(40, -25))];
    const squad = spawn('infantry', at(-40, -30));
    expect(run({ type: 'drawDefenceLine', points: line(), template: 'gunLine', unitIds: engs.map((u) => u.id) })).toEqual({ ok: true });
    expect(run({ type: 'drawAttackArrow', points: [at(-40, 0), at(-40, 200)], unitIds: [squad.id] })).toEqual({ ok: true });
    const from = { ...squad.pos };
    let worked = 0;
    for (let i = 0; i < w.tickHz * 60 && !w.result; i++) {
      step(match);
      worked = Math.max(worked, engs.filter((u) => u.status.startsWith('status.building')).length);
      if (worked > 0 && Math.hypot(squad.pos.x - from.x, squad.pos.z - from.z) > 20) break;
    }
    expect(worked).toBeGreaterThan(0);
    expect(f.drawn!.lines[0].state).toBe('building');
    expect(engs.every((u) => u.opRole === 'line')).toBe(true);
    expect(Math.hypot(squad.pos.x - from.x, squad.pos.z - from.z)).toBeGreaterThan(20);
    expect(['forming', 'active']).toContain(f.command.tasks.list.find((t) => t.kind === 'axis')!.state);
  });
});

describe('drawn defence line: validation', () => {
  it('refuses malformed, short, long, off-map and unaffordable lines with the reason', () => {
    fails({ type: 'drawDefenceLine', points: 'x', template: 'trench1' }, 'BAD_VALUE');
    fails({ type: 'drawDefenceLine', points: [at(0)], template: 'trench1' }, 'BAD_VALUE');
    fails({ type: 'drawDefenceLine', points: [at(0), { x: NaN, z: 0 }], template: 'trench1' }, 'BAD_VALUE');
    fails({ type: 'drawDefenceLine', points: line(), template: 'moat' }, 'BAD_VALUE');
    fails({ type: 'drawDefenceLine', points: line(), template: 'trench1', flip: 1 }, 'BAD_VALUE');
    fails({ type: 'drawDefenceLine', points: Array.from({ length: DRAWN.maxPoints + 1 }, (_, i) => at(i * 5)), template: 'trench1' }, 'BAD_VALUE');
    fails({ type: 'drawDefenceLine', points: [at(0), at(DRAWN.minLineM - 10)], template: 'trench1' }, 'LINE_SHORT');
    fails({ type: 'drawDefenceLine', points: [at(0), { x: -50, z: at(0).z }], template: 'trench1' }, 'OUT_OF_BOUNDS');
    const far = { x: w.terrain.width - 10, z: w.terrain.depth - 10 };
    fails({ type: 'drawDefenceLine', points: [{ x: 10, z: 10 }, far, { x: 10, z: w.terrain.depth - 10 }], template: 'trench1' }, 'LINE_LONG');
    const f = w.factions[0];
    f.p = 1;
    fails({ type: 'drawDefenceLine', points: line(), template: 'trench1' }, 'INSUFFICIENT_P');
    f.p = BANK;
    f.m = 1;
    fails({ type: 'drawDefenceLine', points: line(), template: 'gunLine' }, 'INSUFFICIENT_M');
    expect(f.drawn?.lines ?? []).toHaveLength(0);
    expect(f.p).toBe(BANK);
  });

  it('refuses a line with no buildable site and marks bad segments in the layout', () => {
    let water: V2 | null = null;
    const t = w.terrain;
    for (let x = 20; x < t.width - 120 && !water; x += 20) for (let z = 20; z < t.depth - 20 && !water; z += 20) {
      let all = true;
      for (let d = 0; d <= 80 && all; d += 10) all = t.groundAt(x + d, z) === Ground.Water;
      if (all) water = { x, z };
    }
    if (!water) return; // the map has no 80 m of open water in a row
    const pts = [water, { x: water.x + 80, z: water.z }];
    const lay = layoutDefenceLine(w, 0, pts, 'gunLine');
    expect(lay.okSites).toBe(0);
    expect(lay.segments[0]).toMatchObject({ ok: false, reason: 'BAD_TERRAIN' });
    fails({ type: 'drawDefenceLine', points: pts, template: 'gunLine' }, 'BAD_SITE');
  });

  it('marks a segment on hostile ground', () => {
    const lay = layoutDefenceLine(w, 0, line(), 'trench1', { ownerAt: () => 1 });
    expect(lay.segments.every((s) => !s.ok && s.reason === 'ENEMY_GROUND')).toBe(true);
    expect(lay.okSites).toBe(0);
  });
});

describe('drawn defence line: templates', () => {
  const count = (t: DefenceTemplate, kind: string): number => layoutDefenceLine(w, 0, line(), t).sites.filter((s) => s.ok && s.kind === kind).length;

  it('every template lays out the works its table row names, priced from the works tables', () => {
    for (const t of DEFENCE_TEMPLATES) {
      const lay = layoutDefenceLine(w, 0, line(), t);
      const rule = TEMPLATE_RULES[t];
      expect(lay.lengthM).toBeCloseTo(160, 3);
      expect(lay.segments.every((s) => s.ok)).toBe(true);
      expect(lay.okSites, t).toBeGreaterThan(0);
      const kinds = new Set(lay.sites.map((s) => s.kind));
      expect(kinds.has('trench'), t).toBe(rule.trench > 0);
      expect(kinds.has('minefield'), t).toBe(rule.minesAheadM !== null);
      for (const e of [...rule.every, ...rule.ends]) expect(kinds.has(e.kind), `${t} ${e.kind}`).toBe(true);
      // Price = the sum of the sites' table prices.
      let p = 0;
      let m = 0;
      for (const s of lay.sites) {
        if (!s.ok) continue;
        if (s.kind === 'trench') p += bayCostP(w, s.start!, s.end!);
        else if (s.kind === 'minefield') { p += tierRules(w)!.minefield.cost_p; m += tierRules(w)!.minefield.cost_m; }
        else if (s.kind === 'wire') { const c = wireCost(w, Math.hypot(s.end!.x - s.start!.x, s.end!.z - s.start!.z)); p += c.p; m += c.m; }
        else { p += structureDef(w, s.kind).cost_p; m += structureDef(w, s.kind).cost_m; }
      }
      expect(lay.costP).toBeCloseTo(p, 6);
      expect(lay.costM).toBeCloseTo(m, 6);
      expect(lay.laterM > 0, t).toBe(rule.trench > 1);
    }
  });

  it('counts: bays cover the line, works stand at their intervals, strongpoints at both ends', () => {
    const bays = layoutDefenceLine(w, 0, line(), 'trench1').sites;
    const dug = bays.reduce((s, b) => s + Math.hypot(b.end!.x - b.start!.x, b.end!.z - b.start!.z), 0);
    expect(dug).toBeGreaterThan(130);
    expect(dug).toBeLessThan(210);
    expect(bays.every((b) => b.level === 1)).toBe(true);
    expect(layoutDefenceLine(w, 0, line(), 'trench3').sites.every((b) => b.level === 3)).toBe(true);
    expect(count('trenchMg', 'pillbox')).toBe(2); // 160 m: at 45 and 135
    expect(count('obstacle', 'minefield')).toBe(2); // two 80 m segments, 48 m fields
    expect(count('gunLine', 'pillbox')).toBe(2); // at 35 and 105
    expect(count('gunLine', 'at_emplacement')).toBe(1); // at 140
    expect(count('strongpoint', 'bunker')).toBe(2);
    expect(count('strongpoint', 'pillbox')).toBe(4);
    expect(count('strongpoint', 'at_emplacement')).toBe(2);
    // Works face the enemy side: away from the capital, and the other way when flipped.
    const a = layoutDefenceLine(w, 0, line(), 'gunLine');
    const b = layoutDefenceLine(w, 0, line(), 'gunLine', { flip: true });
    expect(a.side).toBe(-b.side);
    const hq = w.hqPos(0);
    const s0 = a.sites[0];
    expect(Math.cos(s0.facing) * (s0.pos.x - hq.x) + Math.sin(s0.facing) * (s0.pos.z - hq.z)).toBeGreaterThan(0);
  });
});

describe('drawn defence line: the works order', () => {
  it('charges the price, starts sites, gives engineers jobs, reports progress and done', () => {
    const f = w.factions[0];
    const engs = [spawn('engineer', at(0, -30)), spawn('engineer', at(20, -30)), spawn('engineer', at(-20, -30))];
    const lay = layoutDefenceLine(w, 0, line(), 'trenchMg');
    expect(run({ type: 'drawDefenceLine', points: line(), template: 'trenchMg' })).toEqual({ ok: true });
    const l = f.drawn!.lines[0];
    expect(f.p).toBeCloseTo(BANK - lay.costP, 6);
    expect(f.m).toBeCloseTo(BANK - lay.costM, 6);
    expect(l).toMatchObject({ template: 'trenchMg', state: 'planned', sites: lay.okSites, built: 0, manual: true });
    expect(l.escrowP).toBeCloseTo(lay.costP, 6);
    // HQ thinks: sites start out of the escrow (no second charge), nearest free engineers take them.
    const p0 = f.p;
    for (let i = 0; i < 6; i++) { w.tick += w.tickHz * 5; planDrawnLines(w, f); }
    expect(f.p).toBe(p0);
    const forts = w.forts.filter((x) => x.owner === 0);
    expect(forts.some((x) => x.kind === 'pillbox')).toBe(true);
    expect(forts.some((x) => x.kind === 'trench')).toBe(true);
    expect(l.state).toBe('building');
    expect(engs.filter((u) => jobOf(w, u) !== null).length).toBeGreaterThan(0);
    expect(l.escrowP).toBeLessThan(lay.costP);
    // The works get built: the order follows and ends done.
    for (let i = 0; i < 40 && l.state !== 'done'; i++) {
      for (const x of w.forts) x.progress = 1;
      w.tick += w.tickHz * 5;
      planDrawnLines(w, f);
    }
    expect(l.state).toBe('done');
    expect(l.built).toBe(l.sites);
    expect(l.escrowP).toBeCloseTo(0, 6);
    expect(l.escrowM).toBeCloseTo(0, 6);
    expect(w.forts.filter((x) => x.kind === 'pillbox').length).toBe(2);
  });

  it('a levelled trench template orders its bays to that level (beltPlan raises them)', () => {
    const f = w.factions[0];
    expect(openDefenceLine(w, f, { points: line(), template: 'trench3', manual: false }).ok).toBe(true);
    for (let i = 0; i < 10; i++) { w.tick += w.tickHz * 5; planDrawnLines(w, f); for (const x of w.forts) x.progress = 1; }
    const bays = w.forts.filter((x) => x.kind === 'trench');
    expect(bays.length).toBeGreaterThan(5);
    expect(bays.every((b) => b.goal === 2)).toBe(true);
    // Dug, but not yet at level 3: the order is not done.
    expect(f.drawn!.lines[0].state).not.toBe('done');
    for (const b of bays) b.tier = 2;
    w.tick += w.tickHz * 5;
    planDrawnLines(w, f);
    expect(f.drawn!.lines[0].state).toBe('done');
  });

  it('the player may put selected engineers on a line', () => {
    const f = w.factions[0];
    const far = spawn('engineer', at(0, -200));
    const rifle = spawn('infantry', at(0, -40));
    far.manual = { type: 'hold', pos: { ...far.pos } };
    expect(run({ type: 'drawDefenceLine', points: line(), template: 'gunLine', unitIds: [far.id, rifle.id] })).toEqual({ ok: true });
    const l = f.drawn!.lines[0];
    expect(l.engineers).toEqual([far.id]);
    expect(far.manual).toBeNull();
    fails({ type: 'assignLineEngineers', lineId: l.id, unitIds: [rifle.id] }, 'NO_ENGINEER');
    fails({ type: 'assignLineEngineers', lineId: 99, unitIds: [far.id] }, 'NO_ORDER');
    fails({ type: 'assignLineEngineers', lineId: l.id, unitIds: 'all' }, 'BAD_VALUE');
    w.tick += w.tickHz * 5;
    planDrawnLines(w, f);
    expect(jobOf(w, far)).not.toBeNull();
  });

  it('without engineers the order says so', () => {
    const f = w.factions[0];
    // Away from the capital's labour detachments.
    openDefenceLine(w, f, { points: line(), template: 'gunLine', manual: true });
    w.tick += w.tickHz * 5;
    planDrawnLines(w, f);
    const l = f.drawn!.lines[0];
    if (l.state === 'blocked') expect(l.reason).toBe('noEngineer');
    else expect(l.state).toBe('building'); // the rear's labour took it
  });

  it('cancel refunds everything not begun; begun works stay and are not refunded', () => {
    const f = w.factions[0];
    // Before the HQ looked at it: the whole price comes back.
    run({ type: 'drawDefenceLine', points: line(), template: 'gunLine' });
    expect(f.m).toBeLessThan(BANK);
    expect(run({ type: 'cancelDefenceLine', lineId: f.drawn!.lines[0].id })).toEqual({ ok: true });
    expect(f.p).toBeCloseTo(BANK, 6);
    expect(f.m).toBeCloseTo(BANK, 6);
    expect(f.drawn!.lines).toHaveLength(0);
    fails({ type: 'cancelDefenceLine', lineId: 1 }, 'NO_ORDER');
    fails({ type: 'cancelDefenceLine', lineId: 1.5 }, 'BAD_VALUE');
    // Sites started but untouched are withdrawn and refunded too.
    run({ type: 'drawDefenceLine', points: line(), template: 'gunLine' });
    const l = f.drawn!.lines[0];
    w.tick += w.tickHz * 5;
    planDrawnLines(w, f);
    const started = w.forts.filter((x) => x.owner === 0 && x.hp > 0);
    expect(started.length).toBeGreaterThan(0);
    // One of them was begun.
    started[0].progress = 0.4;
    const begun = structureDef(w, started[0].kind as 'pillbox');
    run({ type: 'cancelDefenceLine', lineId: l.id });
    expect(f.p).toBeCloseTo(BANK - begun.cost_p, 6);
    expect(f.m).toBeCloseTo(BANK - begun.cost_m, 6);
    expect(started[0].hp).toBeGreaterThan(0);
    expect(started.slice(1).every((x) => x.hp === 0)).toBe(true);
  });

  it('is a line to man: the accessor and the zone rule see it until it is cancelled', () => {
    const f = w.factions[0];
    openDefenceLine(w, f, { points: line(), template: 'trench1', manual: true });
    const v = defenceLines(w, 0);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ template: 'trench1', state: 'planned', man: true });
    expect(v[0].facings).toHaveLength(2);
    expect(defenceLines(null, f)[0].id).toBe(v[0].id);
    expect(drawnLineNear(f, at(50, 20), 80)).toBe(true);
    expect(drawnLineNear(f, at(50, 400), 80)).toBe(false);
    cancelDefenceLine(w, f, v[0].id);
    expect(defenceLines(w, 0)).toHaveLength(0);
    expect(drawnLineNear(f, at(50, 20), 80)).toBe(false);
  });
});

describe('drawn attack arrow', () => {
  const arrow = (): V2[] => [at(0, -20), at(0, 280)];
  const squads = (n: number): Unit[] => Array.from({ length: n }, (_, i) => spawn('infantry', at(-60 + i * 12, -60)));
  const tick = (s: number): void => { w.tick += w.tickHz * s; stepAxisTasks(w, w.factions[0]); };

  it('validation: shape, map, length, force', () => {
    const ids = squads(3).map((u) => u.id);
    fails({ type: 'drawAttackArrow', points: [at(0)], unitIds: ids }, 'BAD_VALUE');
    fails({ type: 'drawAttackArrow', points: [at(0), { x: 1, z: Infinity }], unitIds: ids }, 'BAD_VALUE');
    fails({ type: 'drawAttackArrow', points: arrow(), unitIds: [1.5] }, 'BAD_VALUE');
    fails({ type: 'drawAttackArrow', points: Array.from({ length: DRAWN.maxAxisPoints + 1 }, (_, i) => at(i * 30)), unitIds: ids }, 'BAD_VALUE');
    fails({ type: 'drawAttackArrow', points: [at(0), at(DRAWN.minAxisM - 20)], unitIds: ids }, 'AXIS_SHORT');
    fails({ type: 'drawAttackArrow', points: [at(0), { x: w.terrain.width + 40, z: 10 }], unitIds: ids }, 'OUT_OF_BOUNDS');
    // Somebody else's units, or none at the tail: no force.
    const theirs = w.spawnUnit(1, 'infantry', at(0, -80), w.factions[1].fronts[0].id);
    fails({ type: 'drawAttackArrow', points: arrow(), unitIds: [theirs.id] }, 'NO_FORCE');
    for (const u of w.units.values()) u.hp = 0;
    w.removeDead();
    fails({ type: 'drawAttackArrow', points: arrow() }, 'NO_FORCE');
    fails({ type: 'cancelAttackArrow', taskId: 77 }, 'NO_ORDER');
    expect(w.factions[0].command.tasks.list).toHaveLength(0);
  });

  it('one task with the selected units as its force; forming -> active -> done; units go back', () => {
    const f = w.factions[0];
    const us = squads(4);
    const other = spawn('infantry', at(80, -60));
    us[0].taskId = 42; // its previous owner task keeps it on its roll
    expect(run({ type: 'drawAttackArrow', points: arrow(), unitIds: us.map((u) => u.id) })).toEqual({ ok: true });
    const tasks = f.command.tasks.list.filter((t) => t.kind === 'axis');
    expect(tasks).toHaveLength(1);
    const t = tasks[0];
    expect(t).toMatchObject({ kind: 'axis', state: 'forming', need: 4, assigned: 4, manual: true, owner: 'hq' });
    expect([...t.force!].sort()).toEqual(us.map((u) => u.id).sort());
    expect(t.axis).toHaveLength(2);
    expect(t.pos).toEqual(t.axis![1]);
    // Forming: the arrow is a party (6.0 P1): every unit carries the arrow's intent to its own slot at the tail, no manual order.
    expect(t.party).toBeTruthy();
    expect(t.mission).toBe('arrow');
    for (const u of us) { expect(u.manual).toBeNull(); expect(u.intent).toMatchObject({ owner: 'arrow', missionId: t.id, stance: 'march' }); }
    expect(new Set(us.map((u) => `${u.intent!.goal.x.toFixed(1)},${u.intent!.goal.z.toFixed(1)}`)).size).toBe(4);
    expect(other.intent).toBeUndefined();
    const view = attackAxes(f)[0];
    expect(view).toMatchObject({ id: t.id, state: 'forming', need: 4, manual: true });
    expect(view.points[0]).toEqual(t.axis![0]);
    tick(2);
    expect(t.state).toBe('forming');
    // The body is at the tail: it goes; its party is aimed at the objective as an assault (the front planner plans it from here: ops60.test.ts).
    for (const u of us) { const d = u.intent!.goal; u.pos.x = d.x; u.pos.z = d.z; }
    tick(2);
    expect(t.state).toBe('active');
    expect(t.party!.order.kind).toBe('attack');
    expect(t.party!.posture).toBe('assault');
    expect(Math.hypot(t.party!.targetPos.x - t.pos!.x, t.party!.targetPos.z - t.pos!.z)).toBeLessThan(1);
    for (const u of us) expect(u.intent?.owner).toBe('arrow');
    // No progress for long: blocked, reported; it goes on when the advance moves again.
    tick(2);
    tick(AXIS.stallS + 2);
    expect(t).toMatchObject({ state: 'blocked', reason: 'stalled' });
    for (const u of us) { u.pos.x += Math.cos(ground.facing) * 40; u.pos.z += Math.sin(ground.facing) * 40; }
    tick(2);
    expect(t.state).toBe('active');
    // On the objective, no enemy there: done, the units are their owners' again.
    us.forEach((u, k) => { u.pos.x = t.pos!.x + k * 6; u.pos.z = t.pos!.z; });
    tick(2);
    expect(t.state).toBe('done');
    for (const u of us) { expect(u.manual).toBeNull(); expect(u.intent).toBeUndefined(); }
    expect(us[0].taskId).toBe(42);
    // It stays on the board a while (the map shows how it ended), then leaves.
    expect(f.command.tasks.list).toContain(t);
    tick(AXIS.keepS + 2);
    expect(f.command.tasks.list.filter((x) => x.kind === 'axis')).toHaveLength(0);
  });

  it('cancel returns the units; a unit given another order leaves the force; a spent force fails', () => {
    const f = w.factions[0];
    const us = squads(5);
    const r = openAxisTask(w, f, { points: arrow(), unitIds: us.map((u) => u.id), manual: false });
    if (!r.ok) throw new Error(r.reason);
    const t = r.task;
    expect(t.manual).toBe(false);
    // The player orders one elsewhere: the task is told (one fewer).
    run({ type: 'unitOrder', unitIds: [us[0].id], order: 'move', pos: at(100, -100) });
    tick(2);
    expect(t.force).not.toContain(us[0].id);
    expect(t.assigned).toBe(4);
    expect(us[0].manual).toMatchObject({ type: 'move', hold: false });
    // Reinforced with one more.
    const extra = spawn('infantry', at(-90, -60));
    expect(reinforceAxis(w, f, t.id, [extra.id, us[1].id])).toBe(1);
    expect(t.force).toContain(extra.id);
    expect(run({ type: 'cancelAttackArrow', taskId: t.id })).toEqual({ ok: true });
    expect(t).toMatchObject({ state: 'failed', reason: 'recalled' });
    expect(f.command.tasks.list).not.toContain(t);
    for (const u of [...us.slice(1), extra]) expect(u.manual).toBeNull();
    expect(us[0].manual).not.toBeNull(); // its own order stands
    // A force that is shot away fails.
    const r2 = openAxisTask(w, f, { points: arrow(), unitIds: us.slice(1).map((u) => u.id), manual: true });
    if (!r2.ok) throw new Error(r2.reason);
    for (const u of us.slice(1)) u.hp = 0;
    w.removeDead();
    tick(2);
    expect(r2.task).toMatchObject({ state: 'failed', reason: 'lost' });
    expect(cancelAxisTask(w, f, 999)).toBe(false);
  });

  it('without named units the force comes from the front under the tail, a share of it', () => {
    const f = w.factions[0];
    const s = f.fronts[0];
    const us = squads(6);
    s.front = at(0, -30);
    const r = openAxisTask(w, f, { points: arrow(), manual: true });
    if (!r.ok) throw new Error(r.reason);
    expect(r.task.force).toHaveLength(Math.ceil(us.length * AXIS.frontShare));
    s.front = { x: 5, z: 5 };
    cancelAxisTask(w, f, r.task.id);
    expect(openAxisTask(w, f, { points: arrow(), manual: true })).toEqual({ ok: false, reason: 'NO_FORCE' });
  });
});

describe('drawn orders: plain data', () => {
  it('commands, lines and axis tasks survive structuredClone unchanged', () => {
    const f = w.factions[0];
    const us = [spawn('infantry', at(0, -50)), spawn('engineer', at(10, -50))];
    const cmds: Command[] = [
      { type: 'drawDefenceLine', points: line(), template: 'strongpoint', flip: true, unitIds: [us[1].id] },
      { type: 'assignLineEngineers', lineId: 1, unitIds: [us[1].id] },
      { type: 'drawAttackArrow', points: [at(0, -20), at(30, 40), at(0, 100)], unitIds: [us[0].id] },
      { type: 'cancelAttackArrow', taskId: 1 },
      { type: 'cancelDefenceLine', lineId: 1 },
    ];
    for (const c of cmds) expect(structuredClone(c)).toEqual(c);
    expect(run(structuredClone(cmds[0]))).toEqual({ ok: true });
    expect(run(structuredClone(cmds[2]))).toEqual({ ok: true });
    planDrawnLines(w, f);
    expect(structuredClone(f.drawn)).toEqual(f.drawn);
    const t = f.command.tasks.list.find((x) => x.kind === 'axis')!;
    expect(t.axis).toHaveLength(3);
    expect(structuredClone(t)).toEqual(t);
    expect(JSON.parse(JSON.stringify(f.drawn))).toEqual(f.drawn);
  });
});

/** Command priority (src/sim/orderPriority.ts): the player's side. */
describe('command priority: setPriority and the arrows', () => {
  it('setPriority changes the level of an arrow, a line; its units carry it; a named unit stays on an arrow of a higher level', () => {
    const f = w.factions[0];
    const a = spawn('infantry', at(-40, -30));
    const b = spawn('infantry', at(-20, -30));
    expect(run({ type: 'drawAttackArrow', points: [at(-40, 0), at(-40, 200)], unitIds: [a.id, b.id] })).toEqual({ ok: true });
    const first = attackAxes(f).find((x) => x.manual)!;
    expect(first.level).toBe('normal');
    fails({ type: 'setPriority', target: 'arrow', id: first.id, level: 'top' }, 'BAD_VALUE');
    fails({ type: 'setPriority', target: 'arrow', id: 9999, level: 'high' }, 'NO_ORDER');
    expect(run({ type: 'setPriority', target: 'arrow', id: first.id, level: 'high' })).toEqual({ ok: true });
    expect(attackAxes(f).find((x) => x.id === first.id)!.level).toBe('high');
    expect(a.intent?.level).toBe('high');
    // a second arrow of the default level naming both: they stay on the one of the higher level
    fails({ type: 'drawAttackArrow', points: [at(20, 0), at(20, 200)], unitIds: [a.id, b.id] }, 'NO_FORCE');
    expect(a.intent?.missionId).toBe(first.id);
    // an urgent one takes them
    expect(run({ type: 'drawAttackArrow', points: [at(20, 0), at(20, 200)], unitIds: [a.id, b.id], level: 'urgent' })).toEqual({ ok: true });
    expect(a.intent?.missionId).not.toBe(first.id);
    expect(a.intent?.level).toBe('urgent');
    // a line
    expect(run({ type: 'drawDefenceLine', points: line(), template: 'gunLine' })).toEqual({ ok: true });
    const l = f.drawn!.lines[0];
    expect(run({ type: 'setPriority', target: 'line', id: l.id, level: 'urgent' })).toEqual({ ok: true });
    expect(f.drawn!.lines[0].level).toBe('urgent');
    // an engineer job (a pontoon, a demolition, works) and the direct orders of a unit
    expect(run({ type: 'setPriority', target: 'job', kind: 'pontoon', id: 7, level: 'high' })).toEqual({ ok: true });
    expect(f.command.levels).toEqual({ 'job:pontoon:7': 'high' });
    fails({ type: 'setPriority', target: 'job', kind: 'nothing', id: 7, level: 'high' }, 'BAD_VALUE');
    expect(run({ type: 'setPriority', target: 'unit', id: 0, unitIds: [b.id], level: 'urgent' })).toEqual({ ok: true });
    expect(b.orderLevel).toBe('urgent');
    expect(run({ type: 'setPriority', target: 'unit', id: 0, unitIds: [b.id], level: 'normal' })).toEqual({ ok: true });
    expect(b.orderLevel).toBeUndefined();
    expect(JSON.parse(JSON.stringify(f.drawn))).toEqual(f.drawn);
  });
});
