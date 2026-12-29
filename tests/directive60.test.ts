import { describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { applySetDirective } from '../src/sim/commands/directive';
import { groupsOf, thinkGroups } from '../src/sim/groups/battleGroups';
import { forcePlanOf } from '../src/sim/groups/forcePlanInput';
import { thinkForce } from './helpers/command';
import type { Match } from '../src/sim/sim';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0 the player's directive on the battle groups (groups/directiveAnswer.ts). The counterpart of the old fronts' test
 * `directive` "a front facing a much stronger enemy declines, says why …" (docs/CUTOVER_6.md section 7): a repetition or
 * an insistence moves no main effort, and a refusal says why.
 */
const data = loadGameData();
const places: LabPlace[] = [
  { id: 'west', pos: { x: 900, z: 1500 }, kind: 'town', owner: 0 },
  { id: 'nw', pos: { x: 1900, z: 500 }, kind: 'town', owner: 0 },
  { id: 'sw', pos: { x: 1900, z: 2500 }, kind: 'town', owner: 0 },
  { id: 'north', pos: { x: 2600, z: 500 }, kind: 'town', owner: 1 },
  { id: 'south', pos: { x: 2600, z: 2500 }, kind: 'town', owner: 1 },
];
const map = labMap({ id: 'lab_dir60', width: 6000, depth: 3000, capitals: [{ x: 60, z: 1500 }, { x: 5940, z: 1500 }], places, roads: [], rivers: [] });
const SOUTH = { x: 2600, z: 2500 };
const NORTH = { x: 2600, z: 500 };

let match: Match;
let world: World;
const body = (owner: number, id: string, c: V2, n: number): void => { for (let i = 0; i < n; i++) world.spawnUnit(owner, id, { x: c.x + (i % 5) * 14, z: c.z + Math.floor(i / 5) * 14 }, {}); };
const scene = (north: number, south: number): void => {
  match = emptyMatch(data, map, places, 1, 300, 1);
  world = match.world;
  for (const z of [300, 900, 1500, 2100, 2700]) body(0, 'infantry', { x: 2000, z }, 20);
  body(1, 'infantry', NORTH, north);
  body(1, 'infantry', SOUTH, south);
  world.spatial.rebuild(world.aliveUnits);
};
const order = (axis: V2, force?: boolean): void => { expect(applySetDirective(match, world.factions[0], { type: 'setDirective', kind: 'offensive', axis, ...(force === undefined ? {} : { force }) })).toEqual({ ok: true }); };
const look = (s = 1): void => { world.tick += s * world.tickHz; const f = world.factions[0]; thinkGroups(world, f); thinkForce(world, f); };
/** Who does what, but for those in hand: they may go for a place nobody defends beside the effort (a sally), which takes nothing from it. */
const table = (): string => groupsOf(world, 0).filter((g) => !/^(reserve|sally)/.test(world.factions[0].forcePlan!.given[g.id] ?? '')).map((g) => `${g.id}:${g.task?.kind}:${g.task?.id}:${g.task?.revision}`).join(' ');
const goal = (): V2 => { const a = world.factions[0].forcePlan!.op!.option.axis; return a[a.length - 1]; };
const said = (): string[] => world.log.filter((l) => l.faction === 0 && l.key.startsWith('log.plan6.')).map((l) => `${l.key.slice(10)} ${l.params.point ?? l.params.city ?? ''}`.trim());

describe('the player\'s directive', () => {
  it('names the main effort; repeated and insisted on, the effort, its echelon and every task stay', () => {
    scene(10, 10);
    order(SOUTH);
    look();
    expect(goal().z).toBeGreaterThan(1500);
    expect(said()).toEqual(['goes south']);
    const before = table();
    const first = JSON.stringify(forcePlanOf(world.factions[0])!.main!.first);
    for (const force of [undefined, true, undefined, true]) {
      order(SOUTH, force);
      look(6);
      expect(table()).toBe(before);
      expect(JSON.stringify(forcePlanOf(world.factions[0])!.main!.first)).toBe(first);
    }
    // each command got its answer
    expect(said()).toEqual(Array.from({ length: 5 }, () => 'goes south'));
    // and without a new command nothing more is said
    look(6);
    expect(said().length).toBe(5);
  });

  it('another direction does not break off the operation under way, and the player is told so', () => {
    scene(10, 10);
    order(SOUTH);
    look();
    const before = table();
    order(NORTH);
    look(6);
    expect(table()).toBe(before);
    expect(said()).toEqual(['goes south', 'busy south']);
  });

  it('a direction that asks for more than there is is refused with the place and the ratio, insisted on or not', () => {
    scene(10, 90);
    order(SOUTH);
    look();
    const f = world.factions[0];
    // the effort goes to the place that can be carried, and he is told why not the one he named
    expect(goal().z).toBeLessThan(1500);
    expect(said()).toEqual(['weak south']);
    expect(Number(f.directive.answer!.params.r)).toBeGreaterThan(0.7);
    look(6);
    expect(said()).toEqual(['weak south']);
    const before = table();
    order(SOUTH, true);
    look(6);
    expect(table()).toBe(before);
    expect(said()).toEqual(['weak south', 'busy north']);
  });
});
