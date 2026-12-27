import { alongRoute, steadyWorth } from '../artilleryAim';
import { goalLost } from '../behaviorUtil';
import type { BarrageForecast } from '../fireMission';
import { bridgeOnOwnRoute, centreOf, fireBoard, friendWithin, placeSeen, placeSigma, reaches, standsAt } from '../fireMission';
import type { FireFail, FireShape } from '../fireTable';
import { enemyDistance } from '../frontai';
import { HEAVY, heavyAt, heavyDue, heavyTotal, keepsHeavy, loadPrice, type HeavyWant } from '../heavyAmmo';
import { indirectRow, isSalvo } from '../indirectTable';
import { shellable } from '../observation';
import { freeM } from '../purse';
import { spares } from '../pactRules';
import { drawRadius, placeById, placeContested } from '../settlements';
import { unitValue } from '../strength';
import { TOW } from '../tow';
import type { Faction, Place, Unit } from '../types';
import { dist, headingTo, type V2 } from '../vec';
import type { World } from '../world';
import { coreFull, groupOf, groupsOf } from './battleGroups';
import type { BattleGroup, GroupTask } from './contracts';
import { inArea } from './groupExec';

/**
 * THE ROCKET BATTERIES (docs/SALVO_DESIGN.md): the one answer to where they stand and what they fire at. Three launchers each; a
 * salvo is all their rockets at one place, and then they drive back to a capital or a city to be loaded again (heavyAmmo.ts).
 *
 *   LOADING   at the nearest of our cities that keeps rockets, until loadedShare of them are aboard
 *   OUT       on ground of our own from where most of his known foot is in range; there it waits for a crowd that is worth a salvo
 *   EMPTY     back
 *
 * The HQ fires at what one of ours SEES (observation.shellable: whoever sees for a side, an aircraft included, is asked there), clear of our own troops where they are and where they will be when the last rocket falls. A salvo is one round: seen when it begins, it
 * is fired to the end. The player's salvo needs nobody to see it, falls wider then, and comes before the HQ's.
 *
 * Its state is `Faction.salvo`, written here alone. The battery's place reaches its group through the force plan (the task `salvo:<n>`);
 * nothing here moves a unit: `seatOf` is what the launcher itself proposes (proposeFight.ts).
 */
export const SALVO_TYPE = 'salvo_launcher';
const WEAPON = 'salvo_rocket';
export const SALVO = {
  /** The rockets of one salvo fall within this of the aim (m), on top of each one's own scatter; what the player draws may be wider. */
  spreadM: 35,
  maxSpreadM: 80,
  /** It goes out with this share of its rockets, and fires when this share of its launchers stands ready. */
  loadedShare: 2 / 3,
  readyShare: 0.5,
  /** The launchers begin this far apart (s), and stand gapM apart (m). */
  apartS: 0.25,
  gapM: 30,
  seatM: 12,
  /** Its post: so far from ground he holds (m), and the shares of its range and bearings off the way home that are tried round what it is to reach. */
  enemyM: 200,
  back: [0.6, 0.75, 0.9] as readonly number[],
  off: [0, 0.5, -0.5, 1, -1] as readonly number[],
  reach: 0.92,
  binM: 80,
  /** It is laid anew when nothing he has is in reach from it: only for a place with this share of what is known. */
  relayShare: 0.25,
  /**
   * WHAT A SALVO IS WORTH: of a unit that stands within fullM of the aim this share of its price is taken to be lost (a vehicle: armourShare), falling to
   * none at noneM. It is fired when that comes to minGain of what its rockets cost.
   */
  lossShare: 0.4,
  armourShare: 0.05,
  fullM: 25,
  noneM: 60,
  minGain: 1,
  /** So many aims are looked at closely in a second. */
  tries: 12,
  /** Our own are kept clear of where they will be this long from now (s): the flight and the salvo. */
  aheadS: 20,
  /** No second salvo within this of one that is not older than againS. */
  sameM: 100,
  /** The houses of a town lie within this of its middle (m). */
  townM: 90,
  againS: 25,
  /** An order of the player's waits this long for a battery (s). */
  orderS: 300,
  /** The HQ builds one from footFrom groups of foot, one more for every footPerBattery and only when those it has have fired moreFrom salvos each; at most this many (the player: playerMost). */
  footFrom: 3,
  footPerBattery: 6,
  most: 3,
  playerMost: 6,
  moreFrom: 3,
} as const;

export interface Battery {
  /** It has its rockets and is at the front (or on its way); else it is being loaded (or on its way there). */
  out: boolean;
  /** Where it is to stand, the number of that place, and the way it faces; null: where it is. */
  spot: V2 | null;
  spotId: number;
  facing: number;
  /** The city it is loaded at. */
  depot?: string;
  /** Places no launcher of it could get to. */
  bad: V2[];
}
export interface SalvoAsk { readonly id: number; readonly at: V2; readonly spread: number; readonly until: number; /** Why nobody has fired it yet. */ why: FireFail }
export interface SalvoShot { readonly at: V2; readonly t: number; readonly group: number; readonly spread: number; readonly n: number; readonly byPlayer: boolean }
export interface SalvoBoard {
  seq: number;
  /** By group. */
  by: Record<number, Battery>;
  /** What the player has asked for and nobody has fired yet. */
  asks: SalvoAsk[];
  /** The last ones that were fired (kept againS). */
  shots: SalvoShot[];
  /** How many there have been. */
  fired: number;
}

const boardOf = (f: Faction): SalvoBoard => (f.salvo ??= { seq: 1, by: {}, asks: [], shots: [], fired: 0 });
export const salvosOf = (world: World, f: number): BattleGroup[] => groupsOf(world, f).filter((g) => g.kind === 'salvo');
const menOf = (world: World, g: BattleGroup): Unit[] => g.members.map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u && isSalvo(u));
const middle = (us: readonly Unit[]): V2 => ({ x: us.reduce((a, u) => a + u.pos.x, 0) / us.length, z: us.reduce((a, u) => a + u.pos.z, 0) / us.length });
const toward = (p: V2, h: number, m: number): V2 => ({ x: p.x + Math.cos(h) * m, z: p.z + Math.sin(h) * m });
const range = (world: World): { readonly min: number; readonly max: number } => { const w = world.data.weapons.get(WEAPON)!; return { min: w.minRange, max: w.range }; };
/** Ready to fire where it stands. */
const ready = (u: Unit): boolean => u.setup === 'set' && !u.moving && !u.mounted && !u.routing && !u.fireOrder && u.ammo + 1e-6 >= u.primary!.ammoCost;

/** Our own troops are kept this far from the aim (m). */
export const dangerM = (sigma: number, spread: number = SALVO.spreadM): number => indirectRow(WEAPON).safeM + 2.45 * sigma + spread;

const SC_OWN: Unit[] = [];
/** Are we and our allies clear of a salvo at `p`, now and when its last rocket falls? */
export function clearFor(world: World, f: number, p: V2, r: number): boolean {
  if (friendWithin(world, f, p, r)) return false;
  for (const o of world.spatial.query(p.x, p.z, r + SALVO.aheadS * 15, SC_OWN)) {
    if (o.hp <= 0 || !o.moving || (o.owner !== f && world.isHostile(f, o.owner))) continue;
    // (its way, not only its end: a column that will have passed by then is in it meanwhile)
    for (const s of [SALVO.aheadS / 2, SALVO.aheadS]) if (dist(alongRoute(o, o.speedNow * s), p) <= r) return false;
  }
  return true;
}

// ---------------------------------------------------------------- what he has

interface Mark { readonly u: Unit; readonly v: number }
/** What of his is seen now, and what a salvo would take of it. */
function marks(world: World, f: number): Mark[] {
  const out: Mark[] = [];
  for (const e of world.factions) {
    if (!e.alive || !world.isHostile(f, e.id) || spares(world, f, e.id)) continue;
    for (const u of world.unitsOf(e.id)) {
      if (u.hp <= 0 || u.fixed || u.rail?.stage === 'aboard' || !shellable(world, f, u)) continue;
      const v = unitValue(u) * steadyWorth(u) * (u.def.kind === 'vehicle' ? SALVO.armourShare : SALVO.lossShare);
      if (v > 0) out.push({ u, v });
    }
  }
  return out;
}
const gainAt = (ms: readonly Mark[], p: V2): number => ms.reduce((n, m) => n + m.v * Math.max(0, Math.min(1, (SALVO.noneM - dist(m.u.pos, p)) / (SALVO.noneM - SALVO.fullM))), 0);

interface Bin { readonly p: V2; readonly v: number }
/** The same by squares, for the choice of a post. */
function bins(ms: readonly Mark[]): Bin[] {
  const by = new Map<string, { x: number; z: number; v: number }>();
  for (const { u, v } of ms) {
    const k = `${Math.floor(u.pos.x / SALVO.binM)},${Math.floor(u.pos.z / SALVO.binM)}`;
    const b = by.get(k) ?? { x: 0, z: 0, v: 0 };
    by.set(k, { x: b.x + u.pos.x * v, z: b.z + u.pos.z * v, v: b.v + v });
  }
  return [...by.values()].map((b) => ({ p: { x: b.x / b.v, z: b.z / b.v }, v: b.v })).sort((a, b) => b.v - a.v || a.p.x - b.p.x || a.p.z - b.p.z);
}

/** What of it lies in range from `p`. */
const covered = (world: World, bs: readonly Bin[], p: V2): number => { const r = range(world); return bs.reduce((n, b) => { const d = dist(b.p, p); return n + (d >= r.min && d <= r.max * SALVO.reach ? b.v : 0); }, 0); };

/** The best ground of our own to fire on `bs` from; null: there is none. */
function layPost(world: World, f: Faction, from: V2, bs: readonly Bin[], bad: readonly V2[]): V2 | null {
  const r = range(world);
  const home = world.hqPos(f.id);
  const all = bs.reduce((n, b) => n + b.v, 0);
  const tries: { p: V2; s: number }[] = [];
  for (const b of bs.slice(0, 5)) for (const k of SALVO.back) for (const da of SALVO.off) {
    const p = toward(b.p, headingTo(b.p, home) + da, r.max * k);
    const v = covered(world, bs, p);
    if (v > 0) tries.push({ p, s: v / all - dist(p, from) / 4000 });
  }
  tries.sort((a, b) => b.s - a.s || a.p.x - b.p.x || a.p.z - b.p.z);
  for (const t of tries) {
    const q = standsAt(world, f, t.p, null, SALVO.enemyM);
    if (q && !bad.some((x) => dist(x, q) < 100) && covered(world, bs, q) > 0) return q;
  }
  return null;
}

// ---------------------------------------------------------------- where it is loaded

/** The city a battery at `at` is loaded at: the nearest, one that has rockets lying before one that has not, and one that can have none for now last. */
function depotFor(world: World, f: Faction, at: V2, bad: readonly V2[]): Place | null {
  let best: Place | null = null;
  let bs = Infinity;
  for (const p of world.places) {
    if (!keepsHeavy(world, f.id, p, 'salvo') || bad.some((x) => dist(x, p.pos) < drawRadius(world, p))) continue;
    const s = dist(at, p.pos) - (heavyAt(p, 'salvo') >= 1 ? 400 : 0) + (serves(f, p) ? 0 : 1e5);
    if (s < bs) { bs = s; best = p; }
  }
  return best;
}

/** Can a load be had at `p`: one lies there or is being made, or can be made? */
const serves = (f: Faction, p: Place): boolean => heavyDue(f, p, 'salvo') > 0 || (p.stock >= HEAVY.salvo.sp && freeM(f) >= HEAVY.salvo.m);

/**
 * The loads that are to lie ready, and where (heavyAmmo.heavySecond): first what a battery that is being loaded still lacks, at ITS city (what
 * lies elsewhere is no use to it); then one for each launcher, those on order included, wherever they lie.
 */
export function salvoLoads(world: World, f: Faction): HeavyWant[] {
  const gs = salvosOf(world, f.id);
  const n = gs.reduce((a, g) => a + menOf(world, g).length, 0) + f.orders.reduce((a, o) => a + (o.unitId === SALVO_TYPE ? 1 : 0), 0);
  if (n === 0) return [];
  const out: HeavyWant[] = [];
  let at: Place | null = null;
  for (const g of gs) {
    const p = placeById(world, f.salvo?.by[g.id]?.depot ?? '');
    if (p && keepsHeavy(world, f.id, p, 'salvo') && (!at || heavyAt(p, 'salvo') < heavyAt(at, 'salvo'))) at = p;
    if (!p || f.salvo?.by[g.id]?.out) continue;
    const lacks = menOf(world, g).reduce((a, u) => a + (u.manual ? 0 : 1 - u.ammo), 0);
    const same = out.findIndex((w) => w.at === p);
    if (same >= 0) out[same] = { at: p, n: out[same].n + lacks }; else if (lacks > 0) out.push({ at: p, n: lacks });
  }
  at ??= depotFor(world, f, world.hqPos(f.id), []);
  if (at && heavyTotal(world, f, 'salvo') + 1e-6 < n) out.push({ at, n: heavyDue(f, at, 'salvo') + 1 });
  return out;
}

/** How many batteries the production builds: the player's number, else by the size of the foot (groupProduction.targetArmy). */
export function salvosBuilt(world: World, f: Faction): number {
  const foot = groupsOf(world, f.id).filter((g) => g.kind === 'infantry').length;
  if (f.salvoGroups !== undefined) return Math.min(f.salvoGroups, salvosOf(world, f.id).length + 1);
  if (foot < SALVO.footFrom) return 0;
  // (one more only when those he has find work)
  const has = salvosOf(world, f.id).length;
  return Math.min(SALVO.most, 1 + Math.floor((foot - SALVO.footFrom) / SALVO.footPerBattery), Math.max(1, (f.salvo?.fired ?? 0) >= SALVO.moreFrom * has ? has + 1 : has));
}

// ---------------------------------------------------------------- the side's second

/** Once a look (command6.lookCommand), before the force plan reads where they stand. */
export function thinkSalvo(world: World, f: Faction): void {
  const gs = salvosOf(world, f.id);
  if (gs.length === 0 && !f.salvo) return;
  const b = boardOf(f);
  for (const k of Object.keys(b.by)) if (!gs.some((g) => g.id === Number(k))) delete b.by[Number(k)];
  b.shots = b.shots.filter((s) => world.time - s.t < SALVO.againS);
  for (const a of b.asks) if (world.time >= a.until) world.note(f.id, 'log.barrageDropped', { fail: a.why, x: Math.round(a.at.x), z: Math.round(a.at.z) }, 'warn');
  b.asks = b.asks.filter((a) => world.time < a.until);
  if (gs.length === 0) return;
  const ms = marks(world, f.id);
  const bs = bins(ms);
  for (const a of [...b.asks]) answer(world, f, b, gs, a);
  const auto = fireBoard(f).auto;
  for (const g of gs) {
    const us = menOf(world, g);
    if (us.length === 0) continue;
    const t = (b.by[g.id] ??= { out: false, spot: null, spotId: 0, facing: 0, bad: [] });
    if (us.some((u) => u.fireOrder && u.behavior !== 'evacuate')) continue; // (it fires: nothing moves)
    // (those the player leads himself are not waited for)
    const ours = us.filter((u) => !u.manual);
    if (ours.length === 0) continue;
    const have = ours.reduce((n, u) => n + u.ammo, 0) / ours.length;
    const wasOut = t.out;
    // (one launcher alone does not go while another is being built for it)
    const whole = us.length >= coreFull('salvo') || !f.orders.some((o) => o.unitId === SALVO_TYPE);
    if (t.out ? ours.every((u) => u.ammo < u.primary!.ammoCost) : have + 1e-6 >= SALVO.loadedShare && whole) t.out = !t.out;
    if (wasOut !== t.out) t.bad = [];
    if (wasOut && !t.out) t.depot = undefined; // (the nearest from here)
    const at = middle(us);
    // (kept for the player's salvo, if it can reach it)
    const asked = b.asks.some((a) => inRange(world, at, a.at) || (t.spot && inRange(world, t.spot, a.at)));
    if (t.out && auto && !asked && fireBest(world, f, b, g, us, ms)) continue;
    // (nobody can get there: another place)
    if (t.spot && us.every((u) => goalLost(u, seatAt(world, t, us, u), 5))) { t.bad = [...t.bad.slice(-5), t.spot]; t.spot = null; }
    if (!t.out) { goLoad(world, f, b, t, at); continue; }
    if (asked && b.asks.some((a) => t.spot && inRange(world, t.spot, a.at))) continue; // (on its way for the player)
    const safe = t.spot !== null && enemyDistance(world, f.id, t.spot) >= SALVO.enemyM * 0.6;
    const all = bs.reduce((n, x) => n + x.v, 0);
    if (all <= 0 && safe) continue;
    if (safe && covered(world, bs, t.spot!) > 0) continue;
    const p = all > 0 ? layPost(world, f, at, bs, t.bad) : null;
    if (p && (!safe || covered(world, bs, p) >= all * SALVO.relayShare)) go(b, t, p, headingTo(p, bs[0].p));
    else if (!safe) goLoad(world, f, b, t, at); // (nowhere to fire from: it waits in the city)
  }
}

const inRange = (world: World, from: V2, p: V2): boolean => { const r = range(world); const d = dist(from, p); return d >= r.min && d <= r.max * SALVO.reach; };

function go(b: SalvoBoard, t: Battery, p: V2, facing: number): void {
  if (t.spot && dist(t.spot, p) < SALVO.seatM) return;
  t.spot = p;
  t.spotId = b.seq++;
  t.facing = facing;
}

function goLoad(world: World, f: Faction, b: SalvoBoard, t: Battery, at: V2): void {
  const cur = placeById(world, t.depot ?? '');
  const may = cur && keepsHeavy(world, f.id, cur, 'salvo') && !t.bad.some((x) => dist(x, cur.pos) < drawRadius(world, cur));
  const p = may && serves(f, cur) ? cur : depotFor(world, f, at, t.bad) ?? (may ? cur : null);
  t.depot = p?.id;
  if (!p) return;
  if (t.spot && dist(t.spot, p.pos) < drawRadius(world, p) * 0.7) return;
  const q = world.nav(true, TOW.slopeDeg, true).nearestPassable(p.pos, drawRadius(world, p) * 0.6);
  if (q) go(b, t, q, headingTo(world.hqPos(f.id), q)); else t.bad.push(p.pos);
}

/** Those of a battery who would fire at `p` now: enough of them, or none. */
function shooters(world: World, us: readonly Unit[], p: V2): Unit[] {
  const r = us.filter((u) => ready(u) && reaches(world, u, p));
  return r.length > 0 && r.length >= us.length * SALVO.readyShare ? r : [];
}

function fire(world: World, b: SalvoBoard, g: BattleGroup | null, us: readonly Unit[], p: V2, spread: number, byPlayer: boolean, owner: number): void {
  const seen = placeSeen(world, owner, p);
  us.forEach((u, i) => { u.fireOrder = { missionId: -1, at: { ...p }, sigma: placeSigma(dist(u.pos, p), seen || !byPlayer, false, 0, WEAPON), notBefore: world.time + i * SALVO.apartS, burst: spread }; });
  b.shots.push({ at: { ...p }, t: world.time, group: g?.id ?? -1, spread, n: us.length, byPlayer });
  if (!b.shots.some((s) => s.group === (g?.id ?? -1) && s.t < world.time && world.time - s.t < SALVO.againS)) b.fired++; // (launchers ordered one by one: one salvo)
  const t = g ? b.by[g.id] : undefined;
  if (t) { t.out = false; t.bad = []; t.depot = undefined; } // (to be loaded again, whatever is left)
}

const GOING: ReadonlySet<GroupTask['kind']> = new Set(['attack', 'exploit', 'breakout', 'take']);
/** Is it a town an attack of ours is on its way into? What falls on it breaks the houses we are about to hold. (In the open the attack is helped by it: clearFor keeps ours out of it.) */
const taking = (world: World, f: number, p: V2): boolean => world.places.some((x) => dist(x.pos, p) <= SALVO.townM) && groupsOf(world, f).some((g) => g.task && GOING.has(g.task.kind) && g.task.go !== false && inArea(p, g.task.area));

/** The HQ's: the crowd that is worth most of those in range, if it is worth a salvo. */
function fireBest(world: World, f: Faction, b: SalvoBoard, g: BattleGroup, all: readonly Unit[], ms: readonly Mark[]): boolean {
  const us = all.filter((u) => !u.manual);
  const able = us.filter(ready);
  if (able.length === 0 || able.length < us.length * SALVO.readyShare) return false;
  const price = able.reduce((n, u) => n + u.ammo, 0) * loadPrice('salvo') * SALVO.minGain;
  const from = middle(able);
  const near = ms.filter((m) => inRange(world, from, m.u.pos));
  const tries: { p: V2; v: number }[] = [];
  for (const m of near) {
    const by = near.filter((o) => dist(o.u.pos, m.u.pos) <= SALVO.noneM);
    const v = by.reduce((n, o) => n + o.v, 0);
    if (v < price) continue; // (all of it, were it on one spot)
    // (the middle of them, and each: one of these may be clear of ours where the middle is not)
    for (const p of [{ x: by.reduce((n, o) => n + o.u.pos.x * o.v, 0) / v, z: by.reduce((n, o) => n + o.u.pos.z * o.v, 0) / v }, { ...m.u.pos }]) {
      const gain = gainAt(near, p);
      if (gain >= price) tries.push({ p, v: gain });
    }
  }
  tries.sort((x, y) => y.v - x.v || x.p.x - y.p.x || x.p.z - y.p.z);
  const done: V2[] = [];
  for (const t of tries) {
    if (done.length >= SALVO.tries) break;
    if (done.some((q) => dist(q, t.p) < 15)) continue;
    done.push(t.p);
    if (b.shots.some((s) => dist(s.at, t.p) < SALVO.sameM) || taking(world, f.id, t.p) || bridgeOnOwnRoute(world, f, t.p)) continue;
    if (!clearFor(world, f.id, t.p, dangerM(placeSigma(dist(from, t.p), true, false, 0, WEAPON)))) continue;
    const go = shooters(world, us, t.p);
    if (go.length === 0) continue;
    fire(world, b, g, go, t.p, SALVO.spreadM, false, f.id);
    return true;
  }
  return false;
}

// ---------------------------------------------------------------- the player's

/** What he drew, as a circle. */
export const circleOf = (s: FireShape): { at: V2; spread: number } => ({ at: centreOf(s), spread: Math.max(SALVO.spreadM, Math.min(SALVO.maxSpreadM, Math.max(s.halfW, dist(s.a, s.b) / 2 + s.halfW / 2))) });

export interface SalvoForecast extends BarrageForecast { /** The circle that is beaten, and how far our own are to be from its middle (m). */ readonly spread: number; readonly dangerM: number }
/** What a salvo of the player's at this shape would be, and why it would be refused (reads only). */
export function salvoForecast(world: World, f: Faction, s: FireShape): SalvoForecast {
  const { at, spread } = circleOf(s);
  const us = salvosOf(world, f.id).flatMap((g) => menOf(world, g));
  const now = us.filter((u) => ready(u) && reaches(world, u, at));
  const r = range(world);
  const seen = placeSeen(world, f.id, at);
  const sigma = placeSigma(now.length > 0 ? dist(middle(now), at) : r.max * 0.8, seen, false, 0, WEAPON);
  const danger = dangerM(sigma, spread);
  const shots = (u: Unit): number => Math.floor(u.ammo / u.primary!.ammoCost + 1e-6);
  const reach = now.length > 0 || (us.length > 0 && layPost(world, f, middle(us), [{ p: at, v: 1 }], []) !== null);
  // (an empty battery is loaded and comes: the order waits for it)
  const refused: FireFail | null = us.length === 0 ? 'NO_GUNS' : !clearFor(world, f.id, at, danger) ? 'TOO_CLOSE' : reach ? null : 'OUT_OF_RANGE';
  const from = now.length > 0 ? now : us;
  return { refused, reach, guns: us.length, inRange: now.length, rounds: from.reduce((n, u) => n + shots(u), 0), sp: from.reduce((n, u) => n + u.ammo, 0) * HEAVY.salvo.sp, sigma, seen, spread, dangerM: danger };
}

export function orderSalvo(world: World, f: Faction, s: FireShape): { ok: true; id: number } | { ok: false; reason: FireFail } {
  const { at, spread } = circleOf(s);
  if (!Number.isFinite(at.x) || !Number.isFinite(at.z) || !Number.isFinite(spread)) return { ok: false, reason: 'BAD_VALUE' };
  if (!world.terrain.inBounds(at.x, at.z)) return { ok: false, reason: 'OUT_OF_BOUNDS' };
  const { refused } = salvoForecast(world, f, s);
  if (refused) return { ok: false, reason: refused };
  const b = boardOf(f);
  const a: SalvoAsk = { id: b.seq++, at, spread, until: world.time + SALVO.orderS, why: 'NO_AMMO' };
  b.asks.push(a);
  return { ok: true, id: a.id };
}

export function cancelSalvo(f: Faction, id: number): boolean {
  const b = f.salvo;
  if (!b?.asks.some((a) => a.id === id)) return false;
  b.asks = b.asks.filter((a) => a.id !== id);
  return true;
}

/** The battery that can fire it now does; else the nearest one that is loaded goes where it can. */
function answer(world: World, f: Faction, b: SalvoBoard, gs: readonly BattleGroup[], a: SalvoAsk): void {
  const aboard = (us: readonly Unit[]): number => us.reduce((n, u) => n + u.ammo, 0);
  let best: { g: BattleGroup; us: Unit[] } | null = null;
  for (const g of gs) {
    const go = shooters(world, menOf(world, g), a.at);
    if (go.length === 0 || (!b.by[g.id]?.out && aboard(go) + 1e-6 < go.length * SALVO.loadedShare)) continue; // (what is left in one that is being loaded is no salvo)
    if (!best || aboard(go) > aboard(best.us)) best = { g, us: go };
  }
  a.why = 'NO_AMMO';
  if (best) {
    const from = middle(best.us);
    if (!clearFor(world, f.id, a.at, dangerM(placeSigma(dist(from, a.at), placeSeen(world, f.id, a.at), false, 0, WEAPON), a.spread))) { a.why = 'TOO_CLOSE'; return; } // (it waits until ours are clear)
    fire(world, b, best.g, best.us, a.at, a.spread, true, f.id);
    b.asks = b.asks.filter((x) => x !== a);
    return;
  }
  const loaded = gs.filter((g) => b.by[g.id]?.out && !g.task?.byPlayer && !b.asks.some((x) => x !== a && b.by[g.id].spot && inRange(world, b.by[g.id].spot!, x.at)));
  if (loaded.some((g) => b.by[g.id].spot && inRange(world, b.by[g.id].spot!, a.at))) return; // (on its way)
  const g = [...loaded].sort((x, y) => dist(x.centre, a.at) - dist(y.centre, a.at) || x.id - y.id)[0];
  if (!g) return;
  const t = b.by[g.id];
  const p = layPost(world, f, g.centre, [{ p: a.at, v: 1 }], t.bad);
  if (p) go(b, t, p, headingTo(p, a.at)); else a.why = 'OUT_OF_RANGE';
}

/** The player's order to launcher `u` to attack what stands at `p`: its salvo there, when it stands ready and ours are clear. Null: fired; NO_GUNS: not ready yet. */
export function salvoAt(world: World, u: Unit, p: V2): FireFail | null {
  if (!ready(u)) return 'NO_GUNS';
  if (!reaches(world, u, p)) return 'OUT_OF_RANGE';
  if (!clearFor(world, u.owner, p, dangerM(placeSigma(dist(u.pos, p), placeSeen(world, u.owner, p), false, 0, WEAPON)))) return 'TOO_CLOSE';
  fire(world, boardOf(world.factions[u.owner]), groupOf(world, u) ?? null, [u], p, SALVO.spreadM, true, u.owner);
  return null;
}

// ---------------------------------------------------------------- the launcher

function seatAt(world: World, t: Battery, us: readonly Unit[], u: Unit): V2 {
  const off = (us.indexOf(u) - (us.length - 1) / 2) * SALVO.gapM;
  return world.navFor(u).nearestPassable(toward(t.spot!, t.facing + Math.PI / 2, off), SALVO.gapM) ?? t.spot!;
}

/** Where launcher `u` is to stand: beside the others at the place of its battery, or in the area the player gave it (an empty one is loaded first, unless he withdraws it). Null: where it is. */
export function seatOf(world: World, u: Unit): V2 | null {
  const g = groupOf(world, u);
  const t = g?.kind === 'salvo' ? world.factions[u.owner].salvo?.by[g.id] : undefined;
  if (!g || !t || u.fireOrder) return null;
  const his = g.task?.byPlayer && (t.out || g.task.kind !== 'reserve') ? g.task : null;
  const at: Battery | null = his ? { ...t, spot: { x: (his.area.a.x + his.area.b.x) / 2, z: (his.area.a.z + his.area.b.z) / 2 } } : t.spot ? t : null;
  if (!at) return null;
  const p = seatAt(world, at, menOf(world, g), u);
  return dist(u.pos, p) <= SALVO.seatM || goalLost(u, p, 5) ? null : p;
}

/** Being loaded: rockets lie where it stands (for its status line). */
export const loading = (world: World, u: Unit): boolean => {
  const p = u.ammo < 1 ? placeById(world, world.factions[u.owner].salvo?.by[groupOf(world, u)?.id ?? -1]?.depot ?? '') : undefined;
  return !!p && !placeContested(world, p) && (HEAVY.salvo.cap[p.kind] ?? 0) > 0 && dist(p.pos, u.pos) <= drawRadius(world, p);
};
