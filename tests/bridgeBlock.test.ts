import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch, step, type Match } from '../src/sim/sim';
import { applySnapshot, makeSnapshot, newCursor } from '../src/sim/snapshot';
import { bridgeSites, type BridgeSite } from '../src/sim/bridgeSites';
import { BRIDGE_STATE, bridgeView, loadBridges, noteBridgeHit, railLineBroken } from '../src/sim/bridgeDamage';
import { BRIDGE_CUT, bridgeTick, onBridgeRepaired, routeUsesSpan } from '../src/sim/bridgeCut';
import { BRIDGE_REPAIR, bridgeSecond, onRepairDuty, repairDuty, repairFortOf, startRepair } from '../src/sim/bridgeRepair';
import { bridgeSiteFor, completeBridge } from '../src/sim/engineering';
import { setLang, t } from '../src/ui/i18n';
import { crossings } from '../src/sim/terrainai';
import { railSecond, railTick } from '../src/sim/rail';
import { moveTo } from '../src/sim/movement';
import { Ground } from '../src/sim/terrain';
import type { Train } from '../src/sim/transportstate';
import type { Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 5.0 bridges, step 2 (a destroyed bridge blocks movement). Two seed 7 maps built once: the
 * determinism case runs both first (destroy + repair), then A is the worker, B the mirror.
 */
const cfg = { mapId: 'generated' as const, factions: 4, infoMode: 'open' as const, seed: 7, difficulty: 'normal' as const, playerSlot: 0, spectate: true };
let A: Match;
let B: Match;
beforeAll(() => {
  A = createMatch(loadGameData(), cfg);
  B = createMatch(loadGameData(), cfg);
}, 60000);

const axis = (s: BridgeSite) => ({ c: Math.cos(s.angle), sn: Math.sin(s.angle) });
const at = (s: BridgeSite, along: number, across = 0): V2 => {
  const { c, sn } = axis(s);
  return { x: s.x + c * along - sn * across, z: s.z + sn * along + c * across };
};
const onDeck = (s: BridgeSite) => ({ x: s.x, y: s.deckY, z: s.z });
const destroy = (w: World, id: number): void => noteBridgeHit(w, onDeck(bridgeSites(w.terrain)[id]), bridgeSites(w.terrain)[id].maxHp);
const inWater = (w: World, p: V2): boolean => { const g = w.terrain.groundAt(p.x, p.z); return g === Ground.Water; };
/** A remaining waypoint on the deck of `s`. */
const pathOnDeck = (u: Unit, s: BridgeSite): boolean => u.path.slice(u.pathIdx).some((p) => {
  const { c, sn } = axis(s);
  const dx = p.x - s.x;
  const dz = p.z - s.z;
  return Math.abs(dx * c + dz * sn) < s.length / 2 - 4 && Math.abs(-dx * sn + dz * c) < 8;
});
const firstRail = (w: World): BridgeSite => bridgeSites(w.terrain).find((s) => s.kind === 'rail')!;
const terrainCopy = (w: World) => ({ g: w.terrain.ground.slice(), h: w.terrain.heights.slice(), s: w.terrain.waterSurface.slice() });
/** First index where two arrays differ (NaN equals NaN), -1 when equal (deep toEqual is slow on 0.5 M cells). */
const diffAt = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
  if (a.length !== b.length) return -2;
  for (let k = 0; k < a.length; k++) if (a[k] !== b[k] && !(Number.isNaN(a[k]) && Number.isNaN(b[k]))) return k;
  return -1;
};
const sameTerrain = (a: ReturnType<typeof terrainCopy>, b: ReturnType<typeof terrainCopy>): number[] => [diffAt(a.g, b.g), diffAt(a.h, b.h), diffAt(a.s, b.s)];
/** The foot and vehicle grids the units of this world already use (no new grid is built). */
const grids = (w: World) => {
  const foot = w.aliveUnits.find((u) => u.def.id === 'infantry')!;
  const veh = w.aliveUnits.find((u) => u.def.kind === 'vehicle')!;
  return [w.navFor(foot), w.navFor(veh)];
};

function fnv(w: World): string {
  const f64 = new Float64Array(1);
  const u32 = new Uint32Array(f64.buffer);
  let h = 2166136261 >>> 0;
  const mix = (v: number): void => { f64[0] = v; h = Math.imul(h ^ u32[0], 16777619) >>> 0; h = Math.imul(h ^ u32[1], 16777619) >>> 0; };
  for (const u of w.units.values()) { mix(u.id); mix(u.pos.x); mix(u.pos.z); mix(u.hp); mix(u.morale); }
  for (const f of w.factions) { mix(f.p); mix(f.m); }
  mix(w.rngAi.seed); mix(w.rngCombat.seed);
  const v = bridgeView(w);
  for (let i = 0; i < v.state.length; i++) { mix(v.state[i]); mix(v.repair[i]); }
  for (let k = 0; k < w.terrain.ground.length; k += 7) mix(w.terrain.ground[k]);
  return h.toString(16);
}

function run(m: Match, seconds: number): string {
  const w = m.world;
  const rail = firstRail(w).id;
  let h = '';
  for (let i = 1; i <= seconds * w.tickHz; i++) {
    step(m);
    if (i === 3 * w.tickHz) { destroy(w, 0); destroy(w, rail); }
    if (i === 12 * w.tickHz) onBridgeRepaired(w, 0);
    w.fx.length = 0;
    if (i % (5 * w.tickHz) === 0) h += fnv(w) + ' ';
  }
  return h;
}

describe('determinism with bridges falling and being repaired', () => {
  it('same seed and inputs give identical hashes; no unit ends in the water', () => {
    const a = run(A, 20);
    const b = run(B, 20);
    expect(b).toBe(a);
    for (const w of [A.world, B.world]) {
      expect([...w.units.values()].filter((u) => u.hp > 0 && !u.rail && inWater(w, u.pos)).length).toBe(0);
      expect(bridgeView(w).state[0]).toBe(BRIDGE_STATE.intact);
      expect(bridgeView(w).state[firstRail(w).id]).toBe(BRIDGE_STATE.destroyed);
    }
    loadBridges(A.world, undefined);
    loadBridges(B.world, undefined);
  }, 60000);
});

describe('terrain and navigation', () => {
  it('a fallen road bridge cuts the crossing; the repair restores the exact cells and nav grids', () => {
    const w = A.world;
    const s = bridgeSites(w.terrain)[0];
    const before = terrainCopy(w);
    const [gF, gV] = grids(w);
    const costF = gF.cost.slice();
    const costV = gV.cost.slice();
    const a = at(s, -s.length / 2 - 10);
    const b = at(s, s.length / 2 + 10);
    const p0 = gF.findPath(a, b);
    expect(p0.ok).toBe(true);
    expect(gF.passable({ x: s.x, z: s.z })).toBe(true);
    expect(crossings(w).filter((c) => c.kind === 'bridge' && c.pos.x === w.terrain.bridges[0].x).length).toBe(1);

    destroy(w, 0);
    expect(inWater(w, s)).toBe(true);
    expect(inWater(w, at(s, 0, BRIDGE_CUT.corridorHalfM - 4))).toBe(true);
    expect(gF.passable({ x: s.x, z: s.z })).toBe(false);
    expect(gV.passable({ x: s.x, z: s.z })).toBe(false);
    const p1 = gF.findPath(a, b);
    const len = (r: typeof p1): number => (r.ok ? r.points.reduce((m, p, k) => m + (k ? Math.hypot(p.x - r.points[k - 1].x, p.z - r.points[k - 1].z) : 0), 0) : Infinity);
    expect(len(p1)).toBeGreaterThan(len(p0) + 100);
    expect(crossings(w).filter((c) => c.kind === 'bridge' && c.pos.x === w.terrain.bridges[0].x).length).toBe(0);

    onBridgeRepaired(w, 0);
    const after = terrainCopy(w);
    expect(sameTerrain(after, before)).toEqual([-1, -1, -1]);
    expect(diffAt(gF.cost, costF)).toBe(-1);
    expect(diffAt(gV.cost, costV)).toBe(-1);
    expect(crossings(w).filter((c) => c.kind === 'bridge' && c.pos.x === w.terrain.bridges[0].x).length).toBe(1);
  });

  it('units on the span are thrown to the nearer bank, never left in the water', () => {
    const w = A.world;
    const s = bridgeSites(w.terrain)[0];
    const inf = w.spawnUnit(0, 'infantry', at(s, 3), 0);
    const tank = w.spawnUnit(0, 'medium_tank', at(s, -3), 0);
    destroy(w, 0);
    for (const u of [inf, tank]) {
      expect(inWater(w, u.pos)).toBe(false);
      expect(w.navFor(u).walkableXZ(u.pos.x, u.pos.z)).toBe(true);
      expect(Math.hypot(u.pos.x - s.x, u.pos.z - s.z)).toBeLessThan(s.length / 2 + BRIDGE_CUT.pushSearchM + 8);
    }
    const { c, sn } = axis(s);
    expect((inf.pos.x - s.x) * c + (inf.pos.z - s.z) * sn).toBeGreaterThan(0);
    expect((tank.pos.x - s.x) * c + (tank.pos.z - s.z) * sn).toBeLessThan(0);
    onBridgeRepaired(w, 0);
  });

  it('a unit whose route used the bridge re-plans around the gap', () => {
    const w = A.world;
    const s = bridgeSites(w.terrain)[0];
    const u = w.spawnUnit(0, 'infantry', at(s, -s.length / 2 - 30), 0);
    moveTo(w, u, at(s, s.length / 2 + 40), true);
    expect(routeUsesSpan(u, s)).toBe(true);
    const dest = { ...u.dest! };
    destroy(w, 0);
    // The route stops short of the river and the unit is queued to plan again (a few per tick).
    expect(routeUsesSpan(u, s)).toBe(false);
    expect(u.dest).toEqual(dest);
    for (let k = 0; k < 100; k++) bridgeTick(w); // drains the queue
    expect(u.path.length).toBeGreaterThan(0);
    expect(routeUsesSpan(u, s)).toBe(false);
    expect(pathOnDeck(u, s)).toBe(false);
    onBridgeRepaired(w, 0);
  });
});

describe('trains', () => {
  it('stop at the last station before a fallen rail bridge or short of it, and the line reopens on repair', () => {
    const w = A.world;
    const st = w.transport!;
    const s = firstRail(w);
    const line = st.lines[s.line];
    const mk = (s0: number): Train => ({
      id: st.nextId++, owner: 0, from: line.a, to: line.b, path: line.pts, cum: line.cum, len: line.len, lines: [line.id],
      state: 'running', s: s0, pos: { ...line.pts[0] }, prev: { ...line.pts[0] }, heading: 0, riders: [], timer: 0,
    });
    const atStation = mk(0);
    const midway = mk(Math.max(1, (s.lineS - s.length / 2) / 3));
    st.trains.push(atStation, midway);
    destroy(w, s.id);
    expect(railLineBroken(w, line.id)).toBe(true);
    expect(line.owner).toBe(-1);
    expect(atStation.stopAt).toBe(0);
    expect(midway.stopAt).toBeGreaterThan(midway.s);
    expect(midway.stopAt!).toBeLessThan(s.lineS - s.length / 2);
    for (let k = 0; k < 4000 && st.trains.includes(midway); k++) {
      railTick(w);
      expect(midway.s).toBeLessThanOrEqual(midway.stopAt!);
    }
    expect(midway.state === 'unloading' || !st.trains.includes(midway)).toBe(true);
    st.trains.length = 0;
    railSecond(w, null);
    expect(line.owner).toBe(-1);
    onBridgeRepaired(w, s.id);
    expect(railLineBroken(w, line.id)).toBe(false);
    railSecond(w, null);
    expect(line.owner).toBe(line.heldBy >= 0 && !line.cut ? line.heldBy : -1);
  });
});

describe('repair', () => {
  it('waits out the cooldown, the HQ orders it in own territory, a group takes it, completion restores', () => {
    const w = A.world;
    const s = bridgeSites(w.terrain)[0];
    w.factions[0].m = 1e6;
    destroy(w, 0);
    bridgeSecond(w, () => 0);
    expect(repairFortOf(w, 0)).toBeUndefined();
    w.tick += Math.ceil((BRIDGE_REPAIR.delayS + BRIDGE_REPAIR.hqThinkS) / BRIDGE_REPAIR.hqThinkS) * BRIDGE_REPAIR.hqThinkS * w.tickHz;
    const m0 = w.factions[0].m;
    bridgeSecond(w, () => 0);
    const fort = repairFortOf(w, 0)!;
    expect(fort).toBeDefined();
    expect(fort.owner).toBe(0);
    expect(fort.kind).toBe('pontoon');
    expect(w.factions[0].m).toBe(m0 - BRIDGE_REPAIR.costM * (w.data.rules.proposed_defaults.army_scale ?? 1));
    bridgeSecond(w, () => 0);
    expect(bridgeView(w).state[0]).toBe(BRIDGE_STATE.repairing);
    fort.progress = 0.5;
    bridgeSecond(w, () => 0);
    expect(bridgeView(w).repair[0]).toBe(128);
    const front = w.factions[0].fronts[0];
    const site = bridgeSiteFor(w, front, at(s, -s.length / 2 - 100), 0);
    expect(site?.repairOf).toBe(0);
    expect(inWater(w, s)).toBe(true);
    // The HQ sends its nearest free engineer; the worker walks to the bank and builds.
    fort.progress = 0;
    bridgeSecond(w, () => 0);
    const eng = w.aliveUnits.find((u) => onRepairDuty(w, u))!;
    expect(eng.owner).toBe(0);
    expect(eng.def.id).toBe('engineer');
    eng.pos.x = fort.start!.x; // (it walks there in a match)
    eng.pos.z = fort.start!.z;
    for (let k = 0; k < 2000 && w.forts.includes(fort); k++) expect(repairDuty(w, eng)).toBe(true);
    expect(w.forts.includes(fort)).toBe(false);
    expect(repairDuty(w, eng)).toBe(false);
    expect(bridgeView(w).state[0]).toBe(BRIDGE_STATE.intact);
    expect(inWater(w, s)).toBe(false);
  });

  it('a group whose route crosses the river near a fallen bridge repairs it instead of a new pontoon', () => {
    const w = A.world;
    const s = bridgeSites(w.terrain)[0];
    destroy(w, 0);
    w.tick += (BRIDGE_REPAIR.delayS + 1) * w.tickHz;
    const front = { ...w.factions[1].fronts[0], targetPos: at(s, s.length / 2 + 150) };
    const site = bridgeSiteFor(w, front, at(s, -s.length / 2 - 150), 1);
    expect(site?.repairOf).toBe(0);
    onBridgeRepaired(w, 0);
  });
});

describe('repair ownership and log', () => {
  it('a work site is built only by its owner: never offered to, nor credited by, another faction', () => {
    const w = A.world;
    const s = bridgeSites(w.terrain)[0];
    w.log.length = 0;
    destroy(w, 0);
    expect(w.log.filter((l) => l.key === 'log.bridgeDestroyed').length).toBe(w.factions.filter((f) => f.alive).length);
    expect(w.log.find((l) => l.key === 'log.bridgeDestroyed')?.params).toEqual({ x: Math.round(s.x), z: Math.round(s.z) });
    w.tick += (BRIDGE_REPAIR.delayS + 1) * w.tickHz;
    const site = { a: at(s, -s.length / 2), b: at(s, s.length / 2), mid: { x: s.x, z: s.z }, repairOf: 0 };
    const fort = startRepair(w, 1, site)!;
    expect(fort.owner).toBe(1);
    expect(w.log.some((l) => l.key === 'log.bridgeRepairStarted' && l.faction === 1)).toBe(true);
    expect(startRepair(w, 0, site)).toBeNull();
    expect(startRepair(w, 1, site)).toBe(fort);
    const front = { ...w.factions[0].fronts[0], targetPos: at(s, s.length / 2 + 150) };
    expect(bridgeSiteFor(w, front, at(s, -s.length / 2 - 150), 0)?.repairOf).toBeUndefined();
    expect(bridgeSiteFor(w, { ...w.factions[1].fronts[0], targetPos: front.targetPos }, at(s, -s.length / 2 - 150), 1)?.repairOf).toBe(0);
    fort.progress = 1;
    completeBridge(w, fort);
    expect(w.log.some((l) => l.key === 'log.bridgeRepaired' && l.faction === 1)).toBe(true);
    expect(bridgeView(w).state[0]).toBe(BRIDGE_STATE.intact);
  });

  it('every bridge log key has zh and en text', () => {
    // setLang tags <html lang>; give the node test a stand-in document.
    const g = globalThis as { document?: { documentElement: { lang?: string } } };
    g.document ??= { documentElement: {} };
    for (const lang of ['zh', 'en'] as const) {
      setLang(lang);
      for (const k of ['log.bridgeDestroyed', 'log.bridgeRepairStarted', 'log.bridgeRepaired']) expect(t(k)).not.toBe(k);
    }
  });
});

describe('fords and pontoons', () => {
  it('fords and pontoons are not bridge sites: HE on them changes nothing', () => {
    const w = A.world;
    const v = bridgeView(w).version;
    for (const r of w.map.rivers) for (const f of r.fords) noteBridgeHit(w, { x: f.x, z: f.z }, 1e6);
    expect(bridgeView(w).version).toBe(v);
  });
});

describe('mirror replay', () => {
  it('the main-thread mirror cuts and restores the same cells and nav as the worker', () => {
    const cur = newCursor();
    applySnapshot(B, makeSnapshot(A, cur, 0), 0);
    const original = terrainCopy(B.world);
    const [bF] = grids(B.world);
    const [aF] = grids(A.world);
    destroy(A.world, 0);
    applySnapshot(B, makeSnapshot(A, cur, 0), 0);
    expect(sameTerrain(terrainCopy(B.world), terrainCopy(A.world))).toEqual([-1, -1, -1]);
    expect(diffAt(bF.cost, aF.cost)).toBe(-1);
    expect(bridgeView(B.world).cutVersion).toBeGreaterThan(0);
    onBridgeRepaired(A.world, 0);
    applySnapshot(B, makeSnapshot(A, cur, 0), 0);
    expect(sameTerrain(terrainCopy(B.world), original)).toEqual([-1, -1, -1]);
    expect(diffAt(bF.cost, aF.cost)).toBe(-1);
  });
});
