import type { GameData } from '../../../src/data/types';
import type { MapDef } from '../../../src/sim/mapdef';
import type { V2 } from '../../../src/sim/vec';
import type { Field } from '../../../tests/fixtures/firefight';
import { emptyField, homes } from '../core/arena';
import type { MapKind, Scenario } from './scenario';

/**
 * Movement-lab ground: level open country 1400 x 1000 m with a west-east road through the middle.
 * `bridge` / `ford`: a river runs north-south through the middle, so the road crosses it on one bridge;
 * `ford` adds a shallow crossing `fordZ` m down the river. `junction`: a north-south road instead of the river.
 */
export const MOVE_MAP = { width: 1400, depth: 1000, centre: { x: 700, z: 500 }, startS: 500, edgeM: 40, riverStepM: 20 } as const;

function mapDef(kind: MapKind, riverM: number, fordZ: number): MapDef {
  const { width, depth, centre, edgeM } = MOVE_MAP;
  const we: V2[] = [{ x: edgeM, z: centre.z }, { x: width - edgeM, z: centre.z }];
  const ns: V2[] = [{ x: centre.x, z: edgeM }, { x: centre.x, z: depth - edgeM }];
  const river: V2[] = [];
  for (let z = -10; z <= depth + 10; z += MOVE_MAP.riverStepM) river.push({ x: centre.x, z });
  const rivers = kind === 'junction' ? [] : [{ points: river, width: riverM, fords: kind === 'ford' ? [{ x: centre.x, z: centre.z + fordZ }] : [] }];
  return {
    id: `lab_move_${kind}_${riverM}_${fordZ}`, name: { zh: '试验场', en: 'Lab' }, width, depth, seed: 11, baseHeight: 10, noiseAmp: 0,
    hills: [], ridges: [], roads: kind === 'junction' ? [we, ns] : [we], forests: [], towns: [], mud: [], rivers, ...homes(width, depth),
  };
}

export function makeArena(data: GameData, sc: Scenario, seed: number): Field {
  return emptyField(data, mapDef(sc.map, sc.riverM, sc.fordZ), { ...MOVE_MAP.centre }, MOVE_MAP.startS, seed);
}
