import type { GameData } from '../../../src/data/types';
import type { Match } from '../../../src/sim/sim';
import type { V2 } from '../../../src/sim/vec';
import { emptyMatch, labMap } from '../core/arena';
import type { Scenario } from './scenario';

/**
 * Supply-lab ground: level country, as long as the furthest front needs. Faction 0's capital (the stock) stands
 * `capitalX` m from the west edge on the main west-east road; faction 1's capital is at the far east end, out of the
 * way. A front off the main road has a spur road to it. `river: bridge`: a river crosses the map `riverX` m east of the
 * capital, with no ford: the main road's bridge is the only way over.
 */
export const SUPPLY_MAP = { capitalX: 420, beyondM: 520, farEdgeM: 160, halfDepthM: 520, edgeM: 40, riverStepM: 20, startS: 300 } as const;

export interface Ground { readonly match: Match; /** The capital (and stock) of faction 0. */ readonly home: V2 }

export function makeArena(data: GameData, sc: Scenario, seed: number): Ground {
  const far = Math.max(...sc.fronts.map((f) => f.x + f.advanceM), ...sc.enemy.map((e) => e.x + e.ringM));
  const halfZ = Math.max(SUPPLY_MAP.halfDepthM, ...sc.fronts.map((f) => Math.abs(f.z) + f.widthM / 2 + 240), ...sc.enemy.map((e) => Math.abs(e.z) + Math.max(e.ringM + 240, e.lineM / 2, e.ringM + e.lineM > 0 ? 0 : 240)), sc.river === 'two-bridges' ? Math.abs(sc.bridge2Z) + 200 : 0);
  const width = Math.ceil((SUPPLY_MAP.capitalX + far + SUPPLY_MAP.beyondM + SUPPLY_MAP.farEdgeM) / 16) * 16;
  const depth = Math.ceil((2 * halfZ) / 16) * 16;
  const home: V2 = { x: SUPPLY_MAP.capitalX, z: depth / 2 };
  const roads: V2[][] = [[{ x: SUPPLY_MAP.edgeM, z: home.z }, { x: width - SUPPLY_MAP.edgeM, z: home.z }]];
  for (const f of sc.fronts) if (Math.abs(f.z) > 30) roads.push([{ x: home.x + f.x - 120, z: home.z }, { x: home.x + f.x - 120, z: home.z + f.z }]);
  if (sc.river === 'two-bridges') {
    const a = home.x + sc.riverX - 300;
    const b = home.x + sc.riverX + 300;
    roads.push([{ x: a, z: home.z }, { x: a, z: home.z + sc.bridge2Z }, { x: b, z: home.z + sc.bridge2Z }, { x: b, z: home.z }]);
  }
  const river: V2[] = [];
  for (let z = -10; z <= depth + 10; z += SUPPLY_MAP.riverStepM) river.push({ x: home.x + sc.riverX, z });
  const def = labMap({
    id: `lab_supply_${width}_${depth}_${sc.river}_${sc.riverX}_${sc.riverM}_${sc.bridge2Z}_${roads.length}_${sc.fronts.map((f) => `${f.x}.${f.z}`).join('_')}`, width, depth,
    capitals: [home, { x: width - SUPPLY_MAP.farEdgeM, z: home.z }],
    // The match set-up wants a settlement for the fronts to name; it stands by the enemy capital and nobody goes there.
    places: [{ id: 'far', pos: { x: width - SUPPLY_MAP.farEdgeM, z: home.z - 200 }, kind: 'village', owner: 1 }],
    roads, rivers: sc.river !== 'none' ? [{ points: river, width: sc.riverM, fords: [] }] : [],
  });
  const match = emptyMatch(data, def, [{ id: 'far', pos: { x: 0, z: 0 }, kind: 'village', owner: 1 }], sc.armyScale || (data.rules.proposed_defaults.army_scale ?? 1), SUPPLY_MAP.startS, seed);
  return { match, home };
}
