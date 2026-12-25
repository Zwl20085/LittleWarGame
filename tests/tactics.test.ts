import { describe, expect, it, beforeEach } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { extentAlong, shieldBuilding } from '../src/sim/buildings';
import { Ground } from '../src/sim/terrain';
import type { FrontInfo } from '../src/sim/frontai';
import type { Unit } from '../src/sim/types';
import { dist, headingTo, type V2 } from '../src/sim/vec';
import { TACTICS } from '../src/sim/tacticsTable';
import { sense } from '../src/sim/tacticsSense';
import { burstsNear, disperse, displacement, noteBurst } from '../src/sim/tacticsFire';
import { atHoldsFire, avoidTank, faceThreat, standoff, tankHalt } from '../src/sim/tacticsThreat';
import { commitFire, targetBias, VETO } from '../src/sim/tacticsTarget';
import { losing, regroup, routPoint, startRegroup } from '../src/sim/tacticsFallback';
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
const spawn = (owner: number, id: string, p: V2): Unit => place(w.spawnUnit(owner, id, p), p);
const shoot = (u: Unit, supp = 0): void => { u.lastSuppressedAt = w.time - 0.5; u.suppression = supp; };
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

describe('5.1 tactics 2: reaction to fire', () => {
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
    expect(regroup(w, sq)).toBe(false);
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
  it('a cover spot next to another squad is taken', async () => {
    const { spotTaken } = await import('../src/sim/tacticsCover');
    const sq = spawn(0, 'infantry', openSpot);
    const p = { x: openSpot.x + 40, z: openSpot.z };
    expect(spotTaken(w, sq, p)).toBe(false);
    spawn(0, 'infantry', { x: p.x + 3, z: p.z });
    expect(spotTaken(w, sq, p)).toBe(true);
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
    const tank = put(fw.spawnUnit(0, 'medium_tank', openSpot), openSpot);
    const { sightLine } = await import('../src/sim/buildings');
    const { muzzleHeight, centerHeight } = await import('../src/sim/combat');
    const foe = fw.spawnUnit(1, 'infantry', openSpot);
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

describe('5.1 tactics: anti-crowding (cover spots)', () => {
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
