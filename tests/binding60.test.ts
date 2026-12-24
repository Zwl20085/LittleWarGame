import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { applyDrawn } from '../src/sim/commands/drawn';
import { groupOf, groupsOf, thinkGroups } from '../src/sim/groups/battleGroups';
import { COMMAND6_AB, type BattleGroup } from '../src/sim/groups/contracts';
import { thinkPlayerOrders } from '../src/sim/groups/playerOrders';
import { step, type Match } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0 an order binds its groups, member by member, for its whole time. The counterparts of the old fronts' tests `fronts`
 * "binds an attack order" and "binds a defend order" (docs/CUTOVER_6.md section 7). Real steps, an enemy in the way, a third
 * body of ours elsewhere that could be pulled about.
 */
const data = loadGameData();
const places: LabPlace[] = [{ id: 'west', pos: { x: 900, z: 1500 }, kind: 'town', owner: 0 }, { id: 'east', pos: { x: 5000, z: 1500 }, kind: 'town', owner: 1 }];
const map = labMap({ id: 'lab_bind60', width: 6000, depth: 3000, capitals: [{ x: 60, z: 1500 }, { x: 5940, z: 1500 }], places, roads: [], rivers: [] });
let match: Match;
let world: World;
let g: BattleGroup;
const body = (owner: number, c: V2, n: number): Unit[] => Array.from({ length: n }, (_, i) => { const u = world.spawnUnit(owner, 'infantry', { x: c.x + (i % 5) * 14, z: c.z + Math.floor(i / 5) * 14 }, world.factions[owner].fronts[0].id, {}); u.ammo = 1; return u; });

beforeEach(() => {
  COMMAND6_AB.on = true;
  match = emptyMatch(data, map, places, 1, 600, 1);
  world = match.world;
  const a = body(0, { x: 1500, z: 400 }, 12);
  body(0, { x: 1500, z: 1700 }, 12);
  const f = world.factions[0];
  thinkGroups(world, f);
  thinkPlayerOrders(world, f);
  g = groupOf(world, a[0])!;
});
afterEach(() => { COMMAND6_AB.on = false; });

/** Run `s` seconds; each second: who is off the group's task, and why it is not one of the contract's reasons. */
function watch(s: number, pastX = Infinity): { off: string[]; samples: number; seconds: number; ended: boolean } {
  const id = g.task!.id;
  const men = [...g.members];
  const off: string[] = [];
  let samples = 0;
  let seconds = 0;
  let ended = false;
  for (let t = 0; t < s && !world.result; t++) {
    for (let k = 0; k < world.tickHz; k++) step(match);
    const now = groupsOf(world, 0).find((x) => x.id === g.id);
    // (the order is over: the arrow at its end is taken off by the player's own rules)
    if (!now?.task?.byPlayer || now.task.id !== id || now.state === 'done' || now.state === 'spent') { ended = true; break; }
    seconds++;
    for (const m of men) {
      const u = world.unitAlive(m);
      if (!u || u.routing || u.manual) continue; // (dead; broken; the player's direct order)
      samples++;
      const o = u.order6;
      if (!now.members.includes(m)) off.push(`${t}s ${m} left the group`);
      else if (!o || o.groupId !== g.id) off.push(`${t}s ${m} has ${o ? `group ${o.groupId}` : 'no task'}`);
      else if (u.pos.x > pastX) off.push(`${t}s ${m} past the line`);
      else if (u.opRole !== 'line') off.push(`${t}s ${m} role ${u.opRole}`);
    }
  }
  return { off, samples, seconds, ended };
}

describe('an order of the player binds its group', () => {
  it('an attack order: no member off the task from the first second to the end', () => {
    body(1, { x: 2500, z: 420 }, 5);
    expect(applyDrawn(match, world.factions[0], { type: 'drawAttackArrow', points: [{ x: 1600, z: 450 }, { x: 2800, z: 450 }], unitIds: [g.members[0]] })).toEqual({ ok: true });
    expect(g.task!.kind).toBe('attack');
    const r = watch(600);
    expect(r.ended).toBe(true);
    expect(r.seconds).toBeGreaterThan(60);
    expect(r.samples).toBeGreaterThan(300);
    expect(r.off).toEqual([]);
  }, 120_000);

  it('a defend order: no member off the task while it is attacked, and nobody goes forward after the enemy', () => {
    body(1, { x: 2300, z: 420 }, 12);
    expect(applyDrawn(match, world.factions[0], { type: 'drawDefenceLine', points: [{ x: 1700, z: 250 }, { x: 1700, z: 650 }], template: 'trench1' })).toEqual({ ok: true });
    g = groupsOf(world, 0).find((x) => x.task?.byPlayer)!;
    expect(g.task!.kind).toBe('hold');
    const r = watch(180, 1700 + g.task!.area.depthM);
    expect(r.seconds).toBe(180);
    expect(r.off).toEqual([]);
  }, 120_000);
});
