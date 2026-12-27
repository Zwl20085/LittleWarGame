import { beforeEach, describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import type { CampaignGoal, Leg } from '../src/sim/groups/campaignGoal';
import { goalOffers, stepLook, type GoalSight } from '../src/sim/groups/campaignInput';
import type { BattleGroup } from '../src/sim/groups/contracts';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 6.0 the look at the ground of the goal's next leg, and the way to a goal read from the world (docs/ARCHITECTURE_6.md 3.2b). */
const data = loadGameData();
const places: LabPlace[] = [
  { id: 'a', pos: { x: 1000, z: 750 }, kind: 'town', owner: 0 },
  { id: 'b', pos: { x: 2200, z: 750 }, kind: 'town', owner: 1 }, { id: 'c', pos: { x: 3000, z: 750 }, kind: 'town', owner: 1 },
];
const map = labMap({ id: 'lab_look60', width: 4400, depth: 1500, capitals: [{ x: 200, z: 750 }, { x: 4200, z: 750 }], places, roads: [[{ x: 200, z: 750 }, { x: 4200, z: 750 }]], rivers: [] });
let w: World;
beforeEach(() => {
  w = emptyMatch(data, map, places, 1, 600, 1).world;
  (w.config as { infoMode: string }).infoMode = 'fog';
});
const squad = (p: V2): number => { const u = w.spawnUnit(0, 'infantry', p, {}); w.spatial.rebuild(w.aliveUnits); return u.id; };
const group = (id: number, centre: V2, kind = 'hold'): BattleGroup => ({ id, owner: 0, kind: 'infantry', members: [id * 10, id * 10 + 1], state: 'ready', centre, task: { kind, area: { a: centre, b: centre, depthM: 100 } }, exec: { detach: {} } }) as unknown as BattleGroup;
const leg = (id: number, x: number, enemy = 0): Leg => ({ id, from: { x: x - 300, z: 750 }, to: { x, z: 750 }, enemy, seen: false });
const goal = (legs: Leg[]): CampaignGoal => ({ n: 1, since: 0, enemy: 1, kind: 'capital', id: 200001, place: { x: 4200, z: 750 }, legs, cuts: { places: 0, force: 0 }, has: 2, chosenOn: { own: 1, dearest: 0 } });
const send = (g: BattleGroup, unit: number, pos: V2): void => { (g.exec as unknown as { detach: Record<number, { pos: V2; r: number }> }).detach = { [unit]: { pos: { ...pos }, r: 60 } }; };

describe('the look', () => {
  it('is one, sent by the nearest group that stands; it goes from point to point until the leg is seen', () => {
    const g = goal([leg(2, 2200), leg(3, 3000)]);
    const far = group(1, { x: 300, z: 750 });
    const near = group(2, { x: 1000, z: 750 });
    const busy = group(3, { x: 1800, z: 750 }, 'attack');
    stepLook(w, w.factions[0], g, [far, near, busy]);
    expect([g.look!.group, g.look!.leg, g.look!.pos.x]).toEqual([2, 2, 2050]);
    const u = squad({ x: 1400, z: 750 });
    send(near, u, g.look!.pos);
    stepLook(w, w.factions[0], g, [far, near, busy]);
    expect(g.look!.unit).toBe(u);
    w.units.get(u)!.pos.x = 2100; w.spatial.rebuild(w.aliveUnits);
    stepLook(w, w.factions[0], g, [far, near, busy]);
    expect(g.legs[0].seen).toBe(true);
    expect(g.look!.leg).toBe(3);
  });
  it('a unit that does not come back is knowledge: the leg is held by somebody, and nobody is sent after it', () => {
    const g = goal([leg(2, 2200)]);
    const near = group(2, { x: 1000, z: 750 });
    stepLook(w, w.factions[0], g, [near]);
    const u = squad({ x: 1400, z: 750 });
    send(near, u, g.look!.pos);
    stepLook(w, w.factions[0], g, [near]);
    w.units.get(u)!.hp = 0;
    send(near, squad({ x: 1000, z: 750 }), g.look!.pos); // (the group has sent the next one already)
    stepLook(w, w.factions[0], g, [near]);
    expect(g.legs[0].lost).toBe(true);
    expect(g.look).toBeUndefined();
  });
  it('nobody is sent through a front: behind a leg known to be held no ground is looked at; in the open nothing is', () => {
    const g = goal([{ ...leg(2, 2200, 900), seen: false }, leg(3, 3000)]);
    squad({ x: 2050, z: 750 }); squad({ x: 2200, z: 750 });
    stepLook(w, w.factions[0], g, [group(2, { x: 1000, z: 750 })]);
    expect(g.legs[0].seen).toBe(true);
    expect(g.look).toBeUndefined();
    (w.config as { infoMode: string }).infoMode = 'open';
    const o = goal([leg(3, 3000)]);
    stepLook(w, w.factions[0], o, [group(2, { x: 1000, z: 750 })]);
    expect(o.look).toBeUndefined();
  });
});

describe('the offers', () => {
  const sight = (): GoalSight => ({ places: [{ id: 2, pos: places[1].pos, owner: 1, walk: false }, { id: 3, pos: places[2].pos, owner: 1, walk: false }], capitals: [{ id: 200001, enemy: 1, pos: { x: 4200, z: 750 }, common: false }], known: { 7: { x: 2200, z: 750, v: 500 }, 8: { x: 3000, z: 760, v: 300 } } as never, spared: () => false, lineM: (p) => Math.abs(p.x - 1200) });
  it('the way to his capital has a leg to each place of his on the road, each man counted on one', () => {
    const cap = goalOffers(w, w.factions[0], sight()).find((o) => o.kind === 'capital')!;
    expect(cap.legs.map((l) => [l.id, l.enemy])).toEqual([[2, 500], [3, 300], [200001, 0]]);
  });
  it('the place all his roads to another run through is offered as a cut; the last one before it is none', () => {
    const cuts = goalOffers(w, w.factions[0], sight()).filter((o) => o.kind === 'cut');
    expect(cuts.map((o) => [o.id, o.cuts.places])).toEqual([[3, 1]]);
  });
});
