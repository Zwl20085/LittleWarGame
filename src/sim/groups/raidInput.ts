import { isField, isHome } from '../airfields';
import { armOf, isArtillery, isSalvo } from '../indirectTable';
import { spares } from '../pactRules';
import type { RaidKind } from '../../data/templateRules';
import { damageEcon, econRules } from '../econ';
import { pointSeen } from '../fogview';
import { dumpCap } from '../convoy';
import { dumpsOf } from '../supplyDumps';
import { fullValue, isSupplyTruck } from '../formulas';
import { infiltrationReports } from '../infiltration';
import { cutLine, pathS, pointAlong } from '../rail';
import { createDefenceBoard } from '../defenceTable';
import { knownFoes, wouldSee } from '../knownFoes';
import { cellOf, nearCell, staticGrid, truckFlood, truckPos, type StaticGrid, type TruckFlood } from '../supplyField';
import { SUPPLY_AB } from '../supplyTable';
import { capitalRoute, fieldFor } from '../supplyNet';
import { SUPPLY_NET } from '../supplyTable';
import { segDist } from '../vec';
import { ROCKET } from '../rocketTeam';
import { strengthAt, unitValue } from '../strength';
import { fuelLeftS } from '../supplyState';
import { hasAntiTank } from '../tacticsSense';
import type { Faction, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { coreFull, GROUPS } from './battleGroups';
import type { Area, BattleGroup } from './contracts';
import { PACE, wayM } from './arrive';
import { steering } from '../template';
import { FORCE, type Stretch } from './forcePlan';
import { inArea } from './groupExec';
import { isVehicle } from './unitContext';

/**
 * 6.0 WHAT THE RAIDERS DO, AND ESCORTS AS INPUTS OF THE FORCE PLAN (docs/ARCHITECTURE_6.md 6.12).
 *
 *   THE RAIDERS   the groups whose only duty this is (one, more when the plan has some over) (raiders.ts founds and fills it). Each is out on ONE raid at a time and goes from one to the
 *                 next where it stands: his road, then his guns, then the next road, never the same stretch twice running; where neither is to be
 *                 had, a building or a railway that has been seen (the template's `raid_targets` weigh them; 0: never).
 *                 HIS ROAD: what a staff knows without seeing anything is where he must drive. The target is the stretch of the road from his
 *                 capital to his places over which most is fed, behind his line; the group lies there and shoots at what comes (roads, below).
 *                 A raid is over when a truck was hit on the road and no other is in sight, when the target is gone, or when the group breaks
 *                 it off (the executor: losses, no headway, outweighed; here: his known men have closed the way or stand there too strong).
 *                 WORN OR DRY (men, rounds, fuel) it goes home, past his known men, refits, and goes out again. No interval, no share.
 *                 RECALLED BY ONE THING: the capital is besieged (Faction.besieged, capitalState.ts).
 *   AN ESCORT     a road of ours where a truck was hit, or a noted report of enemies behind our line lies on a truck's way: a
 *                 `block` area across that road, by at most `share` of the groups. It ends by an event, in every case by one: every raider seen there is
 *                 dead, seen elsewhere, or not where he was when he would be seen there (knownFoes.wouldSee); a truck has gone through unhurt; the
 *                 place is in sight, nobody is there and no truck of ours is to come that way; or it no longer lies behind our line.
 *                 The group sends a squad to look at a raider's last place, so that one of these always comes.
 *
 * What a raid does at a building or a track is done here as well (stepRaids): the executor only brings the group there.
 * The memory is plain data in the plan's (PlanMemory.raids).
 */
export const RAID = {
  /** Of a side's infantry and armour groups at most this share escorts (one group from nine on). */
  share: 0.12,
  /** A target lies this far beyond our line: nearer is the front's own business, farther the group does not come back from (m). */
  rearM: 500,
  /** A supply dump lies close behind his men: from this far beyond the line on (m). It goes up when they stand on it (convoy.ts). */
  dumpM: 150,
  rangeM: 1500,
  /** A target this far beyond the line is worth half of what it would be at it (m). */
  farM: 700,
  /** The guard counts within guardR of the target; the way in within wayR of points every wayStepM along it (m). */
  guardR: 300,
  wayR: 100,
  wayStepM: 150,
  /** A guard, and who stands on the way, are outweighed by this. */
  outweigh: 1.2,
  /** Out, it goes home under this strength; at home it is fit again from FORCE.refitTo on, with this much ammunition. It goes home while its fuel lasts for this many times the way. */
  worn: 0.6,
  fullAmmo: 0.7,
  fuelSpare: 1.5,
  /** Under repair it stands within this share of the workshops' reach (supply.city_recovery_radius_m). */
  mendShare: 0.75,
  /** Two targets nearer to one another than this are one (m). */
  apartM: 450,
  /** Known men within this of one another are one body, and it holds the ground this far round each of them against raiders who pass (m). */
  passM: 150,
  /** A way in leads through the reach of at most this many known rifle squads: one in three has a launcher, which gets off two rounds as they pass and hits with one: two hits on six tanks. (At 2 nearly every raid turned back at the first picket: 24 begun, none arrived.) */
  rifles: 6,
  /**
   * A raid on the road keeps this far from every place that is not ours, and guardR from his capital (m). (At 250 a side whose enemy's roads run
   * from village to village, one every 400 m, had no road to raid at all; a guard that is known there counts as anywhere.) A way in is asked for to so many targets of a sort, the best first. */
  placeM: 150,
  tries: 3,
  /** Never more raiding groups than this (a safety stop; the facts set the number). */
  groupsMax: 12,
  /** Longer than this the way in is not worth going (m): by the end of it the lines stand elsewhere (none of the trial's raids over it ever arrived). */
  wayMaxM: 4000,
  /** The way in is marched by points this far apart (m). */
  legM: 200,
  /** The ground of a raid: a group finds room on it (m). Who stands within workM of the target works at it: how long on a track (s), how many squads on a building at once. */
  areaM: 150,
  workM: 60,
  cutS: 10,
  hands: 4,
  /** An escort's stretch of the road (m), and how near a truck's way a report lies on it (m). */
  roadM: 300,
  onRoadM: 250,
  /** Who stands this near a truck that is hit is taken for the raider (m). */
  foeM: 400,
};

export type RaidWhat = 'road' | 'building' | 'gun' | 'rail' | 'dump';
/** A raid under way. */
export interface Raid {
  id: number;
  what: RaidWhat;
  /** Unit, building or railway line; the side whose road it is. */
  target: number;
  area: Area;
  facing: number;
  /** The way in, past the known bodies it could not beat; how often it was laid anew. */
  way: V2[];
  turn: number;
  /** A road: his places fed over it (numbers of objectives); his known men before our line who are fed over it, in mean groups. */
  fed?: number[];
  front?: number;
  /** A gun: whose it is, and the gun as it was when the raid was chosen: whoever looks at its place would see one like it. */
  of?: number;
  gun?: Unit;
  /** His trucks hit there. */
  hit?: Record<number, true>;
  /** Seconds spent at the track. */
  cut?: number;
}
/** What the raiding group is to do now: a raid, or its place at home. */
export interface RaidOrder { group: number; raid?: Raid; home?: RaidHome }
export interface RaidHome { id: number; at: V2; way?: V2[]; /** Hurt tanks are mended there: they stand within the reach of the workshops (m). */ mendM?: number }
export interface EscortOffer { id: number; area: Area; facing: number }
export interface RaidState {
  /** Whether it refits, its raid, or its place at home; when it last looked for a target. */
  refit?: boolean;
  now?: Raid;
  home?: RaidHome;
  /** Fit to go, it asked and found nothing it can reach. */
  idle?: boolean;
  asked?: number;
  /** The raid before: not the same ground at once. */
  last?: { what: RaidWhat; at: V2 };
}
export interface RaidMemory {
  seq: number;
  /** Buildings and railways that have been in sight. */
  seen: Record<string, true>;
  /** By raiding group. */
  by: Record<number, RaidState>;
  /** How many the side is to have (raiders.manRaiders founds and dissolves), and the fast group that has a road to go to as the next one. */
  want?: number;
  more?: number;
  /** The side has no raiding group, and there is a raid for one: the production may build it (raiders.raidersBuilt). */
  use?: boolean;
  escorts: (EscortOffer & { /** The raiders seen there, and where last. */ foes: Record<number, V2>; /** Our trucks on that stretch now: true once hit there. */ on: Record<number, boolean> })[];
}
export const newRaidMemory = (): RaidMemory => ({ seq: 1, seen: {}, by: {}, escorts: [] });

const near = (p: V2, a: Area): V2 => {
  const l2 = (a.b.x - a.a.x) ** 2 + (a.b.z - a.a.z) ** 2;
  const t = l2 < 1 ? 0 : Math.max(0, Math.min(1, ((p.x - a.a.x) * (a.b.x - a.a.x) + (p.z - a.a.z) * (a.b.z - a.a.z)) / l2));
  return { x: a.a.x + (a.b.x - a.a.x) * t, z: a.a.z + (a.b.z - a.a.z) * t };
};
/** How far `p` is from the line of `a`: the distance to `near`, without making the point. */
const offLine = (p: V2, a: Area): number => {
  const l2 = (a.b.x - a.a.x) ** 2 + (a.b.z - a.a.z) ** 2;
  const t = l2 < 1 ? 0 : Math.max(0, Math.min(1, ((p.x - a.a.x) * (a.b.x - a.a.x) + (p.z - a.a.z) * (a.b.z - a.a.z)) / l2));
  const dx = a.a.x + (a.b.x - a.a.x) * t - p.x;
  const dz = a.a.z + (a.b.z - a.a.z) * t - p.z;
  return Math.sqrt(dx * dx + dz * dz);
};
const place = (p: V2): Area => ({ a: { ...p }, b: { ...p }, depthM: RAID.areaM });
const sameSpot = (p: Area, q: Area): boolean => dist(p.a, q.a) < 1 && dist(p.b, q.b) < 1;

/** The target as it is now: where, or null when nothing is left to do there. */
function targetAt(world: World, f: Faction, what: RaidWhat, id: number, at: V2, fed: readonly number[] = [], front = 0): V2 | null {
  const hostile = (o: number): boolean => o >= 0 && world.isHostile(f.id, o) && !spares(world, f.id, o) && !!world.factions[o]?.alive;
  if (what === 'building') {
    const b = world.econ.find((x) => x.id === id);
    return b && !b.ruined && hostile(b.owner) ? b.pos : null;
  }
  if (what === 'road') return hostile(id) && (front > 0 || fed.some((k) => world.objectives[k]?.owner === id)) ? at : null;
  if (what === 'dump') { const d = dumpsOf(world).find((x) => x.id === id); return d && d.stock > 0 && hostile(d.owner) ? d.pos : null; }
  if (what === 'rail') {
    const l = world.transport?.lines[id];
    return l && !l.cut && hostile(l.heldBy) ? at : null;
  }
  return null; // (a gun: what stands there is seen when they come)
}

interface Pick { what: RaidWhat; target: number; pos: V2; worth: number; road?: Road }

/** What has been seen of the enemy's rear, with what it is worth to a raider. */
function targets(world: World, f: Faction, m: RaidMemory, weight: Readonly<Record<RaidKind, number>>, inReach: (p: V2, fromM?: number) => boolean): Pick[] {
  const out: Pick[] = [];
  const foes = world.factions.map((o) => world.isHostile(f.id, o.id) && !spares(world, f.id, o.id) && o.alive); // (the same for the whole look)
  const hostile = (o: number): boolean => o >= 0 && foes[o];
  // (without fog everything is in sight, as for units: World.knows)
  const seen = (key: string, p: V2): boolean => world.config.infoMode === 'open' || m.seen[key] || (pointSeen(world, f.id, p) && (m.seen[key] = true));
  if (weight.econ > 0) for (const b of world.econ) {
    if (!b.ruined && !isHome(b) && hostile(b.owner) && inReach(b.pos) && seen(`b${b.id}`, b.pos)) out.push({ what: 'building', target: b.id, pos: b.pos, worth: weight.econ * (b.progress >= 1 ? 1 : 0.5) * (isField(b) ? 2 : 1) });
  }
  // (a dump is known while its place is in sight: it was not there yesterday)
  if (weight.convoy > 0) for (const d of dumpsOf(world)) {
    if (d.stock > 0 && hostile(d.owner) && inReach(d.pos, RAID.dumpM) && (world.config.infoMode === 'open' || pointSeen(world, f.id, d.pos))) out.push({ what: 'dump', target: d.id, pos: d.pos, worth: weight.convoy * (0.5 + (2 * d.stock) / dumpCap(world, d.owner)) });
  }
  if (weight.convoy > 0) for (const u of world.aliveUnits) {
    // (what it is and where it stands before whether it is known: most units are no gun)
    if (u.hp <= 0 || !hostile(u.owner) || u.fixed || !isArtillery(u) || u.moving) continue;
    if (!inReach(u.pos) || !world.knows(f.id, u)) continue;
    out.push({ what: 'gun', target: u.id, pos: u.pos, worth: isSalvo(u) ? (armOf(u) === 'missile' ? 3.5 : 2.5) : u.def.arm === 'howitzer' ? 1.5 : 0.5 });
  }
  if (weight.rail > 0) for (const l of world.transport?.lines ?? []) {
    if (l.cut || !hostile(l.heldBy)) continue;
    const n = Math.max(1, Math.ceil(l.len / RAID.wayStepM));
    // (a railway is known from when a piece of it has been in sight: the rest follows from its stations)
    const pts = Array.from({ length: n + 1 }, (_, k) => pointAlong(l.pts, l.cum, (k / n) * l.len));
    if (!pts.some((p) => seen(`r${l.id}`, p))) continue;
    for (const p of pts) { if (inReach(p)) out.push({ what: 'rail', target: l.id, pos: p, worth: weight.rail * 0.7 }); }
  }
  return out;
}

interface RaidGround { tick: number; key: string; grid: StaticGrid; deny: Uint8Array; price: Float32Array; rifles: V2[]; rocketM: number; /** By group: all ways from where it stands. */ floods: Map<number, TruckFlood> }
const grounds = new WeakMap<Faction, Map<string, RaidGround>>();
/** What the ground is for a raiding group of any worth: read once a tick, and by each group against its own strength. */
interface RaidBodies {
  tick: number;
  grid: StaticGrid;
  /** By cell: within reach of a known anti-tank gun; the worth of the strongest known body that holds it (-1: none). */
  guns: Uint8Array;
  body: Float64Array;
  price: Float32Array;
  rifles: V2[];
  rocketM: number;
}
const bodies = new WeakMap<Faction, RaidBodies>();
/** The cells of a disc of `m` metres round one, as steps in x and z, none farther than `n` cells either way (kept: there are only a few radii). */
const discs = new Map<string, Int32Array>();
function discOf(cell: number, m: number, n: number): Int32Array {
  const key = `${cell}:${m}:${n}`;
  let d = discs.get(key);
  if (!d) {
    const out: number[] = [];
    for (let z = -n; z <= n; z++) for (let x = -n; x <= n; x++) if (Math.hypot(x, z) * cell <= m) out.push(x, z);
    discs.set(key, (d = Int32Array.from(out)));
  }
  return d;
}
function raidBodies(world: World, f: Faction, g: StaticGrid): RaidBodies {
  const old = bodies.get(f);
  if (old && old.tick === world.tick && old.grid === g) return old;
  const guns = new Uint8Array(g.nx * g.nz);
  const body = new Float64Array(g.nx * g.nz).fill(-1);
  const price = new Float32Array(g.nx * g.nz).fill(1);
  const rifles: V2[] = [];
  const known = knownFoes(world, f, (f.command.defence ??= createDefenceBoard()));
  const foes = Object.entries(known);
  const xs = Float64Array.from(foes, ([, p]) => p.x);
  const zs = Float64Array.from(foes, ([, p]) => p.z);
  // (WHO CAN STOP TANKS THAT DRIVE BY: his tanks and guns, and of the rifle squads the share that has a launcher. Counted whole, every knot of rifles and
  // machine-guns shut the ground round it, and nine raids in ten turned back at the first squads they saw)
  const vs = Float64Array.from(foes, ([id, p]) => { const e = world.units.get(Number(id)); return p.v * (!e || isVehicle(e) || hasAntiTank(e) ? 1 : ROCKET.arms.includes(e.def.arm) ? ROCKET.share : 0); });
  const rocketM = world.data.weapons.get('rocket_launcher')?.range ?? 0;
  const each = (cx: number, cz: number, m: number, n: number, set: (k: number) => void): void => {
    const d = discOf(g.cell, m, n);
    for (let i = 0; i < d.length; i += 2) {
      const x = cx + d[i];
      const z = cz + d[i + 1];
      if (x >= 0 && z >= 0 && x < g.nx && z < g.nz) set(z * g.nx + x);
    }
  };
  for (const [id, p] of foes) {
    const e = world.units.get(Number(id));
    const killsM = e && !isVehicle(e) && hasAntiTank(e) ? e.primary?.range ?? 0 : 0;
    const n = Math.ceil(Math.max(RAID.passM, killsM) / g.cell);
    let v = 0;
    for (let i = 0; i < xs.length; i++) {
      const dx = p.x - xs[i];
      if (dx > RAID.passM || dx < -RAID.passM) continue; // (most of them: his army is spread over the map)
      const dz = p.z - zs[i];
      if (Math.sqrt(dx * dx + dz * dz) <= RAID.passM) v += vs[i];
    }
    const c = cellOf(g, p);
    const [cx, cz] = [c % g.nx, Math.floor(c / g.nx)];
    each(cx, cz, RAID.passM, n, (k) => { if (v > body[k]) body[k] = v; });
    each(cx, cz, killsM, n, (k) => { guns[k] = 1; });
    if (e && ROCKET.arms.includes(e.def.arm)) {
      rifles.push(p);
      each(cx, cz, rocketM, n, (k) => { price[k] = SUPPLY_NET.fireCost; });
    }
  }
  const out: RaidBodies = { tick: world.tick, grid: g, guns, body, price, rifles, rocketM };
  bodies.set(f, out);
  return out;
}
/**
 * THE GROUND AS A RAIDING GROUP OF WORTH `power` READS IT: shut (2) round a known body it could not beat, and within reach of every known anti-tank
 * gun; dear (1) round the rest, which it drives past. What a man is worth says nothing of what he does to a tank: in the trials 15 of 19 raiders
 * fell to anti-tank guns and launchers, most of them known for 2 to 54 s, on a way that led past them. A rifle squad may have a launcher (every
 * third has one): its reach is dearer still, and a way through the reach of more than `rifles` of them is none. (The supply field shuts the ground of every single squad: right for a truck, but a group that kept off all of those went 3,600 m
 * for 2,200 and turned about each time one of them moved.)
 */
function raidGround(world: World, f: Faction, power: number): RaidGround | null {
  const key = `${Math.round(power)}`;
  let all = grounds.get(f);
  if (!all) grounds.set(f, (all = new Map()));
  for (const [k, r] of all) if (r.tick !== world.tick) all.delete(k);
  const old = all.get(key);
  if (old) return old;
  if (!SUPPLY_AB.field) return null;
  const grid = staticGrid(world);
  const { guns, body, price, rifles, rocketM } = raidBodies(world, f, grid);
  const deny = new Uint8Array(guns.length);
  for (let k = 0; k < deny.length; k++) deny[k] = guns[k] === 1 || body[k] * RAID.outweigh > power ? 2 : body[k] >= 0 ? 1 : 0;
  const out: RaidGround = { tick: world.tick, key, grid, deny, price, rifles, rocketM, floods: new Map() };
  all.set(key, out);
  return out;
}

/** How many known rifle squads have the line through `pts` within reach of a launcher. */
function underRifles(r: RaidGround, pts: readonly V2[]): number {
  return r.rifles.filter((q) => pts.some((p, i) => dist(p, q) <= r.rocketM || (i > 0 && segDist(q, pts[i - 1], p) <= r.rocketM))).length;
}

/** The way of group `group` of worth `power` from where it stands to `at`, or to the nearest ground within `offM` of it that is open to it (all ways from where it stands are one flood). */
function wayPast(world: World, f: Faction, group: BattleGroup, power: number, at: V2, offM: number, rifles: number = RAID.rifles): V2[] | null {
  const r = raidGround(world, f, power);
  if (!r) return null;
  const g = r.grid;
  const from = group.centre;
  // (who stands before a strong body leaves from the nearest open ground)
  const fl = r.floods.get(group.id) ?? truckFlood(g, r.deny, [nearCell(g, cellOf(g, from), Math.ceil((RAID.passM + RAID.wayR) / g.cell), (k) => g.truck[k] === 1 && r.deny[k] !== 2)], null, r.price);
  r.floods.set(group.id, fl);
  const to = nearCell(g, cellOf(g, at), Math.ceil(offM / g.cell), (k) => fl.cost[k] < Infinity);
  if (to < 0) return null;
  const pts: V2[] = [];
  let run = RAID.legM;
  let p = truckPos(g, to);
  for (let k = to; k >= 0; k = fl.parent[k]) {
    const q = truckPos(g, k);
    run += dist(p, q);
    p = q;
    if (run >= RAID.legM) { pts.push({ x: q.x, z: q.z }); run = 0; }
  }
  pts.reverse();
  return underRifles(r, [from, ...pts]) <= rifles ? pts : null;
}

interface Road { of: number; pos: V2; dir: V2; facing: number; fed: number[]; front: number; feeds: number; trucks: number }

/**
 * HIS ROADS, AS A STAFF KNOWS THEM: the places are on the map with their owners, and the road from his capital to each is traced over the
 * ground as we know it (supplyNet: our known men deny it to him), and so is the road to his known men before each stretch of our line; his
 * stocks and orders are not read. Each point of it is worth the places fed over it, one each, and those men, in mean groups.
 */
function roads(world: World, f: Faction, mean: number, line: readonly Stretch[], inReach: (p: V2) => boolean): Road[] {
  const out: Road[] = [];
  const known = knownFoes(world, f, (f.command.defence ??= createDefenceBoard()));
  const trucks: Unit[] = [];
  for (const u of world.aliveUnits) if (u.hp > 0 && isSupplyTruck(u.def) && world.isHostile(f.id, u.owner) && world.knows(f.id, u)) trucks.push(u);
  for (const e of world.factions) {
    if (e.id === f.id || !e.alive || !world.isHostile(f.id, e.id) || spares(world, f.id, e.id)) continue;
    const his = world.objectives.map((o, k) => ({ k, pos: o.pos, owner: o.owner, load: 1 })).filter((o) => o.owner === e.id);
    const men = new Map<Stretch, { x: number; z: number; v: number; n: number }>();
    for (const id of Object.keys(known)) {
      if (world.units.get(Number(id))?.owner !== e.id) continue;
      const p = known[Number(id)];
      const s = line.reduce((b, q) => (offLine(p, q.area) < offLine(p, b.area) ? q : b));
      const c = men.get(s) ?? { x: 0, z: 0, v: 0, n: 0 };
      c.x += p.x; c.z += p.z; c.v += p.v; c.n++;
      men.set(s, c);
    }
    for (const c of men.values()) his.push({ k: -1, pos: { x: c.x / c.n, z: c.z / c.n }, owner: e.id, load: c.v / Math.max(1, mean) });
    const hq = world.hqPos(e.id);
    const fd = fieldFor(world, e.id, f.id);
    const at = new Map<number, Road | null>();
    for (const o of his) {
      const r = capitalRoute(world, e.id, fd, o.pos);
      if (!r.ok) continue;
      const seen = new Set<Road>();
      for (let i = 1; i + 1 < r.path.length; i++) {
        const p = r.path[i];
        const key = Math.round(p.x / 4) * 65536 + Math.round(p.z / 4);
        let c = at.get(key) ?? null;
        if (!at.has(key)) {
          const q = r.path[i - 1];
          const d = Math.max(1, dist(p, q));
          c = inReach(p) && dist(hq, p) >= RAID.guardR && world.objectives.every((x) => x.owner === f.id || dist(x.pos, p) >= RAID.placeM)
            ? { of: e.id, pos: { x: p.x, z: p.z }, dir: { x: (p.x - q.x) / d, z: (p.z - q.z) / d }, facing: Math.atan2(q.z - p.z, q.x - p.x), fed: [], front: 0, feeds: 0, trucks: 0 } : null;
          at.set(key, c);
          if (c) { out.push(c); c.trucks = trucks.filter((t) => t.owner === e.id && dist(t.pos, p) <= RAID.roadM / 2).length; }
        }
        if (c && !seen.has(c)) { seen.add(c); if (o.k >= 0) c.fed.push(o.k); else c.front += o.load; c.feeds += o.load; }
      }
    }
  }
  return out;
}

const onRaid = (g: BattleGroup, o: Raid): boolean => g.task?.kind === 'raid' && !g.task.byPlayer && sameSpot(g.task.area, o.area);
const midOf = (a: Area): V2 => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });

/** What the raiders are to do, and the escorts to offer to the plan. `worth`: a group's; `post`: where the reserve stands (the raiders' home). */
export function raidInput(world: World, f: Faction, m: RaidMemory, groups: readonly BattleGroup[], stretches: readonly Stretch[], worth: (g: BattleGroup) => number, post?: V2, over?: readonly number[]): { raiders: RaidOrder[]; escorts: EscortOffer[] } {
  const line = stretches.filter((s) => s.id >= 0);
  const field = groups.filter((g) => (g.kind === 'infantry' || g.kind === 'armour') && !g.task?.byPlayer);
  const escorts = escortsOf(world, f, m, line).slice(0, Math.floor(field.length * RAID.share));
  const mean = field.reduce((n, g) => n + worth(g), 0) / Math.max(1, field.length);
  const rs = groups.filter((g) => g.kind === 'raiders' && g.members.length > 0);
  for (const id of Object.keys(m.by).map(Number)) if (!rs.some((g) => g.id === id)) delete m.by[id];
  // (ONE SEARCH FOR A TARGET A LOOK, that is what a raid costs the machine: who is out comes first, then who has waited longest)
  const turn = { free: true };
  const most = f.groupsSaid?.raid ?? m.want ?? 1;
  const raiders = [...rs].sort((a, b) => Number(!!m.by[a.id]?.home) - Number(!!m.by[b.id]?.home) || (m.by[a.id]?.asked ?? -1) - (m.by[b.id]?.asked ?? -1) || a.id - b.id)
    .map((g) => raidersDuty(world, f, m, g, line, worth, mean, turn, rs.length > most, post)).filter((o): o is RaidOrder => !!o);
  howMany(world, f, m, groups, rs, line, mean, over);
  return { raiders, escorts };
}

/**
 * HOW MANY RAIDING GROUPS (the commander's own choice; raiders.manRaiders reads it): one always; more of the fast groups the plan has OVER while its
 * effort is under way (`over`: the effort, the line and the reserve's share are served), the share of them his template gives to raids (`raid_share`),
 * one road a group, and only when nobody waits for a road and there is one with a way to it for the next. No effort under way: the next one comes
 * first, and who is at home goes back to the army.
 * THE FIRST ONE TOO is founded only when there is a raid for it (`use`): on a small map no road lies far enough behind his line, and six tanks stood at
 * home all game.
 */
function howMany(world: World, f: Faction, m: RaidMemory, groups: readonly BattleGroup[], rs: readonly BattleGroup[], line: readonly Stretch[], mean: number, over?: readonly number[]): void {
  delete m.more;
  delete m.use;
  const extra = Math.max(0, rs.length - 1);
  m.want = 1 + (over ? Math.min(RAID.groupsMax - 1, Math.floor((extra + over.length) * steering(world, f).raid_share)) : 0);
  if (f.groupsSaid?.raid !== undefined || f.besieged) return;
  if (rs.length === 0) {
    const fast = groups.filter((g) => g.kind === 'armour' && !g.task?.byPlayer && g.state !== 'cut' && g.state !== 'spent');
    const ready = fast.filter((g) => canRaid(world, g));
    const from = ready.length > 0 ? ready : fast;
    const g = from[Math.floor(world.time) % Math.max(1, from.length)];
    if (!g || !choose(world, f, m, {}, g, line, raidersWorth(world), mean)) return;
    m.use = true;
    if (ready.length > 0) m.more = g.id;
    return;
  }
  if (!over || m.want <= rs.length || rs.some((g) => !m.by[g.id]?.now)) return;
  // (one of them a look, by turns: the first may stand too far from every free road)
  const may = groups.filter((g) => over.includes(g.id) && canRaid(world, g));
  const next = may[Math.floor(world.time) % Math.max(1, may.length)];
  if (next && choose(world, f, m, {}, next, line, raidersWorth(world), mean)?.what === 'road') m.more = next.id;
}

/** What a raiding group is worth that has just enough to set out with. */
const raidersWorth = (world: World): number => { const d = world.data.units.get(GROUPS.raiderTypes[0]); return d ? Math.ceil(coreFull('raiders') * FORCE.refitTo) * fullValue(d) : 0; };

/** Enough light tanks in one fast group to set out with, by what is left of each: a raiding group is fit by its strength, and one made of wrecks went to the workshops at once. */
export const canRaid = (world: World, g: BattleGroup): boolean => g.kind === 'armour' && fittest(g.members.map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u)).slice(0, coreFull('raiders')).reduce((n, u) => n + u.hp / u.def.maxHp, 0) >= coreFull('raiders') * FORCE.refitTo;

/** The light tanks among `us`, the least hurt first: the order in which they are taken for a raiding group. */
export const fittest = (us: readonly Unit[]): Unit[] => us.filter((u) => GROUPS.raiderTypes.includes(u.def.id)).sort((a, b) => b.hp / b.def.maxHp - a.hp / a.def.maxHp || a.id - b.id);

/** The guard at `p`, in worth: not what is hunted there. (Everybody counts whole here, rifles too: at the target the raiders stop and fight; on the way they only drive by, raidBodies.) */
function guardAt(world: World, f: Faction, what: RaidWhat, target: number, p: V2): number {
  let v = strengthAt(world, f.id, p, RAID.guardR);
  if (what === 'gun') { const u = world.unitAlive(target); if (u && world.knows(f.id, u) && dist(u.pos, p) <= RAID.guardR) v -= unitValue(u); }
  if (what === 'road') for (const u of world.unitsOf(target)) if (u.hp > 0 && isSupplyTruck(u.def) && world.knows(f.id, u) && dist(u.pos, p) <= RAID.guardR) v -= unitValue(u);
  return Math.max(0, v);
}

const gunOf = (u: Unit | undefined): { of?: number; gun?: Unit } => (u ? { of: u.owner, gun: { ...u } } : {});

/** Nothing is left to do about the gun of raid `o`: its side is no enemy any more, it is known somewhere else, or its place is in sight and it is not there. (Killed out of sight it is not known to be gone.) */
function gunGone(world: World, f: Faction, o: Raid, at: V2): boolean {
  const u = world.unitAlive(o.target);
  const of = u?.owner ?? o.of;
  if (of !== undefined && (!world.isHostile(f.id, of) || spares(world, f.id, of) || !world.factions[of]?.alive)) return true;
  if (u && world.knows(f.id, u)) return dist(u.pos, at) > RAID.areaM;
  // (asked of the gun as it was, not of `u`: that there is none, or that it has just fired, is what we do not know)
  return world.config.infoMode === 'open' || (o.gun ? wouldSee(world, f.id, o.gun, at) : pointSeen(world, f.id, at));
}

function raidersDuty(world: World, f: Faction, mem: RaidMemory, g: BattleGroup, line: readonly Stretch[], worth: (g: BattleGroup) => number, mean: number, turn: { free: boolean }, tooMany: boolean, post?: V2): RaidOrder | null {
  const m = (mem.by[g.id] ??= { refit: true });
  if (g.task?.byPlayer) { delete m.now; delete m.home; m.refit = true; return null; } // (his: it does what he says)
  const men = g.members.map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u);
  const most = (is: (u: Unit) => boolean): boolean => men.filter(is).length * 2 > men.length;
  const hq = world.hqPos(f.id);
  const c = g.centre;
  // (ONE HOME UNTIL IT GOES OUT AGAIN: the reserve's post moves with every change of the line, and who followed it was never at home. A group that
  // stands behind that post already is at home where it stands)
  const post0 = post ?? hq;
  const rear = dist(c, hq) <= dist(post0, hq) ? c : post0;
  const home = (at: V2, again = false, mendM?: number): RaidOrder => {
    delete m.now;
    if (!m.home || (again && (dist(m.home.at, at) > RAID.guardR || (mendM !== undefined && m.home.mendM === undefined)))) {
      const way = dist(c, at) > RAID.rearM ? wayPast(world, f, g, worth(g), at, RAID.areaM, Infinity) : null;
      m.home = { id: mem.seq++, at: { ...at }, ...(way ? { way } : {}), ...(mendM !== undefined ? { mendM } : {}) };
    }
    return { group: g.id, home: m.home };
  };
  // THE ONE RECALL
  if (f.besieged) return home(hq, true);

  // FIT TO RAID: men, rounds, and fuel for the way home
  const base = m.home?.at ?? rear;
  const mps = Math.max(0.5, Math.min(...men.map((u) => u.def.speed)) * (world.data.rules.proposed_defaults.tempo_move_multiplier ?? 1) * PACE.armourShare);
  if (g.state === 'spent' || g.strength < RAID.worn || most((u) => u.ammo < world.data.rules.supply.low_ammo_threshold) || most((u) => fuelLeftS(world, u) < (dist(c, base) / mps) * RAID.fuelSpare)) m.refit = true;
  else if (m.refit && g.strength >= FORCE.refitTo && !most((u) => u.ammo < RAID.fullAmmo || fuelLeftS(world, u) < Infinity)) m.refit = false;

  const o = m.now;
  if (o) {
    const at = midOf(o.area);
    if (o.what === 'road') {
      o.fed = (o.fed ?? []).filter((k) => world.objectives[k]?.owner === o.target);
      for (const h of world.factions[o.target]?.trucksUnderFire ?? []) if (h.pos && world.time - h.at <= 1.5 && dist(h.pos, at) <= RAID.foeM) (o.hit ??= {})[h.id] = true;
    }
    const trucks = (): boolean => world.unitsOf(o.target).some((u) => u.hp > 0 && isSupplyTruck(u.def) && world.knows(f.id, u) && dist(u.pos, at) <= RAID.foeM);
    const gone = o.what === 'gun' ? gunGone(world, f, o, at) : targetAt(world, f, o.what, o.target, o.area.a, o.fed, o.front) === null || (!!o.hit && !trucks());
    // (what the executor says of this raid: it has turned for home, it is stopped)
    const off = onRaid(g, o) && g.exec?.taskId === g.task!.id && (g.exec.phase === 'return' || g.exec.phase === 'over' || g.state === 'blocked');
    const guarded = guardAt(world, f, o.what, o.target, at) * RAID.outweigh > worth(g);
    let shut = guarded;
    if (!gone && !off && !shut && !m.refit) {
      // (a body it could not beat is known on the way it still has to go: it goes round them, or not there)
      const own = raidGround(world, f, worth(g));
      const denied = (p: V2): boolean => !!own && own.deny[cellOf(own.grid, p)] === 2;
      let i = 0;
      for (let k = 1; k < o.way.length; k++) if (dist(o.way[k], c) < dist(o.way[i], c)) i = k;
      // (only what lies just ahead: farther on the picture is another one by the time it is there, and it turned round with every report)
      if (dist(c, at) > RAID.roadM && (o.way.slice(i + 1).some((p) => dist(p, c) <= RAID.rearM && denied(p)) || (!!own && underRifles(own, [c, ...o.way.slice(i + 1).filter((p) => dist(p, c) <= RAID.rearM)]) > RAID.rifles))) {
        const way = wayPast(world, f, g, worth(g), at, o.what === 'road' ? RAID.wayR : RAID.areaM);
        // (round them, not round the whole map: a way of more than twice what was left of the old one is a new choice, and another road may be nearer)
        if (way && wayM(c, way) <= 2 * wayM(c, o.way.slice(i + 1))) { o.way = way; o.turn++; } else shut = true;
      }
    }
    if (gone || off || shut || m.refit) {
      // (done, or broken off: not the same ground at once. A way that closed says nothing about the target: it is asked again)
      if (gone || off || guarded) m.last = { what: o.what, at };
      delete m.now;
    }
  }
  if (dist(c, base) <= RAID.guardR && m.home) delete m.last; // (home: every ground is open to it again)
  // (HURT TANKS ARE MENDED ONLY AT THE WORKSHOPS of the capital, supply.supplyTick: at home anywhere else a group under strength with nobody missing
  // stood until the end of the game)
  if (m.refit || tooMany) delete m.idle;
  if (m.refit && g.strength < FORCE.refitTo && men.some((u) => u.hp < u.def.maxHp)) return home(hq, true, world.data.rules.supply.city_recovery_radius_m * RAID.mendShare);
  if (m.refit) return home(base);
  // (more of them than the side is to have: this one's raid was its last. At home it goes back to the army, raiders.manRaiders)
  if (!m.now && tooMany) return home(rear);
  if (!m.now) {
    const set = turn.free ? choose(world, f, mem, m, g, line, worth(g), mean) : null;
    if (turn.free) { m.asked = world.time; if (set) delete m.idle; else m.idle = true; }
    turn.free = false;
    if (set) {
      if (m.home || !o) world.note(f.id, 'log.raidLaunched', { n: g.members.length }, 'info');
      delete m.home;
      m.now = set;
    } else return home(rear); // (nothing it can reach)
  }
  return { group: g.id, raid: m.now };
}

/** The next raid from where the group stands: road and guns by turns, then anything else that has been seen. */
function choose(world: World, f: Faction, mem: RaidMemory, m: RaidState, g: BattleGroup, line: readonly Stretch[], power: number, mean: number): Raid | null {
  if (line.length === 0) return null;
  const weight = steering(world, f).raid_targets;
  // (beyond the line: on the side it faces)
  const beyond = (p: V2, fromM: number = RAID.rearM): boolean => {
    let s = line[0];
    let d = Infinity;
    for (const x of line) { const e = offLine(p, x.area); if (e < d) { d = e; s = x; } }
    const n = near(p, s.area);
    return d >= fromM && d <= RAID.rangeM && (p.x - n.x) * Math.cos(s.facing) + (p.z - n.z) * Math.sin(s.facing) > 0;
  };
  const c = g.centre;
  // (what it is worth against how far it is: his roads all run together at his capital, and the stretch that feeds most would always be the one at its door)
  const score = (t: Pick): number => t.worth / (1 + dist(c, t.pos) / RAID.farM);
  // (ONE GROUP A ROAD: not where another is at work, nor a stretch that feeds the same places)
  const others = Object.values(mem.by).flatMap((x) => (x !== m && x.now ? [x.now] : []));
  const taken = (t: Pick): boolean => others.some((o) => dist(midOf(o.area), t.pos) <= RAID.apartM || (!!t.road && !!o.fed?.some((k) => t.road!.fed.includes(k))));
  const tryAll = (list: Pick[]): Raid | null => {
    const tried: V2[] = [];
    // (of those it can reach, the one that is worth most for the WAY it has to go past his men: one behind their long flank is far, however near it lies)
    let best: { t: Pick; way: V2[]; v: number } | null = null;
    for (const t of list.sort((a, b) => score(b) - score(a) || a.target - b.target || a.pos.x - b.pos.x || a.pos.z - b.pos.z)) {
      if (tried.length >= RAID.tries) break;
      if ((m.last && dist(m.last.at, t.pos) <= RAID.apartM) || taken(t) || tried.some((q) => dist(q, t.pos) <= RAID.apartM)) continue;
      tried.push(t.pos);
      if (guardAt(world, f, t.what, t.target, t.pos) * RAID.outweigh > power) continue;
      // (a gun denies the ground it stands on: up to it)
      const way = wayPast(world, f, g, power, t.pos, t.what === 'road' ? RAID.wayR : RAID.areaM);
      if (!way || wayM(c, way) > RAID.wayMaxM) continue;
      const v = t.worth / (1 + wayM(c, way) / RAID.farM);
      if (!best || v > best.v) best = { t, way, v };
    }
    if (!best) return null;
    const { t, way } = best;
    const r = t.road;
    const h = RAID.roadM / 2;
    const from = way[Math.max(0, way.length - 2)];
    return { id: mem.seq++, what: t.what, target: t.target, way, turn: 0, ...(t.what === 'gun' ? gunOf(world.units.get(t.target)) : {}), ...(r ? { fed: r.fed, front: r.front, facing: r.facing, area: { a: { x: r.pos.x - r.dir.x * h, z: r.pos.z - r.dir.z * h }, b: { x: r.pos.x + r.dir.x * h, z: r.pos.z + r.dir.z * h }, depthM: RAID.areaM } } : { facing: Math.atan2(t.pos.z - from.z, t.pos.x - from.x), area: place(t.pos) }) };
  };
  const seen = targets(world, f, mem, weight, beyond);
  // (the raiders are a group: they go for a place, or for as many men as they are)
  const road = (): Raid | null => (weight.convoy > 0 ? tryAll(roads(world, f, mean, line, beyond).filter((r) => r.feeds + r.trucks >= 1).map((r) => ({ what: 'road', target: r.of, pos: r.pos, worth: r.feeds + r.trucks, road: r }))) : null);
  const guns = (): Raid | null => tryAll(seen.filter((t) => t.what === 'gun' || t.what === 'dump'));
  return (m.last?.what === 'road' ? guns() ?? road() : road() ?? guns()) ?? tryAll(seen.filter((t) => t.what !== 'gun' && t.what !== 'dump'));
}

/** What the raiders do now, for the group list: `way` (to a target), a target's sort (they are on it), `siege`, `home` (on the way), `refit`, `wait`. Null: no raiders, or the player leads them. */
export function raidersDo(world: World, g: BattleGroup): RaidWhat | 'way' | 'siege' | 'home' | 'refit' | 'wait' | null {
  const f = world.factions[g.owner];
  const m = f?.forcePlan?.raids?.by[g.id];
  if (g.kind !== 'raiders' || g.task?.byPlayer || !m) return null;
  if (m.now) return dist(g.centre, near(g.centre, m.now.area)) <= RAID.guardR ? m.now.what : 'way';
  if (f.besieged) return 'siege';
  if (m.home && dist(g.centre, m.home.at) > RAID.guardR) return 'home';
  return m.refit ? 'refit' : 'wait';
}

/** Our roads on which a raid is known: a truck hit there, or enemies reported behind our line near a truck's way. */
function escortsOf(world: World, f: Faction, m: RaidMemory, line: readonly Stretch[]): EscortOffer[] {
  /** (At the line it is the fight there, not a raid.) */
  const behind = (p: V2): boolean => line.every((s) => offLine(p, s.area) >= RAID.rearM);
  const trucks: Unit[] = [];
  for (const u of world.unitsOf(f.id)) if (u.hp > 0 && isSupplyTruck(u.def)) trucks.push(u);
  const calls: { pos: V2; road: V2; foes: readonly number[] }[] = [];
  /** The point of the trucks' ways nearest to `p`, and the direction of the road there. */
  const way = (p: V2, only?: number): { at: V2; dir: V2; d: number } | null => {
    let best: { at: V2; dir: V2; d: number } | null = null;
    for (const t of trucks) {
      if (only !== undefined && t.id !== only) continue;
      const pts = [t.pos, ...t.path.slice(t.pathIdx)];
      for (let i = 0; i < Math.max(1, pts.length - 1); i++) {
        const b = pts[i + 1] ?? pts[i];
        const at = near(p, { a: pts[i], b, depthM: 0 });
        const d = dist(at, p);
        if (!best || d < best.d - 1e-6) { const len = dist(pts[i], b); best = { at, d, dir: len < 1 ? { x: 1, z: 0 } : { x: (b.x - pts[i].x) / len, z: (b.z - pts[i].z) / len } }; }
      }
    }
    return best;
  };
  // (a truck that is dead looks no more: who was seen there is remembered as long as every enemy is)
  const justSeen = (id: number): boolean => { const s = world.lastSeen[f.id].get(id); return !!s && world.tick - s.tick <= world.data.rules.information.enemy_memory_seconds * world.tickHz; };
  /** The raiders at a truck that was hit: the armed enemies known near it. */
  const foesAt = (p: V2): number[] => {
    const ids: number[] = [];
    for (const e of world.aliveUnits) if (e.hp > 0 && e.primary && world.isHostile(f.id, e.owner) && dist(e.pos, p) <= RAID.foeM && (world.knows(f.id, e) || justSeen(e.id))) ids.push(e.id);
    return ids;
  };
  const hit = new Set(f.trucksUnderFire.filter((h) => world.time - h.at <= 1).map((h) => h.id)); // (since the last look)
  for (const id of hit) {
    const t = world.unitAlive(id);
    const w = t ? way(t.pos, t.id) : null;
    if (t && w && behind(t.pos)) calls.push({ pos: { x: t.pos.x, z: t.pos.z }, road: w.dir, foes: foesAt(t.pos) });
  }
  // (killed at once: where it was hit is where the road is raided)
  for (const h of f.trucksUnderFire) {
    if (!h.pos || world.time - h.at > 1 || world.unitAlive(h.id) || !behind(h.pos)) continue;
    const w = way(h.pos);
    const c = world.hqPos(f.id);
    const d = Math.max(1, dist(c, h.pos));
    calls.push({ pos: h.pos, road: w && w.d <= RAID.onRoadM ? w.dir : { x: (h.pos.x - c.x) / d, z: (h.pos.z - c.z) / d }, foes: foesAt(h.pos) });
  }
  for (const r of infiltrationReports(f)) {
    const w = r.noted ? way(r.pos) : null;
    if (w && w.d <= RAID.onRoadM && behind(w.at)) calls.push({ pos: { ...w.at }, road: w.dir, foes: r.ids });
  }
  const seenAt = (k: { pos: V2; foes: readonly number[] }): Record<number, V2> => Object.fromEntries(k.foes.map((id) => { const p = world.unitAlive(id)?.pos ?? k.pos; return [id, { x: p.x, z: p.z }]; }));
  const ground = (a: Area): Area => ({ ...a, depthM: RAID.roadM });
  const c = world.hqPos(f.id);
  for (const k of calls) {
    const old = m.escorts.find((e) => inArea(k.pos, ground(e.area)));
    // (the battle report: a road of ours is raided, once, as soon as somebody of ours has seen by whom)
    if (k.foes.length > 0 && !(old && Object.keys(old.foes).length > 0)) world.note(f.id, 'log.roadRaided', { x: Math.round(k.pos.x), z: Math.round(k.pos.z) }, 'warn');
    if (old) { Object.assign(old.foes, seenAt(k)); continue; }
    const half = RAID.roadM / 2;
    // (toward the raider; not known, away from home)
    const foe = k.foes.length > 0 ? world.unitAlive(k.foes[0])?.pos : undefined;
    const to = foe && dist(foe, k.pos) > 1 ? foe : { x: 2 * k.pos.x - c.x, z: 2 * k.pos.z - c.z };
    m.escorts.push({ id: m.seq++, foes: seenAt(k), on: {}, area: { a: { x: k.pos.x - k.road.x * half, z: k.pos.z - k.road.z * half }, b: { x: k.pos.x + k.road.x * half, z: k.pos.z + k.road.z * half }, depthM: 150 }, facing: Math.atan2(to.z - k.pos.z, to.x - k.pos.x) });
  }
  m.escorts = m.escorts.filter((e) => {
    // a truck has gone through: it was on the stretch, is off it, and was not hit there
    let through = false;
    for (const t of trucks) {
      if (inArea(t.pos, e.area)) e.on[t.id] = !!e.on[t.id] || hit.has(t.id);
      else if (t.id in e.on) { if (!e.on[t.id] && !hit.has(t.id)) through = true; delete e.on[t.id]; }
    }
    for (const id of Object.keys(e.on)) if (!world.unitAlive(Number(id))) delete e.on[Number(id)];
    const named = Object.keys(e.foes).length > 0;
    let left = 0;
    for (const id of Object.keys(e.foes).map(Number)) {
      const u = world.unitAlive(id);
      const at = e.foes[id];
      if (u && world.knows(f.id, u)) { if (dist(near(u.pos, e.area), u.pos) <= RAID.foeM) { e.foes[id] = { x: u.pos.x, z: u.pos.z }; left++; } else delete e.foes[id]; }
      else if (u && !wouldSee(world, f.id, u, at)) left++; // (out of sight he may still be there)
      else delete e.foes[id];
    }
    const gone = named && left === 0;
    const c0 = { x: (e.area.a.x + e.area.b.x) / 2, z: (e.area.a.z + e.area.b.z) / 2 };
    const w = named ? null : way(c0);
    const quiet = !named && !(w && w.d <= RAID.onRoadM) && pointSeen(world, f.id, c0) && foesAt(c0).length === 0;
    return !through && !gone && !quiet && behind(c0);
  });
  return m.escorts.map(({ foes: _f, on: _o, ...e }) => e);
}

/**
 * Where the escorts of side `owner` are to look: the last place of a raider who is out of sight, as long as that place is
 * not looked into (he would not be seen there now: a wood hides him from afar). The escorting group sends one squad there (groupExec, detachments to places); what it sees is the event.
 */
export function escortLooks(world: World, owner: number): { pos: V2; area: Area }[] {
  const out: { pos: V2; area: Area }[] = [];
  for (const e of world.factions[owner]?.forcePlan?.raids?.escorts ?? []) for (const id of Object.keys(e.foes).map(Number)) {
    const u = world.unitAlive(id);
    if (u && !world.knows(owner, u) && !wouldSee(world, owner, u, e.foes[id])) out.push({ pos: e.foes[id], area: e.area });
  }
  return out;
}
/** Is the ground `a` the stretch of that escort? */
export const escortGround = sameSpot;

/** Is there still something for the raid of side `owner` on `area` to do there? (The executor asks before it turns for home.) */
export function raidUnfinished(world: World, owner: number, area: Area): boolean {
  const f = world.factions[owner];
  const o = Object.values(f?.forcePlan?.raids?.by ?? {}).find((x) => x.now && sameSpot(x.now.area, area))?.now;
  return !!o && o.what !== 'gun' && targetAt(world, f, o.what, o.target, o.area.a, o.fed, o.front) !== null;
}

/** Once a second (command6.ts): what the raiders do at a building or a track. Up to `hands` squads work at the rates of the rules. */
export function stepRaids(world: World, f: Faction, groups: readonly BattleGroup[]): void {
  for (const x of Object.values(f.forcePlan?.raids?.by ?? {})) if (x.now) stepRaid(world, f, groups, x.now);
}
function stepRaid(world: World, f: Faction, groups: readonly BattleGroup[], o: Raid): void {
  if (o.what === 'road' || o.what === 'gun' || o.what === 'dump' || targetAt(world, f, o.what, o.target, o.area.a) === null) return;
  const g = groups.find((x) => onRaid(x, o));
  const there = (g?.members ?? []).map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u && !u.routing && !u.fixed && u.primary !== null && dist(u.pos, o.area.a) <= RAID.workM);
  if (there.length === 0) { delete o.cut; return; }
  if (o.what === 'rail') {
    o.cut = (o.cut ?? 0) + 1;
    const l = world.transport!.lines[o.target];
    if (o.cut >= RAID.cutS) cutLine(world, l, pathS(l.pts, l.cum, o.area.a), 'log.railCutRaid');
    return;
  }
  const r = econRules(world)?.demolish_hp_per_second;
  if (!r) return;
  const dmg = there.map((u) => (u.def.arm === 'engineer' ? r.engineer : u.def.kind === 'vehicle' ? r.vehicle : r.infantry) * (u.hp / u.def.maxHp)).sort((a, b) => b - a).slice(0, RAID.hands).reduce((a, b) => a + b, 0);
  damageEcon(world, world.econ.find((b) => b.id === o.target)!, dmg);
}
