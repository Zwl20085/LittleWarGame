import { nearestStock } from './settlements';
import { removeUnit } from './damage';
import { readCell, supplyField, type Pocket, type SupplyField } from './supplyField';
import { missionsOf } from './supplyMission';
import { capitalRoute, feedRouteIn } from './supplyNet';
import { SUPPLY_AB, SUPPLY_NET } from './supplyTable';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

/**
 * 6.0 stage D, step 3: THE STATES DRIVE BEHAVIOUR (docs/SUPPLY_DESIGN.md 2.5, 5.2, 5.6). One reader of the trace for
 * units and operations; everything here is switched by `SUPPLY_AB.states` (and `.surrender`, `.culmination`).
 *
 *   unit state   FULL (ground open), STRETCHED (interdicted), CUT (no way home over ground that is not denied). A
 *                change holds `holdS` before it counts; CUT's penalties start `graceS` later. The owner's rule: being
 *                cut off kills nobody. Fire and movement slow (table), no morale is regained in the field, and a
 *                vehicle cut off for `vehicleFuelS` in a pocket without stock does not move (it still fires).
 *   surrender    a BROKEN squad (routing) in a SEALED pocket that somebody holds shut does not rally: after
 *                `surrenderAfterS` of rout with morale under `surrenderMorale` it lays down its arms. It is removed,
 *                booked as lost by cause `surrendered` and as prisoners taken by the pocket's captor.
 *   retreat      `rearOf`: on linked ground nothing changes (the old rules: toward the capital); a unit cut off
 *                falls back, routs, walks home and relocates to its pocket's centre of mass, with no pocket on
 *                record to the nearest source on its own ground. (No walk along the feed route is built.)
 *   operations   a party (an axis task) whose mission has run down (`culminateAmmo` for `culminateS`) while less
 *                comes than it uses is `blocked: culminated`, one with no truck route `noSupply`, one in a sealed
 *                pocket `cutOff`: it halts and holds (Task.defensive), and goes on when it is fed again
 *                (`resumeAmmo`). After `giveUpS` the operations layer may recall it (supplyGivesUp, read by
 *                sectorAxis.ts). What a cut-off battle group then does: groups/forcePlan.ts (breakout).
 */
export const SUPPLY_STATE = {
  holdS: 10,
  graceS: 30,
  /** Fire interval x by state (STRETCHED, CUT after grace): foot / MG / AT / tanks, mortar, howitzer. Not stacked with the low-ammunition multiplier: the larger counts. */
  interval: { other: [1, 1.25], mortar: [1.25, 1.5], howitzer: [1.5, 2] } as Record<string, readonly [number, number]>,
  /** Move speed x in CUT (after grace): foot and towed, vehicles. */
  cutMoveFoot: 0.85,
  cutMoveVehicle: 0.7,
  /** A vehicle CUT this long (s) in a pocket with less than vehicleFuelStock cargo inside does not move. */
  vehicleFuelS: 240,
  vehicleFuelStock: 5,
  /** Surrender: routing this long (s) in a sealed pocket with a captor, morale under surrenderMorale, seal at least surrenderSeal. */
  surrenderAfterS: 8,
  surrenderMorale: 45,
  surrenderSeal: 1,
  /** A rout goes this far back along the feed route (m). */
  retreatM: 320,
  /** The DRY mark (Unit.supplyMark bit 2): ammunition below this and nothing has reached the unit. */
  dryAmmo: 0.3,
  /** Works (fixed units; SUPPLY_AB.works): share of a load regained per second on FULL / STRETCHED / CUT ground (was 0.012 from nothing everywhere), taken from the nearest own stock within worksStockM (none there: the STRETCHED rate, unpaid: the crew's own carrying). */
  worksRefill: [0.012, 0.006, 0] as readonly number[],
  worksStockM: 900,
  /** A STRETCHED unit is handed ammunition at this share of its rate. */
  stretchedRefill: 0.5,
  /** A threat whose head is within this of an interdicted or cut feed route of ours is a SERIOUS threat for the defender's ladder (m). */
  feedThreatM: 260,
} as const;

export type SupplyLevel = 0 | 1 | 2; // FULL, STRETCHED, CUT
interface UnitState { level: SupplyLevel; since: number; want: SupplyLevel; wantSince: number; routSince: number; pocket: number; /** In a SEALED pocket that has a captor (the surrender's conditions). */ caught: boolean }
const states = new WeakMap<Unit, UnitState>();
const blank = (now: number): UnitState => ({ level: 0, since: now, want: 0, wantSince: now, routSince: -1, pocket: 0, caught: false });

/** The staff's copy of a unit (staff.ts): CUT since then, or not cut (null). */
export const copyCut = (u: Unit, since: number | null): void => { if (since === null) states.delete(u); else states.set(u, { ...blank(since), level: 2, want: 2 }); };
/** Since when `u` is CUT; null: it is not. */
export const cutSince = (u: Unit): number | null => { const s = states.get(u); return s && s.level === 2 ? s.since : null; };

export const statesOn = (): boolean => SUPPLY_AB.field && SUPPLY_AB.states;

/** The supply level of `u`: 0 FULL, 1 STRETCHED, 2 CUT (as held for `holdS`). */
export const supplyLevel = (u: Unit): SupplyLevel => (statesOn() ? (states.get(u)?.level ?? 0) : 0);
/** CUT and past the grace: the penalties count. */
function cutNow(u: Unit, now: number): boolean {
  const s = states.get(u);
  return !!s && s.level === 2 && now - s.since >= SUPPLY_STATE.graceS;
}
export const isCutOff = (world: World, u: Unit): boolean => statesOn() && cutNow(u, world.time);
/** What `Unit.supplyRatio` carries (the one writer, convoy.convoySecond, asks): FULL 1, STRETCHED 0.5, CUT 0. */
export const stateRatio = (u: Unit): number => [1, 0.5, 0][supplyLevel(u)];

/** Fire interval x of the supply state (combat.intervalMul takes the larger of this and the low-ammunition factor). */
export function supplyIntervalMul(world: World, u: Unit): number {
  if (!statesOn()) return 1;
  const s = states.get(u);
  if (!s || s.level === 0) return 1;
  const row = SUPPLY_STATE.interval[u.def.id] ?? SUPPLY_STATE.interval.other;
  return s.level === 2 && world.time - s.since >= SUPPLY_STATE.graceS ? row[1] : row[0];
}

/** Move speed x of the supply state; 0: a vehicle out of fuel. */
export const supplyMoveMul = (world: World, u: Unit): number => supplyMoveMulAs(world, u, u.def.kind === 'vehicle');
/** The same for `u` taken as a vehicle or not (a gun behind its tow truck is one: movement.speedOf, tow.towStep). */
export function supplyMoveMulAs(world: World, u: Unit, vehicle: boolean): number {
  if (!statesOn()) return 1;
  const s = states.get(u);
  if (!s || s.level !== 2 || world.time - s.since < SUPPLY_STATE.graceS) return 1;
  if (!vehicle) return SUPPLY_STATE.cutMoveFoot;
  if (!isSupplyTruck(u.def) && world.time - s.since >= SUPPLY_STATE.vehicleFuelS && s.pocket < 0) return 0;
  return SUPPLY_STATE.cutMoveVehicle;
}
/** Seconds until a vehicle that is CUT stands for want of fuel (Infinity: it is fed). */
export const fuelLeftS = (world: World, u: Unit): number => { const s = statesOn() ? states.get(u) : undefined; return s && s.level === 2 ? Math.max(0, SUPPLY_STATE.vehicleFuelS - (world.time - s.since)) : Infinity; };
/** A vehicle that stands for want of fuel. */
export const outOfFuel = (world: World, u: Unit): boolean => u.def.kind === 'vehicle' && supplyMoveMul(world, u) === 0;

const dryTold = new WeakMap<Unit, V2 | null>();
/**
 * B3: a vehicle with no fuel STANDS, and says so (movement.moveStep asks before it tries to walk): status
 * `status.noFuel`, its owner is told once, and again for every new destination it is given while dry (the answer to a
 * player's move order). True: the step is skipped and the stuck watchdog must not count it (the order is kept: the
 * vehicle drives on when it is fed).
 */
export function noFuelStop(world: World, u: Unit, wantsMove: boolean): boolean {
  if (u.def.kind !== 'vehicle' || !statesOn()) return false;
  if (!outOfFuel(world, u)) { if (dryTold.has(u)) dryTold.delete(u); return false; }
  u.status = 'status.noFuel';
  const told = dryTold.get(u);
  const dest = wantsMove || u.dest ? u.dest : null;
  if (told === undefined || (dest && (!told || dist(told, dest) > 20))) {
    dryTold.set(u, dest ? { x: dest.x, z: dest.z } : (told ?? null));
    world.note(u.owner, 'log.noFuel', { x: Math.round(u.pos.x), z: Math.round(u.pos.z) }, 'warn');
  }
  return true;
}

/** Does a broken squad here lay down its arms instead of rallying (morale.ts asks before it lets a rout end)? */
export function holdsNoRally(world: World, u: Unit): boolean {
  if (!statesOn() || !SUPPLY_AB.surrender) return false;
  const s = states.get(u);
  // (only where it could surrender: sealed, with a captor. A body cut off by a blown bridge with nobody round it rallies as anywhere.)
  return !!s && s.level === 2 && s.caught && s.routSince >= 0 && u.morale < SUPPLY_STATE.surrenderMorale + 10 && world.time - s.since >= SUPPLY_STATE.graceS;
}

function surrender(world: World, u: Unit, p: Pocket): void {
  removeUnit(world, u, 'surrendered', p.captor); // (damage.ts: the one door beside applyDamage)
  world.note(u.owner, 'log.surrendered', { x: Math.round(u.pos.x), z: Math.round(u.pos.z) }, 'warn');
  if (p.captor >= 0) world.note(p.captor, 'log.prisoners', { x: Math.round(u.pos.x), z: Math.round(u.pos.z) }, 'info');
}

const alerted = new WeakMap<Faction, Map<number, number[]>>();

/** Once a second from sim.step (after the field's tick): unit states, surrender, the verdict on parties. */
export function supplyStateSecond(world: World): void {
  if (!statesOn()) return;
  const now = world.time;
  const fields: (SupplyField | null)[] = world.factions.map((f) => (f.alive ? supplyField(world, f.id) : null));
  for (const u of world.aliveUnits) {
    if (u.hp <= 0 || u.fixed) continue;
    const fd = fields[u.owner];
    if (!fd) continue;
    let s = states.get(u);
    if (!s) states.set(u, (s = blank(now)));
    const k = u.rail?.stage === 'aboard' ? -2 : readCell(fd, u.pos);
    const want: SupplyLevel = k === -2 ? 0 : k < 0 ? 2 : (Math.min(2, fd.trace[k]) as SupplyLevel);
    if (want !== s.want) { s.want = want; s.wantSince = now; }
    if (s.level !== s.want && now - s.wantSince >= SUPPLY_STATE.holdS) { s.level = s.want; s.since = now; }
    const pid = k >= 0 ? fd.pocketId[k] : 0;
    const p = pid > 0 ? fd.pockets[pid - 1] : null;
    // pocket: 0 none, +id a pocket with stock, -id one without (vehicles run dry)
    s.pocket = p ? (p.stockSp >= SUPPLY_STATE.vehicleFuelStock ? p.id : -p.id) : s.level === 2 ? -1 : 0;
    s.caught = !!p && p.sealed && p.captor >= 0 && p.sealQuality >= SUPPLY_STATE.surrenderSeal;
    s.routSince = u.routing ? (s.routSince < 0 ? now : s.routSince) : -1;
    if (SUPPLY_AB.surrender && p && s.level === 2 && u.routing && s.caught
      && now - s.since >= SUPPLY_STATE.graceS && now - s.routSince >= SUPPLY_STATE.surrenderAfterS && u.morale < SUPPLY_STATE.surrenderMorale && !isSupplyTruck(u.def)) surrender(world, u, p);
  }
  for (const f of world.factions) {
    if (!f.alive) continue;
    // alerts: a sealed pocket of ours is new / gone (and its captor is told)
    const fd = fields[f.id];
    if (!fd) continue;
    let seen = alerted.get(f);
    if (!seen) alerted.set(f, (seen = new Map()));
    const live = new Set<number>();
    for (const p of fd.pockets) {
      if (!p.sealed || p.armed < SUPPLY_NET.pocketMinUnits) continue;
      live.add(p.id);
      if (seen.has(p.id)) { seen.set(p.id, p.units.slice()); continue; }
      if (now - p.since < SUPPLY_STATE.holdS) { live.delete(p.id); continue; }
      seen.set(p.id, p.units.slice());
      world.note(f.id, 'log.pocketFormed', { n: p.units.length, x: Math.round(p.centre.x), z: Math.round(p.centre.z) }, 'alert');
      if (p.captor >= 0) world.note(p.captor, 'log.enemyPocket', { n: p.units.length, x: Math.round(p.centre.x), z: Math.round(p.centre.z) }, 'info');
    }
    // gone: relieved when most of those who were in it still live, destroyed otherwise
    for (const [id, units] of [...seen]) {
      if (live.has(id)) continue;
      seen.delete(id);
      const left = units.filter((u) => world.unitAlive(u)).length;
      world.note(f.id, left * 2 >= units.length ? 'log.pocketRelieved' : 'log.pocketDestroyed', { n: left }, left * 2 >= units.length ? 'info' : 'alert');
    }
  }
}

/**
 * Where a routed or withdrawing unit goes (tacticsFallback.routPoint asks first): in a cut pocket the pocket's centre
 * of mass; else `retreatM` back along its line of communication toward the capital (round denied ground). Null: no field, or no route
 * (the old rule then: toward the capital).
 */
export function retreatToward(world: World, u: Unit): V2 | null {
  if (!statesOn() || !SUPPLY_AB.retreat) return null;
  const fd = supplyField(world, u.owner);
  if (!fd) return null;
  const k = readCell(fd, u.pos);
  const pid = k >= 0 ? fd.pocketId[k] : 0;
  if (pid > 0 && fd.pockets[pid - 1].sealed) return fd.pockets[pid - 1].centre;
  if (k < 0 || fd.trace[k] === 2) return null;
  // (the line of communication from the capital, not the nearest depot: that may lie forward)
  let r = capitalRoute(world, u.owner, fd, u.pos);
  if (!r.ok) r = feedRouteIn(fd, u.pos);
  if (!r.ok || r.path.length < 2) return null;
  let left: number = SUPPLY_STATE.retreatM;
  for (let i = r.path.length - 1; i > 0; i--) {
    const seg = dist(r.path[i], r.path[i - 1]);
    if (seg >= left) { const t = left / Math.max(1, seg); return { x: r.path[i].x + (r.path[i - 1].x - r.path[i].x) * t, z: r.path[i].z + (r.path[i - 1].z - r.path[i].z) * t }; }
    left -= seg;
  }
  return r.path[0];
}

/** Is the ground at `p` cut off from `f`'s capital (reinforcements and lifts are not sent there: cityai.ts, liftRide.ts)? */
export function cutAt(world: World, f: number, p: V2): boolean {
  if (!statesOn()) return false;
  const fd = supplyField(world, f);
  if (!fd) return false;
  const k = readCell(fd, p);
  return k < 0 || fd.trace[k] === 2;
}

// ---- posture: lowered intents by supply state (docs/SUPPLY_DESIGN.md 5.6; switch SUPPLY_AB.posture) ----

const postureOn = (): boolean => statesOn() && SUPPLY_AB.posture;

/** The share of its rate a unit is handed ammunition at (convoy.handOver): STRETCHED half. */
export const supplyRefillMul = (u: Unit): number => (postureOn() && supplyLevel(u) === 1 ? SUPPLY_STATE.stretchedRefill : 1);

/** The point of a route nearest to `p`: how far `p` is from it, and how much of the route is left from there to its end. */
function nearestOnRoute(route: readonly V2[], p: V2): { d: number; toEnd: number } {
  let best = { d: Infinity, toEnd: 0 };
  let after = 0;
  for (let i = route.length - 1; i > 0; i--) {
    const a = route[i - 1];
    const b = route[i];
    const len = dist(a, b);
    const t = len > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / (len * len))) : 0;
    const d = Math.hypot(a.x + (b.x - a.x) * t - p.x, a.z + (b.z - a.z) * t - p.z);
    if (d < best.d) best = { d, toEnd: after + (1 - t) * len };
    after += len;
  }
  return best;
}

/**
 * The defender's reader (defence.ts, one hook in the threat level): the enemy body whose head is at `head` stands on a
 * feed route of ours that the field already calls interdicted or cut. Such a threat is SERIOUS whatever its size: the
 * ladder then commits the operational reserve against it (which reopens the route), and its withdraw-before-closure
 * rules see it.
 */
export function feedHit(world: World, f: number, head: V2 | null): boolean {
  if (!postureOn() || !head) return false;
  for (const m of missionsOf(world, f).values()) {
    if (m.trace === 0 || m.route.length < 2) continue;
    // (not who stands before the last neckLookM up to the supply point: that is the mission's own front, not a threat to its feed.
    // Judged by the part of the route NEAREST to him: cutting that end off and measuring to the rest left him within feedThreatM of it)
    const at = nearestOnRoute(m.route, head);
    if (at.d <= SUPPLY_STATE.feedThreatM && at.toEnd > SUPPLY_NET.neckLookM) return true;
  }
  return false;
}

/**
 * Works consume supply (docs/SUPPLY_DESIGN.md 2.6; supply.supplyTick's fixed branch asks). Under the old rule, still in force
 * with SUPPLY_AB.works off, a fixed unit regained 1.2 % of a load per second from nothing, wherever it stood. By this one, by the state of its ground: FULL twice that, drawn
 * from the nearest own stock; STRETCHED today's rate; CUT nothing: what it holds is all it has, then it is silent.
 * False: the switch is off and the caller keeps the old rule.
 */
export function worksRefill(world: World, u: Unit, seconds: number): boolean {
  if (!statesOn() || !SUPPLY_AB.works) return false;
  if (u.ammo >= 1) return true;
  const fd = supplyField(world, u.owner);
  const k = fd ? readCell(fd, u.pos) : -1;
  let lv = !fd ? 0 : k < 0 ? 2 : Math.min(2, fd.trace[k]);
  let rate = SUPPLY_STATE.worksRefill[lv];
  if (rate <= 0) return true;
  const want = Math.min(1 - u.ammo, rate * seconds);
  const sp = want * u.def.supplyDemand;
  const from = lv === 0 ? nearestStock(world, u.owner, u.pos, sp, SUPPLY_STATE.worksStockM) : null;
  if (lv === 0 && !from) { lv = 1; rate = SUPPLY_STATE.worksRefill[1]; }
  const add = Math.min(1 - u.ammo, rate * seconds);
  if (from) from.stock -= add * u.def.supplyDemand;
  u.ammo += add;
  return true;
}


/**
 * B2 (stage D review): where "the rear" is for a unit that is CUT OFF. The older rules all took the capital for it
 * (a hurt unit walks to the capital zone, a squad falls back toward the capital's exit, a crew sites its gun on the
 * capital's side, an empty unit walks to a stock), and never asked the trace: from a pocket that is a walk into the
 * ring. For a unit on ground with no way home: the middle of its pocket; with no pocket on record, the nearest own
 * source on its own ground; else where it stands. NULL for a unit on linked ground (the old rule is right there) and
 * with the states off. One helper, called by behaviorUtil.homeFor (every fall-back bound), behavior.ts (the hurt
 * unit's retreat), the crews' rear and settlements.rearmDuty (through `sameGround`).
 */
export function rearOf(world: World, u: Unit): V2 | null {
  if (!statesOn() || !SUPPLY_AB.retreat) return null;
  const fd = supplyField(world, u.owner);
  if (!fd) return null;
  const k = readCell(fd, u.pos);
  if (k >= 0 && fd.comp[k] === fd.home) return null;
  const pid = k >= 0 ? fd.pocketId[k] : 0;
  if (pid > 0) return fd.pockets[pid - 1].centre;
  let best: V2 | null = null;
  let bd = Infinity;
  if (k >= 0) for (const s of fd.sources) {
    if (fd.comp[s.cell] !== fd.comp[k]) continue;
    const d = dist(s.pos, u.pos);
    if (d < bd) { bd = d; best = s.pos; }
  }
  return best ?? { x: u.pos.x, z: u.pos.z };
}

/** `a` and `b` lie on the same ground of `f` (no denied ground or water between them on foot); true with the field off. */
export function sameGround(world: World, f: number, a: V2, b: V2): boolean {
  if (!statesOn()) return true;
  const fd = supplyField(world, f);
  if (!fd) return true;
  const ka = readCell(fd, a);
  const kb = readCell(fd, b);
  return ka < 0 || kb < 0 || fd.comp[ka] === fd.comp[kb];
}
