import { beforeAll, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch, step, type Match } from '../src/sim/sim';
import { bridgeSites, type BridgeSite } from '../src/sim/bridgeSites';
import { noteBridgeHit } from '../src/sim/bridgeDamage';
import { onBridgeRepaired } from '../src/sim/bridgeCut';
import { moveTo } from '../src/sim/movement';
import { NavGrid } from '../src/sim/nav';
import { ROUTE_QUEUE, queuedRoutes, serviceRoutes } from '../src/sim/routeQueue';
import { Ground } from '../src/sim/terrain';
import { paintRoad } from '../src/sim/transportjobs';
import type { Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * Route-recompute cap (routeQueue.ts): after a terrain change, units whose shared flow field went
 * stale wait in a FIFO queue served a fixed amount of search per tick.
 */
const cfg = { mapId: 'generated' as const, factions: 4, infoMode: 'open' as const, seed: 7, difficulty: 'normal' as const, playerSlot: 0, spectate: true };
let A: Match;
let B: Match;
beforeAll(() => {
  A = createMatch(loadGameData(), cfg);
  B = createMatch(loadGameData(), cfg);
}, 60000);

const at = (s: BridgeSite, along: number, across = 0): V2 => ({
  x: s.x + Math.cos(s.angle) * along - Math.sin(s.angle) * across,
  z: s.z + Math.sin(s.angle) * along + Math.cos(s.angle) * across,
});

/** Infantry on the near bank of bridge 0 ordered across it (their routes use its shared fields). */
function crossers(w: World, n: number): Unit[] {
  const s = bridgeSites(w.terrain)[0];
  const out: Unit[] = [];
  for (let k = 0; k < n; k++) {
    const u = w.spawnUnit(0, 'infantry', at(s, -s.length / 2 - 150 - 12 * (k % 4), 30 * (Math.floor(k / 4) - 1)));
    moveTo(w, u, at(s, s.length / 2 + 400 + 140 * (k % 3), 160 * ((k % 5) - 2)), true);
    out.push(u);
  }
  return out;
}

const destroy0 = (w: World): void => {
  const s = bridgeSites(w.terrain)[0];
  noteBridgeHit(w, { x: s.x, z: s.z }, s.maxHp);
};

/** Ask every unit for its route again (what their AI does); stale ones join the queue. */
const replan = (w: World, us: readonly Unit[]): void => { for (const u of us) moveTo(w, u, u.dest!, true); };

describe('route queue', () => {
  it('with no terrain change nothing is queued and no field goes stale', () => {
    const w = B.world;
    for (let i = 0; i < 20 * 20; i++) {
      step(B);
      w.fx.length = 0;
      expect(queuedRoutes(w).length).toBe(0);
    }
    const grids = [...(w as unknown as { navCache: Map<number, NavGrid> }).navCache.values()];
    for (const g of grids) for (const f of (g as unknown as { fields: Map<number, { stale: boolean }> }).fields.values()) expect(f.stale).toBe(false);
  }, 120000);

  it('after a bridge falls: no search in the tick of the change, then FIFO within the budget per tick and the stated bound', () => {
    const w = A.world;
    const us = crossers(w, 12);
    destroy0(w);
    replan(w, us);
    const queued = [...queuedRoutes(w)];
    expect(queued.length).toBeGreaterThan(0);
    // Stale fields behind the waiting units, and the worst-case bound of routeQueue.ts.
    const n = w.nav(false, 35).nx * w.nav(false, 35).nz;
    const staleFields = new Set(queued.map((id) => {
      const u = w.unitAlive(id)!;
      return `${w.navFor(u).cls.vehicle}:${Math.round(u.dest!.x / 128)}:${Math.round(u.dest!.z / 128)}`;
    }));
    const bound = Math.ceil((1.25 * n * staleFields.size) / ROUTE_QUEUE.searchPerTick) + 2;
    // The tick of the change spends no search (its service is skipped).
    const x00 = NavGrid.expanded;
    serviceRoutes(w);
    expect(NavGrid.expanded).toBe(x00);
    expect(queuedRoutes(w)).toEqual(queued);
    let ticks = 1;
    const served: number[] = [];
    while (queuedRoutes(w).length > 0) {
      const before = new Set(queuedRoutes(w));
      const x0 = NavGrid.expanded;
      serviceRoutes(w);
      // Budget: the pops of one tick stay within the budget plus one distance bucket.
      expect(NavGrid.expanded - x0).toBeLessThanOrEqual(ROUTE_QUEUE.searchPerTick + 4096);
      for (const id of before) if (!queuedRoutes(w).includes(id)) served.push(id);
      ticks++;
      expect(ticks).toBeLessThanOrEqual(bound);
    }
    expect(ticks).toBeGreaterThan(1); // the budget really spread the work
    // Strict FIFO: served in the order they asked.
    expect(served).toEqual(queued.filter((id) => served.includes(id)));
    for (const u of us) expect(u.path.length).toBeGreaterThan(0);
    onBridgeRepaired(w, 0);
  }, 120000);

  it('the same inputs give the same queue and the same service order', () => {
    // A and B run the same script from fresh copies of the same match.
    const runs = [createMatch(loadGameData(), cfg), createMatch(loadGameData(), cfg)].map((m) => {
      const w = m.world;
      const us = crossers(w, 10);
      destroy0(w);
      replan(w, us);
      const trace: string[] = [];
      for (let t = 0; t < 30 && queuedRoutes(w).length > 0; t++) {
        serviceRoutes(w);
        trace.push(queuedRoutes(w).join(','));
      }
      return trace.join('|') + '#' + us.map((u) => u.path.map((p) => `${p.x.toFixed(2)},${p.z.toFixed(2)}`).join(';')).join('/');
    });
    expect(runs[1]).toBe(runs[0]);
  }, 180000);

  it('a unit waiting with a stale route never walks into the cut crossing', () => {
    const m = createMatch(loadGameData(), cfg);
    const w = m.world;
    const s = bridgeSites(w.terrain)[0];
    const us = crossers(w, 8);
    for (const u of us) u.manual = { type: 'move', dest: { ...u.dest! }, arrivedAt: null, hold: false }; // (by hand: a battle group would march them off to its own place, groups/groupExec.ts)
    // Walk them up to the bridge first, then drop it under their noses.
    for (let i = 0; i < (20 * 25) / (w.data.moveScale ?? 1); i++) { step(m); w.fx.length = 0; } // 25 s of march at scale 1
    destroy0(w);
    let waited = 0;
    for (let i = 0; i < 20 * 40; i++) {
      step(m);
      w.fx.length = 0;
      if (us.some((u) => queuedRoutes(w).includes(u.id))) waited++;
      for (const u of us) {
        if (u.hp <= 0) continue;
        expect(w.terrain.groundAt(u.pos.x, u.pos.z) === Ground.Water && !w.navFor(u).walkableXZ(u.pos.x, u.pos.z)).toBe(false);
        const c = Math.cos(s.angle), sn = Math.sin(s.angle);
        const along = (u.pos.x - s.x) * c + (u.pos.z - s.z) * sn;
        const across = -(u.pos.x - s.x) * sn + (u.pos.z - s.z) * c;
        // Nobody is on the fallen span.
        expect(Math.abs(along) < s.length / 2 - 8 && Math.abs(across) < 4).toBe(false);
      }
    }
    expect(waited).toBeGreaterThan(0); // some of them really waited with a stale route
  }, 240000);

  it('a vehicle whose own-grid fallback field is stale is queued on that grid and gets its own-grid route', () => {
    const m = createMatch(loadGameData(), cfg);
    const w = m.world;
    const tank = w.spawnUnit(0, 'light_tank', w.hqPos(0));
    const own = w.navFor(tank);
    const shared = w.nav(true, 15);
    expect(own).not.toBe(shared);
    // A goal the light tank can reach that the shared (heaviest-vehicle) grid cannot stand on.
    const home = own.regionAt(own.nearestPassable(tank.pos, 40)!);
    const sharedHome = shared.regionFrom(tank.pos);
    // A goal on the light tank's ground that the shared grid only knows as a cut-off pocket.
    let goal: V2 | null = null;
    for (let j = 0; j < own.nz && !goal; j += 2) for (let i = 0; i < own.nx; i += 2) {
      const p = { x: i * own.cell, z: j * own.cell };
      const d = Math.hypot(p.x - tank.pos.x, p.z - tank.pos.z);
      if (d < 300 || !own.passable(p) || own.regionAt(p) !== home || own.regionCells(home) < 400) continue;
      if (!shared.passable(p) || shared.regionAt(p) === sharedHome) continue;
      goal = p;
      break;
    }
    expect(goal).not.toBeNull();
    moveTo(w, tank, goal!, true);
    expect(tank.pathFailed).toBe(false);
    const first = tank.path[tank.path.length - 1];
    // A road painted at the goal makes the fields that reached it stale.
    paintRoad(w, { x: goal!.x - 30, z: goal!.z }, { x: goal!.x + 30, z: goal!.z }, 4);
    w.onTerrainChanged?.({ x: goal!.x - 30, z: goal!.z - 8 }, { x: goal!.x + 30, z: goal!.z + 8 });
    tank.path = [];
    moveTo(w, tank, goal!, true);
    expect(queuedRoutes(w)).toContain(tank.id);
    let ticks = 0;
    while (queuedRoutes(w).includes(tank.id) && ticks < 20) { serviceRoutes(w); ticks++; }
    expect(queuedRoutes(w)).not.toContain(tank.id);
    expect(tank.pathFailed).toBe(false);
    expect(tank.path.length).toBeGreaterThan(0);
    const end = tank.path[tank.path.length - 1];
    expect(Math.hypot(end.x - first.x, end.z - first.z)).toBeLessThan(40);
  }, 120000);

  it('a stale field stops being stale once searched as far again, and later requests are not queued', () => {
    const m = createMatch(loadGameData(), cfg);
    const w = m.world;
    const g = w.nav(false, 35);
    const goal = w.hqPos(1);
    // (the ground nearest to it that men can stand on: 30 % of the way lies in a river since 6.0)
    const toward = (f: number): V2 => g.nearestPassable({ x: goal.x + (w.hqPos(0).x - goal.x) * f, z: goal.z + (w.hqPos(0).z - goal.z) * f }, 80)!;
    expect(g.pathByField(toward(0.2), goal).ok).toBe(true); // searched lazily to about 20 % of the way
    const field = g.flowField(goal)!;
    expect(field.complete).toBe(false);
    const a = { x: goal.x + 20, z: goal.z + 60 };
    paintRoad(w, a, { x: a.x + 60, z: a.z }, 4);
    w.onTerrainChanged?.({ x: a.x - 8, z: a.z - 8 }, { x: a.x + 68, z: a.z + 8 });
    expect(field.stale).toBe(true);
    // Not yet searched again: a request beyond the old search waits.
    expect(g.pathByField(toward(0.3), goal, 4000, true)).toEqual({ ok: false, reason: 'STALE' });
    // Searched again past where it had been (a direct request, as the AI analysis makes).
    expect(g.pathByField(toward(0.3), goal).ok).toBe(true);
    expect(field.stale).toBe(false);
    expect(field.complete).toBe(false);
    // Later requests beyond the frontier are searched on the spot, as for any field.
    expect(g.pathByField(toward(0.45), goal, 4000, true).ok).toBe(true);
  }, 120000);
});
