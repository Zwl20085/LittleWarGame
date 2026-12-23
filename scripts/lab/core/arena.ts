import type { GameData } from '../../../src/data/types';
import type { CityDef, MapDef, ObjectiveDef } from '../../../src/sim/mapdef';
import { MAPS } from '../../../src/sim/maps';
import { createMatch } from '../../../src/sim/sim';
import type { V2 } from '../../../src/sim/vec';
import type { Field } from '../../../tests/fixtures/firefight';

/**
 * Lab ground: a small hand-made map (no generator, about 0.1 s to build) registered with the sim's map table
 * at run time, so the game itself never sees it. The match is emptied of its armies; a family puts its own units on.
 */
const HOME_INSET_M = 60;
const NAME = { zh: '试验场', en: 'Lab' };

function city(p: V2, forwardDeg: number): CityDef {
  return { name: NAME, hq: p, exit: p, truck: p, vanguard: [p, p, p], recon: p, strongpoints: [], forwardDeg };
}

/** The match set-up wants an objective per side; these stand in the corners, away from the experiment, and nobody goes there. */
const objective = (id: string, x: number): ObjectiveDef => ({ id, type: 'observation', pos: { x, z: HOME_INSET_M }, name: NAME });

/** Two capitals at mid depth on the west and east edges, and the two objectives. */
export function homes(width: number, depth: number): Pick<MapDef, 'cities' | 'objectives'> {
  return {
    cities: [city({ x: HOME_INSET_M, z: depth / 2 }, 0), city({ x: width - HOME_INSET_M, z: depth / 2 }, 180)],
    objectives: [objective('lab_a', HOME_INSET_M), objective('lab_b', width - HOME_INSET_M)],
  };
}

/** A match on `def` without units, works or shells, at game second `startS`, with the dice of realisation `seed`. `c`: the point a family measures from. */
export function emptyField(data: GameData, def: MapDef, c: V2, startS: number, seed: number): Field {
  (MAPS as unknown as Record<string, () => MapDef>)[def.id] = () => def;
  const world = createMatch(data, { mapId: def.id as 'four_cities', factions: 2, infoMode: 'open', seed: 1, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: 1 }).world;
  for (const u of world.units.values()) u.hp = 0;
  world.removeDead();
  world.forts.length = 0;
  world.projectiles.length = 0;
  world.spatial.rebuild([]);
  world.tick = startS * world.tickHz;
  return withDice({ world, c, shots: [] }, seed);
}

/** Every random stream starts from the realisation number, so a run never depends on which worker ran it, or after what. */
export function withDice(f: Field, seed: number): Field {
  const mix = Math.imul(seed + 1, 2654435761);
  [f.world.rngCombat, f.world.rngScatter, f.world.rngAi].forEach((r, i) => { (r as unknown as { state: number }).state = (mix ^ Math.imul(i + 1, 0x9e3779b9)) | 0; });
  return f;
}
