import { placeSeen, placeSigma, type BarrageForecast } from './fireMission';
import { friendWithin } from './shellFire';
import type { FireFail, FireShape } from './fireTable';
import { arcFrom, fireAtPlace } from './combat';
import { trySpend } from './economy';
import { enemyDistance } from './frontai';
import { clearAhead, gainAt, marksOf, type Mark } from './groups/salvoPlan';
import { indirectRow } from './indirectTable';
import { freeM } from './purse';
import { pathS, pointAlong, stationOwner } from './rail';
import { isRailGun, RAIL_GUN, RAIL_GUN_IDS, RAIL_GUNS, railGunRow, type RailBook, type RailCan, type RailGunRow, type TrackPos } from './railGunTable';
import { Ground } from './terrain';
import type { RailLine, TransportState } from './transportstate';
import type { Faction, ManualTask, Unit } from './types';
import { angleDiff, DEG, dist, headingTo, turnToward, type V2 } from './vec';
import { shellable } from './observation';
import type { World } from './world';

/**
 * THE RAILWAY GUNS (docs/RAIL_GUNS.md): the one answer to where they stand, when they move and what they fire at. They are units like others
 * (they are seen, hit and mended, and cost room), but they are in no battle group and leave the rails never: nothing but this file moves
 * them or fires them. They run on the lines of their own side (transport.lines) at their own pace and fire from a siding beside the track, or from the line where there is no room for one; the mounting turns, the carriage stays on the rails.
 *
 *   ON THE WAY    along the line; a line that is cut or lost holds them where they are
 *   LAYING        the barrel is raised and turned to the target (units.csv setup_seconds)
 *   IN PLACE      it fires at the best that one of ours sees, clear of our own; after `volley` shells, or under fire, it moves on
 *   LEAVING       (pack_seconds)
 *
 * A gun shows itself only by firing: it stands in the rear on ground nobody looks at, comes up along the line, fires and is gone.
 * Orders before all: the player's (`Unit.manual`), then a booking (`Faction.railBooks`: the artillery preparation, a place the player names).
 */

export const railGunsOf = (world: World, f: number): Unit[] => world.unitsOf(f).filter((u) => u.hp > 0 && isRailGun(u) && u.behavior !== 'evacuate');
const rowOf = (u: Unit): RailGunRow => railGunRow(u.def)!;

/** The nearest place on a line `owner` may run on. */
function nearestTrack(world: World, owner: number, p: V2, within: number): TrackPos | null {
  let best: TrackPos | null = null;
  let bd = within;
  for (const l of world.transport?.lines ?? []) {
    if (l.owner !== owner) continue;
    const s = pathS(l.pts, l.cum, p);
    const d = dist(pointAlong(l.pts, l.cum, s), p);
    if (d < bd) { bd = d; best = { line: l.id, s }; }
  }
  return best;
}

/** The station of the capital: where they are built and where they go back to. Null: it has none. */
export function railYard(world: World, f: Faction): V2 | null {
  const st = world.transport?.stations.find((s) => s.placeIdx === -1 - f.cityIdx);
  return st && st.lines.some((id) => world.transport!.lines[id].owner === f.id) ? st.pos : null;
}

// ---------------------------------------------------------------- ways

interface Reach { readonly d: Float64Array; readonly via: Int32Array }
/** How far it is from the gun to every station, and the line it comes in by. */
function reachOf(world: World, u: Unit): Reach {
  const st = world.transport!;
  const n = st.stations.length;
  const d = new Float64Array(n).fill(Infinity);
  const via = new Int32Array(n).fill(-1);
  const g = u.railGun!;
  const l = st.lines[g.line];
  if (!l || l.owner !== u.owner) return { d, via };
  d[l.a] = g.s;
  via[l.a] = l.id;
  if (l.len - g.s < d[l.b]) { d[l.b] = l.len - g.s; via[l.b] = l.id; }
  const done = new Uint8Array(n);
  for (;;) {
    let c = -1;
    for (let i = 0; i < n; i++) if (!done[i] && d[i] < Infinity && (c < 0 || d[i] < d[c])) c = i;
    if (c < 0) return { d, via };
    done[c] = 1;
    for (const id of st.stations[c].lines) {
      const x = st.lines[id];
      const o = x.a === c ? x.b : x.a;
      if (x.owner === u.owner && d[c] + x.len < d[o]) { d[o] = d[c] + x.len; via[o] = id; }
    }
  }
}

/** Metres along the net to `to` (Infinity: no way). */
function wayM(world: World, u: Unit, r: Reach, to: TrackPos): number {
  const l = world.transport!.lines[to.line];
  const g = u.railGun!;
  if (l.owner !== u.owner) return Infinity;
  return Math.min(to.line === g.line ? Math.abs(to.s - g.s) : Infinity, r.d[l.a] + to.s, r.d[l.b] + l.len - to.s);
}

/** The legs of the way to `to`. */
function legsTo(world: World, u: Unit, r: Reach, to: TrackPos): TrackPos[] {
  const st = world.transport!;
  const g = u.railGun!;
  const l = st.lines[to.line];
  const m = wayM(world, u, r, to);
  if (to.line === g.line && Math.abs(to.s - g.s) <= m) return [{ line: to.line, s: to.s }];
  const out: TrackPos[] = [{ line: to.line, s: to.s }]; // (a post has its heading too: no part of a leg)
  let c = r.d[l.a] + to.s <= r.d[l.b] + l.len - to.s ? l.a : l.b;
  for (let k = 0; k <= st.stations.length; k++) {
    const x = st.lines[r.via[c]];
    out.unshift({ line: x.id, s: c === x.b ? x.len : 0 });
    if (x.id === g.line && Math.abs((c === x.b ? x.len : 0) - g.s) <= r.d[c] + 1e-6) return out;
    c = c === x.a ? x.b : x.a;
  }
  return out;
}

// ---------------------------------------------------------------- places

/** How far off the track the siding is, `ds` metres along the line from its middle: level with it for the gun, then a switch curve at either end. */
export function sidingOff(ds: number): number {
  const k = Math.min(1, Math.max(0, (RAIL_GUN.sidingM - Math.abs(ds)) / RAIL_GUN.switchM));
  return RAIL_GUN.sidingOffM * k * k * (3 - 2 * k);
}
/** Metre `s` of the line, moved over onto the siding (`x` null: on the line itself). */
export function sidingPoint(l: RailLine, s: number, x: { readonly s: number; readonly side: number } | null): V2 {
  const at = Math.min(l.len, Math.max(0, s));
  const p = pointAlong(l.pts, l.cum, at);
  const off = x ? sidingOff(at - x.s) * x.side : 0;
  if (off === 0) return p;
  const h = headAt(l, at);
  return { x: p.x - Math.sin(h) * off, z: p.z + Math.cos(h) * off };
}

/** Does another line, or a siding of another line, run through `p`? */
function otherTrack(world: World, l: RailLine, p: V2): boolean {
  const st = world.transport!;
  const near = (o: RailLine): V2 => pointAlong(o.pts, o.cum, pathS(o.pts, o.cum, p));
  if (st.lines.some((o) => o !== l && dist(near(o), p) < RAIL_GUN.sidingHalfM)) return true;
  return st.sidings.some((x) => {
    const o = st.lines[x.line];
    if (o === l || dist(pointAlong(o.pts, o.cum, x.s), p) > RAIL_GUN.sidingM + 20) return false;
    return dist(sidingPoint(o, pathS(o.pts, o.cum, p), x), p) < RAIL_GUN.sidingHalfM;
  });
}

/** The side of the line at `s` with room for a siding: dry, level with the track, no house, no wood and no other track in its way; 0: neither has. */
function sideFree(world: World, l: RailLine, s: number): -1 | 0 | 1 {
  const t = world.terrain;
  for (const side of [1, -1] as const) {
    let free = true;
    for (let ds = -RAIL_GUN.sidingM; ds <= RAIL_GUN.sidingM && free; ds += 6) {
      const off = sidingOff(ds);
      if (off < 1.5) continue;
      const m = pointAlong(l.pts, l.cum, s + ds);
      const h = headAt(l, s + ds);
      for (const w of [off - 2, off, off + RAIL_GUN.sidingHalfM]) {
        const x = m.x - Math.sin(h) * w * side;
        const z = m.z + Math.cos(h) * w * side;
        if (!t.inBounds(x, z) || t.buildingH(x, z) > 0) { free = false; break; }
        const g = t.groundAt(x, z);
        if (off > RAIL_GUN.sidingOffM - 1 && w === off && otherTrack(world, l, { x, z })) { free = false; break; }
        if (g === Ground.Water || g === Ground.Ford || g === Ground.Forest || Math.abs(t.heightAt(x, z) - t.heightAt(m.x, m.z)) > RAIL_GUN.sidingStepM) { free = false; break; }
      }
    }
    if (free) return side;
  }
  return 0;
}

/** The siding at metre `s` of the line; it is built when a gun is first sent there, and stays. Below 0: there is no room for one (the gun stands on the line). */
const sidingOf = (st: TransportState, line: number, s: number): number => st.sidings.findIndex((x) => x.line === line && Math.abs(x.s - s) < 1);
function sidingAt(world: World, line: number, s: number, owner: number): number {
  const st = world.transport!;
  const i = sidingOf(st, line, s);
  if (i >= 0) return i;
  const side = sideFree(world, st.lines[line], s);
  if (side === 0) return -1;
  st.sidings.push({ line, s, side, seenBy: 1 << owner });
  return st.sidings.length - 1;
}

/** Is the line dry for the length of a carriage round `s` (no bridge)? */
function dryAt(world: World, l: RailLine, s: number): boolean {
  const t = world.terrain;
  for (const ds of [-20, -10, 0, 10, 20]) {
    const p = pointAlong(l.pts, l.cum, Math.min(l.len, Math.max(0, s + ds)));
    if (!Number.isNaN(t.waterSurface[Math.min(t.nz - 1, Math.max(0, Math.round(p.z / t.cell))) * t.nx + Math.min(t.nx - 1, Math.max(0, Math.round(p.x / t.cell)))])) return false;
  }
  return true;
}

interface Post { readonly line: number; readonly s: number; readonly p: V2 }
const posts = new WeakMap<World, { v: number; list: Post[] }>();
/** The places along all lines a gun could be laid at (reckoned anew when a line is added). */
function postsOf(world: World): readonly Post[] {
  const st = world.transport!;
  let c = posts.get(world);
  if (c && c.v === st.lines.length) return c.list;
  c = { v: st.lines.length, list: [] };
  // (one near a town whose houses leave no room for a siding is no worse to fire from: the gun stands on the line itself)
  for (const l of st.lines) for (let s = RAIL_GUN.stationM; s <= l.len - RAIL_GUN.stationM; s += RAIL_GUN.stepM) if (dryAt(world, l, s)) c.list.push({ line: l.id, s, p: pointAlong(l.pts, l.cum, s) });
  posts.set(world, c);
  return c.list;
}

/** `spare`: with so much to spare at either end (m). */
const inRange = (u: Unit, from: V2, p: V2, spare = 0): boolean => { const d = dist(from, p); return d >= u.primary!.minRange * 1.02 + spare && d <= u.primary!.range * RAIL_GUN.reach - spare; };
type Goal = Pick<Mark, 'pos' | 'v'>;
const covers = (u: Unit, from: V2, ms: readonly Goal[], spare = 0): number => ms.reduce((n, m) => n + (inRange(u, from, m.pos, spare) ? m.v : 0), 0);

/** What of his is known, by squares: for the choice of a place. */
function squares(ms: readonly Goal[]): Goal[] {
  const by = new Map<number, { x: number; z: number; v: number }>();
  for (const { pos, v } of ms) {
    const k = Math.floor(pos.x / 150) * 1000 + Math.floor(pos.z / 150);
    const b = by.get(k) ?? { x: 0, z: 0, v: 0 };
    by.set(k, { x: b.x + pos.x * v, z: b.z + pos.z * v, v: b.v + v });
  }
  return [...by.values()].map((b) => ({ pos: { x: b.x / b.v, z: b.z / b.v }, v: b.v })).sort((a, b) => b.v - a.v || a.pos.x - b.pos.x || a.pos.z - b.pos.z);
}

/** The best place to shell `ms` from that the gun can get to; `away`: so far from where it is, at least (m). Null: none. */
function bestPost(world: World, u: Unit, r: Reach, ms: readonly Goal[], away = 0): { line: number; s: number; heading: number } | null {
  const row = rowOf(u);
  const g = u.railGun!;
  const all = ms.reduce((n, m) => n + m.v, 0);
  if (all <= 0) return null;
  const others = railGunsOf(world, u.owner).filter((o) => o !== u).map((o) => goalPos(world, o));
  const tries: { q: Post; v: number }[] = [];
  for (const q of postsOf(world)) {
    const m = wayM(world, u, r, q);
    if (m === Infinity || dist(q.p, u.pos) < away || enemyDistance(world, u.owner, q.p) < row.enemyM || others.some((o) => dist(o, q.p) < RAIL_GUN.apartM)) continue;
    // (the place is on the line, and the siding lies sidingOffM off it: the range must do from there)
    const v = covers(u, q.p, ms, RAIL_GUN.sidingOffM) / all;
    if (v > 0) tries.push({ q, v: v - m / RAIL_GUN.travelM - (g.used.some((x) => dist(x, q.p) < RAIL_GUN.awayM / 2) ? RAIL_GUN.usedCost : 0) });
  }
  tries.sort((a, b) => b.v - a.v || a.q.line - b.q.line || a.q.s - b.q.s);
  const st = world.transport!;
  let bare: { line: number; s: number; heading: number } | null = null;
  for (const { q } of tries.slice(0, RAIL_GUN.tries)) {
    const to = ms.find((m) => inRange(u, q.p, m.pos, RAIL_GUN.sidingOffM));
    if (!to) continue;
    const heading = headingTo(q.p, to.pos);
    if (arcFrom(world, u.primary!, muzzleAt(world, row, q.p, heading), to.pos)) {
      // (one with a siding before one where it blocks the line)
      if (sidingOf(st, q.line, q.s) >= 0 || sideFree(world, st.lines[q.line], q.s) !== 0) return { line: q.line, s: q.s, heading };
      bare ??= { line: q.line, s: q.s, heading };
    }
  }
  return bare;
}

/** The muzzle of a gun that stands at `p` facing `heading`. */
export const muzzleAt = (world: World, row: RailGunRow, p: V2, heading: number): { x: number; y: number; z: number } => ({ x: p.x + Math.cos(heading) * row.muzzleM, y: world.terrain.heightAt(p.x, p.z) + row.muzzleUpM, z: p.z + Math.sin(heading) * row.muzzleM });

/** From where it stands it can shell `at` (the mounting turns all the way round). */
const bears = (u: Unit, at: V2): boolean => u.setup === 'set' && inRange(u, u.pos, at);

/** Where it stands or is going to stand. */
function goalPos(world: World, u: Unit): V2 {
  const g = u.railGun!;
  const l = g.goal ? world.transport?.lines[g.goal.line] : undefined;
  return l ? pointAlong(l.pts, l.cum, g.goal!.s) : u.pos;
}

// ---------------------------------------------------------------- every tick: motion (movement.updateMovement hands them over)

export function railGunTick(world: World, u: Unit): void {
  const g = u.railGun;
  const st = world.transport;
  if (!g || !st || u.behavior === 'evacuate') return;
  u.cooldown1 = Math.max(0, u.cooldown1 - world.dt);
  u.moving = false;
  u.speedNow = 0;
  const l = st.lines[g.line];
  if (!l) return;
  if (u.setup === 'packing' || u.setup === 'setting') {
    // (the mounting is turned the way it is to point, or back along the carriage)
    const to = u.setup === 'packing' ? u.heading : g.goal?.heading ?? u.turret;
    const k = Math.min(1, world.dt / Math.max(world.dt, u.setupTimer));
    u.setupTimer -= world.dt;
    u.turret = wrap(u.turret + angleDiff(u.turret, to) * k);
    if (u.setupTimer > 0) return;
    if (u.setup === 'packing') { u.setup = 'packed'; return; }
    u.setup = 'set';
    g.since = world.time;
    g.fired = 0;
    g.goal = null;
    return;
  }
  if (u.setup === 'set') {
    const h = g.aim ? headingTo(u.pos, g.aim) : g.face ?? u.turret;
    if (Math.abs(angleDiff(u.turret, h)) > 0.002) u.turret = turnToward(u.turret, h, rowOf(u).swingDeg * DEG * world.dt);
    return;
  }
  if (g.legs.length === 0) return;
  const leg = g.legs[0];
  const on = st.lines[leg.line];
  // (the line ahead was cut or lost: it stands until there is another way)
  if (on.owner !== u.owner) { halt(world, u); return; }
  if (leg.line !== g.line) { g.s = nearerEnd(on, u.pos); g.line = leg.line; }
  const step = u.def.speed * (world.data.rules.proposed_defaults.tempo_move_multiplier ?? 1) * world.dt;
  const left = leg.s - g.s;
  const before = g.s;
  g.s = Math.abs(left) <= step ? leg.s : g.s + Math.sign(left) * step;
  // (onto the siding it is bound for, by the switch at one of its ends, and off the one it comes from)
  const sidings = st.sidings;
  if (g.at >= 0 && (sidings[g.at].line !== g.line || Math.abs(g.s - sidings[g.at].s) >= RAIL_GUN.sidingM)) g.at = -1;
  const next = g.goal ? g.goal.siding : -1;
  if (g.at < 0 && next >= 0 && sidings[next].line === g.line && Math.abs(before - sidings[next].s) > RAIL_GUN.sidingM - 1e-6 && Math.abs(g.s - sidings[next].s) < RAIL_GUN.sidingM) g.at = next;
  const x = g.at >= 0 ? sidings[g.at] : null;
  const p = sidingPoint(on, g.s, x);
  const a = sidingPoint(on, g.s - 4, x);
  const b = sidingPoint(on, g.s + 4, x);
  const want = Math.abs(left) > 0.01 ? Math.atan2(b.z - a.z, b.x - a.x) + (left > 0 ? 0 : Math.PI) : u.heading;
  // (it may run backward: a carriage does not turn round on the line)
  const back = Math.abs(angleDiff(u.heading, want)) > Math.PI / 2;
  place(world, u, p, turnToward(u.heading, back ? want + Math.PI : want, 40 * DEG * world.dt));
  u.moving = Math.abs(left) > 0.01;
  u.speedNow = u.moving ? u.def.speed : 0;
  if (Math.abs(leg.s - g.s) < 0.01) {
    g.legs.shift();
    if (g.legs.length > 0 || !g.goal) return;
    if (u.queue.length > 0) g.goal = null; // (the player sends it on from here: it is not laid)
    else { u.setup = 'setting'; u.setupTimer = u.def.setupSeconds; }
  }
}

/** It stops on the track. A move of the player's stays his word: `pursue` takes it up again. */
function halt(world: World, u: Unit): void {
  const g = u.railGun!;
  g.legs = [];
  g.goal = null;
  g.lookAt = world.time;
}

const nearerEnd = (l: RailLine, p: V2): number => (dist(l.pts[0], p) <= dist(l.pts[l.pts.length - 1], p) ? 0 : l.len);
function headAt(l: RailLine, s: number): number {
  const a = pointAlong(l.pts, l.cum, Math.max(0, s - 5));
  const b = pointAlong(l.pts, l.cum, Math.min(l.len, s + 5));
  return Math.atan2(b.z - a.z, b.x - a.x);
}
const wrap = (h: number): number => Math.atan2(Math.sin(h), Math.cos(h));

function place(world: World, u: Unit, p: V2, heading: number): void {
  u.pos.x = p.x;
  u.pos.z = p.z;
  u.heading = u.turret = wrap(heading);
  const t = world.terrain;
  const w = t.waterSurface[Math.min(t.nz - 1, Math.max(0, Math.round(p.z / t.cell))) * t.nx + Math.min(t.nx - 1, Math.max(0, Math.round(p.x / t.cell)))];
  const y = t.heightAt(p.x, p.z);
  u.y = Number.isNaN(w) ? y : Math.max(y, w + 1.2); // (over a river it is on the deck: railField.ts)
}

/** Off to `to`, from wherever it is. */
function go(world: World, u: Unit, r: Reach, to: { line: number; s: number; heading: number }): void {
  const g = u.railGun!;
  g.legs = legsTo(world, u, r, to);
  const goal = { line: to.line, s: to.s, heading: to.heading, siding: sidingAt(world, to.line, to.s, u.owner) };
  // (it is on the line beside the siding: first out to the nearer switch)
  if (goal.siding >= 0 && goal.siding !== g.at && g.legs.length === 1 && Math.abs(g.s - to.s) < RAIL_GUN.sidingM) g.legs.unshift({ line: to.line, s: to.s + (g.s < to.s ? -1 : 1) * RAIL_GUN.sidingM });
  leave(u);
  g.goal = goal;
}

/** What it was at is over: a gun that is laid is made ready for the way. */
function leave(u: Unit): void {
  const g = u.railGun!;
  g.goal = null;
  g.aim = null;
  g.face = null;
  if (u.setup === 'set' || u.setup === 'setting') {
    if (u.setup === 'set' && g.fired > 0) g.used = [...g.used.slice(-2), { ...u.pos }];
    u.setup = 'packing';
    u.setupTimer = u.def.packSeconds;
  }
}

// ---------------------------------------------------------------- once a second

/** From sim.ts, after the lines have their owners (rail.railSecond). */
export function railGunSecond(world: World): void {
  if (!world.transport) return;
  for (const f of world.factions) {
    if (!f.alive) continue;
    const guns = railGunsOf(world, f.id);
    if (f.railBooks) {
      f.railBooks = f.railBooks.filter((b) => world.time < b.until);
      if (f.railBooks.length === 0) f.railBooks = undefined;
    }
    if (guns.length === 0) continue;
    // (what he has is looked at once, and only when somebody asks; the share a shell takes of it is the gun's own)
    const seen = new Map<string, Mark[]>();
    const marks = (u: Unit): Mark[] => { let m = seen.get(u.def.id); if (!m) seen.set(u.def.id, (m = marksOf(world, f.id, rowOf(u)))); return m; };
    for (const u of guns) {
      thinkGun(world, f, u, marks);
      const x = u.railGun!.at >= 0 ? world.transport.sidings[u.railGun!.at] : null;
      if (x) for (const o of world.factions) if (world.shown(o.id, u)) x.seenBy |= 1 << o.id;
    }
  }
}

function thinkGun(world: World, f: Faction, u: Unit, marks: (u: Unit) => readonly Mark[]): void {
  const st = world.transport!;
  const g = u.railGun!;
  const row = rowOf(u);
  let l = st.lines[g.line];
  if (!l) {
    const at = nearestTrack(world, f.id, u.pos, 60);
    if (!at) { u.status = 'status.rail.noTrack'; return; }
    g.line = at.line;
    g.s = at.s;
    l = st.lines[g.line];
  }
  l = seat(world, u, l);
  const linked = l.owner === f.id;
  serve(world, f, u, linked);
  const book = bookFor(world, f, u);
  if (u.setup === 'packing' || u.setup === 'setting') { u.status = u.setup === 'setting' ? 'status.rail.laying' : 'status.rail.leaving'; return; }
  if (u.setup === 'packed' && g.legs.length > 0) { u.status = 'status.rail.moving'; return; }
  u.status = u.ammo < u.primary!.ammoCost ? 'status.rail.noShells' : u.setup === 'set' ? 'status.rail.ready' : linked ? 'status.rail.waiting' : 'status.rail.cutOff';

  if (pursue(world, u, linked)) return;
  const target = book ? null : focusOf(world, f, u);
  if (u.setup === 'set') {
    if (u.cooldown1 <= RAIL_GUN.trainS && u.ammo + 1e-6 >= u.primary!.ammoCost && shoot(world, f, u, book, target, marks)) { u.status = 'status.rail.firing'; return; }
    // Its own word whether to stay: the player's gun does, one with work does.
    if (u.manual?.type === 'move' || u.manual?.type === 'hold') return;
  }
  if (world.time < g.lookAt || !linked) return;
  g.lookAt = world.time + RAIL_GUN.lookS;
  const r = reachOf(world, u);
  if (book || target) {
    const at = book ? book.at : target!.pos;
    if (bears(u, at)) return;
    const to = bestPost(world, u, r, [{ pos: at, v: 1 }]);
    if (to) go(world, u, r, to);
    return;
  }
  if (u.manual) return;
  const ms = squares(marks(u));
  const hit = u.setup === 'set' && world.time - u.lastDamagedAt < 20;
  const near = enemyDistance(world, f.id, u.pos) < row.enemyM * 0.6;
  const known = u.setup === 'set' && g.fired >= row.volley;
  const idle = u.setup !== 'set' || (world.time - Math.max(g.since, u.lastFiredAt) > RAIL_GUN.idleS && covers(u, u.pos, ms) < 0.3 * ms.reduce((n, m) => n + m.v, 0));
  if (!hit && !near && !known && !idle) return;
  // (well away from where it has shown itself; where the railway is short, the next siding)
  const to = hit || known ? bestPost(world, u, r, ms, RAIL_GUN.awayM) ?? bestPost(world, u, r, ms, RAIL_GUN.apartM) : bestPost(world, u, r, ms);
  // (the place it stands at is still the best)
  if (to && !hit && !known && u.setup === 'set' && to.line === g.line && Math.abs(to.s - g.s) < RAIL_GUN.apartM) return;
  if (to) { go(world, u, r, to); return; }
  if (known) g.fired = 1; // (there is no other place: it stays, and counts anew)
  // (nothing to fire at, or nowhere to fire from: out of the enemy's way, back in the yard)
  const yard = near ? yardPos(world, f) : null;
  if (yard && wayM(world, u, r, yard) < Infinity && wayM(world, u, r, yard) > 30) goPlain(world, u, r, yard);
}

/** To a place on the line, where it is not laid. */
function goPlain(world: World, u: Unit, r: Reach, to: TrackPos): void {
  const g = u.railGun!;
  g.legs = legsTo(world, u, r, to);
  leave(u);
}

function yardPos(world: World, f: Faction): TrackPos | null {
  const st = world.transport!;
  const s = st.stations.find((x) => x.placeIdx === -1 - f.cityIdx);
  const id = s?.lines.find((x) => st.lines[x].owner === f.id);
  if (!s || id === undefined) return null;
  return { line: id, s: st.lines[id].a === s.id ? 0 : st.lines[id].len };
}

/** Shells come by rail: as long as its line is ours it is loaded, shell by shell, and mended at a station of ours. */
function serve(world: World, f: Faction, u: Unit, linked: boolean): void {
  if (!linked) return;
  const row = rowOf(u);
  if (u.ammo < 1) {
    // (the magazine is filled twice as fast as it is fired)
    const part = Math.min(1 - u.ammo, (2 * u.primary!.ammoCost) / u.primary!.interval);
    const m = (part / u.primary!.ammoCost) * row.shellM;
    if (freeM(f) >= m && trySpend(f, 0, m).ok) u.ammo = Math.min(1, u.ammo + part);
  }
  if (u.hp < u.def.maxHp && u.setup !== 'set' && world.transport!.stations.some((s) => dist(s.pos, u.pos) < RAIL_GUN.stationM && stationOwner(world, s) === f.id)) u.hp = Math.min(u.def.maxHp, u.hp + u.def.maxHp * RAIL_GUN.mendShare);
}

/** What the player has told it to shell, while it is known; the order stands as long as the target lives (it is fired at only when one of ours sees it: `shoot`). */
function focusOf(world: World, f: Faction, u: Unit): Unit | null {
  if (u.manual?.type !== 'focus') return null;
  const t = world.unitAlive(u.manual.targetId);
  if (!t || world.inPact(f.id, t.owner)) { u.manual = null; return null; }
  return world.knows(f.id, t) ? t : null;
}

/** A line is lost while the gun stands in a station of it: it is on the next line there that is still ours. */
function seat(world: World, u: Unit, l: RailLine): RailLine {
  const st = world.transport!;
  const g = u.railGun!;
  if (l.owner === u.owner || (g.s > 1 && g.s < l.len - 1)) return l;
  const at = g.s <= 1 ? l.a : l.b;
  const id = st.stations[at].lines.find((x) => st.lines[x].owner === u.owner);
  if (id === undefined) return l;
  g.line = id;
  g.s = st.lines[id].a === at ? 0 : st.lines[id].len;
  return st.lines[id];
}

/** The player's way is gone on with: after a line on it was cut, or from one named place to the next. True: it is under way. */
function pursue(world: World, u: Unit, linked: boolean): boolean {
  const g = u.railGun!;
  const t = u.manual;
  if (!linked || world.time < g.lookAt) return false;
  let next: ManualTask | null = null;
  if (t?.type === 'move' || t?.type === 'retreat') {
    const yard = t.type === 'retreat' ? railYard(world, world.factions[u.owner]) : null;
    const to = t.type === 'move' ? t.dest : yard;
    if (!to) return false;
    if (dist(u.pos, to) > RAIL_GUN.thereM) next = t;
    else if (u.queue.length > 0) next = u.queue.shift()!;
    else if (t.type === 'retreat') u.manual = { type: 'hold', pos: { ...u.pos } };
    else if (u.setup === 'packed') next = t;
  } else if (u.queue.length > 0 && t?.type !== 'focus') next = u.queue.shift()!;
  if (!next) return false;
  g.lookAt = world.time + RAIL_GUN.lookS;
  u.manual = next;
  return carryOut(world, u, next, []);
}

/** The gun is swung to what is worth a shell, and fires when it points there. */
function shoot(world: World, f: Faction, u: Unit, book: RailBook | null, target: Unit | null, marks: (u: Unit) => readonly Mark[]): boolean {
  const g = u.railGun!;
  const row = rowOf(u);
  const was = g.aim;
  let at: V2 | null = null;
  g.aim = null;
  if (book) {
    const wait = book.from === undefined || world.time < book.from;
    const can = (p: V2): boolean => bears(u, p) && safe(world, f, u, p);
    if (wait) {
      // (not opened yet, and nobody has said when: meanwhile it fires for itself from where it stands)
      if (book.from === undefined) at = bestAim(world, f, u, row, marks(u));
      if (!at) {
        g.aim = { ...book.at };
        u.status = 'status.rail.booked';
        return false;
      }
    } else if (was && dist(was, book.at) <= book.spread && can(was)) at = was;
    else {
      const a = world.rngScatter.range(0, Math.PI * 2);
      const d = book.spread * Math.sqrt(world.rngScatter.range(0, 1));
      const p = { x: book.at.x + Math.cos(a) * d, z: book.at.z + Math.sin(a) * d };
      if (can(p)) at = p;
    }
  } else if (target) {
    // (only at what one of ours sees, as everybody: a target that is out of sight keeps the order waiting)
    if (shellable(world, f.id, target) && bears(u, target.pos) && safe(world, f, u, target.pos)) at = { ...target.pos };
  } else at = bestAim(world, f, u, row, marks(u));
  if (!at) return false;
  g.aim = at;
  g.face = null;
  if (u.cooldown1 > 0 || Math.abs(angleDiff(u.turret, headingTo(u.pos, at))) > RAIL_GUN.aimDeg * DEG) return false;
  const seen = placeSeen(world, f.id, at);
  if (!fireAtPlace(world, u, u.primary!, { ...at }, placeSigma(dist(u.pos, at), seen, false, 0, u.primary!.id))) return false;
  u.cooldown1 = u.primary!.interval;
  g.fired++;
  g.aim = null;
  // (the big ones are few and far from the camera: its side hears of the first shell from each place)
  if (g.fired === 1 && row.tells) world.note(f.id, 'log.railFires', { unit: u.def.id, x: Math.round(u.pos.x), z: Math.round(u.pos.z) }, 'info');
  return true;
}

/** Our own troops are kept so far from the aim (m). */
export const railDangerM = (u: Unit, range: number): number => indirectRow(u.primary!.id).safeM + 2.45 * (indirectRow(u.primary!.id).sigma.base + indirectRow(u.primary!.id).sigma.perRange * range);
const safe = (world: World, f: Faction, u: Unit, p: V2): boolean => { const r = railDangerM(u, dist(u.pos, p)); return !friendWithin(world, f.id, p, r) && clearAhead(world, f.id, p, r, rowOf(u).aheadS); };

function bestAim(world: World, f: Faction, u: Unit, row: RailGunRow, all: readonly Mark[]): V2 | null {
  const ms = all.filter((m) => inRange(u, u.pos, m.pos));
  const tries: { p: V2; v: number }[] = [];
  for (const m of ms) {
    let v = 0;
    let x = 0;
    let z = 0;
    for (const o of ms) if (Math.abs(o.pos.x - m.pos.x) < row.noneM && dist(o.pos, m.pos) < row.noneM) { v += o.v; x += o.pos.x * o.v; z += o.pos.z * o.v; }
    // (what lies ahead of the barrel first: it does not swing to and fro)
    if (v >= row.minWorth) { const p = { x: x / v, z: z / v }; tries.push({ p, v: v * (1 - (RAIL_GUN.swingCost * Math.abs(angleDiff(u.turret, headingTo(u.pos, p)))) / Math.PI) }); }
  }
  tries.sort((a, b) => b.v - a.v || a.p.x - b.p.x || a.p.z - b.p.z);
  let n = 0;
  for (const t of tries) {
    if (n++ >= RAIL_GUN.tries) break;
    if (gainAt(ms, t.p, row) >= row.minWorth && safe(world, f, u, t.p) && arcFrom(world, u.primary!, muzzleAt(world, row, u.pos, headingTo(u.pos, t.p)), t.p)) return t.p;
  }
  return null;
}

// ---------------------------------------------------------------- bookings

/**
 * The booking this gun serves: those of the player first, then the one it is on, then the oldest; one it can not reach is not for it. A gun he
 * has placed, or told to hold, serves only his own, from where it stands; one he has given another order serves none.
 */
function bookFor(world: World, f: Faction, u: Unit): RailBook | null {
  const g = u.railGun!;
  const placed = u.manual?.type === 'move' || u.manual?.type === 'hold';
  const list = (f.railBooks ?? []).filter((b) => !u.manual || (placed && b.byPlayer));
  const rank = (b: RailBook): number => (b.byPlayer ? 0 : 2) + (b.id === g.book ? 0 : 1);
  list.sort((p, q) => rank(p) - rank(q) || Math.abs(p.id) - Math.abs(q.id));
  const b = list.find((x) => (x.id === g.book && !placed) || secondsTo(world, u, x.at) < x.until - world.time) ?? null;
  if ((b?.id ?? 0) !== g.book) { g.book = b?.id ?? 0; g.lookAt = 0; }
  return b;
}

/** How soon it can fire at `at` (s; Infinity: never). */
function secondsTo(world: World, u: Unit, at: V2): number {
  const g = u.railGun!;
  if (g.line < 0) return Infinity;
  const shells = u.ammo + 1e-6 >= u.primary!.ammoCost ? u.cooldown1 : u.primary!.interval;
  if (bears(u, at)) return Math.max(shells, Math.abs(angleDiff(u.turret, headingTo(u.pos, at))) / (rowOf(u).swingDeg * DEG));
  if (u.manual) return Infinity; // (the player has placed it)
  const r = reachOf(world, u);
  const to = bestPost(world, u, r, [{ pos: at, v: 1 }]);
  if (!to) return Infinity;
  const speed = u.def.speed * (world.data.rules.proposed_defaults.tempo_move_multiplier ?? 1);
  return (u.setup === 'packed' ? 0 : u.def.packSeconds) + wayM(world, u, r, to) / Math.max(0.1, speed) + u.def.setupSeconds;
}

/** What each gun of the side could do at `at`: for whoever plans a preparation. Those the player leads are left out, but for his own circle (`own`): it is also for those he has placed. */
export function railCan(world: World, f: Faction, at: V2, own = false): RailCan[] {
  return railGunsOf(world, f.id).filter((u) => !u.manual || (own && (u.manual.type === 'move' || u.manual.type === 'hold'))).map((u) => ({
    unit: u.id, inS: secondsTo(world, u, at), everyS: u.primary!.interval, rounds: Math.floor(u.ammo / u.primary!.ammoCost + 1e-6), damage: u.primary!.damage, blastM: u.primary!.blastRadius,
  })).filter((c) => c.inS < Infinity);
}

/** The guns that can reach `at` stand ready for it and shell it from `from` to `until`. The same id again: the booking is changed. */
export function bookRail(_world: World, f: Faction, b: RailBook): void {
  f.railBooks = [...(f.railBooks ?? []).filter((x) => x.id !== b.id), { ...b, at: { ...b.at } }];
}
export function cancelRail(f: Faction, id: number): void {
  if (f.railBooks) f.railBooks = f.railBooks.filter((x) => x.id !== id);
}

/** The circle a drawn shape is for the railway guns, and what they could do there: refused, or how many and how soon (reads only). */
export function railForecast(world: World, f: Faction, s: FireShape): BarrageForecast & { readonly at: V2; readonly spread: number; readonly inS: number } {
  const at = { x: (s.a.x + s.b.x) / 2, z: (s.a.z + s.b.z) / 2 };
  const spread = Math.min(RAIL_GUN.maxSpreadM, Math.max(s.halfW, dist(s.a, s.b) / 2));
  const guns = railGunsOf(world, f.id);
  const can = railCan(world, f, at, true);
  const near = guns.filter((u) => can.some((c) => c.unit === u.id));
  const danger = near.reduce((m, u) => Math.min(m, railDangerM(u, dist(u.pos, at))), Infinity);
  const refused: FireFail | null = guns.length === 0 ? 'NO_GUNS' : can.length === 0 ? 'OUT_OF_RANGE' : friendWithin(world, f.id, at, danger) ? 'TOO_CLOSE' : null;
  const seen = placeSeen(world, f.id, at);
  return {
    at, spread, inS: can.reduce((m, c) => Math.min(m, c.inS), Infinity), refused, reach: can.length > 0, guns: guns.length, inRange: can.length, rounds: can.reduce((n, c) => n + c.rounds, 0), sp: 0,
    sigma: near.length > 0 ? placeSigma(near[0].primary!.range * 0.7, seen, false, 0, near[0].primary!.id) : 0, seen,
  };
}

/** The player names a place: every gun that can get to it shells it for a while. */
export function orderRailFire(world: World, f: Faction, s: FireShape): FireFail | null {
  if (![s.a, s.b].every((p) => Number.isFinite(p.x) && Number.isFinite(p.z)) || !Number.isFinite(s.halfW)) return 'BAD_VALUE';
  const c = railForecast(world, f, s);
  if (!world.terrain.inBounds(c.at.x, c.at.z)) return 'OUT_OF_BOUNDS';
  if (c.refused) return c.refused;
  // (numbers below none: they never meet those of the preparation)
  bookRail(world, f, { id: -world.newId(), at: c.at, spread: c.spread, from: world.time, until: world.time + c.inS + RAIL_GUN.playerFireS, byPlayer: true });
  return null;
}

// ---------------------------------------------------------------- the player's hand, and the HQ's number

/** An order of the player's to guns; `queue`: after what they are at. Returns how many can not. */
export function orderRailGuns(world: World, guns: readonly Unit[], order: 'move' | 'hold' | 'face' | 'retreat' | 'resume', pos?: V2, queue = false): number {
  let left = 0;
  const taken: V2[] = [];
  for (const u of guns) {
    const g = u.railGun!;
    if (order === 'resume') { u.manual = null; u.queue = []; g.face = null; g.lookAt = 0; continue; }
    const task: ManualTask = order === 'move' && pos ? { type: 'move', dest: { ...pos }, arrivedAt: null, hold: true }
      : order === 'retreat' ? { type: 'retreat' }
      : order === 'face' && pos ? { type: 'hold', pos: { ...u.pos }, facing: headingTo(u.pos, pos) }
      : { type: 'hold', pos: { ...u.pos } };
    if (queue && u.manual && u.queue.length < world.data.rules.manual_control.max_queued_commands) { u.queue.push(task); continue; }
    if (!carryOut(world, u, task, taken)) { left++; continue; }
    u.manual = task;
    u.queue = [];
    g.lookAt = 0;
  }
  return left;
}

/** The gun sets about `task`; false: it can not (nothing has changed then). A place becomes the one on the line it goes to; `taken`: those of the others it was ordered with. */
function carryOut(world: World, u: Unit, task: ManualTask, taken: V2[]): boolean {
  const g = u.railGun!;
  const f = world.factions[u.owner];
  const l = world.transport?.lines[g.line];
  if (!l) return false;
  seat(world, u, l);
  if (task.type === 'hold') {
    settle(world, u, task.facing);
    return true;
  }
  const r = reachOf(world, u);
  if (task.type === 'retreat') {
    const yard = yardPos(world, f);
    if (!yard || wayM(world, u, r, yard) === Infinity) return false;
    goPlain(world, u, r, yard);
    return true;
  }
  if (task.type !== 'move') return false;
  // (the places along the line, nearest to the click first: each gun its own)
  const near = postsOf(world).filter((q) => dist(q.p, task.dest) <= RAIL_GUN.clickM && wayM(world, u, r, q) < Infinity && !taken.some((t) => dist(t, q.p) < RAIL_GUN.apartM * 0.6));
  near.sort((a, b) => dist(a.p, task.dest) - dist(b.p, task.dest) || a.line - b.line || a.s - b.s);
  for (const q of near) {
    const heading = facing(world, u, q.p);
    taken.push(q.p);
    go(world, u, r, { line: q.line, s: q.s, heading });
    task.dest = { ...q.p };
    return true;
  }
  return false;
}

/** It stops where it is and is laid there, on a siding or on the line (not on a bridge: there it waits); one that is laid turns its mounting to `toward`. */
function settle(world: World, u: Unit, toward?: number): void {
  const g = u.railGun!;
  const l = world.transport!.lines[g.line];
  if (u.setup === 'set') {
    if (toward === undefined) return;
    g.aim = null;
    g.face = toward;
    return;
  }
  const heading = toward ?? (u.setup === 'setting' && g.goal ? g.goal.heading : facing(world, u, u.pos));
  halt(world, u);
  if (!dryAt(world, l, g.s)) return;
  g.goal = { line: g.line, s: g.s, heading, siding: g.at };
  if (u.setup !== 'setting') g.legs = [{ line: g.line, s: g.s }];
}

/** The way a gun at `p` faces when nobody says where: the nearest place of an enemy's. */
function facing(world: World, u: Unit, p: V2): number {
  let best: V2 | null = null;
  for (const f of world.factions) if (f.alive && world.isHostile(u.owner, f.id)) { const q = world.hqPos(f.id); if (!best || dist(q, p) < dist(best, p)) best = q; }
  for (const o of world.objectives) if (o.owner >= 0 && world.isHostile(u.owner, o.owner) && (!best || dist(o.pos, p) < dist(best, p))) best = o.pos;
  return best ? headingTo(p, best) : u.heading;
}

/** How many of a gun the HQ wants to stand (groupProduction.targetArmy): none without a railway at the capital; the big ones when the smaller ones stand. `may`: a type that is built at all now (one he has switched off is not waited for). */
export function railGunsWanted(world: World, f: Faction, id: string, have: (id: string) => number, may: (id: string) => boolean = () => true): number {
  const row = RAIL_GUNS[id];
  if (!row || !railYard(world, f)) return 0;
  // (one of each first, the small one before the large; then the second ones)
  const upTo = RAIL_GUN_IDS.indexOf(id);
  const lacks = RAIL_GUN_IDS.filter((x) => have(x) < 1 && may(x));
  if (lacks.some((x) => RAIL_GUN_IDS.indexOf(x) < upTo)) return 0;
  if (lacks.length > 0) return 1;
  return Math.min(row.auto, row.most);
}
