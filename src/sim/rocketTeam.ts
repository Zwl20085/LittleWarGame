import { SECTORS } from './sectorTable';
import { transfer } from './unitIntent';
import type { WeaponDef } from '../data/types';
import { hitOn, penAtRange, plated } from './armourFacing';
import { knownEnemyMix } from './cityai';
import { canEngage, fireDirect, muzzleHeight } from './combat';
import { threatsOf } from './defenceTable';
import { aliveMembers } from './formulas';
import { holdsForFriend } from './lineOfFire';
import { rocketReady, ROUNDS, ROUNDS_AB, roundsMax, spendRound } from './rounds';
import { drawRadius, inContact, nearestStock } from './settlements';
import { housedIn } from './shelter';
import { hostileMask } from './spatial';
import { recordShot } from './stats';
import { garrisonCover } from './structures';
import { sameGround } from './supplyState';
import { Ground } from './terrain';
import { trenchProtection } from './trenchSlots';
import type { Unit } from './types';
import { dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage E, rocket launchers (docs/STAGE_E_SPEC.md section 3): one man with a launcher in every third rifle squad, not a unit
 * of its own. The weapon is `rocket_launcher` in weapons.csv and goes through the same projectile, plate and damage code as any
 * gun; its rounds are counted by rounds.ts (two, refilled at towns and the capital only). It fires by itself; the player may hold it.
 */
export const ROCKET = {
  /** Launchers for this share of a side's rifle squads, from unlockS on; shareArmour when more than armourShare of the known enemy is armour (the test cityai buys AT guns by). */
  share: 1 / 3,
  shareArmour: 1 / 2,
  armourShare: 0.2,
  unlockS: 240,
  types: ['infantry', 'motor_inf'] as readonly string[],
  /** Lost when the squad is down to this many men. */
  lostAtMen: 2,
  /** Looks for a target this often (s). */
  lookS: 0.5,
  /** A good shot: this chance to defeat the plate shown. Nearer than closeM: closeChance is enough (as for the tank the player named). */
  goodChance: 0.5,
  closeM: 35,
  closeChance: 0.2,
  /** At most this many launchers fire at one tank within volleyS. */
  perTank: 2,
  volleyS: 1,
  /** Pillbox or bunker: within workM, at workDamage, and only with no plated vehicle known within workTankM. */
  workM: 60,
  workDamage: 0.5,
  workTankM: 200,
  /** A tank this near is one the squad can deal with: it takes cover where it is and does not fall back (squadLadder rung `tank`). */
  stayM: 120,
  /** Ambush: hidden and not shot at, the whole squad keeps still for a tank without a good shot, at most this long a tank (s). */
  ambushMaxS: 20,
  /** Fetching rockets: a depot at most this far off (straight; the way is about a quarter longer), no more than awayShare of the front's launcher squads at a time, given up after fetchMaxS, tried again after fetchRetryS. */
  fetchM: 560,
  awayShare: 0.25,
  fetchMaxS: 120,
  fetchRetryS: 60,
  /** ... with no confirmed threat within this of the squad. */
  threatM: 600,
} as const;

/** Switches (launchers as a whole: ROUNDS_AB.rockets): `ambush` holding fire while hidden; `stay` the ladder rung; `fetch` going back for rockets; `works` firing at pillboxes. */
export const ROCKET_AB = { ambush: true, stay: true, fetch: true, works: true };

const launcherOf = (world: World): WeaponDef | undefined => world.data.weapons.get('rocket_launcher');
const rifleSquad = (u: Unit): boolean => !u.fixed && ROCKET.types.includes(u.def.id);

// ---------------------------------------------------------------- who carries one

interface Issue { readonly carriers: number[]; readonly squads: number[]; readonly quota: number[] }
const issues = new WeakMap<World, Issue>();

/** Once per second (settlements.drawSecond): launchers lost with their squads, and how many each side may have. */
export function launcherSecond(world: World): void {
  let s = issues.get(world);
  if (!s) issues.set(world, (s = { carriers: [], squads: [], quota: [] }));
  for (let f = 0; f < world.factions.length; f++) s.carriers[f] = s.squads[f] = s.quota[f] = 0;
  if (!ROUNDS_AB.on || !ROUNDS_AB.rockets) return;
  for (const u of world.aliveUnits) {
    if (u.hp <= 0 || !rifleSquad(u)) continue;
    s.squads[u.owner]++;
    if (!u.launcher) continue;
    if (aliveMembers(u.def, u.hp, u.def.maxHp) <= ROCKET.lostAtMen) {
      u.launcher = false;
      u.rockets = 0;
    } else s.carriers[u.owner]++;
  }
  if (world.time < ROCKET.unlockS) return;
  for (const f of world.factions) {
    // (what it faces is only asked while there are launchers to give out between the two shares)
    let share: number = ROCKET.share;
    if (s.carriers[f.id] >= share * s.squads[f.id] && s.carriers[f.id] < ROCKET.shareArmour * s.squads[f.id]) {
      const mix = knownEnemyMix(world, f.id);
      if (mix.total > 0 && mix.armor / mix.total > ROCKET.armourShare) share = ROCKET.shareArmour;
    }
    s.quota[f.id] = Math.floor(share * s.squads[f.id] + 1e-9);
  }
}

/** A rifle squad at an own stock or at the muster field takes a launcher when its side is short of them; the rockets come from the stock (rounds.giveRounds). */
export function issueLauncher(world: World, u: Unit): void {
  const s = issues.get(world);
  if (!s || u.launcher || !rifleSquad(u) || s.carriers[u.owner] >= s.quota[u.owner]) return;
  if (aliveMembers(u.def, u.hp, u.def.maxHp) <= ROCKET.lostAtMen) return;
  u.launcher = true;
  u.rockets = 0;
  s.carriers[u.owner]++;
}

// ---------------------------------------------------------------- firing

interface Mem { nextAt: number; waitId: number; waitSince: number; lyingAt: number }
const mems = new WeakMap<Unit, Mem>();
function memOf(u: Unit): Mem {
  let m = mems.get(u);
  if (!m) mems.set(u, (m = { nextAt: -1e9, waitId: -1, waitSince: 0, lyingAt: -1e9 }));
  return m;
}
/** Launchers that fired at a tank in the last volleyS. */
const volleys = new WeakMap<Unit, { at: number; n: number }>();
const volleyFull = (world: World, t: Unit): boolean => {
  const v = volleys.get(t);
  return !!v && world.time - v.at < ROCKET.volleyS && v.n >= ROCKET.perTank;
};

const SC: Unit[] = [];

/**
 * The tank worth a rocket now (null: wait). A good shot (goodChance on the plate shown), or any fair one within closeM or at
 * the tank the player pointed out; the best is chance x damage, the one already hurt when equal.
 */
export function rocketTarget(world: World, u: Unit): Unit | null {
  const w = launcherOf(world);
  if (!w || !rocketReady(u)) return null;
  const named = u.manual?.type === 'focus' ? u.manual.targetId : -1;
  let best: Unit | null = null;
  let bs = 0;
  for (const t of world.spatial.queryOwners(u.pos.x, u.pos.z, w.range, hostileMask(world, u.owner), SC)) {
    if (t.hp <= 0 || !plated(t.def) || t.rail?.stage === 'aboard' || !world.isHostile(u.owner, t.owner)) continue;
    const d = dist(u.pos, t.pos);
    if (d > w.range || d < w.minRange) continue;
    const h = hitOn(t.def, t.heading, headingTo(t.pos, u.pos), penAtRange(w, d));
    if (h.chance < (t.id === named || d <= ROCKET.closeM ? ROCKET.closeChance : ROCKET.goodChance) || volleyFull(world, t)) continue;
    const s = h.chance * h.damageMul + (t.id === named ? 10 : 0) + (t.hp < t.def.maxHp ? 0.01 : 0);
    if (s <= bs) continue;
    const block = canEngage(world, u, w, t);
    if (block !== null && block !== 'MOVING') continue;
    bs = s;
    best = t;
  }
  return best;
}

/** A manned pillbox or bunker near, and no tank known about. */
function workTarget(world: World, u: Unit, w: WeaponDef): Unit | null {
  if (!ROCKET_AB.works) return null;
  let best: Unit | null = null;
  let bd: number = ROCKET.workM;
  for (const t of world.spatial.queryOwners(u.pos.x, u.pos.z, ROCKET.workTankM, hostileMask(world, u.owner), SC)) {
    if (t.hp <= 0 || !world.isHostile(u.owner, t.owner) || !world.knows(u.owner, t)) continue;
    if (plated(t.def)) return null;
    const d = dist(u.pos, t.pos);
    if (d < bd && garrisonCover(t) !== null && canEngage(world, u, w, t) === null) {
      bd = d;
      best = t;
    }
  }
  return best;
}

/** Per tick for a squad with a launcher (combat.updateWeapons, after its own weapons and grenades). */
export function rocketFire(world: World, u: Unit): void {
  if (!rocketReady(u) || u.moving || u.moraleState === 'pinned') return;
  const m = memOf(u);
  if (world.time < m.nextAt) return;
  m.nextAt = world.time + ROCKET.lookS;
  const w = launcherOf(world);
  if (!w) return;
  const tank = rocketTarget(world, u);
  const t = tank ?? workTarget(world, u, w);
  if (!t || holdsForFriend(world, u, w, t)) return;
  spendRound(u, 'rockets');
  m.nextAt = world.time + w.interval;
  if (tank) {
    const v = volleys.get(tank);
    if (v && world.time - v.at < ROCKET.volleyS) v.n++;
    else volleys.set(tank, { at: world.time, n: 1 });
  }
  const dir = headingTo(u.pos, t.pos);
  const at = { x: u.pos.x + Math.cos(dir) * 0.5, y: u.y + muzzleHeight(u), z: u.pos.z + Math.sin(dir) * 0.5 };
  fireDirect(world, u, w, t, at, tank ? 1 : ROCKET.workDamage);
  u.lastFiredAt = world.time;
  recordShot(world.stats, u);
  world.tap?.shot(u, w, t);
  world.emit({ t: 'muzzle', pos: at, dir, big: true, weapon: w.id });
}

// ---------------------------------------------------------------- the ladder's questions

/** Where nobody sees it until it fires: woods, a house, a trench bay, a pillbox. */
export const hidden = (world: World, u: Unit): boolean =>
  world.terrain.groundAt(u.pos.x, u.pos.z) === Ground.Forest || housedIn(world, u) >= 0 || trenchProtection(u) !== null || garrisonCover(u) !== null;

/** Can the squad deal with a tank `d` m away (it stays, squadLadder rung `tank`)? */
export const facesTank = (u: Unit, d: number): boolean => ROCKET_AB.stay && rocketReady(u) && d <= ROCKET.stayM;

/** Lying in ambush for `tank`: hidden, not shot at, no good shot yet, and not for longer than ambushMaxS. */
export function inAmbush(world: World, u: Unit, tank: Unit, underFire: boolean): boolean {
  const m = memOf(u);
  if (m.waitId !== tank.id) {
    m.waitId = tank.id;
    m.waitSince = world.time;
  }
  const lies = ROCKET_AB.ambush && !underFire && !u.moving && world.time - m.waitSince < ROCKET.ambushMaxS && hidden(world, u);
  if (lies) m.lyingAt = world.time;
  return lies;
}

/** It lay in ambush at its last look (the ladder asks about every 0.4 s): no grenade gives it away (closeAssault.closeDefence). */
export const lying = (world: World, u: Unit): boolean => u.launcher && world.time - (mems.get(u)?.lyingAt ?? -1e9) < 1.5;

// ---------------------------------------------------------------- fetching rockets

interface Trip { until: number; retryAt: number }
const trips = new WeakMap<Unit, Trip>();
const away = (world: World, u: Unit): boolean => (trips.get(u)?.until ?? -1) > world.time;

/** On its way for rockets (sectors.ts does not deal it). */
export const fetching = away;

/** May its sector do without it: does it keep at least its screen (Sector.required squads) when this one goes? */
function spareOfSector(world: World, u: Unit): boolean {
  const i = u.intent;
  const s = i?.owner === 'sector' ? world.factions[u.owner].command.sectors?.list.find((x) => x.taskId === i.missionId) : undefined;
  if (!s) return false;
  let n = 0;
  for (const o of world.unitsOf(u.owner)) if (o !== u && o.hp > 0 && !o.routing && o.intent?.owner === 'sector' && o.intent.missionId === s.taskId && SECTORS.screenKinds.includes(o.def.id)) n++;
  return n >= Math.max(1, s.required);
}

/** The launcher squads of `u`'s front, and how many of them are away for rockets. */
function othersAway(world: World, u: Unit): boolean {
  let n = 0;
  let gone = 0;
  for (const o of world.unitsOf(u.owner)) {
    if (o.hp <= 0 || !o.launcher || o.frontId !== u.frontId) continue;
    n++;
    if (away(world, o)) gone++;
  }
  return gone + 1 > Math.max(1, ROCKET.awayShare * n);
}

/**
 * End of the rearm duty (settlements.rearmDuty): a launcher squad with no rocket left walks to a town for more, but only one that
 * nobody needs: its front's, a reserve's or a squad its sector has above its screen, out of contact, no confirmed threat about, a depot near, few others away.
 */
export function fetchRockets(world: World, u: Unit, moveTo: (w: World, u: Unit, d: V2) => void, stop: (u: Unit) => void): boolean {
  if (!u.launcher || !ROCKET_AB.fetch || roundsMax(u, 'rockets') === 0) return false;
  const trip = trips.get(u);
  const going = trip !== undefined && trip.until > world.time;
  if (going ? u.rockets >= roundsMax(u, 'rockets') : u.rockets > 0) {
    if (going) trip.until = -1;
    return false;
  }
  if (!going && trip && world.time < trip.retryAt) return false;
  const free = !u.manual && !u.spearhead && u.opRole === 'line' && (!u.intent || u.intent.owner === 'reserve' || (!going && spareOfSector(world, u))) && u.targetId === null && !inContact(world, u);
  const place = free && (going || !othersAway(world, u)) && !threatsOf(world.factions[u.owner]).some((t) => dist(t.pos, u.pos) < ROCKET.threatM)
    ? nearestStock(world, u.owner, u.pos, ROUNDS.rockets.sp * roundsMax(u, 'rockets'), ROCKET.fetchM, (p) => sameGround(world, u.owner, u.pos, p.pos))
    : null;
  if (!place) {
    trips.set(u, { until: -1, retryAt: world.time + ROCKET.fetchRetryS });
    return false;
  }
  // (the sector is told, and does not deal it again until it is back: sectors.dealable)
  if (u.intent?.owner === 'sector') transfer(u, null, 'rockets');
  if (!going) trips.set(u, { until: world.time + ROCKET.fetchMaxS, retryAt: world.time + ROCKET.fetchMaxS + ROCKET.fetchRetryS });
  if (dist(u.pos, place.pos) > drawRadius(world, place) * 0.85) moveTo(world, u, place.pos);
  else stop(u);
  u.status = 'status.fetchRockets';
  return true;
}
