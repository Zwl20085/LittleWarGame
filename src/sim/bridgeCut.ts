import { BRIDGE_STATE, bridgesBlockMovement, isDown, ledger, type Ledger } from './bridgeLedger';
import type { BridgeSite } from './bridgeSites';
import { DEMOLITION } from './engineerTable';
import { addSuppression, applyDamage } from './damage';
import { moveTo, stop } from './movement';
import { haltTrainsAt } from './rail';
import { arcOf, widthAtS } from './riverProfile';
import { Ground } from './terrain';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * What a destroyed bridge does to the map (5.0 bridges, step 2). A fixed road bridge is a
 * causeway the river carving left uncut (Terrain.carveRivers skips road cells and cells within
 * 9 m of a road); destroying it carves that corridor like the rest of the channel (deep water)
 * and refreshes navigation in that box only, as an engineer pontoon does in reverse. The cells
 * it changed are kept, so a repair puts back exactly what was there. A rail bridge has no cells
 * (rails are a data layer): it breaks its line instead (rail.ts).
 *
 * On the worker a destruction also throws the units on the span to the nearer bank (with the
 * suppression and damage of a collapsing work, structures.ts), re-plans every route that ran
 * over it and halts the trains heading for it. The main-thread mirror only replays the terrain
 * (syncCuts), its units come from the snapshot.
 */

export const BRIDGE_CUT = {
  /** Half width of the carved corridor across the road (m): the 9 m uncarved band plus a cell. */
  corridorHalfM: 13,
  /** Depth of the carved channel bed below the water surface (m; the carving's deep water). */
  bedDepthM: 4.5,
  /** Thrown-off units land this far beyond the span end, at the nearest open cell (m). */
  bankPushM: 4,
  pushSearchM: 40,
  /** Extra margin around the span for the route check (m). */
  routePadM: 4,
  /** A bridge node of the road graph this close to a site is the site's node (m). */
  roadNodeM: 30,
  /** Units whose route ran over a fallen span plan again at this many per tick (bridgeTick). */
  replansPerTick: 4,
} as const;

interface CellSave {
  readonly idx: Int32Array;
  readonly ground: Uint8Array;
  readonly height: Float32Array;
  readonly surf: Float32Array;
  readonly box: readonly [V2, V2];
}

/** Wreck clearing left at site `i` (s of one engineer's work) and its 0..255 view. */
export function setWreck(l: Ledger, i: number, seconds: number): void {
  l.wreckS[i] = Math.max(0, seconds);
  l.wreck[i] = Math.min(DEMOLITION.scale, Math.ceil((l.wreckS[i] / DEMOLITION.wreckSeconds) * DEMOLITION.scale));
}

const saves = new WeakMap<World, Map<number, CellSave>>();

function frame(s: BridgeSite): { c: number; sn: number } {
  return { c: Math.cos(s.angle), sn: Math.sin(s.angle) };
}

/** Distance from (x, z) into the nearest river channel (<= 0 inside). */
function channelDepth(world: World, x: number, z: number, near: V2, r: number): number {
  let best = Infinity;
  for (const river of world.map.rivers) {
    const pts = river.points;
    // 6.0: the channel's own width where the point is (a river varies along its length, riverProfile.ts).
    const arc = river.profile ? arcOf(pts) : null;
    for (let k = 1; k < pts.length; k++) {
      const a = pts[k - 1];
      const b = pts[k];
      if (Math.min(a.x, b.x) > near.x + r || Math.max(a.x, b.x) < near.x - r || Math.min(a.z, b.z) > near.z + r || Math.max(a.z, b.z) < near.z - r) continue;
      const vx = b.x - a.x;
      const vz = b.z - a.z;
      const l2 = vx * vx + vz * vz;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * vx + (z - a.z) * vz) / l2)) : 0;
      const width = arc ? widthAtS(river, arc[k - 1] + (arc[k] - arc[k - 1]) * t) : river.width;
      best = Math.min(best, Math.hypot(a.x + vx * t - x, a.z + vz * t - z) - width / 2);
    }
  }
  return best;
}

/** Cells of the road corridor over the channel, and the water surface to use there. */
function corridorCells(world: World, s: BridgeSite): { cells: number[]; surf: number } {
  const t = world.terrain;
  const { c, sn } = frame(s);
  const r = Math.hypot(s.length / 2, BRIDGE_CUT.corridorHalfM) + t.cell;
  const i0 = Math.max(0, Math.floor((s.x - r) / t.cell));
  const i1 = Math.min(t.nx - 1, Math.ceil((s.x + r) / t.cell));
  const j0 = Math.max(0, Math.floor((s.z - r) / t.cell));
  const j1 = Math.min(t.nz - 1, Math.ceil((s.z + r) / t.cell));
  const cells: number[] = [];
  let surf = NaN;
  const near = { x: s.x, z: s.z };
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const x = i * t.cell;
      const z = j * t.cell;
      const dx = x - s.x;
      const dz = z - s.z;
      if (Math.abs(dx * c + dz * sn) > s.length / 2 || Math.abs(-dx * sn + dz * c) > BRIDGE_CUT.corridorHalfM) continue;
      if (channelDepth(world, x, z, near, r + 60) > 0) continue;
      const k = j * t.nx + i;
      if (Number.isNaN(surf) && !Number.isNaN(t.waterSurface[k])) surf = t.waterSurface[k];
      cells.push(k);
    }
  }
  return { cells, surf: Number.isNaN(surf) ? s.deckY - 2.9 : surf };
}

function setRoadNode(world: World, s: BridgeSite, blocked: boolean): void {
  const net = world.transport?.roads;
  if (!net) return;
  let best = -1;
  let bd: number = BRIDGE_CUT.roadNodeM;
  for (const n of net.nodes) {
    if (n.kind !== 'bridge') continue;
    const d = Math.hypot(n.pos.x - s.x, n.pos.z - s.z);
    if (d < bd) { bd = d; best = n.id; }
  }
  if (best >= 0) net.setBlocked(best, blocked);
}

/** Carve site `i`'s crossing (road) and mark it cut; navigation refreshes in its box. */
export function cutCrossing(world: World, i: number): void {
  const l = ledger(world);
  if (l.cut[i]) return;
  const s = l.sites[i];
  l.cut[i] = 1;
  l.cutVersion++;
  if (s.kind !== 'road') return;
  const t = world.terrain;
  const { cells, surf } = corridorCells(world, s);
  const save: CellSave = {
    idx: Int32Array.from(cells), ground: new Uint8Array(cells.length), height: new Float32Array(cells.length), surf: new Float32Array(cells.length),
    box: boxOf(t, cells, s),
  };
  if (t.visualHeights === t.heights) t.visualHeights = t.heights.slice();
  cells.forEach((k, n) => {
    save.ground[n] = t.ground[k];
    save.height[n] = t.heights[k];
    save.surf[n] = t.waterSurface[k];
    t.ground[k] = Ground.Water;
    t.heights[k] = Math.min(t.heights[k], surf - BRIDGE_CUT.bedDepthM);
    t.waterSurface[k] = surf;
  });
  if (cells.length > 0) t.surfaceRev++;
  let m = saves.get(world);
  if (!m) saves.set(world, (m = new Map()));
  m.set(i, save);
  setRoadNode(world, s, true);
  world.onTerrainChanged?.(save.box[0], save.box[1]);
}

/** Put site `i`'s crossing back exactly as it was before the cut. */
export function restoreCrossing(world: World, i: number): void {
  const l = ledger(world);
  if (!l.cut[i]) return;
  l.cut[i] = 0;
  l.cutVersion++;
  const save = saves.get(world)?.get(i);
  if (!save) return;
  const t = world.terrain;
  save.idx.forEach((k, n) => {
    t.ground[k] = save.ground[n];
    t.heights[k] = save.height[n];
    t.waterSurface[k] = save.surf[n];
  });
  if (save.idx.length > 0) t.surfaceRev++;
  saves.get(world)!.delete(i);
  setRoadNode(world, l.sites[i], false);
  world.onTerrainChanged?.(save.box[0], save.box[1]);
}

function boxOf(t: World['terrain'], cells: readonly number[], s: BridgeSite): [V2, V2] {
  if (!cells.length) return [{ x: s.x, z: s.z }, { x: s.x, z: s.z }];
  let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
  for (const k of cells) {
    const x = (k % t.nx) * t.cell;
    const z = Math.floor(k / t.nx) * t.cell;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z);
  }
  return [{ x: x0, z: z0 }, { x: x1, z: z1 }];
}

/** Make this world's terrain match the ledger (mirror after a snapshot, worker after a load). */
export function syncCuts(world: World): void {
  const l = ledger(world);
  const on = bridgesBlockMovement(world);
  for (let i = 0; i < l.sites.length; i++) {
    const want = on && isDown(l.state[i]);
    if (want && !l.cut[i]) cutCrossing(world, i);
    else if (!want && l.cut[i]) restoreCrossing(world, i);
  }
}

// --- worker: what the falling span does --------------------------------------------------

/** Span rectangle in its own frame (x along the bridge), padded for the route check. */
interface SpanBox { readonly x: number; readonly z: number; readonly c: number; readonly sn: number; readonly hx: number; readonly hz: number }

function spanBox(s: BridgeSite, pad: number): SpanBox {
  const { c, sn } = frame(s);
  return { x: s.x, z: s.z, c, sn, hx: s.length / 2 + pad, hz: BRIDGE_CUT.corridorHalfM + pad };
}

/** Segment (ax,az)-(bx,bz), in the span's frame, against its rectangle (Liang-Barsky clip). */
function clipsBox(b: SpanBox, ax: number, az: number, bx: number, bz: number): boolean {
  // Both ends beyond the same side: no crossing (most legs of most routes).
  if ((ax > b.hx && bx > b.hx) || (ax < -b.hx && bx < -b.hx) || (az > b.hz && bz > b.hz) || (az < -b.hz && bz < -b.hz)) return false;
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dz = bz - az;
  const clip = (pp: number, qq: number): boolean => {
    if (pp === 0) return qq >= 0;
    const r = qq / pp;
    if (pp < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
    return true;
  };
  return clip(-dx, ax + b.hx) && clip(dx, b.hx - ax) && clip(-dz, az + b.hz) && clip(dz, b.hz - az) && t0 <= t1;
}

/** Index of the first remaining waypoint whose leg runs over the span (within `routePadM`), or -1. */
function spanLeg(u: Unit, b: SpanBox): number {
  let ax = (u.pos.x - b.x) * b.c + (u.pos.z - b.z) * b.sn;
  let az = -(u.pos.x - b.x) * b.sn + (u.pos.z - b.z) * b.c;
  for (let k = u.pathIdx; k < u.path.length; k++) {
    const q = u.path[k];
    const bx = (q.x - b.x) * b.c + (q.z - b.z) * b.sn;
    const bz = -(q.x - b.x) * b.sn + (q.z - b.z) * b.c;
    if (clipsBox(b, ax, az, bx, bz)) return k;
    ax = bx;
    az = bz;
  }
  return -1;
}

/** The unit's remaining route runs over the span of `s`. */
export function routeUsesSpan(u: Unit, s: BridgeSite): boolean {
  return spanLeg(u, spanBox(s, BRIDGE_CUT.routePadM)) >= 0;
}

/** Units waiting to plan their route again (unit id, destination), per world, in order. */
const replans = new WeakMap<World, { id: number; dest: V2 }[]>();

function queueReplan(world: World, u: Unit, dest: V2): void {
  let q = replans.get(world);
  if (!q) replans.set(world, (q = []));
  q.push({ id: u.id, dest: { x: dest.x, z: dest.z } });
}

/**
 * Per tick (sim.ts): up to `replansPerTick` queued units plan their route again. Re-planning every
 * route over a fallen span in the tick of the fall stalled that tick for hundreds of ms in a big
 * war (one long search each); meanwhile the units walk on to their last waypoint short of the river.
 */
export function bridgeTick(world: World): void {
  const q = replans.get(world);
  if (!q || q.length === 0) return;
  for (const { id, dest } of q.splice(0, BRIDGE_CUT.replansPerTick)) {
    const u = world.unitAlive(id);
    if (u && u.hp > 0 && !u.rail) moveTo(world, u, u.dest ?? dest, true);
  }
}

/** A route over the fallen span is cut short before it and queued for a new plan (bridgeTick). */
function cutRoute(world: World, u: Unit, k: number): void {
  const dest = u.dest!;
  if (k <= u.pathIdx) {
    u.path = [];
    u.pathIdx = 0;
  } else u.path.length = k;
  u.pathPartial = false;
  queueReplan(world, u, dest);
}

/** A unit standing on the carved channel: to the nearer bank, suppressed and hurt. */
function throwOff(world: World, l: Ledger, s: BridgeSite, u: Unit, attacker: number): void {
  const { c, sn } = frame(s);
  const along = (u.pos.x - s.x) * c + (u.pos.z - s.z) * sn;
  const k = (along >= 0 ? 1 : -1) * (s.length / 2 + BRIDGE_CUT.bankPushM);
  const target = { x: s.x + c * k, z: s.z + sn * k };
  const nav = world.navFor(u);
  const q = nav.nearestPassable(target, BRIDGE_CUT.pushSearchM) ?? nav.nearestPassable(u.pos, 2 * BRIDGE_CUT.pushSearchM) ?? target;
  u.pos.x = q.x; u.pos.z = q.z;
  u.prev.x = q.x; u.prev.z = q.z;
  u.y = world.terrain.heightAt(q.x, q.z);
  u.terrainMulAt = -1;
  const dest = u.dest;
  stop(u);
  l.pushed++;
  const gr = world.data.rules.construction.defensive.garrison;
  addSuppression(world, u, gr.collapse_suppression);
  applyDamage(world, u, u.def.maxHp * gr.collapse_damage_ratio, attacker, 'collapse');
  if (u.hp <= 0) l.killed++;
  else if (dest) {
    u.dest = { ...dest };
    queueReplan(world, u, dest);
  }
}

/** Worker: site `i` just fell. Cut the crossing, clear the span, re-plan routes, halt trains. */
export function onBridgeDestroyed(world: World, i: number, attacker: number): void {
  const l = ledger(world);
  l.destroyedAt[i] = world.time;
  l.destroyedCount++;
  // 6.0: the fallen span lies in the river; engineers clear it before the rebuild (bridgeRepair.creditRepair).
  setWreck(l, i, DEMOLITION.wreckSeconds);
  l.charge[i] = 0;
  l.chargeOwner[i] = -1;
  const s0 = l.sites[i];
  for (const f of world.factions) if (f.alive) world.note(f.id, 'log.bridgeDestroyed', { x: Math.round(s0.x), z: Math.round(s0.z) }, 'warn');
  if (!bridgesBlockMovement(world)) return;
  const s = l.sites[i];
  if (s.kind === 'rail') {
    cutCrossing(world, i);
    haltTrainsAt(world, s.line, { x: s.x, z: s.z }, s.length / 2);
    // (a railway gun on the span goes down with it)
    for (const u of world.aliveUnits) if (u.railGun?.line === s.line && u.hp > 0 && u.setup === 'packed' && dist(u.pos, s) <= s.length / 2) {
      u.y = world.terrain.heightAt(u.pos.x, u.pos.z);
      applyDamage(world, u, u.hp, attacker, 'collapse');
    }
    return;
  }
  cutCrossing(world, i);
  const t = world.terrain;
  const reach = Math.hypot(s.length / 2, BRIDGE_CUT.corridorHalfM) + t.cell;
  const units = world.aliveUnits;
  const box = spanBox(s, BRIDGE_CUT.routePadM);
  for (let n = 0; n < units.length; n++) {
    const u = units[n];
    if (u.hp <= 0 || u.rail?.stage === 'aboard') continue;
    const near = Math.abs(u.pos.x - s.x) <= reach && Math.abs(u.pos.z - s.z) <= reach;
    if (near && t.groundAt(u.pos.x, u.pos.z) === Ground.Water) throwOff(world, l, s, u, attacker);
    else if (u.dest && u.path.length > u.pathIdx) {
      const k = spanLeg(u, box);
      if (k >= 0) cutRoute(world, u, k);
    }
  }
}

/** Worker: repair of site `i` finished. The crossing is back, undamaged. */
export function onBridgeRepaired(world: World, i: number): void {
  const l = ledger(world);
  l.damage[i] = 0;
  l.state[i] = BRIDGE_STATE.intact;
  l.wear[i] = 0;
  l.repair[i] = 0;
  setWreck(l, i, 0);
  l.blown[i] = 0;
  l.version++;
  l.repairedCount++;
  restoreCrossing(world, i);
}
