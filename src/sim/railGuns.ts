import { friendWithin, placeSeen, placeSigma, type BarrageForecast } from './fireMission';
import type { FireFail, FireShape } from './fireTable';
import { arcFrom, fireAtPlace } from './combat';
import { trySpend } from './economy';
import { enemyDistance } from './frontai';
import { clearAhead, gainAt, marksOf, type Mark } from './groups/salvoPlan';
import { indirectRow } from './indirectTable';
import { freeM } from './purse';
import { pathS, pointAlong, stationOwner } from './rail';
import { isRailGun, RAIL_GUN, RAIL_GUNS, railGunRow, type RailBook, type RailCan, type RailGunRow, type TrackPos } from './railGunTable';
import { Ground } from './terrain';
import type { RailLine } from './transportstate';
import type { Faction, ManualTask, Unit } from './types';
import { angleDiff, DEG, dist, headingTo, turnToward, type V2 } from './vec';
import type { World } from './world';

/**
 * THE RAILWAY GUNS (docs/RAIL_GUNS.md): the one answer to where they stand, when they move and what they fire at. They are units like others
 * (they are seen, hit and mended, and cost room), but they are in no battle group and leave the rails never: nothing but this file moves
 * them or fires them. They run on the lines of their own side (transport.lines) at their own pace and fire from a spur beside the track.
 *
 *   ON THE WAY    along the line; a line that is cut or lost holds them where they are
 *   LAYING        the carriage is run onto its spur and faced (units.csv setup_seconds)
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
  if (to.line === g.line && Math.abs(to.s - g.s) <= m) return [to];
  const out: TrackPos[] = [to];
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

/** Where the middle of the carriage is when it fires from beside metre `s` of the line toward `heading`. */
export function spurAt(l: RailLine, s: number, heading: number, row: RailGunRow): V2 {
  const p = pointAlong(l.pts, l.cum, s);
  const q = pointAlong(l.pts, l.cum, Math.min(l.len, s + 6));
  const o = pointAlong(l.pts, l.cum, Math.max(0, s - 6));
  const along = Math.atan2(q.z - o.z, q.x - o.x);
  const side = Math.sin(heading - along) >= 0 ? 1 : -1;
  const off = RAIL_GUN.spurM + (Math.abs(Math.sin(heading - along)) * row.lengthM) / 2;
  return { x: p.x - Math.sin(along) * off * side, z: p.z + Math.cos(along) * off * side };
}

/** Can the carriage stand at `p` facing `heading`: dry, level, nothing built there? */
function standsFree(world: World, p: V2, heading: number, row: RailGunRow): boolean {
  const t = world.terrain;
  for (const k of [-0.5, -0.25, 0, 0.25, 0.5]) for (const w of [-2.5, 2.5]) {
    const x = p.x + Math.cos(heading) * row.lengthM * k - Math.sin(heading) * w;
    const z = p.z + Math.sin(heading) * row.lengthM * k + Math.cos(heading) * w;
    if (!t.inBounds(x, z) || t.buildingH(x, z) > 0) return false;
    const g = t.groundAt(x, z);
    if (g === Ground.Water || g === Ground.Ford) return false;
  }
  return t.slopeAt(p.x, p.z) <= RAIL_GUN.spurDeg;
}

interface Post { readonly line: number; readonly s: number; readonly p: V2 }
const posts = new WeakMap<World, { v: number; list: Post[] }>();
/** The places along all lines a gun could stand beside (reckoned anew when a line is added). */
function postsOf(world: World): readonly Post[] {
  const st = world.transport!;
  let c = posts.get(world);
  if (c && c.v === st.lines.length) return c.list;
  c = { v: st.lines.length, list: [] };
  const t = world.terrain;
  for (const l of st.lines) for (let s = RAIL_GUN.stationM; s <= l.len - RAIL_GUN.stationM; s += RAIL_GUN.stepM) {
    const p = pointAlong(l.pts, l.cum, s);
    const i = Math.round(p.x / t.cell);
    const j = Math.round(p.z / t.cell);
    if (Number.isNaN(t.waterSurface[j * t.nx + i])) c.list.push({ line: l.id, s, p });
  }
  posts.set(world, c);
  return c.list;
}

const inRange = (u: Unit, from: V2, p: V2): boolean => { const d = dist(from, p); return d >= u.primary!.minRange * 1.02 && d <= u.primary!.range * RAIL_GUN.reach; };
type Goal = Pick<Mark, 'pos' | 'v'>;
const covers = (u: Unit, from: V2, ms: readonly Goal[]): number => ms.reduce((n, m) => n + (inRange(u, from, m.pos) ? m.v : 0), 0);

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

/** The best place to shell `ms` from that the gun can get to; `away`: not where it is. Null: none. */
function bestPost(world: World, u: Unit, r: Reach, ms: readonly Goal[], away: boolean): { line: number; s: number; heading: number } | null {
  const row = rowOf(u);
  const g = u.railGun!;
  const all = ms.reduce((n, m) => n + m.v, 0);
  if (all <= 0) return null;
  const others = railGunsOf(world, u.owner).filter((o) => o !== u).map((o) => goalPos(world, o));
  const tries: { q: Post; v: number }[] = [];
  for (const q of postsOf(world)) {
    const m = wayM(world, u, r, q);
    if (m === Infinity || (away && dist(q.p, u.pos) < RAIL_GUN.awayM) || enemyDistance(world, u.owner, q.p) < row.enemyM || others.some((o) => dist(o, q.p) < RAIL_GUN.apartM)) continue;
    const v = covers(u, q.p, ms) / all;
    if (v > 0) tries.push({ q, v: v - m / RAIL_GUN.travelM - (g.used.some((x) => dist(x, q.p) < RAIL_GUN.awayM / 2) ? RAIL_GUN.usedCost : 0) });
  }
  tries.sort((a, b) => b.v - a.v || a.q.line - b.q.line || a.q.s - b.q.s);
  for (const { q } of tries.slice(0, RAIL_GUN.tries)) {
    const to = ms.find((m) => inRange(u, q.p, m.pos))!;
    const heading = headingTo(q.p, to.pos);
    const p = spurAt(world.transport!.lines[q.line], q.s, heading, row);
    if (standsFree(world, p, heading, row) && arcFrom(world, u.primary!, muzzleAt(world, row, p, heading), to.pos)) return { line: q.line, s: q.s, heading };
  }
  return null;
}

/** The muzzle of a gun that stands at `p` facing `heading`. */
export const muzzleAt = (world: World, row: RailGunRow, p: V2, heading: number): { x: number; y: number; z: number } => ({ x: p.x + Math.cos(heading) * row.muzzleM, y: world.terrain.heightAt(p.x, p.z) + row.muzzleUpM, z: p.z + Math.sin(heading) * row.muzzleM });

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
    u.setupTimer -= world.dt;
    if (u.setup === 'setting' && g.goal) {
      // (the carriage is run onto its spur and swung round while it is being laid)
      const p = spurAt(l, g.s, g.goal.heading, rowOf(u));
      const k = Math.min(1, world.dt / Math.max(world.dt, u.setupTimer + world.dt));
      place(world, u, { x: u.pos.x + (p.x - u.pos.x) * k, z: u.pos.z + (p.z - u.pos.z) * k }, u.heading + angleDiff(u.heading, g.goal.heading) * k);
    } else if (u.setup === 'packing') {
      const p = pointAlong(l.pts, l.cum, g.s);
      const k = Math.min(1, world.dt / Math.max(world.dt, u.setupTimer + world.dt));
      place(world, u, { x: u.pos.x + (p.x - u.pos.x) * k, z: u.pos.z + (p.z - u.pos.z) * k }, u.heading + angleDiff(u.heading, alongAt(l, g.s, u.heading)) * k);
    }
    if (u.setupTimer > 0) return;
    if (u.setup === 'packing') { u.setup = 'packed'; return; }
    u.setup = 'set';
    g.since = world.time;
    g.fired = 0;
    g.goal = null;
    return;
  }
  if (u.setup === 'set' || g.legs.length === 0) return;
  const leg = g.legs[0];
  const on = st.lines[leg.line];
  // (the line ahead was cut or lost: it stands until there is another way)
  if (on.owner !== u.owner) { g.legs = []; g.goal = null; g.lookAt = world.time; return; }
  if (leg.line !== g.line) { g.s = nearerEnd(on, u.pos); g.line = leg.line; }
  const step = u.def.speed * (world.data.rules.proposed_defaults.tempo_move_multiplier ?? 1) * world.dt;
  const left = leg.s - g.s;
  g.s = Math.abs(left) <= step ? leg.s : g.s + Math.sign(left) * step;
  const p = pointAlong(on.pts, on.cum, g.s);
  const want = Math.abs(left) > 0.01 ? headAt(on, g.s) + (left > 0 ? 0 : Math.PI) : u.heading;
  // (it may run backward: a carriage does not turn round on the line)
  const back = Math.abs(angleDiff(u.heading, want)) > Math.PI / 2;
  place(world, u, p, turnToward(u.heading, back ? want + Math.PI : want, 40 * DEG * world.dt));
  u.moving = Math.abs(left) > 0.01;
  u.speedNow = u.moving ? u.def.speed : 0;
  if (Math.abs(leg.s - g.s) < 0.01) {
    g.legs.shift();
    if (g.legs.length === 0 && g.goal) { u.setup = 'setting'; u.setupTimer = u.def.setupSeconds; }
  }
}

const nearerEnd = (l: RailLine, p: V2): number => (dist(l.pts[0], p) <= dist(l.pts[l.pts.length - 1], p) ? 0 : l.len);
function headAt(l: RailLine, s: number): number {
  const a = pointAlong(l.pts, l.cum, Math.max(0, s - 5));
  const b = pointAlong(l.pts, l.cum, Math.min(l.len, s + 5));
  return Math.atan2(b.z - a.z, b.x - a.x);
}
/** The way of the track at `s` that is nearer to `heading`. */
function alongAt(l: RailLine, s: number, heading: number): number {
  const h = headAt(l, s);
  return Math.abs(angleDiff(heading, h)) <= Math.PI / 2 ? h : h + Math.PI;
}

function place(world: World, u: Unit, p: V2, heading: number): void {
  u.pos.x = p.x;
  u.pos.z = p.z;
  u.heading = u.turret = Math.atan2(Math.sin(heading), Math.cos(heading));
  const t = world.terrain;
  const w = t.waterSurface[Math.min(t.nz - 1, Math.max(0, Math.round(p.z / t.cell))) * t.nx + Math.min(t.nx - 1, Math.max(0, Math.round(p.x / t.cell)))];
  const y = t.heightAt(p.x, p.z);
  u.y = Number.isNaN(w) ? y : Math.max(y, w + 1.2); // (over a river it is on the deck: railField.ts)
}

/** Off to `to`, from wherever it is. */
function go(world: World, u: Unit, r: Reach, to: { line: number; s: number; heading: number }): void {
  const g = u.railGun!;
  g.legs = legsTo(world, u, r, to);
  g.goal = to;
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
    for (const u of guns) thinkGun(world, f, u, marks);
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
  const linked = l.owner === f.id;
  serve(world, f, u, linked);
  const book = bookFor(world, f, u);
  if (u.setup === 'packing' || u.setup === 'setting') { u.status = u.setup === 'setting' ? 'status.rail.laying' : 'status.rail.leaving'; return; }
  if (u.setup === 'packed' && g.legs.length > 0) { u.status = 'status.rail.moving'; return; }
  u.status = u.ammo < u.primary!.ammoCost ? 'status.rail.noShells' : u.setup === 'set' ? 'status.rail.ready' : linked ? 'status.rail.waiting' : 'status.rail.cutOff';

  const target = book ? null : focusOf(world, f, u);
  if (u.setup === 'set') {
    if (u.cooldown1 <= 0 && u.ammo + 1e-6 >= u.primary!.ammoCost && shoot(world, f, u, book, target, marks)) { u.status = 'status.rail.firing'; return; }
    // Its own word whether to stay: the player's gun does, one with work does.
    if (u.manual?.type === 'move' || u.manual?.type === 'hold') return;
  }
  if (world.time < g.lookAt || !linked) return;
  g.lookAt = world.time + RAIL_GUN.lookS;
  const r = reachOf(world, u);
  if (book || target) {
    const at = book ? book.at : target!.pos;
    if (u.setup === 'set' && inRange(u, u.pos, at)) return;
    const to = bestPost(world, u, r, [{ pos: at, v: 1 }], false);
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
  const to = bestPost(world, u, r, ms, hit || known);
  // (the place it stands at is still the best)
  if (to && u.setup === 'set' && to.line === g.line && Math.abs(to.s - g.s) < RAIL_GUN.apartM) return;
  if (to) { go(world, u, r, to); return; }
  if (known) g.fired = 0; // (there is no other place: it stays)
  // (nothing to fire at, or nowhere to fire from: out of the enemy's way, back in the yard)
  const yard = near ? yardPos(world, f) : null;
  if (yard && wayM(world, u, r, yard) < Infinity && wayM(world, u, r, yard) > 30) goPlain(world, u, r, yard);
}

/** To a place on the line, without a spur. */
function goPlain(world: World, u: Unit, r: Reach, to: TrackPos): void {
  go(world, u, r, { ...to, heading: 0 });
  u.railGun!.goal = null;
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

/** What the player has told it to shell, while it is known. */
function focusOf(world: World, f: Faction, u: Unit): Unit | null {
  if (u.manual?.type !== 'focus') return null;
  const t = world.unitAlive(u.manual.targetId);
  if (t && world.knows(f.id, t)) return t;
  u.manual = null;
  return null;
}

/** One shell, if there is anything it is worth. */
function shoot(world: World, f: Faction, u: Unit, book: RailBook | null, target: Unit | null, marks: (u: Unit) => readonly Mark[]): boolean {
  const row = rowOf(u);
  let at: V2 | null = null;
  if (book) {
    if (book.from === undefined || world.time < book.from) { u.status = 'status.rail.booked'; return false; }
    const a = world.rngScatter.range(0, Math.PI * 2);
    const d = book.spread * Math.sqrt(world.rngScatter.range(0, 1));
    const p = { x: book.at.x + Math.cos(a) * d, z: book.at.z + Math.sin(a) * d };
    if (inRange(u, u.pos, p) && safe(world, f, u, p)) at = p;
  } else if (target) {
    if (inRange(u, u.pos, target.pos) && safe(world, f, u, target.pos)) at = target.pos;
  } else at = bestAim(world, f, u, row, marks(u));
  if (!at) return false;
  const seen = placeSeen(world, f.id, at);
  if (!fireAtPlace(world, u, u.primary!, { ...at }, placeSigma(dist(u.pos, at), seen, false, 0, u.primary!.id))) return false;
  u.cooldown1 = u.primary!.interval;
  u.railGun!.fired++;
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
    if (v >= row.minWorth) tries.push({ p: { x: x / v, z: z / v }, v });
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

/** The booking this gun serves: those of the player first, then the oldest; one it can not reach is not for it. */
function bookFor(world: World, f: Faction, u: Unit): RailBook | null {
  const g = u.railGun!;
  const list = u.manual ? [] : f.railBooks ?? [];
  const b = list.find((x) => x.id === g.book) ?? [...list].sort((p, q) => Number(q.byPlayer ?? false) - Number(p.byPlayer ?? false) || p.id - q.id).find((x) => secondsTo(world, u, x.at) < x.until - world.time) ?? null;
  if ((b?.id ?? 0) !== g.book) { g.book = b?.id ?? 0; g.lookAt = 0; }
  return b;
}

/** How soon it can fire at `at` (s; Infinity: never). */
function secondsTo(world: World, u: Unit, at: V2): number {
  const g = u.railGun!;
  if (g.line < 0) return Infinity;
  const shells = u.ammo + 1e-6 >= u.primary!.ammoCost ? u.cooldown1 : u.primary!.interval;
  if (u.setup === 'set' && inRange(u, u.pos, at)) return shells;
  const r = reachOf(world, u);
  const to = bestPost(world, u, r, [{ pos: at, v: 1 }], false);
  if (!to) return Infinity;
  const speed = u.def.speed * (world.data.rules.proposed_defaults.tempo_move_multiplier ?? 1);
  return (u.setup === 'packed' ? 0 : u.def.packSeconds) + wayM(world, u, r, to) / Math.max(0.1, speed) + u.def.setupSeconds;
}

/** What each gun of the side could do at `at`: for whoever plans a preparation. Those the player leads are left out. */
export function railCan(world: World, f: Faction, at: V2): RailCan[] {
  return railGunsOf(world, f.id).filter((u) => !u.manual).map((u) => ({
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
  const can = railCan(world, f, at);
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

/** An order to guns: a place on the line near the click (they stand there and fire at what they reach), the yard, or back to the HQ. Returns how many can not. */
export function orderRailGuns(world: World, guns: readonly Unit[], order: 'move' | 'hold' | 'retreat' | 'resume', pos?: V2): number {
  let left = 0;
  const taken: V2[] = [];
  for (const u of guns) {
    const g = u.railGun!;
    if (order === 'resume') { u.manual = null; g.lookAt = 0; continue; }
    if (order === 'hold') { u.manual = { type: 'hold', pos: { ...u.pos } }; continue; }
    const f = world.factions[u.owner];
    const r = g.line >= 0 ? reachOf(world, u) : null;
    const yard = order === 'retreat' ? yardPos(world, f) : null;
    if (!r || (order === 'retreat' && !yard)) { left++; continue; }
    if (yard) {
      if (wayM(world, u, r, yard) === Infinity) { left++; continue; }
      goPlain(world, u, r, yard);
      const l = world.transport!.lines[yard.line];
      u.manual = { type: 'hold', pos: pointAlong(l.pts, l.cum, yard.s) };
      continue;
    }
    // (the places beside the track, nearest to the click first: each gun its own)
    const row = rowOf(u);
    const to = postsOf(world).filter((q) => pos && dist(q.p, pos) <= RAIL_GUN.clickM && wayM(world, u, r, q) < Infinity && !taken.some((t) => dist(t, q.p) < RAIL_GUN.apartM * 0.6))
      .sort((a, b) => dist(a.p, pos!) - dist(b.p, pos!)).map((q) => ({ q, heading: facing(world, u, q.p) })).find(({ q, heading }) => standsFree(world, spurAt(world.transport!.lines[q.line], q.s, heading, row), heading, row));
    if (!to) { left++; continue; }
    taken.push(to.q.p);
    go(world, u, r, { line: to.q.line, s: to.q.s, heading: to.heading });
    const task: ManualTask = { type: 'move', dest: { ...to.q.p }, arrivedAt: null, hold: true };
    u.manual = task;
    g.lookAt = 0;
  }
  return left;
}

/** The way a gun at `p` faces when nobody says where: the nearest place of an enemy's. */
function facing(world: World, u: Unit, p: V2): number {
  let best: V2 | null = null;
  for (const f of world.factions) if (f.alive && world.isHostile(u.owner, f.id)) { const q = world.hqPos(f.id); if (!best || dist(q, p) < dist(best, p)) best = q; }
  for (const o of world.objectives) if (o.owner >= 0 && world.isHostile(u.owner, o.owner) && (!best || dist(o.pos, p) < dist(best, p))) best = o.pos;
  return best ? headingTo(p, best) : u.heading;
}

/** How many of a gun the HQ wants to stand (groupProduction.targetArmy): none without a railway at the capital; the big ones when the smaller ones stand. */
export function railGunsWanted(world: World, f: Faction, id: string, have: (id: string) => number): number {
  const row = RAIL_GUNS[id];
  if (!row || !railYard(world, f)) return 0;
  if (id === 'rail_gun_heavy' && have('rail_gun_light') < 1) return 0;
  if (id === 'rail_gun_super' && have('rail_gun_heavy') < 1) return 0;
  return Math.min(row.auto, row.most);
}
