import type { BeltRules, DefensiveStructureDef, WeaponDef } from '../data/types';
import { beltFire, beltRules, beltSupplied, isBuiltIn, levelOf, levelRule, type Connected } from './beltTable';
import { nadesLeft, ROUNDS_AB, spendRound } from './rounds';
import { hostileMask } from './spatial';
import { ASSAULT } from './squadTable';
import { bindOccupant, damageStructure, enemyNear, leaveStructure, refreshGarrison, structureDef, type StructureKind } from './structures';
import { isCommTrench } from './trenchSlots';
import { workById } from './beltSites';
import type { BeltSite, Fort, Unit } from './types';
import { angleDiff, DEG, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.2 works built into a levelled trench line: MG nests, gun casemates and their concrete forms. Each is
 * a `Fort` of a structure kind with `bayId` (the bay that carries it), manned by its own fixed crew
 * unit (as the capital's strongpoints are: no population, not on the roster), so targeting, arcs, suppression,
 * tank and shell hits, muzzle flash and sound are those of every manned building. Once per second:
 *  - a missing crew comes back after `crew.respawn_seconds` when the work stands and the enemy is not near;
 *  - the weapon's rate and accuracy follow a squad beside it and the supply (beltTable.beltFire);
 *  - hostile foot close in blows it up (`assault`), fastest from its blind side or with the crew down;
 *  - ground held only by hostile foot for `capture.seconds` takes it: it is knocked out, not turned (its
 *    embrasure faces the captor's own side). Its ruin stays with the bay; engineers rebuild it (beltPlan.ts);
 *  - a level's wire slows what is in the strip ahead.
 */

/** Rate / accuracy variants of the built-in weapons, by weapon and multipliers. */
const variants = new WeakMap<WeaponDef, Map<string, WeaponDef>>();

function variantOf(w: WeaponDef, id: string, damage: number, range: number, interval: number, accuracy: number): WeaponDef {
  let m = variants.get(w);
  if (!m) variants.set(w, (m = new Map()));
  const key = `${id}:${damage}:${range}:${interval}:${accuracy}`;
  let out = m.get(key);
  if (!out) m.set(key, (out = { ...w, id, damage: w.damage * damage, range: w.range * range, interval: w.interval * interval, accuracy: Math.min(1, w.accuracy * accuracy) }));
  return out;
}

interface FireState { readonly manned: boolean; readonly supplied: boolean }
/** Last second's state of each built-in work (recomputed every second; not needed on the main thread). */
const fireStates = new WeakMap<Fort, FireState>();
export const fireStateOf = (work: Fort): FireState => fireStates.get(work) ?? { manned: false, supplied: true };

/** The weapon the integral crew of `work` fires now (structures.garrisonWeapon). */
export function builtInWeapon(world: World, work: Fort, def: DefensiveStructureDef): WeaponDef | null {
  const w = def.weapon ? world.data.weapons.get(def.weapon) : undefined;
  if (!w || !def.integral) return w ?? null;
  const r = beltRules(world);
  const s = fireStateOf(work);
  const f = r ? beltFire(r, s.manned, s.supplied) : { interval_mul: 1, accuracy_mul: 1 };
  const m = def.fire_mul;
  return variantOf(w, def.integral.fires_as, m?.damage ?? 1, m?.range ?? 1, f.interval_mul, f.accuracy_mul * (m?.accuracy ?? 1));
}

// ---------------------------------------------------------------- installing

/** `crewDeadAt` of a new work: its first crew need not wait. */
const NEVER = -1e6;

/** Put the works of a finished section up: conversions in place (hit points and crew kept), new ones beside them. */
export function installWorks(world: World, bay: Fort, sites: readonly BeltSite[]): void {
  for (const s of sites) {
    const def = structureDef(world, s.kind as StructureKind);
    const old = workById(world, s.replaceId);
    if (old) {
      const share = old.hp > 0 ? old.hp / old.maxHp : 1;
      old.kind = s.kind;
      old.maxHp = def.max_hp;
      old.hp = def.max_hp * share;
      old.progress = 1;
      refreshGarrison(world, old);
      continue;
    }
    world.forts.push({
      id: world.newId(), owner: bay.owner, kind: s.kind, pos: { ...s.pos }, facing: bay.facing, hp: def.max_hp, maxHp: def.max_hp,
      progress: 1, occupant: null, capacity: def.capacity, occupants: [], bayId: bay.id, crewDeadAt: NEVER,
    });
  }
}

// ---------------------------------------------------------------- per second

const SC: Unit[] = [];

function crewOf(world: World, work: Fort): Unit | undefined {
  return world.unitAlive(work.occupants?.[0] ?? null) ?? undefined;
}

/** A foot squad able to fight: assaults a work, or holds ground against capture. */
const fightingFoot = (u: Unit): boolean =>
  u.hp > 0 && !u.fixed && !u.routing && !u.mounted && u.ridingTankId == null && u.def.kind === 'infantry';

function ensureCrew(world: World, r: BeltRules, work: Fort, def: DefensiveStructureDef): Unit | undefined {
  const crew = crewOf(world, work);
  if (crew) {
    work.crewDeadAt = undefined;
    return crew;
  }
  const f = world.factions[work.owner];
  if (!f?.alive || !def.integral || work.hp < work.maxHp * r.crew.min_hp_ratio) return undefined;
  work.crewDeadAt ??= world.time;
  const first = work.crewDeadAt === NEVER;
  if (!first && (world.time - work.crewDeadAt < r.crew.respawn_seconds || enemyNear(world, work.owner, work.pos, r.crew.quiet_m))) return undefined;
  const u = world.spawnUnit(work.owner, def.integral.crew_unit, work.pos, f.mainFront, { fixed: true, facingDeg: work.facing / DEG });
  if (!bindOccupant(world, u, work)) {
    u.hp = 0;
    return undefined;
  }
  work.crewDeadAt = undefined;
  return u;
}

/** Target lies outside the work's arc of fire. */
function blindTo(work: Fort, def: DefensiveStructureDef, p: V2): boolean {
  return Math.abs(angleDiff(headingTo(work.pos, p), work.facing + Math.PI)) < (def.blind_rear_deg * DEG) / 2;
}

/** Own troops beside the work: a manning squad, and defenders against assault and capture. */
function defended(world: World, work: Fort, r: number): boolean {
  for (const u of world.spatial.queryOwners(work.pos.x, work.pos.z, r, 1 << work.owner, SC)) if (fightingFoot(u) || (u.hp > 0 && !u.fixed && !u.routing && u.def.kind === 'crew')) return true;
  return false;
}

/** Stage E: a squad at a work uses a grenade every ASSAULT.workS (rounds.ts); one without any does workBare of the damage. */
const workThrowAt = new WeakMap<Unit, number>();
function workGrenades(world: World, u: Unit): number {
  if (!ROUNDS_AB.on) return 1;
  if (world.time < (workThrowAt.get(u) ?? -1e9)) return 1;
  if (nadesLeft(u) <= 0 || !spendRound(u, 'grenades')) return ASSAULT.workBare;
  workThrowAt.set(u, world.time + ASSAULT.workS - 0.01);
  return 1;
}

/** Hostile foot at the work: grenades and charges wear it down; ground held only by them takes it. */
function closeCombat(world: World, r: BeltRules, work: Fort, def: DefensiveStructureDef, crew: Unit | undefined): void {
  const a = r.assault;
  let hp = 0;
  let by = -1;
  let holding = -1;
  const guarded = defended(world, work, r.crew.manned_radius_m);
  for (const u of world.spatial.queryOwners(work.pos.x, work.pos.z, Math.max(a.radius_m, r.capture.radius_m), hostileMask(world, work.owner), SC)) {
    if (!fightingFoot(u) || !world.isHostile(work.owner, u.owner)) continue;
    const d = dist(u.pos, work.pos);
    if (d <= r.capture.radius_m) holding = u.owner;
    if (d > a.radius_m || u.moraleState === 'pinned') continue;
    const open = !crew || crew.moraleState !== 'normal' || blindTo(work, def, u.pos);
    hp += a.hp_per_second * (open ? 1 : a.front_mul) * (u.def.id === 'engineer' ? a.engineer_mul : 1) * workGrenades(world, u);
    by = u.owner;
  }
  if (hp > 0) damageStructure(world, work, hp * (guarded ? a.defended_mul : 1), by);
  if (work.hp <= 0) return;
  work.takenS = holding >= 0 && !defended(world, work, r.capture.radius_m) ? (work.takenS ?? 0) + 1 : 0;
  if (work.takenS < r.capture.seconds) return;
  work.takenS = 0;
  world.note(work.owner, 'log.beltTaken', { x: Math.round(work.pos.x), z: Math.round(work.pos.z) }, 'warn');
  damageStructure(world, work, work.maxHp * 10, holding);
}

/** The bay that carried the work is gone: so is the work (dropped with its crew). */
function dropOrphans(world: World): void {
  const bays = new Set<number>();
  let any = false;
  for (const f of world.forts) {
    if (f.kind === 'trench' && f.hp > 0) bays.add(f.id);
    else if (isBuiltIn(f)) any = true;
  }
  if (!any) return;
  for (let i = world.forts.length - 1; i >= 0; i--) {
    const f = world.forts[i];
    if (!isBuiltIn(f) || bays.has(f.bayId!)) continue;
    const crew = crewOf(world, f);
    if (crew) {
      leaveStructure(world, crew);
      crew.hp = 0;
    }
    f.hp = 0;
    world.forts.splice(i, 1);
  }
}

/** Once per second (sim.ts): crews, fire state, close combat and wire of every levelled line. */
export function beltSecond(world: World, connected: Connected): void {
  const r = beltRules(world);
  if (!r) return;
  dropOrphans(world);
  for (const f of [...world.forts]) {
    if (f.hp <= 0 || f.progress < 1) continue;
    if (f.kind === 'trench') {
      f.doneAt ??= world.time;
      const wire = levelRule(r, levelOf(f))?.wire;
      if (wire && f.start && f.end && !isCommTrench(f)) wireSecond(world, f, wire);
    } else if (isBuiltIn(f)) {
      const def = structureDef(world, f.kind as StructureKind);
      const crew = ensureCrew(world, r, f, def);
      fireStates.set(f, { manned: defended(world, f, r.crew.manned_radius_m), supplied: beltSupplied(world, f, connected) });
      if (crew) refreshGarrison(world, f);
      closeCombat(world, r, f, def, crew);
    }
  }
}

// ---------------------------------------------------------------- wire

/** Units in a belt's wire: until when, and how much slower. */
const wired = new WeakMap<Unit, { readonly until: number; readonly mul: number }>();
/** The slowdown lasts a little past the next sweep (s). */
const WIRE_HOLD_S = 1.4;

function wireSecond(world: World, bay: Fort, w: NonNullable<BeltRules['levels'][number]['wire']>): void {
  const cos = Math.cos(bay.facing);
  const sin = Math.sin(bay.facing);
  const c = { x: bay.pos.x + cos * w.front_m, z: bay.pos.z + sin * w.front_m };
  const half = dist(bay.start!, bay.end!) / 2;
  for (const u of world.spatial.queryOwners(c.x, c.z, Math.hypot(half, w.depth_m / 2), hostileMask(world, bay.owner), SC)) {
    if (u.hp <= 0 || !world.isHostile(bay.owner, u.owner)) continue;
    const dx = u.pos.x - c.x;
    const dz = u.pos.z - c.z;
    if (Math.abs(dx * cos + dz * sin) > w.depth_m / 2 || Math.abs(-dx * sin + dz * cos) > half) continue;
    wired.set(u, { until: world.time + WIRE_HOLD_S, mul: u.def.kind === 'vehicle' ? w.vehicle_mul : w.foot_mul });
  }
}

/** Speed multiplier of wire on `u` (minefields.mineSpeedMul; 1 outside). */
export function wireSpeedMul(world: World, u: Unit): number {
  const s = wired.get(u);
  return s && world.time <= s.until ? s.mul : 1;
}

/** Target score for a shell on a built-in work of a level 3+ line: the guns open the belt first (combat.selectTarget). */
export function beltShellBonus(world: World, t: Unit): number {
  if (!t.fixed || t.fortId === null) return 0;
  const r = beltRules(world);
  const work = r ? world.fortById(t.fortId) : undefined;
  if (!r || !work || !isBuiltIn(work)) return 0;
  const bay = world.fortById(work.bayId!);
  return bay && levelOf(bay) >= 3 ? r.shell_bonus : 0;
}
