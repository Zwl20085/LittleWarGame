import { throughLine } from './groups/rearAnswer';
import type { InfiltrationRules } from '../data/infiltrationRules';
import { isCombatant } from './formulas';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { infilOn, infilRules, INFILTRATION_AB, updateZoc, type ZocContact } from './zoc';

/**
 * 3.0 rear reports (docs/V30_SPEC.md §11): what a faction knows of enemies that got through or around its line.
 * Every 1 s a known enemy `report_depth_m` inside the faction's ground (by its nearest capital / settlement,
 * `rearDepth`) and away from its own line units is an infiltrator; nearby ones form a report. A report worth
 * `report_min_value` is announced (log `log.infiltrator` + minimap blip). One that crossed the line between two
 * line units (zoc.ts, every 0.5 s) is reported at once. Who answers is the battle groups' (groups/rearAnswer.ts).
 *
 * State lives in WeakMaps keyed by faction (sim-only, not in snapshots); everything is deterministic (unit order, no RNG).
 */

interface Report {
  readonly id: number;
  pos: V2;
  value: number;
  /** Members last seen (unit ids). */
  ids: number[];
  readonly firstAt: number;
  lastAt: number;
  noted: boolean;
  crossed: boolean;
}

interface Book { list: Report[]; seq: number }

const books = new WeakMap<Faction, Book>();

function bookOf(f: Faction): Book {
  let b = books.get(f);
  if (!b) {
    b = { list: [], seq: 0 };
    books.set(f, b);
  }
  return b;
}

/** The staff's copy of a side (staff.ts) reads these. */
export const copyReports = (f: Faction, list: ReturnType<typeof infiltrationReports>): void => { bookOf(f).list = list as Report[]; };

/** Current infiltration reports of faction `f` (read-only view for labs, tests and the UI layer). */
export const infiltrationReports = (f: Faction): readonly { id: number; pos: V2; value: number; ids: readonly number[]; crossed: boolean; noted: boolean; firstAt: number }[] => bookOf(f).list;

const valueOf = (u: Unit): number => (u.def.costP + u.def.costM) * (u.hp / u.def.maxHp);

/** Enemy kinds that count as infiltrators: fighting units (no trucks, commanders, fixed works). */
const infiltratorKind = (u: Unit): boolean =>
  u.hp > 0 && !u.fixed && !u.routing && u.behavior !== 'evacuate' && isCombatant(u.def) && u.primary !== null;

// ---------------------------------------------------------------- per-tick entry

const CONTACTS: ZocContact[] = [];

/** Every 0.5 s right after the visibility pass (sim.ts): zone of control and contacts; rear reports every 1 s. */
export function updateInfiltration(world: World): void {
  if (!infilOn(world)) return;
  if (INFILTRATION_AB.zoc) updateZoc(world, CONTACTS);
  // (contacts are the unit's own; the reports are answered by groups: groups/rearAnswer.ts)
  if (INFILTRATION_AB.rear && world.tick % world.tickHz === 0) reportInfiltrators(world);
}

// ---------------------------------------------------------------- rear reports

/**
 * Ground by settlements: `p` belongs to the faction whose capital or held settlement is nearest, and lies
 * (distance to the nearest hostile one − distance to the nearest own one) / 2 inside it — the distance
 * to the bisector, a territory line that a moving detachment cannot drag along with it (the influence
 * field follows units, so a raid deep in our ground stood on "its own" cells). `near[g]` = metres from
 * `p` to faction g's nearest capital / held settlement.
 */
function anchorDistances(world: World, p: V2, near: Float64Array): void {
  near.fill(Infinity);
  for (const f of world.factions) if (f.alive) near[f.id] = dist(world.hqPos(f.id), p);
  for (const o of world.objectives) {
    if (o.owner < 0 || !world.factions[o.owner]?.alive) continue;
    const d = dist(o.pos, p);
    if (d < near[o.owner]) near[o.owner] = d;
  }
}

function depthFrom(world: World, f: number, near: Float64Array): number {
  let hostile = Infinity;
  for (const g of world.factions) if (g.alive && g.id !== f && world.isHostile(f, g.id)) hostile = Math.min(hostile, near[g.id]);
  return Number.isFinite(hostile) ? Math.max(0, (hostile - near[f]) / 2) : 0;
}

const NEAR = new Float64Array(32);
const EXACT = new Float64Array(32);

/**
 * Anchor distances per coarse cell (review MEDIUM 10): faction g's nearest capital / held settlement
 * from each cell centre, rebuilt every ANCHOR_REFRESH_S or as soon as a settlement changes hands or a
 * faction falls. A unit's true distance is within |unit − cell centre| of the cell value, so the grid
 * decides "deep / not deep" exactly whenever the margin allows (gridDeep), else the caller scans.
 */
const ANCHOR_CELL_M = 100;
/**
 * The grid values are a pure function of which factions are alive and who holds each settlement
 * (capitals and settlement positions are static), so the grid is rebuilt only when the set of
 * living factions changes; a settlement changing hands is applied incrementally (3.0 perf round:
 * the full rebuild on every capture, cells × settlements distance pairs, was ~7 % of sim CPU on
 * the large map). Every value equals what a full rebuild would compute (same distances, min).
 */
interface AnchorGrid { readonly owners: Int16Array; readonly nx: number; readonly nz: number; readonly nf: number; readonly d: Float64Array; checkedTick: number }
const anchorGrids = new WeakMap<World, AnchorGrid>();
const cellCentre = (i: number): number => (i + 0.5) * ANCHOR_CELL_M;

/** Settlement `oi` changed hands `from` → `to`: update the cells of both factions exactly. */
function anchorHandover(world: World, g: AnchorGrid, oi: number, from: number, to: number): void {
  const o = world.objectives[oi];
  const nf = g.nf;
  const alive = (f: number): boolean => f >= 0 && f < nf && g.owners[f] === 1;
  for (let j = 0; j < g.nz; j++) for (let i = 0; i < g.nx; i++) {
    const c = (j * g.nx + i) * nf;
    const p = { x: cellCentre(i), z: cellCentre(j) };
    const d = dist(o.pos, p);
    if (alive(to) && d < g.d[c + to]) g.d[c + to] = d;
    // The old holder's value came from this settlement: rescan its remaining anchors for the cell.
    if (alive(from) && g.d[c + from] === d) g.d[c + from] = ownAnchorDistance(world, from, p);
  }
}

/** anchorDistances(…)[f] for one faction (alive), from the current owners. */
function ownAnchorDistance(world: World, f: number, p: V2): number {
  let best = dist(world.hqPos(f), p);
  for (const o of world.objectives) {
    if (o.owner !== f) continue;
    const d = dist(o.pos, p);
    if (d < best) best = d;
  }
  return best;
}

function anchorOwners(world: World): Int16Array {
  const nf = world.factions.length;
  const out = new Int16Array(nf + world.objectives.length);
  world.factions.forEach((f, i) => { out[i] = f.alive ? 1 : 0; });
  world.objectives.forEach((o, i) => { out[nf + i] = o.owner; });
  return out;
}

function anchorGrid(world: World): AnchorGrid {
  const g = anchorGrids.get(world);
  // Owners can only change between ticks: check once per tick, not once per unit.
  if (g && g.checkedTick === world.tick) return g;
  const owners = anchorOwners(world);
  const nf0 = world.factions.length;
  let sameAlive = !!g && g.owners.length === owners.length;
  for (let i = 0; sameAlive && i < nf0; i++) sameAlive = g!.owners[i] === owners[i];
  if (g && sameAlive) {
    for (let i = nf0; i < owners.length; i++) {
      if (g.owners[i] === owners[i]) continue;
      const from = g.owners[i];
      g.owners[i] = owners[i];
      anchorHandover(world, g, i - nf0, from, owners[i]);
    }
    g.checkedTick = world.tick;
    return g;
  }
  const nx = Math.max(1, Math.ceil(world.terrain.width / ANCHOR_CELL_M));
  const nz = Math.max(1, Math.ceil(world.terrain.depth / ANCHOR_CELL_M));
  const nf = world.factions.length;
  const d = new Float64Array(nx * nz * nf);
  const tmp = new Float64Array(32);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    anchorDistances(world, { x: cellCentre(i), z: cellCentre(j) }, tmp);
    d.set(tmp.subarray(0, nf), (j * nx + i) * nf);
  }
  const grid: AnchorGrid = { owners, nx, nz, nf, d, checkedTick: world.tick };
  anchorGrids.set(world, grid);
  return grid;
}

/** Cell values for `p` into `near`; returns the error bound (m from p to the cell centre). */
function approxAnchors(world: World, p: V2, near: Float64Array): number {
  const g = anchorGrid(world);
  const i = Math.min(g.nx - 1, Math.max(0, Math.floor(p.x / ANCHOR_CELL_M)));
  const j = Math.min(g.nz - 1, Math.max(0, Math.floor(p.z / ANCHOR_CELL_M)));
  near.fill(Infinity);
  near.set(g.d.subarray((j * g.nx + i) * g.nf, (j * g.nx + i + 1) * g.nf));
  return Math.hypot(p.x - (i + 0.5) * ANCHOR_CELL_M, p.z - (j + 0.5) * ANCHOR_CELL_M);
}

/** depthFrom(…) ≥ depth decided from approximate distances (each within ±err), or null when it cannot be. */
function gridDeep(world: World, f: number, near: Float64Array, err: number, depth: number): boolean | null {
  let hostile = Infinity;
  for (const g of world.factions) if (g.alive && g.id !== f && world.isHostile(f, g.id)) hostile = Math.min(hostile, near[g.id]);
  if (!Number.isFinite(hostile)) return false;
  const raw = (hostile - near[f]) / 2;
  if (raw - err >= depth) return true;
  if (raw + err < depth) return false;
  return null;
}

/** How deep `p` lies inside faction `f`'s ground (m to the bisector with the nearest hostile settlement), 0 off it. */
export function rearDepth(world: World, f: Faction, p: V2): number {
  anchorDistances(world, p, NEAR);
  return depthFrom(world, f.id, NEAR);
}

/** rearDepth(world, f, p) >= depth, decided from the cached anchor grid when it can be (same answer, cheaper). */
export function rearDeep(world: World, f: number, p: V2, depth: number): boolean {
  const err = approxAnchors(world, p, NEAR);
  const quick = gridDeep(world, f, NEAR, err, depth);
  if (quick !== null) return quick;
  anchorDistances(world, p, EXACT);
  return depthFrom(world, f, EXACT) >= depth;
}

/** Is `p` behind faction `f`'s line (report_depth_m inside its ground)? */
export const inRear = (world: World, f: Faction, p: V2): boolean => rearDepth(world, f, p) >= infilRules(world).report_depth_m;

interface Cluster { seed: V2; sx: number; sz: number; v: number; ids: number[] }

/** Rear reports (every 1 s): known enemies in each faction's rear, away from their own line units. */
export function reportInfiltrators(world: World): void {
  const r = infilRules(world);
  const seen: Unit[][] = world.factions.map(() => []);
  for (const m of world.aliveUnits) {
    if (!infiltratorKind(m)) continue;
    // Review MEDIUM 10: the anchor scan (every capital and settlement) only for units some hostile
    // faction knows about — most units are unseen by every enemy in fog, or deep in their own lines.
    let watched = false;
    for (const f of world.factions) if (f.alive && f.id !== m.owner && world.isHostile(f.id, m.owner) && world.knows(f.id, m)) { watched = true; break; }
    if (!watched) continue;
    // …and from a coarse cached grid first; the exact scan only when the grid cannot decide.
    const err = approxAnchors(world, m.pos, NEAR);
    let exact = false;
    for (const f of world.factions) {
      if (!f.alive || f.id === m.owner || !world.isHostile(f.id, m.owner) || !world.knows(f.id, m)) continue;
      let deepGround = gridDeep(world, f.id, NEAR, err, r.report_depth_m);
      if (deepGround === null) {
        if (!exact) { anchorDistances(world, m.pos, EXACT); exact = true; }
        deepGround = depthFrom(world, f.id, EXACT) >= r.report_depth_m;
      }
      // (WHO IS REPORTED STAYS SO WHILE HE IS ON OUR GROUND, he and nobody else. Before, whoever came within report_match_m of a report was
      // in it, and the report moved with them: from two squads that crossed a corner it went over to a whole army on its own side of the map)
      const deep = deepGround || (bookOf(f).list.some((rep) => rep.ids.includes(m.id)) && rearDeep(world, f.id, m.pos, 1));
      if (!deep) continue;
      // (6.0 battle groups: every unit is a line unit by the old marks; who is through is read from where our groups hold)
      if (throughLine(world, f.id, m.pos)) seen[f.id].push(m);
    }
  }
  for (const f of world.factions) if (f.alive) updateReports(world, f, r, seen[f.id]);
}

function clusters(r: InfiltrationRules, units: readonly Unit[]): Cluster[] {
  const out: Cluster[] = [];
  for (const u of units) {
    const c = out.find((k) => dist(k.seed, u.pos) < r.report_cluster_m);
    const v = valueOf(u);
    if (c) {
      c.sx += u.pos.x * v;
      c.sz += u.pos.z * v;
      c.v += v;
      c.ids.push(u.id);
    } else out.push({ seed: u.pos, sx: u.pos.x * v, sz: u.pos.z * v, v, ids: [u.id] });
  }
  return out;
}

/** Most rear reports a faction keeps at once; past it a new cluster joins the nearest report. */
const MAX_REPORTS = 8;

interface Acc { sx: number; sz: number; v: number }

/**
 * The report a cluster updates this pass (review MEDIUM 9). A report is taken by one cluster per
 * pass (matched within report_match_m); a second cluster joins a taken report only within
 * report_cluster_m of it, else it gets its own report (up to MAX_REPORTS) — two raids 500 m apart
 * no longer overwrite one report in turn.
 */
function clusterReport(world: World, f: Faction, r: InfiltrationRules, taken: Map<Report, Acc>, c: Cluster, pos: V2): Report {
  const b = bookOf(f);
  let best: Report | null = null;
  let bd = r.report_match_m;
  for (const rep of b.list) {
    if (taken.has(rep)) continue;
    const d = dist(rep.pos, pos);
    if (d < bd) { bd = d; best = rep; }
  }
  if (best) {
    taken.set(best, { sx: c.sx, sz: c.sz, v: c.v });
    best.pos = pos;
    best.value = c.v;
    best.ids = [...c.ids];
    best.lastAt = world.time;
    return best;
  }
  let join: Report | null = null;
  bd = r.report_cluster_m;
  for (const rep of taken.keys()) {
    const d = dist(rep.pos, pos);
    if (d < bd) { bd = d; join = rep; }
  }
  if (!join && b.list.length >= MAX_REPORTS) {
    bd = Infinity;
    for (const rep of b.list) {
      const d = dist(rep.pos, pos);
      if (d < bd) { bd = d; join = rep; }
    }
  }
  if (join) {
    const acc = taken.get(join) ?? { sx: join.pos.x * join.value, sz: join.pos.z * join.value, v: join.value };
    acc.sx += c.sx;
    acc.sz += c.sz;
    acc.v += c.v;
    taken.set(join, acc);
    join.pos = { x: acc.sx / Math.max(1e-6, acc.v), z: acc.sz / Math.max(1e-6, acc.v) };
    join.value = acc.v;
    join.ids = [...join.ids, ...c.ids.filter((id) => !join!.ids.includes(id))];
    join.lastAt = world.time;
    return join;
  }
  const rep: Report = { id: b.seq++, pos, value: c.v, ids: [...c.ids], firstAt: world.time, lastAt: world.time, noted: false, crossed: false };
  b.list = [...b.list, rep];
  taken.set(rep, { sx: c.sx, sz: c.sz, v: c.v });
  return rep;
}

function updateReports(world: World, f: Faction, r: InfiltrationRules, units: readonly Unit[]): void {
  const now = world.time;
  const taken = new Map<Report, Acc>();
  for (const c of clusters(r, units)) {
    const pos = { x: c.sx / Math.max(1e-6, c.v), z: c.sz / Math.max(1e-6, c.v) };
    const rep = clusterReport(world, f, r, taken, c, pos);
    if (!rep.noted && rep.value >= r.report_min_value) {
      rep.noted = true;
      world.note(f.id, 'log.infiltrator', { n: rep.ids.length, point: nearestOwnPlace(world, f.id, rep.pos), x: Math.round(rep.pos.x), z: Math.round(rep.pos.z) }, 'alert');
    }
  }
  const b = bookOf(f);
  b.list = b.list.filter((rep) => now - rep.lastAt <= r.report_forget_s);
}

function nearestOwnPlace(world: World, f: number, p: V2): string {
  let best = '';
  let bd = Infinity;
  for (const o of world.objectives) {
    if (o.owner !== f) continue;
    const d = dist(o.pos, p);
    if (d < bd) { bd = d; best = o.id; }
  }
  return best;
}

