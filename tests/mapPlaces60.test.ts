import { describe, expect, it } from 'vitest';
import { captureRoom } from '../src/sim/captureHold';
import { generateMap } from '../src/sim/mapgen';
import type { MapDef } from '../src/sim/mapdef';
import { MAPS } from '../src/sim/maps';
import { NavGrid } from '../src/sim/nav';
import { Terrain } from '../src/sim/terrain';

/**
 * A place nobody can walk to is never taken, and an attack on it never ends (the north ridge of the 1v1 map, 6.0). The hilltop itself was
 * passable: only the walking region of the capitals tells. (Asked for ground inside the
 * circle that captures: the centre of a village may lie under a house.)
 */
function unreachable(def: MapDef): string[] {
  const nav = new NavGrid(new Terrain(def), { vehicle: false, maxSlopeDeg: 35 });
  const out: string[] = [];
  for (const c of def.cities) for (const o of def.objectives) if (!nav.reachableNear(o.pos, nav.regionFrom(c.exit), captureRoom({ radius: o.radius ?? 30 }))) out.push(`${c.name.en}: ${o.id}`);
  return out;
}

describe('every place can be reached on foot from every capital', () => {
  for (const [id, make] of Object.entries(MAPS)) it(id, () => { expect(unreachable(make())).toEqual([]); });
  for (const [factions, seed] of [[2, 3], [4, 7]]) it(`generated, ${factions} sides, seed ${seed}`, () => { expect(unreachable(generateMap({ seed, factions, size: 'medium' }))).toEqual([]); });
});
