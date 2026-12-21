import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { thinkGarrison } from '../src/sim/command';
import { garrisonPost } from '../src/sim/garrisonPosts';
import { DISPERSE, FORMATION } from '../src/sim/formationTable';
import { dist } from '../src/sim/vec';

/** 5.1 crowding round 5 (item 2): a town garrison of twenty squads stood inside one 40 m disc. */
describe('5.1 garrison posts', () => {
  const data = loadGameData();
  const match = createMatch(data, { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: data.rules.proposed_defaults.army_scale ?? 10 });
  const world = match.world;
  const town = world.objectives.find((o) => o.kind === 'town')!;
  const nav = world.nav(false, 35);

  it('twenty squads of one town garrison get posts at the town gap across the settlement, not one spot', () => {
    expect(town).toBeDefined();
    const units = Array.from({ length: 20 }, (_, k) => {
      const u = world.spawnUnit(0, 'infantry', nav.nearestPassable({ x: town.pos.x + 300 + (k % 5) * 6, z: town.pos.z + Math.floor(k / 5) * 6 }, 40)!, world.factions[0].mainFront);
      u.opRole = 'garrison';
      u.opObjective = town.id;
      u.opTarget = null;
      return u;
    });
    world.spatial.rebuild(world.aliveUnits);
    for (const u of units) thinkGarrison(world, u);
    const posts = units.map((u) => u.opTarget!);
    expect(posts.every((p) => p !== null)).toBe(true);
    let closest = Infinity;
    for (let i = 0; i < posts.length; i++) for (let j = i + 1; j < posts.length; j++) closest = Math.min(closest, dist(posts[i], posts[j]));
    // Most crowded 40 m disc round any post.
    const disc = Math.max(...posts.map((p) => posts.filter((q) => dist(p, q) <= 20).length));
    const spread = Math.max(...posts.map((p) => dist(p, town.pos)));
    process.stdout.write(`GARRISON20 closest post pair ${closest.toFixed(1)} m, densest 40 m disc ${disc}, farthest post ${spread.toFixed(0)} m\n`);
    // Snapping to open ground (houses) moves a post by a few metres at most.
    expect(closest).toBeGreaterThanOrEqual(FORMATION.infantry.lateralM * DISPERSE.townGapShare * 0.5);
    expect(disc).toBeLessThanOrEqual(5);
    for (const u of units) u.hp = 0;
  });

  it('raw layout: crews take the edge ring first; slots held by mates are skipped', () => {
    const mg = world.spawnUnit(0, 'mg', town.pos, world.factions[0].mainFront);
    mg.opRole = 'garrison';
    mg.opObjective = town.id;
    const rifle = world.spawnUnit(0, 'infantry', town.pos, world.factions[0].mainFront);
    rifle.opRole = 'garrison';
    rifle.opObjective = town.id;
    const a = garrisonPost(world, mg, town, 0);
    const b = garrisonPost(world, rifle, town, 0);
    expect(dist(a, town.pos)).toBeGreaterThan(dist(b, town.pos));
    rifle.opTarget = b;
    const c = garrisonPost(world, world.spawnUnit(0, 'infantry', town.pos, world.factions[0].mainFront), town, 0);
    expect(dist(c, b)).toBeGreaterThanOrEqual(FORMATION.infantry.lateralM * DISPERSE.townGapShare * 0.8 - 1e-6);
  });
});
