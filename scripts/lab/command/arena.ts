import type { GameData } from '../../../src/data/types';
import type { Match } from '../../../src/sim/sim';
import type { V2 } from '../../../src/sim/vec';
import { emptyMatch, labMap, type LabPlace } from '../core/arena';
import type { Scenario } from './scenario';

/**
 * Command-lab ground: level country 2000 m west-east by 1600 m. Faction 0's capital on the west edge, faction 1's on
 * the east; each side owns a column of five villages `villageX` m from the middle, so the two sides' ground meets on
 * the north-south middle line over `lineM` m. Roads: one west-east road through both capitals and the middle, one
 * north-south road through each village column. `river`: a river down the middle (the road crosses it on a bridge,
 * a ford lies `fordZ` m along it). `village`: a neutral village with houses in the middle.
 */
export const CMD_MAP = { width: 2800, depth: 1600, centre: { x: 1400, z: 800 }, capitalX: 1250, villageX: 250, villageZ: [-560, -280, 0, 280, 560], lineM: 1400, edgeM: 40, riverStepM: 20, startS: 300, villageHouses: 14 } as const;

export function places(sc: Scenario): LabPlace[] {
  const { centre: c, villageX, villageZ } = CMD_MAP;
  const own = [0, 1].flatMap((f) => villageZ.map((z, i): LabPlace => ({ id: `v${f}_${i}`, pos: { x: c.x + (f === 0 ? -villageX : villageX), z: c.z + z }, kind: 'village', owner: sc.placeOwners[`v${f}_${i}`] ?? f })));
  return sc.map === 'village' ? [...own, { id: 'mid', pos: { ...c }, kind: 'village', owner: -1, buildings: CMD_MAP.villageHouses, radius: 70 }] : own;
}

export function makeArena(data: GameData, sc: Scenario, seed: number): Match {
  const { width, depth, centre: c, capitalX, villageX, edgeM } = CMD_MAP;
  const ns = (x: number): V2[] => [{ x, z: edgeM }, { x, z: depth - edgeM }];
  const river: V2[] = [];
  for (let z = -10; z <= depth + 10; z += CMD_MAP.riverStepM) river.push({ x: c.x, z });
  const ps = places(sc);
  const def = labMap({
    id: `lab_cmd_${sc.map}_${sc.riverM}_${sc.fordZ}_${Object.entries(sc.placeOwners).map(([k, v]) => `${k}${v}`).join('')}`, width, depth, places: ps,
    capitals: [{ x: c.x - capitalX, z: c.z }, { x: c.x + capitalX, z: c.z }],
    roads: [[{ x: edgeM, z: c.z }, { x: width - edgeM, z: c.z }], ns(c.x - villageX), ns(c.x + villageX)],
    rivers: sc.map === 'river' ? [{ points: river, width: sc.riverM, fords: [{ x: c.x, z: c.z + sc.fordZ }] }] : [],
  });
  return emptyMatch(data, def, ps, sc.armyScale || (data.rules.proposed_defaults.army_scale ?? 1), CMD_MAP.startS, seed, sc.doctrines);
}
