import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { encircleMass, STORM, stormMass } from '../src/sim/storm';
import { ENCIRCLE, heldEncircling } from '../src/sim/encircle';
import { angleDiff, dist, headingTo } from '../src/sim/vec';

/** 5.1 tempo (item 5c): units holding the encirclement round a capital count at a share toward the storm mass. */
describe('5.1 storm mass: encircling holders', () => {
  const m = createMatch(loadGameData(), { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true });
  const w = m.world;
  const cap = w.hqPos(0);
  const axis = headingTo(cap, w.hqPos(1));
  const flank = w.objectives.find((o) => o.kind !== 'point' && dist(o.pos, cap) >= ENCIRCLE.minFromCapitalM && dist(o.pos, cap) <= ENCIRCLE.reachM
    && Math.abs(angleDiff(headingTo(cap, o.pos), axis)) >= ENCIRCLE.minOffAxis)!;

  it('counts the holders of a flank settlement at the share, nothing while it is not ours', () => {
    expect(flank).toBeDefined();
    const prev = flank.owner;
    const squads = Array.from({ length: 6 }, (_, k) => w.spawnUnit(1, 'infantry', w.nav(false, 35).nearestPassable({ x: flank.pos.x + k * 12, z: flank.pos.z }, 40)!, w.factions[1].mainFront));
    w.spatial.rebuild(w.aliveUnits);
    const own = squads.reduce((a, u) => a + (u.def.costP + u.def.costM) * (u.hp / u.def.maxHp), 0);
    flank.owner = 0;
    expect(heldEncircling(w, 1, 0).some((o) => o.id === flank.id)).toBe(false);
    const before = encircleMass(w, 1, cap, 0);
    flank.owner = 1;
    expect(heldEncircling(w, 1, 0).some((o) => o.id === flank.id)).toBe(true);
    const after = encircleMass(w, 1, cap, 0);
    expect(after - before).toBeGreaterThanOrEqual(own * STORM.encircleMassShare - 1e-6);
    // Without the capital's faction the old mass rule (units within massR only).
    expect(stormMass(w, 1, cap)).toBeLessThan(stormMass(w, 1, cap, 0) + 1e-9);
    expect(stormMass(w, 1, cap, 0) - stormMass(w, 1, cap)).toBeCloseTo(after, 6);
    flank.owner = prev;
    for (const u of squads) u.hp = 0;
  });
});
