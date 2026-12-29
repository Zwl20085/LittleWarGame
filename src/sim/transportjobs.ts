import { refund, trySpend } from './economy';
import { moveTo, stop } from './movement';
import { freeM, freeP } from './purse';
import { addLine, addStation, pointAlong, railRules, railRoute, stationOwner } from './rail';
import { planTrack, townStation, trackEndOk } from './railPlan';
import { enemyDistance } from './frontai';
import { legNow } from './groups/campaignGoal';
import { armyScale } from './settlements';
import { Ground } from './terrain';
import { transportRules } from './transport';
import { RAILHEAD, type RailStation, type TransportJob, type TransportJobKind } from './transportstate';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { workMul } from './upgradestats';
import { clearDuty, dutyOf, workersOf, type Need } from './engineerDuty';

/**
 * 3.0 engineer transport jobs (V30_SPEC §10): lay a road segment (cheap; ≤ road_job.max_len_m;
 * paints Ground.Road, bridges a short water gap — which is also how a lost crossing is rebuilt —
 * and refreshes navigation), rebuild a cut rail line where it is torn up, or lay new track from a station to a town or
 * to a place in the open (a railhead, from which the next track goes on; railPlan.ts says where it runs). Jobs are started
 * by the player's / AI's HQ (`startRoadJob`, `startRailRepair`, `startRailExtension`); the nearest free engineers go and
 * work along `pts`, more of them faster. The AI side (`thinkTransport`): its own cut lines, settlements cut off from the
 * capital's road net, then towns without a station and a railhead behind the front it attacks on.
 */

export type JobResult = { ok: true; job: TransportJob } | { ok: false; reason: string };

const roadRules = (world: World): NonNullable<ReturnType<typeof transportRules>>['road_job'] | null => transportRules(world.data.rules)?.road_job ?? null;

/** Engineers this far from a job (m) are not sent to it. */
const ASSIGN_RADIUS_M = 2200;
/** An engineer works within this of the job's current work point (m). */
const WORK_RADIUS_M = 16;
/** Two road jobs whose endpoints are this close are the same job (m). */
const ROAD_OVERLAP_M = 30;
/** Unit-executor cadence the work increment assumes (s; behaviour thinks every 0.4 s). */
const THINK_S = 0.4;
/** A job nobody has worked on for this long is dropped (s). */
const STALE_S = 900;
/** Bridge deck width of an engineer road across a water gap (m). */
export const BRIDGE_W = 9;

// ------------------------------------------------------------------ starting jobs

/** Check a road a → b: length, grade, water gaps (each ≤ bridge_max_span_m). Returns the gaps. */
export function roadSegmentOk(world: World, a: V2, b: V2): { ok: true; gaps: [V2, V2][] } | { ok: false; reason: string } {
  const r = roadRules(world);
  if (!r) return { ok: false, reason: 'DISABLED' };
  const t = world.terrain;
  const L = dist(a, b);
  if (L < 20 || L > r.max_len_m) return { ok: false, reason: 'LENGTH' };
  if (!t.inBounds(a.x, a.z) || !t.inBounds(b.x, b.z)) return { ok: false, reason: 'OUT_OF_BOUNDS' };
  const gaps: [V2, V2][] = [];
  const n = Math.ceil(L / 4);
  let wet: V2 | null = null;
  for (let k = 0; k <= n; k++) {
    const p = { x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n };
    const g = t.groundAt(p.x, p.z);
    const water = g === Ground.Water || g === Ground.Ford;
    if (water && !wet) wet = p;
    if (!water && wet) {
      if (dist(wet, p) > r.bridge_max_span_m) return { ok: false, reason: 'WATER' };
      if (t.groundAt(wet.x, wet.z) === Ground.Water || dist(wet, p) > 8) gaps.push([wet, p]);
      wet = null;
    }
    if (!water && !wet && g !== Ground.Road && t.slopeAt(p.x, p.z) > r.max_slope_deg) return { ok: false, reason: 'SLOPE' };
  }
  if (wet) return { ok: false, reason: 'WATER' };
  return { ok: true, gaps };
}

interface JobCost { readonly p: number; readonly m: number }

function newJob(world: World, owner: number, kind: TransportJobKind, way: readonly V2[], workSeconds: number, cost: JobCost, lineId = -1, fromStation = -1, toPlace = -1, payM = 0): TransportJob {
  const st = world.transport!;
  const cum = [0];
  for (let k = 1; k < way.length; k++) cum.push(cum[k - 1] + dist(way[k - 1], way[k]));
  const job: TransportJob = {
    id: st.nextId++, owner, kind, pts: way.map((p) => ({ ...p })), cum, lineId, fromStation, toPlace, workSeconds, progress: 0, workedAt: world.time, worker: -1, startedAt: world.time,
    costP: cost.p, costM: cost.m, payM,
  };
  st.jobs.push(job);
  return job;
}

function pay(world: World, f: number, p: number, m: number): boolean {
  const fac = world.factions[f];
  return freeM(fac) >= m && freeP(fac) >= p && trySpend(fac, p, m).ok;
}

/** Engineers lay a road a → b (cost and time by length, rules transport.road_job). */
export function startRoadJob(world: World, f: number, a: V2, b: V2): JobResult {
  const r = roadRules(world);
  if (!r || !world.transport) return { ok: false, reason: 'DISABLED' };
  const chk = roadSegmentOk(world, a, b);
  if (!chk.ok) return chk;
  // An overlapping road job (an endpoint within ROAD_OVERLAP_M of one of its endpoints) is already in flight.
  const near = (p: V2, q: V2): boolean => dist(p, q) <= ROAD_OVERLAP_M;
  if (world.transport.jobs.some((j) => j.kind === 'road' && [a, b].some((p) => near(p, j.pts[0]) || near(p, j.pts[j.pts.length - 1])))) return { ok: false, reason: 'BUSY' };
  const L = dist(a, b);
  const m = (r.cost_m_k_per_100m * armyScale(world) * L) / 100;
  if (!pay(world, f, 0, m)) return { ok: false, reason: 'NO_BUDGET' };
  world.note(f, 'log.roadJob', {}, 'info');
  return { ok: true, job: newJob(world, f, 'road', [a, b], (r.seconds_per_100m * L) / 100, { p: 0, m }) };
}

/** Engineers rebuild a cut rail line the faction holds at both ends. */
export function startRailRepair(world: World, f: number, lineId: number): JobResult {
  const r = railRules(world);
  const st = world.transport;
  const line = st?.lines[lineId];
  if (!r || !st) return { ok: false, reason: 'DISABLED' };
  if (!line) return { ok: false, reason: 'NO_SUCH' };
  if (!line.cut) return { ok: false, reason: 'NOT_CUT' };
  if (stationOwner(world, st.stations[line.a]) !== f || stationOwner(world, st.stations[line.b]) !== f) return { ok: false, reason: 'NOT_HELD' };
  if (st.jobs.some((j) => j.kind === 'rail' && j.lineId === lineId)) return { ok: false, reason: 'BUSY' };
  const k = armyScale(world);
  const cost = { p: r.repair.cost_p_k * k, m: r.repair.cost_m_k * k };
  if (!pay(world, f, cost.p, cost.m)) return { ok: false, reason: 'NO_BUDGET' };
  world.note(f, 'log.railJob', {}, 'info');
  return { ok: true, job: newJob(world, f, 'rail', [pointAlong(line.pts, line.cum, line.cutS)], r.repair.work_seconds, cost, lineId) };
}

/** Engineers lay track from an own station to an own town or city (`to`: its objective index), or to a place in the open: a railhead. */
export function startRailExtension(world: World, f: number, stationId: number, to: number | V2): JobResult {
  const r = railRules(world);
  const st = world.transport;
  const s = st?.stations[stationId];
  if (!r || !st) return { ok: false, reason: 'DISABLED' };
  if (!s) return { ok: false, reason: 'NO_SUCH' };
  if (stationOwner(world, s) !== f) return { ok: false, reason: 'NOT_HELD' };
  // One new track per goal and per station at a time.
  if (st.jobs.some((j) => j.kind === 'rail' && j.lineId < 0 && j.fromStation === stationId)) return { ok: false, reason: 'BUSY' };
  let end: V2 | null = null;
  let place = RAILHEAD;
  if (typeof to === 'number') {
    const o = world.objectives[to];
    if (!o) return { ok: false, reason: 'NO_SUCH' };
    if (o.kind !== 'town' && o.kind !== 'city') return { ok: false, reason: 'BAD_TARGET' };
    if (o.owner !== f) return { ok: false, reason: 'NOT_HELD' };
    if (st.stations.some((x) => x.placeIdx === to)) return { ok: false, reason: 'HAS_STATION' };
    if (st.jobs.some((j) => j.kind === 'rail' && j.lineId < 0 && j.toPlace === to)) return { ok: false, reason: 'BUSY' };
    if (dist(s.pos, o.pos) - o.radius > r.extend.max_len_m) return { ok: false, reason: 'LENGTH' };
    end = townStation(world, to, s.pos);
    place = to;
  } else {
    if (!world.terrain.inBounds(to.x, to.z)) return { ok: false, reason: 'OUT_OF_BOUNDS' };
    if (enemyDistance(world, f, to) <= 0) return { ok: false, reason: 'ENEMY_GROUND' };
    if (st.stations.some((x) => dist(x.pos, to) < STATION_APART_M)) return { ok: false, reason: 'HAS_STATION' };
    if (trackEndOk(world, to)) end = to;
  }
  if (!end) return { ok: false, reason: 'SLOPE' };
  const price = (len: number): number => (r.extend.cost_m_k_per_100m * armyScale(world) * len) / 100;
  // (it is no shorter than the straight way: without the stock for that nobody looks for it)
  if (freeM(world.factions[f]) < price(dist(s.pos, end)) * RAIL_BEGIN) return { ok: false, reason: 'NO_BUDGET' };
  const way = planTrack(world, s.pos, end, r.extend.max_len_m);
  if (!way.ok) return { ok: false, reason: way.reason };
  const m = price(way.len);
  if (freeM(world.factions[f]) < m * RAIL_BEGIN) return { ok: false, reason: 'NO_BUDGET' };
  world.note(f, 'log.railJob', {}, 'info');
  return { ok: true, job: newJob(world, f, 'rail', way.pts, (r.extend.seconds_per_100m * way.len) / 100, { p: 0, m: 0 }, -1, stationId, place, m) };
}

/** New track is begun with this share of its price in stock; it is paid for as it is laid. */
const RAIL_BEGIN = 0.1;
/** Two stations stand at least so far apart (m). */
const STATION_APART_M = 250;

// ------------------------------------------------------------------ engineers

/** Work point of a job: its build front, advancing along its way. */
export const jobFront = (j: TransportJob): V2 => pointAlong(j.pts, j.cum, j.progress * j.cum[j.cum.length - 1]);

/**
 * Engineer hook (engineerJobs.engineerDuty): an engineer assigned to a transport job walks to its
 * build front and works (only while not suppressed). True while busy.
 */
export function transportDuty(world: World, u: Unit): boolean {
  const d = dutyOf(u);
  if (d?.kind !== 'road' && d?.kind !== 'rail') return false;
  const job = world.transport?.jobs.find((j) => j.id === d.target);
  if (!job) {
    clearDuty(u);
    return false;
  }
  const at = jobFront(job);
  if (dist(u.pos, at) > WORK_RADIUS_M) moveTo(world, u, at);
  else {
    stop(u);
    if (u.moraleState === 'normal') {
      const step = Math.min(1 - job.progress, (THINK_S * workMul(u)) / Math.max(1, job.workSeconds));
      // (no stock for the next metres: they wait for it)
      if (!job.payM || pay(world, job.owner, 0, job.payM * step)) {
        job.progress = Math.min(1, job.progress + step);
        job.workedAt = world.time;
      }
      if (job.progress >= 1) completeJob(world, job);
    }
  }
  u.status = job.kind === 'road' ? 'status.buildingRoad' : 'status.buildingRail';
  return true;
}

/** Finish a job: paint the road / restore or lay the track. */
export function completeJob(world: World, job: TransportJob): void {
  const st = world.transport!;
  const i = st.jobs.indexOf(job);
  if (i >= 0) st.jobs.splice(i, 1);
  if (job.kind === 'road') {
    const [a, b] = job.pts;
    const chk = roadSegmentOk(world, a, b);
    paintRoad(world, a, b, roadHalfWidth(world));
    if (chk.ok) for (const [p, q] of chk.gaps) world.terrain.addBridge(p, q, BRIDGE_W);
    world.onTerrainChanged?.(a, b);
    st.roads.addSegment(a, b);
    st.builtRoads.push({ a: { ...a }, b: { ...b }, gaps: chk.ok ? chk.gaps : [] });
    st.version++;
    world.note(job.owner, 'log.roadBuilt', {}, 'info');
    return;
  }
  if (job.lineId >= 0) {
    const line = st.lines[job.lineId];
    line.cut = false;
    st.version++;
  } else {
    const s = addStation(st, job.pts[job.pts.length - 1], job.toPlace, job.owner);
    addLine(st, job.fromStation, s.id, job.pts, true);
  }
  world.note(job.owner, 'log.railBuilt', {}, 'info');
}

/** Road half width of engineer roads (m). */
export const roadHalfWidth = (world: World): number => roadRules(world)?.half_width_m ?? 5;

/** Stamp Ground.Road along a → b (half width w), never over water or into houses. */
export function paintRoad(world: World, a: V2, b: V2, w: number): void {
  const t = world.terrain;
  const L = dist(a, b);
  const steps = Math.max(1, Math.ceil(L / 2));
  // A road on a bank cell (water under it, terrain.ts) makes it a deck for the rendered surface.
  let surface = false;
  for (let k = 0; k <= steps; k++) {
    const cx = a.x + ((b.x - a.x) * k) / steps;
    const cz = a.z + ((b.z - a.z) * k) / steps;
    const i0 = Math.max(0, Math.floor((cx - w) / t.cell));
    const i1 = Math.min(t.nx - 1, Math.ceil((cx + w) / t.cell));
    const j0 = Math.max(0, Math.floor((cz - w) / t.cell));
    const j1 = Math.min(t.nz - 1, Math.ceil((cz + w) / t.cell));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const x = i * t.cell;
        const z = j * t.cell;
        if (Math.hypot(x - cx, z - cz) > w) continue;
        const idx = j * t.nx + i;
        const g = t.ground[idx];
        if (g === Ground.Water || g === Ground.Ford || t.buildingH(x, z) > 0) continue;
        if (g !== Ground.Road && !Number.isNaN(t.waterSurface[idx])) surface = true;
        t.ground[idx] = Ground.Road;
      }
    }
  }
  if (surface) t.surfaceRev++;
}

/** Engineers wanted: one on a road, several on a railway (they work side by side, each adds his pace). */
const CREW: Readonly<Record<TransportJobKind, number>> = { road: 1, rail: 4 };
/** (A torn line is mended before a new one is laid: its crew is taken from there. Nobody is sent to lay rails on ground the enemy holds: they wait until it is taken back.) */
export function transportNeeds(world: World): Need[] {
  const jobs = (world.transport?.jobs ?? []).filter((j) => j.kind !== 'rail' || enemyDistance(world, j.owner, jobFront(j)) > 0);
  const torn = (f: number): boolean => jobs.some((j) => j.owner === f && mends(j));
  return [...jobs.filter(mends), ...jobs.filter((j) => !mends(j))]
    .map((j) => ({ kind: j.kind, owner: j.owner, targets: [{ id: j.id, pos: jobFront(j) }], want: laysTrack(j) && torn(j.owner) ? 1 : CREW[j.kind], reachM: ASSIGN_RADIUS_M }));
}
const mends = (j: TransportJob): boolean => j.kind === 'rail' && j.lineId >= 0;
const laysTrack = (j: TransportJob): boolean => j.kind === 'rail' && j.lineId < 0;

/** After the deal: who is on each job, for the snapshot and the panel. */
export function noteJobWorkers(world: World): void {
  for (const j of world.transport?.jobs ?? []) j.worker = workersOf(world, j.owner, j.kind, j.id)[0]?.id ?? -1;
}

// ------------------------------------------------------------------ AI helper

export interface RoadLinkWant {
  /** Settlement (objective index) or a free point (−1) to link. */
  readonly objIdx: number;
  readonly from: V2;
  readonly to: V2;
}

/**
 * Own towns / cities with no road within 150 m that joins the capital's road net, each with the nearest point of that net within
 * `ai.link_max_m`. The lead wires this into the HQ think; `transportSecond` uses it for the AI.
 */
export function needRoadLinks(world: World, f: number): RoadLinkWant[] {
  const st = world.transport;
  const t = transportRules(world.data.rules);
  if (!st || !t) return [];
  const maxD = t.ai?.link_max_m ?? 600;
  const net = st.roads;
  const comp = net.components();
  const home = net.nearestNode(world.hqPos(f), 400);
  if (!home) return [];
  const homeComp = comp[home.id];
  const linked = (p: V2): boolean => {
    for (const n of net.nodes) if (comp[n.id] === homeComp && dist(n.pos, p) < 150) return true;
    return false;
  };
  const sites: { objIdx: number; pos: V2 }[] = [];
  world.objectives.forEach((o, i) => { if (o.owner === f && (o.kind === 'town' || o.kind === 'city')) sites.push({ objIdx: i, pos: o.pos }); });
  const out: RoadLinkWant[] = [];
  for (const s of sites) {
    if (linked(s.pos)) continue;
    let best: V2 | null = null;
    let bd = maxD;
    for (const n of net.nodes) {
      if (comp[n.id] !== homeComp) continue;
      const d = dist(n.pos, s.pos);
      if (d < bd) { bd = d; best = n.pos; }
    }
    if (best) out.push({ objIdx: s.objIdx, from: { ...best }, to: { ...s.pos } });
  }
  return out;
}

const nextThink = new WeakMap<World, number[]>();

/** A new track worth laying: from a station the side can use to a town (`objIdx`) or to a place in the open. */
export interface TrackWant { readonly from: RailStation; readonly objIdx: number; readonly to: V2 }

/** How the side extends its railways by itself. */
export const RAIL_AI = {
  /** Towns nearer to the enemy's ground than this get no station; a railhead stands so far behind the front (m). */
  townEnemyM: 350, headEnemyM: 550,
  /** A railhead is worth it when it comes so much nearer to where the side attacks than its last station (m); one a side builds at most `heads`. */
  gainM: 450, heads: 5,
} as const;

/** What the side would lay next, best first: its own towns without a station, near ones first; then a railhead toward the leg of its goal (else toward the nearest place that is not its own). */
export function needTracks(world: World, f: Faction): TrackWant[] {
  const st = world.transport;
  const r = railRules(world);
  if (!st || !r) return [];
  const cap = st.stations.find((s) => s.placeIdx === -1 - f.cityIdx);
  // (the net the capital stands on: a track beyond a cut serves nobody)
  const usable = cap ? st.stations.filter((s) => s === cap || (stationOwner(world, s) === f.id && railRoute(world, f.id, cap.id, s.id) !== null)) : [];
  if (usable.length === 0) return [];
  const nearest = (p: V2): RailStation => usable.reduce((b, s) => (dist(s.pos, p) < dist(b.pos, p) ? s : b));
  const towns: TrackWant[] = [];
  world.objectives.forEach((o, i) => {
    if (o.owner !== f.id || (o.kind !== 'town' && o.kind !== 'city') || st.stations.some((s) => s.placeIdx === i) || enemyDistance(world, f.id, o.pos) < RAIL_AI.townEnemyM) return;
    const from = nearest(o.pos);
    if (dist(from.pos, o.pos) - o.radius <= r.extend.max_len_m) towns.push({ from, objIdx: i, to: o.pos });
  });
  towns.sort((a, b) => dist(a.from.pos, a.to) - dist(b.from.pos, b.to));
  if (st.stations.filter((s) => s.placeIdx === RAILHEAD && stationOwner(world, s) === f.id).length >= RAIL_AI.heads) return towns;
  let aim = legNow(f.forcePlan?.goal)?.to ?? null;
  if (!aim) {
    let bd = Infinity;
    for (const o of world.objectives) {
      const d = o.owner !== f.id && o.owner >= 0 && world.isHostile(f.id, o.owner) ? dist(nearest(o.pos).pos, o.pos) : Infinity;
      if (d < bd) { bd = d; aim = o.pos; }
    }
  }
  if (!aim) return towns;
  const from = nearest(aim);
  const d = dist(from.pos, aim);
  // (as far that way as the ground behind the front allows; it is looked for on both sides of the straight way)
  const at = Math.atan2(aim.z - from.pos.z, aim.x - from.pos.x);
  for (let far = Math.min(d, r.extend.max_len_m * 0.8); far >= RAIL_AI.gainM; far -= 100) for (const turn of [0, 0.2, -0.2, 0.4, -0.4]) {
    const p = { x: from.pos.x + Math.cos(at + turn) * far, z: from.pos.z + Math.sin(at + turn) * far };
    if (d - dist(p, aim) >= RAIL_AI.gainM && trackEndOk(world, p) && enemyDistance(world, f.id, p) >= RAIL_AI.headEnemyM) return [...towns, { from, objIdx: -1, to: p }];
  }
  return towns;
}

/** An engineer of `f` that could take a job now (alive, not on a manual order, not riding, not already on a job). */
export function freeEngineer(world: World, f: number): boolean {
  const st = world.transport;
  if (!st) return false;
  for (const u of world.aliveUnits) {
    if (u.owner === f && u.hp > 0 && u.def.arm === 'engineer' && !u.manual && !u.rail && dutyOf(u) === null) return true;
  }
  return false;
}

/**
 * HQ think: every `ai.think_seconds`,
 * with no open job, an engineer free and a reserve in the stock, repair one of its own cut lines,
 * else lay one missing road link (a settlement cut off from the capital's net), else new track (`needTracks`).
 */
export function thinkTransport(world: World, f: Faction): void {
  const st = world.transport;
  const t = transportRules(world.data.rules);
  const ai = t?.ai;
  // 3.0.1: the player's engineers work on their own too while Auto-engineering is on.
  if (!st || !t || !ai?.enabled || !f.alive || (f.isPlayer && !f.autoEngineering)) return;
  const due = nextThink.get(world) ?? world.factions.map((x) => x.id * 3);
  nextThink.set(world, due);
  if (world.time < due[f.id]) return;
  due[f.id] = world.time + ai.think_seconds;
  f.autoEngReason = engineeringThink(world, f);
}

/** One engineering think: starts at most one job; returns the reason key (`eng.why.*`) shown in the Engineering popover. */
function engineeringThink(world: World, f: Faction): string {
  const st = world.transport;
  if (!st) return 'eng.why.none';
  const open = st.jobs.filter((j) => j.owner === f.id);
  if (open.some(mends)) return 'eng.why.busy';
  // (those who lay new track can be called to a torn line)
  if (!open.some(laysTrack) && !freeEngineer(world, f.id)) return 'eng.why.noEngineer';
  const cut = st.lines.find((l) => l.cut && stationOwner(world, st.stations[l.a]) === f.id && stationOwner(world, st.stations[l.b]) === f.id);
  if (cut && railRules(world) && startRailRepair(world, f.id, cut.id).ok) return 'eng.why.rail';
  const road = roadRules(world);
  if (!road) return 'eng.why.none';
  let short = false;
  // Review MEDIUM 6: try the candidates in order, skipping sites whose road failed recently
  // (slope, water, overlap…), so one unbuildable link no longer blocks every other one.
  const failed = linkFailures(world);
  if (open.length > 0) return 'eng.why.busy';
  for (const want of needRoadLinks(world, f.id)) {
    const key = `${f.id}:${Math.round(want.to.x)}:${Math.round(want.to.z)}`;
    if (world.time < (failed.get(key) ?? -Infinity)) continue;
    // Keep a reserve: the road is paid from what is left after a few of its own cost.
    const cost = (road.cost_m_k_per_100m * armyScale(world) * dist(want.from, want.to)) / 100;
    if (freeM(f) < cost * ROAD_RESERVE) { short = true; continue; }
    const res = startRoadJob(world, f.id, want.from, want.to);
    if (res.ok) return 'eng.why.road';
    failed.set(key, world.time + LINK_RETRY_S);
  }
  const rail = railRules(world);
  if (rail) for (const want of needTracks(world, f)) {
    const key = `rail:${f.id}:${want.from.id}:${want.objIdx >= 0 ? want.objIdx : `${Math.round(want.to.x / 100)}:${Math.round(want.to.z / 100)}`}`;
    if (world.time < (failed.get(key) ?? -Infinity)) continue;
    const res = startRailExtension(world, f.id, want.from.id, want.objIdx >= 0 ? want.objIdx : want.to);
    if (res.ok) return 'eng.why.track';
    if (res.reason === 'NO_BUDGET') { short = true; break; }
    failed.set(key, world.time + LINK_RETRY_S);
  }
  return short ? 'eng.why.funds' : 'eng.why.linked';
}

/** A road link that failed to start is not tried again at that site for this long (s). */
const LINK_RETRY_S = 300;
const linkFailed = new WeakMap<World, Map<string, number>>();
function linkFailures(world: World): Map<string, number> {
  let m = linkFailed.get(world);
  if (!m) linkFailed.set(world, (m = new Map()));
  return m;
}

/** Work is only ordered when the stock holds this many times its cost. */
const ROAD_RESERVE = 3;

/** Once per game second (sim.ts): drop stale jobs. The AI side is `thinkTransport`. */
export function transportSecond(world: World): void {
  const st = world.transport;
  if (!st || !transportRules(world.data.rules)) return;
  for (let i = st.jobs.length - 1; i >= 0; i--) {
    const j = st.jobs[i];
    const owner = world.factions[j.owner];
    // (new track ends with the station it leaves from, or the town it is for)
    const lost = laysTrack(j) && (stationOwner(world, st.stations[j.fromStation]) !== j.owner || (j.toPlace >= 0 && world.objectives[j.toPlace].owner !== j.owner));
    if (owner?.alive && !lost && world.time - j.workedAt <= STALE_S) continue;
    st.jobs.splice(i, 1);
    if (!owner?.alive) continue;
    // Review MEDIUM 7: say so, and give the stock back when not a metre was built.
    if (j.progress <= 0) refund(owner, j.costP ?? 0, j.costM ?? 0, world.data.rules);
    world.note(j.owner, 'log.transportJobDropped', {}, 'warn');
  }
}
