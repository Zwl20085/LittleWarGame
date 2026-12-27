import type { GameData } from '../../../src/data/types';
import type { Match } from '../../../src/sim/sim';
import type { V2 } from '../../../src/sim/vec';
import { emptyMatch, labMap, type LabPlace } from './arena';

/**
 * Plain ground for tests that want two sides and nothing in the way: level open country 2800 m west-east by 1600 m,
 * a capital at each end, five villages a side 250 m from the middle, roads through the capitals and the villages. No units.
 */
const PLAIN = { width: 2800, depth: 1600, centre: { x: 1400, z: 800 }, capitalX: 1250, villageX: 250, villageZ: [-560, -280, 0, 280, 560], edgeM: 40, startS: 300 };

export function plainArena(data: GameData, armyScale: number, seed: number): Match {
  const { width, depth, centre: c, capitalX, villageX, villageZ, edgeM } = PLAIN;
  const ns = (x: number): V2[] => [{ x, z: edgeM }, { x, z: depth - edgeM }];
  const places = [0, 1].flatMap((f) => villageZ.map((z, i): LabPlace => ({ id: `v${f}_${i}`, pos: { x: c.x + (f === 0 ? -villageX : villageX), z: c.z + z }, kind: 'village', owner: f })));
  const def = labMap({
    id: 'lab_plain', width, depth, places, rivers: [],
    capitals: [{ x: c.x - capitalX, z: c.z }, { x: c.x + capitalX, z: c.z }],
    roads: [[{ x: edgeM, z: c.z }, { x: width - edgeM, z: c.z }], ns(c.x - villageX), ns(c.x + villageX)],
  });
  return emptyMatch(data, def, places, armyScale, PLAIN.startS, seed);
}
