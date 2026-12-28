import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { ARSENAL } from '../src/render/fx/arsenal';
import { BATTLE } from '../src/render/fx/battleSmoke';
import { lastingCost } from '../src/render/fx/coverageBudget';
import { expandRecipe, type SpawnCtx } from '../src/render/fx/expand';
import { REC, SMOKE_FILL, UPRIGHT } from '../src/render/fx/layout';
import { planExplosion, planMuzzle } from '../src/render/fx/ordnance';
import { RECIPES, RECIPES_WINTER } from '../src/render/fx/recipes';
import { blastLooks, blastRecipe, JET_FOOT, SOIL, type BlastId } from '../src/render/fx/recipes/blast';
import { makeRng } from '../src/render/fx/rng';

/** One row per weapon (render/fx/arsenal.ts), one template for every burst. */
const { weapons } = loadGameData();

describe('arsenal', () => {
  it('has a row for every weapon; what bursts has a burst, what is fired has a muzzle', () => {
    for (const [id, w] of weapons) {
      const row = ARSENAL[id];
      expect(row, id).toBeDefined();
      if (w.blastRadius > 0) expect(row.burst, id).toBeDefined();
      if (w.fireMode === 'ballistic') expect(row.muzzle, id).toBeDefined();
    }
  });

  it('names only looks that exist, in summer and in winter', () => {
    for (const set of [RECIPES, RECIPES_WINTER]) {
      expect([...set.keys()].sort()).toEqual([...RECIPES.keys()].sort());
      for (const [id, a] of Object.entries(ARSENAL)) {
        expect(set.has(planMuzzle(id, true).recipe), id).toBe(true);
        for (const s of ['ground', 'water', 'building', 'vehicle'] as const) expect(set.has(planExplosion(20, 'he', s, 0, id).recipe), id).toBe(true);
        if (a.burst) expect(set.has(blastRecipe(a.burst.look)), id).toBe(true);
      }
    }
  });

  it('tells the heavy arms apart on the same ground', () => {
    const looks = ['mortar_shell', 'howitzer_shell', 'salvo_rocket', 'air_bomb', 'missile', 'rail_light'].map((id) => planExplosion(20, 'shell', 'ground', 0, id).recipe);
    expect(new Set(looks).size).toBe(looks.length);
    expect(planExplosion(20, 'he', 'water', 0, 'torpedo').recipe).toBe('blast.torpedo');
    expect(planExplosion(20, 'he', 'water', 0, 'depth_charge').recipe).toBe('blast.depth');
    expect(planExplosion(20, 'shell', 'water', 0, 'howitzer_shell').recipe).toBe('blast.splash');
  });

  it('a burst that swallows a house is not a hit on its roof; a stores fire in the air is not a collapse', () => {
    expect(planExplosion(80, 'shell', 'building', 6, 'missile').recipe).toBe('blast.missile');
    expect(planExplosion(18, 'shell', 'building', 6, 'howitzer_shell').recipe).toBe('blast.building');
    expect(planExplosion(20, 'he', 'ground', 2.6, 'supply_dump').recipe).not.toBe('collapse');
  });
});

describe('the template', () => {
  const run = (id: string, scale: number) => {
    const recs: { pool: string; r: Float32Array }[] = [];
    const ctx: SpawnCtx = { x: 0, y: 5, z: 0, scale, fx: 1, fy: 0, fz: 0, now: 10, ground: () => 5, wind: { x: 1, y: 0, z: 0 }, detail: 1, ppm: 6, smoke: 1, tier: 0, budget: 1 };
    expandRecipe(RECIPES.get(id)!, ctx, makeRng(3), { spawn: (pool, _b, r) => { recs.push({ pool, r: r.slice() }); return true; } });
    return recs;
  };
  it('stands the thrown-up earth on the ground, at every scale', () => {
    const looks = blastLooks(SOIL.summer);
    for (const id of Object.keys(looks) as BlastId[]) for (const scale of [0.5, 1, 3]) {
      const jets = run(blastRecipe(id), scale).filter((q) => q.pool === 'smoke' && q.r[REC.rot] >= UPRIGHT);
      if (!looks[id].jet) { expect(jets.length).toBe(0); continue; }
      expect(jets.length).toBe(looks[id].jet!.n ?? 1);
      for (const j of jets) {
        const foot = j.r[REC.py] - 5 - j.r[REC.size0] * SMOKE_FILL * JET_FOOT;
        expect(Math.abs(foot), id).toBeLessThan(j.r[REC.size0] * 0.06);
      }
    }
  });
  it('counts the smoke that hangs after every burst against the budget of the view', () => {
    for (const [id, b] of Object.entries(blastLooks(SOIL.summer))) {
      const r = RECIPES.get(blastRecipe(id as BlastId));
      const lasts = r !== undefined && lastingCost(r) > 0;
      expect([id, lasts, BATTLE.gated.includes(blastRecipe(id as BlastId))]).toEqual([id, !!b.hang, !!b.hang]);
    }
  });
  it('keeps a burst cheap: a shell is under fifty pictures of smoke', () => {
    expect(run('blast.shell', 1).filter((q) => q.pool === 'smoke').length).toBeLessThan(50);
    expect(run('blast.missile', 2.4).filter((q) => q.pool === 'smoke').length).toBeLessThan(140);
  });
});
