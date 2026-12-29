import { placeContested, placeOwner, stockCap } from '../settlements';
import type { Faction, Place, Unit } from '../types';
import { angleDiff, dist, headingTo, segDist, type V2 } from '../vec';
import type { World } from '../world';
import { groupById } from '../groups/battleGroups';
import { SEA_NAV, beside, stopLength, arrived, halt, nearestWater, sail, sameSea, topSpeed, type Danger } from './seaNav';
import { SEA_SUPPLY, board, callTrucks, dangersFor, landTrucks, shipCapacity, trucksFor } from './seaSupply';
import { SQUAD, beat, squadOf, squadWorth } from './squads';
import { approach } from './seaLink';
import { equip } from './shipAir';
import { liftSecond } from './seaLift';
import { SEA_TRADE, leaveMap, unloadTrade } from './seaTrade';
import { BATTERY, dived, forbidden, harbourOf, hullGap, loadsOf, navyOf, seaRange, type ShipTask } from './ships';

/**
 * CARRYING OUT WHAT A SHIP WAS TOLD: fleetPlan.ts (or the player: commands/navy.ts) says what, this file where it sails, when it loads and
 * lands, and when the task is over. It is the only one that gives a ship a way (seaNav.sail) and moves cargo and trucks.
 */
export const NAVAL_EXEC = {
  /** At a port: this near its berth it loads (m), this near its mouth a ship is repaired and fed (m), this near its berth it stands in the queue for it (m); who waits lies so far to one side of the way in (m). */
  berthM: 42, roadsM: 420, waitingM: 500, fairwayM: 85,
  repairShare: 0.01,
  /** A warship fights at this share of its range, and looks again where to after this long (s). */
  fightAt: 0.78, steerS: 3,
  /** Salvos at a place the player has named, before what he has told her to do next. */
  salvos: 14,
  /** An escort keeps this far from its ward, off her bows or quarters (m). */
  escortM: 160,
  /** A ship that lies in the shot of an enemy it cannot reach stands on for this long (s). */
  lostS: 20,
} as const;

export function setTask(world: World, u: Unit, task: ShipTask, player = false): void {
  const s = u.ship!;
  s.task = task;
  s.player = player;
  s.since = world.time;
  s.called = [];
  s.stuckS = 0;
  s.cameAt = null;
  u.thinkAt = 0;
  halt(u);
}

/** The task is over: what the player has told it to do next, else it lies still (`player`: at his disposal). */
export function endTask(world: World, u: Unit, player = false): void {
  const next = u.ship!.queue.shift();
  if (next) setTask(world, u, next, true);
  else setTask(world, u, { kind: 'hold' }, player);
}

export const placeOf = (world: World, id: string): Place | null => world.places.find((p) => p.id === id) ?? null;
const holds = (world: World, f: number, id: string): boolean => { const p = placeOf(world, id); return !!p && placeOwner(world, p) === f && !placeContested(world, p); };

/** What port a ship's task is about. */
const portOfTask = (t: ShipTask): string | null => (t.kind === 'port' || t.kind === 'load' || t.kind === 'unload' || t.kind === 'trade' ? t.place : t.kind === 'haul' ? t.dest : null);

/** The port off which an escort waits while her troop ship takes the men aboard. */
function gathersAt(world: World, t: ShipTask): string | null {
  const w = t.kind === 'escort' ? world.unitAlive(t.ship)?.ship?.task : null;
  const d = w?.kind === 'lift' ? groupById(world, w.group)?.sea : null;
  return d?.stage === 'gather' ? d.from : null;
}

/** A place to lie off port `id` (its roads): the ships there side by side, to either hand of the way into the channel and clear of the berth. */
function roads(world: World, u: Unit, id: string): V2 | null {
  const h = harbourOf(world, id);
  if (!h) return null;
  let k = 0;
  for (const o of world.ships) if (o.id < u.id && o.owner === u.owner && o.hp > 0 && o.ship && (portOfTask(o.ship.task) ?? gathersAt(world, o.ship.task)) === id) k++;
  const a = headingTo(h.quay, h.exit);
  // (one that waits for the berth far enough out to come into line with the channel)
  const out = (u.primary ? 90 : 160) + 75 * (k % 3);
  const side = (k % 2 ? 1 : -1) * (NAVAL_EXEC.fairwayM + 25 + 80 * Math.floor(k / 2));
  return nearestWater(world, { x: h.exit.x + Math.cos(a) * out - Math.sin(a) * side, z: h.exit.z + Math.sin(a) * out + Math.cos(a) * side }, 400, 24, (q) => dist(q, h.berth) > NAVAL_EXEC.berthM + 40 && Math.abs((q.z - h.exit.z) * Math.cos(a) - (q.x - h.exit.x) * Math.sin(a)) >= NAVAL_EXEC.fairwayM);
}

/** The port at whose berth ship `u` wants to lie (null: at none). */
function waitsAt(world: World, u: Unit): string | null {
  const t = u.ship!.task;
  if (t.kind !== 'lift') return t.kind === 'load' || t.kind === 'unload' || t.kind === 'trade' ? t.place : null;
  const d = groupById(world, t.group)?.sea;
  return !d ? null : d.stage === 'gather' ? d.from : d.port && d.stage === 'sail' ? d.goal : null;
}

/** Whose turn it is at a berth: a ship with troops to take or to land goes first, then who came first. */
const turnAt = (u: Unit): number => (u.ship!.task.kind === 'lift' ? -1 : u.ship!.cameAt ?? Infinity);
/** May ship `u` go to the berth of port `id` (one ship at a time)? */
function berthFree(world: World, u: Unit, id: string): boolean {
  const h = harbourOf(world, id)!;
  for (const o of world.ships) {
    if (o === u || o.hp <= 0) continue;
    // (one with nothing to do there makes way for a ship with troops)
    if (dist(o.pos, h.berth) < NAVAL_EXEC.berthM + 20 && !(turnAt(u) < 0 && o.owner === u.owner && waitsAt(world, o) !== id)) return false;
    if (o.owner !== u.owner || !o.ship || waitsAt(world, o) !== id) continue;
    const his = turnAt(o);
    const mine = turnAt(u);
    if (his < mine || (his === mine && o.id < u.id)) return false;
  }
  return true;
}

/** Brings `u` to the berth of `id`; true when it lies there. */
export function toBerth(world: World, u: Unit, id: string): boolean {
  const h = harbourOf(world, id)!;
  if (dist(u.pos, h.berth) < NAVAL_EXEC.waitingM) u.ship!.cameAt ??= world.time;
  if (dist(u.pos, h.berth) < NAVAL_EXEC.berthM) return arrived(u) || Math.abs(u.speedNow) < 1.5;
  // (another lies there for good: alongside her)
  const goal = u.ship!.goal;
  if (goal && arrived(u) && dist(goal, h.berth) < SEA_NAV.arriveM && beside(world, u, goal) && Math.abs(u.speedNow) < 1.5) return true;
  const to = berthFree(world, u, id) ? h.berth : roads(world, u, id);
  if (to && dist(u.pos, to) > SEA_NAV.arriveM * 1.2) sail(world, u, to, dangersFor(world, u.owner));
  return false;
}

/** A ship of side `f` at `at`, its bow toward `to`. */
export const launchAt = (world: World, f: Faction, type: string, at: V2, to: V2): Unit => world.spawnUnit(f.id, type, at, { facingDeg: (headingTo(at, to) * 180) / Math.PI });

/** Launch a ship at port `id` (`quiet`: nobody is told, the war has not begun). */
export function launch(world: World, f: Faction, type: string, id: string, quiet = false): Unit | null {
  const h = harbourOf(world, id);
  if (!h) return null;
  const at = nearestWater(world, h.berth, 200) ?? h.berth;
  const u = launchAt(world, f, type, at, { x: at.x + h.exit.x - h.quay.x, z: at.z + h.exit.z - h.quay.z });
  setTask(world, u, { kind: 'port', place: id });
  // (another lies at the berth, or the first of them all come out together: in the roads, where no ship lies)
  const lies = (p: V2): boolean => world.ships.some((o) => o !== u && o.hp > 0 && hullGap(u, p, u.heading, o, o.pos, SEA_NAV.hullM) !== null);
  const off = quiet || lies(at) ? nearestWater(world, roads(world, u, id) ?? at, 500, 24, (q) => sameSea(world, at, q) && !lies(q)) : null;
  if (off) { u.pos.x = u.prev.x = off.x; u.pos.z = u.prev.z = off.z; }
  equip(world, u);
  f.producedUnits++;
  if (!quiet) world.note(f.id, 'log.shipLaunched', { unit: type, x: Math.round(at.x), z: Math.round(at.z) }, 'info');
  return u;
}

/** What a full set of torpedoes takes from the port's stock (SP). */
const TORPEDO_SP = 12;
/** An aircraft in place of one she has lost: from the stock, one at a time. */
const PLANE_SP = 15;
const REPLACE_S = 20;

/** Repairs and ammunition for a ship in the roads of an own port, out of its stock. */
function service(world: World, u: Unit): void {
  for (const h of world.map.sea?.harbours ?? []) {
    if (dist(h.exit, u.pos) > NAVAL_EXEC.roadsM && dist(h.berth, u.pos) > NAVAL_EXEC.roadsM) continue;
    const p = placeOf(world, h.place);
    if (!p || !holds(world, u.owner, h.place)) continue;
    if (world.time - u.lastDamagedAt > 15 && u.hp < u.def.maxHp) u.hp = Math.min(u.def.maxHp, u.hp + u.def.maxHp * NAVAL_EXEC.repairShare);
    if (world.time - u.lastDamagedAt > 15 && Math.floor(world.time) % REPLACE_S === 0 && p.stock > PLANE_SP && equip(world, u, 1)) p.stock -= PLANE_SP;
    if (u.ship!.fish < loadsOf(u) && world.time - u.lastDamagedAt > 15 && p.stock > TORPEDO_SP) { u.ship!.fish = loadsOf(u); p.stock -= TORPEDO_SP; }
    if (u.primary && u.ammo < 1 && p.stock > 1) {
      const give = Math.min(0.02 * u.def.supplyDemand, (1 - u.ammo) * u.def.supplyDemand, p.stock);
      u.ammo = Math.min(1, u.ammo + give / u.def.supplyDemand);
      p.stock -= give;
      u.lastSuppliedAt = world.time;
    }
    return;
  }
}

/** Sail to a point that moves: a new way only when it has moved a good deal, or the old one is done. Where the only way leads through one of `dangers` she waits. */
function follow(world: World, u: Unit, to: V2, slackM: number, dangers: readonly Danger[] = []): void {
  const s = u.ship!;
  if (s.goal && !arrived(u) && dist(s.goal, to) < slackM) return;
  if (!sail(world, u, to, dangers)) return;
  if (dangers.some((h) => dist(h.pos, u.pos) > h.r && s.path.some((p, i) => i > 0 && segDist(h.pos, s.path[i - 1], p) < h.r - SEA_NAV.edgeM * 2))) halt(u);
}

/** The lead ship of a squadron waits for those of her line that have fallen behind, and goes no faster than the slowest of them. */
function leadPace(world: World, u: Unit): number {
  const q = u.ship!.player ? null : squadOf(world.factions[u.owner], u.id);
  if (!q || q.ships[0] !== u.id) return 1;
  let pace = 1;
  const top = topSpeed(world, u);
  for (const id of q.ships) {
    const o = world.unitAlive(id);
    if (!o || o === u || o.ship!.task.kind !== 'form') continue;
    pace = Math.min(pace, (topSpeed(world, o) * 0.92) / top);
    const d = dist(o.pos, u.pos);
    // (one that comes from port joins them where they are; the farther behind, the slower: a heavy ship is long in coming round)
    if (o.ship!.task.screen < 0 && d > SQUAD.lagM && d < SQUAD.lagM * SQUAD.lostK) pace = Math.min(pace, d > SQUAD.lagM * 1.6 ? SQUAD.lagPace / 2 : SQUAD.lagPace);
  }
  return pace;
}

/** Under way off a coast: to `at`, then to and fro there with the broadside to `face`; false: no way leads there. */
function toAndFro(world: World, u: Unit, at: V2, face: V2, dangers: readonly Danger[]): boolean {
  const s = u.ship!;
  const [a, b] = beat(world, at, face, dangers);
  if (dist(u.pos, at) < SQUAD.beatM * 1.6) s.pace = Math.min(s.pace, SQUAD.beatPace);
  else if (s.goal && !arrived(u) && (dist(s.goal, a) < 40 || dist(s.goal, b) < 40)) return true;
  if (s.goal && !arrived(u) && dist(s.goal, at) < SQUAD.beatM * 1.5) return true;
  const to = dist(u.pos, at) < SQUAD.beatM * 1.6 ? (dist(u.pos, a) > dist(u.pos, b) ? a : b) : (dist(u.pos, a) > dist(u.pos, b) ? b : a);
  return sail(world, u, to, dangers);
}

/**
 * Keeps ship `u` at a place that moves with ship `l`: `m` metres from her on the bearing `a` off her bow. A ship cannot stop on the spot: she steers for where that place
 * will be when she could have stopped, and her speed is that of `l`, more when she is behind, less when she is ahead of it.
 */
function keepWith(world: World, u: Unit, l: Unit, a: number, m: number, never: readonly Danger[]): void {
  const s = u.ship!;
  const top = topSpeed(world, u);
  const c = Math.cos(l.heading);
  const n = Math.sin(l.heading);
  const at = { x: l.pos.x + Math.cos(l.heading + a) * m, z: l.pos.z + Math.sin(l.heading + a) * m };
  const v = Math.max(0, l.speedNow);
  const on = v * 6 + stopLength(u, Math.max(v, u.speedNow)) + SEA_NAV.arriveM;
  const slot = { x: at.x + c * on, z: at.z + n * on };
  const behind = (at.x - u.pos.x) * c + (at.z - u.pos.z) * n;
  const beside = Math.abs((at.z - u.pos.z) * c - (at.x - u.pos.x) * n);
  if (v > 1 || Math.hypot(behind, beside) > 60) follow(world, u, nearestWater(world, v > 1 ? slot : at, 240, 32, (q) => !never.some((h) => dist(h.pos, q) < h.r)) ?? l.pos, 40, never);
  // (far off she steers across to it: then the way is what counts, not how far astern of it she is)
  s.pace = Math.max(0.12, Math.min(1, (v + (beside > 200 ? Math.max(behind, beside) : behind) * 0.06) / top));
}

/** In the squadron: astern of `l`, or at place `k` of the screen round her. */
function keepStation(world: World, u: Unit, l: Unit, k: number): void {
  const never = forbidden(world, u.owner);
  if (k < 0) {
    // (in her wake: straight for her, till she is near enough. The lead ship turns to and fro off a coast, and a place astern of her would jump with it)
    const d = dist(u.pos, l.pos);
    const a = headingTo(u.pos, l.pos);
    // (the lead ship has turned about and passes her: she comes round at once, not when she is left behind)
    const about = l.speedNow > 3 && Math.abs(angleDiff(u.heading, a)) > 1.4;
    const go = Math.max(0, d - SQUAD.sternM * 0.5);
    if (d > SQUAD.sternM * (about ? 0.6 : 0.8)) follow(world, u, nearestWater(world, { x: u.pos.x + Math.cos(a) * go, z: u.pos.z + Math.sin(a) * go }, 240, 32) ?? l.pos, 40, never);
    u.ship!.pace = Math.max(about ? 0.7 : 0.12, Math.min(1, (l.speedNow + (d - SQUAD.sternM) * 0.06) / topSpeed(world, u)));
  } else keepWith(world, u, l, SQUAD.screen[k % SQUAD.screen.length], SQUAD.screenM, never);
}

/** One second of ship `u`: its task. Returns the word for its card. */
export function shipSecond(world: World, u: Unit): void {
  const s = u.ship!;
  const f = u.owner;
  const t = s.task;
  service(world, u);
  s.pace = t.kind === 'attack' ? 1 : leadPace(world, u);
  switch (t.kind) {
    case 'hold':
      if (!arrived(u)) halt(u);
      u.status = 'status.shipHold';
      return;
    case 'move':
      if (!s.goal || dist(s.goal, t.at) > 30) { if (!sail(world, u, t.at, s.player ? [] : dangersFor(world, f))) { endTask(world, u, s.player); return; } }
      u.status = 'status.shipSailing';
      if (arrived(u)) endTask(world, u, s.player);
      return;
    case 'port': {
      if (!holds(world, f, t.place)) { endTask(world, u); return; }
      const to = roads(world, u, t.place);
      if (to && dist(u.pos, to) > 60 && (arrived(u) || !s.goal || dist(s.goal, to) > 90)) sail(world, u, to, dangersFor(world, f));
      u.status = arrived(u) ? (u.hp < u.def.maxHp * 0.98 || (u.primary && u.ammo < 0.95) ? 'status.shipRefit' : 'status.shipPort') : 'status.shipHome';
      return;
    }
    case 'load': {
      const src = placeOf(world, t.place)!;
      const dst = placeOf(world, t.dest)!;
      if (!holds(world, f, t.place) || !holds(world, f, t.dest)) { endTask(world, u); return; }
      u.status = 'status.shipLoading';
      const there = toBerth(world, u, t.place);
      const wait = world.time - s.since;
      if (s.called.length === 0 && s.aboard.length === 0 && there) { const n = trucksFor(world, f, dst); if (n > 0 && wait < SEA_SUPPLY.waitS) callTrucks(world, u, src, n); }
      if (!there) { s.since = Math.max(s.since, world.time - 1); return; }
      const cap = shipCapacity(world);
      const take = Math.min(cap / SEA_SUPPLY.handleS, cap - s.sp, Math.max(0, src.stock - stockCap(world, src) * SEA_SUPPLY.leaveShare));
      s.sp += take;
      src.stock -= take;
      const quay = harbourOf(world, t.place)!.quay;
      for (const id of [...s.called]) {
        const v = world.unitAlive(id);
        if (!v || v.manual) s.called = s.called.filter((q) => q !== id);
        else if (dist(v.pos, quay) < SEA_SUPPLY.boardM) board(world, u, v);
      }
      const full = s.sp >= cap * 0.98;
      const dry = take <= 0.01 && (s.sp >= cap * SEA_SUPPLY.sailShare || s.aboard.length > 0);
      if ((full || dry) && (s.called.length === 0 || wait > SEA_SUPPLY.waitS)) setTask(world, u, { kind: 'haul', dest: t.dest }, s.player);
      // (nothing to be had here: it makes room at the quay)
      else if (take <= 0.01 && !dry && s.called.length === 0) endTask(world, u);
      return;
    }
    case 'lift':
      liftSecond(world, u, t);
      return;
    case 'haul': {
      u.status = 'status.shipHauling';
      if (!holds(world, f, t.dest) || (!s.player && approach(world, f, f, t.dest) === 2)) {
        // The port is lost or shut: back to where it is safe, with what it carries (fleetPlan finds it a new lane). The player may send it past a blockade.
        endTask(world, u);
        return;
      }
      const h = harbourOf(world, t.dest)!;
      if (dist(u.pos, h.exit) < 260 || dist(u.pos, h.berth) < 260) { setTask(world, u, { kind: 'unload', place: t.dest }, s.player); return; }
      if (!s.goal) sail(world, u, h.exit, dangersFor(world, f));
      else if (arrived(u)) s.goal = null;
      return;
    }
    case 'unload': {
      const p = placeOf(world, t.place)!;
      if (!holds(world, f, t.place)) { endTask(world, u); return; }
      u.status = 'status.shipUnloading';
      if (!toBerth(world, u, t.place)) { s.since = Math.max(s.since, world.time - 1); return; }
      const n = navyOf(world.factions[f]);
      if (s.aboard.length > 0) n.tally.trucks += landTrucks(world, u, t.place);
      const cap = shipCapacity(world);
      const give = Math.min(s.sp, cap / SEA_SUPPLY.handleS, Math.max(0, stockCap(world, p) - p.stock));
      p.stock += give;
      s.sp -= give;
      n.tally.shipped += give;
      if (s.sp < 0.5 || give <= 0.01) { if (s.sp < 0.5) s.sp = 0; endTask(world, u); }
      return;
    }
    case 'trade':
      u.status = 'status.shipTrade';
      if (toBerth(world, u, t.place) && holds(world, f, t.place)) { u.status = 'status.shipUnloading'; unloadTrade(world, u); }
      return;
    case 'leave':
      u.status = 'status.shipLeaving';
      if (dist(u.pos, t.at) < SEA_TRADE.goneM) leaveMap(u);
      else if (arrived(u) || !s.goal) sail(world, u, t.at, dangersFor(world, f));
      return;
    case 'escort': {
      const w = world.unitAlive(t.ship);
      if (!w) { endTask(world, u); return; }
      u.status = 'status.shipEscort';
      // (several of them: to either bow, then astern)
      const k = world.ships.filter((o) => o.id < u.id && o.owner === f && o.hp > 0 && o.ship!.task.kind === 'escort' && o.ship!.task.ship === w.id).length;
      // (while a troop ship takes her men aboard: in the roads, clear of the quay)
      const quay = w.ship!.task.kind === 'lift' ? groupById(world, w.ship!.task.group)?.sea : null;
      const never = s.player ? [] : forbidden(world, f);
      if (quay?.stage === 'gather') { const to = roads(world, u, quay.from); if (to && dist(u.pos, to) > 60) follow(world, u, to, 90, never); } else keepWith(world, u, w, (k % 2 ? -1 : 1) * (k < 2 ? 0.7 : 2.5), NAVAL_EXEC.escortM, never);
      return;
    }
    case 'attack': {
      const e = world.unitAlive(t.target);
      const at = e ? (world.knows(f, e) ? e.pos : world.lastSeen[f]?.get(e.id)?.pos ?? null) : null;
      if (!e || !at || !world.isHostile(f, e.owner) || (!world.knows(f, e) && dist(u.pos, at) < 120)) { endTask(world, u); return; }
      u.status = 'status.shipAttack';
      // (a submarine is hunted down from right over her)
      const r = dived(world, e) ? 20 : seaRange(u) * NAVAL_EXEC.fightAt;
      if (world.time < u.repathAt) return;
      u.repathAt = world.time + NAVAL_EXEC.steerS;
      const d = dist(u.pos, at);
      const never = s.player ? [] : forbidden(world, f);
      if (d > r) follow(world, u, nearestWater(world, at, 400, 16) ?? at, 70, never);
      else {
        // Broadside: along the circle round the enemy, not at him.
        const a = headingTo(at, u.pos) + (u.id % 2 ? 0.6 : -0.6);
        const q = nearestWater(world, { x: at.x + Math.cos(a) * r * 0.9, z: at.z + Math.sin(a) * r * 0.9 }, 200, 24, (p) => !never.some((h) => dist(h.pos, p) < h.r));
        if (q && arrived(u)) sail(world, u, q, never);
        else if (q && s.goal && dist(s.goal, at) < r * 0.5) sail(world, u, q, never);
      }
      return;
    }
    case 'blockade': {
      u.status = 'status.shipBlockade';
      if (!toAndFro(world, u, t.at, harbourOf(world, t.place)!.quay, dangersFor(world, f, false))) endTask(world, u, s.player);
      return;
    }
    case 'support': {
      u.status = dist(u.pos, t.from) > SQUAD.beatM * 2 ? 'status.shipSailing' : 'status.shipBombard';
      if (!toAndFro(world, u, t.from, t.at, squadWorth(world, world.factions[f], u) >= SQUAD.bold ? forbidden(world, f) : dangersFor(world, f, false))) endTask(world, u);
      return;
    }
    case 'form': {
      const l = world.unitAlive(t.after);
      if (!l) { endTask(world, u); return; }
      u.status = 'status.shipForm';
      keepStation(world, u, l, t.screen);
      return;
    }
    case 'bombard': {
      u.status = 'status.shipBombard';
      const near = dist(u.pos, t.at) <= (u.primary?.range ?? 0) * 0.92;
      if (!near && (arrived(u) || !s.goal || dist(s.goal, t.from) > 30)) { if (!sail(world, u, t.from, dangersFor(world, f, false))) endTask(world, u); }
      else if (near && dist(u.pos, t.from) < 60 && !arrived(u)) halt(u);
      // A hill is in the way; or he has more for her to do, and the place has had its salvos. (While own troops are too near she holds her fire: navalFire.pickTarget.)
      if (near && ((t.shots >= NAVAL_EXEC.salvos && s.queue.length > 0) || (s.noShot && dist(s.noShot, t.at) < 1))) { endTask(world, u); return; }
      // (his order is over when the magazines are nearly empty: the fleet command takes the ship back and sends it home)
      if (near && u.ammo < (u.primary?.ammoCost ?? 0)) endTask(world, u);
      return;
    }
  }
}

/** The trucks aboard go where the ship goes; with it they go down. */
export function carryTrucks(world: World, u: Unit): void {
  const s = u.ship!;
  for (const id of s.aboard) {
    const v = world.unitAlive(id);
    if (!v) continue;
    v.prev.x = u.prev.x; v.prev.z = u.prev.z;
    v.pos.x = u.pos.x; v.pos.z = u.pos.z;
    v.y = u.y;
    v.heading = u.heading;
  }
}

/** The battery of an own port: repaired when it has been left alone. */
export function batterySecond(world: World, p: Place): void {
  const b = p.battery;
  if (!b || b.hp >= BATTERY.hp || placeContested(world, p) || placeOwner(world, p) < 0 || world.time - b.hitAt < BATTERY.repairAfterS) return;
  const quay = harbourOf(world, p.id)!.quay;
  const o = placeOwner(world, p);
  if (world.ships.some((u) => u.hp > 0 && u.primary && world.isHostile(o, u.owner) && world.knows(o, u) && dist(u.pos, quay) < BATTERY.clearM)) return;
  const out = b.hp <= 0;
  b.hp = Math.min(BATTERY.hp, b.hp + BATTERY.repairPerS);
  if (out && b.hp > 0) b.hp = BATTERY.hp * BATTERY.backAt;
}
