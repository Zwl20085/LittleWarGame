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
 * a ford lies `fordZ` m along it). `village`: a neutral village with houses in the middle. `hills`: the level map with the
 * relief of a generated one (HILLS, mirrored west-east), for what walks to a height.
 */
const NARROW = { width: 2800, depth: 1600, centre: { x: 1400, z: 800 }, capitalX: 1250, villageX: 250, villageZ: [-560, -280, 0, 280, 560], rearX: 0, rearZ: [] as number[], lineM: 1400 };
/** `wide` (the grand envelopment): 4400 m west-east by 3200 m, a line of 3000 m with eleven villages a side and three more 850 m from the middle on each side's road to its capital. */
const WIDE = { width: 4400, depth: 3200, centre: { x: 2200, z: 1600 }, capitalX: 2050, villageX: 250, villageZ: [-1400, -1120, -840, -560, -280, 0, 280, 560, 840, 1120, 1400], rearX: 850, rearZ: [-800, 0, 800], lineM: 3000 };
export const CMD_MAP = { ...NARROW, edgeM: 40, riverStepM: 20, villageHouses: 14 };
/** Relief of `hills`: noise as the hand-made maps have it, hills of 14-45 m as the generator's; [x from the middle, z from the middle, radius, height], each also at -x. */
const HILLS = { noiseAmp: 13, at: [[130, -420, 90, 22], [380, -150, 120, 30], [330, 330, 100, 24], [620, 80, 140, 38], [560, -520, 110, 28], [820, 420, 130, 34], [900, -330, 100, 20]] as const };
/** The run's map (one scenario at a time in a worker): the readers of CMD_MAP see the map of the scenario that was last built. */
export function useMap(kind: string): void { Object.assign(CMD_MAP, kind === 'wide' ? WIDE : NARROW); }

export function places(sc: Scenario): LabPlace[] {
  useMap(sc.map);
  const { centre: c, villageX, villageZ, rearX, rearZ } = CMD_MAP;
  const own = [0, 1].flatMap((f) => [
    ...villageZ.map((z, i): LabPlace => ({ id: `v${f}_${i}`, pos: { x: c.x + (f === 0 ? -villageX : villageX), z: c.z + z }, kind: 'village', owner: sc.placeOwners[`v${f}_${i}`] ?? f })),
    ...rearZ.map((z, i): LabPlace => ({ id: `r${f}_${i}`, pos: { x: c.x + (f === 0 ? -rearX : rearX), z: c.z + z }, kind: 'village', owner: sc.placeOwners[`r${f}_${i}`] ?? f })),
  ]);
  return sc.map === 'village' ? [...own, { id: 'mid', pos: { ...c }, kind: 'village', owner: -1, buildings: CMD_MAP.villageHouses, radius: 70 }] : own;
}

export function makeArena(data: GameData, sc: Scenario, seed: number): Match {
  useMap(sc.map);
  const { width, depth, centre: c, capitalX, villageX, edgeM } = CMD_MAP;
  const ns = (x: number): V2[] => [{ x, z: edgeM }, { x, z: depth - edgeM }];
  const river: V2[] = [];
  for (let z = -10; z <= depth + 10; z += CMD_MAP.riverStepM) river.push({ x: c.x, z });
  const ps = places(sc);
  const def = labMap({
    id: `lab_cmd_${sc.map}_${sc.riverM}_${sc.fordZ}_${Object.entries(sc.placeOwners).map(([k, v]) => `${k}${v}`).join('')}`, width, depth, places: ps,
    capitals: [{ x: c.x - capitalX, z: c.z }, { x: c.x + capitalX, z: c.z }],
    roads: [[{ x: edgeM, z: c.z }, { x: width - edgeM, z: c.z }], ns(c.x - villageX), ns(c.x + villageX), ...(CMD_MAP.rearX > 0 ? [ns(c.x - CMD_MAP.rearX), ns(c.x + CMD_MAP.rearX)] : [])],
    rivers: sc.map === 'river' ? [{ points: river, width: sc.riverM, fords: [{ x: c.x, z: c.z + sc.fordZ }] }] : [],
    ...(sc.map === 'hills' ? { noiseAmp: HILLS.noiseAmp, hills: HILLS.at.flatMap(([x, z, r, h]) => [-x, x].map((dx) => ({ x: c.x + dx, z: c.z + z, r, h }))) } : {}),
  });
  return emptyMatch(data, def, ps, sc.armyScale || (data.rules.proposed_defaults.army_scale ?? 1), sc.startS, seed, sc.doctrines);
}
