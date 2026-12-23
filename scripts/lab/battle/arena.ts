import type { GameData } from '../../../src/data/types';
import type { MapDef, TownDef } from '../../../src/sim/mapdef';
import type { FrontInfo } from '../../../src/sim/frontai';
import type { World } from '../../../src/sim/world';
import { openField, type Field } from '../../../tests/fixtures/firefight';
import { emptyField, homes, withDice } from '../core/arena';

/**
 * Battle-lab ground: a small hand-made map (no generator, about 0.1 s to build) registered with the sim's
 * map table at run time, so the game itself never sees it. `flat` is bare level ground, `hills` the same with
 * gentle relief, `town` has a small town on the defended point, `seed7` is the bare field of generated map
 * seed 7 the 5.1 infantry pairs were measured on (slower to build, 120 m of clear ground each way).
 */
export const TERRAINS = ['flat', 'hills', 'town', 'seed7'] as const;
export type TerrainKind = (typeof TERRAINS)[number];

/** Map size (m), the fight's centre on it and the game second a fight starts at. */
const LAB_MAP = { width: 1600, depth: 640, centre: { x: 800, z: 320 }, startS: 500, noiseAmp: 7, townR: 45, townBuildings: 12 } as const;
/** Cell of the lab's stand-in for the front planner's enemy-distance grid (m). */
const INFO_CELL_M = 40;

function labMap(kind: Exclude<TerrainKind, 'seed7'>, townX: number): MapDef {
  const { width, depth, centre } = LAB_MAP;
  const towns: TownDef[] = kind === 'town' ? [{ x: centre.x + townX, z: centre.z, r: LAB_MAP.townR, buildings: LAB_MAP.townBuildings, kind: 'village' }] : [];
  return {
    id: `lab_${kind}`, name: { zh: '试验场', en: 'Lab' }, width, depth, seed: 11, baseHeight: 10, noiseAmp: kind === 'hills' ? LAB_MAP.noiseAmp : 0,
    hills: [], ridges: [], roads: [], forests: [], towns, mud: [], rivers: [], ...homes(width, depth),
  };
}

/** Distance to the nearest living enemy per coarse cell: what the planner's front info gives the unit tactics. */
export function refreshFrontInfo(world: World): void {
  const nx = Math.ceil(world.terrain.width / INFO_CELL_M);
  const nz = Math.ceil(world.terrain.depth / INFO_CELL_M);
  world.frontInfo = world.factions.map((f): FrontInfo => {
    const foes = world.aliveUnits.filter((u) => u.hp > 0 && u.owner !== f.id);
    const enemyDist = Float32Array.from({ length: nx * nz }, (_, k) => {
      const x = ((k % nx) + 0.5) * INFO_CELL_M;
      const z = (Math.floor(k / nx) + 0.5) * INFO_CELL_M;
      return foes.reduce((d, u) => Math.min(d, Math.hypot(u.pos.x - x, u.pos.z - z)), 1e6);
    });
    return { cells: [], enemyDist, nx, nz, cell: INFO_CELL_M };
  });
}

/** An empty field with fresh state and the dice of realisation `seed`. `townX`: town centre along the attack axis from the middle. */
export function makeArena(data: GameData, kind: TerrainKind, seed: number, townX: number): Field {
  if (kind === 'seed7') return withDice(openField(data), seed);
  return emptyField(data, labMap(kind, townX), { ...LAB_MAP.centre }, LAB_MAP.startS, seed);
}
