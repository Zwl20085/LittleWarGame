import { buildingsNear, extentAlong, isCollapsed, noteBuildingHit } from './buildings';
import { inCircle, type Circle } from './captureHold';
import { selectTarget } from './combat';
import { addSuppression, applyDamage } from './damage';
import { moveTo, stop } from './movement';
import { garrisonCover } from './structures';
import { trenchProtection } from './trenchSlots';
import type { Building } from './terrain';
import { threatCentre } from './terrainai';
import { noteBurst } from './tacticsFire';
import { claimSpot, spotTaken } from './tacticsCover';
import { TACTICS_AB } from './tacticsTable';
import type { Unit, V3 } from './types';
import { angleDiff, DEG, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 2.2 (V22_SPEC §12): foot squads under artillery / mortar fire go into the nearest building with
 * room — a roadside farm or a town house — and are then *inside* it: all-round cover, blast and HE
 * strongly reduced (a lighter bunker), the building absorbing part of every shell that would have
 * hit them until it collapses and leaves them exposed. They keep shooting from the windows and go
 * back to their front task once the shelling stops (sooner, and only under sustained fire, when
 * their front has a binding attack order).
 */
export const SHELTER = {
  /** One burst this close is enough to take cover. */
  burstR: 60,
  /** Bursts this close count as a battery ranging on the area ... */
  rangingR: 130,
  /** ... and this many of them (within holdS of each other) send the squad into cover too. */
  rangingBursts: 2,
  /** A squad stays in cover this long after the last burst (within rangingR), then resumes its task. */
  holdS: 14,
  /** Front on a binding attack order: only after this many close bursts, and it leaves sooner. */
  attackBursts: 3,
  attackHoldS: 6,
  /** Search radius for a building with room; up to searchFarR when the straight way there is clear. */
  searchR: 110,
  searchFarR: 160,
  /** A chosen building is re-checked this often (full, collapsed). */
  recheckS: 4,
  /** Known enemies within this decide the side to enter from. */
  threatR: 700,
  /** Within this of its spot a sheltering squad is inside the building. */
  insideM: 3.5,
  /** Inside: blast damage multiplier (bunker 0.4, pillbox 0.55, open 1) — the walls take the rest. 5.1: 0.3 -> 0.65 (protection halved). */
  insideBlastMul: 0.65,
  /** Share of the blast damage kept off the squad that the building takes instead. */
  absorbFrac: 0.6,
  /** Squads per building: one per this many m² of footprint, 1..maxCapacity. 5.1 crowding round 4: 45 -> 90 m², 4 -> 2 (a bridgehead hamlet took a whole front, 4 squads a house). */
  capacityM2: 90,
  maxCapacity: 2,
  /**
   * 6.1 a house has a front: the windows its squad fights from cover this far to either side (deg). Fire from elsewhere finds the
   * squad in light cover only, and it takes no new target there while it has one in front.
   */
  arcDeg: 75,
  /** Indirect fire target score penalty for squads inside intact buildings (prefer exposed targets). */
  artyInsidePenalty: 0.35,
} as const;

/** A/B switch for headless comparisons (scripts only). */
export const SHELTER_AB = { enabled: true };

/** Squads that take cover (guns and their crews stay with the gun). */
const SHELTERS = new Set(['infantry', 'recon', 'mg', 'engineer', 'motor_inf', 'commander']);

interface Mark {
  /** Last burst within rangingR. */
  at: number;
  /** Bursts within burstR / within rangingR since the mark started. */
  close: number;
  ranging: number;
  /** Running mean of the close bursts (fallback side to enter from). */
  x: number;
  z: number;
  spot: V2 | null;
  /** Building index the squad shelters in (-1 none). */
  k: number;
  from: V2 | null;
  checkedAt: number;
  /** Taken to hold it, not only to sit a shelling out (occupyHouse): it lasts for as long as the squad stands there. */
  held?: boolean;
  /** The way its windows look (rad); null until it is asked for (frontOf). */
  front?: number;
  /** The way it was told to look when it took the house to hold it (occupyHouse). */
  told?: number;
}

interface State {
  readonly marks: Map<number, Mark>;
  /** Building index → squads that chose it (validated lazily against their marks). */
  readonly rooms: Map<number, number[]>;
}

const states = new WeakMap<World, State>();

function state(world: World): State {
  let s = states.get(world);
  if (!s) states.set(world, (s = { marks: new Map(), rooms: new Map() }));
  return s;
}

const SC: Unit[] = [];

const within = (u: Unit, p: V2): boolean => Math.abs(u.pos.x - p.x) <= SHELTER.insideM && Math.abs(u.pos.z - p.z) <= SHELTER.insideM;
/** Does the mark still count: a burst within holdS, or a house its squad holds and stands in? */
function counts(world: World, id: number, m: Mark): boolean {
  if (world.time - m.at <= SHELTER.holdS) return true;
  const u = m.held && m.spot ? world.unitAlive(id) : null;
  return !!u && within(u, m.spot!);
}

/** A shell burst at `at` (resolveBlast, kind 'shell'): mark the foot squads around it. */
export function noteShellBurst(world: World, at: V2): void {
  // 5.1: the beaten-zone ring (tacticsFire: squads disperse, crews displace).
  noteBurst(world, at);
  const st = state(world);
  for (const u of world.spatial.query(at.x, at.z, SHELTER.rangingR, SC)) {
    if (u.hp <= 0 || u.fixed || !SHELTERS.has(u.def.id)) continue;
    const d = Math.hypot(u.pos.x - at.x, u.pos.z - at.z);
    if (d > SHELTER.rangingR) continue;
    let m = st.marks.get(u.id);
    if (!m || !counts(world, u.id, m)) {
      if (m) release(st, u.id, m);
      m = { at: world.time, close: 0, ranging: 0, x: at.x, z: at.z, spot: null, k: -1, from: null, checkedAt: -1e9 };
      st.marks.set(u.id, m);
    }
    m.at = world.time;
    if (d <= SHELTER.burstR) {
      m.x += (at.x - m.x) * (m.close === 0 ? 1 : 0.35);
      m.z += (at.z - m.z) * (m.close === 0 ? 1 : 0.35);
      m.close++;
    } else m.ranging++;
  }
  if (st.marks.size > 4096) {
    for (const [id, m] of st.marks) if (!counts(world, id, m) || !world.unitAlive(id)) { release(st, id, m); st.marks.delete(id); }
  }
}

/**
 * 5.2: aimed fire sends a squad into a house too (groups/proposeFight.ts). Marks `u` as under fire from `from`, enough for any
 * order, when a building with room lies within maxM; keeps the mark of a squad already sheltering alive.
 */
export function markShot(world: World, u: Unit, from: V2, maxM: number, keepIn: Circle | null = null): boolean {
  if (!SHELTER_AB.enabled || !SHELTERS.has(u.def.id) || u.mounted || u.fixed || u.manual) return false;
  const st = state(world);
  const m = st.marks.get(u.id);
  if (m && m.k >= 0 && counts(world, u.id, m)) {
    m.at = world.time;
    return true;
  }
  const got = shelterSpot(world, u, from, keepIn);
  if (!got || dist(got.p, u.pos) > maxM) return false;
  if (m) release(st, u.id, m);
  st.marks.set(u.id, { at: world.time, close: SHELTER.attackBursts, ranging: 0, x: from.x, z: from.z, spot: got.p, k: got.k, from: { x: from.x, z: from.z }, checkedAt: world.time });
  reserve(st, u.id, got.k);
  claimSpot(world, u, got.p);
  return true;
}

/**
 * 6.0 command structure (groups/proposeWork.ts): a squad that holds ground takes a house with room within maxM, at a place
 * `ok` allows, and stands at the windows toward `facing`. Where to; null: no such house. Call it until the squad is in.
 */
export function occupyHouse(world: World, u: Unit, facing: number, maxM: number, ok: (p: V2) => boolean): V2 | null {
  if (!SHELTER_AB.enabled || !SHELTERS.has(u.def.id) || u.mounted || u.fixed) return null;
  const st = state(world);
  const m = st.marks.get(u.id);
  if (m && m.k >= 0 && m.spot && m.held && !isCollapsed(world, m.k) && ok(m.spot)) {
    m.at = Math.max(m.at, world.time); // (on its way)
    if (Math.abs(angleDiff(m.told ?? facing, facing)) > (SHELTER.arcDeg / 2) * DEG) m.told = m.front = facing; // (told to look another way)
    return m.spot;
  }
  // (spotsOf looks for the side away from a point: here the point lies behind the squad)
  const rear = { x: u.pos.x - Math.cos(facing) * SHELTER.threatR, z: u.pos.z - Math.sin(facing) * SHELTER.threatR };
  const got = shelterSpot(world, u, rear, null, ok);
  if (!got || dist(got.p, u.pos) > maxM) return null;
  if (m) release(st, u.id, m);
  st.marks.set(u.id, { at: world.time, close: 0, ranging: 0, x: rear.x, z: rear.z, spot: got.p, k: got.k, from: rear, checkedAt: world.time, held: true, told: facing, front: facing });
  reserve(st, u.id, got.k);
  claimSpot(world, u, got.p);
  return got.p;
}

/** Leaves its house: the squad goes forward (groups/unitAction.ts). */
export function leaveHouse(world: World, u: Unit): void {
  const st = states.get(world);
  const m = st?.marks.get(u.id);
  if (!st || !m) return;
  release(st, u.id, m);
  st.marks.delete(u.id);
}

/** Squads one building holds (by footprint). */
export function capacityOf(b: Building): number {
  return Math.max(1, Math.min(SHELTER.maxCapacity, Math.floor((b.w * b.d) / SHELTER.capacityM2)));
}

function release(st: State, id: number, m: Mark): void {
  if (m.k < 0) return;
  const list = st.rooms.get(m.k);
  if (list) {
    const i = list.indexOf(id);
    if (i >= 0) list.splice(i, 1);
  }
  m.k = -1;
  m.spot = null;
  m.front = undefined;
}

/** Room for squad `id` in building k (other reservations still valid). */
function hasRoom(world: World, st: State, k: number, id: number): boolean {
  const list = st.rooms.get(k);
  if (!list) return true;
  for (let i = list.length - 1; i >= 0; i--) {
    const o = list[i];
    const m = st.marks.get(o);
    if (!m || m.k !== k || !counts(world, o, m) || !world.unitAlive(o)) list.splice(i, 1);
  }
  return list.filter((o) => o !== id).length < capacityOf(world.terrain.buildings[k]);
}

/** Building index a squad is sheltering inside (intact, at its spot), or -1. */
export function housedIn(world: World, u: Unit): number {
  const m = states.get(world)?.marks.get(u.id);
  if (!m || m.k < 0 || !m.spot || !counts(world, u.id, m) || !within(u, m.spot)) return -1;
  return isCollapsed(world, m.k) ? -1 : m.k;
}

/**
 * Blast on a squad inside a building (damage.resolveBlast): the reduced multiplier, and the walls
 * take part of what was kept off the squad (they wear down and collapse). Null when not inside.
 */
export function insideBlastMul(world: World, u: Unit, raw: number, by: number): number | null {
  const k = housedIn(world, u);
  if (k < 0) return null;
  const b = world.terrain.buildings[k];
  hitBuilding(world, { x: b.x, y: world.terrain.heightAt(b.x, b.z) + 1, z: b.z }, raw * (1 - SHELTER.insideBlastMul) * SHELTER.absorbFrac, by);
  return SHELTER.insideBlastMul;
}

/** The way the windows of its house look: toward what it went in from, or the way it was told to hold, until it turns (faceWindow). */
function frontOf(world: World, u: Unit): number | null {
  if (housedIn(world, u) < 0) return null;
  const m = states.get(world)!.marks.get(u.id)!;
  return (m.front ??= headingTo(m.spot!, m.from ?? m));
}

/** Does `p` lie before the windows of the house `u` is in? True for a squad in no house. */
export function atWindows(world: World, u: Unit, p: V2): boolean {
  const front = frontOf(world, u);
  return front === null || Math.abs(angleDiff(front, headingTo(u.pos, p))) <= SHELTER.arcDeg * DEG;
}

/** It fires on `p`: when that is not before its windows, the squad changes to those that look there. */
export function faceWindow(world: World, u: Unit, p: V2): void {
  if (!atWindows(world, u, p)) states.get(world)!.marks.get(u.id)!.front = headingTo(u.pos, p);
}

/** An HE burst of `by` at `at` wears the building there down; when it collapses, it does so on the squads in it. */
export function hitBuilding(world: World, at: V3, damage: number, by: number): void {
  const k = noteBuildingHit(world, at, damage);
  if (k >= 0) crushHoused(world, k, by);
}

function crushHoused(world: World, k: number, by: number): void {
  const st = states.get(world);
  const gr = world.data.rules.construction.defensive.garrison;
  for (const id of [...(st?.rooms.get(k) ?? [])]) {
    const u = world.unitAlive(id);
    const m = st!.marks.get(id);
    if (!u || !m || m.k !== k || !m.spot || !counts(world, id, m) || !within(u, m.spot)) continue;
    addSuppression(world, u, gr.collapse_suppression);
    applyDamage(world, u, u.def.maxHp * gr.collapse_damage_ratio, by, 'collapse');
  }
}

const NEAR: number[] = [];

/** Spots along a building's walls: three on the side away from `from`, one on each flank. */
function spotsOf(b: Building, from: V2): Array<{ p: V2; pen: number }> {
  const dx = b.x - from.x;
  const dz = b.z - from.z;
  const L = Math.hypot(dx, dz) || 1;
  const ux = dx / L;
  const uz = dz / L;
  const e = extentAlong(b, ux, uz) + 1.0;
  const s = extentAlong(b, -uz, ux) + 1.0;
  const along = Math.min(b.w, b.d) / 3;
  return [
    { p: { x: b.x + ux * e, z: b.z + uz * e }, pen: 0 },
    { p: { x: b.x + ux * e - uz * along, z: b.z + uz * e + ux * along }, pen: 0 },
    { p: { x: b.x + ux * e + uz * along, z: b.z + uz * e - ux * along }, pen: 0 },
    { p: { x: b.x - uz * s, z: b.z + ux * s }, pen: 8 },
    { p: { x: b.x + uz * s, z: b.z - ux * s }, pen: 8 },
  ];
}

/** No nook: open, passable ground 3 m out from the spot (straight out and at ±50°). */
function openAround(world: World, u: Unit, b: Building, p: V2): boolean {
  const t = world.terrain;
  const nav = world.navFor(u);
  const a = Math.atan2(p.z - b.z, p.x - b.x);
  for (const da of [0, 0.87, -0.87]) {
    const q = { x: p.x + Math.cos(a + da) * 3, z: p.z + Math.sin(a + da) * 3 };
    if (t.buildingH(q.x, q.z) > 0 || !nav.passable(q)) return false;
  }
  return true;
}

/** Nearest building with room (and a reachable spot at its walls) for squad `u`. */
export function shelterSpot(world: World, u: Unit, from: V2, keepIn: Circle | null = null, allowed?: (p: V2) => boolean): { p: V2; k: number } | null {
  const t = world.terrain;
  const nav = world.navFor(u);
  const st = state(world);
  let best: { p: V2; k: number } | null = null;
  let bd: number = SHELTER.searchFarR;
  for (const k of buildingsNear(t, u.pos, SHELTER.searchFarR, NEAR)) {
    const b = t.buildings[k];
    if (Math.abs(b.x - u.pos.x) > bd + 15 || Math.abs(b.z - u.pos.z) > bd + 15 || b.h < 4 || isCollapsed(world, k)) continue;
    if (best && best.k === k) continue;
    let ok = false;
    for (const c of spotsOf(b, from)) {
      const d = dist(c.p, u.pos) + c.pen;
      if (d >= bd || !t.inBounds(c.p.x, c.p.z) || t.buildingH(c.p.x, c.p.z) > 0 || !nav.passable(c.p)) continue;
      if (!inCircle(keepIn, c.p) || (allowed && !allowed(c.p))) continue;
      if (d > SHELTER.searchR && !t.wallFree(u.pos, c.p)) continue;
      if (!openAround(world, u, b, c.p)) continue;
      // 5.1 (TACTICS): not at a wall spot a friend stands at or chose (cover gap; half on town ground).
      if (TACTICS_AB.on && spotTaken(world, u, c.p)) continue;
      if (!ok && !hasRoom(world, st, k, u.id)) break;
      ok = true;
      bd = d;
      best = { p: c.p, k };
    }
  }
  return best;
}

function reserve(st: State, id: number, k: number): void {
  const list = st.rooms.get(k);
  if (!list) st.rooms.set(k, [id]);
  else if (!list.includes(id)) list.push(id);
}

/** 6.0: the unit is on a deck or in a ford and goes on: what shelled it on this bank is no reason to turn round on the other. */
export function forgetShelling(world: World, u: Unit): void {
  const st = states.get(world);
  const m = st?.marks.get(u.id);
  if (!st || !m) return;
  release(st, u.id, m);
  st.marks.delete(u.id);
}

/** Shelled a moment ago, and in a trench, a work or a pillbox: that is its shelter. */
export function sitsOut(world: World, u: Unit): boolean {
  const m = states.get(world)?.marks.get(u.id);
  return !!m && world.time - m.at <= (attacks(u) ? SHELTER.attackHoldS : SHELTER.holdS) && protectedHere(u);
}
const protectedHere = (u: Unit): boolean => u.fortId !== null || u.worksFacing !== null || garrisonCover(u) !== null || trenchProtection(u) !== null;

/** On an assault it goes in later and comes out sooner. */
function attacks(u: Unit): boolean {
  // (a squad of the line sent to stand on an undefended place assaults nobody: it takes cover like any other)
  return u.order6?.purpose === 'take' && (u.order6.role === 'assault' || u.order6.role === 'reserve');
}

/**
 * Behaviour hook (behavior.thinkUnit): a shelled foot squad with no works / bunker of its own
 * goes into a building and fights from there. Returns false (normal task) when the squad is not
 * shelled, already protected, or has no building with room nearby (5.2: inside `keepIn`, a capture circle).
 */
export function takeShelter(world: World, u: Unit, keepIn: Circle | null = null): boolean {
  if (!SHELTER_AB.enabled || !SHELTERS.has(u.def.id) || u.mounted || u.fixed || u.manual) return false;
  const st = states.get(world);
  const m = st?.marks.get(u.id);
  if (!st || !m) return false;
  const attack = attacks(u);
  if (world.time - m.at > (attack ? SHELTER.attackHoldS : SHELTER.holdS)) {
    if (!attack && counts(world, u.id, m)) return false; // (it holds the house)
    release(st, u.id, m);
    st.marks.delete(u.id);
    return false;
  }
  if (attack ? m.close < SHELTER.attackBursts : m.close < 1 && m.ranging < SHELTER.rangingBursts) return false;
  // Works, a fort slot or a pillbox / bunker already protect it (their own duty keeps it there).
  if (protectedHere(u)) return false;
  if (m.spot && !inCircle(keepIn, m.spot)) release(st, u.id, m);
  if (!m.spot || world.time - m.checkedAt > SHELTER.recheckS) {
    // Enter on the side away from the enemy (guns and spotters), else away from the bursts.
    if (!m.from) m.from = threatCentre(world, u.owner, u.pos, SHELTER.threatR) ?? { x: m.x, z: m.z };
    const inside = m.spot !== null && dist(u.pos, m.spot) <= SHELTER.insideM;
    const keep = m.k >= 0 && !isCollapsed(world, m.k) && (inside || hasRoom(world, st, m.k, u.id));
    if (!keep) {
      release(st, u.id, m);
      const got = shelterSpot(world, u, m.from, keepIn);
      if (got) {
        m.spot = got.p;
        m.k = got.k;
        reserve(st, u.id, got.k);
        claimSpot(world, u, got.p);
      }
    }
    m.checkedAt = world.time;
  }
  if (!m.spot) return false;
  if (dist(u.pos, m.spot) > 2.5) moveTo(world, u, m.spot);
  else stop(u);
  selectTarget(world, u, null);
  u.status = 'status.takingCover';
  return true;
}
