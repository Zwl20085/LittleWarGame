import type { GameData } from '../../../src/data/types';
import type { CityDef, MapDef, ObjectiveDef, TownDef } from '../../../src/sim/mapdef';
import { MAPS } from '../../../src/sim/maps';
import { createMatch } from '../../../src/sim/sim';
import type { FrontInfo } from '../../../src/sim/frontai';
import type { V2 } from '../../../src/sim/vec';
import type { World } from '../../../src/sim/world';
import { openField, type Field } from '../../../tests/fixtures/firefight';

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
const HOME_INSET_M = 60;
/** Cell of the lab's stand-in for the front planner's enemy-distance grid (m). */
const INFO_CELL_M = 40;

function city(x: number, forwardDeg: number): CityDef {
  const p = { x, z: LAB_MAP.centre.z };
  return { name: { zh: '试验场', en: 'Lab' }, hq: p, exit: p, truck: p, vanguard: [p, p, p], recon: p, strongpoints: [], forwardDeg };
}

/** The match set-up wants an objective per side; these stand at the capitals, away from the fight, and nobody goes there. */
const objective = (id: string, x: number): ObjectiveDef => ({ id, type: 'observation', pos: { x, z: HOME_INSET_M }, name: { zh: '试验场', en: 'Lab' } });

function labMap(kind: Exclude<TerrainKind, 'seed7'>, townX: number): MapDef {
  const { width, depth, centre } = LAB_MAP;
  const towns: TownDef[] = kind === 'town' ? [{ x: centre.x + townX, z: centre.z, r: LAB_MAP.townR, buildings: LAB_MAP.townBuildings, kind: 'village' }] : [];
  return {
    id: `lab_${kind}`, name: { zh: '试验场', en: 'Lab' }, width, depth, seed: 11, baseHeight: 10, noiseAmp: kind === 'hills' ? LAB_MAP.noiseAmp : 0,
    hills: [], ridges: [], roads: [], forests: [], towns, mud: [], rivers: [], cities: [city(HOME_INSET_M, 0), city(width - HOME_INSET_M, 180)], objectives: [objective('lab_a', HOME_INSET_M), objective('lab_b', width - HOME_INSET_M)],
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
  const id = `lab_${kind}`;
  (MAPS as unknown as Record<string, () => MapDef>)[id] = () => labMap(kind, townX);
  const world = createMatch(data, { mapId: id as 'four_cities', factions: 2, infoMode: 'open', seed: 1, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: 1 }).world;
  for (const u of world.units.values()) u.hp = 0;
  world.removeDead();
  world.forts.length = 0;
  world.projectiles.length = 0;
  world.spatial.rebuild([]);
  world.tick = LAB_MAP.startS * world.tickHz;
  const c: V2 = { ...LAB_MAP.centre };
  return withDice({ world, c, shots: [] }, seed);
}

/** Every random stream of the fight starts from its realisation number, so a fight never depends on which worker ran it, or after what. */
function withDice(f: Field, seed: number): Field {
  const mix = Math.imul(seed + 1, 2654435761);
  [f.world.rngCombat, f.world.rngScatter, f.world.rngAi].forEach((r, i) => { (r as unknown as { state: number }).state = (mix ^ Math.imul(i + 1, 0x9e3779b9)) | 0; });
  return f;
}
