import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch, step } from '../src/sim/sim';
import { siegeRing, siegeSlots } from '../src/sim/doctrine';
import { stormRing } from '../src/sim/storm';
import { newFront } from '../src/sim/fronts';
import { disperseFront } from '../src/sim/formation';
import { assaultFronts, ENCIRCLE, encircleTargets, finishAim } from '../src/sim/encircle';
import { homeRing } from '../src/sim/homeSlots';
import { thinkConvoyTruck } from '../src/sim/convoy';
import { drawRadius, placeById, rearmDuty } from '../src/sim/settlements';
import { moveTo, stop } from '../src/sim/movement';
import { SHELTER } from '../src/sim/shelter';
import { corridorVia } from '../src/sim/corridor';
import { FORMATION, MARCH_FILES, SEPARATION } from '../src/sim/formationTable';
import { Ground } from '../src/sim/terrain';
import { angleDiff, dist, headingTo, type V2 } from '../src/sim/vec';
import type { Front } from '../src/sim/types';

/** 5.1 crowding round 4 (.probe/5.1/crowd): fronts sharing a target, home defence, truck parks, rearm stands. */
describe('crowding round 4', () => {
  const match = createMatch(loadGameData(), { mapId: 'generated', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true });
  for (let i = 0; i < 2 * match.world.tickHz; i++) step(match);
  const world = match.world;
  const f = world.factions[1];
  const minCross = (a: V2[], b: V2[]): number => Math.min(...a.flatMap((p) => b.map((q) => dist(p, q))));
  const minWithin = (a: V2[]): number => Math.min(...a.flatMap((p, i) => a.slice(i + 1).map((q) => dist(p, q))));
  const aimAt = (s: Front, city: number | null, obj: string | null, pos: V2): void => {
    s.targetCity = city;
    s.targetObjective = obj;
    s.targetPos = { ...pos };
  };
  const two = (): [Front, Front] => {
    while (f.fronts.length < 2) f.fronts.push(newFront(world, f, world.objectives[0], 0, 0.5));
    return [f.fronts[0], f.fronts[1]];
  };

  it('gives two fronts storming one capital their own sub-arcs, spaced, starting inside the capture radius', () => {
    const [a, b] = two();
    aimAt(a, 0, null, world.hqPos(0));
    aimAt(b, 0, null, world.hqPos(0));
    const ra = stormRing(world, 1, a, 60);
    const rb = stormRing(world, 1, b, 60);
    expect(ra).toHaveLength(60);
    expect(minCross(ra, rb)).toBeGreaterThanOrEqual(11);
    expect(minWithin(ra)).toBeGreaterThanOrEqual(11);
    const capture = world.data.rules.victory.command_radius_m;
    expect(Math.min(...[...ra, ...rb].map((p) => dist(p, world.hqPos(0))))).toBeLessThan(capture);
    // The capture core is shared by the storming fronts: about a dozen squads inside the capture radius.
    expect([...ra, ...rb].filter((p) => dist(p, world.hqPos(0)) < capture).length).toBeGreaterThanOrEqual(8);
  });

  it('splits the siege ring and the siege slots between fronts on one objective', () => {
    const [a, b] = two();
    const o = world.objectives.find((x) => x.owner !== 1 && x.kind !== 'point') ?? world.objectives[0];
    aimAt(a, null, o.id, o.pos);
    aimAt(b, null, o.id, o.pos);
    expect(minCross(siegeRing(world, 1, a, 9), siegeRing(world, 1, b, 9))).toBeGreaterThanOrEqual(20);
    const sa = siegeSlots(world, 1, a, 80);
    const sb = siegeSlots(world, 1, b, 80);
    expect(minCross(sa, sb)).toBeGreaterThanOrEqual(20);
    expect(minWithin(sa)).toBeGreaterThanOrEqual(20);
  });

  it('keeps a front\'s slots clear of the other fronts\' slots when dispersing', () => {
    const [a, b] = two();
    const mine = [...world.units.values()].filter((u) => u.owner === 1 && u.def.id === 'infantry' && !u.fixed);
    const [ua, ub] = mine;
    let p: V2 = { ...ua.pos };
    for (let k = 1; world.terrain.groundAt(p.x, p.z) !== Ground.Open && k < 60; k++) p = { x: ua.pos.x + k * 25, z: ua.pos.z };
    b.slots = { [ub.id]: { ...p } };
    a.slots = {};
    const out = disperseFront(world, f, [ua], { [ua.id]: { ...p } }, 0);
    expect(dist(out[ua.id], p)).toBeGreaterThanOrEqual(20);
  });

  it('caps the fronts assaulting the finish capital; the rest aim at its flanks and far side', () => {
    while (f.fronts.length < 6) f.fronts.push(newFront(world, f, world.objectives[0], 0, 0.2));
    let foot = [...world.units.values()].filter((u) => u.owner === 1 && !u.fixed && u.def.id !== 'supply_truck');
    for (let k = foot.length; k < 6 * (ENCIRCLE.spentUnits + 1); k++) world.spawnUnit(1, 'infantry', world.cityOf(1).exit, f.fronts[0].id);
    foot = [...world.units.values()].filter((u) => u.owner === 1 && !u.fixed && u.def.id !== 'supply_truck');
    foot.forEach((u, i) => (u.frontId = f.fronts[i % 6].id));
    const set = assaultFronts(world, f, 0);
    expect(set.size).toBe(Math.min(ENCIRCLE.maxAssaultFronts, f.fronts.length));
    const axis = headingTo(world.hqPos(0), world.hqPos(1));
    for (const o of encircleTargets(world, f, 0)) expect(Math.abs(angleDiff(headingTo(world.hqPos(0), o.pos), axis))).toBeGreaterThanOrEqual(ENCIRCLE.minOffAxis - 1e-9);
    const outside = f.fronts.find((s) => !set.has(s.id))!;
    const aim = finishAim(world, f, outside, 0);
    if (encircleTargets(world, f, 0).length > 0) expect(dist(aim, world.hqPos(0))).toBeGreaterThanOrEqual(ENCIRCLE.minFromCapitalM);
  });

  it('puts home-defence fronts on the capital perimeter, each on its own arc', () => {
    const [a, b] = two();
    a.reason = 'reason.homeDefence';
    b.reason = 'reason.homeDefence';
    const ra = homeRing(world, f, a, 40);
    const rb = homeRing(world, f, b, 40);
    const hq = world.hqPos(1);
    for (const p of [...ra, ...rb]) expect(dist(p, hq)).toBeGreaterThanOrEqual(200);
    expect(minCross(ra, rb)).toBeGreaterThanOrEqual(20);
  });

  it('parks a loading truck outside the capital streets', () => {
    const t = [...world.units.values()].find((u) => u.owner === 1 && u.def.id === 'supply_truck')!;
    t.pos = { ...world.hqPos(1) };
    t.truckState = 'load';
    t.cargo = 0;
    thinkConvoyTruck(world, t);
    const cap = placeById(world, 'cap:1')!;
    expect(t.dest).not.toBeNull();
    expect(dist(t.dest!, cap.pos)).toBeGreaterThanOrEqual(drawRadius(world, cap));
  });

  it('sends a unit rearming at the capital to the outer band of the draw radius', () => {
    const u = [...world.units.values()].find((x) => x.owner === 1 && x.def.id === 'infantry' && !x.fixed && x.fortId === null && x.opRole !== 'garrison')!;
    const cap = placeById(world, 'cap:1')!;
    u.pos = { ...cap.pos };
    u.ammo = 0;
    u.rearming = false;
    u.rearmAt = 0;
    u.targetId = null;
    stop(u);
    expect(rearmDuty(world, u, moveTo, stop, false)).toBe(true);
    expect(u.dest).not.toBeNull();
    const d = dist(u.dest!, cap.pos);
    expect(d).toBeGreaterThanOrEqual(drawRadius(world, cap) * 0.6);
  });

  it('routes two fronts on one capital along separate lanes', () => {
    const [a, b] = two();
    aimAt(a, 0, null, world.hqPos(0));
    aimAt(b, 0, null, world.hqPos(0));
    a.reason = 'reason.capturePoint';
    b.reason = 'reason.capturePoint';
    const mine = [...world.units.values()].filter((u) => u.owner === 1 && u.def.id === 'infantry' && !u.fixed);
    const [ua, ub] = mine;
    ua.frontId = a.id;
    ub.frontId = b.id;
    const start = world.cityOf(1).exit;
    ua.pos = { ...start };
    ub.pos = { ...start };
    const goal = world.hqPos(0);
    const va = corridorVia(world, ua, goal);
    const vb = corridorVia(world, ub, goal);
    expect(va).not.toBeNull();
    expect(vb).not.toBeNull();
    expect(dist(va!, vb!)).toBeGreaterThanOrEqual(150);
  });

  it('marches infantry at intervals matched to the drawn squad (C3)', () => {
    expect(FORMATION.infantry.columnGapM).toBeGreaterThanOrEqual(22);
    expect(MARCH_FILES.spacingShare * FORMATION.infantry.lateralM).toBeGreaterThanOrEqual(20 - 1e-9);
    expect(SEPARATION.marchFootM).toBeGreaterThanOrEqual(16);
    expect(2 * MARCH_FILES.roadSideM).toBeLessThanOrEqual(16);
  });

  it('shelters at most two squads per building', () => {
    expect(SHELTER.maxCapacity).toBe(2);
  });
});
