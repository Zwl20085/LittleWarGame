import { DEG, angleDiff, clamp, dist, headingTo, segDist, type V2 } from '../vec';
import type { Unit } from '../types';
import type { World } from '../world';
import { SEA } from './coast';
import { DIVE, type Course, forbidden, harbourOf, hullGap, isSubmarine, specOf } from './ships';

/**
 * WHERE A SHIP CAN SAIL AND HOW IT GETS THERE. A 16 m grid of the navigable water (`SeaDef.open`) with the room round every cell; ways are
 * found on it, cut straight where the water allows and sailed with the ship's own turning circle and way. Nothing on land uses this,
 * and ships use nothing of nav.ts / movement.ts.
 */
export const SEA_NAV = {
  cellM: 16,
  /** A way keeps to water with this much room where it can (m); every metre less costs. */
  roomM: 72,
  /** A cell under the fire of a hostile battery or warship costs this many times as much. */
  dangerCost: 7,
  /** They keep to the starboard side of their way by this much (m). */
  starboardM: 14,
  /** Hulls keep this much water between them (m), and are worked apart at no more than this speed (m/s), faster once they touch; a ship aground is towed off at this one. */
  hullM: 7, fendMps: 3, shoveMps: 20, tugMps: 1.5,
  /**
   * A ship is heavy: she gathers way and loses it slowly (ShipSpec.accel; brakes harder by `brake`), turns only while she makes way, on a circle that follows from
   * her speed and rate of turn in units.csv (at no speed it is this share of that), and her rudder takes a second to every so many metres of her length to swing her or to stop it.
   */
  brake: 1.6, slowTurn: 0.3, rudderM: 25,
  /** So far ahead she sees that she will be on another ship or on a shoal (s, in so many steps; no step is longer than two hulls that near each other make `meetM` in), and by how little water she passes a hull (m). */
  meetS: 25, meetSteps: 12, meetM: 60, passM: 14,
  /** Creeping she comes up to a ship that lies still until she would touch it this soon (s). */
  creepS: 8,
  /** Her way is laid round the guns of a home port; on it she may come so far within that line (m). */
  edgeM: 40,
  /** Of two that will meet the larger, or the older of two alike, holds on till this share of that time is left; then she gives way as well. */
  holdOn: 0.5,
  /** What she then thinks of: her way at these shares of her speed, courses (rad off it; + to starboard), or going astern. A radian off costs so many seconds, a step slower, astern (less when she does already), running on with her goal inside her turning circle where there is no room to. */
  paces: [1, 0.5, 0.2] as readonly number[], courses: [0.3, -0.3, 0.6, -0.6, 1, -1, 1.5, -1.5] as readonly number[], offS: 5, slowS: 3, asternS: 11, stillS: 5, runsS: 14, astern: 0.3,
  arriveM: 20, turnM: 5, backM: 350,
  /** Where another ship lies at her goal she has arrived this far from touching it (m). */
  besideM: 40,
  /** Water with less room than this (m) is a channel; there she makes no more than this share of her speed. */
  narrowM: 40, channelPace: 0.35,
  /** What she does about shoals and other ships she thinks over so often (s), and she stays with it unless something is so many seconds better. */
  thinkS: 0.5, stayS: 4,
  stuckS: 25, checkS: 6,
} as const;

export interface SeaGrid { readonly nx: number; readonly nz: number; readonly room: Float32Array; readonly comp: Int16Array }
const grids = new WeakMap<object, SeaGrid>();

export function seaGrid(world: World): SeaGrid | null {
  const sea = world.map.sea;
  if (!sea) return null;
  const had = grids.get(sea);
  if (had) return had;
  const cell = SEA_NAV.cellM;
  const nx = Math.floor(world.terrain.width / cell);
  const nz = Math.floor(world.terrain.depth / cell);
  const fine = world.terrain.nx;
  const room = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    let ok = 1;
    for (let b = 0; b < 4 && ok; b++) for (let a = 0; a < 4; a++) if (!sea.open[(j * 4 + b) * fine + i * 4 + a]) { ok = 0; break; }
    room[j * nx + i] = ok ? 1e6 : 0;
  }
  const at = (i: number, j: number): number => (i < 0 || j < 0 || i >= nx || j >= nz ? 0 : room[j * nx + i]);
  const D = cell * Math.SQRT2;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) if (room[j * nx + i] > 0) room[j * nx + i] = Math.min(room[j * nx + i], at(i - 1, j) + cell, at(i, j - 1) + cell, at(i - 1, j - 1) + D, at(i + 1, j - 1) + D);
  for (let j = nz - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) if (room[j * nx + i] > 0) room[j * nx + i] = Math.min(room[j * nx + i], at(i + 1, j) + cell, at(i, j + 1) + cell, at(i + 1, j + 1) + D, at(i - 1, j + 1) + D);
  const comp = new Int16Array(nx * nz).fill(-1);
  let n = 0;
  for (let s = 0; s < comp.length; s++) {
    if (comp[s] >= 0 || room[s] <= 0) continue;
    const q = [s];
    comp[s] = n;
    while (q.length) {
      const k = q.pop()!;
      const i = k % nx;
      for (const [o, ok] of [[1, i < nx - 1], [-1, i > 0], [nx, true], [-nx, true]] as const) {
        const m = k + o;
        if (ok && m >= 0 && m < comp.length && comp[m] < 0 && room[m] > 0) { comp[m] = n; q.push(m); }
      }
    }
    n++;
  }
  const g = { nx, nz, room, comp };
  grids.set(sea, g);
  return g;
}

const cellAt = (g: SeaGrid, p: V2): number => clamp(Math.floor(p.z / SEA_NAV.cellM), 0, g.nz - 1) * g.nx + clamp(Math.floor(p.x / SEA_NAV.cellM), 0, g.nx - 1);
const mid = (g: SeaGrid, k: number): V2 => ({ x: ((k % g.nx) + 0.5) * SEA_NAV.cellM, z: (Math.floor(k / g.nx) + 0.5) * SEA_NAV.cellM });
/** Room (m) for a ship at `p`; 0: no ship can be there. */
export const seaRoom = (g: SeaGrid, p: V2): number => (p.x < 0 || p.z < 0 || p.x >= g.nx * SEA_NAV.cellM || p.z >= g.nz * SEA_NAV.cellM ? 0 : g.room[cellAt(g, p)]);

/** Can a ship sail from the water at `a` to that at `b` at all? */
export function sameSea(world: World, a: V2, b: V2): boolean {
  const g = seaGrid(world);
  const s = g && nearestWater(world, a, 200);
  const e = g && nearestWater(world, b, 400);
  return !!g && !!s && !!e && g.comp[cellAt(g, s)] === g.comp[cellAt(g, e)];
}

/** About how far it is by sea from `a` to `b` (m): round the land, the shorter way. */
export function seaMiles(world: World, a: V2, b: V2): number {
  const l = world.map.sea!.land;
  const w = l.x1 - l.x0;
  const h = l.z1 - l.z0;
  // (where a point lies along the coast, from the corner x0 z0 on)
  const along = (p: V2): number => {
    const x = clamp(p.x - l.x0, 0, w);
    const z = clamp(p.z - l.z0, 0, h);
    const off = [p.z - l.z0, l.x1 - p.x, l.z1 - p.z, p.x - l.x0];
    const side = off.indexOf(Math.min(...off));
    return side === 0 ? x : side === 1 ? w + z : side === 2 ? w + h + (w - x) : 2 * w + h + (h - z);
  };
  const d = Math.abs(along(a) - along(b));
  return Math.max(dist(a, b), Math.min(d, 2 * (w + h) - d));
}

/** The navigable water nearest `p` with `roomM` round it, within `r` (m); null: none. */
export function nearestWater(world: World, p: V2, r: number, roomM = 1, ok?: (q: V2) => boolean): V2 | null {
  const g = seaGrid(world);
  if (!g) return null;
  if (seaRoom(g, p) >= roomM && (!ok || ok(p))) return { x: p.x, z: p.z };
  const c = SEA_NAV.cellM;
  const n = Math.ceil(r / c);
  const i0 = Math.floor(p.x / c);
  const j0 = Math.floor(p.z / c);
  let best: V2 | null = null;
  let bd = r;
  for (let j = Math.max(0, j0 - n); j <= Math.min(g.nz - 1, j0 + n); j++) for (let i = Math.max(0, i0 - n); i <= Math.min(g.nx - 1, i0 + n); i++) {
    const k = j * g.nx + i;
    if (g.room[k] < roomM) continue;
    const q = mid(g, k);
    const d = dist(q, p);
    if (d < bd && (!ok || ok(q))) { bd = d; best = q; }
  }
  return best;
}

/** Is the straight way a - b in water with `roomM` round it? */
export function clearWater(g: SeaGrid, a: V2, b: V2, roomM: number): boolean {
  const n = Math.max(1, Math.ceil(dist(a, b) / (SEA_NAV.cellM / 2)));
  for (let k = 0; k <= n; k++) if (seaRoom(g, { x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n }) < roomM) return false;
  return true;
}

/** Circles of danger a way goes round where it can. */
export interface Danger { readonly pos: V2; readonly r: number }

let gCost = new Float32Array(0);
let from = new Int32Array(0);
let stamp = new Int32Array(0);
let round = 0;

/** The way by sea from `a` to `b` (its points, `b` or the water nearest it the last); null: there is none. */
export function seaWay(world: World, a: V2, b: V2, dangers: readonly Danger[] = []): V2[] | null {
  const g = seaGrid(world);
  if (!g) return null;
  const s = nearestWater(world, a, 200);
  const e = nearestWater(world, b, 400);
  if (!s || !e) return null;
  const sk = cellAt(g, s);
  const ek = cellAt(g, e);
  if (g.comp[sk] !== g.comp[ek]) return null;
  const n = g.nx * g.nz;
  if (gCost.length < n) { gCost = new Float32Array(n); from = new Int32Array(n); stamp = new Int32Array(n); round = 0; }
  round++;
  const cell = SEA_NAV.cellM;
  const heapK: number[] = [];
  const heapF: number[] = [];
  const push = (k: number, f: number): void => {
    let i = heapK.length;
    heapK.push(k); heapF.push(f);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapF[p] <= f) break;
      heapK[i] = heapK[p]; heapF[i] = heapF[p]; i = p;
    }
    heapK[i] = k; heapF[i] = f;
  };
  const pop = (): number => {
    const top = heapK[0];
    const k = heapK.pop()!;
    const f = heapF.pop()!;
    const m = heapK.length;
    if (m > 0) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= m) break;
        if (c + 1 < m && heapF[c + 1] < heapF[c]) c++;
        if (heapF[c] >= f) break;
        heapK[i] = heapK[c]; heapF[i] = heapF[c]; i = c;
      }
      heapK[i] = k; heapF[i] = f;
    }
    return top;
  };
  const ei = ek % g.nx;
  const ej = Math.floor(ek / g.nx);
  const h = (i: number, j: number): number => {
    const dx = Math.abs(i - ei);
    const dz = Math.abs(j - ej);
    return cell * (Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz));
  };
  const costAt = (k: number, i: number, j: number): number => {
    let c = 1 + (1.6 * Math.max(0, SEA_NAV.roomM - g.room[k])) / SEA_NAV.roomM;
    const x = (i + 0.5) * cell;
    const z = (j + 0.5) * cell;
    for (const d of dangers) if ((x - d.pos.x) ** 2 + (z - d.pos.z) ** 2 < d.r * d.r) { c *= SEA_NAV.dangerCost; break; }
    return c;
  };
  gCost[sk] = 0; from[sk] = -1; stamp[sk] = round;
  push(sk, h(sk % g.nx, Math.floor(sk / g.nx)));
  let found = false;
  const closed = new Set<number>();
  while (heapK.length) {
    const k = pop();
    if (closed.has(k)) continue;
    closed.add(k);
    if (k === ek) { found = true; break; }
    const i = k % g.nx;
    const j = Math.floor(k / g.nx);
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if (!di && !dj) continue;
      const ni = i + di;
      const nj = j + dj;
      if (ni < 0 || nj < 0 || ni >= g.nx || nj >= g.nz) continue;
      const q = nj * g.nx + ni;
      if (g.room[q] <= 0 || (di && dj && (g.room[j * g.nx + ni] <= 0 || g.room[nj * g.nx + i] <= 0))) continue;
      const c = gCost[k] + cell * (di && dj ? Math.SQRT2 : 1) * costAt(q, ni, nj);
      if (stamp[q] === round && gCost[q] <= c) continue;
      gCost[q] = c; from[q] = k; stamp[q] = round;
      push(q, c + h(ni, nj));
    }
  }
  if (!found) return null;
  const cells: number[] = [];
  for (let k = ek; k >= 0; k = from[k]) cells.push(k);
  cells.reverse();
  const pts = cells.map((k) => mid(g, k));
  pts[pts.length - 1] = e;
  // Straight legs: as far ahead as the water is as open as the way itself was, and no leg cuts through a danger the way went round.
  const inDanger = (p: V2): boolean => dangers.some((d) => dist(d.pos, p) < d.r);
  const free = (i: number, j: number): boolean => {
    let need = Infinity;
    let hot = false;
    for (let k = i; k <= j; k++) { need = Math.min(need, g.room[cells[k]]); hot ||= inDanger(pts[k]); }
    if (!clearWater(g, pts[i], pts[j], Math.min(need, SEA_NAV.roomM))) return false;
    if (hot || dangers.length === 0) return true;
    const m = Math.ceil(dist(pts[i], pts[j]) / 32);
    for (let k = 1; k < m; k++) if (inDanger({ x: pts[i].x + ((pts[j].x - pts[i].x) * k) / m, z: pts[i].z + ((pts[j].z - pts[i].z) * k) / m })) return false;
    return true;
  };
  const out: V2[] = [];
  for (let i = 0; i < pts.length - 1;) {
    let j = Math.min(pts.length - 1, i + 1);
    for (let step = 32; step >= 1; step >>= 1) while (j + step < pts.length && free(i, j + step)) j += step;
    out.push(pts[j]);
    i = j;
  }
  return out.length ? out : [e];
}

/** Before the last narrow leg of a way (a channel, a berth) a ship comes into line: she steers for a place in open water from where the channel lies straight ahead. */
function runUp(world: World, u: Unit, way: V2[], dangers: readonly Danger[]): V2[] {
  const g = seaGrid(world)!;
  for (let i = way.length - 2; i >= 0; i--) {
    const [a, b] = [way[i], way[i + 1]];
    if (clearWater(g, a, b, SEA_NAV.narrowM)) continue;
    const from = i > 0 ? way[i - 1] : u.pos;
    const line = headingTo(a, b);
    if (Math.abs(angleDiff(headingTo(from, a), line)) < 0.3) continue;
    const r = turnRadius(fullSpeed(world, u), u, fullSpeed(world, u) * SEA_NAV.channelPace);
    let best: V2 | null = null;
    let bs = Infinity;
    for (const m of [0.8, 1.1, 1.4, 1.8, 2.3]) {
      const q = { x: a.x - Math.cos(line) * r * m, z: a.z - Math.sin(line) * r * m };
      if (clearWater(g, q, a, SEA_NAV.narrowM / 2) && clearWater(g, from, q, 1) && !dangers.some((d) => dist(d.pos, a) >= d.r && dist(d.pos, from) >= d.r && Math.min(segDist(d.pos, from, q), segDist(d.pos, q, a)) < d.r)) {
        // (what she can turn in one sweep, else the place from which the turn is least)
        const v = Math.max(0, Math.abs(angleDiff(headingTo(from, q), line)) - 1.7) * 10 + Math.abs(m - 1.4);
        if (v < bs) { bs = v; best = q; }
      }
    }
    if (best) return [...way.slice(0, i), best, ...way.slice(i)];
  }
  return way;
}

/** Send ship `u` to `to` (no more than `dangers` allow); false: no way. The one place a ship's way is written. */
export function sail(world: World, u: Unit, to: V2, dangers: readonly Danger[] = []): boolean {
  const s = u.ship!;
  if (s.goal && dist(s.goal, to) < 12 && (s.pathIdx < s.path.length || dist(u.pos, s.goal) < SEA_NAV.arriveM * 1.5 || beside(world, u, s.goal))) return true;
  const way = seaWay(world, u.pos, to, dangers);
  if (!way) return false;
  s.path = [{ x: u.pos.x, z: u.pos.z }, ...runUp(world, u, way, dangers)];
  s.pathIdx = 1;
  s.goal = { x: to.x, z: to.z };
  s.stuckS = 0;
  return true;
}

export function halt(u: Unit): void {
  const s = u.ship!;
  s.path = [];
  s.pathIdx = 0;
  s.goal = null;
}

/** Is `u` where its way led? */
export const arrived = (u: Unit): boolean => u.ship!.pathIdx >= u.ship!.path.length;

/** Does `u` lie as near to `to` as she can come, because another ship lies there? */
export function beside(world: World, u: Unit, to: V2): boolean {
  const d = dist(u.pos, to);
  return world.ships.some((o) => o !== u && o.hp > 0 && Math.abs(o.speedNow) < 1 && level(u, o) && d < near(u, o) + SEA_NAV.besideM && hullGap(u, to, u.heading, o, o.pos, SEA_NAV.passM) !== null);
}

/** The most a ship makes now (m/s): less with every hit. */
export const topSpeed = (world: World, u: Unit): number => u.def.speed * (world.data.rules.proposed_defaults.tempo_move_multiplier ?? 1) * (0.55 + (0.45 * u.hp) / u.def.maxHp);

/** Is `u` at the port she was sent to (on the way there she is still at sea)? */
function inPort(world: World, u: Unit): boolean {
  const t = u.ship!.task;
  const h = t.kind === 'port' ? harbourOf(world, t.place) : null;
  return !!h && (dist(h.exit, u.pos) < DIVE.portM || dist(h.berth, u.pos) < DIVE.portM);
}

/** Do two ships swim at the same depth (a submarine goes under a hull)? */
const level = (u: Unit, o: Unit): boolean => Math.abs(u.y - o.y) < DIVE.depthM * 0.8;
/** The distance (m) of two ships that lie bow to stern. */
const near = (u: Unit, o: Unit): number => (specOf(u).lengthM + specOf(o).lengthM) / 2;

/** The most a sound ship of this kind makes (m/s). */
const fullSpeed = (world: World, u: Unit): number => u.def.speed * (world.data.rules.proposed_defaults.tempo_move_multiplier ?? 1);
/** The circle she turns on at speed `v` (m). */
const turnRadius = (full: number, u: Unit, v: number): number => (full / (u.def.hullTurnDegps * DEG)) * (SEA_NAV.slowTurn + (1 - SEA_NAV.slowTurn) * Math.min(1, Math.abs(v) / full));

/** Her speed `dt` later when she is told `want` (below 0: astern). */
function gather(u: Unit, v: number, want: number, dt: number): number {
  const a = specOf(u).accel * dt;
  const slows = Math.abs(want) < Math.abs(v) || want * v < 0;
  return v < want ? Math.min(want, v + (slows ? a * SEA_NAV.brake : a)) : Math.max(want, v - (slows ? a * SEA_NAV.brake : a));
}

/** Her swing (rad/s) `dt` later, when she is to come round by `err` at speed `v`: none without way on her. */
function swing(full: number, u: Unit, yaw: number, err: number, v: number, dt: number): number {
  const most = Math.abs(v) / turnRadius(full, u, v);
  const acc = (u.def.hullTurnDegps * DEG * SEA_NAV.rudderM) / specOf(u).lengthM;
  const want = Math.sign(err) * Math.min(most, Math.sqrt(2 * acc * Math.abs(err)) * 0.8, Math.abs(err) / dt);
  return clamp(yaw + clamp(want - yaw, -acc * dt, acc * dt), -most, most);
}

/** How far she runs on from speed `v` till she lies still (m). */
export const stopLength = (u: Unit, v: number): number => (v * v) / (2 * specOf(u).accel * SEA_NAV.brake * 0.8);
/** The speed at which she can still stop `d` metres on. */
const stopping = (u: Unit, d: number): number => Math.max(1.5, Math.sqrt(2 * specOf(u).accel * SEA_NAV.brake * 0.8 * Math.max(0, d - SEA_NAV.arriveM * 0.6)));

/** Where a ship on her way steers for: the point of it she makes for now, the bearing (her own heading while the point lies inside her turning circle: she runs on until she can fetch it), and the most she makes there. `inside`: it lies inside that circle. */
interface Helm { idx: number; bearing: number; most: number; inside: boolean }
/** The point `m` metres on from `a` to `b`, `b` at the most. */
const on = (a: V2, b: V2, m: number): V2 => { const d = dist(a, b); return d <= m ? b : { x: a.x + ((b.x - a.x) * m) / d, z: a.z + ((b.z - a.z) * m) / d }; };
function helm(g: SeaGrid, full: number, u: Unit, p: V2, heading: number, v: number, pace: number, from: number): Helm {
  const path = u.ship!.path;
  let idx = from;
  const r = turnRadius(full, u, pace);
  const slow = full * SEA_NAV.channelPace;
  for (; idx < path.length - 1; idx++) {
    const wp = path[idx];
    const d = dist(p, wp);
    // (the turn begins where it leads into the next leg; between shoals at the bend itself; at the latest when that is abeam)
    if (d < 60 && Math.abs(angleDiff(heading, headingTo(p, wp))) > 1.5) continue;
    const bend = Math.min(2, Math.abs(angleDiff(headingTo(p, wp), headingTo(wp, path[idx + 1]))));
    const lead = Math.max(SEA_NAV.arriveM, Math.min(260, r * Math.tan(bend / 2) + (Math.abs(v) * specOf(u).lengthM) / SEA_NAV.rudderM / 2));
    if (d > lead) break;
    // (the run-up before a channel is not cut short by a ship that has yet to turn to it)
    if (idx < path.length - 2 && d > 60 && Math.abs(angleDiff(heading, headingTo(p, wp))) > 1.2 && !clearWater(g, path[idx + 1], path[idx + 2], SEA_NAV.narrowM)) break;
    if (!clearWater(g, p, path[idx + 1], 1) && d > SEA_NAV.turnM) break;
  }
  const wp = path[idx];
  const d = dist(p, wp);
  let most = Infinity;
  if (idx === path.length - 1) most = stopping(u, d);
  else if (!clearWater(g, wp, on(wp, path[idx + 1], r), SEA_NAV.narrowM)) most = Math.hypot(slow, Math.sqrt(2 * specOf(u).accel * SEA_NAV.brake * 0.8 * Math.max(0, d - r)));
  let to = wp;
  // (a channel that begins farther on she comes to at speed)
  if (!clearWater(g, p, on(p, wp, stopLength(u, v) + 30), SEA_NAV.narrowM)) most = Math.min(most, slow);
  if (idx > 0) {
    // (along the line of the leg, not only to its end: she comes into it and lies straight in the channel)
    const a = path[idx - 1];
    const L = Math.max(1, dist(a, wp));
    const c = (wp.x - a.x) / L;
    const n = (wp.z - a.z) / L;
    const along = (p.x - a.x) * c + (p.z - a.z) * n;
    const off = Math.abs((p.z - a.z) * c - (p.x - a.x) * n);
    const m = along + Math.max(r * 0.7, off, 45);
    // (to starboard of the way, where there is room: two ships that meet pass)
    const wide = L - along > 120 && seaRoom(g, p) > SEA_NAV.starboardM * 5 ? SEA_NAV.starboardM : 0;
    if (m < L) { const q = { x: a.x + c * m - n * wide, z: a.z + n * m + c * wide }; if (clearWater(g, p, q, 1)) to = q; }
  }
  const bearing = headingTo(p, to);
  const err = angleDiff(heading, bearing);
  const s = err < 0 ? -1 : 1;
  const within = (q: number): boolean => Math.hypot(p.x - Math.sin(heading) * s * q - wp.x, p.z + Math.cos(heading) * s * q - wp.z) < q * 0.96;
  // (what a slow ship can fetch and a fast one cannot: she slows down for it)
  if (Math.abs(err) > 0.35 && within(r)) return !within(turnRadius(full, u, slow)) ? { idx, bearing, most: Math.min(most, slow), inside: false } : { idx, bearing: heading, most: Math.min(most, full * 0.5), inside: true };
  return { idx, bearing, most, inside: false };
}


/** Is `o` the one that gives way to `u`? */
const second = (u: Unit, o: Unit): boolean => { const d = specOf(o).lengthM - specOf(u).lengthM; return d < 0 || (d === 0 && o.id > u.id); };

/** How long ship `u` sails free of shoals, of the guns of a home port (`never`) and of the others in `by` when she makes `pace` along her way, or on the course `bearing` (s, `meetS`: as far as she looks): by where they will all be, each of the others holding on. */
function freeFor(g: SeaGrid, full: number, u: Unit, by: readonly Unit[], never: readonly Danger[], bearing: number | null, pace: number, stern = false): number {
  const creeps = pace > 0 && pace < full * 0.3;
  let fast = 0;
  for (const o of by) fast = Math.max(fast, Math.abs(o.speedNow));
  const n = SEA_NAV.meetSteps;
  const dt = by.length === 0 ? SEA_NAV.meetS / n : Math.min(SEA_NAV.meetS / n, SEA_NAV.meetM / Math.max(1, fast + Math.max(Math.abs(pace), Math.abs(u.speedNow))));
  const path = u.ship!.path;
  let a = u.heading;
  let v = u.speedNow;
  let yaw = u.ship!.yaw;
  let idx = u.ship!.pathIdx;
  let still = false;
  const p = { x: u.pos.x, z: u.pos.z };
  const open = (q: V2): boolean => seaRoom(g, q) > 0 && !never.some((d) => dist(d.pos, q) < d.r);
  let wet = open(p);
  const last = by.map((o) => { const h = hullGap(u, u.pos, u.heading, o, o.pos, SEA_NAV.passM); return h ? h.m : Infinity; });
  for (let k = 1; k <= n; k++) {
    if (!still) {
      let to = bearing;
      let want = pace;
      if (to === null) {
        const h = helm(g, full, u, p, stern ? a + Math.PI : a, v, pace, idx);
        idx = h.idx;
        to = stern ? h.bearing - Math.PI : h.bearing;
        want = Math.sign(pace) * Math.min(Math.abs(pace), h.most);
        still = idx === path.length - 1 && dist(p, path[idx]) < SEA_NAV.arriveM * 1.5 + Math.abs(v) * dt;
      }
      yaw = swing(full, u, yaw, angleDiff(a, to), v, dt);
      const w = gather(u, v, want, dt);
      const mid = a + (yaw * dt) / 2;
      a += yaw * dt;
      const d = ((v + w) / 2) * dt;
      v = w;
      for (let i = 1; i <= 3; i++) {
        p.x += (Math.cos(mid) * d) / 3;
        p.z += (Math.sin(mid) * d) / 3;
        const room = open(p);
        if (wet && !room) return ((k - 1) * SEA_NAV.meetS) / n;
        wet = room;
      }
    }
    for (let i = 0; i < by.length; i++) {
      const o = by[i];
      const t = k * dt;
      const h = hullGap(u, p, a, o, { x: o.pos.x + Math.cos(o.heading) * o.speedNow * t, z: o.pos.z + Math.sin(o.heading) * o.speedNow * t }, SEA_NAV.passM);
      // (what takes her clear of one she lies close to is no danger; one under way that is smaller, or as large and younger, is the first to give way)
      // (one that lies still she can creep up to)
      if (h && h.m <= last[i] && !(creeps && t > SEA_NAV.creepS && Math.abs(o.speedNow) < 1) && !(second(u, o) && o.speedNow > 1 && k > n * SEA_NAV.holdOn)) return ((k - 1) * SEA_NAV.meetS) / n;
      last[i] = h ? h.m : Infinity;
    }
  }
  return SEA_NAV.meetS;
}

/**
 * What ship `u` does now, so that she comes upon no other and on no shoal: `off` her way (rad, 0: along it) at a share `pace` of her speed (below 0: astern, along her way
 * stern first or, `round`, while her bow comes round to it). What lies nearest to her way at full speed and is free is best.
 */
function clearCourse(world: World, g: SeaGrid, full: number, u: Unit, bearing: number, top: number): Course {
  const now = u.ship!.course;
  const by = world.ships.filter((o) => o !== u && o.hp > 0 && level(u, o) && dist(o.pos, u.pos) < near(u, o) + SEA_NAV.passM + (Math.max(top, Math.abs(u.speedNow)) + Math.abs(o.speedNow)) * SEA_NAV.meetS);
  let best: Course = { off: 0, pace: 1, round: false };
  let bs = -Infinity;
  const never = u.ship!.player ? [] : forbidden(world, u.owner).map((d) => ({ pos: d.pos, r: d.r - SEA_NAV.edgeM })).filter((d) => dist(d.pos, u.pos) >= d.r);
  const room = never.reduce((a, d) => Math.min(a, dist(d.pos, u.pos) - d.r), seaRoom(g, u.pos));
  const tried = (c: Course, free: number, cost: number): void => {
    const v = free - cost + (c.off === now.off && c.pace === now.pace && c.round === now.round ? SEA_NAV.stayS : 0);
    if (v > bs) { bs = v; best = c; }
  };
  const rounds: boolean[] = [];
  for (let k = 0; k < SEA_NAV.paces.length; k++) {
    const pace = top * SEA_NAV.paces[k];
    const free = freeFor(g, full, u, by, never, null, pace);
    // (to come round ahead is well in open water, not in a channel, nor when she has begun to do it astern)
    const h = helm(g, full, u, u.pos, u.heading, u.speedNow, pace, u.ship!.pathIdx);
    const runs = (h.inside || Math.abs(angleDiff(u.heading, h.bearing)) > 1.2) && (u.speedNow < 0 || room < turnRadius(full, u, pace));
    rounds.push(h.inside);
    if (k === 0 && free >= SEA_NAV.meetS && !runs) return best;
    tried({ off: 0, pace: SEA_NAV.paces[k], round: false }, free, k * SEA_NAV.slowS + (runs ? SEA_NAV.runsS : 0));
  }
  for (const off of SEA_NAV.courses) {
    const b = bearing + off;
    const about = Math.abs(angleDiff(u.heading, b)) > 1.2;
    for (let k = 0; k < 2; k++) {
      const pace = top * SEA_NAV.paces[k];
      // (nor does a course beside her way help to a goal inside her turning circle: she would go round and round it)
      const runs = rounds[k] || (about && (u.speedNow < 0 || room < turnRadius(full, u, pace)));
      tried({ off, pace: SEA_NAV.paces[k], round: false }, freeFor(g, full, u, by, never, b, pace), Math.abs(off) * SEA_NAV.offS + (off < 0 ? 1 : 0) + k * SEA_NAV.slowS + (runs ? SEA_NAV.runsS : 0));
    }
  }
  const rest = u.speedNow < 0 ? SEA_NAV.stillS : SEA_NAV.asternS;
  // (stern first is for channels and for a short way that lies astern of her: so she backs up to a berth)
  const s = u.ship!;
  const back = s.goal !== null && dist(u.pos, s.goal) < SEA_NAV.backM && Math.abs(angleDiff(u.heading, headingTo(u.pos, s.path[s.pathIdx]))) > 2.2;
  tried({ off: 0, pace: -SEA_NAV.astern, round: false }, freeFor(g, full, u, by, never, null, -full * SEA_NAV.astern, true), rest + (back ? -SEA_NAV.slowS : room < SEA_NAV.narrowM ? -1 : SEA_NAV.slowS));
  tried({ off: 0, pace: -SEA_NAV.astern, round: true }, freeFor(g, full, u, by, never, bearing, -full * SEA_NAV.astern), rest);
  return best;
}

/** One tick of the ship's motion: helm, engines, the water ahead, the other ships. */
export function sailTick(world: World, u: Unit): void {
  const s = u.ship!;
  const g = seaGrid(world);
  if (!g) return;
  const dt = world.dt;
  const full = fullSpeed(world, u);
  const top = topSpeed(world, u) * s.pace;
  u.prev.x = u.pos.x; u.prev.z = u.pos.z;
  const down = world.map.sea!.level - (isSubmarine(u) && !inPort(world, u) ? DIVE.depthM : 0);
  u.y = u.y < world.map.sea!.level - 40 || !isSubmarine(u) ? down : u.y + Math.max(-DIVE.sinkMps * dt, Math.min(DIVE.sinkMps * dt, down - u.y));
  let want = 0;
  let err = 0;
  if (s.pathIdx < s.path.length) {
    const h = helm(g, full, u, u.pos, u.heading, u.speedNow, top, s.pathIdx);
    s.pathIdx = h.idx;
    const end = s.pathIdx === s.path.length - 1;
    const d = dist(u.pos, s.path[s.pathIdx]);
    // (there, or gone past it by less than it takes to come round again)
    if (end && (d < SEA_NAV.arriveM || (d < Math.min(40, specOf(u).lengthM / 2) && Math.abs(angleDiff(u.heading, headingTo(u.pos, s.path[s.pathIdx]))) > 1.4) || beside(world, u, s.goal ?? u.pos))) s.pathIdx++;
    else {
      const to = headingTo(u.pos, s.path[s.pathIdx]);
      if (top < 0.5) s.course = { off: 0, pace: 1, round: false };
      else if ((world.tick + u.id * 3) % Math.round(SEA_NAV.thinkS * world.tickHz) === 0) s.course = clearCourse(world, g, full, u, to, top);
      const c = s.course;
      let bearing = to + c.off;
      want = c.pace < 0 ? c.pace * full : c.pace * top;
      if (c.off === 0 && !c.round) {
        const stern = c.pace < 0 ? Math.PI : 0;
        const w = c.pace === 1 ? h : helm(g, full, u, u.pos, u.heading + stern, u.speedNow, want, s.pathIdx);
        bearing = w.bearing - stern;
        want = Math.sign(want) * Math.min(Math.abs(want), w.most);
      }
      err = angleDiff(u.heading, bearing);
      // (a turn takes way off her)
      if (want > 0) want *= clamp(1.1 - Math.abs(err) * 0.3, 0.6, 1);
    }
  }
  u.speedNow = gather(u, u.speedNow, want, dt);
  s.yaw = swing(full, u, s.yaw, err, u.speedNow, dt);
  u.heading = angleDiff(0, u.heading + s.yaw * dt);
  if (Math.abs(u.speedNow) > 0.02) {
    const free = (x: number, z: number): boolean => seaRoom(g, { x, z }) > 0;
    const x = u.pos.x + Math.cos(u.heading) * u.speedNow * dt;
    const z = u.pos.z + Math.sin(u.heading) * u.speedNow * dt;
    if (free(x, z) || !free(u.pos.x, u.pos.z)) { u.pos.x = x; u.pos.z = z; } else u.speedNow *= 1 - Math.min(1, dt * 2);
  }
  // (where she would be without the tugs: their work is no headway)
  const was = { x: u.prev.x, z: u.prev.z };
  // On a shoal, or held by one ahead and astern: tugs work her off toward deeper water.
  if ((s.stuckS > SEA_NAV.stuckS / 5 && s.pathIdx < s.path.length) || !(seaRoom(g, u.pos) > 0)) {
    const deep = nearestWater(world, u.pos, 160, SEA_NAV.cellM * 2 - 1);
    const r = deep ? dist(deep, u.pos) : 0;
    if (deep && r > 0.5) { const step = Math.min(r, SEA_NAV.tugMps * dt) / r; const tx = (deep.x - u.pos.x) * step; const tz = (deep.z - u.pos.z) * step; u.pos.x += tx; u.pos.z += tz; was.x += tx; was.z += tz; }
  }
  u.pos.x = clamp(u.pos.x, SEA.borderM, world.terrain.width - SEA.borderM);
  u.pos.z = clamp(u.pos.z, SEA.borderM, world.terrain.depth - SEA.borderM);
  // Hulls do not go through one another: they are worked apart, the smaller ship more than the larger.
  for (const o of world.ships) {
    if (o === u || o.hp <= 0 || !level(u, o)) continue;
    const gap = hullGap(u, u.pos, u.heading, o, o.pos, SEA_NAV.hullM);
    if (!gap) continue;
    // (she does not drive on into the other)
    if (gap.m < 0 && (Math.cos(u.heading) * gap.x + Math.sin(u.heading) * gap.z) * Math.sign(u.speedNow) < -0.2) u.speedNow -= Math.sign(u.speedNow) * Math.min(Math.abs(u.speedNow), specOf(u).accel * SEA_NAV.brake * 10 * dt);
    const step = (gap.m < 0 ? Math.min(SEA_NAV.shoveMps, SEA_NAV.fendMps - gap.m * 6) : Math.min(SEA_NAV.fendMps, SEA_NAV.hullM - gap.m)) * (specOf(o).lengthM / near(u, o)) * dt;
    const q = { x: u.pos.x + gap.x * step, z: u.pos.z + gap.z * step };
    if (seaRoom(g, q) > 0) { u.pos.x = q.x; u.pos.z = q.z; }
  }
  u.moving = Math.abs(u.speedNow) > 0.3;
  if (Math.abs(want) > 0.5 && dist(u.pos, was) < 0.15 * dt) s.stuckS += dt;
  else s.stuckS = Math.max(0, s.stuckS - dt);
  // (driven off its way: the next leg is behind a shoal now)
  const off = s.goal && s.pathIdx < s.path.length && (world.tick + u.id * 7) % (SEA_NAV.checkS * world.tickHz) === 0 && !clearWater(g, u.pos, s.path[s.pathIdx], 1);
  if ((off || s.stuckS > SEA_NAV.stuckS) && s.goal) {
    const to = s.goal;
    s.goal = null;
    sail(world, u, to, s.player ? [] : forbidden(world, u.owner));
  }
}
