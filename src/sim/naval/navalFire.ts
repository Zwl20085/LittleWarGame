import { indirectRow, sigmaAt } from '../indirectTable';
import type { WeaponDef } from '../../data/types';
import { arcClear, solveArc } from '../ballistics';
import { applyDamage } from '../damage';
import { firepowerScale } from '../formulas';
import { placeOwner } from '../settlements';
import { recordShot } from '../stats';
import type { Place, Projectile, Unit, V3 } from '../types';
import { DEG, angleDiff, dist, headingTo, turnToward, type V2 } from '../vec';
import type { World } from '../world';
import { takePrize } from './seaTrade';
import { nearHq, shoreMarks } from './shore';
import { BATTERY, HOME_PORT, TORPEDO, batteryAgainst, dived, harbourOf, hasTubes, homeWorks, hullDist, isMerchant, isSubmarine, isWarship, navyOf, seaRange, specOf } from './ships';

/**
 * GUNS AT SEA: what ships fire at, the batteries of the ports, and what a shell does to a hull. The shells are ordinary projectiles
 * (combat.updateProjectiles); damage.resolveBlast hands every burst to `blastAtSea`. Only what the side sees is fired at (his own barrage excepted).
 */
export const NAVAL_FIRE = {
  /** A gun is laid this well before it fires (degrees), and looks for a target this often (s). */
  laidDeg: 5, lookS: 0.6,
  /** A ship that lies this near the quay of her home port (m) and has not fired for so long (s) is not shelled by a fleet. */
  homeM: 650, peaceS: 20,
  /** A shell bursting this near a hull (m) has struck it. */
  hitM: 2.5,
  /** Ammunition a ship keeps for ships: it does not shell the land below this. */
  keepAmmo: 0.3,
  /** What stands within `muteM` of a place there was no line of fire to is left alone for this long (s). */
  muteS: 20, muteM: 40,
  /** Turrets do not fire over the ship's own works: those ahead not this near to dead astern, the one aft not this near to dead ahead (rad). */
  blindRad: 0.6,
  /** Scatter grows by this share for every metre a second the target makes. */
  dodge: 0.02,
  /** The first salvo at a target falls wide (x), each that follows closer, down to the last; at a new target: from the start. */
  spread: [1.35, 1.1, 0.9, 0.75, 0.65] as readonly number[],
} as const;

/** Can gun `k` of the salvo be laid on bearing `want`? */
function bears(u: Unit, k: number, want: number): boolean {
  const off = Math.abs(angleDiff(want, u.heading));
  const n = specOf(u).salvo;
  if (u.def.arm === 'carrier') return true;
  const aft = u.def.arm === 'battleship' ? k >= 6 : k >= n / 2;
  return aft ? off > NAVAL_FIRE.blindRad : off < Math.PI - NAVAL_FIRE.blindRad;
}

/** Depth charges: near enough to be over her (m), a pattern of so many, seconds between two (from a ship, from a home port), and what one does (before the tempo of the war). */
const DEPTH = { overM: 70, pattern: 3, gapS: 6, portGapS: 3, sigmaM: 16, radiusM: 26, damage: 1900 } as const;

const muzzle = (u: Unit, k: number): V3 => {
  const s = specOf(u);
  const big = u.def.arm === 'battleship';
  // (a battleship: three turrets of three guns; a destroyer: four of which one shell each is reckoned)
  const mount = big ? Math.floor(k / 3) : k;
  const along = (0.3 - (0.6 * mount) / (big ? 2 : Math.max(1, s.salvo - 1))) * s.lengthM;
  const side = big ? ((k % 3) - 1) * 2.4 : 0;
  const out = big ? 11 : 6;
  return { x: u.pos.x + Math.cos(u.heading) * along + Math.cos(u.turret) * out - Math.sin(u.turret) * side, y: u.y + (big ? 9 : 5), z: u.pos.z + Math.sin(u.heading) * along + Math.sin(u.turret) * out + Math.cos(u.turret) * side };
};

function shell(world: World, w: WeaponDef, m: V3, at: V2, sigma: number, who: { owner: number; id: number; type: string; power: number }): boolean {
  const g = world.data.rules.simulation.gravity_mps2;
  const x = at.x + world.rngScatter.normal() * sigma;
  const z = at.z + world.rngScatter.normal() * sigma;
  const res = solveArc(m, { x, y: world.terrain.surfaceAt(x, z), z }, w.muzzleSpeed, g, w.minElevationDeg, w.maxElevationDeg, false);
  if (!res.ok) return false;
  const h = (a: number, b: number): number => world.terrain.surfaceAt(a, b) + world.terrain.buildingH(a, b);
  let sol = res.sol;
  if (!arcClear(m, sol, g, h)) {
    if (!res.alt || !arcClear(m, res.alt, g, h)) return false;
    sol = res.alt;
  }
  const p: Omit<Projectile, 'id' | 'prev' | 'age' | 'done'> = {
    owner: who.owner, weapon: w, kind: 'shell', pos: { ...m }, vel: sol.vel, targetId: null, intendedHit: false, sourceId: who.id, srcType: who.type,
    damage: w.damage * who.power, blastRadius: w.blastRadius, suppression: w.suppression, penetration: w.penetration,
  };
  world.projectiles.push({ ...p, id: world.newId(), prev: { ...p.pos }, age: 0, done: false });
  return true;
}

/** Where a ship under way will be when the shell comes down. */
function lead(t: Unit, from: V2, speed: number): V2 {
  if (Math.abs(t.speedNow) < 0.3) return t.pos;
  const s = (dist(from, t.pos) / speed) * 1.12 * t.speedNow;
  return { x: t.pos.x + Math.cos(t.heading) * s, z: t.pos.z + Math.sin(t.heading) * s };
}

/** Is own infantry or armour within the burst of a shell laid at `p`? */
export function ownNear(world: World, f: number, p: V2, r: number): boolean {
  return world.spatial.findOwner(p.x, p.z, r, 0xff, (o) => o.hp > 0 && !world.isHostile(f, o.owner)) !== null;
}

/** What a ship's guns are laid on: a ship, the place its task names (`told`), or a battery or mark on land within reach. */
interface Aim { readonly at: V2; readonly ship: Unit | null; readonly told: boolean }
/** Places a ship had no line of fire to: left alone for a while. */
interface Mute { readonly at: V2; readonly until: number }

/** Is ship `t` in the port of her side that has the heavy guns: a warship also while she takes her berth, a supply or merchant ship only when she lies there? */
function liesAtHome(world: World, t: Unit): boolean {
  if (!isWarship(t) && Math.abs(t.speedNow) > 1) return false;
  for (const h of world.map.sea?.harbours ?? []) {
    if (dist(h.quay, t.pos) > NAVAL_FIRE.homeM) continue;
    const p = world.places.find((q) => q.id === h.place);
    if (p && placeOwner(world, p) === t.owner && homeWorks(p, t.owner)) return true;
  }
  return false;
}

/** Does `u` keep that peace herself? One of a sheltering fleet that lies in port draws no stronger one's fire on her, unless she is fired on. */
const keepsPeace = (world: World, u: Unit): boolean => { const s = u.ship!; return s.task.kind === 'port' && !s.player && navyOf(world.factions[u.owner]).shelter && world.time - u.lastDamagedAt > NAVAL_FIRE.peaceS && liesAtHome(world, u); };

/** No fleet goes for a home port: who lies in it has peace from guns and torpedoes while she does not fire, unless the player says otherwise. */
const inPeace = (world: World, u: Unit, t: Unit): boolean => !u.ship!.player && world.time - t.lastFiredAt > NAVAL_FIRE.peaceS && liesAtHome(world, t);

/** A ship first (the one it was told to, then the most dangerous near), then the battery within reach, then the place on land it was given (the player's word: before the battery), then what of the enemy's lies in reach (shore.ts). */
function pickTarget(world: World, u: Unit, w: WeaponDef, mute: readonly Mute[]): Aim | null {
  const s = u.ship!;
  const told = s.task.kind === 'attack' ? s.task.target : -1;
  const quiet = keepsPeace(world, u);
  let best: Unit | null = null;
  let bs = -Infinity;
  for (const t of world.ships) {
    if (t.hp <= 0 || !world.isHostile(u.owner, t.owner) || !world.visibleTo[u.owner].has(t.id) || dived(world, t) || (quiet && t.primary !== null)) continue;
    if (inPeace(world, u, t)) continue;
    const d = dist(u.pos, t.pos);
    if (d > seaRange(u) || d < w.minRange) continue;
    const v = (t.id === told ? 1000 : 0) + specOf(t).worth * 60 + (t.id === u.targetId ? 80 : 0) + (1 - t.hp / t.def.maxHp) * 60 - d * 0.15;
    if (v > bs) { bs = v; best = t; }
  }
  if (best) return { at: lead(best, u.pos, w.muzzleSpeed), ship: best, told: false };
  const clear = (at: V2): boolean => dist(u.pos, at) <= w.range && !nearHq(world, u.owner, at) && !ownNear(world, u.owner, at, w.blastRadius + indirectRow(w.id).safeM);
  const free = (at: V2): boolean => !mute.some((q) => dist(q.at, at) < NAVAL_FIRE.muteM) && clear(at);
  const place: Aim | null = s.task.kind === 'bombard' && clear(s.task.at) ? { at: s.task.at, ship: null, told: true } : null;
  if (place && s.player) return place;
  // (what is left in the magazines is for ships; only the player's own word spends it on the land)
  if (u.ammo <= NAVAL_FIRE.keepAmmo) return null;
  // (before a battery too, and before what the staff sent her for: it is seen for a moment only)
  for (const k of shoreMarks(world, u.owner)) if (k.truck && dist(u.pos, k.at) >= w.minRange && free(k.at)) return { at: k.at, ship: null, told: false };
  for (const h of world.map.sea?.harbours ?? []) {
    if (dist(h.quay, u.pos) > w.range) continue;
    const p = world.places.find((q) => q.id === h.place);
    if (p && batteryAgainst(world, u.owner, p, placeOwner(world, p)) && free(h.quay)) return { at: h.quay, ship: null, told: false };
  }
  if (place) return place;
  const t = s.task;
  if (t.kind === 'support' && t.shots === 0 && free(t.at) && shoreMarks(world, u.owner).some((k) => k.seen && dist(k.at, t.at) < NAVAL_FIRE.muteM)) return { at: t.at, ship: null, told: false };
  // On any other task: the best of what lies within reach (a ship that waits before a port, or passes the front, does not hold her fire).
  for (const k of shoreMarks(world, u.owner)) if (k.seen && dist(u.pos, k.at) >= w.minRange && free(k.at)) return { at: k.at, ship: null, told: false };
  return null;
}

const looks = new WeakMap<Unit, { readonly until: number; readonly aim: Aim | null; mute: readonly Mute[] }>();

/** One tick of a ship's guns. */
export function shipGuns(world: World, u: Unit): void {
  const w = u.primary;
  if (!w || u.hp <= 0) return;
  if (hasTubes(u) && u.ship!.fish > 0) torpedoes(world, u);
  if (u.def.arm === 'destroyer') depthCharges(world, u);
  if (isSubmarine(u)) { u.turret = u.heading; return; }
  u.cooldown1 = Math.max(0, u.cooldown1 - world.dt);
  let l = looks.get(u);
  if (!l || world.time >= l.until || (l.aim?.ship && l.aim.ship.hp <= 0)) {
    const mute = (l?.mute ?? []).filter((q) => q.until > world.time);
    looks.set(u, (l = { until: world.time + NAVAL_FIRE.lookS, aim: pickTarget(world, u, w, mute), mute }));
  }
  const a = l.aim;
  const now = a?.ship?.id ?? null;
  if (now !== u.targetId || (a && !a.ship && dist(a.at, u.ship!.laid) > 25)) u.ship!.ranged = 0;
  if (a && !a.ship) u.ship!.laid = { x: a.at.x, z: a.at.z };
  u.targetId = now;
    if (!a) {
    u.turret = turnToward(u.turret, u.heading, u.def.turretTurnDegps * DEG * world.dt);
    return;
  }
  const at = a.ship ? lead(a.ship, u.pos, w.muzzleSpeed) : a.at;
  const want = headingTo(u.pos, at);
  u.turret = turnToward(u.turret, want, u.def.turretTurnDegps * DEG * world.dt);
  if (u.cooldown1 > 0 || u.ammo + 1e-9 < w.ammoCost || Math.abs(angleDiff(u.turret, want)) > NAVAL_FIRE.laidDeg * DEG) return;
  const s = specOf(u);
  const d = dist(u.pos, at);
  // (a fast ship is harder to hit, however well it is led)
  const sigma = sigmaAt(w.id, d) * (1 + (a.ship ? Math.abs(a.ship.speedNow) * NAVAL_FIRE.dodge : 0)) * NAVAL_FIRE.spread[Math.min(u.ship!.ranged, NAVAL_FIRE.spread.length - 1)];
  let n = 0;
  for (let k = 0; k < s.salvo; k++) if (bears(u, k, want) && shell(world, w, muzzle(u, k), at, sigma, { owner: u.owner, id: u.id, type: u.def.id, power: firepowerScale(u.def, u.hp, u.def.maxHp) })) {
    world.emit({ t: 'muzzle', pos: muzzle(u, k), dir: u.turret, big: true, weapon: w.id });
    n++;
  }
  u.cooldown1 = n > 0 ? w.interval : 1.5;
  if (n === 0) {
    if (!a.ship && !a.told) looks.set(u, { until: 0, aim: null, mute: [...l.mute, { at: { ...a.at }, until: world.time + NAVAL_FIRE.muteS }] });
    if (u.ship!.task.kind === 'bombard' && !a.ship && dist(a.at, u.ship!.task.at) < 1) u.ship!.noShot = { ...u.ship!.task.at };
    return;
  }
  u.ammo = Math.max(0, u.ammo - w.ammoCost);
  u.lastFiredAt = world.time;
  u.ship!.ranged++;
  recordShot(world.stats, u);
  if (!a.ship) shellsLand(world, u, a.at);
  if (u.ship!.task.kind === 'bombard' && !a.ship && dist(a.at, u.ship!.task.at) < 1) u.ship!.task.shots++;
}

/** The first salvo of a ship that has come to shell the coast: both sides hear of it. */
function shellsLand(world: World, u: Unit, at: V2): void {
  const t = u.ship!.task;
  if (t.kind !== 'support' || t.shots++ > 0) return;
  const args = { unit: u.def.id, x: Math.round(at.x), z: Math.round(at.z) };
  world.note(u.owner, 'log.fleetShells', args, 'info');
  const hit = new Set<number>();
  for (const o of world.spatial.query(at.x, at.z, 120)) if (o.hp > 0 && world.isHostile(u.owner, o.owner)) hit.add(o.owner);
  for (const f of world.factions) if (hit.has(f.id)) world.note(f.id, 'log.fleetShelled', args, 'warn');
}

/** Torpedoes at the enemy warship (else any hull) nearest the ship, ahead of where it steams, a fan of them; not with a friend in the way. */
function torpedoes(world: World, u: Unit): void {
  const s = u.ship!;
  if (world.time < s.fishAt || (world.tick + u.id) % world.tickHz !== 0 || keepsPeace(world, u)) return;
  const w = world.data.weapons.get(TORPEDO.weapon)!;
  let best: Unit | null = null;
  let bs = -Infinity;
  for (const t of world.ships) {
    if (t.hp <= 0 || !world.isHostile(u.owner, t.owner) || !world.visibleTo[u.owner].has(t.id) || dived(world, t)) continue;
    const d = dist(u.pos, t.pos);
    if (d > TORPEDO.launchM || d < TORPEDO.minM || inPeace(world, u, t)) continue;
    const v = specOf(t).worth * 100 + (t.id === u.targetId ? 60 : 0) - d * 0.2;
    if (v > bs) { bs = v; best = t; }
  }
  if (!best) return;
  let run = dist(u.pos, best.pos);
  let at: V2 = best.pos;
  for (let k = 0; k < 3; k++) {
    const go = (run / TORPEDO.speed) * best.speedNow;
    at = { x: best.pos.x + Math.cos(best.heading) * go, z: best.pos.z + Math.sin(best.heading) * go };
    run = dist(u.pos, at);
  }
  const a = headingTo(u.pos, at);
  if (run > TORPEDO.runM * 0.9 || !waterTo(world, u.pos, at)) return;
  const fan = (TORPEDO.fanDeg * DEG * (TORPEDO.spread - 1)) / 2;
  for (const o of world.ships) {
    if (o === u || o.hp <= 0 || world.isHostile(u.owner, o.owner)) continue;
    const d = dist(u.pos, o.pos);
    if (d < TORPEDO.runM && Math.abs(angleDiff(headingTo(u.pos, o.pos), a)) < fan + Math.atan2(specOf(o).lengthM * 0.8, Math.max(20, d))) return;
  }
  for (let k = 0; k < TORPEDO.spread; k++) {
    const b = a - fan + k * TORPEDO.fanDeg * DEG;
    const pos = { x: u.pos.x + Math.cos(b) * 8, y: world.map.sea!.level, z: u.pos.z + Math.sin(b) * 8 };
    world.projectiles.push({
      id: world.newId(), owner: u.owner, weapon: w, kind: 'shell', pos: { ...pos }, prev: { ...pos }, vel: { x: Math.cos(b) * TORPEDO.speed, y: 0, z: Math.sin(b) * TORPEDO.speed }, targetId: null, intendedHit: false,
      sourceId: u.id, srcType: u.def.id, damage: w.damage, blastRadius: w.blastRadius, suppression: 0, penetration: w.penetration, age: 0, done: false,
    });
  }
  s.fish--;
  s.fishAt = world.time + TORPEDO.gapS;
  u.lastFiredAt = world.time;
}

/** Depth charges: a destroyer over a submarine it knows of drops a pattern astern, again and again. */
function depthCharges(world: World, u: Unit): void {
  const s = u.ship!;
  if (world.time < s.chargeAt || (world.tick + u.id) % 10 !== 0) return;
  let any: Unit | null = null;
  for (const t of world.ships) if (t.hp > 0 && world.isHostile(u.owner, t.owner) && dived(world, t) && world.visibleTo[u.owner].has(t.id) && dist(u.pos, t.pos) < DEPTH.overM) any = t;
  if (!any) return;
  s.chargeAt = world.time + DEPTH.gapS;
  dropCharges(world, any, u.owner, u.def.id);
  u.lastFiredAt = world.time;
}

/** A pattern of depth charges round submarine `on`, from `type` of side `owner`. */
function dropCharges(world: World, on: Unit, owner: number, type: string): void {
  const c = { x: on.pos.x, z: on.pos.z };
  for (let k = 0; k < DEPTH.pattern; k++) {
    const at = { x: c.x + world.rngScatter.normal() * DEPTH.sigmaM, y: world.map.sea!.level, z: c.z + world.rngScatter.normal() * DEPTH.sigmaM };
    world.emit({ t: 'explosion', pos: at, radius: DEPTH.radiusM * 0.6, kind: 'he', weapon: 'depth_charge' });
    for (const t of world.ships) {
      if (t.hp <= 0 || !dived(world, t) || !world.isHostile(owner, t.owner)) continue;
      const d = hullDist(t, at);
      if (d < DEPTH.radiusM) applyDamage(world, t, DEPTH.damage * (1 - d / DEPTH.radiusM), owner, 'depth_charge', type);
    }
  }
}

/** Is there water for a torpedo all the way a - b? */
function waterTo(world: World, a: V2, b: V2): boolean {
  const n = Math.ceil(dist(a, b) / 16);
  for (let k = 1; k <= n; k++) if (!afloat(world, a.x + ((b.x - a.x) * k) / n, a.z + ((b.z - a.z) * k) / n)) return false;
  return true;
}
const afloat = (world: World, x: number, z: number): boolean => world.terrain.inBounds(x, z) && world.terrain.heightAt(x, z) < world.map.sea!.level - 1;

export const isTorpedo = (p: Projectile): boolean => p.weapon?.id === TORPEDO.weapon;
/** One tick of a torpedo (combat.updateProjectiles): straight on, until it strikes a hull, runs aground or has run its way. */
export function runTorpedo(world: World, p: Projectile): void {
  p.prev.x = p.pos.x; p.prev.z = p.pos.z;
  p.pos.x += p.vel.x * world.dt; p.pos.z += p.vel.z * world.dt;
  p.age += world.dt;
  const run = p.age * TORPEDO.speed;
  if (run > TORPEDO.runM || !afloat(world, p.pos.x, p.pos.z)) { p.done = true; return; }
  if (run < TORPEDO.armM) return;
  for (const u of world.ships) {
    if (u.hp <= 0 || u.id === p.sourceId || dived(world, u) || Math.abs(u.pos.x - p.pos.x) > 70 || Math.abs(u.pos.z - p.pos.z) > 70 || hullDist(u, p.pos) > 1) continue;
    p.done = true;
    world.emit({ t: 'explosion', pos: { ...p.pos }, radius: p.blastRadius, kind: 'he', weapon: TORPEDO.weapon });
    applyDamage(world, u, p.damage, p.owner, TORPEDO.weapon, p.srcType);
    return;
  }
}

/** One tick of the guns of port `p` (side `owner`): the battery at the quay, or the heavy guns of a home port, one after the other; with no ship to fire at those throw depth charges at a submarine in their waters. */
export function batteryGuns(world: World, p: Place, owner: number): void {
  const b = p.battery!;
  const h = harbourOf(world, p.id)!;
  const heavy = homeWorks(p, owner);
  const w = world.data.weapons.get(heavy ? HOME_PORT.weapon : BATTERY.weapon)!;
  b.cooldown = Math.max(0, b.cooldown - world.dt);
  if ((b.hp <= 0 && !heavy) || b.cooldown > 0) return;
  let best: Unit | null = null;
  let below: Unit | null = null;
  let bs = -Infinity;
  for (const t of world.ships) {
    if (t.hp <= 0 || !world.isHostile(owner, t.owner) || !world.visibleTo[owner].has(t.id)) continue;
    const d = dist(h.quay, t.pos);
    if (d > w.range) continue;
    if (dived(world, t)) { if (!below || d < dist(h.quay, below.pos)) below = t; continue; }
    const v = specOf(t).worth * 40 - d * 0.1;
    if (v > bs) { bs = v; best = t; }
  }
  if (heavy) {
    if (!best && below) { dropCharges(world, below, owner, 'coastal_battery'); b.cooldown = DEPTH.portGapS; return; }
    b.cooldown = best ? w.interval / Math.max(1, b.guns.length) : 1;
    if (!best || b.guns.length === 0) return;
    const g = b.guns[b.next++ % b.guns.length];
    const to = lead(best, g, w.muzzleSpeed);
    b.dir = headingTo(g, to);
    const from: V3 = { x: g.x, y: g.y + HOME_PORT.muzzleY, z: g.z };
    if (shell(world, w, from, to, sigmaAt(w.id, dist(g, to)), { owner, id: -1, type: 'coastal_battery', power: 1 })) world.emit({ t: 'muzzle', pos: from, dir: b.dir, big: true, weapon: w.id });
    return;
  }
  b.cooldown = best ? w.interval * (world.time - b.hitAt < BATTERY.underFireS ? 2 : 1) : 1;
  if (!best || p.stock < BATTERY.spPerShot) return;
  const m: V3 = { x: h.quay.x, y: world.terrain.heightAt(h.quay.x, h.quay.z) + BATTERY.muzzleY, z: h.quay.z };
  const at = lead(best, h.quay, w.muzzleSpeed);
  b.dir = headingTo(h.quay, at);
  let n = 0;
  for (let k = 0; k < BATTERY.guns; k++) if (shell(world, w, m, at, sigmaAt(w.id, dist(h.quay, at)), { owner, id: -1, type: 'coastal_battery', power: 0.5 + (0.5 * b.hp) / BATTERY.hp })) n++;
  if (n === 0) return;
  p.stock -= BATTERY.spPerShot;
  world.emit({ t: 'muzzle', pos: m, dir: b.dir, big: true, weapon: w.id });
}

/** Share of a shell's damage that gets through a plate. */
const through = (pen: number, plate: number): number => (pen >= plate ? 1 : Math.max(0.06, (pen / Math.max(1, plate)) ** 2));

/** Side `owner` has sunk ship `u` (damage.applyDamage, whatever did it): in its books, or the prize. */
export function shipSunk(world: World, u: Unit, owner: number): void {
  if (isMerchant(u)) takePrize(world, u, owner);
  else if (owner >= 0 && owner !== u.owner) navyOf(world.factions[owner]).tally.sunk++;
}

/** A burst at `at` and the hulls and batteries near it (damage.resolveBlast calls it for every burst). */
export function blastAtSea(world: World, at: V3, radius: number, damage: number, pen: number, owner: number, weaponId: string, src: string, exclude: number | null): void {
  for (const u of world.ships) {
    if (u.hp <= 0 || u.id === exclude || dived(world, u) || Math.abs(u.pos.x - at.x) > 90 || Math.abs(u.pos.z - at.z) > 90) continue;
    const d = hullDist(u, at);
    if (d > radius) continue;
    const plate = Math.abs(Math.sin(at.x === u.pos.x && at.z === u.pos.z ? 0 : headingTo(u.pos, at) - u.heading)) > 0.5 ? u.def.armorSide : u.def.armorFront;
    // A shell that strikes goes in; one that falls beside the hull shakes it.
    const share = d <= NAVAL_FIRE.hitM ? 1 : 0.22 * (1 - d / radius);
    const dmg = damage * share * through(pen, plate);
    if (dmg > 0) applyDamage(world, u, dmg, owner, weaponId, src);
  }
  for (const h of world.map.sea?.harbours ?? []) {
    if (Math.abs(h.quay.x - at.x) > radius + 8 || Math.abs(h.quay.z - at.z) > radius + 8) continue;
    const p = world.places.find((q) => q.id === h.place);
    if (!p?.battery || p.battery.hp <= 0 || homeWorks(p, placeOwner(world, p))) continue;
    const d = Math.max(0, Math.hypot(h.quay.x - at.x, h.quay.z - at.z) - 6);
    if (d > radius) continue;
    p.battery.hp = Math.max(0, p.battery.hp - damage * (1 - d / radius) * 0.6);
    p.battery.hitAt = world.time;
    if (p.battery.hp <= 0) {
      p.battery.hp = -BATTERY.hp * BATTERY.backAt;
      const o = placeOwner(world, p);
      world.emit({ t: 'explosion', pos: { x: h.quay.x, y: at.y, z: h.quay.z }, radius: 10, kind: 'he' });
      if (o >= 0) world.note(o, 'log.batteryOut', { x: Math.round(h.quay.x), z: Math.round(h.quay.z) }, 'warn');
    }
  }
}

/** A ship a gun on land may fire at: the nearest hull in range whose plate the round can hurt (combat.selectTarget asks when there is nothing on land). */
export function shipInRange(world: World, u: Unit, w: WeaponDef): Unit | null {
  if (w.fireMode === 'hitscan' || w.id === 'mortar_shell') return null;
  let best: Unit | null = null;
  let bd: number = w.range;
  for (const t of world.ships) {
    if (t.hp <= 0 || !world.isHostile(u.owner, t.owner) || dived(world, t) || w.penetration < 0.25 * t.def.armorSide || !world.visibleTo[u.owner].has(t.id)) continue;
    const d = dist(u.pos, t.pos);
    if (d < bd && d >= w.minRange) { bd = d; best = t; }
  }
  return best;
}
