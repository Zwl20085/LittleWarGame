import { LADDER_AB } from '../src/sim/squadTable';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { COMBAT, COVER } from '../src/sim/config';
import { coveredPenalty, footTargetMul, INFANTRY_FIRE, SMALL_ARMS_AB, smallArmsMul } from '../src/sim/infantryFire';
import { inOpen } from '../src/sim/tacticsCover';
import { dist } from '../src/sim/vec';
import type { Unit } from '../src/sim/types';
import { at, clear, openField, run, setSide, squad, grove } from './fixtures/firefight';

/** 5.1 engagement round: foot squads stand to fire, go forward by bounds, and cover matters more. */
const f = openField(loadGameData());
const w = f.world;

beforeEach(() => {
  clear(f);
  LADDER_AB.on = true;
  SMALL_ARMS_AB.on = true;
  setSide(f, 0, 'take');
  setSide(f, 1, 'hold');
});

/** A target that stands where it is put and does not think or shoot. */
function dummy(x: number, z = 0): Unit {
  const t = squad(f, 1, 'infantry', at(f, x, z));
  t.thinkAt = Infinity;
  return t;
}

describe('5.1 halt to fire', () => {
  it('out of effective range it closes first, without firing', () => {
    const a = squad(f, 0, 'infantry', at(f, -115), at(f, 60));
    const b = dummy(60);
    const d0 = dist(a.pos, b.pos);
    run(f, 4);
    expect(dist(a.pos, b.pos)).toBeLessThan(d0 - 20);
    expect(f.shots.filter((s) => s.u === a)).toHaveLength(0);
  });

  it('shot at in the open with a wood near, it goes there and fires from it', () => {
    const a = squad(f, 0, 'infantry', at(f, -20), at(f, 60));
    const pit = at(f, -28, 14);
    grove(f, pit, 10);
    const b = squad(f, 1, 'infantry', at(f, 60));
    run(f, 12, () => false, () => { b.hp = b.def.maxHp; a.hp = a.def.maxHp; a.morale = 100; });
    expect(dist(a.pos, pit)).toBeLessThan(12);
    expect(inOpen(w, a)).toBe(false);
    const from = f.shots.filter((s) => s.u === a && s.t > w.time - 4);
    expect(from.length).toBeGreaterThan(0);
    expect(from.every((s) => !s.moving)).toBe(true);
  });

  it('no freeze: three squads on an assault order close on one squad in a wood within 90 s', () => {
    grove(f, at(f, -30, -2));
    grove(f, at(f, 50));
    const as = [0, 1, 2].map((i) => squad(f, 0, 'infantry', at(f, -30, (i - 1) * 22), at(f, 50, (i - 1) * 22)));
    const b = squad(f, 1, 'infantry', at(f, 50));
    const t = run(f, 90, () => b.hp <= 0 || b.behavior === 'retreat' || as.some((u) => u.hp > 0 && dist(u.pos, at(f, 50)) < 15));
    expect(t).toBeLessThan(90);
  });
});

describe('5.1 small arms and cover', () => {
  const rifle = w.data.weapons.get('rifle')!;
  const mg = w.data.weapons.get('mg')!;
  const of = (weapon: typeof rifle, cover: 0 | 1 | 2 | 3): number => COVER[cover].hit * COVER[cover].direct * smallArmsMul(weapon.id, weapon.penetration, target, cover);
  let target: Unit;
  beforeEach(() => { target = dummy(0); });

  it('a squad behind walls lasts at least 2.5 times as long as one in the open, against rifles', () => {
    expect(of(rifle, 0) / of(rifle, 2)).toBeGreaterThanOrEqual(2.5);
    expect(of(mg, 0) / of(mg, 2)).toBeGreaterThan(1.9);
    expect(of(rifle, 0)).toBeCloseTo(INFANTRY_FIRE.open.rifle, 6);
    // Behind cover nobody is hit harder than before.
    for (const c of [2, 3] as const) expect(of(rifle, c)).toBeCloseTo(COVER[c].hit * COVER[c].direct, 6);
  });

  it('light cover lies in between; tank guns, tank MGs and vehicles are as before', () => {
    expect(of(rifle, 1)).toBeLessThan(of(rifle, 0));
    expect(of(rifle, 1)).toBeGreaterThan(of(rifle, 2));
    expect(smallArmsMul('coax_mg', 8, target, 0)).toBe(1);
    expect(smallArmsMul('medium_cannon', 100, target, 0)).toBe(1);
    const truck = squad(f, 1, 'supply_truck', at(f, 20));
    expect(smallArmsMul('rifle', 8, truck, 0)).toBe(1);
  });

  it('running is no safer than standing, lying flat in the open helps less than in cover', () => {
    expect(footTargetMul('rifle', target, 0, 0.6)).toBe(INFANTRY_FIRE.lyingOpenMul);
    expect(footTargetMul('rifle', target, 2, 0.6)).toBe(0.6);
    target.moving = true;
    expect(footTargetMul('rifle', target, 0, 1) * COMBAT.targetMovingMul).toBeCloseTo(1, 6);
    expect(footTargetMul('coax_mg', target, 0, 1)).toBe(1);
  });

  it('infantry weapons prefer a squad in the open to one in a pillbox', () => {
    expect(coveredPenalty('rifle', target)).toBe(0);
    target.fortId = 1;
    expect(coveredPenalty('rifle', target)).toBe(INFANTRY_FIRE.coveredPenalty);
    expect(coveredPenalty('coax_mg', target)).toBe(0);
  });

  it('switch off: the old numbers', () => {
    SMALL_ARMS_AB.on = false;
    expect(of(rifle, 0)).toBe(1);
  });
});
