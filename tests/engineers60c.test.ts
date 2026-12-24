import { beforeAll, describe, expect, it, onTestFinished } from 'vitest';
import { loadGameData } from '../src/data';
import { COLLAPSE, slabPose, slabsFor } from '../src/render/bridgeCollapse';
import { CommandBus, type Command, type CommandOutcome } from '../src/sim/commands';
import { bridgeSites, type BridgeSite } from '../src/sim/bridgeSites';
import { BRIDGE_STATE, bridgeView } from '../src/sim/bridgeDamage';
import { ledger } from '../src/sim/bridgeLedger';
import { BRIDGE_REPAIR, creditRepair, repairFortOf, startRepair } from '../src/sim/bridgeRepair';
import { planDemolition, blowBridge, chargeOf, chargePoints, demolitionDuty, demolitionSecond, demolitionVerdict, onlySupplyRoute, ownEnd, prepareDemolition, spanEnds, SUPPLY_ROUTE } from '../src/sim/demolition';
import { DEMOLITION, ENGINEER_JOBS, PONTOON_ORDER, WIRE } from '../src/sim/engineerTable';
import { CROSSING } from '../src/sim/crossingTable';
import { collectJobs, dispatch, engineerDuty, engineerSecond, idleEngineer, pickJob, planWire } from '../src/sim/engineerJobs';
import { breachDuty, breachSecond, obstaclesOn } from '../src/sim/breach';
import { dutyOf } from '../src/sim/engineerDuty';
import type { Task } from '../src/sim/tasks';
import { completeBridge, PONTOON } from '../src/sim/engineering';
import { layoutDefenceLine } from '../src/sim/drawnLines';
import { TEMPLATE_RULES } from '../src/sim/drawnOrders';
import { mineSpeedMul } from '../src/sim/minefields';
import { axisRiverEntry, checkPontoon, openPontoon, planAxisPontoons, pontoonDuty, pontoonSecond, RIVER_API, spannable } from '../src/sim/pontoon';
import { pontoonDecks } from '../src/sim/pontoonDeck';
import { fordableStretches } from '../src/sim/riverProfile';
import { createMatch, step, type Match } from '../src/sim/sim';
import { assignJob, jobOf } from '../src/sim/structures';
import { Ground } from '../src/sim/terrain';
import { COMMAND6_AB } from '../src/sim/groups/contracts';
import type { GroupRegister } from '../src/sim/groups/battleGroups';
import type { Fort, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import { inWire, startWire, wireBeltSpeedMul, wireSecond, wireSections } from '../src/sim/wire';
import type { World } from '../src/sim/world';

/**
 * 6.0 stage C, part 2: engineers change the map (demolition.ts, pontoon.ts, wire.ts, breach.ts, engineerJobs.ts).
 * One seed 7 map; every case is a few direct calls (no game is run).
 */
const cfg = { mapId: 'generated' as const, factions: 4, infoMode: 'open' as const, seed: 7, difficulty: 'normal' as const, playerSlot: 0, spectate: true };
let match: Match;
let w: World;
let bus: CommandBus;
const ownerOf = { at: (_p: V2): number => 0 };
const ownerAt = (p: V2): number => ownerOf.at(p);

beforeAll(() => {
  match = createMatch(loadGameData(), cfg);
  w = match.world;
  bus = new CommandBus();
  for (const f of w.factions) { f.p = 5000; f.m = 5000; }
}, 60000);

const run = (cmd: Command, actor = 0): CommandOutcome => {
  let out: CommandOutcome = { ok: true };
  bus.onResult = (_e, o) => { out = o; };
  bus.issue(match, actor, cmd);
  bus.flush(match);
  return out;
};
const site = (i: number): BridgeSite => bridgeSites(w.terrain)[i];
const place = (u: Unit, p: V2): void => {
  u.pos.x = p.x; u.pos.z = p.z; u.prev.x = p.x; u.prev.z = p.z;
  u.path = []; u.pathIdx = 0; u.dest = null;
  w.spatial.rebuild(w.aliveUnits);
};
const spawn = (owner: number, id: string, p: V2): Unit => {
  const u = w.spawnUnit(owner, id, p, w.factions[owner].mainFront);
  u.behavior = 'advance';
  w.spatial.rebuild(w.aliveUnits);
  return u;
};
/** Can `u` go from a to b by this deck: its middle `mid` is passable and joins both banks (the banks may be joined elsewhere too). */
const crossable = (a: V2, b: V2, u: Unit, mid: V2): boolean => { const nav = w.navFor(u); const r = nav.regionAt(mid); return nav.passable(mid) && r !== 0 && r === nav.regionAt(a) && r === nav.regionAt(b); };
/** Points on the banks beyond the two ends of a span. */
const banks = (s: BridgeSite): [V2, V2] => {
  const c = Math.cos(s.angle);
  const sn = Math.sin(s.angle);
  const k = s.length / 2 - 3;
  return [{ x: s.x + c * k, z: s.z + sn * k }, { x: s.x - c * k, z: s.z - sn * k }];
};

describe('bridge demolition', () => {
  it('validates the order', () => {
    expect(run({ type: 'prepareDemolition', site: 1.5 } as Command)).toEqual({ ok: false, reason: 'BAD_VALUE' });
    expect(run({ type: 'prepareDemolition', site: 9999 })).toEqual({ ok: false, reason: 'STALE_TARGET' });
    expect(run({ type: 'blowBridge', site: 0 })).toEqual({ ok: false, reason: 'NO_CHARGES' });
    expect(run({ type: 'cancelDemolition', site: 0 })).toEqual({ ok: false, reason: 'NO_CHARGES' });
    // Not ours: no bank on our ground, none of our troops at it.
    ownerOf.at = () => 1;
    const far = bridgeSites(w.terrain).filter((s) => s.kind === 'road').sort((a, b) => dist(b, w.hqPos(0)) - dist(a, w.hqPos(0)))[0];
    const held = w.unitsOf(0).some((u) => dist(u.pos, far) < DEMOLITION.holdM);
    if (!held) expect(prepareDemolition(w, w.factions[0], far.id, { manual: true, ownerAt })).toEqual({ ok: false, reason: 'NOT_HELD' });
    ownerOf.at = () => 0;
    expect(run({ type: 'buildPontoon', pos: { x: NaN, z: 0 } })).toEqual({ ok: false, reason: 'BAD_VALUE' });
    expect(run({ type: 'buildPontoon', pos: w.hqPos(0) }).ok).toBe(false);
    expect(run({ type: 'cancelPontoon', fortId: -5 })).toEqual({ ok: false, reason: 'STALE_TARGET' });
  });

  it('prepare + blow removes the deck and the way over it; wreck clearing, then the repair, restores it', () => {
    const s = site(0);
    const f = w.factions[0];
    const m0 = f.m;
    const [a, b] = banks(s);
    const eng = spawn(0, 'engineer', spanEnds(s)[0]);
    const foot = w.aliveUnits.find((u) => u.def.id === 'infantry')!;
    expect(w.terrain.groundAt(s.x, s.z)).toBe(Ground.Road);
    expect(crossable(a, b, foot, s)).toBe(true);
    expect(prepareDemolition(w, f, 0, { manual: true, ownerAt, engineers: [eng.id] })).toEqual({ ok: true });
    expect(f.m).toBeCloseTo(m0 - DEMOLITION.costM * (w.data.rules.proposed_defaults.army_scale ?? 1), 6);
    expect(prepareDemolition(w, f, 0, { manual: true, ownerAt })).toEqual({ ok: false, reason: 'BUSY' });
    // Not ready: the order to blow waits for the charges.
    demolitionSecond(w, ownerAt);
    expect(chargeOf(w, 0)!.worker).toBe(eng.id);
    expect(bridgeView(w).charge[0]).toBe(1);
    expect(bridgeView(w).chargeOwner[0]).toBe(0);
    let steps = 0;
    while (chargeOf(w, 0)!.progress < 1 && steps++ < 1000) expect(demolitionDuty(w, eng)).toBe(true);
    // One engineer: prepSeconds of work in thinkS steps.
    expect(steps).toBeGreaterThanOrEqual(Math.floor(DEMOLITION.prepSeconds / DEMOLITION.thinkS / 2));
    expect(steps).toBeLessThanOrEqual(Math.ceil(DEMOLITION.prepSeconds / DEMOLITION.thinkS) + 1);
    demolitionSecond(w, ownerAt);
    expect(bridgeView(w).charge[0]).toBe(255);
    expect(bridgeView(w).state[0]).toBe(BRIDGE_STATE.intact);
    expect(chargePoints(s).length).toBeGreaterThanOrEqual(2);
    w.fx.length = 0;
    expect(blowBridge(w, f, 0)).toEqual({ ok: true, blown: true });
    expect(bridgeView(w).state[0]).toBe(BRIDGE_STATE.destroyed);
    expect(bridgeView(w).blown[0]).toBe(1);
    expect(bridgeView(w).wreck[0]).toBe(255);
    expect(bridgeView(w).charge[0]).toBe(0);
    expect(chargeOf(w, 0)).toBeNull();
    expect(w.fx.filter((e) => e.t === 'explosion').length).toBeGreaterThanOrEqual(3);
    expect(w.terrain.groundAt(s.x, s.z)).toBe(Ground.Water);
    expect(crossable(a, b, foot, s)).toBe(false);
    expect(engineerDuty(w, eng)).toBe(false);
    // Repair: the wreck first, then the span.
    const l = ledger(w);
    l.destroyedAt[0] = w.time - BRIDGE_REPAIR.delayS - 1;
    const [p, q] = spanEnds(s);
    const fort = startRepair(w, 0, { a: p, b: q, mid: { x: s.x, z: s.z }, repairOf: 0 })!;
    expect(fort).toBeTruthy();
    creditRepair(w, fort, DEMOLITION.wreckSeconds / 2);
    expect(fort.progress).toBe(0);
    expect(bridgeView(w).wreck[0]).toBe(128);
    creditRepair(w, fort, DEMOLITION.wreckSeconds / 2 + BRIDGE_REPAIR.workSeconds / 2);
    expect(bridgeView(w).wreck[0]).toBe(0);
    expect(fort.progress).toBeCloseTo(0.5, 6);
    expect(crossable(a, b, foot, s)).toBe(false);
    creditRepair(w, fort, BRIDGE_REPAIR.workSeconds);
    expect(repairFortOf(w, 0)).toBeUndefined();
    expect(bridgeView(w).state[0]).toBe(BRIDGE_STATE.intact);
    expect(bridgeView(w).blown[0]).toBe(0);
    expect(w.terrain.groundAt(s.x, s.z)).toBe(Ground.Road);
    expect(crossable(a, b, foot, s)).toBe(true);
    eng.hp = 0;
  });
});

describe('the HQ blows a bridge', () => {
  /** A road bridge with no other crossing near it, and one with one near. */
  const pick = (alone: boolean): BridgeSite => bridgeSites(w.terrain).filter((s) => s.kind === 'road' && s.id !== 0).find((s) => {
    const near = bridgeSites(w.terrain).some((o) => o.id !== s.id && o.kind === 'road' && dist(o, s) < 900) || w.map.rivers.some((r) => r.fords.some((fd) => dist(fd, s) < 900));
    return alone ? !near : near;
  }) ?? site(1);

  it('fires in the losing-bank case, with hysteresis, and not over its only supply route', () => {
    const f = w.factions[0];
    const s = bridgeSites(w.terrain).filter((x) => x.kind === 'road' && x.id !== 0)[0];
    const [p, q] = spanEnds(s);
    // Bank p is ours, bank q is not.
    ownerOf.at = (x) => (dist(x, p) < dist(x, q) ? 0 : 1);
    const ends = ownEnd(w, 0, s, ownerAt)!;
    expect(dist(ends.near, p)).toBeLessThan(1);
    const c = Math.cos(s.angle);
    const sn = Math.sin(s.angle);
    const out = (k: number, side: number): V2 => ({ x: s.x + c * k - sn * side, z: s.z + sn * k + c * side });
    // Clear the scene: nobody else near.
    for (const u of w.aliveUnits) if (dist(u.pos, s) < 900) u.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
    const mine = spawn(0, 'infantry', out(s.length / 2 + 40, 0));
    expect(demolitionVerdict(w, f, s.id, ownerAt, false)).toBe('none');
    const foes: Unit[] = [];
    for (let k = 0; k < 2; k++) foes.push(spawn(1, 'infantry', out(-s.length / 2 - 200, k * 12)));
    // Two squads: under minEnemy.
    expect(demolitionVerdict(w, f, s.id, ownerAt, false)).toBe('none');
    for (let k = 2; k < 6; k++) foes.push(spawn(1, 'infantry', out(-s.length / 2 - 200, k * 12)));
    const only = onlySupplyRoute(w, f, s, ends.near, ends.far);
    expect(only).toBe(false); // nothing of ours beyond it
    // Six against one: beyond blowRatio.
    expect(demolitionVerdict(w, f, s.id, ownerAt, false)).toBe('blow');
    // With the enemy gone and charges on: stand down; without charges: nothing.
    for (const e of foes) e.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
    expect(demolitionVerdict(w, f, s.id, ownerAt, true)).toBe('relax');
    expect(demolitionVerdict(w, f, s.id, ownerAt, false)).toBe('none');
    // Between relaxRatio and prepareRatio with charges on: keep them (hysteresis).
    const one = spawn(1, 'infantry', out(-s.length / 2 - 200, 0));
    expect(demolitionVerdict(w, f, s.id, ownerAt, true)).toBe('none');
    one.hp = 0;
    mine.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
  });

  it('keeps its only supply route unless the capital is threatened', () => {
    const f = w.factions[0];
    const s = pick(true);
    const [p, q] = spanEnds(s);
    ownerOf.at = (x) => (dist(x, p) < dist(x, q) ? 0 : 1);
    const ends = ownEnd(w, 0, s, ownerAt)!;
    const c = Math.cos(s.angle);
    const sn = Math.sin(s.angle);
    const out = (k: number, side: number): V2 => ({ x: s.x + c * k - sn * side, z: s.z + sn * k + c * side });
    for (const u of w.aliveUnits) if (dist(u.pos, s) < 900 || dist(u.pos, w.hqPos(0)) < DEMOLITION.ai.capitalM + 50) { if (u.owner !== 0) u.hp = 0; }
    w.spatial.rebuild(w.aliveUnits);
    const mine = spawn(0, 'infantry', out(s.length / 2 + 40, 0));
    const foes: Unit[] = [];
    for (let k = 0; k < 14; k++) foes.push(spawn(1, 'infantry', out(-s.length / 2 - 180, (k - 7) * 10)));
    // A place of ours beyond the bridge is fed over it.
    const o = w.objectives.reduce((b, x) => (dist(x.pos, ends.far) < dist(b.pos, ends.far) ? x : b));
    const was = { owner: o.owner, x: o.pos.x, z: o.pos.z };
    o.owner = 0;
    // (6.0 P1: "fed over it" is supplyLines.feedRoute's answer: the place stands at the far end of the span, on its road)
    (o.pos as V2).x = ends.far.x + (ends.far.x - ends.near.x) * 0.15;
    (o.pos as V2).z = ends.far.z + (ends.far.z - ends.near.z) * 0.15;
    // With another crossing in reach it is not the only route; with none (the table's reach cut down for the case) it is.
    const table = SUPPLY_ROUTE as { altRouteM: number };
    const alt = table.altRouteM;
    table.altRouteM = 1e6;
    expect(onlySupplyRoute(w, f, s, ends.near, ends.far)).toBe(false);
    expect(demolitionVerdict(w, f, s.id, ownerAt, false)).toBe('blow');
    table.altRouteM = 9;
    expect(onlySupplyRoute(w, f, s, ends.near, ends.far)).toBe(true);
    expect(demolitionVerdict(w, f, s.id, ownerAt, false)).toBe('none');
    expect(demolitionVerdict(w, f, s.id, ownerAt, true)).toBe('relax');
    // The capital under threat: now it goes.
    const raider = spawn(1, 'infantry', { x: w.hqPos(0).x + 200, z: w.hqPos(0).z });
    expect(demolitionVerdict(w, f, s.id, ownerAt, false)).toBe('blow');
    raider.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
    expect(demolitionVerdict(w, f, s.id, ownerAt, false)).toBe('none');
    table.altRouteM = alt;
    o.owner = was.owner;
    (o.pos as V2).x = was.x;
    (o.pos as V2).z = was.z;
    // Not a supply route any more: it goes.
    w.spatial.rebuild(w.aliveUnits);
    expect(demolitionVerdict(w, f, s.id, ownerAt, false)).toBe('blow');
    for (const e of foes) e.hp = 0;
    mine.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
    ownerOf.at = () => 0;
  });
});

describe('pontoon bridges', () => {
  it('has a row in the one crossing table', () => {
    expect(CROSSING.pontoon.vehicleSpeedMul).toBeLessThan(1);
    expect(CROSSING.pontoon.flowShare).toBeLessThan(1);
    expect(PONTOON.hp).toBeLessThan(BRIDGE_REPAIR.hp);
  });

  it('a pontoon at a narrow stretch is a crossing for a tank, slower than a bridge, and damage destroys it', () => {
    const f = w.factions[0];
    ownerOf.at = () => 0;
    // A narrow stretch away from every bridge and ford deck.
    let spot: V2 | null = null;
    for (const st of fordableStretches(w.map)) {
      const chk = checkPontoon(w, f, st.mid, ownerAt);
      if (chk.ok) { spot = st.mid; break; }
    }
    if (!spot) {
      // No fordable stretch is free: any spannable stretch of any river.
      outer: for (let ri = 0; ri < w.map.rivers.length; ri++) for (let s = 40; s < 4000; s += 40) {
        const st = RIVER_API.siteAlong(w, ri, s);
        if (st && spannable(st)) {
          for (const u of w.aliveUnits) if (u.owner !== 0 && dist(u.pos, st.mid) < 400) u.hp = 0;
          w.spatial.rebuild(w.aliveUnits);
          if (checkPontoon(w, f, st.mid, ownerAt).ok) { spot = st.mid; break outer; }
        }
      }
    }
    expect(spot).not.toBeNull();
    const chk = checkPontoon(w, f, spot!, ownerAt);
    if (!chk.ok) throw new Error(chk.reason);
    expect(chk.site.widthM).toBeLessThanOrEqual(PONTOON_ORDER.maxWidthM);
    const tank = spawn(0, 'medium_tank', chk.near);
    const beyond = (p: V2, from: V2, m: number): V2 => { const d = dist(p, from) || 1; return { x: p.x + ((p.x - from.x) / d) * m, z: p.z + ((p.z - from.z) / d) * m }; };
    const a = w.navFor(tank).nearestPassable(beyond(chk.near, chk.far, 6), 40)!;
    const b = w.navFor(tank).nearestPassable(beyond(chk.far, chk.near, 6), 40)!;
    const before = crossable(a, b, tank, chk.site.mid);
    const decks0 = w.terrain.bridges.length;
    const m0 = f.m;
    const eng = spawn(0, 'engineer', chk.near);
    const r = openPontoon(w, f, spot!, { manual: true, ownerAt, engineers: [eng.id] });
    if (!r.ok) throw new Error(r.reason);
    const fort = r.fort;
    expect(f.m).toBeLessThan(m0);
    expect(openPontoon(w, f, spot!, { manual: true, ownerAt })).toEqual({ ok: false, reason: 'BUSY' });
    pontoonSecond(w, ownerAt);
    let steps = 0;
    while (fort.progress < 1 && steps++ < 2000) expect(pontoonDuty(w, eng)).toBe(true);
    expect(steps).toBeLessThanOrEqual(Math.ceil(PONTOON.workSeconds / BRIDGE_REPAIR.thinkS) + 1);
    expect(w.terrain.bridges.length).toBe(decks0 + 1);
    expect(pontoonDecks(w).length).toBe(1);
    expect(w.terrain.groundAt(chk.site.mid.x, chk.site.mid.z)).toBe(Ground.Road);
    expect(crossable(a, b, tank, chk.site.mid)).toBe(true);
    // On the deck a vehicle moves at the pontoon row.
    place(tank, chk.site.mid);
    expect(mineSpeedMul(w, tank)).toBeCloseTo(CROSSING.pontoon.vehicleSpeedMul, 6);
    place(tank, a);
    expect(mineSpeedMul(w, tank)).toBe(1);
    // Fragile: damage sinks it; what stood on it is thrown to a bank.
    place(tank, chk.site.mid);
    const hp0 = tank.hp;
    fort.hp = 0;
    pontoonSecond(w, ownerAt);
    expect(w.forts.includes(fort)).toBe(false);
    // Terrain.removeBridge keeps the slot (deck ids are indices and must not shift): a `gone` entry off the map.
    expect(w.terrain.bridges.filter((d) => !d.gone).length).toBe(decks0);
    expect(w.terrain.bridges[decks0].gone).toBe(true);
    expect(pontoonDecks(w).length).toBe(0);
    expect(w.terrain.groundAt(chk.site.mid.x, chk.site.mid.z)).not.toBe(Ground.Road);
    expect(w.navFor(tank).passable(tank.pos)).toBe(true);
    expect(tank.hp).toBeLessThan(hp0);
    expect(crossable(a, b, tank, chk.site.mid)).toBe(before);
    expect(before).toBe(false);
    tank.hp = 0;
    eng.hp = 0;
    void completeBridge;
  });
});

describe('wire belts', () => {
  let ground: V2;
  const openGround = (): V2 => {
    const hq = w.hqPos(0);
    for (let r = 300; r < 2400; r += 40) for (let a = 0; a < Math.PI * 2; a += 0.2) {
      const mid = { x: hq.x + Math.cos(a) * r, z: hq.z + Math.sin(a) * r };
      let ok = true;
      for (let dx = -60; dx <= 60 && ok; dx += 15) for (let dz = -30; dz <= 30 && ok; dz += 15) {
        const p = { x: mid.x + dx, z: mid.z + dz };
        const g = w.terrain.inBounds(p.x, p.z) ? w.terrain.groundAt(p.x, p.z) : Ground.Water;
        ok = g !== Ground.Water && g !== Ground.Ford && g !== Ground.Road && g !== Ground.Town && g !== Ground.Forest && w.terrain.buildingH(p.x, p.z) === 0;
      }
      if (ok && !w.forts.some((f) => dist(f.pos, mid) < 150)) return mid;
    }
    throw new Error('no open ground');
  };

  it('slows foot a lot, more under fire; a tank opens a gap; engineers cut it', () => {
    ground = openGround();
    for (const u of w.aliveUnits) if (dist(u.pos, ground) < 300) u.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
    const f = w.factions[0];
    const secs = wireSections({ x: ground.x - 24, z: ground.z }, { x: ground.x + 24, z: ground.z });
    expect(secs.length).toBe(3);
    const p0 = f.p;
    const belt = secs.map(([a, b]) => startWire(w, f, a, b, Math.PI / 2)!);
    expect(belt.every(Boolean)).toBe(true);
    expect(f.p).toBeLessThan(p0);
    expect(startWire(w, f, secs[0][0], secs[0][1], Math.PI / 2)).toBeNull();
    // Unfinished wire does nothing.
    const foot = spawn(1, 'infantry', belt[0].pos);
    wireSecond(w);
    expect(wireBeltSpeedMul(w, foot)).toBe(1);
    // Engineers lay it through the works job.
    const eng = spawn(0, 'engineer', belt[0].pos);
    eng.opRole = 'line';
    assignJob(w, eng, belt[0], 'obstacle');
    expect(jobOf(w, eng)).toBe(belt[0].id);
    for (const s of belt) s.progress = 1;
    wireSecond(w);
    expect(inWire(belt[0], foot.pos)).toBe(true);
    expect(wireBeltSpeedMul(w, foot)).toBe(WIRE.footMul);
    expect(mineSpeedMul(w, foot)).toBe(WIRE.footMul);
    foot.moraleState = 'suppressed';
    expect(wireBeltSpeedMul(w, foot)).toBe(WIRE.footUnderFireMul);
    foot.moraleState = 'normal';
    // The owner's own troops are not slowed.
    const own = spawn(0, 'infantry', belt[0].pos);
    wireSecond(w);
    expect(wireBeltSpeedMul(w, own)).toBe(1);
    // A hostile tank crushes the section it is in: a gap, the neighbours stand.
    const tank = spawn(1, 'medium_tank', belt[1].pos);
    wireSecond(w);
    expect(belt[1].hp).toBe(0);
    expect(belt[0].hp).toBeGreaterThan(0);
    expect(belt[2].hp).toBeGreaterThan(0);
    expect(wireBeltSpeedMul(w, tank)).toBe(WIRE.tankMul);
    // A hostile engineer cuts the section it stands at.
    const cutter = spawn(1, 'engineer', belt[2].pos);
    const hp = belt[2].hp;
    wireSecond(w);
    expect(belt[2].hp).toBeCloseTo(hp - WIRE.clearHpPerS, 6);
    for (const u of [foot, eng, own, tank, cutter]) u.hp = 0;
    for (const s of belt) s.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
  });

  it('is a drawn-line template, alone and in front of a trench', () => {
    expect(TEMPLATE_RULES.wire.wireAheadM).toBe(0);
    expect(TEMPLATE_RULES.wireTrench.trench).toBe(1);
    const pts = [{ x: ground.x - 50, z: ground.z - 40 }, { x: ground.x + 50, z: ground.z - 40 }];
    const lay = layoutDefenceLine(w, 0, pts, 'wire');
    const wires = lay.sites.filter((s) => s.kind === 'wire');
    expect(wires.length).toBe(Math.round(100 / WIRE.sectionM));
    expect(lay.sites.length).toBe(wires.length);
    expect(lay.costP).toBeGreaterThan(0);
    const both = layoutDefenceLine(w, 0, pts, 'wireTrench');
    expect(both.sites.some((s) => s.kind === 'trench')).toBe(true);
    const wire = both.sites.find((s) => s.kind === 'wire')!;
    const bay = both.sites.find((s) => s.kind === 'trench')!;
    // The wire lies on the enemy side of the trench.
    const ahead = (wire.pos.x - bay.pos.x) * Math.cos(bay.facing) + (wire.pos.z - bay.pos.z) * Math.sin(bay.facing);
    expect(ahead).toBeGreaterThan(TEMPLATE_RULES.wireTrench.wireAheadM! - 8);
    expect(run({ type: 'drawDefenceLine', points: pts, template: 'wire' }).ok).toBe(true);
  });
});

describe('engineer jobs', () => {
  it('ranks the jobs by the one table and gives an idle engineer the best', () => {
    const R = ENGINEER_JOBS.rank;
    expect(R.repair).toBeLessThan(R.pontoon);
    expect(R.pontoon).toBeLessThan(R.drawn);
    expect(R.drawn).toBeLessThan(R.front);
    expect(R.front).toBeLessThan(R.upgrade);
    const f = w.factions[0];
    const eng = w.unitsOf(0).find((u) => u.def.id === 'engineer' && u.hp > 0) ?? spawn(0, 'engineer', w.hqPos(0));
    eng.opRole = 'line';
    eng.behavior = 'advance';
    const near = (k: number): V2 => ({ x: eng.pos.x + k, z: eng.pos.z });
    const mk = (id: number, p: V2): Fort => ({ id, owner: 0, kind: 'trench', pos: p, facing: 0, hp: 100, maxHp: 100, progress: 0, occupant: null });
    for (const u of w.aliveUnits) if (u.owner !== 0 && dist(u.pos, eng.pos) < 600) u.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
    const jobs = [
      { fort: mk(900001, near(10)), kind: 'upgrade' as const, cls: 'upgrade' as const },
      { fort: mk(900002, near(400)), kind: 'drawn' as const, cls: 'front' as const },
      { fort: mk(900003, near(20)), kind: 'front' as const, cls: 'front' as const },
      { fort: mk(900004, near(200)), kind: 'drawn' as const, cls: 'front' as const },
    ];
    // The drawn line's work before the nearer front work and the nearest upgrade; the nearer of two equals.
    expect(pickJob(w, eng, jobs, new Map())!.fort.id).toBe(900004);
    expect(pickJob(w, eng, jobs, new Map([[900004, 2], [900002, 2]]))!.fort.id).toBe(900003);
    expect(pickJob(w, eng, jobs.slice(0, 1), new Map())!.fort.id).toBe(900001);
    // The list a faction publishes is in rank order.
    const list = collectJobs(w, f).list;
    for (let i = 1; i < list.length; i++) expect(R[list[i].kind]).toBeGreaterThanOrEqual(R[list[i - 1].kind]);
    if (idleEngineer(w, f, eng)) {
      for (const j of jobs) w.forts.push(j.fort);
      expect(dispatch(w, f, jobs)).toBeGreaterThanOrEqual(1);
      expect(jobOf(w, eng)).toBe(900004);
      for (const j of jobs) w.forts.splice(w.forts.indexOf(j.fort), 1);
    }
  });
});

/** An attack axis on faction `fi`'s board (drawnAxis.ts makes them in the game; here the data alone). */
function axisTask(fi: number, pts: V2[], force: number[]): Task {
  const b = w.factions[fi].command.tasks;
  const t = { id: b.seq++, kind: 'axis', target: null, pos: pts[pts.length - 1], value: 1, need: force.length, assigned: force.length, risk: 0, state: 'active', reason: '', owner: 'hq', issuedAt: w.time, reviewAt: w.time, bestM: 0, progressAt: 0, reroutes: 0, standTry: 0, axis: pts, force, manual: false } as Task;
  b.list.push(t);
  // (6.0 battle groups: the axis is that of a group's attack, groups/groupAxes.ts)
  if (COMMAND6_AB.on) w.factions[fi].groups = { seq: 2, taskSeq: 2, named: {}, rev: 1, list: [{ id: 1, members: force, state: 'moving', task: { id: 1, kind: 'attack', axis: pts } }] } as unknown as GroupRegister;
  return t;
}
const dropTask = (fi: number, t: Task): void => { const l = w.factions[fi].command.tasks.list; l.splice(l.indexOf(t), 1); delete w.factions[fi].groups; };

describe('the HQ uses the same orders', () => {
  it('prepares and blows a bridge by its rule, through the engineer', () => {
    const f = w.factions[0];
    const s = bridgeSites(w.terrain).filter((x) => x.kind === 'road' && bridgeView(w).state[x.id] === BRIDGE_STATE.intact && x.id !== 0)[0];
    const [p, q] = spanEnds(s);
    ownerOf.at = (x) => (dist(x, p) < dist(x, q) ? 0 : 1);
    const c = Math.cos(s.angle);
    const sn = Math.sin(s.angle);
    const out = (k: number, side: number): V2 => ({ x: s.x + c * k - sn * side, z: s.z + sn * k + c * side });
    for (const u of w.aliveUnits) if (dist(u.pos, s) < 900) u.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
    const mine = spawn(0, 'infantry', out(s.length / 2 + 40, 0));
    const eng = spawn(0, 'engineer', out(s.length / 2 + 2, 0));
    eng.opRole = 'line';
    const foes: Unit[] = [];
    for (let k = 0; k < 10; k++) foes.push(spawn(1, 'infantry', out(-s.length / 2 - 220, (k - 5) * 10)));
    const table = SUPPLY_ROUTE as { farHoldM: number };
    const hold = table.farHoldM;
    table.farHoldM = 0; // nothing of ours counts as beyond it
    planDemolition(w, f, ownerAt);
    expect(chargeOf(w, s.id)).toMatchObject({ owner: 0, manual: false, blowWhenReady: true });
    demolitionSecond(w, ownerAt);
    expect(chargeOf(w, s.id)!.worker).toBe(eng.id);
    expect(dutyOf(eng, w.time)?.kind).toBe('demolition');
    let steps = 0;
    while (chargeOf(w, s.id) && chargeOf(w, s.id)!.progress < 1 && steps++ < 1000) expect(engineerDuty(w, eng)).toBe(true);
    expect(bridgeView(w).state[s.id]).toBe(BRIDGE_STATE.intact);
    demolitionSecond(w, ownerAt);
    expect(bridgeView(w).state[s.id]).toBe(BRIDGE_STATE.destroyed);
    expect(bridgeView(w).blown[s.id]).toBe(1);
    // It leaves the site alone afterwards (and a fallen bridge takes no charges).
    expect(prepareDemolition(w, f, s.id, { manual: false, ownerAt })).toEqual({ ok: false, reason: 'STALE_TARGET' });
    table.farHoldM = hold;
    for (const u of [mine, eng, ...foes]) u.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
    ownerOf.at = () => 0;
  });

  it('an attack axis that meets the river where no bridge stands gets a pontoon at a narrow site', () => {
    const f = w.factions[0];
    ownerOf.at = () => 0;
    let site: ReturnType<typeof RIVER_API.siteAlong> = null;
    outer: for (let ri = 0; ri < w.map.rivers.length; ri++) for (let sAt = 60; sAt < 6000; sAt += 30) {
      const st = RIVER_API.siteAlong(w, ri, sAt);
      if (!st || !spannable(st)) continue;
      if (bridgeSites(w.terrain).some((b) => dist(b, st.mid) < PONTOON_ORDER.axisDetourM + 80)) continue;
      for (const u of w.aliveUnits) if (u.owner !== 0 && dist(u.pos, st.mid) < 400) u.hp = 0;
      w.spatial.rebuild(w.aliveUnits);
      if (checkPontoon(w, f, st.mid, ownerAt).ok) { site = st; break outer; }
    }
    expect(site).not.toBeNull();
    const chk = checkPontoon(w, f, site!.mid, ownerAt);
    if (!chk.ok) throw new Error(chk.reason);
    const back = (p: V2, from: V2, m: number): V2 => { const d = dist(p, from) || 1; return { x: p.x + ((p.x - from.x) / d) * m, z: p.z + ((p.z - from.z) / d) * m }; };
    const pts = [back(chk.near, chk.far, 80), back(chk.far, chk.near, 80)];
    expect(axisRiverEntry(w, pts) !== null || w.terrain.groundAt(site!.mid.x, site!.mid.z) === Ground.Ford).toBe(true);
    const tank = spawn(0, 'medium_tank', pts[0]);
    const task = axisTask(0, pts, [tank.id]);
    const n0 = w.forts.filter((x) => x.kind === 'pontoon').length;
    planAxisPontoons(w, f, ownerAt);
    const made = w.forts.filter((x) => x.kind === 'pontoon' && x.owner === 0 && x.repairOf === undefined && x.progress < 1);
    if (axisRiverEntry(w, pts)) {
      expect(w.forts.filter((x) => x.kind === 'pontoon').length).toBe(n0 + 1);
      expect(dist(made[0].pos, site!.mid)).toBeLessThanOrEqual(PONTOON_ORDER.axisSearchM + 10);
      // Asked once: not again for this axis within the retry time.
      planAxisPontoons(w, f, ownerAt);
      expect(w.forts.filter((x) => x.kind === 'pontoon').length).toBe(n0 + 1);
      expect(collectJobs(w, f).list.some((j) => j.kind === 'pontoon' && j.id === made[0].id)).toBe(true);
      made[0].hp = 0;
      pontoonSecond(w, ownerAt);
      expect(w.forts.includes(made[0])).toBe(false);
    }
    dropTask(0, task);
    tank.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
  });

  it.each([['of a task board', false], ['of a battle group', true]] as const)('the engineers of an attack (%s) go to the wire ahead and cut it', (_whose, on) => {
    const was = COMMAND6_AB.on;
    onTestFinished(() => { COMMAND6_AB.on = was; });
    COMMAND6_AB.on = on;
    const hq = w.hqPos(1);
    // Open ground near faction 1's capital: its wire, faction 0's axis through it.
    let at: V2 | null = null;
    for (let r = 300; r < 2000 && !at; r += 40) for (let a = 0; a < Math.PI * 2 && !at; a += 0.3) {
      const p = { x: hq.x + Math.cos(a) * r, z: hq.z + Math.sin(a) * r };
      let ok = w.terrain.inBounds(p.x, p.z);
      for (let d = -80; d <= 80 && ok; d += 16) {
        const g = w.terrain.inBounds(p.x + d, p.z) ? w.terrain.groundAt(p.x + d, p.z) : Ground.Water;
        ok = g !== Ground.Water && g !== Ground.Ford && w.terrain.buildingH(p.x + d, p.z) === 0;
      }
      if (ok) at = p;
    }
    expect(at).not.toBeNull();
    for (const u of w.aliveUnits) if (dist(u.pos, at!) < 300) u.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
    const wire = startWire(w, w.factions[1], { x: at!.x, z: at!.z - 8 }, { x: at!.x, z: at!.z + 8 }, Math.PI)!;
    expect(wire).toBeTruthy();
    wire.progress = 1;
    const inf = spawn(0, 'infantry', { x: at!.x - 70, z: at!.z });
    const eng = spawn(0, 'engineer', { x: at!.x - 75, z: at!.z });
    const pts = [{ x: at!.x - 80, z: at!.z }, { x: at!.x + 80, z: at!.z }];
    expect(obstaclesOn(w, 0, pts, [inf, eng]).map((x) => x.id)).toEqual([wire.id]);
    const task = axisTask(0, pts, [inf.id, eng.id]);
    breachSecond(w);
    expect(dutyOf(eng, w.time)).toMatchObject({ kind: 'breach', target: wire.id });
    expect(breachDuty(w, eng)).toBe(true);
    expect(eng.status).toBe('status.breaching');
    expect(collectJobs(w, w.factions[0]).list.some((j) => j.kind === 'breach' && j.id === wire.id)).toBe(true);
    // At the wire it cuts it (wire.ts); with the wire gone the duty ends.
    place(eng, { x: at!.x - 1, z: at!.z });
    const hp = wire.hp;
    wireSecond(w);
    expect(wire.hp).toBeLessThan(hp);
    wire.hp = 0;
    expect(breachDuty(w, eng)).toBe(false);
    expect(dutyOf(eng, w.time)).toBeNull();
    dropTask(0, task);
    for (const u of [inf, eng]) u.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
  });

  it('lays wire in front of its trench lines of level 2 and up, and one tick hook runs it all', () => {
    const f = w.factions[0];
    const hq = w.hqPos(0);
    let at: V2 | null = null;
    for (let r = 300; r < 2000 && !at; r += 40) for (let a = 0; a < Math.PI * 2 && !at; a += 0.3) {
      const p = { x: hq.x + Math.cos(a) * r, z: hq.z + Math.sin(a) * r };
      let ok = true;
      for (let dx = -30; dx <= 30 && ok; dx += 10) for (let dz = -30; dz <= 30 && ok; dz += 10) {
        const q = { x: p.x + dx, z: p.z + dz };
        const g = w.terrain.inBounds(q.x, q.z) ? w.terrain.groundAt(q.x, q.z) : Ground.Water;
        ok = g !== Ground.Water && g !== Ground.Ford && g !== Ground.Road && w.terrain.buildingH(q.x, q.z) === 0;
      }
      if (ok && !w.forts.some((x) => dist(x.pos, p) < 120)) at = p;
    }
    expect(at).not.toBeNull();
    for (const u of w.aliveUnits) if (u.owner !== 0 && dist(u.pos, at!) < 400) u.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
    const bay: Fort = { id: w.newId(), owner: 0, kind: 'trench', pos: at!, facing: 0, start: { x: at!.x, z: at!.z - 12 }, end: { x: at!.x, z: at!.z + 12 }, length: 24, hp: 500, maxHp: 500, progress: 1, occupant: null, tier: 0 };
    w.forts.push(bay);
    const count = (): number => w.forts.filter((x) => x.kind === 'wire' && x.hp > 0 && dist(x.pos, at!) < 60).length;
    planWire(w, f);
    expect(count()).toBe(0); // level 1: none
    bay.tier = WIRE.aiMinLevel - 1;
    planWire(w, f);
    const n = count();
    expect(n).toBeGreaterThanOrEqual(1);
    expect(n).toBeLessThanOrEqual(WIRE.aiPerThink);
    const wire = w.forts.find((x) => x.kind === 'wire' && x.hp > 0 && dist(x.pos, at!) < 60)!;
    expect(wire.pos.x - at!.x).toBeCloseTo(WIRE.aiAheadM, 6);
    expect(collectJobs(w, f).list.some((j) => j.kind === 'wire' && j.id === wire.id)).toBe(true);
    // The one hook of the tick: no throw, the list is published on the faction.
    engineerSecond(w, ownerAt);
    // ... and in the running sim (3 s of real ticks): the list is published on the faction.
    for (let i = 0; i < 3 * w.tickHz; i++) step(match);
    expect(Array.isArray(f.engJobs)).toBe(true);
    bay.hp = 0;
    for (const x of w.forts) if (x.kind === 'wire') x.hp = 0;
  });
});

describe('the collapse drawn (render/bridgeCollapse.ts, pure parts)', () => {
  it('the deck breaks at the charge lines into slabs that cover it, fall to the water, rest and sink', () => {
    const s = bridgeSites(w.terrain).find((x) => x.kind === 'road')!;
    const slabs = slabsFor(s, false);
    expect(slabs.length).toBe(chargePoints(s).length + 1);
    expect(slabs.reduce((a, x) => a + x.len, 0)).toBeCloseTo(s.length, 6);
    expect(slabs[0].hinge).toBe(-1);
    expect(slabs[slabs.length - 1].hinge).toBe(1);
    expect(slabsFor(s, true).length).toBeLessThanOrEqual(slabs.length);
    expect(slabPose(0, 6)).toEqual({ drop: 0, tilt: 0, landed: false });
    const mid = slabPose(0.5, 6);
    expect(mid.landed).toBe(false);
    expect(mid.drop).toBeGreaterThan(0);
    expect(mid.drop).toBeLessThan(6);
    const down = slabPose(2, 6);
    expect(down).toMatchObject({ landed: true, drop: 6, tilt: COLLAPSE.restAngle });
    expect(slabPose(100, 6).drop).toBeCloseTo(6 + COLLAPSE.sinkM, 6);
  });
});
