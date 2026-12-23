import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { DECK_MEN, keepMenOnDeck } from '../src/render/units/deckMen';
import { bridgeType, ROAD_HALF, roadLengthAt } from '../src/render/water/bridgeLayout';
import { DECK_LANE } from '../src/sim/deckLane';
import { createMatch } from '../src/sim/sim';
import { Ground } from '../src/sim/terrain';

/** 5.1 the drawn men of a squad stay between the parapets of the bridge drawn there (render/units/deckMen.ts). */
describe('5.1 drawn men on a bridge', () => {
  const t = createMatch(loadGameData(), { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true }).world.terrain;

  it('brings the outer files inside the parapets on every road bridge and leaves the banks alone', () => {
    const roads = t.bridges.filter((b) => b.kind !== 'pontoon');
    expect(roads.length).toBeGreaterThan(3);
    for (const b of roads) {
      const c = Math.cos(b.angle);
      const s = Math.sin(b.angle);
      const at = (a: number, l: number): [number, number] => [b.x + c * a - s * l, b.z + s * a + c * l];
      const half = ROAD_HALF[bridgeType(b.length, roadLengthAt(t.def.roads, b.x, b.z))] - DECK_MEN.bodyM;
      const span = b.length / 2 - DECK_LANE.bankM;
      const [x, z] = at(0, DECK_LANE.footM);
      const men = new Float32Array([...at(0, 7), ...at(-3, 1), ...at(4, -5)]);
      keepMenOnDeck(t, x, z, men, 3);
      const across = [0, 1, 2].map((k) => -(men[k * 2] - b.x) * s + (men[k * 2 + 1] - b.z) * c);
      expect(across[0]).toBeCloseTo(half, 1);
      expect(across[1]).toBeCloseTo(1, 1);
      expect(across[2]).toBeCloseTo(-half, 1);
      const land = at(span + 12, 2);
      if (t.groundAt(land[0], land[1]) === Ground.Water) continue;
      const bank = new Float32Array(land);
      keepMenOnDeck(t, x, z, bank, 1);
      expect([...bank]).toEqual([...new Float32Array(land)]);
    }
  });

  it('pulls a man over open water back to his squad on the bank', () => {
    const b = t.bridges[0];
    let tried = 0;
    // Round the bank end of the deck (6.0: the decks are 54-80 m long, so the bank is at half the deck's own length).
    for (let a = b.length / 2 - 12; a < b.length / 2 + 6; a += 2) for (let l = 10; l < 24; l += 2) {
      const p = { x: b.x + Math.cos(b.angle) * a - Math.sin(b.angle) * l, z: b.z + Math.sin(b.angle) * a + Math.cos(b.angle) * l };
      const m = { x: p.x - Math.cos(b.angle) * 4, z: p.z - Math.sin(b.angle) * 4 };
      if (t.groundAt(p.x, p.z) === Ground.Water || t.groundAt(m.x, m.z) !== Ground.Water) continue;
      const men = new Float32Array([m.x, m.z]);
      keepMenOnDeck(t, p.x, p.z, men, 1);
      expect(t.groundAt(men[0], men[1])).not.toBe(Ground.Water);
      tried++;
    }
    expect(tried).toBeGreaterThan(0);
  });
});
