import { groupOf, groupsOf } from './groups/battleGroups';
import { COMMAND6_AB, type BattleGroup } from './groups/contracts';
import { enemyDistance } from './frontai';
import { frontById } from './frontref';
import { logisticsRules, nearestStock } from './settlements';
import { cellOf, readCell, supplyField, type SupplyField } from './supplyField';
import { takeGiven } from './supplyDumps';
import { feedRouteIn, truckSpeed, type NetRoute } from './supplyNet';
import { SUPPLY_AB, SUPPLY_FEED, SUPPLY_NET } from './supplyTable';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

/**
 * 6.0 stage D, step 2: FEEDING BY MISSION (docs/SUPPLY_DESIGN.md 5.4 "the supply point belongs to the mission";
 * docs/AI_DESIGN.md axiom 9). Before, convoy need was keyed by Front, needy units more than 600 m from the home
 * front's line were dropped, and the supply point stood on the straight line capital -> Front.front: a party or an
 * arm 1,300 m ahead of its home front was fed as that front, which is not at all.
 *
 * A MISSION here is a body of units that is fed as one:
 *   front      the units of a front that no mission below has taken (key `<frontId>`)
 *   sectors    a group of SUPPLY_FEED.sectorGroup neighbouring sectors of a front (`<frontId>s<group>`)
 *   party      the force of an axis task: an arm of an operation, a counter-stroke, the player's arrow (`p<taskId>`)
 *   reserve    an operational reserve (`r<taskId>`)
 *   6.0 with COMMAND6_AB.on: ONE key, the battle group or the groups one point reaches (`g<groupId>`): see groupMissions below
 * read from the unit's intent (unitIntent.ts: owner and mission id), so no planner is asked. A body smaller than
 * SUPPLY_FEED.minUnits is fed with its home front. Per mission, once a second: outstanding need, units in the field,
 * where they are, what they used (the consumption term of the dispatch cap), and its SUPPLY POINT: walked back from
 * the mission's middle along its FEED ROUTE (supplyNet: nearest stocked source -> the mission, over the truck grid,
 * round ground the enemy denies) to SUPPLY_FEED.standoffM behind its rear units, off ground under fire. The point is
 * sticky (it moves when the walked point is `moveM` away). A party's point moves in steps of dumpEveryM / 2 and
 * leaves a forward DUMP behind at each stand (convoy.ts keeps their stock).
 */

export type MissionKind = 'front' | 'sectors' | 'party' | 'reserve' | 'battery';
/** A gun of a battery: its own consumer class (SUPPLY_AB.batteries). */
export const isBatteryGun = (u: Unit): boolean => u.def.id === 'mortar' || u.def.id === 'howitzer';
/** The mission's trucks unload a dump at its point (a party's, a battery's). */
export const laysDump = (m: { readonly kind: MissionKind }): boolean => SUPPLY_AB.dumps && (m.kind === 'party' || m.kind === 'battery');

export interface Mission {
  readonly key: string;
  readonly kind: MissionKind;
  /** The home front (trucks out for the mission carry its id). */
  readonly frontId: number;
  /** Outstanding need (cargo units, upkeep included), units in the field, their middle, the middle of the needy ones. */
  need: number;
  count: number;
  mid: V2;
  needy: V2 | null;
  /** 6.0 battle groups: what its units hold when all are full (cargo): the reserve standing at it is never more (convoy.pickMission). */
  capacity?: number;
  /** 6.0 battle groups: the level (0..3) of the most urgent task among the mission's groups; absent: none has a task, or the old structure. */
  level?: number;
  /** Half the width of the body across the way home (m). */
  halfWidthM: number;
  /** Cargo a second it used lately (mean over SUPPLY_FEED.useWindowS). */
  useRate: number;
  /** Cargo a second it was handed lately (same window), and its units' mean ammunition (share of a load). */
  givenRate: number;
  meanAmmo: number;
  /** Where it is going (the middle of its units' goals; null: it stands). */
  goal: V2 | null;
  /** Its supply point and the way the feed route runs there (unit vector toward the mission); the truck route's length, metres under fire and whether there is one. */
  point: V2;
  dir: V2;
  routeM: number;
  fireM: number;
  fed: boolean;
  /** The source the route starts from (a place id; '' when none). */
  railhead: string;
  /** The feed route's points from the source to the supply point (the overlay draws it). */
  route: readonly V2[];
  /** The trace of the mission's ground: 0 open, 1 interdicted, 2 cut. */
  trace: 0 | 1 | 2;
}

interface Kept { givenRate: number; useRate: number; point: V2 | null; dir: V2; seenAt: number; lastAmmo: number; lastAt: number; stands: V2[] }
interface Cache { tick: number; byFaction: Map<string, Mission>[]; kept: Map<string, Kept>[]; unitKey: WeakMap<Unit, string>; lastAmmo: WeakMap<Unit, number> }
const caches = new WeakMap<World, Cache>();

/** The mission key of `u` before small bodies are folded into their front. */
function rawKey(u: Unit, sectorGroup: Map<number, number> | undefined): { key: string; kind: MissionKind } {
  const it = u.intent;
  if (it) {
    if (it.owner === 'axis' || it.owner === 'counter' || (it.owner as string) === 'arrow') return { key: `p${it.missionId}`, kind: 'party' };
    if (it.owner === 'reserve') return { key: `r${it.missionId}`, kind: 'reserve' };
  }
  // a detachment with a task of its own (a raid, an infiltration, a rear guard, a screen, a siege or manoeuvre party; a spearhead)
  if (u.opRole !== 'line' && u.opRole !== 'garrison' && u.opRole !== 'occupy' && u.taskId !== undefined) return { key: `d${u.taskId}`, kind: 'party' };
  if (u.spearhead) return { key: `x${u.frontId}:${u.spearhead}`, kind: 'party' };
  if (SUPPLY_AB.batteries && isBatteryGun(u)) return { key: `${u.frontId}g`, kind: 'battery' };
  if (sectorGroup && u.taskId !== undefined && u.opRole === 'line') {
    const g = sectorGroup.get(u.taskId);
    if (g !== undefined) return { key: `${u.frontId}s${g}`, kind: 'sectors' };
  }
  return { key: `${u.frontId}`, kind: 'front' };
}

/** 6.0 battle groups: the tasks under which a group moves forward (its supply point leads it and leaves dumps behind). */
const GROUP_ADVANCES: readonly string[] = ['attack', 'exploit', 'breakout'];

/**
 * 6.0 SUPPLY BY BATTLE GROUP (COMMAND6_AB.on; docs/ARCHITECTURE_6.md): the supply mission is the battle group, or
 * the groups ONE supply point reaches: groups fed the same way (below) whose middles stand within SUPPLY_FEED.carryM
 * of the first of them (the lowest group id, the `lead`) are one mission, key `g<lead id>`. (One mission per group
 * sent two trucks to every group of 11 massed on 500 m: 40 of 40 trucks out standing full beside each other, 73 % of
 * the units fed against 99 %: lab supply-sustained-mixed.) It takes the place of the front / sectors / party /
 * reserve / battery keys read from the old command's marks. An artillery group is fed as a battery; a group with a
 * task that takes it forward as a party (point ahead of need toward its task area, dumps behind; only groups of the
 * same operation join); every other group as a standing body. No group is folded into a front.
 */
interface GroupMission { key: string; kind: MissionKind; group: BattleGroup; level: number }
function groupMissions(world: World, f: Faction): Map<number, GroupMission> {
  const out = new Map<number, GroupMission>();
  const leads: (GroupMission & { op: number | undefined })[] = [];
  for (const g of [...groupsOf(world, f.id)].sort((p, q) => p.id - q.id)) {
    if (g.members.length === 0) continue;
    const party = !!g.task && GROUP_ADVANCES.includes(g.task.kind);
    const kind: MissionKind = g.kind === 'artillery' ? 'battery' : party ? 'party' : 'sectors';
    const op = party ? g.task?.opId : undefined;
    let lead = leads.find((l) => l.kind === kind && l.op === op && dist(l.group.centre, g.centre) <= SUPPLY_FEED.carryM);
    if (!lead) { lead = { key: `g${g.id}`, kind, op, group: g, level: -1 }; leads.push(lead); }
    // (the mission's level is that of the most urgent task among its groups, not its lead's)
    lead.level = Math.max(lead.level, g.task?.level ?? -1);
    out.set(g.id, lead);
  }
  return out;
}

/** Sector task id -> group number along the front that holds it. */
function sectorGroups(f: Faction): Map<number, number> | undefined {
  const list = f.command.sectors?.list;
  if (!list || list.length === 0) return undefined;
  const out = new Map<number, number>();
  const byFront = new Map<number, { taskId: number; ord: number }[]>();
  for (const s of list) {
    if (s.frontId === null) continue;
    const l = byFront.get(s.frontId);
    if (l) l.push(s);
    else byFront.set(s.frontId, [s]);
  }
  for (const l of byFront.values()) {
    l.sort((a, b) => a.ord - b.ord);
    l.forEach((s, i) => out.set(s.taskId, Math.floor(i / SUPPLY_FEED.sectorGroup)));
  }
  return out;
}

/** Walk back from the end of `route` to the supply point (see the file comment). */
function walkBack(fd: SupplyField, route: NetRoute, mid: V2, behindM: number): { point: V2; dir: V2; atM: number } {
  const path = route.path;
  const g = fd.grid;
  let i = path.length - 1;
  let walked = 0;
  let point = path[i];
  // back along the route until `behindM` from the middle, then on while the ground is under fire or denied
  while (i > 0) {
    const a = path[i];
    const b = path[i - 1];
    const seg = dist(a, b);
    const far = dist(b, mid);
    const k = cellOf(g, b);
    const hot = fd.deny[k] !== 0;
    if (far >= behindM && !hot) {
      // the point on this segment at `behindM` from the middle (or its far end when it starts beyond)
      const near = dist(a, mid);
      const t = near >= behindM || seg < 1 ? 0 : Math.min(1, (behindM - near) / Math.max(1, far - near));
      const hotA = fd.deny[cellOf(g, a)] !== 0;
      point = hotA ? b : { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
      walked += seg * (hotA ? 1 : t);
      break;
    }
    walked += seg;
    point = b;
    i--;
    if (far > SUPPLY_FEED.backMaxM && !hot) break;
  }
  const j = Math.max(1, Math.min(path.length - 1, i));
  const d = dist(path[j - 1], path[j]);
  const dir = d > 1 ? { x: (path[j].x - path[j - 1].x) / d, z: (path[j].z - path[j - 1].z) / d } : { x: 1, z: 0 };
  return { point, dir, atM: Math.max(0, route.lengthM - walked) };
}

/** A threat the defence has on record (defence.ts ThreatRecord) with its lead within the quiet radius of `p`: the trucks stand back. */
function threatNear(f: Faction, p: V2): boolean {
  const ts = f.command.defence?.threats;
  if (!ts) return false;
  for (const t of ts) if (t.leadPos && dist(t.leadPos, p) <= SUPPLY_FEED.quietEnemyM) return true;
  return false;
}

function build(world: World, c: Cache): void {
  const below = logisticsRules(world).truck_meet_below ?? 0;
  const cityR = world.data.rules.supply.city_local_radius_m;
  const groups = world.factions.map((f) => (f.alive ? sectorGroups(f) : undefined));
  interface Acc { key: string; kind: MissionKind; frontId: number; units: Unit[]; group?: BattleGroup; lead?: GroupMission }
  const six = COMMAND6_AB.on;
  const loose: Unit[] = [];
  const byGroup: (ReturnType<typeof groupMissions> | undefined)[] = [];
  const acc = world.factions.map(() => new Map<string, Acc>());
  for (const u of world.aliveUnits) {
    if (u.hp <= 0 || u.fixed || isSupplyTruck(u.def)) continue;
    const fac = world.factions[u.owner];
    if (!fac || !fac.alive) continue;
    if (dist(u.pos, world.hqPos(u.owner)) < cityR) continue;
    // Units already standing at an own settlement stock draw from that stock, not from front convoys.
    if (nearestStock(world, u.owner, u.pos, 1, 240) !== null) continue;
    const m = acc[u.owner];
    const ug = six ? groupOf(world, u) : null;
    const gk = ug ? (byGroup[u.owner] ??= groupMissions(world, fac)).get(ug.id) ?? null : null;
    // (6.0: a unit of no group, a commander, a recon car in transit: fed with the group nearest to it, below)
    if (six && !gk) { loose.push(u); continue; }
    const rk = gk ?? rawKey(u, groups[u.owner]);
    const a = m.get(rk.key);
    if (a) a.units.push(u);
    else m.set(rk.key, { key: rk.key, kind: rk.kind, frontId: six ? -1 : u.frontId, units: [u], group: gk?.group, lead: gk ?? undefined }); // (a mission of groups belongs to no front)
  }
  for (const u of loose) {
    let best: Acc | null = null;
    let near = Infinity;
    for (const a of acc[u.owner].values()) { const d = a.group ? dist(a.group.centre, u.pos) : Infinity; if (d < near) { near = d; best = a; } }
    if (best) best.units.push(u);
  }
  const now = world.time;
  c.byFaction = world.factions.map(() => new Map<string, Mission>());
  for (const fac of world.factions) {
    if (!fac.alive) continue;
    const m = acc[fac.id];
    // small bodies are fed with their home front
    for (const a of six ? [] : [...m.values()]) {
      if (a.kind === 'front' || a.units.length >= (a.kind === 'battery' ? SUPPLY_FEED.batteryMinUnits : SUPPLY_FEED.minUnits)) continue;
      m.delete(a.key);
      for (const u of a.units) {
        const key = `${u.frontId}`;
        const h = m.get(key);
        if (h) h.units.push(u);
        else m.set(key, { key, kind: 'front', frontId: u.frontId, units: [u] });
      }
    }
    const fd = supplyField(world, fac.id);
    const home = world.hqPos(fac.id);
    const kept = c.kept[fac.id];
    for (const a of m.values()) {
      let need = 0;
      let x = 0;
      let z = 0;
      let used = 0;
      let given = 0;
      let ammo = 0;
      let gx = 0;
      let gz = 0;
      let gn = 0;
      for (const u of a.units) {
        need += (1 - u.ammo) * u.def.supplyDemand + 0.05 * u.def.supplyDemand; // upkeep so idle groups get visits
        x += u.pos.x;
        z += u.pos.z;
        // what it used = the fall of its ammunition + what it was handed meanwhile
        const last = c.lastAmmo.get(u);
        const got = takeGiven(u);
        if (last !== undefined) used += Math.max(0, (last - u.ammo) * u.def.supplyDemand + got);
        given += got;
        ammo += u.ammo;
        if (u.intent && dist(u.intent.goal, u.pos) > 60) { gx += u.intent.goal.x; gz += u.intent.goal.z; gn++; }
        c.lastAmmo.set(u, u.ammo);
        c.unitKey.set(u, a.key);
      }
      const n = a.units.length;
      // A front's middle is its line (Front.front), as before; every other mission's is the middle of its units.
      const s = !six && a.kind === 'front' ? frontById(fac, a.frontId) : undefined;
      const centre = { x: x / n, z: z / n };
      const mid: V2 = s ? { x: s.front.x, z: s.front.z } : centre;
      let nx = 0;
      let nz = 0;
      let nn = 0;
      let rear = 0;
      let half = 0;
      const toHome = dist(mid, home);
      for (const u of a.units) {
        if (toHome > 1) half = Math.max(half, Math.abs((u.pos.x - mid.x) * (mid.z - home.z) - (u.pos.z - mid.z) * (mid.x - home.x)) / toHome);
        if (below > 0 && u.primary && (u.rearming || u.ammo < below) && dist(u.pos, mid) <= SUPPLY_FEED.needyNearM) { nx += u.pos.x; nz += u.pos.z; nn++; }
        // how far behind the middle the body reaches (toward home)
        if (toHome > 1) rear = Math.max(rear, ((mid.x - u.pos.x) * (mid.x - home.x) + (mid.z - u.pos.z) * (mid.z - home.z)) / toHome);
      }
      let k = kept.get(a.key);
      if (!k) kept.set(a.key, (k = { givenRate: 0, useRate: 0, point: null, dir: { x: 1, z: 0 }, seenAt: now, lastAmmo: 0, lastAt: now, stands: [] }));
      const dt = Math.max(1e-3, Math.min(5, now - k.lastAt));
      k.useRate += (used / dt - k.useRate) * Math.min(1, dt / SUPPLY_FEED.useWindowS);
      k.givenRate += (given / dt - k.givenRate) * Math.min(1, dt / SUPPLY_FEED.useWindowS);
      // (6.0: where a group is going is the middle of its task area, not its units' old goals)
      const ta = a.group?.task?.area;
      const tm = ta ? { x: (ta.a.x + ta.b.x) / 2, z: (ta.a.z + ta.b.z) / 2 } : null;
      const goal: V2 | null = a.kind !== 'party' ? null : a.group ? (tm && dist(tm, centre) > 60 ? tm : null) : gn * 2 >= n ? { x: gx / gn, z: gz / gn } : null;
      k.lastAt = now;
      k.seenAt = now;
      const needy = nn > 0 ? { x: nx / nn, z: nz / nn } : null;
      // A moving party's point is laid AHEAD of need: toward where it is going (its units' goals: the phase line the
      // operation gave them), `leadM` at most, so the trucks drive to where it will stand, not to where it was.
      let fedAt = mid;
      if (goal && SUPPLY_AB.leadDump) {
        const gd = dist(goal, centre);
        const step = Math.min(SUPPLY_FEED.leadM, gd - SUPPLY_FEED.leadKeepM);
        if (step > 0) fedAt = { x: centre.x + ((goal.x - centre.x) / gd) * step, z: centre.z + ((goal.z - centre.z) / gd) * step };
      }
      let point: V2 = fedAt;
      let dir: V2 = toHome > 1 ? { x: (mid.x - home.x) / toHome, z: (mid.z - home.z) / toHome } : { x: 1, z: 0 };
      let routeM = toHome;
      let fireM = 0;
      let fed = true;
      let railhead = '';
      let route: readonly V2[] = [];
      let trace: 0 | 1 | 2 = 0;
      if (fd) {
        const r = feedRouteIn(fd, fedAt);
        const rc = readCell(fd, centre);
        trace = rc < 0 ? 2 : (fd.trace[rc] as 0 | 1 | 2);
        fed = r.ok;
        if (r.ok) {
          // (with no enemy known near, the trucks stand among the units: within hand-over reach of them. 6.0: a standing
          // body of battle groups has its point behind its MIDDLE like a front, not behind its rearmost units: a deep
          // body's point 110 m and more behind its middle handed nothing to units above carryBelow, lab supply-two-fronts;
          // the ground the enemy holds under fire and safeM keep it back all the same)
          // (and a party of groups that has ARRIVED, no goal ahead any more, is such a standing body: its point behind its
          // rearmost units left the squads at the far edge of its objective 240 to 320 m from the dump, beyond the carriers
          // and beyond the squads' own search for a truck: 8 % of the party at 0 %, lab supply-arm-advance)
          const quiet = enemyDistance(world, fac.id, fedAt) > SUPPLY_FEED.quietEnemyM && enemyDistance(world, fac.id, centre) > SUPPLY_FEED.quietEnemyM && !threatNear(fac, centre);
          const behind = a.kind === 'battery' ? SUPPLY_FEED.batteryStandoffM
            : Math.min(SUPPLY_FEED.backMaxM, (a.kind === 'front' || (a.group && (a.kind === 'sectors' || (a.kind === 'party' && !goal))) ? 0 : Math.min(rear, 250)) + (quiet ? SUPPLY_FEED.quietStandoffM : SUPPLY_FEED.standoffM));
          const w = walkBack(fd, r, fedAt, behind);
          point = w.point;
          dir = w.dir;
          routeM = w.atM;
          fireM = r.fireM;
          railhead = r.source?.placeId ?? '';
          // the route up to the supply point
          const cut: V2[] = [];
          for (const p of r.path) { cut.push(p); if (dist(p, w.point) < SUPPLY_NET.stepM) break; }
          route = cut;
        } else {
          // no truck route: the point stays where it last stood (trucks are not sent: convoy.ts)
          point = k.point ?? fedAt;
        }
      }
      // drawn moderately toward the needy units (as before stage D), never onto ground under fire
      if (needy && fed) {
        const nd = dist(needy, point);
        const step = Math.min(SUPPLY_FEED.needyPullM, nd * 0.5);
        if (nd > 1) {
          const q = { x: point.x + ((needy.x - point.x) / nd) * step, z: point.z + ((needy.z - point.z) / nd) * step };
          if (!fd || fd.deny[cellOf(fd.grid, q)] === 0) point = q;
        }
      }
      // sticky: it moves only when the walked point is well away, or the old one has come under fire
      const moveM = laysDump(a) ? SUPPLY_FEED.dumpEveryM / 2 : SUPPLY_FEED.moveM;
      if (k.point && fd) {
        const hot = fd.deny[cellOf(fd.grid, k.point)] !== 0;
        if (!hot && dist(k.point, point) < moveM) { point = k.point; dir = k.dir; }
      }
      if (!k.point || dist(k.point, point) > 1) {
        if (k.point && a.kind === 'party') { k.stands.push(k.point); if (k.stands.length > 8) k.stands.shift(); }
        k.point = { x: point.x, z: point.z };
        k.dir = dir;
      }
      c.byFaction[fac.id].set(a.key, { ...(a.lead && a.lead.level >= 0 ? { level: a.lead.level } : {}), ...(a.lead ? { capacity: a.units.reduce((q, u) => q + u.def.supplyDemand, 0) } : {}), key: a.key, kind: a.kind, frontId: a.frontId, need, count: n, mid, needy, halfWidthM: Math.min(400, half), useRate: k.useRate, givenRate: k.givenRate, meanAmmo: ammo / n, goal, point, dir, routeM, fireM, fed, railhead, route, trace });
    }
    // forget missions that are gone
    for (const [key, k] of kept) if (now - k.seenAt > SUPPLY_FEED.dumpKeepS) kept.delete(key);
  }
}

function cacheOf(world: World): Cache {
  let c = caches.get(world);
  if (!c) caches.set(world, (c = { tick: -1e9, byFaction: [], kept: world.factions.map(() => new Map()), unitKey: new WeakMap(), lastAmmo: new WeakMap() }));
  if (world.tick - c.tick >= world.tickHz || c.byFaction.length === 0) {
    c.tick = world.tick;
    build(world, c);
  }
  return c;
}

/** The missions of `f` that have units in the field, rebuilt at most once a second. */
export function missionsOf(world: World, f: number): ReadonlyMap<string, Mission> {
  return cacheOf(world).byFaction[f] ?? new Map();
}

export const missionOf = (world: World, f: number, key: string): Mission | undefined => missionsOf(world, f).get(key);

/** The mission unit `u` is fed with (undefined: it is not in the field: at a stock, at home, fixed). */
export function missionOfUnit(world: World, u: Unit): Mission | undefined {
  const c = cacheOf(world);
  const key = c.unitKey.get(u);
  return key === undefined ? undefined : c.byFaction[u.owner]?.get(key);
}

/** Where a party's supply point stood before (its forward dumps' places), oldest first. */
export const standsOf = (world: World, f: number, key: string): readonly V2[] => cacheOf(world).kept[f]?.get(key)?.stands ?? [];

/** The trip time of a truck to mission `m` and back (s). */
export function roundTripS(world: World, m: Mission): number {
  return (2 * m.routeM) / truckSpeed(world) + SUPPLY_NET.turnaroundS;
}

/** Cargo the trucks out for `m` may carry beyond its outstanding need: what it will use until a truck sent now is there (the consumption term). */
export function consumptionAhead(world: World, m: Mission): number {
  if (!SUPPLY_AB.consumption) return 0;
  return m.useRate * (SUPPLY_FEED.lookAheadS + m.routeM / truckSpeed(world));
}

/** Tests and labs that move units by hand: the next read rebuilds the missions. */
export function missionsDirty(world: World): void {
  const c = caches.get(world);
  if (c) c.tick = -1e9;
}
