import type { GameData } from '../../../src/data/types';
import type { CityDef, MapDef, ObjectiveDef } from '../../../src/sim/mapdef';
import { MAPS } from '../../../src/sim/maps';
import { seedStocks } from '../../../src/sim/settlements';
import { createMatch, type Match } from '../../../src/sim/sim';
import type { MatchConfig } from '../../../src/sim/types';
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

/** A settlement of a hand-made lab map: an objective (and, for a town or city, a stock place) with its first owner (-1: nobody's). */
export interface LabPlace { readonly id: string; readonly pos: V2; readonly kind: 'village' | 'town' | 'city'; readonly owner: number; /** Houses drawn there (0: open ground). */ readonly buildings?: number; readonly radius?: number }

export interface LabMapSpec {
  readonly id: string;
  readonly width: number;
  readonly depth: number;
  /** The capitals of faction 0 and 1 (their stock place stands on the same point). */
  readonly capitals: readonly [V2, V2];
  readonly places: readonly LabPlace[];
  readonly roads: V2[][];
  readonly rivers: MapDef['rivers'];
  /** Relief (none: level ground). */
  readonly noiseAmp?: number;
  readonly hills?: MapDef['hills'];
}

/** A map (level unless the spec gives relief) with two capitals, owned settlements, roads and rivers (a road over a river is a bridge). */
export function labMap(s: LabMapSpec): MapDef {
  const [a, b] = s.capitals;
  return {
    id: s.id, name: NAME, width: s.width, depth: s.depth, seed: 11, baseHeight: 10, noiseAmp: s.noiseAmp ?? 0, hills: s.hills ?? [], ridges: [], roads: s.roads, forests: [], mud: [], rivers: s.rivers,
    towns: s.places.filter((p) => (p.buildings ?? 0) > 0).map((p) => ({ x: p.pos.x, z: p.pos.z, r: p.radius ?? 60, buildings: p.buildings!, kind: p.kind })),
    cities: [city(a, a.x < b.x ? 0 : 180), city(b, a.x < b.x ? 180 : 0)],
    objectives: s.places.map((p) => ({ id: p.id, type: 'settlement' as const, pos: p.pos, name: NAME, kind: p.kind, radius: p.radius ?? 60 })),
  };
}

/**
 * A whole match (for sim.step: HQ, fronts, supply) on a lab map, emptied of its armies and works. Every settlement
 * has the owner the map gives it, the stocks are set for those owners, `armyScale` as in a game (the rules scale
 * with it). Both sides have the given doctrines (the same one unless a scenario says otherwise) and the balanced
 * production personality, so that two equal armies are led alike. The fronts the match set-up made are kept.
 */
export function emptyMatch(data: GameData, def: MapDef, places: readonly LabPlace[], armyScale: number, startS: number, seed: number, doctrines: readonly [string, string] = ['builder', 'builder']): Match {
  (MAPS as unknown as Record<string, () => MapDef>)[def.id] = () => def;
  const match = createMatch(data, { mapId: def.id as 'four_cities', factions: 2, infoMode: 'open', seed: 1, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale, doctrines: doctrines as unknown as MatchConfig['doctrines'], personalities: ['balanced', 'balanced'] });
  const world = match.world;
  for (const u of world.units.values()) u.hp = 0;
  world.removeDead();
  world.forts.length = 0;
  world.projectiles.length = 0;
  world.spatial.rebuild([]);
  for (const p of places) world.objectives.find((o) => o.id === p.id)!.owner = p.owner;
  seedStocks(world);
  world.tick = startS * world.tickHz;
  withDice({ world, c: { x: def.width / 2, z: def.depth / 2 }, shots: [] }, seed);
  return match;
}
