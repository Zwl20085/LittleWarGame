import type { MusterRules } from '../data/types';
import { capitalGates, capitalTownRadius, clearOfRoad, openGround, type CapitalGate } from './capitalGates';
import { CONVOY } from './convoy';
import { bodiesOf } from './groups/battleGroups';
import { FORMATION, formationKindOf, formationOf } from './formationTable';
import type { NavGrid } from './nav';
import { setOpeningBody } from './openingBodies';
import { Ground } from './terrain';
import type { Faction, Unit } from './types';
import { angleDiff, DEG, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 opening deployment (owner: the start was "one huge mob" — every starting squad stood in
 * 18 m-spaced lines of 8 at the map's three vanguard points, 70 m apart beside the capital: at army
 * scale 36 one block of 144 squads, 2 m apart at the closest, 16 units in a 40 m disc).
 *
 * createMatch spawns the starting units in the old order (ids, RNG and composition unchanged) at a
 * staging point, lays the fixed works and crews, then calls deployOpening once: every starting front
 * stands as a deployed force on its own assembly field outside the town (the muster field of the
 * capital gate toward its front; one gate per front while gates last), on a hex lattice at the class
 * interval (FORMATION lateralM, gaps >= minGapM): line units forward, support (engineers, guns)
 * behind them, armour toward the road, the front's commander behind its formation, supply trucks in
 * the capital's truck park (the CONVOY park rings round the capital stock, on the side of their front).
 * Every spot is the unit's own passable ground, no house, outside the built-up area (except a
 * fallback), and connected to the capital exit. Deterministic: factions in order, units by id; no RNG.
 */
export const OPENING = {
  /** Field centre beyond the gate's field anchor, along the gate's way out, × the block radius. */
  outShare: 0.9,
  /** Lattice points are searched within this × the block radius of the field centre (then wider). */
  reachShare: 2.2,
  /** Minimum lattice search reach (m). */
  reachMinM: 160,
  /** Wider passes when a field is short of free points: reach × this per pass. */
  reachGrow: 1.6,
  reachPasses: 3,
  /** Line units take the lattice points ahead of the centre: key = distance − bias × along-facing. */
  forwardBias: 0.7,
  /** Lane between two bodies (battle groups) of the line, × the interval. */
  laneShare: 0.5,
  /** Lattice points kept this far outside the capital's built-up radius (m). */
  townMarginM: 15,
  /** Commander: this far behind its formation's rear edge (m). */
  commanderBackM: 30,
  /** Single-spot search (trucks, commanders, fallbacks): rings out to this (m). */
  spotReachM: 160,
  /** A fixed work (pillbox, strongpoint) keeps starting units this far away (m). */
  workClearM: 24,
  /** Nobody starts nearer to the half way to an enemy capital than this (m). */
  halfWayM: 40,
  /** Off-road clearance of foot lattice points when the rules carry no muster block (m). */
  roadClearM: 35,
} as const;

/**
 * Mortars and howitzers of rules economy.initial_units in the starting army. Off = the 5.1 roster, no guns: the lab
 * (fires-hq-opening-guns) had 63 % of the kills by artillery and 88 % more kills a minute than before the 6.0 artillery round.
 */
export const OPENING_GUNS_AB = { on: false };
const BATTERY = ['mortar', 'howitzer'] as const;

type Role = 'line' | 'support' | 'battery' | 'armour' | 'truck' | 'command';

function roleOf(u: Unit): Role {
  const k = formationKindOf(u);
  if (k === 'truck') return 'truck';
  if (u.def.id === 'commander') return 'command';
  if (k === 'tank') return 'armour';
  if ((BATTERY as readonly string[]).includes(u.def.id)) return 'battery';
  if (k === 'gun' || u.def.id === 'engineer') return 'support';
  return 'line';
}

interface Field {
  readonly centre: V2;
  readonly facing: number;
  /** A point on the gate road beyond the gate (armour forms up on and beside it). */
  readonly road: V2;
  readonly radius: number;
  /** The gate's muster field, and the way out: recruits form up there, so the bodies stand beyond it. */
  readonly gate?: { readonly field: V2; readonly out: V2 };
}

/** Placed spots: a flat list (a few hundred per faction at most; checked by bounding distance). */
class Spots {
  private readonly xs: number[] = [];
  private readonly zs: number[] = [];
  private readonly gaps: number[] = [];
  add(p: V2, gap: number): void {
    this.xs.push(p.x);
    this.zs.push(p.z);
    this.gaps.push(gap);
  }
  clear(p: V2, gap: number): boolean {
    for (let i = 0; i < this.xs.length; i++) {
      const need = Math.max(gap, this.gaps[i]);
      const dx = this.xs[i] - p.x;
      const dz = this.zs[i] - p.z;
      if (dx * dx + dz * dz < need * need - 1e-9) return false;
    }
    return true;
  }
}

interface Ctx {
  readonly world: World;
  readonly f: Faction;
  readonly hq: V2;
  readonly townR: number;
  readonly exit: V2;
  readonly roadClear: number;
  readonly spots: Spots;
  /** The middles of the bodies placed so far, of every way out: two ways may share a stretch of country. */
  readonly mids: { readonly body: string; readonly at: V2; readonly facing: number; readonly r: number; /** Its number on its way out. */ readonly nth: number }[];
}

/**
 * On our side of the half way to every enemy capital. Where the capitals lie 950 m apart (the small hand-made maps), an army standing out from its
 * own suburbs stood in the enemy's: with the four ring roads all four sides began the war besieged, their production stopped for 30 to 50 s.
 */
const ownHalf = (c: Ctx, p: V2): boolean => c.world.factions.every((o) => {
  if (!c.world.isHostile(c.f.id, o.id)) return true;
  const q = c.world.hqPos(o.id);
  const apart = dist(c.hq, q);
  return ((p.x - c.hq.x) * (q.x - c.hq.x) + (p.z - c.hq.z) * (q.z - c.hq.z)) / apart <= apart / 2 - OPENING.halfWayM;
});

/** Ground test for `u` at p: own nav passable, no house, connected to the exit; foot off roads and outside the town. */
function standable(c: Ctx, u: Unit, p: V2, strict: boolean): boolean {
  const w = c.world;
  if (!w.terrain.inBounds(p.x, p.z) || !ownHalf(c, p)) return false;
  const nav = w.navFor(u);
  if (!nav.passableXZ(p.x, p.z) || w.terrain.buildingH(p.x, p.z) > 0 || !reachesExit(c, nav, p)) return false;
  if (!strict) return true;
  if (dist(p, c.hq) <= c.townR + OPENING.townMarginM) return false;
  const g = w.terrain.groundAt(p.x, p.z);
  if (u.def.kind === 'vehicle') return g !== Ground.Town && g !== Ground.Water && g !== Ground.Ford && dryRound(w, p, formationOf(u).minGapM / 2);
  return openGround(w, p) && clearOfRoad(w, p, c.roadClear) && dryRound(w, p, formationOf(u).minGapM / 2);
}

/**
 * No water within `r` of p: every cell of the ground grid in the disc is neither water nor ford, and has no water
 * surface above its ground (the sheet the player sees runs a little past the water cells, terrain.waterSurface).
 * A squad is drawn over 12 to 18 m (formationTable.ts) and the grid is 4 m: with only its middle on dry ground a
 * squad at a lake's edge stood with half its soldiers in the water (generated map, seed 7: 9 of 118 starting units).
 */
export function dryRound(w: World, p: V2, r: number): boolean {
  const t = w.terrain;
  const i0 = Math.max(0, Math.floor((p.x - r) / t.cell));
  const i1 = Math.min(t.nx - 1, Math.ceil((p.x + r) / t.cell));
  const j0 = Math.max(0, Math.floor((p.z - r) / t.cell));
  const j1 = Math.min(t.nz - 1, Math.ceil((p.z + r) / t.cell));
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const dx = i * t.cell - p.x;
      const dz = j * t.cell - p.z;
      if (dx * dx + dz * dz > r * r) continue;
      const k = j * t.nx + i;
      const g = t.ground[k];
      if (g === Ground.Water || g === Ground.Ford) return false;
      const s = t.waterSurface[k];
      if (!Number.isNaN(s) && s - t.heights[k] > WET_M) return false;
    }
  }
  return true;
}
/** Water this deep over the ground is seen (m; the water sheet's own threshold, render/water/waterMesh.ts). */
const WET_M = 0.05;

const exitRegion = new WeakMap<NavGrid, Map<string, number>>();

function reachesExit(c: Ctx, nav: NavGrid, p: V2): boolean {
  let m = exitRegion.get(nav);
  if (!m) {
    m = new Map();
    exitRegion.set(nav, m);
  }
  const key = `${c.exit.x},${c.exit.z}`;
  let r = m.get(key);
  if (r === undefined) {
    r = nav.regionAt(nav.nearestPassable(c.exit, 60) ?? c.exit);
    m.set(key, r);
  }
  return r !== 0 && nav.regionAt(p) === r;
}

/**
 * The starting roster of faction f (rules economy.initial_units), spawned in the pre-5.1 order and with
 * the pre-5.1 front indices: ceil(infantry / vanguard points) squads per vanguard point (front k), recon
 * trucks and guns (OPENING_GUNS_AB) round the fronts (k % 3), engineers (at least one when the rules ask for any) with the
 * central front. All stand at a staging point by the exit until deployOpening.
 */
export function spawnStartingUnits(world: World, f: Faction): void {
  const city = world.cityOf(f.id);
  const init = world.data.rules.economy.initial_units;
  const stage = world.nav(false, 35).nearestPassable(city.exit, 60) ?? city.exit;
  const spawn = (unitId: string, count: number, way: (k: number) => number): void => {
    for (let k = 0; k < count; k++) { const u = world.spawnUnit(f.id, unitId, stage); u.behavior = 'advance'; WAY_OF.set(u, way(k)); }
  };
  const ways = waysOut(world, f);
  const def = world.data.units.get(world.data.rules.command.commander_unit);
  if (def) spawn(def.id, ways.length, (k) => k);
  const nv = city.vanguard.length;
  city.vanguard.forEach((_, k) => spawn('infantry', Math.ceil((init.infantry ?? 3) / nv), () => k));
  spawn('recon', init.recon ?? 1, (k) => k % 3);
  spawn('supply_truck', init.supply_truck ?? 1, (k) => k % 3);
  if (OPENING_GUNS_AB.on) for (const id of BATTERY) spawn(id, Math.round(init[id] ?? 0), (k) => k % 3);
  const vk = Math.floor((nv - 1) / 2);
  spawn('engineer', (init.engineer ?? 0) > 0 ? Math.max(1, Math.round(init.engineer)) : 0, () => vk);
}

/** Relocate every faction's starting mobile units (createMatch, after the fixed works and crews). */
export function deployOpening(world: World): void {
  for (const f of world.factions) deployFaction(world, f);
}

function deployFaction(world: World, f: Faction): void {
  const city = world.cityOf(f.id);
  const m = world.data.rules.muster;
  const c: Ctx = {
    world, f, hq: city.hq, townR: capitalTownRadius(world, city), exit: city.exit,
    roadClear: m?.field_road_clear_m ?? OPENING.roadClearM, spots: new Spots(), mids: [],
  };
  const movers: Unit[] = [];
  for (const u of [...world.unitsOf(f.id)].sort((a, b) => a.id - b.id)) {
    if (u.fixed) c.spots.add(u.pos, formationOf(u).minGapM);
    else movers.push(u);
  }
  for (const w of world.forts) if (w.owner === f.id) c.spots.add(w.pos, OPENING.workClearM);
  const fields = assignFields(world, f, m, movers);
  const n = fields.length;
  const onWay = (role: Role, k: number): Unit[] => movers.filter((u) => roleOf(u) === role && fieldIdx(n, u) === k);
  fields.forEach((fd, k) => placeBodies(c, fd, onWay('line', k)));
  // THE ENGINEERS STAND BEHIND THE BODIES THEY WILL BELONG TO, one each while they last (every way's first body, then the second ones).
  // (All of them stood at the middle way out: a group's engineer was up to 640 m from it, and the group's middle nowhere near its squads)
  const behind = [...c.mids].sort((p, q) => p.nth - q.nth);
  const engineers = behind.length > 0 ? movers.filter((u) => u.def.id === 'engineer') : [];
  engineers.forEach((u, i) => {
    const b = behind[i % behind.length];
    const back = b.r + formationOf(u).lateralM / 2;
    setPos(c, u, roundBody(c, u, b.at, b.facing + Math.PI, back) ?? spotNear(c, u, b.at), b.facing);
    if (i < behind.length) setOpeningBody(u, b.body); // (its body's: by nearness alone it could join the neighbour, and the neighbour's come here from 145 m)
  });
  fields.forEach((fd, k) => {
    placeBlock(c, fd, onWay('support', k).filter((u) => !engineers.includes(u)), -OPENING.forwardBias);
    placeBlock(c, fd, [...onWay('battery', k)], -OPENING.forwardBias); // its own block: wider intervals, behind the support
    placeBlock(c, { ...fd, centre: fd.road }, [...onWay('armour', k)], 0);
  });
  fields.forEach((fd, k) => {
    for (const u of onWay('command', k)) {
      const back = fd.radius + OPENING.commanderBackM;
      setPos(c, u, spotNear(c, u, { x: fd.centre.x - Math.cos(fd.facing) * back, z: fd.centre.z - Math.sin(fd.facing) * back }), fd.facing);
    }
  });
  for (const u of movers) if (roleOf(u) === 'truck') setPos(c, u, spotNear(c, u, parkSpot(world, f, u)), headingTo(c.exit, u.pos));
}

/** The ways out of the capital the starting army stands on: the nearest settlements forward of it, by bearing (left to right). */
export function waysOut(world: World, f: Faction): V2[] {
  const city = world.cityOf(f.id);
  const n = Math.max(1, world.data.rules.command.fronts_initial);
  const all = world.objectives.map((o) => ({ pos: o.pos, ang: angleDiff(city.forwardDeg * DEG, headingTo(city.hq, o.pos)), d: dist(city.hq, o.pos) })).sort((a, b) => a.d - b.d);
  const near = all.filter((x) => Math.abs(x.ang) < 75 * DEG).slice(0, n).sort((a, b) => a.ang - b.ang);
  // (a map with no settlement ahead: the nearest ones)
  const out = (near.length > 0 ? near : all.slice(0, n)).map((x) => x.pos);
  if (out.length === 0) throw new Error(`map ${world.map.id}: no objectives`);
  return out;
}
/** The way a starting unit was dealt to (createMatch only). */
const WAY_OF = new WeakMap<Unit, number>();
/** Field index of a unit: its way's; the middle one for a unit dealt to a way that is not there. */
const fieldIdx = (n: number, u: Unit): number => { const k = WAY_OF.get(u) ?? -1; return k >= 0 && k < n ? k : Math.floor((n - 1) / 2); };

/** Hex-lattice block radius of n units at interval L (m). */
const blockRadius = (n: number, L: number): number => Math.sqrt((Math.max(1, n) * L * L * 0.866) / Math.PI);

/** The block of one body of `n` line units cut into battle groups: its radius, and the step from one body's middle to the next (m). */
const bodyRoom = (n: number, L: number): { bodies: number; r: number; step: number } => {
  const bodies = bodiesOf('infantry', n);
  const r = blockRadius(Math.ceil(n / bodies), L);
  return { bodies, r, step: 2 * r + L * OPENING.laneShare };
};
/** Radius of a field that `n` foot units stand on body by body (m). */
const fieldRadius = (n: number, L: number): number => { const b = bodyRoom(n, L); return b.bodies > 1 ? blockRadius(b.bodies, b.step) : b.r; };

/**
 * One field per way out: the gate nearest its bearing, each gate once while gates last
 * (greedy over the smallest bearing differences); without muster rules or gates, the map's vanguard points.
 */
function assignFields(world: World, f: Faction, m: MusterRules | undefined, movers: readonly Unit[]): Field[] {
  const city = world.cityOf(f.id);
  const gates = m ? capitalGates(world, f.id, m) : [];
  const ways = waysOut(world, f);
  const n = ways.length;
  const pick: number[] = new Array<number>(n).fill(-1);
  const pairs: { k: number; g: number; d: number }[] = [];
  ways.forEach((s, k) => gates.forEach((g, gi) => pairs.push({ k, g: gi, d: Math.abs(angleDiff(g.angle, headingTo(city.hq, s))) })));
  pairs.sort((a, b) => a.d - b.d || a.k - b.k || a.g - b.g);
  const used = new Set<number>();
  for (const p of pairs) if (pick[p.k] < 0 && !used.has(p.g)) { pick[p.k] = p.g; used.add(p.g); }
  for (const p of pairs) if (pick[p.k] < 0) pick[p.k] = p.g;
  const share = new Map<number, number>();
  return ways.map((s, k) => {
    const foot = movers.filter((u) => fieldIdx(n, u) === k && (roleOf(u) === 'line' || roleOf(u) === 'support'));
    const L = Math.max(FORMATION.infantry.lateralM, ...foot.map((u) => formationOf(u).lateralM));
    const r = fieldRadius(foot.length, L);
    const gi = pick[k];
    if (gi < 0) return vanguardField(world, f, k, s, r);
    const nth = share.get(gi) ?? 0;
    share.set(gi, nth + 1);
    return gateField(gates[gi], s, r, m!, nth);
  });
}

function gateField(g: CapitalGate, s: V2, r: number, m: MusterRules, nth: number): Field {
  // A second way on the same gate stands beside the first (alternate sides of the way out).
  const side = nth === 0 ? 0 : (nth % 2 === 1 ? 1 : -1) * Math.ceil(nth / 2) * 2.2 * r;
  const centre = { x: g.field.x + g.out.x * r * OPENING.outShare - g.out.z * side, z: g.field.z + g.out.z * r * OPENING.outShare + g.out.x * side };
  const along = m.field_min_m + r;
  return { centre, facing: headingTo(centre, s), road: { x: g.pos.x + g.out.x * along, z: g.pos.z + g.out.z * along }, radius: r, gate: { field: g.field, out: g.out } };
}

function vanguardField(world: World, f: Faction, k: number, s: V2, r: number): Field {
  const city = world.cityOf(f.id);
  const p = city.vanguard[k % Math.max(1, city.vanguard.length)] ?? city.exit;
  return { centre: p, facing: headingTo(p, s), road: city.exit, radius: r };
}

/**
 * Place `units` on a hex lattice round the field centre at their class interval: the points sorted by
 * distance − bias × (offset along the facing), the first free ones taken (wider passes when short).
 */
function placeBlock(c: Ctx, fd: Field, units: readonly Unit[], bias: number): void {
  if (units.length === 0) return;
  const L = Math.max(...units.map((u) => formationOf(u).lateralM));
  const fx = Math.cos(fd.facing);
  const fz = Math.sin(fd.facing);
  let left = [...units];
  let reach = Math.max(OPENING.reachMinM, fd.radius * OPENING.reachShare);
  for (let pass = 0; pass < OPENING.reachPasses && left.length > 0; pass++) {
    const pts = lattice(fd.centre, fx, fz, L, reach)
      .map((p) => ({ p, key: dist(p, fd.centre) - bias * ((p.x - fd.centre.x) * fx + (p.z - fd.centre.z) * fz) }))
      .sort((a, b) => a.key - b.key);
    left = fill(c, left, pts.map((q) => q.p), fd.facing);
    reach *= OPENING.reachGrow;
  }
  for (const u of left) setPos(c, u, spotNear(c, u, fd.centre), fd.facing);
}

/**
 * The line units of a way, BATTLE GROUP BY BATTLE GROUP, each on ground of its own: the bodies' middles on a coarse lattice
 * round the field centre, the forward ones first, each where the ground has room for all of it; then the squads round their middle.
 * (One block for all, cut into groups afterwards, gave groups that stood among each other, their middles as little as 36 m apart.)
 */
function placeBodies(c: Ctx, fd: Field, units: readonly Unit[]): void {
  if (units.length === 0) return;
  const L = Math.max(...units.map((u) => formationOf(u).lateralM));
  const room = bodyRoom(units.length, L);
  const fx = Math.cos(fd.facing);
  const fz = Math.sin(fd.facing);
  const key = (p: V2): number => dist(p, fd.centre) - OPENING.forwardBias * ((p.x - fd.centre.x) * fx + (p.z - fd.centre.z) * fz);
  const beyond = (p: V2): boolean => !fd.gate || (p.x - fd.gate.field.x) * fd.gate.out.x + (p.z - fd.gate.field.z) * fd.gate.out.z >= room.r;
  // (a lattice finer than the step: broken ground leaves few points of a coarse one, and the step is asked for between the bodies)
  const reach = Math.max(OPENING.reachMinM, fd.radius * OPENING.reachShare) * OPENING.reachGrow;
  const spotsTo = (r: number): V2[] => lattice(fd.centre, fx, fz, L, r).sort((p, q) => key(p) - key(q));
  const near = spotsTo(reach);
  for (let k = 0; k < room.bodies; k++) {
    const body = units.slice(Math.round((k * units.length) / room.bodies), Math.round(((k + 1) * units.length) / room.bodies));
    const ground = (o: V2): V2[] => lattice(o, fx, fz, L, room.r + L / 2).filter((p) => c.spots.clear(p, formationOf(body[0]).minGapM) && standable(c, body[0], p, true)).sort((p, q) => dist(p, o) - dist(q, o));
    const fits = (o: V2): boolean => beyond(o) && c.mids.every((m) => dist(m.at, o) >= room.step - 1e-6) && standable(c, body[0], o, true) && ground(o).length >= body.length;
    const mid = near.find(fits) ?? spotsTo(reach * OPENING.reachGrow).find(fits);
    if (!mid) { placeBlock(c, fd, body, OPENING.forwardBias); continue; } // (no room for it as a body: as before, and dealt by where it stands)
    const name = `${c.f.id}:${fd.centre.x}:${fd.centre.z}:${k}`;
    c.mids.push({ body: name, at: mid, facing: fd.facing, r: room.r, nth: k });
    for (const u of fill(c, body, ground(mid), fd.facing)) setPos(c, u, spotNear(c, u, mid), fd.facing);
    for (const u of body) setOpeningBody(u, name);
  }
}

/**
 * Ground for `u` at the edge of the body at `at`: behind it (`dir`) if it can stand there, else as little round its side as the ground asks, then a
 * step farther out. (Looked for round the point behind it, with a town or a wood there, it was found up to 286 m from its body.)
 */
function roundBody(c: Ctx, u: Unit, at: V2, dir: number, r: number): V2 | null {
  const gap = formationOf(u).minGapM;
  for (let d = r; d <= 2 * r; d += gap / 2) {
    const n = Math.ceil((Math.PI * d) / (gap / 2));
    for (let k = 0; k <= n; k++) for (const side of k === 0 || k === n ? [1] : [1, -1]) {
      const a = dir + (side * k * Math.PI) / n;
      const p = { x: at.x + Math.cos(a) * d, z: at.z + Math.sin(a) * d };
      if (c.spots.clear(p, gap) && standable(c, u, p, true)) return p;
    }
  }
  return null;
}

/** Hex lattice points (rows across the facing) within `reach` of `o`. */
function lattice(o: V2, fx: number, fz: number, L: number, reach: number): V2[] {
  const out: V2[] = [];
  const dr = L * 0.866;
  const rows = Math.ceil(reach / dr);
  for (let i = -rows; i <= rows; i++) {
    const back = i * dr;
    const shift = (i & 1) === 0 ? 0 : L / 2;
    const cols = Math.ceil(reach / L) + 1;
    for (let j = -cols; j <= cols; j++) {
      const lat = j * L + shift;
      if (back * back + lat * lat > reach * reach) continue;
      out.push({ x: o.x + fx * back - fz * lat, z: o.z + fz * back + fx * lat });
    }
  }
  return out;
}

/** Each unit (in order) takes the first point that is free for it; returns the units left over. */
function fill(c: Ctx, units: readonly Unit[], pts: readonly V2[], facing: number): Unit[] {
  const taken = new Set<number>();
  const left: Unit[] = [];
  for (const u of units) {
    const gap = formationOf(u).minGapM;
    const i = pts.findIndex((p, k) => !taken.has(k) && c.spots.clear(p, gap) && standable(c, u, p, true));
    if (i < 0) {
      left.push(u);
      continue;
    }
    taken.add(i);
    setPos(c, u, pts[i], facing);
  }
  return left;
}

/**
 * The first free spot for `u` on rings round `p` (half-gap steps out to spotReachM): strict ground
 * first (outside the town, foot off roads), then any standable ground; last resort the exit.
 */
function spotNear(c: Ctx, u: Unit, p: V2): V2 {
  const gap = formationOf(u).minGapM;
  const step = gap / 2;
  for (const strict of [true, false]) {
    for (let r = 0; r <= OPENING.spotReachM; r += step) {
      const n = r === 0 ? 1 : Math.ceil((2 * Math.PI * r) / step);
      for (let k = 0; k < n; k++) {
        const a = (k / n) * 2 * Math.PI;
        const q = { x: p.x + Math.cos(a) * r, z: p.z + Math.sin(a) * r };
        if (c.spots.clear(q, gap) && standable(c, u, q, strict)) return q;
      }
    }
  }
  return c.world.navFor(u).nearestPassable(c.exit, 60) ?? c.exit;
}

/** CONVOY park ring spot round the capital stock (the city exit), on the side of the truck's way out. */
function parkSpot(world: World, f: Faction, u: Unit): V2 {
  const exit = world.cityOf(f.id).exit;
  const ways = waysOut(world, f);
  const s = ways[fieldIdx(ways.length, u)];
  const step = Math.PI / 6;
  const side = Math.round(headingTo(exit, s) / step) * step;
  const a = side + ((((u.id * 137.5) % 360) / 360) - 0.5) * CONVOY.parkSpreadRad;
  const drawR = world.data.rules.logistics?.draw_radius_m.capital ?? 200;
  const r = drawR * CONVOY.parkShares[u.id % CONVOY.parkShares.length];
  return { x: exit.x + Math.cos(a) * r, z: exit.z + Math.sin(a) * r };
}

/** Move a starting unit (createMatch only, before the first tick and the spatial rebuild). */
function setPos(c: Ctx, u: Unit, p: V2, facing: number): void {
  u.pos = { x: p.x, z: p.z };
  u.prev = { x: p.x, z: p.z };
  u.y = c.world.terrain.heightAt(p.x, p.z);
  u.heading = facing;
  u.turret = facing;
  c.spots.add(p, formationOf(u).minGapM);
}
