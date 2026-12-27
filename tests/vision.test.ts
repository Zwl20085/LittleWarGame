import { beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { canEngage, indirectSigma } from '../src/sim/combat';
import { createMatch, updateVisibility } from '../src/sim/sim';
import { Ground } from '../src/sim/terrain';
import { canSpot, observerOf } from '../src/sim/terrainrules';
import type { Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import { artilleryOpticsR, bestObservationSpot, heightAdvantageAt, unitSight } from '../src/sim/vision';
import { artilleryObserves } from '../src/sim/visionArtillery';
import { VISION_DEFAULTS, visionRules } from '../src/sim/visionRules';
import type { Rules } from '../src/data/types';
import { capitalVisionRadius, settlementVisionRadius } from '../src/sim/visionSettlements';
import type { World } from '../src/sim/world';

/**
 * 5.1 VISION: high ground, artillery observation and settlement watch, on a synthetic terrain
 * (a generated map flattened to open ground, buildings cleared, then a hill, a hollow and a ridge
 * stamped in). Every existing unit is removed and every settlement unheld before each test.
 */
const data = loadGameData();
/** Like the plain below, farther than the capital watch ring from both capitals of this map (about (1160, 1680) and (3560, 1920)). */
const HILL: V2 = { x: 2400, z: 2700 };
const HILL_H = 40;
/** Cone hill (straight slopes: a convex dome would hide its own shoulders from the top, which is real dead ground). */
const HILL_R = 150;
const HOLLOW: V2 = { x: 2100, z: 1000 };
/** Open plain, farther than the capital watch ring from both capitals of this map. */
const PLAIN: V2 = { x: 1500, z: 600 };
const RIDGE_X0 = HILL.x + 130;
const RIDGE_X1 = HILL.x + 140;

function stamp(w: World): void {
  const t = w.terrain;
  t.heights.fill(0);
  t.ground.fill(Ground.Open);
  t.bldH.fill(0);
  for (let j = 0; j < t.nz; j++) {
    for (let i = 0; i < t.nx; i++) {
      const x = i * t.cell;
      const z = j * t.cell;
      const rh2 = (x - HILL.x) ** 2 + (z - HILL.z) ** 2;
      const ro2 = (x - HOLLOW.x) ** 2 + (z - HOLLOW.z) ** 2;
      let h = HILL_H * Math.max(0, 1 - Math.sqrt(rh2) / HILL_R) - 25 * Math.exp(-ro2 / (2 * 50 ** 2));
      // A 30 m wall-like ridge east of the hill, south half only (z > hill), 130–140 m out.
      if (x >= RIDGE_X0 && x <= RIDGE_X1 && z >= HILL.z + 40 && z <= HILL.z + 400) h = 30;
      t.heights[j * t.nx + i] = h;
    }
  }
}

function clearWorld(w: World): void {
  for (const u of w.aliveUnits) u.hp = 0;
  w.removeDead();
  for (const o of w.objectives) o.owner = -1;
  for (const v of w.visibleTo) v.clear();
  for (const s of w.lastSeen) s.clear();
}

function put(w: World, owner: number, id: string, p: V2): Unit {
  const u = w.spawnUnit(owner, id, p);
  u.y = w.terrain.heightAt(p.x, p.z);
  u.lastFiredAt = -1e9;
  w.spatial.rebuild(w.aliveUnits);
  return u;
}

describe('5.1 vision: high ground, artillery observation, settlement watch', () => {
  const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'fog', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 });
  const w = m.world;
  stamp(w);
  beforeEach(() => clearWorld(w));

  it('the data carries the cut base vision and the vision tables', () => {
    expect(w.data.units.get('infantry')!.vision).toBe(100);
    expect(w.data.units.get('howitzer')!.vision).toBe(95);
    expect(w.data.units.get('commander')!.vision).toBe(170);
    const v = visionRules(w.data.rules);
    expect(v.height.max_mul).toBe(2.3);
    expect(v.height.min_mul).toBe(0.6);
    expect(capitalVisionRadius(w)).toBe(900);
  });

  it('the same squad sees farther from a hill than from the plain, and less from a hollow', () => {
    const plain = put(w, 0, 'infantry', PLAIN);
    const hill = put(w, 0, 'infantry', HILL);
    const hollow = put(w, 0, 'infantry', HOLLOW);
    const rPlain = observerOf(w, plain).r;
    const rHill = observerOf(w, hill).r;
    const rHollow = observerOf(w, hollow).r;
    process.stdout.write(`infantry vision: plain ${rPlain.toFixed(0)} m, hill ${rHill.toFixed(0)} m (adv ${unitSight(w, hill).adv.toFixed(1)} m), hollow ${rHollow.toFixed(0)} m (adv ${unitSight(w, hollow).adv.toFixed(1)} m)\n`);
    expect(rPlain).toBe(100);
    expect(rHill).toBeGreaterThan(rPlain * 1.4);
    expect(rHill).toBeLessThanOrEqual(rPlain * 2.3);
    expect(rHollow).toBeLessThan(rPlain * 0.85);
    expect(rHollow).toBeGreaterThanOrEqual(rPlain * 0.6);
    // A foe 140 m west on open ground: seen from the hilltop, not from the same distance on the plain.
    const foeHill = put(w, 1, 'infantry', { x: HILL.x - 140, z: HILL.z });
    const foePlain = put(w, 1, 'infantry', { x: PLAIN.x - 140, z: PLAIN.z });
    expect(140 <= rHill && canSpot(w, hill, observerOf(w, hill), foeHill)).toBe(true);
    expect(140 <= rPlain).toBe(false);
    updateVisibility(w);
    expect(w.visibleTo[0].has(foeHill.id)).toBe(true);
    expect(w.visibleTo[0].has(foePlain.id)).toBe(false);
  });

  it('a ridge still blocks: the hilltop gun sees the plain but not behind the ridge', () => {
    const gun = put(w, 0, 'howitzer', HILL);
    const o = observerOf(w, gun);
    const open = put(w, 1, 'infantry', { x: HILL.x, z: HILL.z - 300 });
    const masked = put(w, 1, 'infantry', { x: HILL.x + 300, z: HILL.z + 120 });
    expect(o.r).toBeGreaterThan(400);
    expect(canSpot(w, gun, observerOf(w, gun), open)).toBe(true);
    expect(canSpot(w, gun, observerOf(w, gun), masked)).toBe(false);
    updateVisibility(w);
    expect(w.visibleTo[0].has(open.id)).toBe(true);
    expect(w.visibleTo[0].has(masked.id)).toBe(false);
  });

  it('a howitzer on a hill sees and may engage out to its weapon range; on the plain it is blind', () => {
    const gun = put(w, 0, 'howitzer', HILL);
    gun.setup = 'set';
    const foe = put(w, 1, 'infantry', { x: HILL.x - 500, z: HILL.z });
    const wpn = gun.primary!;
    updateVisibility(w);
    process.stdout.write(`howitzer on hill: observer radius ${observerOf(w, gun).r.toFixed(0)} m (optics adv ${unitSight(w, gun).artAdv.toFixed(1)} m), weapon range ${wpn.range} m\n`);
    expect(w.visibleTo[0].has(foe.id)).toBe(true);
    expect(canEngage(w, gun, wpn, foe)).toBeNull();
    const low = put(w, 0, 'howitzer', PLAIN);
    low.setup = 'set';
    const foe2 = put(w, 1, 'infantry', { x: PLAIN.x + 500, z: PLAIN.z });
    clearWorldVis(w);
    updateVisibility(w);
    expect(observerOf(w, low).r).toBe(95);
    expect(w.visibleTo[0].has(foe2.id)).toBe(false);
    expect(canEngage(w, low, wpn, foe2)).toBe('UNKNOWN');
  });

  it('a battery with a hill observer has a tighter fall of shot than the same battery firing blind', () => {
    const battery = put(w, 0, 'howitzer', { x: HILL.x - 750, z: HILL.z - 200 });
    const target = put(w, 1, 'infantry', { x: HILL.x - 300, z: HILL.z - 200 });
    const range = Math.hypot(target.pos.x - battery.pos.x, target.pos.z - battery.pos.z);
    const wpn = battery.primary!;
    expect(artilleryObserves(w, 0, target)).toBe(false);
    const blind = indirectSigma(w, battery, wpn, target, range);
    const observer = put(w, 0, 'mortar', HILL);
    expect(artilleryObserves(w, 0, target)).toBe(true);
    const observed = indirectSigma(w, battery, wpn, target, range);
    process.stdout.write(`howitzer sigma at ${range.toFixed(0)} m: blind ${blind.toFixed(2)} m, hill mortar observing ${observed.toFixed(2)} m (optics r ${unitSight(w, observer).opticsR.toFixed(0)} m)\n`);
    expect(observed).toBeLessThan(blind * 0.6);
    // The same observer down in the hollow does not spot.
    observer.pos.x = HOLLOW.x;
    observer.pos.z = HOLLOW.z;
    observer.y = w.terrain.heightAt(HOLLOW.x, HOLLOW.z);
    w.spatial.rebuild(w.aliveUnits);
    expect(unitSight(w, observer).opticsR).toBe(0);
    expect(artilleryObserves(w, 0, target)).toBe(false);
  });

  it('an enemy group nearing a capital is known to its owner at the table radius with no unit nearby', () => {
    const hq = w.hqPos(0);
    const other = w.hqPos(1);
    const ax = (other.x - hq.x) / Math.hypot(other.x - hq.x, other.z - hq.z);
    const az = (other.z - hq.z) / Math.hypot(other.x - hq.x, other.z - hq.z);
    const R = capitalVisionRadius(w);
    const near = [0, 1, 2, 3].map((k) => put(w, 1, 'infantry', { x: hq.x + ax * (R - 30) + k * 6, z: hq.z + az * (R - 30) }));
    const far = put(w, 1, 'infantry', { x: hq.x + ax * (R + 60), z: hq.z + az * (R + 60) });
    expect(w.unitsOf(0).filter((u) => u.hp > 0).length).toBe(0);
    updateVisibility(w);
    for (const u of near) expect(w.visibleTo[0].has(u.id)).toBe(true);
    expect(w.visibleTo[0].has(far.id)).toBe(false);
    // Dense forest interior hides a squad that holds fire, even inside the ring.
    const t = w.terrain;
    const p = near[0].pos;
    for (let j = -12; j <= 12; j++) for (let i = -12; i <= 12; i++) {
      const ci = Math.round(p.x / t.cell) + i;
      const cj = Math.round(p.z / t.cell) + j;
      t.ground[cj * t.nx + ci] = Ground.Forest;
    }
    updateVisibility(w);
    expect(w.visibleTo[0].has(near[0].id)).toBe(false);
    near[0].lastFiredAt = w.time;
    updateVisibility(w);
    expect(w.visibleTo[0].has(near[0].id)).toBe(true);
    stamp(w);
  });

  it('a captured settlement switches its watch to the captor', () => {
    const hq0 = w.hqPos(0);
    const hq1 = w.hqPos(1);
    const R = capitalVisionRadius(w);
    const v = w.objectives.find((o) => o.kind === 'village' && Math.hypot(o.pos.x - hq0.x, o.pos.z - hq0.z) > R + 300 && Math.hypot(o.pos.x - hq1.x, o.pos.z - hq1.z) > R + 300)!;
    expect(v).toBeDefined();
    const r = visionRules(w.data.rules).settlement.village_m;
    const foe = put(w, 1, 'infantry', { x: v.pos.x + r - 20, z: v.pos.z });
    const mine = put(w, 0, 'infantry', { x: v.pos.x - r + 20, z: v.pos.z });
    v.owner = 0;
    expect(settlementVisionRadius(w, v)).toBe(r);
    updateVisibility(w);
    expect(w.visibleTo[0].has(foe.id)).toBe(true);
    expect(w.visibleTo[1].has(mine.id)).toBe(false);
    v.owner = 1;
    updateVisibility(w);
    expect(w.visibleTo[0].has(foe.id)).toBe(false);
    expect(w.visibleTo[1].has(mine.id)).toBe(true);
  });

  it('height queries for the AI: advantage and best observation spot', () => {
    expect(heightAdvantageAt(w, HILL.x, HILL.z, 100)).toBeGreaterThan(15);
    expect(heightAdvantageAt(w, HOLLOW.x, HOLLOW.z, 100)).toBeLessThan(-8);
    expect(Math.abs(heightAdvantageAt(w, PLAIN.x, PLAIN.z, 100))).toBeLessThan(1e-6);
    const out = { x: 0, z: 0, advantage: 0, mul: 0 };
    const s = bestObservationSpot(w, { x: HILL.x + 150, z: HILL.z - 100 }, 250, 100, out);
    expect(s).toBe(out);
    expect(Math.hypot(s.x - HILL.x, s.z - HILL.z)).toBeLessThanOrEqual(25);
    expect(s.mul).toBeGreaterThan(1.4);
  });

  /*
   * 5.1 tactics round 2: graded artillery optics (rules vision.artillery.optics_curve). Before, a crew
   * had optics only from 6 m of advantage (optics_m x (1 + 0.04 x adv), capped 2.4) and only 5-8 % of
   * the ground within 350 m of the guns on seeds 7 / 3 / 11 stood 6 m clear, so guns found no post.
   * Now the optics start at 3 m (0.75 x optics_m) and ramp to the old value at 6 m; from 6 m up the
   * curve is the old one. What a player sees: a gun on a gentle rise (3-6 m above the ground 115-230 m
   * around it; mortars 85-170 m) clears a fog disc of 170-285 m (howitzer) / 130-210 m (mortar)
   * instead of its 95 / 100 m eyesight, and spots for the batteries inside it; hills look as before,
   * and a gun on the flat still sees only its own eyesight.
   */
  it('graded optics: none below 3 m, 0.75 x optics at 3 m, the old 1 + 0.04 x adv curve from 6 m, cap 2.4', () => {
    const v = visionRules(w.data.rules);
    expect(v.artillery.min_advantage_m).toBe(3);
    expect(artilleryOpticsR(v, 'howitzer', 0)).toBe(0);
    expect(artilleryOpticsR(v, 'howitzer', 2.99)).toBe(0);
    expect(artilleryOpticsR(v, 'howitzer', 3)).toBeCloseTo(230 * 0.75, 6);
    expect(artilleryOpticsR(v, 'howitzer', 4.5)).toBeCloseTo(230 * (0.75 + 1.24) / 2, 6);
    for (const a of [6, 10, 20, 35, 50]) expect(artilleryOpticsR(v, 'howitzer', a)).toBeCloseTo(230 * Math.min(2.4, 1 + 0.04 * a), 6);
    expect(artilleryOpticsR(v, 'mortar', 3)).toBeCloseTo(170 * 0.75, 6);
    expect(artilleryOpticsR(v, 'infantry', 20)).toBe(0);
    let prev = 0;
    for (let a = 3; a <= 40; a += 0.5) {
      const r = artilleryOpticsR(v, 'howitzer', a);
      expect(r).toBeGreaterThanOrEqual(prev);
      prev = r;
    }
    // Even at 3 m both guns see farther with optics than with their own eyes (howitzer 95 m, mortar 100 m).
    expect(artilleryOpticsR(v, 'howitzer', 3)).toBeGreaterThan(w.data.units.get('howitzer')!.vision);
    expect(artilleryOpticsR(v, 'mortar', 3)).toBeGreaterThan(w.data.units.get('mortar')!.vision);
  });

  it('a howitzer on a low rise (3-6 m over its optics ring) sees farther than on the plain and less far than from the hilltop', () => {
    let low: V2 | null = null;
    for (let d = 0; d <= 400 && !low; d += 2) {
      const a = heightAdvantageAt(w, HILL.x, HILL.z - d, 230);
      if (a >= 3.5 && a <= 5.5) low = { x: HILL.x, z: HILL.z - d };
    }
    expect(low).not.toBeNull();
    const gun = put(w, 0, 'howitzer', low!);
    const top = put(w, 0, 'howitzer', HILL);
    const flat = put(w, 0, 'howitzer', PLAIN);
    const rLow = observerOf(w, gun).r;
    process.stdout.write(`howitzer optics: low rise ${rLow.toFixed(0)} m (adv ${unitSight(w, gun).artAdv.toFixed(1)} m), hilltop ${observerOf(w, top).r.toFixed(0)} m, plain ${observerOf(w, flat).r.toFixed(0)} m\n`);
    expect(unitSight(w, gun).opticsR).toBeGreaterThanOrEqual(230 * 0.75 - 1e-6);
    expect(unitSight(w, gun).opticsR).toBeLessThan(230 * 1.24);
    expect(rLow).toBeGreaterThan(observerOf(w, flat).r * 1.7);
    expect(rLow).toBeLessThan(observerOf(w, top).r);
    expect(observerOf(w, flat).r).toBe(95);
  });

  it('an older rule set without optics_curve keeps the default curve (per sub-block merge) and its own threshold', () => {
    const old = { ...w.data.rules, vision: { artillery: { units: ['howitzer'], min_advantage_m: 6, optics_m: { howitzer: 230 }, gain_per_10m: 0.4, max_mul: 2.4 } } } as unknown as Rules;
    const v = visionRules(old);
    expect(v.artillery.optics_curve).toEqual(VISION_DEFAULTS.artillery.optics_curve);
    expect(v.height).toEqual(VISION_DEFAULTS.height);
    expect(artilleryOpticsR(v, 'howitzer', 4)).toBe(0);
    expect(artilleryOpticsR(v, 'howitzer', 6)).toBeCloseTo(230 * 1.24, 6);
    const bad = { ...w.data.rules, vision: { artillery: { ...VISION_DEFAULTS.artillery, optics_curve: [[6, 1], [3, 0.5]] } } } as unknown as Rules;
    expect(() => visionRules(bad)).toThrow(/optics_curve/);
  });

  it('perf guard: the sight cache is one object per unit, recomputed only after a real move', () => {
    const u = put(w, 0, 'infantry', { x: HILL.x - 40, z: HILL.z });
    const a = unitSight(w, u);
    const adv0 = a.adv;
    u.pos.x += 5;
    const b = unitSight(w, u);
    expect(b).toBe(a);
    expect(b.adv).toBe(adv0);
    u.pos.x += 30;
    const c = unitSight(w, u);
    expect(c).toBe(a);
    expect(c.adv).toBeGreaterThan(adv0);
  });
});

function clearWorldVis(w: World): void {
  for (const v of w.visibleTo) v.clear();
  for (const s of w.lastSeen) s.clear();
}
