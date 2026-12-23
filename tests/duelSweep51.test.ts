import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { thinkHighCommand } from '../src/sim/command';
import { SWEEP, SWEEP_AB, sweeping, sweepRide, sweepTarget } from '../src/sim/duelSweep';
import { offerMoveLift } from '../src/sim/liftRide';
import { createMatch } from '../src/sim/sim';
import { assessFinisher } from '../src/sim/storm';
import { rearSquad } from '../src/sim/tasks';
import type { Faction, Objective, Unit } from '../src/sim/types';
import { dist } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 duel sweep (src/sim/duelSweep.ts): the duel leader takes the contracted trailer's empty settlements. */

const data = loadGameData();

function duelWorld(): { w: World; lead: Faction; trail: Faction } {
  const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 21, difficulty: 'normal', playerSlot: 0, spectate: true });
  const w = m.world;
  const [lead, trail] = w.factions;
  lead.command.finishTarget = 1;
  trail.command.finishTarget = 0;
  lead.popPresent = 1200;
  trail.popPresent = 1000;
  assessFinisher(w, lead, 1000, new Map([[1, 1000]]));
  assessFinisher(w, trail, 1000, new Map([[0, 1000]]));
  w.spatial.rebuild(w.aliveUnits);
  return { w, lead, trail };
}

/** Sweep detachments; 5.2 SECURE-REAR's own force is outside the sweep and finisher rules (rearTask.ts). */
const occupiers = (w: World, f: Faction): Unit[] => w.unitsOf(f.id).filter((u) => u.opRole === 'occupy' && !rearSquad(f, u));

/** An empty place far from the trailer's capital, given to the trailer, with four of the leader's rifle squads near it. */
function emptyPlace(w: World, lead: Faction, trail: Faction): Objective {
  const hq = w.hqPos(trail.id);
  const clear = (o: Objective): boolean => ![...w.aliveUnits].some((u) => u.owner === trail.id && dist(u.pos, o.pos) < 700);
  const o = w.objectives.filter((x) => x.kind === 'town' && dist(x.pos, hq) > SWEEP.minHqM + 200 && clear(x))
    .sort((a, b) => dist(a.pos, hq) - dist(b.pos, hq))[0];
  o.owner = trail.id;
  const squads = w.unitsOf(lead.id).filter((u) => u.def.id === 'infantry').slice(0, 4);
  squads.forEach((u, i) => {
    u.pos = { x: o.pos.x + 300 + i * 25, z: o.pos.z };
    u.behavior = 'advance';
    u.opRole = 'line';
  });
  w.spatial.rebuild(w.aliveUnits);
  return o;
}

afterEach(() => {
  SWEEP_AB.on = true;
});

describe('5.1 duel sweep', () => {
  it('only the duel leader sweeps, and only with the switch on', () => {
    const { w, lead, trail } = duelWorld();
    expect(sweeping(w, lead)).toBe(true);
    expect(sweeping(w, trail)).toBe(false);
    SWEEP_AB.on = false;
    expect(sweeping(w, lead)).toBe(false);
  });

  it("the trailer's ground within minHqM of its capital and our own places are no sweep targets", () => {
    const { w, lead, trail } = duelWorld();
    const hq = w.hqPos(trail.id);
    for (const o of w.objectives) o.owner = trail.id;
    for (const o of w.objectives) expect(sweepTarget(w, lead, o)).toBe(dist(o.pos, hq) >= SWEEP.minHqM);
    const far = w.objectives.find((o) => dist(o.pos, hq) >= SWEEP.minHqM)!;
    far.owner = lead.id;
    expect(sweepTarget(w, lead, far)).toBe(false);
  });

  it('the leader sends a detachment to an empty town of the trailer; off, a finisher sends none', () => {
    const run = (on: boolean): { sent: Unit[]; obj: string } => {
      const { w, lead, trail } = duelWorld();
      const o = emptyPlace(w, lead, trail);
      SWEEP_AB.on = on;
      lead.command.nextAt = 0;
      thinkHighCommand(w, lead);
      return { sent: occupiers(w, lead), obj: o.id };
    };
    const on = run(true);
    expect(on.sent.some((u) => u.opObjective === on.obj)).toBe(true);
    expect(new Set(on.sent.map((u) => u.opObjective)).size).toBeLessThanOrEqual(SWEEP.maxDetachments);
    expect(run(false).sent).toHaveLength(0);
  });

  it('a detachment squad with a long way to go rides a truck; a short trip is walked', () => {
    const { w, lead } = duelWorld();
    const u = w.unitsOf(lead.id).find((x) => x.def.id === 'infantry')!;
    u.behavior = 'advance';
    u.opRole = 'occupy';
    u.opTarget = { x: u.pos.x + SWEEP.rideMinTripM - 50, z: u.pos.z };
    u.dest = { ...u.opTarget };
    u.path = [{ ...u.opTarget }];
    u.pathIdx = 0;
    expect(sweepRide(w, u)).toBe(false);
    expect(offerMoveLift(w, u)).toBe(false);
    u.opTarget = { x: u.pos.x + SWEEP.rideMinTripM + 50, z: u.pos.z };
    expect(offerMoveLift(w, u)).toBe(true);
    expect(u.liftRide).toBe(true);
  });
});
