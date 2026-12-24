import { ROUT } from '../src/sim/routTactics';
import { describe, expect, it, beforeEach } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { extentAlong, shieldBuilding } from '../src/sim/buildings';
import { Ground } from '../src/sim/terrain';
import type { FrontInfo } from '../src/sim/frontai';
import type { Front, Unit } from '../src/sim/types';
import { dist, headingTo, type V2 } from '../src/sim/vec';
import { TACTICS } from '../src/sim/tacticsTable';
import { sense } from '../src/sim/tacticsSense';
import { useGround, inOpen } from '../src/sim/tacticsCover';
import { burstsNear, disperse, displacement, goToGround, noteBurst } from '../src/sim/tacticsFire';
import { grounded, groundHitMul, groundIntervalMul } from '../src/sim/tacticsHooks';
import { atHoldsFire, avoidTank, faceThreat, fieldOfFire, mgPost, standoff, tankHalt } from '../src/sim/tacticsThreat';
import { commitFire, targetBias, VETO } from '../src/sim/tacticsTarget';
import { fallBack, losing, regroup, routPoint, startRegroup } from '../src/sim/tacticsFallback';
import { tacticalAssault } from '../src/sim/tacticsUnit';
import { heightAdvantageAt } from '../src/sim/tacticsHeight';

const data = loadGameData();
const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 });
const w = m.world;
const t = w.terrain;
w.tick = 20 * 200; // t = 200 s: timers start well clear of zero

// A free-standing house with open ground on one side and a clear field 160 m beyond the other.
const k = t.buildings.findIndex((b) => {
  if (b.kind !== 'house') return false;
  const ux = Math.cos(-b.rot);
  const uz = Math.sin(-b.rot);
  const e = extentAlong(b, ux, uz);
  for (let s = e + 2; s <= e + 40; s += 2) if (t.buildingH(b.x + ux * s, b.z + uz * s) !== 0 || t.coverAt(b.x + ux * s, b.z + uz * s) !== 0 && s > e + 20) return false;
  for (let s = e + 2; s <= e + 160; s += 4) if (t.buildingH(b.x - ux * s, b.z - uz * s) !== 0 || !t.inBounds(b.x - ux * s, b.z - uz * s)) return false;
  const q = { x: b.x + ux * (e + 30), z: b.z + uz * (e + 30) };
  return t.groundAt(q.x, q.z) === Ground.Open && t.coverAt(q.x, q.z) === 0;
});
const b = t.buildings[k];
const ux = Math.cos(-b.rot);
const uz = Math.sin(-b.rot);
const e = extentAlong(b, ux, uz);
/** Open ground 30 m off the lee side of the house. */
const openSpot: V2 = { x: b.x + ux * (e + 30), z: b.z + uz * (e + 30) };
/** The enemy side, 120 m beyond the far wall. */
const enemySpot: V2 = { x: b.x - ux * (e + 120), z: b.z - uz * (e + 120) };

const mine: Unit[] = [];
function place(u: Unit, p: V2): Unit {
  u.pos.x = p.x; u.pos.z = p.z; u.prev.x = p.x; u.prev.z = p.z;
  u.y = t.heightAt(p.x, p.z);
  u.cover = u.def.kind === 'vehicle' ? 0 : t.coverAt(p.x, p.z);
  u.moving = false;
  mine.push(u);
  w.spatial.rebuild(mine);
  return u;
}
const spawn = (owner: number, id: string, p: V2): Unit => place(w.spawnUnit(owner, id, p, 0), p);
const shoot = (u: Unit, supp = 0): void => { u.lastSuppressedAt = w.time - 0.5; u.suppression = supp; };
const front = (over: Partial<Front> = {}): Front => ({ ...w.factions[0].fronts[0], slots: {}, posture: 'hold', ...over } as Front);
/** Fake enemy-distance grid: every point `d` metres from enemy ground. */
const fakeFrontInfo = (f: number, d: number): void => {
  w.frontInfo[f] = { cells: [], enemyDist: new Float32Array([d]), nx: 1, nz: 1, cell: 1e6 } as FrontInfo;
};

beforeEach(() => {
  for (const u of mine) { u.hp = 0; w.units.delete(u.id); }
  mine.length = 0;
  for (const u of w.aliveUnits) u.hp = 0; // no starting armies in the way
  w.spatial.rebuild(mine);
  w.frontInfo = [];
  w.tick += 20 * 60; // a minute between cases: old bursts, ledgers and memos lapse
});

describe('5.1 tactics: senses contact', () => {
  it('finds the house fixture', () => {
    expect(k).toBeGreaterThanOrEqual(0);
  });
  it('an enemy MG within its range is contact; one 600 m away is not', () => {
    const sq = spawn(0, 'infantry', openSpot);
    const mg = spawn(1, 'mg', enemySpot);
    const d = dist(sq.pos, mg.pos);
    expect(d).toBeLessThan(mg.primary!.range * TACTICS.contactRangeK);
    expect(sense(w, sq).contact).toBe(true);
    place(mg, { x: openSpot.x - ux * 600, z: openSpot.z - uz * 600 });
    expect(sense(w, sq).contact).toBe(false);
  });
});

describe('5.1 tactics 1: use of ground', () => {
  it('a squad in contact in the open moves to the lee wall of the house, then holds and fires from it', () => {
    const sq = spawn(0, 'infantry', openSpot);
    spawn(1, 'mg', enemySpot);
    expect(inOpen(w, sq)).toBe(true);
    const sn = sense(w, sq);
    const ctx = { sense: sn, threat: { ...sn.threat }, slot: null, assault: false };
    expect(useGround(w, sq, ctx)).toBe(true);
    expect(sq.status).toBe('status.toCover');
    expect(sq.dest).not.toBeNull();
    const spot = sq.dest!;
    expect(dist(spot, sq.pos)).toBeLessThanOrEqual(TACTICS.coverReachM);
    // A lee wall: some building stands between the spot and the enemy.
    expect(shieldBuilding(w, spot, enemySpot)).toBeGreaterThanOrEqual(0);
    // At the wall, under fire: it stops there and fights from cover.
    place(sq, spot);
    shoot(sq, 5);
    const sn2 = sense(w, sq);
    expect(useGround(w, sq, { sense: sn2, threat: { ...sn2.threat }, slot: null, assault: false })).toBe(true);
    expect(sq.status).toBe('status.engagingFromCover');
    expect(sq.dest).toBeNull();
  });
  it('out of contact the use of ground does nothing', () => {
    const sq = spawn(0, 'infantry', openSpot);
    spawn(1, 'mg', { x: openSpot.x - ux * 700, z: openSpot.z - uz * 700 });
    const sn = sense(w, sq);
    expect(useGround(w, sq, { sense: sn, threat: { ...sn.threat }, slot: null, assault: false })).toBe(false);
  });
});

describe('5.1 tactics 2: reaction to fire', () => {
  it('goes to ground under fire: harder to hit, slower fire, stays flat when no cover is close', () => {
    const sq = spawn(0, 'infantry', openSpot);
    spawn(1, 'mg', enemySpot);
    shoot(sq, TACTICS.groundSuppression + 5);
    sq.moraleState = 'pinned'; // pinned: only cover within TACTICS.crawlPinnedM draws it (the house wall is ~30 m off)
    const sn = sense(w, sq);
    expect(goToGround(w, sq, sn, sn.threat)).toBe(true);
    expect(grounded(w, sq)).toBe(true);
    expect(groundHitMul(w, sq)).toBe(TACTICS.groundHitMul);
    expect(groundIntervalMul(w, sq)).toBe(TACTICS.groundIntervalMul);
    expect(sq.status).toBe('status.suppressed');
    // Moving units are not grounded; and the state lapses after groundHoldS.
    sq.moving = true;
    expect(groundHitMul(w, sq)).toBe(1);
    sq.moving = false;
    sq.groundUntil = w.time - 0.1;
    expect(grounded(w, sq)).toBe(false);
  });
  it('light suppression alone does not send a squad to ground', () => {
    const sq = spawn(0, 'infantry', openSpot);
    shoot(sq, TACTICS.groundSuppression - 5);
    const sn = sense(w, sq);
    expect(goToGround(w, sq, sn, sn.threat)).toBe(false);
  });
  it('disperses out of a beaten zone', () => {
    const sq = spawn(0, 'infantry', openSpot);
    const c = { x: openSpot.x + 8, z: openSpot.z + 4 };
    noteBurst(w, c);
    noteBurst(w, { x: c.x - 4, z: c.z + 3 });
    const out = { x: 0, z: 0 };
    expect(burstsNear(w, sq.pos, TACTICS.beatenR, TACTICS.beatenS, out)).toBeGreaterThanOrEqual(2);
    expect(disperse(w, sq, enemySpot)).toBe(true);
    expect(sq.status).toBe('status.dispersing');
    expect(dist(sq.dest!, out)).toBeGreaterThan(dist(sq.pos, out) + 30);
  });
  it('an AT gun crew displaces sideways after being shelled, then not again until the cooldown', () => {
    const at = spawn(0, 'at_gun', { x: openSpot.x + 300, z: openSpot.z + 300 });
    noteBurst(w, { x: at.pos.x + 5, z: at.pos.z });
    noteBurst(w, { x: at.pos.x - 5, z: at.pos.z + 2 });
    const p = displacement(w, at, enemySpot);
    expect(p).not.toBeNull();
    expect(dist(p!, at.pos)).toBeGreaterThan(TACTICS.displaceCrewM * 0.6);
    expect(dist(p!, at.pos)).toBeLessThan(TACTICS.displaceCrewM + 31);
    expect(displacement(w, at, enemySpot)).toBeNull();
  });
});

describe('5.1 tactics 3: threat-matched response', () => {
  it('riflemen in the open in front of a tank go to cover or out of its reach', () => {
    const sq = spawn(0, 'infantry', openSpot);
    const tank = spawn(1, 'medium_tank', { x: openSpot.x - ux * 120, z: openSpot.z - uz * 120 });
    const sn = sense(w, sq);
    expect(sn.tank).toBe(tank);
    expect(avoidTank(w, sq, sn, false)).toBe(true);
    expect(sq.status).toBe('status.tankAlert');
    const d = sq.dest!;
    const covered = t.coverAt(d.x, d.z) > 0 || shieldBuilding(w, d, tank.pos) >= 0;
    expect(covered || dist(d, tank.pos) >= tank.primary!.range).toBe(true);
  });
  it('an AT gun holds fire on a tank head-on beyond effective range, fires on its flank or close', () => {
    const at = spawn(0, 'at_gun', openSpot);
    const range = at.primary!.range;
    const far = { x: openSpot.x - ux * range * 0.9, z: openSpot.z - uz * range * 0.9 };
    const tank = spawn(1, 'medium_tank', far);
    tank.heading = headingTo(tank.pos, at.pos);
    expect(atHoldsFire(at, tank, true)).toBe(true);
    tank.heading += Math.PI / 2;
    expect(atHoldsFire(at, tank, true)).toBe(false);
    tank.heading = headingTo(tank.pos, at.pos);
    place(tank, { x: openSpot.x - ux * range * 0.5, z: openSpot.z - uz * range * 0.5 });
    expect(atHoldsFire(at, tank, true)).toBe(false);
  });
  it('an MG post is the candidate with the best field of fire', () => {
    const mg = spawn(0, 'mg', openSpot);
    const want = openSpot;
    const p = mgPost(w, mg, want, enemySpot);
    const range = mg.primary!.range;
    expect(fieldOfFire(w, p, enemySpot, range)).toBeGreaterThanOrEqual(fieldOfFire(w, want, enemySpot, range) - 0.05);
    expect(dist(p, want)).toBeLessThanOrEqual(TACTICS.mgPostSpanM + 1);
  });
  it('a tank halts to fire when it outranges the target, turns its front to the threat', () => {
    const tank = spawn(0, 'medium_tank', openSpot);
    const sq = spawn(1, 'infantry', { x: openSpot.x - ux * 180, z: openSpot.z - uz * 180 });
    expect(standoff(tank, sq)).toBe(true);
    place(sq, { x: openSpot.x - ux * 100, z: openSpot.z - uz * 100 });
    expect(standoff(tank, sq)).toBe(false);
    const foe = spawn(1, 'at_gun', { x: openSpot.x + 150, z: openSpot.z });
    tank.heading = headingTo(foe.pos, tank.pos); // rear to the gun
    const hull = tank.heading;
    expect(faceThreat(tank, foe, sense(w, tank))).toBe(true);
    // MOVEMENT turns the stopped hull smoothly: tactics only sets the wanted facing.
    expect(tank.faceHeading).toBeCloseTo(headingTo(tank.pos, foe.pos));
    expect(tank.heading).toBe(hull);
  });
  it('a tank does not drive alone into a town near the enemy; with infantry it may', () => {
    const town = t.buildings.find((x) => t.groundAt(x.x + 12, x.z) === Ground.Town && t.buildingH(x.x + 12, x.z) === 0);
    expect(town).toBeDefined();
    const dest = { x: town!.x + 12, z: town!.z };
    // A start outside the town, 200 m off.
    let start: V2 | null = null;
    for (let a = 0; a < 16 && !start; a++) {
      const q = { x: dest.x + Math.cos(a * 0.39) * 200, z: dest.z + Math.sin(a * 0.39) * 200 };
      if (t.inBounds(q.x, q.z) && t.groundAt(q.x, q.z) === Ground.Open) start = q;
    }
    expect(start).not.toBeNull();
    fakeFrontInfo(0, 150);
    const tank = spawn(0, 'medium_tank', start!);
    const halt = tankHalt(w, tank, dest);
    expect(halt).not.toBeNull();
    const g = t.groundAt(halt!.x, halt!.z);
    expect(g === Ground.Town || g === Ground.Forest).toBe(false);
    spawn(0, 'infantry', { x: start!.x + 5, z: start!.z });
    expect(tankHalt(w, tank, dest)).toBeNull();
  });
});

describe('5.1 tactics 4: target choice', () => {
  it('a new target already under killing fire is penalised (over-kill)', () => {
    const foe = spawn(1, 'infantry', enemySpot);
    foe.hp = 100;
    for (let i = 0; i < 4; i++) {
      const s = spawn(0, 'infantry', { x: enemySpot.x + ux * 80 + i * 6, z: enemySpot.z + uz * 80 });
      s.targetId = foe.id;
      commitFire(w, s);
    }
    w.tick += Math.ceil(TACTICS.ledgerWindowS * 20) + 1;
    const fresh = spawn(0, 'mg', { x: enemySpot.x + ux * 100, z: enemySpot.z + uz * 100 });
    commitFire(w, fresh); // rolls the window
    expect(targetBias(w, fresh, fresh.primary!, foe)).toBeLessThan(0);
    // The same target is not penalised for a shooter already on it.
    fresh.targetId = foe.id;
    expect(targetBias(w, fresh, fresh.primary!, foe)).toBeGreaterThanOrEqual(0);
  });
  it('indirect fire never aims within the safe distance of a friendly unit', () => {
    const mortar = spawn(0, 'mortar', { x: enemySpot.x + ux * 250, z: enemySpot.z + uz * 250 });
    const foe = spawn(1, 'infantry', enemySpot);
    expect(targetBias(w, mortar, mortar.primary!, foe)).not.toBe(VETO);
    spawn(0, 'infantry', { x: enemySpot.x + TACTICS.mortarSafeM * 0.6, z: enemySpot.z });
    expect(targetBias(w, mortar, mortar.primary!, foe)).toBe(VETO);
  });
  it('an AT gun prefers a flank shot; HE prefers a crew that just revealed itself', () => {
    const at = spawn(0, 'at_gun', openSpot);
    const tank = spawn(1, 'medium_tank', { x: openSpot.x - ux * 150, z: openSpot.z - uz * 150 });
    tank.heading = headingTo(tank.pos, at.pos);
    const head = targetBias(w, at, at.primary!, tank);
    tank.heading += Math.PI / 2;
    expect(targetBias(w, at, at.primary!, tank)).toBeCloseTo(head + TACTICS.flankBonus);
    const mortar = spawn(0, 'mortar', { x: openSpot.x + 200, z: openSpot.z });
    const gun = spawn(1, 'at_gun', { x: openSpot.x - ux * 200, z: openSpot.z - uz * 200 });
    gun.setup = 'set';
    const quiet = targetBias(w, mortar, mortar.primary!, gun);
    gun.lastFiredAt = w.time - 1;
    expect(targetBias(w, mortar, mortar.primary!, gun)).toBeCloseTo(quiet + TACTICS.revealedBonus);
  });
});

describe('5.1 tactics 5: self-preservation', () => {
  it('a hurt squad outweighed under fire falls back one bound away from the enemy', () => {
    fakeFrontInfo(0, 100);
    const sq = spawn(0, 'infantry', openSpot);
    sq.hp = sq.def.maxHp * 0.4;
    shoot(sq, 10);
    for (let i = 0; i < 4; i++) spawn(1, 'infantry', { x: openSpot.x - ux * 100 + i * 8, z: openSpot.z - uz * 100 });
    const sn = sense(w, sq);
    expect(losing(w, sq, sn)).toBe(true);
    const threat = { ...sn.threat };
    const home = w.hqPos(0);
    expect(fallBack(w, sq, front(), sn, threat, home)).toBe(true);
    expect(sq.status).toBe('status.fallingBackBound');
    expect(dist(sq.dest!, threat)).toBeGreaterThan(dist(sq.pos, threat) + 30);
    expect(dist(sq.dest!, sq.pos)).toBeLessThan(TACTICS.fallbackBoundM + TACTICS.fallbackCoverR + 41);
  });
  it('a binding order holds the line: no fall-back', () => {
    fakeFrontInfo(0, 100);
    const sq = spawn(0, 'infantry', openSpot);
    sq.hp = sq.def.maxHp * 0.4;
    shoot(sq, 10);
    for (let i = 0; i < 4; i++) spawn(1, 'infantry', { x: openSpot.x - ux * 100 + i * 8, z: openSpot.z - uz * 100 });
    const s0 = front();
    const bound = { ...s0, order: { ...s0.order, kind: 'defend', manual: true } } as Front;
    const sn = sense(w, sq);
    expect(fallBack(w, sq, bound, sn, { ...sn.threat }, w.hqPos(0))).toBe(false);
  });
  it('a fresh squad with friends around does not fall back', () => {
    fakeFrontInfo(0, 100);
    const sq = spawn(0, 'infantry', openSpot);
    shoot(sq, 10);
    spawn(1, 'infantry', { x: openSpot.x - ux * 100, z: openSpot.z - uz * 100 });
    expect(losing(w, sq, sense(w, sq))).toBe(false);
  });
  it('a routing unit runs to a rally point just behind the line, then regroups there', () => {
    fakeFrontInfo(0, 1000);
    const hq = w.hqPos(0);
    // A squad 1.5 km from its HQ.
    const d0 = dist(openSpot, hq);
    const sq = spawn(0, 'infantry', openSpot);
    const p = routPoint(w, sq, hq);
    expect(dist(p, sq.pos)).toBeLessThan(TACTICS.routRearM + 45);
    if (d0 > TACTICS.routRearM + 100) expect(dist(p, hq)).toBeLessThan(d0);
    expect(dist(p, hq)).toBeGreaterThan(Math.min(d0 - TACTICS.routRearM - 45, 0) - 1);
    sq.morale = 30;
    startRegroup(sq);
    expect(regroup(w, sq)).toBe(true);
    expect(sq.status).toBe('status.regrouping');
    sq.morale = 60;
    expect(regroup(w, sq)).toBe(true); // steady again, but it sorts itself out first (routTactics.ts)
    w.tick += (ROUT.restS + 1) * w.tickHz;
    expect(regroup(w, sq)).toBe(false);
  });
});

describe('5.1 tactics: executor order', () => {
  it('tacticalAssault sends a squad in contact in the open to cover', () => {
    const sq = spawn(0, 'infantry', openSpot);
    spawn(1, 'mg', enemySpot);
    expect(tacticalAssault(w, sq, front(), null)).toBe(true);
    expect(sq.status).toBe('status.toCover');
  });
  it('tacticalAssault leaves a squad with no contact to its normal task', () => {
    const sq = spawn(0, 'infantry', openSpot);
    expect(tacticalAssault(w, sq, front(), null)).toBe(false);
  });
});

describe('5.1 tactics 6: march vs deployed', () => {
  it('deploys in contact, hands back to automatic out of contact', async () => {
    const { applyPosture } = await import('../src/sim/tacticsMarch');
    const sq = spawn(0, 'infantry', openSpot);
    const mg = spawn(1, 'mg', enemySpot);
    applyPosture(sq, sense(w, sq));
    expect(sq.movePosture).toBe('deployed');
    place(mg, { x: openSpot.x - ux * 900, z: openSpot.z - uz * 900 });
    applyPosture(sq, sense(w, sq));
    expect(sq.movePosture).toBeUndefined();
  });
});

describe('5.1 tactics: MOVEMENT spacing and march posture', () => {
  it('a slotted squad looks for cover within half its formation gap; a spot next to another squad is taken', async () => {
    const { slotLeash, spotTaken } = await import('../src/sim/tacticsCover');
    const { formationOf } = await import('../src/sim/formationTable');
    const sq = spawn(0, 'infantry', openSpot);
    expect(slotLeash(sq)).toBeLessThanOrEqual(formationOf(sq).minGapM / 2);
    const p = { x: openSpot.x + 40, z: openSpot.z };
    expect(spotTaken(w, sq, p)).toBe(false);
    spawn(0, 'infantry', { x: p.x + 3, z: p.z });
    expect(spotTaken(w, sq, p)).toBe(true);
  });
  it('op-group goal slots are spaced by the formation table, not stacked on one point', async () => {
    const { groupSlot } = await import('../src/sim/tacticsGroup');
    const { formationOf } = await import('../src/sim/formationTable');
    const goal = { x: openSpot.x - ux * 60, z: openSpot.z - uz * 60 };
    const squads = [0, 1, 2, 3, 4, 5].map((i) => spawn(0, 'infantry', { x: openSpot.x + i * 4, z: openSpot.z + 200 }));
    for (const s of squads) s.spearhead = 'probe';
    const pts = squads.map((s) => groupSlot(w, s, 's:probe', goal, (o) => o.spearhead === 'probe'));
    const gap = formationOf(squads[0]).minGapM;
    const { DISPERSE } = await import('../src/sim/formationTable');
    // MOVEMENT's spacing pass: the full formation gap, its town floor only where both slots stand on town ground
    // (5.1 fix: a slot moved out of a town onto open ground kept the town floor, 12 m apart on open ground).
    const inTown = (p: V2): boolean => t.groundAt(p.x, p.z) === Ground.Town;
    let close = 0;
    for (let i = 0; i < pts.length; i++) {
      for (let j = i + 1; j < pts.length; j++) {
        const need = inTown(pts[i]) && inTown(pts[j]) ? gap * DISPERSE.townGapShare : gap;
        if (dist(pts[i], pts[j]) < need - 1e-6) close++;
      }
    }
    expect(close).toBe(0);
  });
  it('an administrative move marches when enemy ground is far, automatic when it is near', async () => {
    const { marchIfSafe } = await import('../src/sim/tacticsMarch');
    const sq = spawn(0, 'infantry', openSpot);
    fakeFrontInfo(0, 2000);
    marchIfSafe(w, sq);
    expect(sq.movePosture).toBe('march');
    fakeFrontInfo(0, 300);
    marchIfSafe(w, sq);
    expect(sq.movePosture).toBeUndefined();
  });
});

describe('5.1 tactics follow-ups: binding attack vs tanks, high ground', () => {
  it('on a binding attack order riflemen wait for a tank only while no friendly AT gun or tank is near', async () => {
    const { avoidTank } = await import('../src/sim/tacticsThreat');
    const sq = spawn(0, 'infantry', openSpot);
    spawn(1, 'medium_tank', { x: openSpot.x - ux * 120, z: openSpot.z - uz * 120 });
    expect(avoidTank(w, sq, sense(w, sq), false, true)).toBe(true);
    spawn(0, 'at_gun', { x: openSpot.x + ux * (TACTICS.attackTankEscortM - 30), z: openSpot.z + uz * (TACTICS.attackTankEscortM - 30) });
    expect(avoidTank(w, sq, sense(w, sq), false, true)).toBe(false);
    // Not an attack order: it still waits, AT gun or not.
    expect(avoidTank(w, sq, sense(w, sq), false, false)).toBe(true);
  });

  // The highest-advantage point on a coarse grid of the map (a hill top).
  const hill = (() => {
    let best = { x: 0, z: 0, a: -Infinity };
    for (let x = 300; x < t.width - 300; x += 60) for (let z = 300; z < t.depth - 300; z += 60) {
      if (t.groundAt(x, z) === Ground.Water || t.buildingH(x, z) > 0) continue;
      const a = heightAdvantageAt(w, x, z);
      if (a > best.a) best = { x, z, a };
    }
    return best;
  })();

  it('height advantage is positive on a hill top and the observation search finds a height near it', async () => {
    const { heightAdvantageAt, bestObservationSpot, observationPost } = await import('../src/sim/tacticsHeight');
    expect(hill.a).toBeGreaterThan(TACTICS.obsMinAdvantageM);
    const near = { x: hill.x + 40, z: hill.z };
    const s = bestObservationSpot(w, near, 60);
    expect(s.advantage).toBeGreaterThanOrEqual(heightAdvantageAt(w, near.x, near.z));
    expect(dist(s, near)).toBeLessThanOrEqual(60 + 1e-6);
    // Deterministic: same answer twice.
    expect(bestObservationSpot(w, near, 60)).toEqual(s);
    const how = spawn(0, 'howitzer', near);
    const p = observationPost(w, how, near, TACTICS.gunObsLeashM);
    expect(heightAdvantageAt(w, p.x, p.z)).toBeGreaterThanOrEqual(heightAdvantageAt(w, near.x, near.z));
  });

  it('a reverse-slope spot is masked from the threat by a crest', async () => {
    const { reverseSlope, reverseSlopeSpot } = await import('../src/sim/tacticsHeight');
    // Threat far to the west of the hill; on the east (lee) flank some spot lies behind the crest.
    const threat = { x: hill.x - 600, z: hill.z };
    const sq = spawn(0, 'infantry', { x: hill.x, z: hill.z });
    let found: V2 | null = null;
    for (let off = 40; off <= 160 && !found; off += 20) {
      place(sq, { x: hill.x + off, z: hill.z });
      found = reverseSlopeSpot(w, sq, sq.pos, threat);
    }
    expect(found).not.toBeNull();
    expect(reverseSlope(w, found!, threat)).toBe(true);
    expect(dist(found!, sq.pos)).toBeLessThanOrEqual(TACTICS.reverseSlopeR + 1e-6);
  });
});

describe('5.1 tactics: targets known beyond own vision (fog, lower base vision)', () => {
  it('a tank engages a squad seen only by friends, beyond its own vision, and halts to fire instead of idling', async () => {
    const { selectTarget } = await import('../src/sim/combat');
    const fm = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'fog', seed: 7, difficulty: 'normal', playerSlot: 0, armyScale: 1 });
    const fw = fm.world;
    fw.tick = 20 * 200;
    for (const u of fw.aliveUnits) u.hp = 0;
    const put = (u: Unit, p: V2): Unit => {
      u.pos.x = p.x; u.pos.z = p.z; u.prev.x = p.x; u.prev.z = p.z; u.y = fw.terrain.heightAt(p.x, p.z); u.moving = false;
      return u;
    };
    const tank = put(fw.spawnUnit(0, 'medium_tank', openSpot, 0), openSpot);
    const { sightLine } = await import('../src/sim/buildings');
    const { muzzleHeight, centerHeight } = await import('../src/sim/combat');
    const foe = fw.spawnUnit(1, 'infantry', openSpot, 0);
    // A bearing with a clear line of sight at 180 m (the fixture house stands on one side).
    let clear = false;
    for (let i = 0; i < 16 && !clear; i++) {
      const a = (i * Math.PI) / 8;
      const far = { x: openSpot.x + Math.cos(a) * 180, z: openSpot.z + Math.sin(a) * 180 };
      if (!fw.terrain.inBounds(far.x, far.z) || fw.terrain.coverAt(far.x, far.z) !== 0) continue;
      put(foe, far);
      clear = sightLine(fw, tank, muzzleHeight(tank), foe, centerHeight(foe));
    }
    expect(clear).toBe(true);
    fw.spatial.rebuild([tank, foe]);
    expect(dist(tank.pos, foe.pos)).toBeGreaterThan(tank.def.vision);
    expect(dist(tank.pos, foe.pos)).toBeLessThan(tank.primary!.range);
    // Unknown to the faction: no target, no contact.
    selectTarget(fw, tank, null);
    expect(tank.targetId).toBeNull();
    expect(sense(fw, tank).nearest).toBeNull();
    // A friend (or a height, or a held town) reports it: the tank engages from where it is.
    fw.visibleTo[0].add(foe.id);
    selectTarget(fw, tank, null);
    expect(tank.targetId).toBe(foe.id);
    expect(sense(fw, tank).contact).toBe(true);
    expect(standoff(tank, foe)).toBe(true);
  });
});

describe('5.1 tactics: anti-crowding (garrison posts, cover spots)', () => {
  it('a town garrison spreads its posts instead of standing on one point', async () => {
    const { thinkGarrison } = await import('../src/sim/command');
    const o = w.objectives.find((x) => x.kind === 'city' || x.kind === 'town');
    expect(o).toBeDefined();
    const posts: V2[] = [];
    for (let i = 0; i < 8; i++) {
      const sq = spawn(0, 'infantry', { x: o!.pos.x + 300, z: o!.pos.z });
      sq.opRole = 'garrison';
      sq.opObjective = o!.id;
      sq.opTarget = null;
      thinkGarrison(w, sq);
      expect(sq.opTarget).not.toBeNull();
      posts.push(sq.opTarget!);
      place(sq, sq.opTarget!); // arrived: the next squad spreads from it
    }
    let min = Infinity;
    for (let i = 0; i < posts.length; i++) for (let j = i + 1; j < posts.length; j++) min = Math.min(min, dist(posts[i], posts[j]));
    // Half the infantry gap on town ground (11 m), a metre of slack for snapping.
    expect(min).toBeGreaterThanOrEqual(10);
  });
  it('two squads in contact do not choose the same cover spot', async () => {
    const { coverGap } = await import('../src/sim/tacticsCover');
    const a = spawn(0, 'infantry', openSpot);
    const b2 = spawn(0, 'infantry', { x: openSpot.x + 30 * -uz, z: openSpot.z + 30 * ux });
    spawn(1, 'mg', enemySpot);
    const go = (u: Unit): V2 | null => {
      const sn = sense(w, u);
      return useGround(w, u, { sense: sn, threat: { ...sn.threat }, slot: null, assault: false }) ? u.dest : null;
    };
    const pa = go(a);
    expect(pa).not.toBeNull();
    const pb = go(b2);
    expect(pb).not.toBeNull();
    if (pb) expect(dist(pa!, pb)).toBeGreaterThanOrEqual(coverGap(w, b2, pb) - 1e-6);
  });
  it('shelled squads take different wall spots of a building (cover gap)', async () => {
    const { noteShellBurst, takeShelter } = await import('../src/sim/shelter');
    const { coverGap } = await import('../src/sim/tacticsCover');
    const s1 = spawn(0, 'infantry', openSpot);
    const s2 = spawn(0, 'infantry', { x: openSpot.x + 6 * -uz, z: openSpot.z + 6 * ux });
    spawn(1, 'mg', enemySpot);
    noteShellBurst(w, { x: openSpot.x + 10, z: openSpot.z });
    expect(takeShelter(w, s1)).toBe(true);
    const p1 = s1.dest ?? s1.pos;
    const took2 = takeShelter(w, s2);
    expect(took2).toBe(true);
    if (took2) {
      const p2 = s2.dest ?? s2.pos;
      expect(dist(p1, p2)).toBeGreaterThanOrEqual(coverGap(w, s2, p2) - 1e-6);
    }
  });
});
