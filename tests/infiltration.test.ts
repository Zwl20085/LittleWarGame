import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch, step, type Match } from '../src/sim/sim';
import { speedOf } from '../src/sim/movement';
import { infiltrationReports, inRear, reportInfiltrators, updateInfiltration } from '../src/sim/infiltration';
import { holdsLine, INFILTRATION_AB, segmentsCross, updateZoc, type ZocContact } from '../src/sim/zoc';
import type { Unit } from '../src/sim/types';
import { dist, headingTo, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 3.0 sparse fronts (V30_SPEC §11): zone of control, line crossings, pickets, reaction group, rear screen and hunts. */
function setup(seconds: number): Match {
  const match = createMatch(loadGameData(), {
    mapId: 'generated', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true,
  });
  for (let i = 0; i < seconds * match.world.tickHz; i++) {
    step(match);
    match.world.fx.length = 0;
  }
  return match;
}

/** A passable point at least `clear` m from every unit and capital (nothing else interferes there). */
function emptySpot(world: World, clear = 700): V2 {
  const nav = world.nav(false, 35);
  for (let x = 300; x < world.terrain.width - 300; x += 100) {
    for (let z = 300; z < world.terrain.depth - 300; z += 100) {
      const p = { x, z };
      if (!nav.passable(p)) continue;
      if (world.factions.some((f) => dist(world.hqPos(f.id), p) < clear)) continue;
      if (world.aliveUnits.some((u) => dist(u.pos, p) < clear)) continue;
      // The neighbourhood must be passable too (the scenarios place units up to ±150 m around it).
      if ([[150, 0], [-150, 0], [0, 150], [0, -150]].every(([dx, dz]) => nav.passable({ x: x + dx, z: z + dz }))) return p;
    }
  }
  throw new Error('no empty spot');
}

function spawn(world: World, owner: number, id: string, p: V2): Unit {
  const at = world.nav(false, 35).nearestPassable(p, 30) ?? p;
  const u = world.spawnUnit(owner, id, at);
  u.behavior = 'advance';
  return u;
}

/** An intruder: a unit on a manual order (it holds no line of its own). */
function intruder(world: World, owner: number, p: V2): Unit {
  const u = spawn(world, owner, 'infantry', p);
  u.manual = { type: 'hold', pos: { ...u.pos } };
  return u;
}

const at = (p: V2, dx: number, dz: number): V2 => ({ x: p.x + dx, z: p.z + dz });

afterEach(() => {
  INFILTRATION_AB.on = true;
});

describe('zone of control (zoc.ts)', () => {
  it('slows an enemy within zoc_m of a line unit to half speed, reveals it, and leaves one farther out alone', () => {
    const { world } = setup(3);
    const r = world.data.rules.infiltration;
    const p = emptySpot(world);
    const h = spawn(world, 0, 'infantry', p);
    const m = intruder(world, 1, at(p, 120, 0));
    const far = intruder(world, 1, at(p, r.zoc_m + 120, 0));
    expect(holdsLine(h)).toBe(true);
    expect(holdsLine(m)).toBe(false);
    world.spatial.rebuild(world.aliveUnits);
    const before = speedOf(world, m, 0);
    const out: ZocContact[] = [];
    updateZoc(world, out);
    expect(m.zocUntil).toBeGreaterThan(world.time);
    expect(far.zocUntil).toBe(0);
    expect(speedOf(world, m, 0)).toBeCloseTo(before * r.zoc_speed_mul, 6);
    expect(world.visibleTo[0].has(m.id)).toBe(true);
    expect(out.some((c) => c.holder === h && c.intruder === m && !c.crossed)).toBe(true);
  });

  it('is off with the lab switch', () => {
    const match = setup(3);
    const { world } = match;
    const p = emptySpot(world);
    spawn(world, 0, 'infantry', p);
    const m = intruder(world, 1, at(p, 100, 0));
    world.spatial.rebuild(world.aliveUnits);
    INFILTRATION_AB.on = false;
    updateInfiltration(world);
    expect(m.zocUntil).toBe(0);
  });

  it('counts crossing the segment between two line units closer than contact_gap_m as a line crossing', () => {
    const { world } = setup(3);
    const p = emptySpot(world);
    spawn(world, 0, 'infantry', at(p, 0, -100));
    spawn(world, 0, 'infantry', at(p, 0, 100));
    const m = intruder(world, 1, at(p, -60, 0));
    const out: ZocContact[] = [];
    world.spatial.rebuild(world.aliveUnits);
    updateZoc(world, out);
    expect(out.some((c) => c.intruder === m && !c.crossed)).toBe(true);
    m.pos = at(p, 60, 0);
    world.spatial.rebuild(world.aliveUnits);
    updateZoc(world, out);
    expect(out.some((c) => c.intruder === m && c.crossed)).toBe(true);
    expect(segmentsCross(at(p, -1, 0), at(p, 1, 0), at(p, 0, -1), at(p, 0, 1))).toBe(true);
  });

  it('a gap wider than contact_gap_m is no line (no crossing)', () => {
    const { world } = setup(3);
    const p = emptySpot(world);
    spawn(world, 0, 'infantry', at(p, 0, -140));
    spawn(world, 0, 'infantry', at(p, 0, 140));
    const m = intruder(world, 1, at(p, -40, -40));
    const out: ZocContact[] = [];
    world.spatial.rebuild(world.aliveUnits);
    updateZoc(world, out);
    m.pos = at(p, 40, -40);
    world.spatial.rebuild(world.aliveUnits);
    updateZoc(world, out);
    expect(out.some((c) => c.intruder === m)).toBe(true);
    expect(out.some((c) => c.intruder === m && c.crossed)).toBe(false);
  });
});

describe('infiltrators behind the line (infiltration.ts; who answers: lastBattle60.test.ts)', () => {
  /** Own ground 450–800 m from faction 0's capital, away from the map edge. */
  function ownRearSpot(match: Match): V2 {
    const world = match.world;
    const hq = world.hqPos(0);
    const nav = world.nav(false, 35);
    for (let d = 450; d <= 800; d += 50) {
      for (let k = 0; k < 24; k++) {
        const a = (k / 24) * Math.PI * 2;
        const p = { x: hq.x + Math.cos(a) * d, z: hq.z + Math.sin(a) * d };
        if (world.terrain.inBounds(p.x, p.z) && nav.passable(p) && inRear(world, world.factions[0], p)) return p;
      }
    }
    throw new Error('no own rear ground');
  }

  it('reports infiltrators in its rear and logs the alert', () => {
    const match = setup(60);
    const { world } = match;
    const r = world.data.rules.infiltration;
    const f = world.factions[0];
    const p = ownRearSpot(match);
    const home = headingTo(p, world.hqPos(0));
    const squads = [0, 1, 2, 3].map((i) => intruder(world, 1, at(p, Math.cos(home) * i * 12, Math.sin(home) * i * 12)));
    expect(squads.every((u) => inRear(world, f, u.pos))).toBe(true);
    world.spatial.rebuild(world.aliveUnits);
    reportInfiltrators(world);
    const rep = infiltrationReports(f).find((x) => x.noted && x.ids.includes(squads[0].id)); // (other sides may be reported too)
    expect(rep).toBeDefined();
    expect(rep!.value).toBeGreaterThanOrEqual(r.report_min_value);
    expect(squads.every((u) => rep!.ids.includes(u.id))).toBe(true);
    const log = world.log.find((l) => l.key === 'log.infiltrator' && l.faction === 0);
    expect(log?.severity).toBe('alert');
    expect(typeof log?.params.x).toBe('number');
  });

  it('ignores enemies at the line (not in the rear) and its own units', () => {
    const match = setup(60);
    const { world } = match;
    const f = world.factions[0];
    const p = ownRearSpot(match);
    intruder(world, 0, p);
    world.spatial.rebuild(world.aliveUnits);
    reportInfiltrators(world);
    expect(infiltrationReports(f).length).toBe(0);
    const enemyHq = world.hqPos(1);
    expect(inRear(world, f, enemyHq)).toBe(false);
  });
});
