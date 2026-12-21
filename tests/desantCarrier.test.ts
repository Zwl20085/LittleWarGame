import { describe, expect, it } from 'vitest';
import { CARRIER_MATCH_M, carrierView, pinnedTo } from '../src/render/units/desantView';
import type { UnitView } from '../src/render/units/unitView';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';

/**
 * 5.1 Tank Desant riders at the mid zoom: in worker play the snapshot gives a rider squad only a
 * riding flag (ridingTankId arrives as 1), so the renderer drew them on unit 1's place, culled by
 * their own (real) place: never seen. The carrier is now found by the sim's pin (same owner, same place).
 */

type U = { id: number; owner: number; hp: number; pos: { x: number; z: number }; heading: number; ridingTankId?: number | null };

const hull = { vehicle: true, turret: 'turret' } as unknown as UnitView['spec'];
const foot = { vehicle: false, turret: null } as unknown as UnitView['spec'];

function scene(units: U[], specs: Record<number, UnitView['spec']>): { world: World; views: Map<number, UnitView> } {
  const byId = new Map(units.map((u) => [u.id, u]));
  const world = { units: byId, aliveUnits: units } as unknown as World;
  const views = new Map<number, UnitView>();
  for (const u of units) views.set(u.id, { id: u.id, spec: specs[u.id] ?? foot } as unknown as UnitView);
  return { world, views };
}

describe('pinnedTo', () => {
  it('is the same owner, alive, within CARRIER_MATCH_M on both axes', () => {
    const r = { owner: 1, pos: { x: 100, z: 50 } };
    expect(pinnedTo(r, { owner: 1, hp: 10, pos: { x: 100, z: 50 } })).toBe(true);
    expect(pinnedTo(r, { owner: 1, hp: 10, pos: { x: 100 + CARRIER_MATCH_M * 0.9, z: 50 } })).toBe(true);
    expect(pinnedTo(r, { owner: 1, hp: 10, pos: { x: 100 + CARRIER_MATCH_M * 1.1, z: 50 } })).toBe(false);
    expect(pinnedTo(r, { owner: 2, hp: 10, pos: { x: 100, z: 50 } })).toBe(false);
    expect(pinnedTo(r, { owner: 1, hp: 0, pos: { x: 100, z: 50 } })).toBe(false);
  });
});

describe('carrierView', () => {
  it('finds the pinned hull when the snapshot says ridingTankId 1 (unit 1 elsewhere)', () => {
    const units: U[] = [
      { id: 1, owner: 0, hp: 100, pos: { x: 10, z: 10 }, heading: 0 },
      { id: 7, owner: 1, hp: 100, pos: { x: 500, z: 300 }, heading: 1.2 },
      { id: 8, owner: 0, hp: 100, pos: { x: 500, z: 300 }, heading: 1.2 }, // another owner's tank on the spot
      { id: 9, owner: 1, hp: 100, pos: { x: 520, z: 300 }, heading: 1.2 },
      { id: 30, owner: 1, hp: 80, pos: { x: 500, z: 300 }, heading: 1.2, ridingTankId: 1 },
    ];
    const { world, views } = scene(units, { 1: hull, 7: hull, 8: hull, 9: hull });
    expect(carrierView(world, views, units[4] as unknown as Unit)?.id).toBe(7);
    // Cached: still found after the carrier moved (rider pinned with it).
    units[1].pos = { x: 540, z: 310 };
    units[4].pos = { x: 540, z: 310 };
    expect(carrierView(world, views, units[4] as unknown as Unit)?.id).toBe(7);
  });

  it('uses ridingTankId when it is the real carrier (in-page sim) and is undefined with no hull under the squad', () => {
    const units: U[] = [
      { id: 4, owner: 2, hp: 100, pos: { x: 0, z: 0 }, heading: 0 },
      { id: 5, owner: 2, hp: 100, pos: { x: 0, z: 0 }, heading: 0 },
      { id: 31, owner: 2, hp: 80, pos: { x: 0, z: 0 }, heading: 0, ridingTankId: 5 },
      { id: 32, owner: 2, hp: 80, pos: { x: 900, z: 900 }, heading: 0, ridingTankId: 1 },
    ];
    const { world, views } = scene(units, { 4: hull, 5: hull });
    expect(carrierView(world, views, units[2] as unknown as Unit)?.id).toBe(5);
    expect(carrierView(world, views, units[3] as unknown as Unit)).toBeUndefined();
  });
});
