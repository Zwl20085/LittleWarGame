import { describe, expect, it } from 'vitest';
import { farBoost } from '../src/render/fx/fxSystem';
import { FX_LOOK } from '../src/render/fx/materials';
import { burstScale, ORDNANCE, ordnanceScale, planExplosion, planMuzzle, tracerLook } from '../src/render/fx/ordnance';
import { RECIPES } from '../src/render/fx/recipes';
import { HAZE, HazeField, STREAM, Streams } from '../src/render/fx/streams';
import { TownFires } from '../src/render/fx/towns';

describe('ordnance scale', () => {
  it('ranks the weapons by blast radius and kind', () => {
    const at = ordnanceScale(3, 'ap');
    const heavy = ordnanceScale(7, 'ap');
    const mortar = ordnanceScale(11, 'shell');
    const howitzer = ordnanceScale(16, 'shell');
    expect(howitzer).toBe(1);
    expect(mortar).toBe(ORDNANCE.mortar);
    expect(at).toBeLessThan(heavy);
    expect(heavy).toBeLessThan(mortar);
    expect(ordnanceScale(4, 'he')).toBeGreaterThanOrEqual(ORDNANCE.heMin);
    expect(ordnanceScale(1000, 'he')).toBe(ORDNANCE.heMax);
    expect(ordnanceScale(Number.NaN, 'ap')).toBe(ORDNANCE.apBase);
  });
});

describe('drawn burst size (5.1 artillery splash scale)', () => {
  it('follows the wider blast, while the ordnance is still told by its own radius', () => {
    expect(burstScale(18, 27)).toBeCloseTo(1.5);
    expect(burstScale(12, 18)).toBeCloseTo(1.5);
    expect(burstScale(18)).toBe(1);
    expect(burstScale(18, 9)).toBe(1);
    expect(burstScale(0, 5)).toBe(1);
    expect(burstScale(18, Number.NaN)).toBe(1);
    expect(planExplosion(12, 'shell', 'ground', 0).scale).toBe(ORDNANCE.mortar);
  });
});

describe('explosion routing', () => {
  it('sends ground bursts to the staged impact with a scar sized by ordnance', () => {
    const big = planExplosion(16, 'shell', 'ground', 0.2);
    const small = planExplosion(3, 'ap', 'ground', 0.2);
    expect(big.recipe).toBe('impact.ground');
    expect(small.recipe).toBe('impact.ground');
    expect(big.at).toBe('ground');
    expect(big.scar!.radius).toBeGreaterThan(small.scar!.radius);
    expect(big.shake).toBeGreaterThan(0);
    expect(small.shake).toBe(0);
    expect(big.haze).toBe(1);
  });

  it('recognises water, building collapses, roof hits, armour and airbursts', () => {
    expect(planExplosion(11, 'shell', 'water', 0).recipe).toBe('impact.water');
    expect(planExplosion(12, 'he', 'building', 6).recipe).toBe('collapse');
    expect(planExplosion(11, 'shell', 'building', 5).recipe).toBe('impact.building');
    expect(planExplosion(6, 'ap', 'vehicle', 1).recipe).toBe('impact.armour');
    expect(planExplosion(11, 'shell', 'ground', 4).recipe).toBe('impact.air');
    // A shell on the ground next to a building is still a ground burst.
    expect(planExplosion(11, 'shell', 'building', 0.5).recipe).toBe('impact.ground');
    // HE on a vehicle (a mine) stays a ground burst: only AP rounds are armour hits.
    expect(planExplosion(4, 'he', 'vehicle', 0.5).recipe).toBe('impact.ground');
  });

  it('every planned recipe exists', () => {
    const plans = [
      planExplosion(16, 'shell', 'ground', 0), planExplosion(11, 'shell', 'water', 0), planExplosion(12, 'he', 'building', 6),
      planExplosion(11, 'shell', 'building', 5), planExplosion(6, 'ap', 'vehicle', 1), planExplosion(11, 'shell', 'ground', 4),
    ];
    for (const p of plans) expect(RECIPES.has(p.recipe)).toBe(true);
    for (const w of ['rifle', 'mg', 'coax_mg', 'at_cannon', 'medium_cannon', 'mortar_shell', 'howitzer_shell']) {
      expect(RECIPES.has(planMuzzle(w, w !== 'rifle' && !w.includes('mg')).recipe)).toBe(true);
    }
    for (const id of ['muzzle.dust', 'vehicle.kill', 'wreck.flame', 'wreck.smoke', 'wreck.smoulder', 'wreck.pop', 'ground.fire', 'smoulder', 'haze',
      'impact.small', 'impact.ricochet', 'infantry.down', 'track.dust', 'chimney', 'work.site', 'town.smoke', 'town.fire']) {
      expect(RECIPES.has(id)).toBe(true);
    }
  });
});

describe('muzzles and tracers', () => {
  it('elevates mortar and howitzer blasts and kicks dust under big guns only', () => {
    expect(planMuzzle('mortar_shell', true).elevation).toBeGreaterThan(planMuzzle('howitzer_shell', true).elevation);
    expect(planMuzzle('medium_cannon', true).dust).toBe(true);
    expect(planMuzzle('rifle', false).dust).toBe(false);
    expect(planMuzzle('mg', false).recipe).toBe('muzzle.mg');
  });

  it('gives machine guns bright tracers and rifles faint ones', () => {
    expect(tracerLook('mg').alpha).toBeGreaterThan(tracerLook('rifle').alpha);
    expect(tracerLook('pillbox_mg').color).toBe('mg');
  });
});

describe('streams', () => {
  it('a wreck burns, then smoulders, and is gone after its life', () => {
    const s = new Streams();
    s.add('wreck', 0, 0, 0, 0, STREAM.wreck.life, 42);
    const counts = new Map<string, number>();
    let lights = 0;
    const dt = 1 / 30;
    for (let t = 0; t < STREAM.wreck.life + 1; t += dt) {
      s.update(t, dt, (r) => counts.set(r, (counts.get(r) ?? 0) + 1), () => { lights++; });
    }
    expect(counts.get('wreck.flame')).toBeGreaterThan(100);
    expect(counts.get('wreck.smoke')).toBeGreaterThan(80);
    expect(counts.get('wreck.smoulder')).toBeGreaterThan(5);
    expect(lights).toBeGreaterThan(0);
    expect(s.list.length).toBe(0);
  });

  it('is deterministic for the same frame sequence', () => {
    const run = (): number[] => {
      const s = new Streams();
      s.add('groundFire', 1, 2, 3, 0, 10, 7);
      const seeds: number[] = [];
      for (let t = 0; t < 5; t += 0.05) s.update(t, 0.05, (_r, _x, _y, _z, _k, seed) => seeds.push(seed), () => undefined);
      return seeds;
    };
    expect(run()).toEqual(run());
  });
});

describe('battlefield haze', () => {
  it('merges many hits in one area into a few big puffs and ignores scattered single shots', () => {
    const h = new HazeField();
    let puffs = 0;
    for (let i = 0; i < 40; i++) if (h.add(100 + (i % 5), 200 + (i % 3), 1, i * 0.5)) puffs++;
    expect(puffs).toBeGreaterThan(0);
    expect(puffs).toBeLessThan(40 / HAZE.threshold);
    const lone = new HazeField();
    let single = 0;
    for (let i = 0; i < 10; i++) if (lone.add(i * 500, 0, 1, i * 100)) single++;
    expect(single).toBe(0);
  });
});

describe('overview boost of lasting smoke', () => {
  it('is 1 at mid and close zoom and rises smoothly to the cap at the overview', () => {
    expect(farBoost(7)).toBe(1);
    expect(farBoost(FX_LOOK.boostFromPpm)).toBe(1);
    expect(farBoost(FX_LOOK.boostFullPpm)).toBeCloseTo(FX_LOOK.farBoost, 6);
    expect(farBoost(0.1)).toBeCloseTo(FX_LOOK.farBoost, 6);
    const mid = farBoost((FX_LOOK.boostFromPpm + FX_LOOK.boostFullPpm) / 2);
    expect(mid).toBeGreaterThan(1);
    expect(mid).toBeLessThan(FX_LOOK.farBoost);
    expect(farBoost(Number.NaN)).toBe(1);
  });
});

describe('town fires', () => {
  it('smoke and flames follow the heat put into a settlement', () => {
    const t = new TownFires();
    t.setSites([{ x: 0, z: 0, r: 100, y: 0 }]);
    let smoke = 0;
    let fire = 0;
    const tally = (r: string): void => { if (r === 'town.smoke') smoke++; else fire++; };
    for (let i = 0; i < 30; i++) t.update(0.1, tally);
    expect(smoke + fire).toBe(0);
    for (let i = 0; i < 6; i++) t.addHeat(10, 10, 16);
    for (let i = 0; i < 30; i++) t.update(0.1, tally);
    expect(smoke).toBeGreaterThan(5);
    expect(fire).toBeGreaterThan(3);
  });
});
