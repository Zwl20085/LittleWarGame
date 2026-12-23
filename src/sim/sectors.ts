import { defenceLines, onDrawnLine, polyDist } from './drawnOrders';
import { addBay, bayExists, digSlotReachM, markDigIn, traceOnWorld } from './fieldworks';
import { isCommander } from './formulas';
import { enemyDistance } from './frontai';
import { boundOrder } from './frontref';
import { trySpend } from './economy';
import { countSector, onScreen, onSector, SECTOR_AB, sectorHeld, sectorScreen, SECTORS } from './sectorTable';
import { cutRun, frontRuns, nearestVertexM, placeMap, pointAlong, polyLen, type FrontRun } from './sectorLine';
import { standPoint } from './standPoint';
import { strengthAt, unitValue } from './strength';
import { assignJob, enemyNear, jobOf } from './structures';
import { joinTask, leaveTask, openTask, setTask, taskOf, type Task, type TaskBoard, type TaskReason } from './tasks';
import { Ground } from './terrain';
import { crossings } from './terrainai';
import { bayPoints, trenchPieces } from './trenchSlots';
import type { Faction, Front, Unit } from './types';
import { dist, type V2 } from './vec';
import { WORKS } from './works';
import type { World } from './world';

/**
 * 6.0 stage B: the continuous front (docs/V6_DESIGN.md section 3.1; the force budget of AI_DESIGN section 3).
 *
 * The front of a side (sectorLine.ts: the edge of its holdings against a hostile side's) is cut into SECTORS of about
 * 250 m. A sector is a long-lived task on the HQ's board (tasks.ts, kind `sector`, owner `front`) held by one front;
 * its squads stay line squads of that front and carry the sector's task id (one owner, axiom 1). Every front think:
 *
 *  1. the line is looked at again every `recutEveryS`; a sector is cut afresh only when it has left the line, and a
 *     new sector takes over the id, front and squads of the one it replaces (hysteresis, axiom 5);
 *  2. the FORCE BUDGET: every sector's screen is filled before anything else draws on the line squads (onScreen() keeps
 *     them out of garrisons, occupations, spearheads, operations and assembly waves); what is left is the attack
 *     force. With too few squads one squad pickets several adjacent sectors (`cover` 2 … maxCoverSectors, state
 *     `stretched`); a sector nobody could be found for is `unmanned` with a reason, and its task is `blocked`;
 *  3. the squads of a sector stand spread along it (posts: cover, height, an own trench bay; validated by the
 *     reachability service), facing the enemy, and after `digAfterS` on their post dig a level-1 bay for nothing;
 *  4. the board carries, per sector, what the UI and the lab read (state, required, assigned, present, enemy opposite).
 *
 * A unit another planner or the player takes (role, binding order, manual task) is struck off at the next look and
 * the sector is filled again; leaveSector() does it at once. Plain data (travels with HighCommand in the snapshot).
 */

export type SectorState = 'manned' | 'thin' | 'unmanned' | 'stretched';

export interface Sector {
  readonly id: number;
  /** Its task on the HQ's board. */
  taskId: number;
  /** The front that holds it (null: none can). */
  frontId: number | null;
  pts: V2[];
  a: V2;
  b: V2;
  mid: V2;
  lengthM: number;
  /** Heading toward the enemy (rad). */
  facing: number;
  river: 'none' | 'watch' | 'crossing';
  /** Covered by a defence line: a drawn line's id (> 0), a front's ordered line (-1 - front id), or null. */
  lineId: number | null;
  /** The screen in squads (0.5 = a watch shared with a neighbour) and the strength wanted against the enemy opposite. */
  required: number;
  desired: number;
  /** Squads dealt to it, and friendly combat units standing within its cover radius. */
  assigned: number;
  present: number;
  /** Known enemy strength opposite (strength.strengthAt). */
  enemy: number;
  state: SectorState;
  reason: TaskReason;
  /** The sector whose squad covers this one (itself when it has its own; null: nobody). */
  host: number | null;
  /** Unit id -> where that squad stands. */
  posts: Record<number, V2>;
  restUntil: number;
  /** Why it rests: a post nobody could reach, or more enemy opposite than the sector can face. */
  restWhy: 'unreachable' | 'outmatched';
  /** Sectors its squad covers (1 = its own only). */
  span: number;
  /** Order along the line (run × 1e6 + vertex). */
  ord: number;
}

export interface SectorBoard {
  seq: number;
  list: Sector[];
  cutAt: number;
  sig: string;
  /** Sectors' worth of screen one squad covers now (1 = every sector its own). */
  cover: number;
  /** Unit id -> since when it stands on its post. */
  stood: Record<number, number>;
  /** Front id -> unit id -> post: a squad stays in its own front (no transfer); that front lays the post over its slots. */
  postsOf: Record<number, Record<number, V2>>;
  /** Unit id -> when it joined its sector (minStayS). */
  joined: Record<number, number>;
  /** Since when another coverage per squad than `cover` is called for (0: it is not). */
  coverSince: number;
  /** Share of the front's length with a friendly combat unit within the cover radius, its length (m), squads left for attacks. */
  coverage: number;
  lengthM: number;
  attackForce: number;
}

export const createSectorBoard = (): SectorBoard => ({ seq: 1, list: [], cutAt: 0, sig: '', cover: 1, stood: {}, postsOf: {}, joined: {}, coverSince: 0, coverage: 1, lengthM: 0, attackForce: 0 });

/** Squads on a sector, and those of them that are a sector's screen (no other planner draws these). Rebuilt every look. */
const held = sectorHeld;
const screen = sectorScreen;
export { onScreen, onSector };

const boardOf = (f: Faction): SectorBoard => (f.command.sectors ??= createSectorBoard());

/** The faction's sectors (data for the UI, the lab and the drawn orders). */
export const sectorsOf = (f: Faction): readonly Sector[] => f.command.sectors?.list ?? [];

/** Does the budget deal this side's squads? An AI always; the player's while the auto-HQ is on. Sectors are cut and reported either way. */
const dealsFor = (f: Faction): boolean => !f.isPlayer || f.autoCommand;

const combat = (u: Unit): boolean => u.hp > 0 && !u.routing && u.primary !== null && u.def.id !== 'supply_truck' && !isCommander(u.def);

// ---------------------------------------------------------------- coverage

/**
 * Share of `faction`'s front length that has a friendly combat unit within SECTORS.coverRadiusM (1 = no gap; also 1
 * when it has no front). Reads the line and the units only, so it measures the same thing with the mechanism off.
 */
export function frontCoverage(world: World, faction: number): number {
  return coverageOf(world, faction, frontRuns(world, faction)).share;
}

function coverageOf(world: World, f: number, runs: readonly FrontRun[]): { share: number; lengthM: number } {
  let all = 0;
  let ok = 0;
  let lengthM = 0;
  for (const r of runs) {
    lengthM += r.lengthM;
    for (const p of r.pts) {
      all++;
      if (world.spatial.findOwner(p.x, p.z, SECTORS.coverRadiusM, 1 << f, combat)) ok++;
    }
  }
  return { share: all > 0 ? ok / all : 1, lengthM };
}

// ---------------------------------------------------------------- the cut

function sectorTask(b: TaskBoard, s: Sector, now: number): Task {
  const t = openTask(b, { kind: 'sector', target: `sector:${s.id}`, pos: s.mid, value: 0, need: Math.max(1, Math.ceil(s.required)), owner: 'front' }, now);
  setTask(t, 'forming');
  return t;
}

/** Which side of the chord is the enemy's: by the holdings map, else the side nearer hostile ground, else away from home. */
function facingOf(world: World, f: Faction, a: V2, b: V2, mid: V2): number {
  const l = dist(a, b) || 1;
  const n = { x: -(b.z - a.z) / l, z: (b.x - a.x) / l };
  const m = placeMap(world);
  const hostileAt = (k: number): number => {
    for (const step of [1.5, 3]) {
      const x = mid.x + n.x * k * m.cell * step;
      const z = mid.z + n.z * k * m.cell * step;
      if (!world.terrain.inBounds(x, z)) continue;
      const o = m.owner[Math.min(m.nz - 1, Math.floor(z / m.cell)) * m.nx + Math.min(m.nx - 1, Math.floor(x / m.cell))];
      if (o >= 0 && o !== f.id && world.isHostile(f.id, o)) return 1;
    }
    return 0;
  };
  const d = hostileAt(1) - hostileAt(-1);
  const pick = (k: number): number => Math.atan2(n.z * k, n.x * k);
  if (d !== 0) return pick(d);
  const e1 = enemyDistance(world, f.id, { x: mid.x + n.x * 60, z: mid.z + n.z * 60 });
  const e2 = enemyDistance(world, f.id, { x: mid.x - n.x * 60, z: mid.z - n.z * 60 });
  if (e1 !== e2) return pick(e1 < e2 ? 1 : -1);
  const home = world.hqPos(f.id);
  return pick((mid.x - home.x) * n.x + (mid.z - home.z) * n.z >= 0 ? 1 : -1);
}

function riverClass(world: World, pts: readonly V2[], mid: V2, facing: number): Sector['river'] {
  const t = world.terrain;
  let water = false;
  for (let d = 0; d <= SECTORS.riverLookM && !water; d += 20) {
    const x = mid.x + Math.cos(facing) * d;
    const z = mid.z + Math.sin(facing) * d;
    if (!t.inBounds(x, z)) break;
    const g = t.groundAt(x, z);
    water = g === Ground.Water || g === Ground.Ford;
  }
  if (!water) return 'none';
  for (const c of crossings(world)) if (c.kind !== 'pass' && nearestVertexM(c.pos, pts) <= SECTORS.crossingNearM) return 'crossing';
  return 'watch';
}

function shape(world: World, f: Faction, s: Sector, pts: V2[]): void {
  s.pts = pts;
  s.a = pts[0];
  s.b = pts[pts.length - 1];
  s.lengthM = polyLen(pts);
  s.mid = pointAlong(pts, s.lengthM / 2);
  s.facing = facingOf(world, f, s.a, s.b, s.mid);
  s.river = riverClass(world, pts, s.mid, s.facing);
  s.required = s.river === 'watch' ? SECTORS.screenSquads * SECTORS.riverWatchMul : SECTORS.screenSquads + (s.river === 'crossing' ? SECTORS.crossingExtra : 0);
}

const sectorUnits = (world: World, f: Faction): Map<number, Unit[]> => {
  const byTask = new Map<number, Sector>(sectorsOf(f).map((s) => [s.taskId, s]));
  const out = new Map<number, Unit[]>();
  for (const u of world.unitsOf(f.id)) {
    if (u.taskId === undefined || u.hp <= 0 || u.opRole !== 'line') continue;
    const s = byTask.get(u.taskId);
    if (!s) continue;
    const l = out.get(s.id);
    if (l) l.push(u);
    else out.set(s.id, [u]);
  }
  return out;
};

function strike(b: SectorBoard, u: Unit, why = 'other'): void {
  if (held.has(u)) countSector(why);
  u.taskId = undefined;
  held.delete(u);
  screen.delete(u);
  delete b.stood[u.id];
  delete b.joined[u.id];
}

/**
 * Look at the line again. A sector stays as it is while it lies on the line; stretches of line without a sector are
 * cut afresh, and a new sector takes over the nearest dropped one (id, front, squads).
 */
function recut(world: World, f: Faction, b: SectorBoard, runs: readonly FrontRun[]): void {
  const tasks = f.command.tasks;
  const line = runs.flatMap((r) => r.pts);
  const off = (s: Sector): boolean => line.length === 0 || s.pts.filter((p) => nearestVertexM(p, line) > SECTORS.recutMoveM).length > s.pts.length * SECTORS.recutOffShare;
  const kept = b.list.filter((s) => !off(s));
  const dropped = b.list.filter((s) => !kept.includes(s));
  const keptPts = kept.flatMap((s) => s.pts);
  const fresh: V2[][] = [];
  for (const r of runs) {
    let open: V2[] = [];
    const close = (): void => {
      if (open.length > 1 && polyLen(open) >= SECTORS.minRunM) fresh.push(...cutRun(open, SECTORS.lengthM));
      open = [];
    };
    for (const p of r.pts) {
      if (keptPts.length > 0 && nearestVertexM(p, keptPts) <= SECTORS.cellM * 1.5) close();
      else open.push(p);
    }
    close();
  }
  const squads = dropped.length > 0 ? sectorUnits(world, f) : new Map<number, Unit[]>();
  const out = [...kept];
  const taken = new Set<Sector>();
  for (const pts of fresh) {
    const mid = pointAlong(pts, polyLen(pts) / 2);
    let old: Sector | null = null;
    let bd: number = SECTORS.matchM;
    for (const d of dropped) {
      const dd = dist(d.mid, mid);
      if (!taken.has(d) && dd < bd) { bd = dd; old = d; }
    }
    const s: Sector = old ?? {
      id: b.seq++, taskId: -1, frontId: null, pts, a: pts[0], b: pts[0], mid, lengthM: 0, facing: 0, river: 'none', lineId: null, required: 1, desired: 1,
      assigned: 0, present: 0, enemy: 0, state: 'unmanned', reason: 'noForce', host: null, posts: {}, restUntil: 0, restWhy: 'unreachable', span: 1, ord: 0,
    };
    if (old) taken.add(old);
    shape(world, f, s, pts);
    // The task is put up again at the new place (its position is part of the contract); the squads go with it.
    const cur = old ? tasks.list.find((x) => x.id === old.taskId && x.kind === 'sector') : undefined;
    if (cur) {
      Object.assign(cur, { pos: { ...s.mid }, need: Math.max(1, Math.ceil(s.required)) });
    } else {
      const t = sectorTask(tasks, s, world.time);
      for (const u of squads.get(s.id) ?? []) joinTask(t, u);
      s.taskId = t.id;
    }
    out.push(s);
  }
  for (const d of dropped) {
    if (taken.has(d)) continue;
    for (const u of squads.get(d.id) ?? []) strike(b, u, 'sectorGone');
    tasks.list = tasks.list.filter((t) => t.id !== d.taskId);
  }
  // Order along the line: run, then the vertex nearest the sector's middle.
  for (const s of out) {
    let best = 0;
    let bd = Infinity;
    runs.forEach((r, ri) => r.pts.forEach((p, pi) => {
      const d = (p.x - s.mid.x) * (p.x - s.mid.x) + (p.z - s.mid.z) * (p.z - s.mid.z);
      if (d < bd) { bd = d; best = ri * 1e6 + pi; }
    }));
    s.ord = best;
  }
  out.sort((p, q) => p.ord - q.ord || p.id - q.id);
  b.list = out;
}

// ---------------------------------------------------------------- owners, threat, lines

/**
 * Every front holds sectors and lends squads, whatever its posture (a side that contracts or defends its capital is
 * the one that most needs a line): only the player's binding order keeps a front's squads (budget).
 */

function assignOwners(f: Faction, b: SectorBoard): void {
  const fronts = f.fronts;
  for (const s of b.list) {
    const cur = fronts.find((x) => x.id === s.frontId);
    let best: Front | undefined;
    let bd = Infinity;
    for (const x of fronts) {
      const d = dist(x.front, s.mid);
      if (d < bd) { bd = d; best = x; }
    }
    if (!cur || (best && best !== cur && bd < dist(cur.front, s.mid) - SECTORS.ownerSwitchM)) s.frontId = best?.id ?? null;
  }
}

function readThreat(world: World, f: Faction, b: SectorBoard, squadValue: number): void {
  const drawn = defenceLines(null, f).filter((l) => l.man && l.points.length > 1);
  const ordered = f.fronts.filter((x) => boundOrder(x) && x.line && (x.order.kind === 'defend' || x.order.kind === 'fortify'));
  for (const s of b.list) {
    const ahead = { x: s.mid.x + Math.cos(s.facing) * SECTORS.oppositeAheadM, z: s.mid.z + Math.sin(s.facing) * SECTORS.oppositeAheadM };
    s.enemy = strengthAt(world, f.id, ahead, SECTORS.oppositeM);
    const need = Math.max(1, Math.ceil(s.required));
    const raw = (s.enemy * SECTORS.desiredRatio) / Math.max(1, squadValue);
    const want = Math.max(need, Math.min(SECTORS.maxSquads, Math.ceil(raw)));
    // Up at once, down only once the estimate is clearly lower (desiredDownMargin of a squad): a threat that flickers does not shuttle squads.
    if (want >= s.desired || raw < s.desired - 1 - SECTORS.desiredDownMargin) s.desired = want;
    const dl = drawn.find((l) => polyDist(s.mid, l.points) <= SECTORS.drawnSnapM);
    const ol = dl ? undefined : ordered.find((x) => polyDist(s.mid, [x.line!.a, x.line!.b]) <= SECTORS.coverLineM);
    s.lineId = dl ? dl.id : ol ? -1 - ol.id : null;
  }
}

// ---------------------------------------------------------------- the budget

interface Group {
  readonly sectors: Sector[];
  w: number;
  need: number;
  squads: Unit[];
}

const adjacent = (p: Sector, q: Sector): boolean => Math.floor(p.ord / 1e6) === Math.floor(q.ord / 1e6) && dist(p.b, q.a) <= SECTORS.minRunM + SECTORS.recutMoveM;

/** A sector's share of a screen: a river watch is thin only while the screens are stretched (riverThinOnlyStretched). */
const weightOf = (s: Sector, cover: number): number => (s.river === 'watch' && cover === 1 && SECTORS.riverThinOnlyStretched ? Math.max(s.required, SECTORS.screenSquads) : s.required);

/** Adjacent sectors joined while one squad's `cover` worth of screen holds them. */
function formGroups(list: readonly Sector[], cover: number): Group[] {
  const out: Group[] = [];
  let g: Group | null = null;
  for (const s of list) {
    const last = g ? g.sectors[g.sectors.length - 1] : null;
    const w = weightOf(s, cover);
    if (g && last && adjacent(last, s) && last.lineId === s.lineId && g.w + w <= cover + 1e-6 && g.sectors.length < SECTORS.maxCoverSectors) {
      g.sectors.push(s);
      g.w += w;
    } else out.push((g = { sectors: [s], w, need: 0, squads: [] }));
  }
  for (const x of out) x.need = Math.max(1, Math.ceil(x.w / cover - 1e-6));
  return out;
}

const needOf = (gs: readonly Group[]): number => gs.reduce((n, g) => n + g.need, 0);
const hostOf = (g: Group): Sector => g.sectors[Math.floor((g.sectors.length - 1) / 2)];
const midOf = (g: Group): V2 => hostOf(g).mid;

/** A line squad that may be dealt to a sector. */
function dealable(u: Unit, lend: ReadonlySet<number>): boolean {
  return u.hp > 0 && !u.fixed && u.opRole === 'line' && !u.manual && !u.spearhead && !u.routing && !u.rail && (u.behavior === 'advance' || u.behavior === 'rally')
    && SECTORS.screenKinds.includes(u.def.id) && lend.has(u.frontId) && !onDrawnLine(u);
}

function budget(world: World, f: Faction, b: SectorBoard): void {
  // A front under the player's binding order keeps its squads.
  const lend = new Set(f.fronts.filter((s) => !boundOrder(s)).map((s) => s.id));
  const byTask = new Map<number, Sector>(b.list.map((s) => [s.taskId, s]));
  // A sector facing far more than stands round it is given up for a while (reported 'outmatched'): a screen is not left to die in place.
  for (const s of b.list) {
    if (SECTORS.outmatchRatio <= 0 || s.enemy <= 0 || s.assigned <= 0 || world.time < s.restUntil) continue;
    let own = 0;
    for (const u of world.spatial.queryOwners(s.mid.x, s.mid.z, SECTORS.oppositeM, 1 << f.id)) if (combat(u)) own += unitValue(u);
    if (s.enemy > own * SECTORS.outmatchRatio) { s.restUntil = world.time + SECTORS.outmatchRestS; s.restWhy = 'outmatched'; }
  }
  const on = new Map<number, Unit[]>();
  const free: Unit[] = [];
  // The shares are of all the side's squads of the kinds that screen, whatever they do now: a draw by another planner
  // does not shrink the screens' share (it would free screen squads for the next draw).
  let pool = 0;
  for (const u of world.unitsOf(f.id)) {
    if (u.hp > 0 && !u.fixed && SECTORS.screenKinds.includes(u.def.id)) pool++;
    const s = u.taskId !== undefined && u.opRole === 'line' ? byTask.get(u.taskId) : undefined;
    if (s) {
      // Taken by somebody else, broken, or its front can no longer hold the sector: struck off, the sector is short.
      // A squad that broke keeps its place for when it rallies (its sector counts it; `present` says who is really there).
      if (u.routing && u.hp > 0 && !u.manual && u.opRole === 'line' && lend.has(u.frontId) && world.time >= s.restUntil) { (on.get(s.id) ?? on.set(s.id, []).get(s.id)!).push(u); continue; }
      if (world.time < s.restUntil) strike(b, u, s.restWhy);
      else if (!dealable(u, lend)) strike(b, u, u.manual ? 'manual' : u.routing ? 'rout' : u.opRole !== 'line' ? `role:${u.opRole}` : u.spearhead ? 'spear' : u.behavior !== 'advance' && u.behavior !== 'rally' ? `beh:${u.behavior}` : 'notLend');
      else (on.get(s.id) ?? on.set(s.id, []).get(s.id)!).push(u);
      continue;
    }
    held.delete(u);
    screen.delete(u);
    if (u.taskId === undefined && dealable(u, lend) && u.hp >= u.def.maxHp * SECTORS.dealMinHp) free.push(u);
  }
  // Not dealt: a sector no front can hold, one that rests after a post nobody could reach, one a front's ordered line covers.
  const open = b.list.filter((s) => s.frontId !== null && world.time >= s.restUntil && !(s.lineId !== null && s.lineId < 0));
  for (const s of b.list) {
    s.host = null;
    s.assigned = 0;
    s.span = 1;
    if (!open.includes(s)) for (const u of on.get(s.id) ?? []) { strike(b, u, 'closed'); free.push(u); }
  }
  const share = f.command.finisher ? SECTORS.finishShareMax : f.command.homeThreat.active ? SECTORS.homeShareMax : SECTORS.screenShareMax;
  const screenMax = Math.min(pool, Math.max(SECTORS.minScreenSquads, Math.floor(pool * share)));
  // Coverage per squad: widened while the screens do not fit, narrowed again only with squads to spare.
  let cover = Math.min(SECTORS.maxCoverSectors, Math.max(1, b.cover));
  while (cover < SECTORS.maxCoverSectors && needOf(formGroups(open, cover)) > screenMax) cover++;
  while (cover > 1 && needOf(formGroups(open, cover - 1)) <= screenMax - SECTORS.narrowSpare) cover--;
  // Hysteresis: with squads already on the line, another coverage is taken only once it has been called for coverHoldS.
  if (cover !== b.cover && on.size > 0) {
    if (b.coverSince === 0) b.coverSince = world.time;
    if (world.time - b.coverSince < SECTORS.coverHoldS) cover = Math.min(SECTORS.maxCoverSectors, Math.max(1, b.cover));
    else b.coverSince = 0;
  } else b.coverSince = 0;
  b.cover = cover;
  const groups = formGroups(open, cover);
  // Squads stay where they are: a group keeps those already on its sectors, nearest its middle first.
  for (const g of groups) {
    const here = g.sectors.flatMap((s) => on.get(s.id) ?? []).sort((p, q) => dist(p.pos, midOf(g)) - dist(q.pos, midOf(g)) || p.id - q.id);
    const want = cover === 1 && g.sectors.length === 1 ? Math.max(g.need, hostOf(g).desired) : g.need;
    // Surplus goes back to its front, but not before it has been here minStayS (a threat that comes and goes does not shuttle squads).
    const stay = (u: Unit, i: number): boolean => i < want || (i < SECTORS.maxSquads && world.time - (b.joined[u.id] ?? -Infinity) < SECTORS.minStayS);
    g.squads = here.filter(stay);
    for (const u of here.filter((u, i) => !stay(u, i))) { strike(b, u, 'surplus'); free.push(u); }
  }
  const take = (g: Group): boolean => {
    const host = hostOf(g);
    let best = -1;
    let bd = Infinity;
    for (let i = 0; i < free.length; i++) {
      const d = dist(free[i].pos, host.mid) + (free[i].frontId === host.frontId ? 0 : SECTORS.transferPenaltyM);
      if (d < bd) { bd = d; best = i; }
    }
    if (best < 0) return false;
    g.squads.push(free.splice(best, 1)[0]);
    return true;
  };
  // 1. The screens, the sector with the most enemy opposite first; the screens' share of the squads is the limit.
  let used = groups.reduce((n, g) => n + Math.min(g.squads.length, g.need), 0);
  const byThreat = [...groups].sort((p, q) => q.sectors.reduce((n, s) => n + s.enemy, 0) - p.sectors.reduce((n, s) => n + s.enemy, 0) || hostOf(p).ord - hostOf(q).ord);
  for (let round = 0; round < SECTORS.maxSquads; round++) {
    for (const g of byThreat) {
      if (g.squads.length > round || g.squads.length >= g.need || used >= screenMax) continue;
      if (take(g)) used++;
    }
  }
  // Screens still empty and nobody free: squads come back from the HQ's occupation detachments (an attack is funded after the screens).
  if (free.length === 0 && used < screenMax && byThreat.some((g) => g.squads.length < g.need)) {
    const out = world.unitsOf(f.id).filter((u) => u.hp > 0 && u.opRole === 'occupy' && !u.manual && !u.routing && SECTORS.screenKinds.includes(u.def.id) && lend.has(u.frontId) && taskOf(f, u)?.owner !== 'rear');
    for (let k = 0; k < SECTORS.reclaimPerThink && out.length > 0; k++) {
      const g = byThreat.find((x) => x.squads.length < x.need);
      if (!g || used >= screenMax) break;
      out.sort((p, q) => dist(q.pos, midOf(g)) - dist(p.pos, midOf(g)) || q.id - p.id);
      const u = out.pop()!;
      leaveTask(f, u, 'recalled');
      u.opRole = 'line';
      u.opObjective = null;
      u.opTarget = null;
      g.squads.push(u);
      used++;
    }
  }
  // 2. Strength against the enemy opposite, with every screen standing and every sector its own.
  if (cover === 1 && groups.every((g) => g.squads.length >= g.need)) {
    let total = groups.reduce((n, g) => n + g.squads.length, 0);
    const cap = Math.floor(pool * SECTORS.defenceShareMax);
    const short = groups.filter((g) => g.sectors.length === 1).sort((p, q) => hostOf(q).enemy - hostOf(p).enemy || hostOf(p).ord - hostOf(q).ord);
    for (const g of short) while (g.squads.length < hostOf(g).desired && total < cap && take(g)) total++;
  }
  // The squads join their host sector's task (and its front); a sector learns who covers it.
  for (const g of groups) {
    const host = hostOf(g);
    const t = f.command.tasks.list.find((x) => x.id === host.taskId);
    g.squads.forEach((u, i) => {
      if (t && u.taskId !== t.id) { joinTask(t, u); countSector(held.has(u) ? 'moved' : 'joined'); }
      b.joined[u.id] ??= world.time;
      if (u.behavior === 'rally') u.behavior = 'advance';
      held.add(u);
      // The first `need` are the screen nobody draws on; the rest are the sector's strength against what stands opposite.
      if (i < g.need) screen.add(u);
      else screen.delete(u);
    });
    host.assigned = g.squads.length;
    const ids = new Set(g.squads.map((u) => u.id));
    for (const s of g.sectors) {
      s.host = g.squads.length > 0 ? host.id : null;
      s.span = g.sectors.length;
      if (s !== host) s.posts = {};
      else for (const id of Object.keys(s.posts)) if (!ids.has(Number(id))) delete s.posts[Number(id)];
    }
    if (g.squads.length > 0) placePosts(world, f, b, g);
  }
  for (const s of b.list) if (!open.includes(s)) s.posts = {};
  const alive = new Set(world.unitsOf(f.id).filter((u) => u.hp > 0 && held.has(u)).map((u) => u.id));
  for (const id of Object.keys(b.joined)) if (!alive.has(Number(id))) delete b.joined[Number(id)];
  b.attackForce = free.length;
}

// ---------------------------------------------------------------- posts

/** An own finished trench bay point within `r` of `p`, or null. */
function ownBay(world: World, owner: number, p: V2, r: number): V2 | null {
  let best: V2 | null = null;
  let bd = r;
  for (const w of trenchPieces(world)) {
    if (w.owner !== owner || w.progress < 1 || Math.abs(w.pos.x - p.x) > r + 30 || Math.abs(w.pos.z - p.z) > r + 30) continue;
    for (const q of bayPoints(w)) {
      const d = dist(q, p);
      if (d < bd) { bd = d; best = q; }
    }
  }
  return best;
}

/** Where a squad stands for the ideal point `at`: an own bay, else the best of a few spots by cover and height, where it can stand. */
function postFor(world: World, f: Faction, u: Unit, at: V2, facing: number, onLine: boolean): V2 | null {
  const t = world.terrain;
  const bay = ownBay(world, f.id, at, SECTORS.bayReachM);
  if (bay) return bay;
  const cf = Math.cos(facing);
  const sf = Math.sin(facing);
  let want = at;
  if (!onLine) {
    let bs = -Infinity;
    const h0 = t.heightAt(at.x, at.z);
    for (const al of SECTORS.searchAlongM) for (const dp of SECTORS.searchDepthM) {
      const p = { x: at.x - sf * al + cf * dp, z: at.z + cf * al + sf * dp };
      if (!t.inBounds(p.x, p.z)) continue;
      const score = SECTORS.wCover * t.coverAt(p.x, p.z) + SECTORS.wHeightPerM * (t.heightAt(p.x, p.z) - h0) - SECTORS.wShiftPerM * Math.hypot(al, dp);
      if (score > bs) { bs = score; want = p; }
    }
  }
  for (const back of [0, ...SECTORS.backStepsM]) {
    const p = back === 0 ? want : { x: at.x - cf * back, z: at.z - sf * back };
    if (!t.inBounds(p.x, p.z)) continue;
    const sp = standPoint(world, u, p, { withinM: SECTORS.postWithinM });
    if (sp.verdict !== 'unreachable') return sp.point;
  }
  return null;
}

/** The squads of a group spread along its sectors: equal shares of the line, each on a post it can reach. */
function placePosts(world: World, f: Faction, b: SectorBoard, g: Group): void {
  const host = hostOf(g);
  const drawn = host.lineId !== null && host.lineId > 0 ? defenceLines(null, f).find((l) => l.id === host.lineId) : undefined;
  const line: V2[] = [];
  for (const s of g.sectors) for (const p of s.pts) if (line.length === 0 || dist(line[line.length - 1], p) > 1) line.push(p);
  const len = polyLen(line);
  const arc = (p: V2): number => {
    let bi = 0;
    let bd = Infinity;
    line.forEach((q, i) => { const d = dist(p, q); if (d < bd) { bd = d; bi = i; } });
    return bi;
  };
  const order = [...g.squads].sort((p, q) => arc(host.posts[p.id] ?? p.pos) - arc(host.posts[q.id] ?? q.pos) || p.id - q.id);
  const n = order.length;
  order.forEach((u, j) => {
    const on = pointAlong(line, ((j + 0.5) / n) * len);
    // A drawn defence line is stood on; the computed line is stood behind.
    const proj = drawn ? nearestOn(on, drawn.points) : null;
    const lean = host.river === 'none' ? SECTORS.leanM : SECTORS.riverLeanM;
    const at = proj ?? { x: on.x - Math.cos(host.facing) * lean, z: on.z - Math.sin(host.facing) * lean };
    const cur = host.posts[u.id];
    if (cur && dist(cur, at) <= SECTORS.postKeepM) {
      const bay = ownBay(world, f.id, cur, digSlotReachM());
      if (bay) host.posts[u.id] = bay;
      return;
    }
    const post = postFor(world, f, u, at, host.facing, !!proj);
    if (post) {
      host.posts[u.id] = post;
      delete b.stood[u.id];
      return;
    }
    // Nobody of this class can stand there: the squad goes back to its front, the sector rests and says why.
    delete host.posts[u.id];
    strike(b, u, 'noPost');
    host.assigned--;
    host.restUntil = world.time + SECTORS.unreachableRestS;
    host.restWhy = 'unreachable';
    host.reason = 'unreachable';
  });
}

function nearestOn(p: V2, pts: readonly V2[]): V2 {
  let best = pts[0];
  let bd = Infinity;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const c = pts[i];
    const vx = c.x - a.x;
    const vz = c.z - a.z;
    const l2 = vx * vx + vz * vz;
    const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.z - a.z) * vz) / l2)) : 0;
    const q = { x: a.x + vx * t, z: a.z + vz * t };
    const d = dist(p, q);
    if (d < bd) { bd = d; best = q; }
  }
  return { ...best };
}

// ---------------------------------------------------------------- dig-in

/** Squads that stood on their post `digAfterS` dig a short level-1 trench there, for SECTORS.autoDigCostP (nothing). */
function digIn(world: World, f: Faction, b: SectorBoard): void {
  let starts = 0;
  const squads = sectorUnits(world, f);
  for (const s of b.list) {
    for (const u of squads.get(s.id) ?? []) {
      const post = s.posts[u.id];
      if (!post || u.moving || dist(u.pos, post) > SECTORS.standM) { delete b.stood[u.id]; continue; }
      const since = (b.stood[u.id] ??= world.time);
      if (!SECTOR_AB.digIn || world.time - since < SECTORS.digAfterS || u.def.kind !== 'infantry' || u.moraleState !== 'normal' || jobOf(world, u) !== null) continue;
      // A bay begun here (its own or a mate's) is finished first; a squad with a finished bay and none begun is dug in.
      const begun = world.forts.find((w) => w.owner === f.id && w.kind === 'trench' && w.hp > 0 && w.progress < 1 && dist(w.pos, post) <= digSlotReachM());
      if (begun) { assignJob(world, u, begun, 'front'); continue; }
      if (ownBay(world, f.id, post, digSlotReachM())) continue;
      if (starts >= SECTORS.digStartsPerThink || enemyNear(world, f.id, post, SECTORS.digEnemyM)) continue;
      const h = SECTORS.digLenM / 2;
      const ax = -Math.sin(s.facing) * h;
      const az = Math.cos(s.facing) * h;
      const bays = traceOnWorld(world, { x: post.x - ax, z: post.z - az }, { x: post.x + ax, z: post.z + az }, s.facing)
        .flatMap((r) => r.slice(1).map((e, i) => [r[i], e] as const)).filter(([p, q]) => !bayExists(world, p, q));
      // No ground for a trench here: looked at again after another `digAfterS`.
      b.stood[u.id] = world.time;
      if (bays.length === 0) continue;
      const cost = bays.reduce((sum, [p, q]) => sum + SECTORS.autoDigCostP * (dist(p, q) / WORKS.trench.length), 0) * (world.data.rules.proposed_defaults.army_scale ?? 1);
      if (cost > 0 && (f.p < cost || !trySpend(f, cost, 0).ok)) continue;
      let first: ReturnType<typeof addBay> | null = null;
      for (const [p, q] of bays) {
        const fort = addBay(world, f.id, p, q, s.facing);
        markDigIn(world, fort);
        if (!first || dist(fort.pos, post) < dist(first.pos, post)) first = fort;
      }
      if (first) {
        // Its post is the bay it digs (fieldworks.digsFromSlot keeps a rifle squad to bays at its slot).
        s.posts[u.id] = { ...first.pos };
        assignJob(world, u, first, 'front');
        starts++;
      }
    }
  }
}

// ---------------------------------------------------------------- report

function report(world: World, f: Faction, b: SectorBoard): void {
  const byId = new Map(b.list.map((s) => [s.id, s]));
  const tasks = new Map(f.command.tasks.list.map((t) => [t.id, t]));
  for (const s of b.list) {
    let present = 0;
    for (const u of world.spatial.queryOwners(s.mid.x, s.mid.z, s.lengthM / 2 + SECTORS.coverRadiusM, 1 << f.id)) {
      if (combat(u) && nearestVertexM(u.pos, s.pts) <= SECTORS.coverRadiusM) present++;
    }
    s.present = present;
    const host = s.host === null ? undefined : byId.get(s.host);
    const need = Math.max(1, Math.ceil(s.required));
    if (s.lineId !== null && s.lineId < 0) {
      // A front's ordered line runs here: that front mans it, the sector only reports.
      s.state = present >= need ? 'manned' : present > 0 ? 'thin' : 'unmanned';
      s.reason = present > 0 ? '' : 'noForce';
    } else if (!host || host.assigned <= 0) {
      s.state = 'unmanned';
      s.reason = world.time < s.restUntil ? s.restWhy : 'noForce';
    } else if (b.cover > 1 && s.span > 1) {
      s.state = 'stretched';
      s.reason = 'stretched';
    } else if (host !== s) {
      s.state = 'manned'; // a river watch shared with its neighbour
      s.reason = '';
    } else {
      s.state = s.assigned >= need && (b.cover > 1 || s.assigned >= s.desired) ? 'manned' : 'thin';
      s.reason = '';
    }
    const t = tasks.get(s.taskId);
    if (!t) continue;
    t.need = need;
    t.assigned = s.assigned;
    t.risk = s.enemy / (s.enemy + Math.max(1, s.assigned) * 100 + 1);
    setTask(t, s.state === 'unmanned' ? 'blocked' : 'active', s.reason);
  }
}

// ---------------------------------------------------------------- the think

function clear(world: World, f: Faction): void {
  const b = f.command.sectors;
  if (!b || (b.list.length === 0 && Object.keys(b.stood).length === 0)) return;
  const ids = new Set(b.list.map((s) => s.taskId));
  for (const u of world.unitsOf(f.id)) if (u.taskId !== undefined && ids.has(u.taskId)) strike(b, u);
  f.command.tasks.list = f.command.tasks.list.filter((t) => t.kind !== 'sector');
  f.command.sectors = createSectorBoard();
}

/** Every front think of `f` (fronts.thinkFronts, before the fronts plan): cut, budget, posts, dig-in, report. */
export function thinkSectors(world: World, f: Faction): void {
  if (!SECTOR_AB.on || !f.alive) return clear(world, f);
  const b = boardOf(f);
  if (world.time >= b.cutAt) {
    const runs = frontRuns(world, f.id);
    recut(world, f, b, runs);
    b.cutAt = world.time + SECTORS.recutEveryS;
    let value = 0;
    let n = 0;
    for (const u of world.unitsOf(f.id)) if (u.hp > 0 && SECTORS.screenKinds.includes(u.def.id)) { value += u.def.costP + u.def.costM; n++; }
    assignOwners(f, b);
    readThreat(world, f, b, n > 0 ? value / n : 100);
    const c = coverageOf(world, f.id, runs);
    b.coverage = c.share;
    b.lengthM = c.lengthM;
  }
  if (dealsFor(f)) {
    budget(world, f, b);
    digIn(world, f, b);
    b.postsOf = {};
    for (const s of b.list) for (const id of Object.keys(s.posts)) {
      const u = world.units.get(Number(id));
      if (u) (b.postsOf[u.frontId] ??= {})[u.id] = s.posts[u.id];
    }
  } else {
    b.postsOf = {};
    for (const s of b.list) { s.host = null; s.assigned = 0; s.posts = {}; }
    for (const u of world.unitsOf(f.id)) if (held.has(u)) strike(b, u);
  }
  report(world, f, b);
}

// ---------------------------------------------------------------- what the fronts and other planners call

/** The posts of front `s`'s sector squads, laid over the slots its planner made (fronts.planFront). */
export function sectorSlots(f: Faction, s: Front, slots: Record<number, V2>): Record<number, V2> {
  if (!SECTOR_AB.on) return slots;
  let out = slots;
  const mine = f.command.sectors?.postsOf[s.id];
  if (mine) for (const id of Object.keys(mine)) {
    if (out === slots) out = { ...slots };
    out[Number(id)] = mine[Number(id)];
  }
  return out;
}

/** The sector `u` stands on, if any. */
export function sectorOf(f: Faction, u: Unit): Sector | undefined {
  if (!SECTOR_AB.on || u.taskId === undefined || u.opRole !== 'line') return undefined;
  return sectorsOf(f).find((s) => s.taskId === u.taskId);
}

/**
 * Another owner takes `u` now (a player's direct order, an attack axis, a detachment): the sector is told at once, its
 * task is `blocked` with the reason until the budget's next look fills it again. Harmless for a unit on no sector.
 */
export function leaveSector(f: Faction, u: Unit, reason: TaskReason = 'recalled'): void {
  const s = sectorOf(f, u);
  held.delete(u);
  screen.delete(u);
  if (!s) return;
  u.taskId = undefined;
  delete s.posts[u.id];
  if (f.command.sectors) delete f.command.sectors.stood[u.id];
  s.assigned = Math.max(0, s.assigned - 1);
  const t = f.command.tasks.list.find((x) => x.id === s.taskId);
  if (t) {
    t.assigned = s.assigned;
    if (s.assigned < Math.max(1, Math.ceil(s.required))) setTask(t, 'blocked', reason);
  }
}

/** Sectors whose middle lies within `withinM` of the polyline `pts` (an attack axis's tail, a drawn line). */
export function sectorsNear(f: Faction, pts: readonly V2[], withinM: number): Sector[] {
  return sectorsOf(f).filter((s) => polyDist(s.mid, pts) <= withinM);
}

/**
 * The attack force: what the budget leaves after the screens. Line units of `f` (any arm) that are on no sector's
 * screen, not under a manual order and not broken; `near` + `withinM` narrow it to a place (nearest first).
 */
export function attackForce(world: World, f: Faction, near?: V2, withinM = Infinity): Unit[] {
  const out = world.unitsOf(f.id).filter((u) => u.hp > 0 && !u.fixed && u.opRole === 'line' && !u.manual && !u.spearhead && !u.routing && u.primary !== null
    && u.def.id !== 'supply_truck' && !isCommander(u.def) && !onScreen(u) && (!near || dist(u.pos, near) <= withinM));
  return near ? out.sort((p, q) => dist(p.pos, near) - dist(q.pos, near) || p.id - q.id) : out;
}

/** Heading a sector squad faces at its post (toward the enemy), or null for a unit on no sector. */
export function sectorFacing(f: Faction, u: Unit): number | null {
  return sectorOf(f, u)?.facing ?? null;
}
