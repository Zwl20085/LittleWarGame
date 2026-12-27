import type { GameData } from '../../../src/data/types';
import type { MapDef } from '../../../src/sim/mapdef';
import { handProfile } from '../../../src/sim/riverProfile';
import type { V2 } from '../../../src/sim/vec';
import type { Field } from '../../../tests/fixtures/firefight';
import { layDeck } from '../../../src/sim/pontoonDeck';
import { emptyField, homes } from '../core/arena';
import type { MapKind, Scenario } from './scenario';

/**
 * Movement-lab ground: level open country 1400 x 1000 m with a west-east road through the middle.
 * `bridge` / `ford`: a river runs north-south through the middle, so the road crosses it on one bridge;
 * `ford` adds a shallow crossing `fordZ` m down the river (a ford point of a river of one width, as before 6.0).
 * `stretch` (6.0, riverProfile.ts): the river is `wideM` wide and deep, `riverM` wide at the bridge, and has one fordable
 * stretch `fordLenM` long and `riverM` wide whose middle lies `fordZ` m down the river. `junction`: a north-south road instead of the river.
 * `pontoon` (6.0 stage E): the river with no road, and one engineer pontoon laid where the road would cross (pontoonDeck.layDeck).
 */
export const MOVE_MAP = { width: 1400, depth: 1000, centre: { x: 700, z: 500 }, startS: 500, edgeM: 40, riverStepM: 20, pontoonBankM: 3, pontoonWidthM: 9 } as const;

function mapDef(kind: MapKind, riverM: number, fordZ: number, wideM: number, fordLenM: number): MapDef {
  const { width, depth, centre, edgeM } = MOVE_MAP;
  const we: V2[] = [{ x: edgeM, z: centre.z }, { x: width - edgeM, z: centre.z }];
  const ns: V2[] = [{ x: centre.x, z: edgeM }, { x: centre.x, z: depth - edgeM }];
  const river: V2[] = [];
  for (let z = -10; z <= depth + 10; z += MOVE_MAP.riverStepM) river.push({ x: centre.x, z });
  const ford = [{ x: centre.x, z: centre.z + fordZ }];
  const rivers = kind === 'junction' ? [] : kind === 'stretch' ? [handProfile(river, ford, [we], { narrowM: riverM, wideM: Math.max(wideM, riverM), fordLenM, bridgeM: 60 })]
    : [{ points: river, width: riverM, fords: kind === 'ford' ? ford : [] }];
  return {
    id: `lab_move_${kind}_${riverM}_${fordZ}_${wideM}_${fordLenM}`, name: { zh: '试验场', en: 'Lab' }, width, depth, seed: 11, baseHeight: 10, noiseAmp: 0,
    hills: [], ridges: [], roads: kind === 'junction' ? [we, ns] : kind === 'pontoon' ? [] : [we], forests: [], towns: [], mud: [], rivers, ...homes(width, depth),
  };
}

export function makeArena(data: GameData, sc: Scenario, seed: number): Field {
  const f = emptyField(data, mapDef(sc.map, sc.riverM, sc.fordZ, sc.wideM, sc.fordLenM), { ...MOVE_MAP.centre }, MOVE_MAP.startS, seed);
  if (sc.map === 'pontoon') {
    const half = sc.riverM / 2 + MOVE_MAP.pontoonBankM;
    layDeck(f.world, -1, { x: MOVE_MAP.centre.x - half, z: MOVE_MAP.centre.z }, { x: MOVE_MAP.centre.x + half, z: MOVE_MAP.centre.z }, MOVE_MAP.pontoonWidthM);
  }
  return f;
}
