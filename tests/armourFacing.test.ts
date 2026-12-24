import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { ARMOUR_FACING, ARMOUR_FACING_AB, arcHit, bestHull, chanceFrom, expectedHarm, faceDanger, hitOn, penAtRange, pickThreat, pivotRate, sideShotBias, waitsForSide, type Danger } from '../src/sim/armourFacing';
import { thinkUnit } from '../src/sim/behavior';
import { applyUnitOrder } from '../src/sim/commands/units';
import type { Match } from '../src/sim/sim';
import { selectTarget, updateWeapons } from '../src/sim/combat';
import { resolveDirectHit } from '../src/sim/damage';
import { friendInLane, LINE_OF_FIRE, LINE_OF_FIRE_AB } from '../src/sim/lineOfFire';
import { updateMovement } from '../src/sim/movement';
import { flankShot, sense } from '../src/sim/tacticsSense';
import { atHoldsFire, movesUp } from '../src/sim/tacticsThreat';
import { TACTICS } from '../src/sim/tacticsTable';
import { targetBias } from '../src/sim/tacticsTarget';
import { angleDiff, DEG, headingTo } from '../src/sim/vec';
import { at, clear, openField, squad } from './fixtures/firefight';

const data = loadGameData();
const heavy = data.units.get('heavy_tank')!;
const medium = data.units.get('medium_tank')!;
const light = data.units.get('light_tank')!;
const atCannon = data.weapons.get('at_cannon')!;
const mediumCannon = data.weapons.get('medium_cannon')!;
const rifle = data.weapons.get('rifle')!;
const SHIPPED = { ...ARMOUR_FACING_AB };
/** One bare field for the whole file (building it takes seconds); emptied after every test. */
const f = openField(data);

afterEach(() => { LINE_OF_FIRE_AB.on = true; Object.assign(ARMOUR_FACING_AB, SHIPPED); clear(f); });

describe('stage E: arcs', () => {
  it('front, side and rear by the angle between the hull and the bearing of the shooter', () => {
    const f = ARMOUR_FACING.frontArcDeg;
    const r = ARMOUR_FACING.rearArcDeg;
    expect(arcHit(0, 0)).toBe('front');
    expect(arcHit(0, (f - 1) * DEG)).toBe('front');
    expect(arcHit(0, -(f - 1) * DEG)).toBe('front');
    expect(arcHit(0, (f + 1) * DEG)).toBe('side');
    expect(arcHit(0, 90 * DEG)).toBe('side');
    expect(arcHit(0, -(180 - r - 1) * DEG)).toBe('side');
    expect(arcHit(0, (180 - r + 1) * DEG)).toBe('rear');
    expect(arcHit(0, Math.PI)).toBe('rear');
    // the hull's heading is what counts, wrapped
    expect(arcHit(170 * DEG, -170 * DEG)).toBe('front');
    expect(arcHit(Math.PI / 2, -Math.PI / 2)).toBe('rear');
  });
  it('switched off: the 5.x arcs and no range loss', () => {
    ARMOUR_FACING_AB.on = false;
    expect(arcHit(0, 59 * DEG)).toBe('front');
    expect(arcHit(0, -140 * DEG)).toBe('rear');
    expect(penAtRange(atCannon, atCannon.range)).toBe(atCannon.penetration);
    expect(hitOn(heavy, 0, Math.PI / 2, 100).chance).toBeCloseTo(0.667, 2);
    expect(hitOn(heavy, 0, Math.PI, 145).damageMul).toBe(1);
    expect(pivotRate(heavy)).toBeCloseTo(heavy.hullTurnDegps * DEG);
  });
});

describe('stage E: the hit rule', () => {
  it('penetration falls with range for direct-fire rounds only', () => {
    expect(penAtRange(atCannon, 0)).toBe(atCannon.penetration);
    expect(penAtRange(atCannon, atCannon.range)).toBeCloseTo(atCannon.penetration * (1 - ARMOUR_FACING.penRangeLoss.at_cannon));
    expect(penAtRange(atCannon, 9999)).toBeCloseTo(atCannon.penetration * (1 - ARMOUR_FACING.penRangeLoss.at_cannon));
    expect(penAtRange(rifle, rifle.range)).toBe(rifle.penetration);
  });
  it('a medium anti-armour weapon: no use on the heaviest front at range, good on its side and rear', () => {
    for (const w of [atCannon, mediumCannon]) {
      const far = penAtRange(w, w.range * 0.95);
      const front = hitOn(heavy, 0, 0, far);
      const side = hitOn(heavy, 0, Math.PI / 2, far);
      const rear = hitOn(heavy, 0, Math.PI, far);
      expect(front.chance).toBeLessThanOrEqual(0.1);
      expect(side.chance).toBeGreaterThanOrEqual(0.35);
      expect(rear.chance).toBeGreaterThanOrEqual(0.8);
      expect(side.chance / front.chance).toBeGreaterThanOrEqual(5);
      expect(rear.damageMul).toBeGreaterThan(side.damageMul - 1e-9);
    }
    // close in, the towed gun does get through the front now and then, and it stays good against a medium tank far off
    expect(hitOn(heavy, 0, 0, penAtRange(atCannon, 60)).chance).toBeGreaterThan(0.25);
    expect(hitOn(medium, 0, 0, penAtRange(atCannon, 190)).chance).toBeGreaterThan(0.6);
  });
  it('small arms never, whichever plate', () => {
    for (const def of [light, medium, heavy]) for (const b of [0, Math.PI / 2, Math.PI]) expect(hitOn(def, 0, b, rifle.penetration).chance).toBe(0);
    expect(hitOn(light, 0, Math.PI, data.weapons.get('mg')!.penetration).chance).toBe(0);
  });
});

describe('stage E: pivot rate', () => {
  it('the heaviest class is slowest to bring its front round', () => {
    expect(pivotRate(heavy)).toBeLessThan(pivotRate(medium));
    expect(pivotRate(medium)).toBeLessThan(pivotRate(light));
    expect(pivotRate(heavy)).toBeCloseTo(heavy.hullTurnDegps * DEG * ARMOUR_FACING.pivotMul.heavy_tank);
  });
  it('a halted hull turns to faceHeading at that rate', () => {
    const tank = squad(f, 0, 'heavy_tank', at(f, 0));
    tank.heading = 0;
    tank.faceHeading = Math.PI / 2;
    const ticks = Math.round(f.world.tickHz); // one second
    for (let i = 0; i < ticks; i++) updateMovement(f.world, tank);
    expect(tank.heading).toBeCloseTo(pivotRate(heavy) * ticks * f.world.dt, 5);
  });
});

describe('stage E: hull toward the danger', () => {
  const gun = (x: number, z: number): Danger => ({ pos: { x, z }, w: atCannon, d: Math.hypot(x, z) });
  const O = { x: 0, z: 0 };
  it('one gun on the flank: turn the nose to it', () => {
    const h = bestHull(heavy, O, 0, [gun(0, 150)]);
    expect(h).not.toBeNull();
    expect(Math.abs(angleDiff(h!, Math.PI / 2))).toBeLessThan(1e-6);
  });
  it('already nose on: nothing to do', () => {
    expect(bestHull(heavy, O, 0, [gun(150, 0)])).toBeNull();
    expect(bestHull(heavy, O, 3 * DEG, [gun(150, 0)])).toBeNull();
  });
  it('two guns less than two front arcs apart: between them, both on the front plate', () => {
    const a = 35 * DEG;
    const ds = [gun(150 * Math.cos(a), 150 * Math.sin(a)), gun(150 * Math.cos(a), -150 * Math.sin(a))];
    const h = bestHull(heavy, O, Math.PI / 2, ds)!;
    expect(arcHit(h, a)).toBe('front');
    expect(arcHit(h, -a)).toBe('front');
    expect(expectedHarm(heavy, O, h, ds)).toBeLessThan(expectedHarm(heavy, O, Math.PI / 2, ds));
  });
  it('a weak gun in front and a strong one on the flank: the strong one gets the front plate', () => {
    const weak: Danger = { pos: { x: 150, z: 0 }, w: data.weapons.get('light_cannon')!, d: 150 };
    const h = bestHull(heavy, O, 0, [weak, gun(0, 100)])!;
    expect(arcHit(h, Math.PI / 2)).toBe('front');
  });
  it('the reflex sets faceHeading on a halted tank and leaves a moving one alone', () => {
    const tank = squad(f, 0, 'heavy_tank', at(f, 0));
    const foe = squad(f, 1, 'at_gun', at(f, 0, 55));
    f.world.spatial.rebuild(f.world.aliveUnits);
    tank.heading = 0;
    tank.moving = true;
    expect(faceDanger(f.world, tank)).toBe(false);
    tank.moving = false;
    expect(faceDanger(f.world, tank)).toBe(true);
    expect(Math.abs(angleDiff(tank.faceHeading!, headingTo(tank.pos, foe.pos)))).toBeLessThan(1e-6);
    ARMOUR_FACING_AB.face = false;
    tank.faceHeading = undefined;
    expect(faceDanger(f.world, tank)).toBe(false);
  });
});

describe('stage E: the reflex under a direct order', () => {
  it('a tank on a manual hold turns to a gun on its flank and stays put; on a manual move the order wins', () => {
    const w = f.world;
    const tank = squad(f, 0, 'heavy_tank', at(f, 0));
    const foe = squad(f, 1, 'at_gun', at(f, 0, 80));
    w.spatial.rebuild(w.aliveUnits);
    tank.heading = 0;
    tank.manual = { type: 'hold', pos: { ...tank.pos } };
    thinkUnit(w, tank);
    expect(Math.abs(angleDiff(tank.faceHeading!, headingTo(tank.pos, foe.pos)))).toBeLessThan(1e-6);
    expect(tank.manual?.type).toBe('hold');
    expect(tank.path.length).toBe(0);
    tank.manual = { type: 'move', dest: at(f, 90), hold: false, arrivedAt: null };
    thinkUnit(w, tank);
    expect(tank.path.length).toBeGreaterThan(0);
    for (let i = 0; i < 10; i++) updateMovement(w, tank);
    expect(tank.faceHeading).toBeUndefined();
    expect(tank.pos.x).toBeGreaterThan(at(f, 0).x);
  });
  it('the way the player tells it to face wins over the reflex; without a place the order is refused', () => {
    const w = f.world;
    const tank = squad(f, 0, 'heavy_tank', at(f, 0));
    squad(f, 1, 'at_gun', at(f, 0, 80));
    w.spatial.rebuild(w.aliveUnits);
    tank.heading = 0;
    const m = { world: w } as unknown as Match;
    expect(applyUnitOrder(m, { type: 'unitOrder', unitIds: [tank.id], order: 'face' }, 0).ok).toBe(false);
    expect(applyUnitOrder(m, { type: 'unitOrder', unitIds: [tank.id], order: 'face', pos: at(f, -100) }, 0).ok).toBe(true);
    thinkUnit(w, tank);
    expect(Math.abs(angleDiff(tank.faceHeading!, Math.PI))).toBeLessThan(1e-6);
    for (let i = 0; i < 20 * 15; i++) { updateMovement(w, tank); w.tick++; if (i % 8 === 0) thinkUnit(w, tank); }
    expect(Math.abs(angleDiff(tank.heading, Math.PI))).toBeLessThan(0.05);
  });
});

describe('stage E: one front', () => {
  const tankAt = (deg: number, d: number, id: number): Danger => ({ pos: { x: d * Math.cos(deg * DEG), z: d * Math.sin(deg * DEG) }, w: mediumCannon, d, id });
  const O = { x: 0, z: 0 };
  it('stays with the threat it faces while more of the same come up on the flank, and turns to a clearly worse one', () => {
    const ds = [tankAt(0, 150, 1), tankAt(110, 150, 2), tankAt(105, 145, 3), tankAt(115, 145, 4)];
    const p = pickThreat(heavy, O, 0, ds);
    expect(p.id).toBe(1);
    expect(bestHull(heavy, O, 0, ds, p)).toBeNull();
    const gun: Danger = { ...tankAt(110, 150, 5), w: atCannon };
    expect(pickThreat(heavy, O, 0, [...ds, gun], 1).id).toBe(5);
    // the one it faced is gone: the worst of the rest (the nearest of the like)
    expect(pickThreat(heavy, O, 0, ds.slice(1), 1).id).toBe(3);
  });
  it('an anti-tank gun at long range shoots by the same arcs', () => {
    const g = squad(f, 0, 'at_gun', at(f, -95));
    const tank = squad(f, 1, 'heavy_tank', at(f, 95));
    const to = headingTo(tank.pos, g.pos);
    for (const [deg, side] of [[ARMOUR_FACING.frontArcDeg - 2, false], [ARMOUR_FACING.frontArcDeg + 2, true]] as const) {
      tank.heading = to + deg * DEG;
      expect(flankShot(g.pos, tank)).toBe(side);
      expect(atHoldsFire(g, tank, true)).toBe(!side);
    }
  });
  it('a tank just out of its own range moves up on a side or a hurt tank, not on a sound front', () => {
    const w = f.world;
    const me = squad(f, 0, 'medium_tank', at(f, -115));
    const foe = squad(f, 1, 'heavy_tank', at(f, 115));
    foe.heading = headingTo(foe.pos, me.pos);
    w.spatial.rebuild(w.aliveUnits);
    expect(movesUp(w, me, null, sense(w, me), me.pos)).toBe(false);
    foe.hp = foe.def.maxHp * 0.4;
    expect(movesUp(w, me, null, sense(w, me), me.pos)).toBe(true);
    foe.hp = foe.def.maxHp;
    foe.heading += Math.PI / 2;
    expect(movesUp(w, me, null, sense(w, me), me.pos)).toBe(true);
    expect(movesUp(w, me, null, sense(w, me), at(f, -115, 200))).toBe(false); // off its leash
  });
});

describe('stage E: no round through a friendly hull', () => {
  it('a masked gun keeps its round and fires when the lane is clear; foot in the lane does not matter', () => {
    const w = f.world;
    const gun = squad(f, 0, 'medium_tank', at(f, -60));
    const mate = squad(f, 0, 'medium_tank', at(f, 0, 2));
    squad(f, 0, 'infantry', at(f, 20));
    const foe = squad(f, 1, 'heavy_tank', at(f, 60));
    w.spatial.rebuild(w.aliveUnits);
    gun.targetId = foe.id;
    gun.turret = headingTo(gun.pos, foe.pos);
    expect(friendInLane(w, gun, foe)).toBe(mate);
    const free = targetBias(w, gun, gun.primary!, foe);
    updateWeapons(w, gun);
    expect(w.projectiles.length).toBe(0);
    expect(gun.cooldown1).toBeGreaterThan(0);
    expect(targetBias(w, gun, gun.primary!, foe)).toBeLessThan(free);
    mate.pos.z += 12;
    w.spatial.rebuild(w.aliveUnits);
    gun.cooldown1 = 0;
    expect(friendInLane(w, gun, foe)).toBeNull();
    updateWeapons(w, gun);
    expect(w.projectiles.length).toBe(1);
  });
  it('masked for giveUpS it drops the target and leaves it alone for restS; a tank the player gave the target drives on', () => {
    const w = f.world;
    const gun = squad(f, 0, 'medium_tank', at(f, -60));
    squad(f, 0, 'medium_tank', at(f, 0, 2));
    const foe = squad(f, 1, 'heavy_tank', at(f, 60));
    foe.primary = null; foe.secondary = null;
    w.spatial.rebuild(w.aliveUnits);
    gun.targetId = foe.id;
    gun.turret = headingTo(gun.pos, foe.pos);
    const t0 = w.time;
    while (gun.targetId !== null && w.time - t0 < 30) { updateWeapons(w, gun); w.tick++; }
    expect(w.projectiles.length).toBe(0);
    expect(w.time - t0).toBeGreaterThanOrEqual(LINE_OF_FIRE.giveUpS);
    expect(w.time - t0).toBeLessThan(LINE_OF_FIRE.giveUpS + 2);
    selectTarget(w, gun, null);
    expect(gun.targetId).toBeNull();
    gun.manual = { type: 'focus', targetId: foe.id, startedAt: w.time };
    thinkUnit(w, gun);
    expect(gun.targetId).toBe(foe.id);
    expect(gun.path.length).toBeGreaterThan(0);
    gun.manual = null;
    gun.targetId = null;
    w.tick += LINE_OF_FIRE.restS * w.tickHz;
    selectTarget(w, gun, null);
    expect(gun.targetId).toBe(foe.id);
  });
});

describe('stage E: target preference', () => {
  it('of two like vehicles an anti-armour weapon takes the one showing its side', () => {
    const w = f.world;
    const g = squad(f, 0, 'at_gun', at(f, -60));
    g.setup = 'set';
    const nose = squad(f, 1, 'heavy_tank', at(f, 50, -20));
    const side = squad(f, 1, 'heavy_tank', at(f, 50, 20));
    nose.heading = headingTo(nose.pos, g.pos);
    side.heading = headingTo(side.pos, g.pos) + Math.PI / 2;
    w.spatial.rebuild(w.aliveUnits);
    expect(chanceFrom(g.primary!, g.pos, side)).toBeGreaterThan(chanceFrom(g.primary!, g.pos, nose));
    expect(sideShotBias(g, g.primary!, side)).toBeGreaterThan(sideShotBias(g, g.primary!, nose));
    expect(targetBias(w, g, g.primary!, side)).toBeGreaterThan(targetBias(w, g, g.primary!, nose));
    selectTarget(w, g, null);
    expect(g.targetId).toBe(side.id);
    // the term is small: the 5.1 flank bonus, and at most proofK x proofBelow off for a plate that shrugs the round off
    expect(sideShotBias(g, g.primary!, side) - sideShotBias(g, g.primary!, nose)).toBeLessThanOrEqual(TACTICS.flankBonus + ARMOUR_FACING.proofK * ARMOUR_FACING.proofBelow + 1e-9);
  });
  it('waiting for a side shot can be switched off, and ends with fire on the gun, a near target or the time', () => {
    const w = f.world;
    const g = squad(f, 0, 'at_gun', at(f, -90));
    const tank = squad(f, 1, 'heavy_tank', at(f, 90));
    tank.heading = headingTo(tank.pos, g.pos);
    ARMOUR_FACING_AB.waitSide = false;
    expect(waitsForSide(w, g, tank, false)).toBe(false);
    ARMOUR_FACING_AB.waitSide = true;
    expect(waitsForSide(w, g, tank, false)).toBe(true);
    expect(waitsForSide(w, g, tank, true)).toBe(false);
    tank.heading += Math.PI / 2;
    expect(waitsForSide(w, g, tank, false)).toBe(false);
    tank.heading -= Math.PI / 2;
    expect(waitsForSide(w, g, tank, false)).toBe(true);
    w.tick += Math.round((ARMOUR_FACING.waitMaxS + 1) * w.tickHz);
    expect(waitsForSide(w, g, tank, false)).toBe(false);
  });
});

describe('stage E: a hit in the sim', () => {
  it('rounds on the front of a heavy tank at range are turned away, the same rounds on its tail go in and do more', () => {
    const w = f.world;
    const tank = squad(f, 1, 'heavy_tank', at(f, 0));
    tank.heading = 0;
    const far = penAtRange(mediumCannon, 200);
    const shot = { id: 'medium_cannon', damage: 100, penetration: far, suppression: 0 };
    let inFront = 0;
    let inRear = 0;
    const hp0 = tank.hp;
    for (let i = 0; i < 200; i++) if (resolveDirectHit(w, tank, at(f, 200), 0, shot, 1)) inFront++;
    const lostFront = hp0 - tank.hp;
    tank.hp = hp0;
    for (let i = 0; i < 200; i++) { if (resolveDirectHit(w, tank, at(f, -200), 0, shot, 1)) inRear++; tank.hp = Math.max(tank.hp, 1000); }
    expect(inFront).toBeLessThan(30);
    expect(inRear).toBeGreaterThan(150);
    expect(lostFront).toBeLessThan(200 * 100 * 0.15 * 2.5);
  });
});
