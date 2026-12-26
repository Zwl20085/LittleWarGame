import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch, step } from '../src/sim/sim';
import { thinkConvoyTruck } from '../src/sim/convoy';
import { drawRadius, placeById, rearmDuty, yardRadius } from '../src/sim/settlements';
import { moveTo, stop } from '../src/sim/movement';
import { SHELTER } from '../src/sim/shelter';
import { FORMATION, MARCH_FILES, SEPARATION } from '../src/sim/formationTable';
import { dist } from '../src/sim/vec';

/** 5.1 crowding round 4 (.probe/5.1/crowd): truck parks, rearm stands. */
describe('crowding round 4', () => {
  const match = createMatch(loadGameData(), { mapId: 'generated', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true });
  for (let i = 0; i < 2 * match.world.tickHz; i++) step(match);
  const world = match.world;
  it('parks a loading truck outside the capital streets', () => {
    const t = [...world.units.values()].find((u) => u.owner === 1 && u.def.id === 'supply_truck')!;
    t.pos = { ...world.hqPos(1) };
    t.truckState = 'load';
    t.cargo = 0;
    thinkConvoyTruck(world, t);
    const cap = placeById(world, 'cap:1')!;
    expect(t.dest).not.toBeNull();
    expect(dist(t.dest!, cap.pos)).toBeGreaterThanOrEqual(yardRadius(world, cap)); // (6.0: the draw radius takes in the suburbs, the trucks load at the city's edge as before)
  });

  it('sends a unit rearming at the capital to the outer band of the draw radius', () => {
    const u = [...world.units.values()].find((x) => x.owner === 1 && x.def.id === 'infantry' && !x.fixed && x.fortId === null)!;
    const cap = placeById(world, 'cap:1')!;
    u.pos = { ...cap.pos };
    u.ammo = 0;
    u.rearming = false;
    u.rearmAt = 0;
    u.targetId = null;
    stop(u);
    expect(rearmDuty(world, u, moveTo, stop, false)).toBe(true);
    expect(u.dest).not.toBeNull();
    const d = dist(u.dest!, cap.pos);
    expect(d).toBeGreaterThanOrEqual(drawRadius(world, cap) * 0.6);
  });

  it('marches infantry at intervals matched to the drawn squad (C3)', () => {
    expect(FORMATION.infantry.columnGapM).toBeGreaterThanOrEqual(22);
    expect(MARCH_FILES.spacingShare * FORMATION.infantry.lateralM).toBeGreaterThanOrEqual(20 - 1e-9);
    expect(SEPARATION.marchFootM).toBeGreaterThanOrEqual(16);
    expect(2 * MARCH_FILES.roadSideM).toBeLessThanOrEqual(16);
  });

  it('shelters at most two squads per building', () => {
    expect(SHELTER.maxCapacity).toBe(2);
  });
});
