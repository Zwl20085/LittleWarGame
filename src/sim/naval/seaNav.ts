import { DEG, angleDiff, clamp, dist, headingTo, turnToward, type V2 } from '../vec';
import type { Unit } from '../types';
import type { World } from '../world';
import { SEA } from './coast';
import { DIVE, forbidden, harbourOf, hullGap, isSubmarine, specOf } from './ships';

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
  /** Ships look this far along their way (m, and seconds of their speed). */
  lookM: 34, lookS: 3.2,
  /** They keep to the starboard side of their way by this much (m). */
  starboardM: 14,
  /** Hulls keep this much water between them (m), and are worked apart at no more than this speed (m/s). */
  hullM: 7, fendMps: 3.5,
  /** So far ahead a ship sees that she will be on another (s, in so many steps; no step is longer than two hulls that near each other make `meetM` in), and by how little water she passes one (m). */
  meetS: 25, meetSteps: 12, meetM: 60, passM: 14,
  /** Of two that will meet the older holds on till this share of that time is left; then she gives way as well. */
  holdOn: 0.8,
  /** The courses she then thinks of (rad off her own; + to starboard), at full speed and at this share of it; a radian off costs so many seconds. */
  courses: [0, 0.3, -0.3, 0.6, -0.6, 1, -1, 1.5, -1.5] as readonly number[], slow: 0.25, offS: 5,
  arriveM: 20, turnM: 5,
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

/** Send ship `u` to `to` (no more than `dangers` allow); false: no way. The one place a ship's way is written. */
export function sail(world: World, u: Unit, to: V2, dangers: readonly Danger[] = []): boolean {
  const s = u.ship!;
  if (s.goal && dist(s.goal, to) < 12 && (s.pathIdx < s.path.length || dist(u.pos, s.goal) < SEA_NAV.arriveM * 1.5)) return true;
  const way = seaWay(world, u.pos, to, dangers);
  if (!way) return false;
  s.path = way;
  s.pathIdx = 0;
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

/** How long ship `u` sails free of the others in `by` when she turns to `bearing` and makes `pace` for `left` metres (s, `meetS`: as far as she looks): by where they will all be, each of the others holding on. `stops`: there she lies still. */
function freeFor(u: Unit, by: readonly Unit[], bearing: number, pace: number, left: number, stops: boolean): number {
  const accel = specOf(u).accel;
  let fast = 0;
  for (const o of by) fast = Math.max(fast, o.speedNow);
  const n = SEA_NAV.meetSteps;
  const dt = Math.min(SEA_NAV.meetS / n, SEA_NAV.meetM / Math.max(1, fast + Math.max(pace, u.speedNow)));
  const rate = u.def.hullTurnDegps * DEG * 0.8 * dt;
  let a = u.heading;
  let v = u.speedNow;
  let run = 0;
  const p = { x: u.pos.x, z: u.pos.z };
  const last = by.map((o) => { const h = hullGap(u, u.pos, u.heading, o, o.pos, SEA_NAV.passM); return h ? h.m : Infinity; });
  for (let k = 1; k <= n; k++) {
    if (run < left) {
      a = turnToward(a, bearing, rate);
      const w = v < pace ? Math.min(pace, v + accel * dt) : Math.max(pace, v - accel * 1.6 * dt);
      const d = Math.min(left - run, ((v + w) / 2) * dt);
      p.x += Math.cos(a) * d;
      p.z += Math.sin(a) * d;
      run += d;
      v = w;
    // (beyond the next bend she sails another course)
    } else if (!stops) return SEA_NAV.meetS;
    for (let i = 0; i < by.length; i++) {
      const o = by[i];
      const t = k * dt;
      const h = hullGap(u, p, a, o, { x: o.pos.x + Math.cos(o.heading) * o.speedNow * t, z: o.pos.z + Math.sin(o.heading) * o.speedNow * t }, SEA_NAV.passM);
      // (what takes her clear of one she lies close to is no danger; a younger one under way is the first to give way)
      if (h && h.m <= last[i] && !(o.id > u.id && o.speedNow > 1 && k > n * SEA_NAV.holdOn)) return ((k - 1) * SEA_NAV.meetS) / n;
      last[i] = h ? h.m : Infinity;
    }
  }
  return SEA_NAV.meetS;
}

/** The course and speed nearest to `bearing` and `top` on which ship `u`, `left` metres from the next bend or (`stops`) from where she is to lie, does not come upon another. */
function clearCourse(world: World, g: SeaGrid, u: Unit, bearing: number, top: number, left: number, stops: boolean): { bearing: number; pace: number } {
  const by = world.ships.filter((o) => o !== u && o.hp > 0 && level(u, o) && dist(o.pos, u.pos) < near(u, o) + SEA_NAV.passM + (Math.max(top, u.speedNow) + o.speedNow) * SEA_NAV.meetS);
  if (by.length === 0 || freeFor(u, by, bearing, top, left, stops) >= SEA_NAV.meetS) return { bearing, pace: top };
  const never = u.ship!.player ? [] : forbidden(world, u.owner).filter((d) => dist(d.pos, u.pos) >= d.r);
  let best = { bearing, pace: top * SEA_NAV.slow };
  let bs = -Infinity;
  for (const off of SEA_NAV.courses) {
    const b = bearing + off;
    const run = 60 + top * 5;
    const q = { x: u.pos.x + Math.cos(b) * run, z: u.pos.z + Math.sin(b) * run };
    if (off !== 0 && (!clearWater(g, u.pos, q, 1) || never.some((d) => dist(d.pos, q) < d.r))) continue;
    for (let k = 0; k < 2; k++) {
      const pace = k === 0 ? top : top * SEA_NAV.slow;
      const v = freeFor(u, by, b, pace, off === 0 ? left : Infinity, stops) - Math.abs(off) * SEA_NAV.offS - (off < 0 ? 1 : 0) - k * 3;
      if (v > bs) { bs = v; best = { bearing: b, pace }; }
    }
  }
  return best;
}

/** One tick of the ship's motion: helm, engines, the water ahead, the other ships. */
export function sailTick(world: World, u: Unit): void {
  const s = u.ship!;
  const g = seaGrid(world);
  if (!g) return;
  const dt = world.dt;
  const spec = specOf(u);
  const top = topSpeed(world, u) * s.pace;
  u.prev.x = u.pos.x; u.prev.z = u.pos.z;
  const down = world.map.sea!.level - (isSubmarine(u) && !inPort(world, u) ? DIVE.depthM : 0);
  u.y = u.y < world.map.sea!.level - 40 || !isSubmarine(u) ? down : u.y + Math.max(-DIVE.sinkMps * dt, Math.min(DIVE.sinkMps * dt, down - u.y));
  let want = 0;
  if (s.pathIdx < s.path.length) {
    const look = SEA_NAV.lookM + u.speedNow * SEA_NAV.lookS;
    while (s.pathIdx < s.path.length - 1 && dist(u.pos, s.path[s.pathIdx]) < look && clearWater(g, u.pos, s.path[s.pathIdx + 1], 1)) s.pathIdx++;
    const wp = s.path[s.pathIdx];
    const last = s.pathIdx === s.path.length - 1;
    const d = dist(u.pos, wp);
    // (a turn between shoals is taken where the way turns: the next leg must be clear from here, else she creeps on to the very point)
    const tight = !last && d < SEA_NAV.arriveM && d > SEA_NAV.turnM && !clearWater(g, u.pos, s.path[s.pathIdx + 1], 1);
    if (d < SEA_NAV.arriveM && !tight) s.pathIdx++;
    else {
      let bearing = headingTo(u.pos, wp);
      // (to starboard of the way, where there is room: two ships that meet pass)
      const side = { x: wp.x - Math.sin(bearing) * SEA_NAV.starboardM, z: wp.z + Math.cos(bearing) * SEA_NAV.starboardM };
      if (d > 120 && seaRoom(g, side) > SEA_NAV.starboardM * 2) bearing = headingTo(u.pos, side);
      want = top;
      const free = clearCourse(world, g, u, bearing, top, d, last);
      bearing = free.bearing;
      want = free.pace;
      const turn = angleDiff(u.heading, bearing);
      const grip = 0.45 + 0.55 * Math.min(1, u.speedNow / Math.max(1, top * 0.5));
      u.heading = turnToward(u.heading, bearing, u.def.hullTurnDegps * DEG * grip * dt);
      want *= clamp(1.15 - Math.abs(turn) / 1.4, 0.18, 1);
      if (tight) want = Math.min(want, 1.5);
      if (last) want = Math.min(want, Math.max(1.5, Math.sqrt(2 * spec.accel * 0.8 * Math.max(0, d - SEA_NAV.arriveM * 0.6))));
    }
  }
  const dv = spec.accel * dt;
  u.speedNow = u.speedNow < want ? Math.min(want, u.speedNow + dv) : Math.max(want, u.speedNow - dv * 1.6);
  if (u.speedNow > 0.02) {
    // Open water: it goes where the bow points. Near a shoal it is worked along its way slowly, and off one toward deeper water.
    const reach = SEA_NAV.cellM + u.speedNow * 1.5;
    const free = (a: number, d: number): boolean => seaRoom(g, { x: u.pos.x + Math.cos(a) * d, z: u.pos.z + Math.sin(a) * d }) > 0;
    let dir = u.heading;
    if (!free(dir, reach) || !free(dir, reach / 2) || !free(dir, 4)) {
      const wp = s.path[Math.min(s.pathIdx, s.path.length - 1)];
      dir = wp ? headingTo(u.pos, wp) : u.heading;
      if (!free(dir, 4) || !free(dir, 14)) {
        const deep = nearestWater(world, u.pos, 160, SEA_NAV.cellM * 2 - 1);
        if (deep && dist(deep, u.pos) > 1) dir = headingTo(u.pos, deep);
      }
      u.speedNow = Math.max(u.speedNow - dv * 3, Math.min(u.speedNow, 4.5));
    }
    u.pos.x = clamp(u.pos.x + Math.cos(dir) * u.speedNow * dt, SEA.borderM, world.terrain.width - SEA.borderM);
    u.pos.z = clamp(u.pos.z + Math.sin(dir) * u.speedNow * dt, SEA.borderM, world.terrain.depth - SEA.borderM);
  }
  // Hulls do not go through one another: they are worked apart, the smaller ship more than the larger.
  for (const o of world.ships) {
    if (o === u || o.hp <= 0 || !level(u, o)) continue;
    const gap = hullGap(u, u.pos, u.heading, o, o.pos, SEA_NAV.hullM);
    if (!gap) continue;
    // (she does not drive on into the other)
    if (gap.m < 0 && Math.cos(u.heading) * gap.x + Math.sin(u.heading) * gap.z < -0.2) u.speedNow = Math.max(0, u.speedNow - dv * 4);
    const step = Math.min(SEA_NAV.fendMps, SEA_NAV.hullM - gap.m) * (specOf(o).lengthM / near(u, o)) * dt;
    const q = { x: u.pos.x + gap.x * step, z: u.pos.z + gap.z * step };
    if (seaRoom(g, q) > 0) { u.pos.x = q.x; u.pos.z = q.z; }
  }
  u.moving = u.speedNow > 0.3;
  if (want > 0.5 && Math.hypot(u.pos.x - u.prev.x, u.pos.z - u.prev.z) < 0.15 * dt) s.stuckS += dt;
  else s.stuckS = Math.max(0, s.stuckS - dt);
  // (driven off its way: the next leg is behind a shoal now)
  const off = s.goal && s.pathIdx < s.path.length && (world.tick + u.id * 7) % (SEA_NAV.checkS * world.tickHz) === 0 && !clearWater(g, u.pos, s.path[s.pathIdx], 1);
  if ((off || s.stuckS > SEA_NAV.stuckS) && s.goal) {
    const to = s.goal;
    s.goal = null;
    sail(world, u, to, s.player ? [] : forbidden(world, u.owner));
  }
}
