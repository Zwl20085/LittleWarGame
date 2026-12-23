import { LADDER_AB } from '../src/sim/squadTable';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { COMBAT, COVER } from '../src/sim/config';
import { FIRE_HALT, fireStance, HALT_FIRE_AB } from '../src/sim/fireHalt';
import { coveredPenalty, footTargetMul, INFANTRY_FIRE, SMALL_ARMS_AB, smallArmsMul } from '../src/sim/infantryFire';
import { FIELDWORKS_TABLE } from '../src/sim/fieldworksTable';
import { inOpen } from '../src/sim/tacticsCover';
import { dist } from '../src/sim/vec';
import type { Unit } from '../src/sim/types';
import { at, clear, openField, run, setFront, squad, work } from './fixtures/firefight';

/** 5.1 engagement round: foot squads stand to fire, go forward by bounds, and cover matters more. */
const f = openField(loadGameData());
const w = f.world;
const ASSAULT = { posture: 'assault', mode: 'push', advancing: true } as const;
const PUSH = { posture: 'cautious', mode: 'advance', advancing: true } as const;
const HOLD = { posture: 'hold', mode: 'hold' } as const;

beforeEach(() => {
  clear(f);
  HALT_FIRE_AB.on = true;
  LADDER_AB.on = true;
  SMALL_ARMS_AB.on = true;
  setFront(f, 0, { ...PUSH, targetPos: at(f, 60), slots: {} });
  setFront(f, 1, { ...HOLD, targetPos: at(f, 60), slots: {} });
});

/** A target that stands where it is put and does not think or shoot. */
function dummy(x: number, z = 0): Unit {
  const t = squad(f, 1, 'infantry', at(f, x, z));
  t.thinkAt = Infinity;
  return t;
}

describe('5.1 halt to fire', () => {
  it('a squad on its way halts once its target is in effective range, and every shot is fired standing', () => {
    LADDER_AB.on = false; // the 5.1 rule; 5.2: tests/squadLadder52.test.ts
    const a = squad(f, 0, 'infantry', at(f, -110), at(f, 60));
    const b = dummy(60);
    run(f, 20);
    const shots = f.shots.filter((s) => s.u === a);
    expect(shots.length).toBeGreaterThan(3);
    expect(shots.every((s) => !s.moving)).toBe(true);
    expect(a.moving).toBe(false);
    expect(a.speedNow).toBe(0);
    const d = dist(a.pos, b.pos);
    expect(d).toBeLessThanOrEqual(a.primary!.range * FIRE_HALT.effectiveK);
    expect(d).toBeGreaterThan(a.primary!.range * FIRE_HALT.effectiveK - 12);
    // Its order and its route are kept.
    expect(a.path.length).toBeGreaterThan(0);
  });

  it('before: with the switch off it fires while it walks (assault)', () => {
    HALT_FIRE_AB.on = false;
    setFront(f, 0, { ...ASSAULT, targetPos: at(f, 60) });
    const a = squad(f, 0, 'infantry', at(f, -110), at(f, 60));
    dummy(60);
    run(f, 20);
    expect(f.shots.filter((s) => s.u === a && s.moving).length).toBeGreaterThan(2);
  });

  it('out of effective range it closes first, without firing', () => {
    const a = squad(f, 0, 'infantry', at(f, -115), at(f, 60));
    const b = dummy(60);
    const d0 = dist(a.pos, b.pos);
    run(f, 4);
    expect(dist(a.pos, b.pos)).toBeLessThan(d0 - 20);
    expect(f.shots.filter((s) => s.u === a)).toHaveLength(0);
  });

  it('an assault goes in by bounds: standing fire and movement in turns, and it arrives', () => {
    LADDER_AB.on = false; // the 5.1 rule; 5.2: tests/squadLadder52.test.ts
    setFront(f, 0, { ...ASSAULT, targetPos: at(f, 60) });
    const as = [0, 1, 2].map((i) => squad(f, 0, 'infantry', at(f, -110, (i - 1) * 22), at(f, 60, (i - 1) * 22)));
    dummy(60).hp = 1e6; // will not go away
    let halted = 0;
    let bounding = 0;
    let both = 0;
    run(f, 90, () => as.every((u) => dist(u.pos, at(f, 60, u.pos.z - f.c.z)) < 6), () => {
      const n = as.filter((u) => fireStance(w, u) !== 'free');
      if (n.some((u) => u.fireHalt)) halted++;
      if (n.some((u) => u.moving)) bounding++;
      if (n.some((u) => u.fireHalt) && n.some((u) => u.moving)) both++;
    });
    expect(halted).toBeGreaterThan(20 * 8);
    expect(bounding).toBeGreaterThan(20 * 4);
    expect(both).toBeGreaterThan(20 * 3); // one squad moves under the fire of the others
    for (const u of as) expect(dist(u.pos, at(f, 60, u.pos.z - f.c.z))).toBeLessThan(6);
  });

  it('shot at in the open with field cover near, it goes there and fires from it', () => {
    const a = squad(f, 0, 'infantry', at(f, -20), at(f, 60));
    const pit = at(f, -28, 14);
    work(f, 0, 'field_cover', pit, 0);
    const b = squad(f, 1, 'infantry', at(f, 60));
    run(f, 12, () => false, () => { b.hp = b.def.maxHp; });
    expect(dist(a.pos, pit)).toBeLessThan(5);
    expect(inOpen(w, a)).toBe(false);
    const from = f.shots.filter((s) => s.u === a && s.t > w.time - 4);
    expect(from.length).toBeGreaterThan(0);
    expect(from.every((s) => !s.moving)).toBe(true);
  });

  it('no freeze: three squads on an assault order close on one squad in a trench within 90 s', () => {
    setFront(f, 0, { ...ASSAULT, targetPos: at(f, 50) });
    work(f, 0, 'field_cover', at(f, -30, -2), 0);
    work(f, 1, 'trench', at(f, 50), Math.PI);
    const as = [0, 1, 2].map((i) => squad(f, 0, 'infantry', at(f, -30, (i - 1) * 22), at(f, 50, (i - 1) * 22)));
    const b = squad(f, 1, 'infantry', at(f, 50));
    const t = run(f, 90, () => b.hp <= 0 || b.behavior === 'retreat' || as.some((u) => u.hp > 0 && dist(u.pos, at(f, 50)) < 15));
    expect(t).toBeLessThan(90);
  });

  it('no freeze without an assault order either: after stallS a squad with a place to go to bounds on', () => {
    LADDER_AB.on = false; // the 5.1 rule; 5.2: tests/squadLadder52.test.ts
    const a = squad(f, 0, 'infantry', at(f, -60), at(f, 60));
    dummy(60).hp = 1e6;
    run(f, FIRE_HALT.stallS - 5);
    const d1 = dist(a.pos, at(f, 60));
    expect(d1).toBeGreaterThan(70);
    run(f, 60);
    expect(dist(a.pos, at(f, 60))).toBeLessThan(d1 - 50);
  });

  it('a squad that falls back or runs for cover does not stop to shoot', () => {
    const a = squad(f, 0, 'infantry', at(f, 0), at(f, 60));
    dummy(60);
    a.behavior = 'retreat';
    run(f, 5);
    expect(a.fireHalt).toBe(false);
    expect(f.shots.filter((s) => s.u === a)).toHaveLength(0);
    expect(dist(a.pos, at(f, 0))).toBeGreaterThan(15);
  });
});

describe('5.1 small arms and cover', () => {
  const rifle = w.data.weapons.get('rifle')!;
  const mg = w.data.weapons.get('mg')!;
  const of = (weapon: typeof rifle, cover: 0 | 1 | 2 | 3, trench: 'fire' | 'system' | null): number => {
    const p = trench ? FIELDWORKS_TABLE.protection[trench] : null;
    return COVER[cover].hit * COVER[cover].direct * (p?.smallArms ?? 1) * smallArmsMul(weapon.id, weapon.penetration, target, cover, p);
  };
  let target: Unit;
  beforeEach(() => { target = dummy(0); });

  it('a squad in field cover or a trench lasts at least 2.5 times as long as one in the open, against rifles', () => {
    expect(of(rifle, 0, null) / of(rifle, 2, null)).toBeGreaterThanOrEqual(2.5);
    expect(of(rifle, 0, null) / of(rifle, 0, 'fire')).toBeGreaterThanOrEqual(2.5);
    expect(of(mg, 0, null) / of(mg, 0, 'fire')).toBeGreaterThanOrEqual(2.5);
    expect(of(rifle, 0, null)).toBeCloseTo(INFANTRY_FIRE.open.rifle, 6);
    // Behind cover nobody is hit harder than before.
    for (const c of [2, 3] as const) expect(of(rifle, c, null)).toBeCloseTo(COVER[c].hit * COVER[c].direct, 6);
  });

  it('light cover lies in between; tank guns, tank MGs and vehicles are as before', () => {
    expect(of(rifle, 1, null)).toBeLessThan(of(rifle, 0, null));
    expect(of(rifle, 1, null)).toBeGreaterThan(of(rifle, 2, null));
    expect(smallArmsMul('coax_mg', 8, target, 0, null)).toBe(1);
    expect(smallArmsMul('medium_cannon', 100, target, 0, null)).toBe(1);
    const truck = squad(f, 1, 'supply_truck', at(f, 20));
    expect(smallArmsMul('rifle', 8, truck, 0, null)).toBe(1);
  });

  it('running is no safer than standing, lying flat in the open helps less than in cover', () => {
    expect(footTargetMul('rifle', target, 0, null, 0.6)).toBe(INFANTRY_FIRE.lyingOpenMul);
    expect(footTargetMul('rifle', target, 2, null, 0.6)).toBe(0.6);
    target.moving = true;
    expect(footTargetMul('rifle', target, 0, null, 1) * COMBAT.targetMovingMul).toBeCloseTo(1, 6);
    expect(footTargetMul('coax_mg', target, 0, null, 1)).toBe(1);
  });

  it('infantry weapons prefer a squad in the open to one behind works', () => {
    expect(coveredPenalty('rifle', target)).toBe(0);
    target.worksFacing = 0;
    expect(coveredPenalty('rifle', target)).toBe(INFANTRY_FIRE.coveredPenalty);
    expect(coveredPenalty('coax_mg', target)).toBe(0);
  });

  it('switch off: the old numbers', () => {
    SMALL_ARMS_AB.on = false;
    expect(of(rifle, 0, null)).toBe(1);
    expect(of(rifle, 0, 'fire')).toBe(FIELDWORKS_TABLE.protection.fire.smallArms);
  });
});
