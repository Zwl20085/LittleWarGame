import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { CommandBus, type Command, type CommandOutcome } from '../src/sim/commands';
import { DRAWN, sideNormal } from '../src/sim/drawnOrders';
import { groupOf, setTask, thinkGroups } from '../src/sim/groups/battleGroups';
import { thinkPlayerOrders } from '../src/sim/groups/playerOrders';
import { createMatch, step, type Match } from '../src/sim/sim';
import { structureSiteOk } from '../src/sim/structures';
import { Ground } from '../src/sim/terrain';
import type { Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 6.0 stage B: drawn defence lines and attack arrows (src/sim/drawnOrders.ts, drawnAxis.ts, groups/playerOrders.ts). */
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
  return w.spawnUnit(0, id, p);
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
  it('an arrow force marches; the group beside a drawn line goes and holds it', () => {
    const f = w.factions[0];
    const squad = spawn('infantry', at(-40, -30));
    const line2 = [0, 1, 2].map((i) => spawn('infantry', at(i * 15, -110)));
    thinkGroups(w, f);
    expect(run({ type: 'drawAttackArrow', points: [at(-40, 0), at(-40, 200)], unitIds: [squad.id] })).toEqual({ ok: true });
    expect(run({ type: 'drawDefenceLine', points: line() })).toEqual({ ok: true });
    const from = { ...squad.pos };
    for (let i = 0; i < w.tickHz * 60 && !w.result; i++) {
      step(match);
      if (Math.hypot(squad.pos.x - from.x, squad.pos.z - from.z) > 20) break;
    }
    expect(line2.every((u) => u.hp > 0)).toBe(true);
    expect(f.drawn!.lines).toHaveLength(1);
    expect(Math.hypot(squad.pos.x - from.x, squad.pos.z - from.z)).toBeGreaterThan(20);
    expect(['forming', 'active']).toContain(f.command.tasks.list[0].state);
  });
});

describe('drawn defence line: validation', () => {
  it('refuses malformed, short, long and off-map lines with the reason', () => {
    fails({ type: 'drawDefenceLine', points: 'x' }, 'BAD_VALUE');
    fails({ type: 'drawDefenceLine', points: [at(0)] }, 'BAD_VALUE');
    fails({ type: 'drawDefenceLine', points: [at(0), { x: NaN, z: 0 }] }, 'BAD_VALUE');
    fails({ type: 'drawDefenceLine', points: line(), flip: 1 }, 'BAD_VALUE');
    fails({ type: 'drawDefenceLine', points: Array.from({ length: DRAWN.maxPoints + 1 }, (_, i) => at(i * 5)) }, 'BAD_VALUE');
    fails({ type: 'drawDefenceLine', points: [at(0), at(DRAWN.minLineM - 10)] }, 'LINE_SHORT');
    fails({ type: 'drawDefenceLine', points: [at(0), { x: -50, z: at(0).z }] }, 'OUT_OF_BOUNDS');
    const far = { x: w.terrain.width - 10, z: w.terrain.depth - 10 };
    fails({ type: 'drawDefenceLine', points: [{ x: 10, z: 10 }, far, { x: 10, z: w.terrain.depth - 10 }] }, 'LINE_LONG');
    expect(w.factions[0].drawn?.lines ?? []).toHaveLength(0);
  });
});

describe('drawn defence line: the order', () => {
  it('costs nothing, faces away from the capital (the other way when flipped), and is cancelled by its number', () => {
    const f = w.factions[0];
    expect(run({ type: 'drawDefenceLine', points: line() })).toEqual({ ok: true });
    expect(run({ type: 'drawDefenceLine', points: line(), flip: true })).toEqual({ ok: true });
    const [a, b] = f.drawn!.lines;
    expect(a.side).toBe(-b.side);
    const hq = w.hqPos(0);
    const n = sideNormal(a.points[0], a.points[2], a.side);
    expect(n.x * (ground.mid.x - hq.x) + n.z * (ground.mid.z - hq.z)).toBeGreaterThan(0);
    expect([f.p, f.m]).toEqual([BANK, BANK]);
    expect(run({ type: 'cancelDefenceLine', lineId: a.id })).toEqual({ ok: true });
    expect(f.drawn!.lines).toEqual([b]);
    fails({ type: 'cancelDefenceLine', lineId: a.id }, 'NO_ORDER');
    fails({ type: 'cancelDefenceLine', lineId: 1.5 }, 'BAD_VALUE');
  });

  it('drawn with nobody free it waits, and the first group there is goes; one the player takes off it is not taken back', () => {
    const f = w.factions[0];
    const look = (): void => { thinkGroups(w, f); thinkPlayerOrders(w, f); };
    look();
    expect(run({ type: 'drawDefenceLine', points: line() })).toEqual({ ok: true });
    const l = f.drawn!.lines[0];
    expect(l.groups).toBe(0);
    const us = [0, 1, 2].map((i) => spawn('infantry', at(i * 15, -110)));
    look();
    expect(l.groups).toBeGreaterThan(0);
    const g = groupOf(w, us[0])!;
    expect([g.task?.kind, g.task?.byPlayer]).toEqual(['hold', true]);
    setTask(w, g, null);
    look();
    look();
    expect([l.groups, l.left, g.task?.byPlayer ?? false]).toEqual([0, true, false]);
    // (a level is a new word about the line: it asks again)
    expect(run({ type: 'setPriority', target: 'line', id: l.id, level: 'high' })).toEqual({ ok: true });
    look();
    expect(l.groups).toBeGreaterThan(0);
    // its men lost: whoever comes next holds it
    for (const u of us) u.hp = 0;
    w.removeDead();
    look();
    expect([l.groups, l.left]).toEqual([0, false]);
  });

  it('is refused where nobody can stand', () => {
    const t = w.terrain;
    const deep = (p: V2): boolean => !w.nav(false, 35).nearestPassable(p, 40);
    let at0: V2 | null = null;
    for (let x = 60; x < t.width - 200 && !at0; x += 20) for (let z = 60; z < t.depth - 60 && !at0; z += 20) if ([0, 40, 80].every((d) => deep({ x: x + d, z }))) at0 = { x, z };
    if (!at0) return; // (this map has no such ground: nothing to refuse)
    fails({ type: 'drawDefenceLine', points: [at0, { x: at0.x + 80, z: at0.z }] }, 'UNREACHABLE');
  });
});

describe('drawn attack arrow', () => {
  const arrow = (): V2[] => [at(0, -20), at(0, 280)];
  const squads = (n: number): Unit[] => Array.from({ length: n }, (_, i) => spawn('infantry', at(-60 + i * 12, -60)));
  it('validation: shape, map, length, force', () => {
    const ids = squads(3).map((u) => u.id);
    fails({ type: 'drawAttackArrow', points: [at(0)], unitIds: ids }, 'BAD_VALUE');
    fails({ type: 'drawAttackArrow', points: [at(0), { x: 1, z: Infinity }], unitIds: ids }, 'BAD_VALUE');
    fails({ type: 'drawAttackArrow', points: arrow(), unitIds: [1.5] }, 'BAD_VALUE');
    fails({ type: 'drawAttackArrow', points: Array.from({ length: DRAWN.maxAxisPoints + 1 }, (_, i) => at(i * 30)), unitIds: ids }, 'BAD_VALUE');
    fails({ type: 'drawAttackArrow', points: [at(0), at(DRAWN.minAxisM - 20)], unitIds: ids }, 'AXIS_SHORT');
    fails({ type: 'drawAttackArrow', points: [at(0), { x: w.terrain.width + 40, z: 10 }], unitIds: ids }, 'OUT_OF_BOUNDS');
    // Somebody else's units, or none at the tail: no force.
    const theirs = w.spawnUnit(1, 'infantry', at(0, -80));
    fails({ type: 'drawAttackArrow', points: arrow(), unitIds: [theirs.id] }, 'NO_FORCE');
    for (const u of w.units.values()) u.hp = 0;
    w.removeDead();
    fails({ type: 'drawAttackArrow', points: arrow() }, 'NO_FORCE');
    fails({ type: 'cancelAttackArrow', taskId: 77 }, 'NO_ORDER');
    expect(w.factions[0].command.tasks.list).toHaveLength(0);
  });

});

describe('drawn orders: plain data', () => {
  it('commands and lines survive structuredClone unchanged', () => {
    const f = w.factions[0];
    const us = [spawn('infantry', at(0, -50)), spawn('engineer', at(10, -50))];
    const cmds: Command[] = [
      { type: 'drawDefenceLine', points: line(), flip: true },
      { type: 'drawAttackArrow', points: [at(0, -20), at(30, 40), at(0, 100)], unitIds: [us[0].id] },
      { type: 'cancelAttackArrow', taskId: 1 },
      { type: 'cancelDefenceLine', lineId: 1 },
    ];
    for (const c of cmds) expect(structuredClone(c)).toEqual(c);
    expect(run(structuredClone(cmds[0]))).toEqual({ ok: true });
    expect(structuredClone(f.drawn)).toEqual(f.drawn);
    expect(JSON.parse(JSON.stringify(f.drawn))).toEqual(f.drawn);
  });
});

/** Command priority (src/sim/orderPriority.ts): the player's side. */
describe('command priority: setPriority', () => {
  it('sets the level of a line, an engineer job and a unit\'s direct orders (arrows: playerOrders60.test.ts)', () => {
    const f = w.factions[0];
    const b = spawn('infantry', at(-20, -30));
    expect(run({ type: 'drawDefenceLine', points: line() })).toEqual({ ok: true });
    const l = f.drawn!.lines[0];
    expect(run({ type: 'setPriority', target: 'line', id: l.id, level: 'urgent' })).toEqual({ ok: true });
    expect(f.drawn!.lines[0].level).toBe('urgent');
    // an engineer job (a pontoon, a demolition) and the direct orders of a unit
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
