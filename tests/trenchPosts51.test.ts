import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch, step } from '../src/sim/sim';
import { newFront } from '../src/sim/fronts';
import { manCapitalTrenches } from '../src/sim/homeSlots';
import { trenchSlotsForLine } from '../src/sim/trenchSlots';
import { clearPosts, POST_SHARE, POST_SHARE_AB } from '../src/sim/trenchPosts';
import type { Fort, Front, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';

const pairsUnder = (a: readonly V2[], m: number): number => a.reduce((n, p, i) => n + a.slice(i + 1).filter((q) => dist(p, q) < m).length, 0);

describe('clearPosts', () => {
  const row = [0, 15, 30, 45, 60].map((x) => ({ x, z: 0 }));

  it('drops repeats and keeps the gap between posts', () => {
    expect(clearPosts([...row, ...row, ...row], [], [], 22, 3.5).map((p) => p.x)).toEqual([0, 30, 60]);
  });

  it('keeps clear of the posts other fronts hold', () => {
    expect(clearPosts(row, [{ x: 31, z: 0 }], [], 22, 3.5).map((p) => p.x)).toEqual([0, 60]);
    expect(clearPosts(row, row, [], 22, 3.5)).toEqual([]);
  });

  it('keeps a post the front already mans rather than its neighbour', () => {
    expect(clearPosts(row, [], [{ x: 16, z: 0 }], 22, 3.5).map((p) => p.x).sort((a, b) => a - b)).toEqual([15, 45]);
  });

  it('does not change its input', () => {
    const copy = structuredClone(row);
    clearPosts(row, [], [{ x: 45, z: 0 }], 22, 3.5);
    expect(row).toEqual(copy);
  });
});

describe('capital trenches shared by the recalled fronts', () => {
  const match = createMatch(loadGameData(), { mapId: 'generated', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true });
  const world = match.world;
  for (let i = 0; i < 2 * world.tickHz; i++) step(match);
  const f = world.factions[0];
  const hq = world.hqPos(0);
  const fronts: Front[] = [];
  const squads: Unit[][] = [];

  /** Two short finished trench pieces end to end, 230 m from the HQ (as dug round a threatened capital). */
  function digPieces(): void {
    const proto = { owner: 0, kind: 'trench', hp: 100, maxHp: 100, progress: 1, facing: 0, tier: 0 };
    for (let k = 0; k < 4; k++) {
      const start = { x: hq.x + 230, z: hq.z - 60 + k * 30 };
      const end = { x: start.x, z: start.z + 30 };
      world.forts.push({ ...proto, id: 90000 + k, start, end, pos: { x: start.x, z: start.z + 15 } } as unknown as Fort);
    }
  }

  function setUp(): void {
    digPieces();
    for (let k = 0; k < 3; k++) {
      const s = newFront(world, f, world.objectives[0], 0, 0.3);
      s.reason = 'reason.homeDefence';
      f.fronts.push(s);
      fronts.push(s);
      squads.push(Array.from({ length: 12 }, () => world.spawnUnit(0, 'infantry', world.cityOf(0).exit, s.id)));
    }
  }

  function deal(): V2[] {
    for (const s of fronts) s.slots = {};
    fronts.forEach((s, k) => {
      // Ring slots far out: a squad that gets no bay keeps its own.
      const slots: Record<number, V2> = Object.fromEntries(squads[k].map((u, i) => [u.id, { x: hq.x - 600 - k * 200, z: hq.z + i * 30 }]));
      manCapitalTrenches(world, f, s, squads[k], slots);
      s.slots = slots;
    });
    return fronts.flatMap((s) => Object.values(s.slots)).filter((p) => p.x > hq.x);
  }

  it('puts one squad on a bay, whatever the number of fronts, and still mans the trench', () => {
    setUp();
    const piece = world.forts[world.forts.length - 1];
    expect(trenchSlotsForLine(world, 0, piece.start!, piece.end!, 12, undefined, true).length).toBeGreaterThan(0);
    const posts = deal();
    expect(posts.length).toBeGreaterThanOrEqual(3);
    expect(pairsUnder(posts, POST_SHARE.gapM)).toBe(0);
  });

  it('keeps the same squads on the bays when the fronts are planned again', () => {
    deal();
    const before = fronts.map((s) => ({ ...s.slots }));
    fronts.forEach((s, k) => {
      const slots = { ...before[k] };
      manCapitalTrenches(world, f, s, squads[k], slots);
      expect(slots).toEqual(before[k]);
    });
  });

  it('stacked the fronts on the same bays before (switch off)', () => {
    POST_SHARE_AB.home = false;
    try {
      expect(pairsUnder(deal(), 1)).toBeGreaterThan(0);
    } finally {
      POST_SHARE_AB.home = true;
    }
  });
});
