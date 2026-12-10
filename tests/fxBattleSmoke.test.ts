import { describe, expect, it } from 'vitest';
import { BATTLE_RECIPES, COLUMN, NEUTRAL, type BattleLook } from '../src/render/fx/battleLook';
import { CoverageBudget, lastingCost } from '../src/render/fx/coverageBudget';
import { expandRecipe, type SpawnCtx, type SpawnSink } from '../src/render/fx/expand';
import { REC, REC_FLOATS } from '../src/render/fx/layout';
import { fadeAt, positionAt } from '../src/render/fx/motion';
import type { Recipe, StageSpec } from '../src/render/fx/recipeTypes';
import { RECIPES } from '../src/render/fx/recipes';
import { PAL } from '../src/render/fx/recipes/palette';
import { makeRng } from '../src/render/fx/rng';
import { FX_LOOK } from '../src/render/fx/materials';
import { burnEscalateAt, burningBuildings, burnMinAt, columnVariant, flameTongues, shadowSpot, TOWN, TownFires, windowAnchors, type BurnLedger } from '../src/render/fx/towns';

const lum = (c: readonly number[]): number => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const neutral = (c: readonly number[], tol = 0.06): boolean => { const m = (c[0] + c[1] + c[2]) / 3; return c.every((v) => Math.abs(v - m) / m < tol); };
const stage = (looks: BattleLook, id: string, name: string): StageSpec => {
  const s = looks.get(id)?.stages.find((o) => o.name === name);
  if (!s) throw new Error(`${id}/${name} missing`);
  return s;
};
const mid = (r: readonly [number, number]): number => (r[0] + r[1]) / 2;
const stageOf = (id: string, name: string): StageSpec => stage(BATTLE_RECIPES.new, id, name);

describe('battle smoke looks (new)', () => {
  const NEW = BATTLE_RECIPES.new;
  it('keeps the old recipes selectable unchanged for the same-session A/B', () => {
    expect(BATTLE_RECIPES.old).toBe(RECIPES);
    for (const id of ['town.smoke', 'town.fire', 'wreck.smoke', 'impact.ground', 'impact.building', 'haze']) expect(NEW.get(id)).not.toBe(RECIPES.get(id));
    // Everything else is shared.
    expect(NEW.get('muzzle.rifle')).toBe(RECIPES.get('muzzle.rifle'));
    expect(BATTLE_RECIPES.newWinter.get('muzzle.tank')).toBe(RECIPES.get('muzzle.tank'));
    // Plus the new-only ids: town.smoke.tall / .low, town.fire.window / .core and town.embers.
    expect(NEW.size).toBe(RECIPES.size + 5);
  });

  it('town and wreck smoke are continuous dark columns: overlap, quick fade-in, slow growth, mid flipbook, lit only at the fire', () => {
    for (const [id, rate] of [['town.smoke', COLUMN.townRate], ['wreck.smoke', COLUMN.wreckRate]] as const) {
      const s = stage(NEW, id, 'column');
      expect(s.grow ?? 1).toBeLessThanOrEqual(1);
      // Town columns fade in over ~1 s from inside the flames (the base blends out of them); wrecks quickly.
      expect(s.fadeIn ?? 0).toBeLessThanOrEqual(id === 'town.smoke' ? 1 : 0.5);
      expect(s.frames?.[0] ?? 0).toBeGreaterThanOrEqual(0.35);
      // Successive puffs at the emission rate move less than half the visible puff (0.45 of the quad).
      expect(s.speed[1] / rate).toBeLessThan(s.size0[0] * 0.45 * 0.5);
      for (const c of s.color0) expect(lum(c)).toBeLessThan(0.03);
      // Higher up: dark neutral or brown-grey, never beige (red at most 1.2x blue, dark).
      for (const c of s.color1 ?? []) expect(neutral(c) || (c[0] / c[2] <= 1.5 && lum(c) < 0.16)).toBe(true);
      // The orange under-light is at the fire only: gone within half a second (SPRITE_VERT: heat * e^(-4 age)).
      expect(s.heat ?? 0).toBeGreaterThan(0);
      expect((s.heat ?? 0) * Math.exp(-4 * 0.5)).toBeLessThan(0.5);
    }
  });

  it('impact dust settles within 6-10 s in neutral grey; masonry dust stays plaster but <= 0.5 opaque after 1 s; haze is faint and neutral', () => {
    const settle = stage(NEW, 'impact.ground', 'settle');
    const linger = stage(NEW, 'impact.ground', 'linger');
    for (const s of [settle, linger]) {
      expect(s.life[1]).toBeLessThanOrEqual(10);
      for (const c of s.color0) expect(neutral(c)).toBe(true);
      expect(s.grow ?? 1).toBeLessThanOrEqual(1.2);
    }
    expect(linger.alpha[1]).toBeLessThanOrEqual(0.16);
    expect(linger.size1[1]).toBeLessThanOrEqual(16);
    const old = RECIPES.get('impact.ground')!.stages.find((o) => o.name === 'linger')!;
    expect(linger.size1[1] * linger.alpha[1]).toBeLessThan(old.size1[1] * old.alpha[1] * 0.35);
    const m = stage(NEW, 'impact.building', 'masonryDust');
    expect(m.alpha[1] * fadeAt(1, mid(m.life), m.fadeIn ?? 0, m.fadeOut ?? 1)).toBeLessThanOrEqual(0.5);
    expect(m.color0).toContain(PAL.plaster);
    const h = stage(NEW, 'haze', 'haze');
    expect(h.alpha[1]).toBeLessThanOrEqual(0.15);
    for (const c of h.color0) expect(neutral(c)).toBe(true);
    expect(neutral(NEUTRAL.smoke)).toBe(true);
  });
});

describe('expansion extras', () => {
  const sink = (): SpawnSink & { recs: Float32Array[] } => {
    const recs: Float32Array[] = [];
    return { recs, spawn: (_p, _b, r) => { recs.push(r.slice()); return true; } };
  };
  const ctx = (over: Partial<SpawnCtx> = {}): SpawnCtx => ({ x: 0, y: 0, z: 0, scale: 1, fx: 1, fy: 0, fz: 0, now: 10, ground: () => 0, wind: { x: 1, y: 0, z: 0 }, detail: 1, ppm: 6, smoke: 1, tier: 0, budget: 1, ...over });
  const rec = (frames?: readonly [number, number], life: readonly [number, number] = [10, 10]): Recipe => ({
    id: 't', stages: [{ name: 's', pool: 'smoke', count: [3, 3], speed: [1, 1], life, size0: [1, 1], size1: [2, 2], color0: [[0.5, 0.5, 0.5]], alpha: [0.5, 0.5], variant: 0, frames }],
  });
  it('plays a smoke stage over its flipbook range (frame start, fps = range over the life)', () => {
    const s = sink();
    expandRecipe(rec([0.4, 0.75]), ctx(), makeRng(1), s);
    for (const r of s.recs) {
      expect(r[REC.frame]).toBeCloseTo(0.4, 1);
      expect(r[REC.aux] * r[REC.life] / 32).toBeCloseTo(0.75 - (r[REC.frame] % 1), 2);
    }
    const plain = sink();
    expandRecipe(rec(), ctx(), makeRng(1), plain);
    for (const r of plain.recs) expect(r[REC.aux]).toBe(0);
    expect(s.recs[0].length).toBe(REC_FLOATS);
  });
  it('marks near-only stages (no overview enlargement) by a negative growth exponent in the record', () => {
    const base = rec(undefined, [20, 20]);
    const near: Recipe = { id: 'n', stages: [{ ...base.stages[0], grow: 0.8, nearOnly: true }] };
    const a = sink();
    expandRecipe(near, ctx(), makeRng(1), a);
    for (const r of a.recs) expect(r[REC.grow]).toBeCloseTo(-0.8, 6);
    const b = sink();
    expandRecipe({ id: 'f', stages: [{ ...base.stages[0], grow: 0.8 }] }, ctx(), makeRng(1), b);
    for (const r of b.recs) expect(r[REC.grow]).toBeCloseTo(0.8, 6);
    // The new battle columns fade by the overview; haze and impact dust keep the enlargement.
    // Columns stay readable from the map view (the overview enlargement stays on).
    expect(stageOf('town.smoke', 'column').nearOnly ?? false).toBe(false);
    expect(stageOf('wreck.smoke', 'column').nearOnly ?? false).toBe(false);
    expect(stageOf('haze', 'haze').nearOnly ?? false).toBe(false);
  });

  it('skips the long-lived stages when the coverage budget says so', () => {
    const s = sink();
    expandRecipe(rec(undefined, [20, 20]), ctx({ skipLong: true }), makeRng(1), s);
    expect(s.recs.length).toBe(0);
    expandRecipe(rec(undefined, [2, 2]), ctx({ skipLong: true }), makeRng(1), s);
    expect(s.recs.length).toBe(3);
  });
});

describe('coverage budget', () => {
  it('admits lasting smoke in view up to the cap, frees it as it dies, ignores smoke out of view', () => {
    const b = new CoverageBudget(0.1);
    b.setView(0, 0, 100, 6, 1600 * 900);
    expect(b.admit(0, 0, 0, 0.06, 10)).toBe(true);
    expect(b.admit(0, 10, 10, 0.06, 10)).toBe(false);
    expect(b.load(0)).toBeCloseTo(0.06, 5);
    expect(b.admit(0, 500, 500, 0.06, 10)).toBe(true);
    expect(b.load(0)).toBeCloseTo(0.06, 5);
    expect(b.admit(11, 0, 0, 0.06, 20)).toBe(true);
    expect(b.load(11)).toBeCloseTo(0.06, 5);
  });
  it('costs only long-lived stages, growing with the zoom', () => {
    const ground = RECIPES.get('impact.ground')!;
    const c6 = lastingCost(ground, 1, 6, 1600 * 900);
    const c12 = lastingCost(ground, 1, 12, 1600 * 900);
    expect(c6).toBeGreaterThan(0);
    expect(c12).toBeCloseTo(c6 * 4, 5);
    expect(lastingCost(RECIPES.get('muzzle.rifle')!, 1, 6, 1600 * 900)).toBe(0);
  });
});

describe('town fires on real burning buildings', () => {
  const buildings = [
    { x: 0, z: 0, h: 8 }, { x: 10, z: 0, h: 9 }, { x: 20, z: 0, h: 7 }, { x: 0, z: 15, h: 6 }, { x: 300, z: 0, h: 8 },
  ];
  const ledger = (states: number[]): BurnLedger => ({ version: 1, stateOf: (k) => states[k] ?? 0 });

  it('picks damaged or ruined buildings of the town, stably, at most the heat allows', () => {
    const states = [1, 0, 2, 1, 1];
    const towns = [{ x: 5, z: 5, r: 40, y: 0 }];
    const a = burningBuildings(towns[0], buildings, ledger(states), 4);
    expect(a.every((k) => states[k] >= 1)).toBe(true);
    expect(a).not.toContain(4);
    expect(a).not.toContain(1);
    expect(a.length).toBe(3);
    expect(burningBuildings(towns[0], buildings, ledger(states), 0.5).length).toBe(1);
    expect(burningBuildings(towns[0], buildings, ledger(states), 4)).toEqual(a);
    expect(burningBuildings(towns[0], buildings, ledger(states), 2)).toEqual(a.slice(0, burningBuildings(towns[0], buildings, ledger(states), 2).length));
  });

  it('emits continuous columns from the burning buildings (new look), the old fixed spots without a ledger', () => {
    const run = (withLedger: boolean, look: 'old' | 'new'): { recipe: string; x: number; z: number; y: number }[] => {
      const t = new TownFires();
      t.setSites([{ x: 5, z: 5, r: 40, y: 0 }]);
      t.look = look;
      if (withLedger) t.setBurnSource(ledger([1, 0, 2, 1, 1]), buildings);
      t.addHeat(5, 5, 200);
      const out: { recipe: string; x: number; z: number; y: number }[] = [];
      for (let i = 0; i < 400; i++) t.update(0.05, (recipe, x, y, z) => out.push({ recipe: recipe.startsWith('town.smoke') ? 'town.smoke' : recipe, x, z, y }));
      return out;
    };
    const cols = run(true, 'new').filter((o) => o.recipe === 'town.smoke');
    const at = new Set(cols.map((o) => `${o.x},${o.z}`));
    for (const key of at) expect(['0,0', '20,0', '0,15']).toContain(key);
    // Per building at the column rate (x 0.8-1.2 per building), after its start delay, over 20 s.
    expect(cols.length).toBeGreaterThan((20 - TOWN.columnDelayS) * COLUMN.townRate * 0.8 * 3 * 0.8);
    // From the roof of the burning building.
    // From the roof of the burning building, the first puffs a little inside the flames.
    for (const o of cols) expect(o.y).toBeGreaterThan(6 - TOWN.columnSink - 1e-6);
    const spots = run(false, 'new').filter((o) => o.recipe === 'town.smoke');
    expect(spots.length).toBeGreaterThan(0);
    expect(spots.some((o) => !['0,0', '20,0', '0,15'].includes(`${o.x},${o.z}`))).toBe(true);
    const old = run(true, 'old').filter((o) => o.recipe === 'town.smoke');
    expect(old.length).toBeLessThan(cols.length);
  });

  it('a burning building shows roof flames and a fire light; a freshly gutted shell smoulders for a while, then stops', () => {
    const states = [1, 0, 2, 1, 1];
    const L = { version: 1, stateOf: (k: number) => states[k] ?? 0 };
    const t = new TownFires();
    t.setSites([{ x: 5, z: 5, r: 40, y: 0 }]);
    t.setBurnSource(L, buildings);
    t.addHeat(5, 5, 200);
    const ev: { recipe: string; x: number; y: number; z: number; at: number }[] = [];
    const lights: string[] = [];
    let now = 0;
    const step = (s: number): void => {
      for (let k = 0; k < s / 0.05; k++) {
        now += 0.05;
        t.update(0.05, (recipe, x, y, z) => ev.push({ recipe, x, y, z, at: now }), (x, _y, z) => lights.push(`${x},${z}`));
      }
    };
    step(2);
    const flames = ev.filter((e) => e.recipe === 'town.fire');
    expect(flames.length).toBeGreaterThan(2 * COLUMN.flameRate * 3 * 0.8);
    for (const f of flames) expect(f.y).toBeGreaterThanOrEqual(6);
    // One fire light per burning building, in front of a burning window (out from the wall), not over the roof.
    const near = new Set(lights.map((s) => {
      const [x, z] = s.split(',').map(Number);
      let best = -1;
      let bd = Infinity;
      buildings.forEach((b, k) => { const d = Math.hypot(b.x - x, b.z - z); if (d < bd) { bd = d; best = k; } });
      expect(bd).toBeLessThanOrEqual(Math.hypot(3, 3) + TOWN.lightOut + 0.01);
      expect(bd).toBeGreaterThanOrEqual(1);
      return best;
    }));
    expect(near).toEqual(new Set([0, 2, 3]));
    // Building 1 (intact) is gutted now: it smoulders for about TOWN.ruinSmoulderS, then stops.
    states[1] = 2;
    L.version++;
    step(10);
    const at1 = (a: number, b: number): number => ev.filter((e) => e.recipe === 'smoulder' && e.x === 10 && e.at > a && e.at <= b).length;
    expect(at1(2, 12)).toBeGreaterThan(3);
    step(TOWN.ruinSmoulderS + 5);
    expect(at1(TOWN.ruinSmoulderS + 6, now)).toBe(0);
    // Ruins standing before the source arrived do not smoulder (building 2 was a ruin from the start).
    expect(ev.some((e) => e.recipe === 'smoulder' && e.x === 20)).toBe(false);
  });

  it('a burning building column climbs 2-3 building heights before it thins', () => {
    const s = stage(BATTLE_RECIPES.new, 'town.smoke', 'column');
    const p = positionAt({ x: 0, y: 0, z: 0 }, { x: 0, y: mid(s.speed), z: 0 }, { drag: mid(s.drag ?? [0, 0]), grav: s.grav ?? 0, wind: s.wind ?? 0 }, { x: 2.1, y: 0.15, z: 0.8 }, mid(s.life) * 0.6, { x: 0, y: 0, z: 0 });
    expect(p.y).toBeGreaterThanOrEqual(40);
    // Narrow: 3-5 m visible at the base, at most 10 m at the top (visible core 0.45 of the quad).
    expect(s.size0[0] * 0.45).toBeGreaterThanOrEqual(3);
    expect(s.size0[1] * 0.45).toBeLessThanOrEqual(5);
    expect(s.size1[1] * 0.45).toBeLessThanOrEqual(10);
    // Dense core.
    expect(s.alpha[0]).toBeGreaterThanOrEqual(0.8);
    expect(fadeAt(mid(s.life) * 0.6, mid(s.life), s.fadeIn ?? 0, s.fadeOut ?? 1)).toBeGreaterThan(0.5);
  });

  it('summer gun smoke is dust-tan, winter keeps it pale', () => {
    const blast = (looks: BattleLook): readonly number[] => looks.get('muzzle.tank')!.stages.find((s) => s.name === 'blast')!.color0[0];
    const s = blast(BATTLE_RECIPES.new);
    expect(s[0] / s[2]).toBeGreaterThan(1.3);
    expect(blast(BATTLE_RECIPES.newWinter)).toBe(blast(RECIPES));
    expect(BATTLE_RECIPES.newWinter.get('town.smoke')).toBe(BATTLE_RECIPES.new.get('town.smoke'));
  });

  it('columns vary per building (variant, rate, start delay), stably', () => {
    const ids = new Set<string>();
    for (let k = 0; k < 100; k++) {
      const v = columnVariant(k);
      ids.add(v.recipe);
      expect(BATTLE_RECIPES.new.has(v.recipe)).toBe(true);
      expect(v.rateK).toBeGreaterThanOrEqual(0.8);
      expect(v.rateK).toBeLessThanOrEqual(1.2);
      expect(v.delay).toBeGreaterThanOrEqual(0);
      expect(v.delay).toBeLessThanOrEqual(TOWN.columnDelayS);
      expect(columnVariant(k)).toEqual(v);
    }
    expect(ids.size).toBe(3);
    const tall = stage(BATTLE_RECIPES.new, 'town.smoke.tall', 'column');
    const base = stage(BATTLE_RECIPES.new, 'town.smoke', 'column');
    expect(mid(tall.speed)).toBeGreaterThan(mid(base.speed) * 1.2);
  });

  it('window flames lick out of the top-floor facade; a shadow blob goes down under each column every few seconds', () => {
    const bs = [{ x: 0, z: 0, h: 12, w: 10, d: 6, rot: 0.5 }];
    const t = new TownFires();
    t.setSites([{ x: 0, z: 0, r: 30, y: 0 }]);
    t.setBurnSource({ version: 1, stateOf: () => 1 }, bs);
    t.addHeat(0, 0, 200);
    const win: { x: number; y: number; z: number }[] = [];
    const shadows: number[] = [];
    let now = 0;
    for (let k = 0; k < 600; k++) {
      now += 0.05;
      t.update(0.05, (recipe, x, y, z) => { if (recipe === 'town.fire.window') win.push({ x, y, z }); }, undefined, () => shadows.push(now));
    }
    expect(win.length).toBeGreaterThan(30 * TOWN.windowFlameRate * 0.8);
    // From the building's two stable window anchors (licking out of the same windows, not scattered puffs).
    const wa = windowAnchors(0, bs[0]);
    const key = (p: { x: number; z: number }): string => p.x.toFixed(4) + ',' + p.z.toFixed(4);
    expect(new Set(win.map(key))).toEqual(new Set(wa.map(key)));
    for (const p of win) {
      // From the window head: above the top-floor window line, licking up the wall.
      expect(p.y).toBeCloseTo(9 + TOWN.windowHead, 5);
      // On the footprint's edge: in the building frame one coordinate is at +-half its size.
      const c = Math.cos(-0.5); const s = Math.sin(-0.5);
      const lx = p.x * c - p.z * s; const lz = p.x * s + p.z * c;
      // Just outside the wall (TOWN.windowOut), so the soft-particle fade does not eat it.
      expect(Math.abs(Math.abs(lx) - (5 + TOWN.windowOut)) < 1e-3 || Math.abs(Math.abs(lz) - (3 + TOWN.windowOut)) < 1e-3).toBe(true);
    }
    expect(shadows.length).toBeGreaterThan((30 - TOWN.columnDelayS) / TOWN.shadowEveryS - 1);
    for (let i = 1; i < shadows.length; i++) expect(shadows[i] - shadows[i - 1]).toBeGreaterThanOrEqual(TOWN.shadowEveryS - 0.06);
    // Hot flame core: yellow-white (strength >= 5).
    expect(Math.max(...stage(BATTLE_RECIPES.new, 'town.fire', 'roofFlame').color0[0])).toBeGreaterThanOrEqual(5);
  });

  it('reports which places are hot (chimneys there stop smoking)', () => {
    const t = new TownFires();
    t.setSites([{ x: 0, z: 0, r: 50, y: 0 }, { x: 500, z: 0, r: 50, y: 0 }]);
    const v0 = t.hotVersion;
    expect(t.isHot(10, 10)).toBe(false);
    t.addHeat(0, 0, 100);
    t.update(0.016, () => {});
    expect(t.heatAt(0, 0)).toBeGreaterThan(TOWN.hotFrom);
    expect(t.isHot(10, 10)).toBe(true);
    expect(t.isHot(500, 0)).toBe(false);
    expect(t.hotVersion).not.toBe(v0);
  });
});

describe('burning look of the buildings (BuildingArt.setBurning)', () => {
  const buildings = [
    { x: 0, z: 0, h: 8 }, { x: 10, z: 0, h: 9 }, { x: 20, z: 0, h: 7 }, { x: 0, z: 15, h: 6 }, { x: 300, z: 0, h: 8 },
  ];
  const setup = () => {
    const states = [1, 0, 1, 1, 1];
    const L = { version: 1, stateOf: (k: number) => states[k] ?? 0 };
    const calls: { k: number; level: number; at: number }[] = [];
    const t = new TownFires();
    let now = 0;
    t.setSites([{ x: 5, z: 5, r: 40, y: 0 }]);
    t.setBurnSource(L, buildings, { setBurning: (k, level) => calls.push({ k, level, at: now }) });
    t.addHeat(5, 5, 200);
    const step = (s: number, dt = 0.05): void => {
      for (let i = 0; i < Math.round(s / dt); i++) { now += dt; t.update(dt, () => {}); }
    };
    const last = (k: number): number => [...calls].reverse().find((c) => c.k === k)?.level ?? 0;
    return { states, L, calls, t, step, last };
  };
  const burning = [0, 2, 3];

  it('escalates per building on a seeded delay of 15-30 s, and differs between buildings', () => {
    const ds = [0, 1, 2, 3, 4, 5, 6, 7].map(burnEscalateAt);
    for (const d of ds) { expect(d).toBeGreaterThanOrEqual(15); expect(d).toBeLessThanOrEqual(30); }
    expect(new Set(ds.map((d) => d.toFixed(2))).size).toBeGreaterThan(4);
    expect(burnEscalateAt(3)).toBe(burnEscalateAt(3));
  });

  it('start: every burning building goes to level 1 at once, exactly once, nothing else is touched', () => {
    const { calls, step } = setup();
    step(0.05);
    expect(calls.map((c) => `${c.k}:${c.level}`).sort()).toEqual(burning.map((k) => `${k}:1`).sort());
    step(10);
    expect(calls.length).toBe(3);
  });

  it('escalate: level 2 at burnEscalateAt(k) after the start, one call each', () => {
    const { calls, step } = setup();
    step(31);
    for (const k of burning) {
      const two = calls.filter((c) => c.k === k && c.level === 2);
      expect(two.length).toBe(1);
      expect(two[0].at).toBeGreaterThanOrEqual(burnEscalateAt(k));
      expect(two[0].at).toBeLessThan(burnEscalateAt(k) + 0.11);
    }
    expect(calls.length).toBe(6);
  });

  it('collapse: a building that becomes a ruin goes back to 0 and stays there while its town still burns', () => {
    const { states, L, calls, step, last } = setup();
    step(20);
    states[0] = 2;
    L.version++;
    step(0.05);
    expect(last(0)).toBe(0);
    const n = calls.length;
    step(20);
    expect(calls.slice(n).some((c) => c.k === 0)).toBe(false);
    expect(last(2)).toBe(2);
  });

  it('stop: when the town cools out every look goes back to 0; switching to the old look or the source also puts them out', () => {
    const a = setup();
    a.step(400, 0.5);
    for (const k of burning) expect(a.last(k)).toBe(0);
    const b = setup();
    b.step(1);
    b.t.look = 'old';
    b.step(0.05);
    for (const k of burning) expect(b.last(k)).toBe(0);
    const c = setup();
    c.step(1);
    c.t.setBurnSource(null, []);
    for (const k of burning) expect(c.last(k)).toBe(0);
  });

  it('the source set again every frame with the same objects changes nothing', () => {
    const { t, L, calls, step } = setup();
    step(1);
    const look = (t as unknown as { burnLook: unknown }).burnLook as never;
    t.setBurnSource(L, buildings, look);
    step(0.05);
    expect(calls.length).toBe(3);
  });

  it('re-ignition after a stop starts again at level 1 with a fresh escalation clock', () => {
    const { t, calls, step, last } = setup();
    step(31);
    t.look = 'old';
    step(0.05);
    t.look = 'new';
    const n = calls.length;
    step(0.05);
    for (const k of burning) expect(last(k)).toBe(1);
    step(10);
    expect(calls.slice(n).every((c) => c.level === 1)).toBe(true);
  });
});
describe('sticky fires, debug hold, flame shape (round 4)', () => {
  const bs = [{ x: 0, z: 0, h: 8, w: 8, d: 6 }, { x: 10, z: 0, h: 9, w: 8, d: 6 }, { x: 20, z: 0, h: 7, w: 8, d: 6 }, { x: 0, z: 15, h: 6, w: 8, d: 6 }];
  const town = { x: 5, z: 5, r: 40, y: 0 };
  const rig = (states: number[]) => {
    const L = { version: 1, stateOf: (k: number) => states[k] ?? 0 };
    const calls: { k: number; level: number; at: number }[] = [];
    const ev: { recipe: string; x: number; y: number; z: number; at: number }[] = [];
    const t = new TownFires();
    let now = 0;
    t.setSites([town]);
    t.setBurnSource(L, bs, { setBurning: (k, level) => calls.push({ k, level, at: now }) });
    const step = (s: number, dt = 0.1): void => {
      for (let i = 0; i < Math.round(s / dt); i++) { now += dt; t.update(dt, (recipe, x, y, z) => ev.push({ recipe, x, y, z, at: now })); }
    };
    const last = (k: number): number => [...calls].reverse().find((c) => c.k === k)?.level ?? 0;
    const offAt = (k: number): number => calls.find((c) => c.k === k && c.level === 0)?.at ?? Infinity;
    return { L, states, calls, ev, t, step, last, offAt, now: () => now };
  };
  // The building the damage ranking puts first among all four.
  const top = burningBuildings(town, bs, { version: 1, stateOf: () => 1 }, 0)[0];
  const other = [0, 1, 2, 3].find((k) => k !== top)!;

  it('burns a seeded 60-120 s at least', () => {
    const ds = [0, 1, 2, 3, 4, 5, 6, 7].map(burnMinAt);
    for (const d of ds) { expect(d).toBeGreaterThanOrEqual(60); expect(d).toBeLessThanOrEqual(120); }
    expect(new Set(ds.map((d) => d.toFixed(1))).size).toBeGreaterThan(4);
  });

  it('a newer, higher-ranked hit does not evict a lit building before its minimum', () => {
    const states = [0, 0, 0, 0];
    states[other] = 1;
    const r = rig(states);
    r.t.addHeat(5, 5, 16); // heat 0.8: one building at a time
    r.step(2);
    expect(r.last(other)).toBe(1);
    states[top] = 1;
    r.L.version++;
    r.step(30);
    expect(r.offAt(other)).toBe(Infinity);
    r.step(120);
    // Lit in the first frame: out no earlier than its minimum after that.
    expect(r.offAt(other)).toBeGreaterThanOrEqual(burnMinAt(other));
  });

  it('keeps burning (look, column, flames) after its town cools out, then goes out as cooled', () => {
    const states = [1, 1, 1, 1];
    const r = rig(states);
    r.t.addHeat(5, 5, 2); // heat 0.1: cools out in under 10 s
    r.step(15);
    expect(r.t.heatAt(5, 5)).toBeLessThanOrEqual(0.05);
    expect(r.last(top)).toBeGreaterThan(0);
    const late = r.ev.filter((e) => e.at > 12 && e.recipe.startsWith('town.'));
    expect(late.some((e) => e.recipe.startsWith('town.smoke'))).toBe(true);
    expect(late.some((e) => e.recipe === 'town.fire')).toBe(true);
    r.step(130);
    expect(r.last(top)).toBe(0);
    expect(r.offAt(top)).toBeGreaterThanOrEqual(burnMinAt(top) - 0.2);
    expect(r.t.putOuts.cooled).toBe(1);
  });

  it('embers rise only from the TOWN.emberFires burning buildings nearest the view', () => {
    // Two towns: buildings at x 0 and 12 in the first, 48, 60 and 72 in the second (5 burning).
    const many = [0, 1, 2, 3, 4, 5, 6].map((n) => ({ x: n * 12, z: 0, h: 8, w: 8, d: 6 }));
    const t = new TownFires();
    t.setSites([{ x: 0, z: 0, r: 20, y: 0 }, { x: 60, z: 0, r: 20, y: 0 }]);
    t.setBurnSource({ version: 1, stateOf: () => 1 }, many);
    t.setView(0, 0, 200);
    t.addHeat(0, 0, 200);
    t.addHeat(60, 0, 200);
    const at = new Set<number>();
    for (let i = 0; i < 100; i++) t.update(0.05, (recipe, x) => { if (recipe === 'town.embers') at.add(x); });
    const burning = new Set([...burningBuildings({ x: 0, z: 0, r: 20, y: 0 }, many, { version: 1, stateOf: () => 1 }, 4), ...burningBuildings({ x: 60, z: 0, r: 20, y: 0 }, many, { version: 1, stateOf: () => 1 }, 4)]);
    const nearest = [...burning].sort((a, b) => many[a].x - many[b].x).slice(0, TOWN.emberFires).map((k) => many[k].x);
    expect(burning.size).toBeGreaterThan(TOWN.emberFires);
    expect(new Set(at)).toEqual(new Set(nearest));
  });

  it('window flames sit on the long (street-facing) sides only', () => {
    for (const [w, d] of [[10, 6], [6, 10], [8, 8]]) {
      for (let k = 0; k < 40; k++) {
        const rot = k * 0.37;
        for (const a of windowAnchors(k, { x: 5, z: -3, h: 10, w, d, rot })) {
          // Back into the building frame.
          const c = Math.cos(-rot); const s = Math.sin(-rot);
          const lx = (a.x - 5) * c - (a.z + 3) * s; const lz = (a.x - 5) * s + (a.z + 3) * c;
          if (d > w) expect(Math.abs(Math.abs(lx) - (w / 2 + TOWN.windowOut))).toBeLessThan(1e-6);
          else expect(Math.abs(Math.abs(lz) - (d / 2 + TOWN.windowOut))).toBeLessThan(1e-6);
        }
      }
    }
  });

  it('window flames start clear of the fire soft-particle fade', () => {
    const w = stage(BATTLE_RECIPES.new, 'town.fire.window', 'windowFlame');
    expect(TOWN.windowOut).toBeGreaterThanOrEqual(FX_LOOK.fireSoftK * w.size0[1] - 1e-9);
    expect(w.size0[0]).toBeGreaterThanOrEqual(2.6);
    expect(w.size0[1]).toBeLessThanOrEqual(3.2);
  });

  it('the minimum is game seconds: a sim lagging the effect clock (8x shown, 3x simulated) keeps the fire longer in effect time', () => {
    const r = rig([1, 1, 1, 1]);
    r.t.addHeat(5, 5, 2);
    let game = 0;
    r.t.setGameTime(game);
    const run = (s: number): void => { for (let i = 0; i < Math.round(s / 0.1); i++) { game += 0.04; r.t.setGameTime(game); r.step(0.1); } };
    run(burnMinAt(top) * 2);
    // Effect time has passed twice the minimum, game time 0.8 of it: still burning.
    expect(r.last(top)).toBeGreaterThan(0);
    run(burnMinAt(top));
    expect(r.last(top)).toBe(0);
    // Escalated on game seconds too: level 2 no earlier than burnEscalateAt game seconds (= 2.5x in effect time).
    const two = r.calls.find((c) => c.k === top && c.level === 2)!;
    expect(two.at).toBeGreaterThanOrEqual(burnEscalateAt(top) * 2.5 - 0.3);
  });

  it('a collapse ends it at once', () => {
    const states = [1, 1, 1, 1];
    const r = rig(states);
    r.t.addHeat(5, 5, 16);
    r.step(5);
    states[top] = 2;
    r.L.version++;
    r.step(0.2);
    expect(r.last(top)).toBe(0);
    expect(r.offAt(top)).toBeLessThan(5.5);
  });

  it('debugHold lights an intact building in a cold town, burnt through with flames and column, until cleared', () => {
    const r = rig([0, 0, 0, 0]);
    r.t.debugHold(2);
    r.step(0.1);
    expect(r.last(2)).toBe(2);
    r.step(200);
    expect(r.last(2)).toBe(2);
    expect(r.calls.filter((c) => c.k === 2).length).toBe(1);
    const at2 = (id: string): number => r.ev.filter((e) => e.recipe === id && e.at > 150).length;
    // Burnt through: one dominant flame in the roof opening, no scattered roof tongues.
    expect(at2('town.fire.core')).toBeGreaterThan(50 * TOWN.coreFlameRate * 0.8);
    expect(at2('town.fire')).toBe(0);
    expect(at2('town.fire.core')).toBeGreaterThan(0);
    expect(r.ev.filter((e) => e.recipe.startsWith('town.smoke') && e.at > 150).length).toBeGreaterThan(50 * COLUMN.townRate * 0.7);
    r.t.debugHold(null);
    r.step(0.2);
    expect(r.last(2)).toBe(0);
  });

  it('roof flames come from 2-3 stable tongues; the core tongue only on a burnt-through roof; embers rise', () => {
    const r = rig([1, 1, 1, 1]);
    r.t.addHeat(5, 5, 200);
    r.step(10);
    for (const k of [0, 1, 2, 3]) {
      const tg = flameTongues(k, bs[k]);
      expect(tg.length).toBeGreaterThanOrEqual(2);
      expect(tg.length).toBeLessThanOrEqual(3);
      expect(flameTongues(k, bs[k])).toEqual(tg);
      for (const a of tg) { expect(Math.abs(a.x - bs[k].x)).toBeLessThanOrEqual(0.3 * 8 + 1e-9); expect(Math.abs(a.z - bs[k].z)).toBeLessThanOrEqual(0.3 * 8 + 1e-9); }
    }
    const fl = r.ev.filter((e) => e.recipe === 'town.fire');
    const anchors = new Set(fl.map((e) => `${e.x.toFixed(3)},${e.z.toFixed(3)}`));
    const all = new Set([0, 1, 2, 3].flatMap((k) => flameTongues(k, bs[k]).map((a) => `${a.x.toFixed(3)},${a.z.toFixed(3)}`)));
    for (const a of anchors) expect(all.has(a)).toBe(true);
    expect(anchors.size).toBeGreaterThanOrEqual(6);
    expect(r.ev.some((e) => e.recipe === 'town.fire.core')).toBe(false);
    // Three buildings burn here (heat quota), all among the nearest TOWN.emberFires.
    expect(r.ev.filter((e) => e.recipe === 'town.embers').length).toBeGreaterThan(Math.min(3, TOWN.emberFires) * 10 * TOWN.emberRate * 0.8);
    r.step(25);
    expect(r.ev.some((e) => e.recipe === 'town.fire.core')).toBe(true);
    const e = stage(BATTLE_RECIPES.new, 'town.embers', 'embers');
    const hi = positionAt({ x: 0, y: e.lift![1], z: 0 }, { x: 0, y: e.speed[1], z: 0 }, { drag: e.drag![0], grav: e.grav ?? 0, wind: e.wind ?? 0 }, { x: 2.1, y: 0.15, z: 0.8 }, e.life[1], { x: 0, y: 0, z: 0 });
    const lo = positionAt({ x: 0, y: 0, z: 0 }, { x: 0, y: e.speed[0], z: 0 }, { drag: e.drag![1], grav: e.grav ?? 0, wind: e.wind ?? 0 }, { x: 2.1, y: 0.15, z: 0.8 }, e.life[0], { x: 0, y: 0, z: 0 });
    expect(hi.y).toBeLessThanOrEqual(12);
    expect(lo.y).toBeGreaterThanOrEqual(3);
  });

  it('window flames are 3-5 m and live about a second; the shadow sits downwind; clods are flat slabs of varied size', () => {
    // Flames are tongues. The flame-loop frames (fire atlas variant 2) are a tongue ~0.25 of the quad wide and
    // ~0.85 tall, so one sprite is one tongue: roof tongues 2-4 m tall and at most ~1 m wide, the core the tallest
    // and widest (one dominant mass), window flames >= 1.5 m; a yellow-white root (g/r >= 0.9, strong) and an
    // orange-red tip (g/r <= 0.5); slow rise, so the sprites do not smear into a blob.
    const FLAME_W = 0.25;
    const FLAME_H = 0.85;
    const tall = (id: string, name: string): number => FLAME_H * mid(stage(BATTLE_RECIPES.new, id, name).size0);
    for (const [id, name] of [['town.fire', 'roofFlame'], ['town.fire.window', 'windowFlame'], ['town.fire.core', 'coreFlame']] as const) {
      const s = stage(BATTLE_RECIPES.new, id, name);
      expect(FLAME_H * s.size0[0]).toBeGreaterThan(2 * FLAME_W * s.size0[1]);
      expect(s.speed[1] * mid(s.life)).toBeLessThan(FLAME_H * s.size0[0]);
      expect(s.variant).toBe(2);
      const c0 = s.color0[0]; const c1 = (s.color1 ?? s.color0)[0];
      expect(c0[1] / c0[0]).toBeGreaterThanOrEqual(0.9);
      expect(c0[0]).toBeGreaterThanOrEqual(6);
      expect(c1[1] / c1[0]).toBeLessThanOrEqual(0.5);
    }
    expect(tall('town.fire', 'roofFlame')).toBeGreaterThanOrEqual(2);
    expect(tall('town.fire', 'roofFlame')).toBeLessThanOrEqual(4);
    expect(FLAME_W * stage(BATTLE_RECIPES.new, 'town.fire', 'roofFlame').size0[1]).toBeLessThanOrEqual(1);
    expect(tall('town.fire.core', 'coreFlame')).toBeGreaterThan(tall('town.fire', 'roofFlame'));
    expect(tall('town.fire.window', 'windowFlame')).toBeGreaterThanOrEqual(1.5);
    const p = shadowSpot(10, 20, { x: 3, z: -1 }, 0.85);
    expect(p.x).toBeCloseTo(10 + 3 * 0.85 * TOWN.shadowDriftS, 6);
    expect(p.z).toBeCloseTo(20 - 0.85 * TOWN.shadowDriftS, 6);
    expect(TOWN.shadowRadius).toBe(14);
    expect(TOWN.shadowDark).toBe(0.55);
    const c = stage(BATTLE_RECIPES.new, 'impact.ground', 'clods');
    expect(c.aux![1]).toBeLessThanOrEqual(c.size0[0] + 0.05);
    expect(c.size0[1] / c.size0[0]).toBeGreaterThanOrEqual(4);
    // The old look keeps its clods (A/B).
    expect(stage(BATTLE_RECIPES.old, 'impact.ground', 'clods').aux).not.toEqual(c.aux);
  });
});