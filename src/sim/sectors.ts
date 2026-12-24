import type { EnvelopPhase } from './envelopTable';
import { fetching } from './rocketTeam';
import { defenceLines, onDrawnLine, polyDist } from './drawnOrders';
import { addBay, bayExists, bayWorkSeconds, digSlotReachM, markDigIn, traceOnWorld } from './fieldworks';
import { isCombatant } from './formulas';
import { enemyDistance } from './frontai';
import { boundOrder } from './frontref';
import { trySpend } from './economy';
import { countSector, FRONTAGE, onScreen, onSector, reserveLent, SECTOR_AB, sectorHeld, sectorScreen, SECTORS } from './sectorTable';
import { contact, restand, shifted } from './sectorContact';
import { clearDefence, detect, reservePosts, thinkReserves } from './defence';
import { DEFENCE, DEFENCE_AB, threatLevel } from './defenceTable';
import { cutRun, frontRuns, nearestVertexM, placeMap, pointAlong, polyLen, type FrontRun } from './sectorLine';
import { BOLD } from './hqOps';
import { standPoint } from './standPoint';
import { atPost, atQuota, gunFree, gunTaken, keeps, SUPPORT, supportClass, type SupportClass } from './supportPosts';
import { onRelease, transfer, worksOf } from './unitIntent';
import { cutAt } from './supplyState';
import { teamOffsets, undeploy } from './squadFrontage';
import { enemyNear, jobOf } from './structures';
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
  /**
   * Where it is stood (sectorContact.ts): the cut line moved `shiftM` along `facing` (+ toward the enemy: our troops
   * have gone ahead; - back: fallen back, or pushed back). `stand` / `standMid` are `pts` / `mid` so moved.
   */
  shiftM: number;
  stand: V2[];
  standMid: V2;
  /** No move forward before this; when it last fell back. */
  holdUntil: number;
  fellAt: number;
  /** The rearguard of the last fall-back: squad `id` stands at `at` until `until` (nameRearguard; id -1: none was named). */
  rear?: { id: number; at: V2; until: number; fellAt: number } | null;
  /** Value of our troops round it, and what that makes of the enemy opposite: 0 nothing, 1 threatened (the block's reserve comes), 2 outmatched (it falls back). */
  own: number;
  threat: 0 | 1 | 2;
  /** The defender's ladder (defence.ts): squads above the screen wanted on its line; the threat whose shoulder it is (0: none) and the shift it does not go behind; its refused flank (m; > 0 at its b end, < 0 at its a end). */
  thicken: number;
  shoulder: number;
  shoulderFloor: number;
  refuse: number;
}

/** An operation of the HQ (sectorAxis.ts): one parent task and its child axis tasks. */
export interface AxisOp {
  readonly id: number;
  readonly taskId: number;
  kind: 'single' | 'pincer' | 'envelop';
  arms: number[];
  junction: V2;
  state: 'forming' | 'breaking' | 'closing' | 'closed' | 'reducing' | 'done' | 'failed';
  since: number;
  stateAt: number;
  startedAt: number;
  closedAt: number;
  readonly ordered: boolean;
  /**
   * The grand envelopment (envelop.ts): its phase (for the player's view), the ring tail - breakthrough - junction -
   * breakthrough - tail, the enemy units known inside (now, at most since it was sealed, when the number last fell),
   * the standing parties of the ring, where the inner arms are aimed.
   */
  phase?: EnvelopPhase;
  ring?: V2[];
  trapped?: number;
  trapped0?: number;
  trappedAt?: number;
  posts?: number[];
  aim?: V2;
}

export interface SectorBoard {
  seq: number;
  ops: AxisOp[];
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
  /** Local reserves: unit id -> the sector it stands behind (its task); and its post there. */
  reserves: Record<number, number>;
  resPosts: Record<number, V2>;
  contactAt: number;
  /** Unit id -> the bays its teams dig; when the dig last ran. */
  bays: Record<number, number[]>;
  /** Block (its middle sector's id) -> the threatened sector its reserve went to, and until when it stays. */
  resHot: Record<number, { sector: number; until: number }>;
  dugAt: number;
  /** No new HQ attack axis before this (sectorAxis.ts). */
  axisNextAt: number;
  /** hqOps: when the HQ next looks for a line of communication to reopen. */
  reopenAt?: number;
  /** The fronts hold for the HQ's operations until this (sectorAxis.frontMayAttack). */
  opsUntil?: number;
  /** hqOps.ts: the entry sector of the live main effort (economy of force on the quiet blocks away from it), and what the probes saw. */
  /** hqOps.BOLD: the side's boldness at the HQ's last look (sectorAxis.boldness). */
  bold?: number;
  mainSector?: number;
  probes?: Record<number, { at: number; enemy: number }>;
  /** Support weapons: unit id -> the sector it supports, and its place there (sectors.support). */
  support?: Record<number, number>;
  supPosts?: Record<number, V2>;
  /** ...its seat there (the number of its place among the sector's weapons of its class), since when, and the stand middle its post was laid for (tenure: supportPosts.keeps). */
  supSeats?: Record<number, { sector: number; i: number; since: number; mid: V2 }>;
  /** Share of the front's length with a friendly combat unit within the cover radius, its length (m), squads left for attacks. */
  coverage: number;
  lengthM: number;
  attackForce: number;
}

export const createSectorBoard = (): SectorBoard => ({ seq: 1, ops: [], list: [], cutAt: 0, sig: '', cover: 1, stood: {}, postsOf: {}, joined: {}, coverSince: 0, reserves: {}, resPosts: {}, resHot: {}, bays: {}, dugAt: 0, contactAt: 0, axisNextAt: 0, coverage: 1, lengthM: 0, attackForce: 0 });

// A mission of higher priority, a detachment's planner or the player took a sector squad (unitIntent.transfer): it is
// off the sector's roll AT ONCE and the sector's task says why it is short (leaveSector); the budget's next look fills it again.
const sideOf = new WeakMap<Unit, Faction>();
onRelease('sector', (u: Unit, reason: string) => {
  // (the sector's own writes carry the reasons `sector` / `struck`: nobody is to be told)
  if (reason === 'sector' || reason === 'struck') return;
  const f = sideOf.get(u);
  countSector(`taken:${reason}`);
  if (f) leaveSector(f, u, 'recalled');
  else { u.taskId = undefined; undeploy(u); }
});
/** The sector's own word that `u` is no longer its (not a take by somebody else: nobody is to be told). */
function dropIntent(u: Unit): void {
  if (u.intent?.owner !== 'sector') return;
  transfer(u, null, 'struck');
}

/** Squads on a sector, and those of them that are a sector's screen (no other planner draws these). Rebuilt every look. */
const held = sectorHeld;
const screen = sectorScreen;
export { onScreen, onSector };

const boardOf = (f: Faction): SectorBoard => (f.command.sectors ??= createSectorBoard());

/** The faction's sectors (data for the UI, the lab and the drawn orders). */
export const sectorsOf = (f: Faction): readonly Sector[] => f.command.sectors?.list ?? [];

/** Does the budget deal this side's squads? An AI always; the player's while the auto-HQ is on. Sectors are cut and reported either way. */
const dealsFor = (f: Faction): boolean => !f.isPlayer || f.autoCommand;

const combat = (u: Unit): boolean => u.hp > 0 && !u.routing && u.primary !== null && isCombatant(u.def);

// ---------------------------------------------------------------- coverage

/**
 * Share of `faction`'s front length that has a friendly combat unit within SECTORS.coverRadiusM (1 = no gap; also 1
 * when it has no front). Reads the line and the units only, so it measures the same thing with the mechanism off.
 */
export function frontCoverage(world: World, faction: number): number {
  const list = SECTOR_AB.on ? world.factions[faction]?.command.sectors?.list : undefined;
  // With sectors: along the lines they are stood on (the line at contact); without: along the edge of the holdings.
  return list && list.length > 0 ? standCoverage(world, faction, list) : coverageOf(world, faction, frontRuns(world, faction)).share;
}

function standCoverage(world: World, f: number, list: readonly Sector[]): number {
  let all = 0;
  let ok = 0;
  for (const s of list) for (const p of s.stand) {
    all++;
    if (world.spatial.findOwner(p.x, p.z, SECTORS.coverRadiusM, 1 << f, combat)) ok++;
  }
  return all > 0 ? ok / all : 1;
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
  // The water in front, looked for from the middle and from both ends (a ford off the middle is a ford all the same).
  // FORDABLE water (Ground.Ford) is a way over for infantry: the stretch needs a real screen (`crossing`); deep
  // water only a thin watch. (The ford watch points of terrainai.crossings say the same; this is the ground itself.)
  for (const from of [mid, pts[0], pts[pts.length - 1]]) {
    for (let d = 0; d <= SECTORS.riverLookM; d += 20) {
      const x = from.x + Math.cos(facing) * d;
      const z = from.z + Math.sin(facing) * d;
      if (!t.inBounds(x, z)) break;
      const g = t.groundAt(x, z);
      if (g === Ground.Ford) return 'crossing';
      if (g === Ground.Water) { water = true; break; }
    }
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
  restand(s);
  s.required = s.river === 'watch' ? SECTORS.screenSquads * SECTORS.riverWatchMul : SECTORS.screenSquads + (s.river === 'crossing' ? SECTORS.crossingExtra : 0);
}

const sectorUnitsOf = (world: World, f: Faction, s: Sector): Unit[] => world.unitsOf(f.id).filter((u) => u.hp > 0 && u.taskId === s.taskId && u.opRole === 'line');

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
  delete b.reserves[u.id];
  delete b.resPosts[u.id];
  undeploy(u);
  dropIntent(u);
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
      assigned: 0, present: 0, enemy: 0, state: 'unmanned', reason: 'noForce', host: null, posts: {}, restUntil: 0, restWhy: 'unreachable', span: 1, ord: 0, shiftM: 0, stand: pts, standMid: mid, holdUntil: 0, fellAt: -1e9, own: 0, threat: 0, thicken: 0, shoulder: 0, shoulderFloor: 0, refuse: 0,
    };
    if (old) taken.add(old);
    shape(world, f, s, pts);
    // The task is put up again at the new place (its position is part of the contract); the squads go with it.
    const cur = old ? tasks.list.find((x) => x.id === old.taskId && x.kind === 'sector') : undefined;
    if (cur) {
      Object.assign(cur, { pos: { ...s.standMid }, need: Math.max(1, Math.ceil(s.required)) });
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

/** Which sectors a defence line covers (a player-drawn one to man, a front's ordered line). */
function readLines(f: Faction, b: SectorBoard): void {
  const drawn = defenceLines(null, f).filter((l) => l.man && l.points.length > 1);
  const ordered = f.fronts.filter((x) => boundOrder(x) && x.line && (x.order.kind === 'defend' || x.order.kind === 'fortify'));
  for (const s of b.list) {
    const dl = drawn.find((l) => polyDist(s.mid, l.points) <= SECTORS.drawnSnapM);
    const ol = dl ? undefined : ordered.find((x) => polyDist(s.mid, [x.line!.a, x.line!.b]) <= SECTORS.coverLineM);
    s.lineId = dl ? dl.id : ol ? -1 - ol.id : null;
  }
}

/** The strength wanted against the enemy opposite (sectorContact.contact read it). */
function readThreat(b: SectorBoard, squadValue: number): void {
  for (const s of b.list) {
    const need = Math.max(1, Math.ceil(s.required));
    const raw = (s.enemy * SECTORS.desiredRatio) / Math.max(1, squadValue);
    const want = Math.max(need, Math.min(SECTORS.maxSquads, Math.ceil(raw)));
    // Up at once, down only once the estimate is clearly lower (desiredDownMargin of a squad): a threat that flickers does not shuttle squads.
    if (want >= s.desired || raw < s.desired - 1 - SECTORS.desiredDownMargin) s.desired = want;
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

/** Squads above the screen the ladder wants on the group's line. */
const thickOf = (g: Group): number => (DEFENCE_AB.on ? g.sectors.reduce((n, s) => n + (s.thicken ?? 0), 0) : 0);
const needOf = (gs: readonly Group[]): number => gs.reduce((n, g) => n + g.need, 0);
const hostOf = (g: Group): Sector => g.sectors[Math.floor((g.sectors.length - 1) / 2)];
const midOf = (g: Group): V2 => hostOf(g).mid;

/** A line squad that may be dealt to a sector. */
/** A lent squad of the operational reserve that the budget deals: the reserve is told (unitIntent.transfer), the squad is the sector's. */
function fromReserve(u: Unit): void {
  if (u.intent && u.intent.owner === 'reserve') { transfer(u, null, 'sector'); countSector('dealtFromReserve'); }
}

function dealable(u: Unit, lend: ReadonlySet<number>): boolean {
  return u.hp > 0 && !u.fixed && u.opRole === 'line' && !u.manual && !u.spearhead && !u.routing && !u.rail && (u.behavior === 'advance' || u.behavior === 'rally')
    && SECTORS.screenKinds.includes(u.def.id) && lend.has(u.frontId) && !onDrawnLine(u);
}

function budget(world: World, f: Faction, b: SectorBoard): void {
  // A front under the player's binding order keeps its squads.
  const lend = new Set(f.fronts.filter((s) => !boundOrder(s)).map((s) => s.id));
  const byTask = new Map<number, Sector>(b.list.map((s) => [s.taskId, s]));
  const on = new Map<number, Unit[]>();
  const free: Unit[] = [];
  let resOn: Unit[] = [];
  // The shares are of all the side's squads of the kinds that screen, whatever they do now: a draw by another planner
  // does not shrink the screens' share (it would free screen squads for the next draw).
  let pool = 0;
  for (const u of world.unitsOf(f.id)) {
    if (u.hp > 0 && !u.fixed && SECTORS.screenKinds.includes(u.def.id)) pool++;
    // Another mission's unit (an operational reserve, an arm): not the budget's to deal or to unmark.
    if (u.intent && u.intent.owner !== 'sector') {
      // (hqOps: a lent squad of the operational reserve is the budget's to deal too; it leaves the reserve when it is dealt: fromReserve)
      if (SECTOR_AB.ops && u.intent.owner === 'reserve' && reserveLent.has(u) && dealable(u, lend) && u.hp >= u.def.maxHp * SECTORS.dealMinHp) free.push(u);
      continue;
    }
    const s = u.taskId !== undefined && u.opRole === 'line' ? byTask.get(u.taskId) : undefined;
    if (s && b.reserves[u.id] !== undefined) {
      if (dealable(u, lend) || (u.routing && !u.manual && lend.has(u.frontId))) resOn.push(u);
      else strike(b, u, 'reserveTaken');
      continue;
    }
    if (s) {
      // Taken by somebody else, broken, or its front can no longer hold the sector: struck off, the sector is short.
      // A squad that broke keeps its place for when it rallies (its sector counts it; `present` says who is really there).
      if (u.routing && u.hp > 0 && !u.manual && u.opRole === 'line' && lend.has(u.frontId) && world.time >= s.restUntil) { (on.get(s.id) ?? on.set(s.id, []).get(s.id)!).push(u); continue; }
      if (world.time < s.restUntil) strike(b, u, s.restWhy);
      else if (!dealable(u, lend)) strike(b, u, u.manual ? 'manual' : u.routing ? 'rout' : u.opRole !== 'line' ? `role:${u.opRole}` : u.spearhead ? 'spear' : u.behavior !== 'advance' && u.behavior !== 'rally' ? `beh:${u.behavior}` : 'notLend');
      else (on.get(s.id) ?? on.set(s.id, []).get(s.id)!).push(u);
      continue;
    }
    if (b.support?.[u.id] !== undefined) continue; // (a sector's support weapon: sectors.support keeps it)
    dropIntent(u);
    held.delete(u);
    screen.delete(u);
    undeploy(u);
    if (u.taskId === undefined && dealable(u, lend) && !fetching(world, u) && u.hp >= u.def.maxHp * SECTORS.dealMinHp) free.push(u);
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
    // Strength above the screen stands behind the line (the block's reserve, below), except where a threat is confirmed:
    // there the ladder puts squads on the line itself (defence.ts, rung a).
    const want = g.need + thickOf(g);
    // Surplus goes back to its front, but not before it has been here minStayS (a threat that comes and goes does not shuttle squads).
    const stay = (u: Unit, i: number): boolean => i < want || (i < SECTORS.maxSquads && world.time - (b.joined[u.id] ?? -Infinity) < SECTORS.minStayS);
    g.squads = here.filter(stay);
    for (const u of here.filter((u, i) => !stay(u, i))) { strike(b, u, 'surplus'); free.push(u); }
  }
  const thickCap = Math.floor(pool * DEFENCE.threatShareMax);
  // THE TRACE (stage D, read through supplyState.cutAt): no new squad is dealt into ground that is cut off from home —
  // the sector's stand line and the ground behind it both. Who stands there already is its pocket's (pocketCommand.ts);
  // the way back in is the relief / the counter-stroke, not the budget.
  const cutGround = (s: Sector): boolean => cutAt(world, f.id, s.standMid) && cutAt(world, f.id, shifted(s, s.standMid, -SECTORS.reserveBackM / 2));
  const take = (g: Group): boolean => {
    const host = hostOf(g);
    if (cutGround(host)) { countSector('dealRefused:cut'); return false; }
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
  // Screens still short: the reserves go on the line.
  for (const g of byThreat) {
    while (g.squads.length < g.need && resOn.length > 0) {
      resOn.sort((p, q) => dist(q.pos, midOf(g)) - dist(p.pos, midOf(g)) || q.id - p.id);
      const u = resOn.pop()!;
      delete b.reserves[u.id];
      delete b.resPosts[u.id];
      g.squads.push(u);
    }
  }
  // 1b. THICKEN (the defender's ladder): the threatened sectors and their neighbours get squads above the screen, from
  //     the free squads first, then from the reserves of blocks no threat touches (never from a screen).
  if (cover === 1) {
    const hotBlock = (u: Unit): boolean => { const c = b.list.find((s) => s.id === b.reserves[u.id]); return !!c && b.list.some((s) => s.thicken > 0 && Math.abs(b.list.indexOf(s) - b.list.indexOf(c)) <= 1); };
    let onLine = groups.reduce((n, g) => n + g.squads.length, 0);
    for (const g of byThreat) {
      const want = g.need + thickOf(g);
      while (g.squads.length < want && onLine + resOn.length < thickCap) {
        if (take(g)) { onLine++; countSector('thickened'); continue; }
        const quiet = resOn.filter((u) => !hotBlock(u)).sort((p, q) => dist(q.pos, midOf(g)) - dist(p.pos, midOf(g)) || q.id - p.id);
        const u = quiet.pop();
        if (!u) break;
        resOn = resOn.filter((x) => x !== u);
        delete b.reserves[u.id];
        delete b.resPosts[u.id];
        g.squads.push(u);
        onLine++;
        countSector('thickenedFromReserve');
      }
    }
  }
  // 2. DEPTH: with every screen standing, a local reserve behind each block of `reserveSpan` sectors that has known
  //    enemy opposite: the strength wanted there above the screens, standing `reserveBackM` behind the line. It goes
  //    to a threatened sector of its block (sectorContact.contact), and its posts are where the line falls back to.
  const full = cover === 1 && groups.every((g) => g.squads.length >= g.need);
  const blocks: Sector[][] = [];
  for (const s of open) {
    const last = blocks[blocks.length - 1];
    if (last && last.length < SECTORS.reserveSpan && adjacent(last[last.length - 1], s)) last.push(s);
    else blocks.push([s]);
  }
  const blockOf = new Map<number, Sector[]>();
  for (const bl of blocks) for (const s of bl) blockOf.set(s.id, bl);
  const resBy = new Map<Sector[], Unit[]>();
  for (const u of resOn) {
    const bl = full ? blockOf.get(b.reserves[u.id]) : undefined;
    if (bl) (resBy.get(bl) ?? resBy.set(bl, []).get(bl)!).push(u);
    else { strike(b, u, 'reserveGone'); free.push(u); }
  }
  if (full) {
    let res = [...resBy.values()].reduce((n, l) => n + l.length, 0);
    let total = groups.reduce((n, g) => n + g.squads.length, 0) + res;
    const cap = Math.floor(pool * (DEFENCE_AB.on && threatLevel(f) > 0 ? DEFENCE.threatShareMax : SECTORS.defenceShareMax));
    const resCap = Math.floor(pool * SECTORS.reserveShareMax);
    // ECONOMY OF FORCE (hqOps.ts): while the HQ's main effort lives, a quiet block away from its entry keeps no local reserve: its squads mass on the effort.
    const main = SECTOR_AB.ops && b.mainSector !== undefined ? b.list.findIndex((s) => s.id === b.mainSector) : -1;
    // (hqOps.BOLD: with a clear superiority the quiet blocks keep none whether a main effort lives or not)
    const boldly = BOLD.on && (b.bold ?? 0) >= BOLD.quietAt;
    const lent = (bl: Sector[]): boolean => (main >= 0 || boldly) && bl.every((s) => s.threat === 0 && s.thicken === 0 && s.shoulder === 0 && (boldly || Math.abs(b.list.indexOf(s) - main) > 1));
    const wantOf = (bl: Sector[]): number => (lent(bl) || cutGround(bl[Math.floor((bl.length - 1) / 2)]) ? 0 : Math.min(SECTORS.reserveMaxPerBlock, bl.reduce((n, s) => n + Math.max(0, s.desired - Math.max(1, Math.ceil(s.required))), 0)));
    for (const bl of [...blocks].sort((p, q) => q.reduce((n, s) => n + s.enemy, 0) - p.reduce((n, s) => n + s.enemy, 0))) {
      const centre = bl[Math.floor((bl.length - 1) / 2)];
      const want = wantOf(bl);
      let mine = resBy.get(bl) ?? [];
      // Surplus goes back to its front once it has been here minStayS.
      const keep = mine.filter((u, i) => i < want || world.time - (b.joined[u.id] ?? -Infinity) < SECTORS.minStayS);
      for (const u of mine) if (!keep.includes(u)) { strike(b, u, 'reserveSurplus'); free.push(u); res--; total--; }
      mine = keep;
      while (mine.length < want && total < cap && res < resCap && free.length > 0) {
        let best = 0;
        for (let i = 1; i < free.length; i++) if (dist(free[i].pos, centre.standMid) < dist(free[best].pos, centre.standMid)) best = i;
        mine.push(free.splice(best, 1)[0]);
        total++;
        res++;
      }
      const t = f.command.tasks.list.find((x) => x.id === centre.taskId);
      // Where it stands: behind the middle of its block; close behind the most threatened sector when one is.
      // (It stays there reserveHoldS after the threat has gone: a threat that flickers does not march it to and fro.)
      const was = b.resHot[centre.id];
      let hot = bl.filter((s) => s.threat > 0).sort((p, q) => q.enemy - p.enemy)[0];
      const held0 = was && world.time < was.until ? bl.find((s) => s.id === was.sector) : undefined;
      if (held0 && (!hot || hot.threat <= held0.threat || hot === held0)) hot = held0.threat > 0 || !hot ? held0 : hot;
      if (hot && hot.threat > 0) b.resHot[centre.id] = { sector: hot.id, until: world.time + SECTORS.reserveHoldS };
      else if (!hot) delete b.resHot[centre.id];
      const at0 = hot ?? centre;
      const back = hot ? SECTORS.reserveCloseM : SECTORS.reserveBackM;
      mine.forEach((u, i) => {
        fromReserve(u);
        if (t && u.taskId !== t.id) { joinTask(t, u); countSector(held.has(u) ? 'reserveMoved' : 'reserveJoined'); }
        sideOf.set(u, f);
        b.reserves[u.id] = centre.id;
        b.joined[u.id] ??= world.time;
        if (u.behavior === 'rally') u.behavior = 'advance';
        held.add(u);
        screen.add(u);
        const side = (i - (mine.length - 1) / 2) * SECTORS.reserveGapM;
        const m = shifted(at0, at0.standMid, -back);
        const at = { x: m.x - Math.sin(at0.facing) * side, z: m.z + Math.cos(at0.facing) * side };
        const cur = b.resPosts[u.id];
        if (cur && dist(cur, at) <= SECTORS.postKeepM) return;
        const post = postFor(world, f, u, at, at0.facing, false);
        if (post) { b.resPosts[u.id] = post; delete b.stood[u.id]; }
        else { strike(b, u, 'noPost'); free.push(u); }
      });
    }
  }
  // The squads join their host sector's task (and its front); a sector learns who covers it.
  for (const g of groups) {
    const host = hostOf(g);
    const t = f.command.tasks.list.find((x) => x.id === host.taskId);
    g.squads.forEach((u, i) => {
      fromReserve(u);
      if (t && u.taskId !== t.id) { joinTask(t, u); countSector(held.has(u) ? 'moved' : 'joined'); }
      sideOf.set(u, f);
      b.joined[u.id] ??= world.time;
      if (u.behavior === 'rally') u.behavior = 'advance';
      held.add(u);
      // The first `need` are the screen nobody draws on; the rest are the sector's strength against what stands opposite.
      if (i < g.need + thickOf(g)) screen.add(u);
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
  // (a lent squad the budget did not need stays the reserve's)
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

const EDGE_M = 12;

/** Where a squad stands for the ideal point `at`: an own bay, else the best of a few spots by cover and height, where it can stand. */
function postFor(world: World, f: Faction, u: Unit, want0: V2, facing: number, onLine: boolean): V2 | null {
  const t = world.terrain;
  // (A line along the map's edge: the point is kept on the map.)
  const at = { x: Math.max(EDGE_M, Math.min(t.width - EDGE_M, want0.x)), z: Math.max(EDGE_M, Math.min(t.depth - EDGE_M, want0.z)) };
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
  for (const s of g.sectors) for (const p of s.stand) if (line.length === 0 || dist(line[line.length - 1], p) > 1) line.push(p);
  const len = polyLen(line);
  const arc = (p: V2): number => {
    let bi = 0;
    let bd = Infinity;
    line.forEach((q, i) => { const d = dist(p, q); if (d < bd) { bd = d; bi = i; } });
    return bi;
  };
  const order = [...g.squads].sort((p, q) => arc(host.posts[p.id] ?? p.pos) - arc(host.posts[q.id] ?? q.pos) || p.id - q.id);
  const n = order.length;
  const lean = host.river === 'none' ? SECTORS.leanM : SECTORS.riverLeanM;
  // The ideal points: equal shares of the line. A drawn defence line is stood on; the computed line is stood behind.
  const ats = order.map((_, j) => {
    const on = pointAlong(line, ((j + 0.5) / n) * len);
    const proj = drawn ? nearestOn(on, drawn.points) : null;
    return { at: proj ?? { x: on.x - Math.cos(host.facing) * lean, z: on.z - Math.sin(host.facing) * lean }, onLine: !!proj };
  });
  // A squad keeps its post while it is within postKeepM of an ideal point nobody nearer holds (a squad more or less on
  // the sector does not move the others); the rest take the points left, in order along the line.
  const pairs: { u: Unit; j: number; d: number }[] = [];
  for (const u of order) {
    const cur = host.posts[u.id];
    if (cur) ats.forEach((a, j) => { const d = dist(cur, a.at); if (d <= SECTORS.postKeepM) pairs.push({ u, j, d }); });
  }
  pairs.sort((p, q) => p.d - q.d || p.u.id - q.u.id || p.j - q.j);
  const slotOf = new Map<Unit, number>();
  const taken = new Set<number>();
  for (const { u, j } of pairs) if (!slotOf.has(u) && !taken.has(j)) { slotOf.set(u, j); taken.add(j); }
  const kept = new Set(slotOf.keys());
  let next = 0;
  for (const u of order) {
    if (slotOf.has(u)) continue;
    while (taken.has(next)) next++;
    slotOf.set(u, next);
    taken.add(next);
  }
  order.forEach((u) => {
    const { at, onLine } = ats[slotOf.get(u)!];
    if (kept.has(u)) {
      const bay = ownBay(world, f.id, host.posts[u.id], digSlotReachM());
      if (bay) host.posts[u.id] = bay;
      return;
    }
    const post = postFor(world, f, u, at, host.facing, onLine);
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
  const dt = Math.min(6, Math.max(0, world.time - b.dugAt));
  b.dugAt = world.time;
  const seen = new Set<number>();
  for (const s of b.list) {
    for (const u of squads.get(s.id) ?? []) {
      const reserve = b.reserves[u.id] !== undefined;
      const post = reserve ? b.resPosts[u.id] : s.posts[u.id];
      if (!post || u.moving || dist(u.pos, post) > SECTORS.standM) { delete b.stood[u.id]; continue; }
      const since = (b.stood[u.id] ??= world.time);
      if (!SECTOR_AB.digIn || world.time - since < SECTORS.digAfterS || u.def.kind !== 'infantry' || u.moraleState !== 'normal' || jobOf(world, u) !== null) continue;
      seen.add(u.id);
      // Its bays are begun: every team digs its own (a third of the squad each), the squad stays deployed on its post.
      const mine = b.bays[u.id];
      if (mine) {
        for (const id of mine) {
          const w = world.fortById(id);
          if (w && w.hp > 0 && w.progress < 1) w.progress = Math.min(1, w.progress + dt / FRONTAGE.teams / bayWorkSeconds(w) * (u.def.id === 'engineer' ? 2 : 1));
        }
        const bay = ownBay(world, f.id, post, SECTORS.bayReachM);
        if (bay && dist(bay, post) > 0.5) { if (reserve) b.resPosts[u.id] = bay; else s.posts[u.id] = bay; }
        continue;
      }
      if (starts >= SECTORS.digStartsPerThink || enemyNear(world, f.id, post, SECTORS.digEnemyM)) continue;
      // One short bay per fire team, at the team's place along the squad's frontage (squadFrontage.ts).
      const tx = -Math.sin(s.facing);
      const tz = Math.cos(s.facing);
      const h = FRONTAGE.teamBayM / 2;
      const ids: number[] = [];
      let centre: ReturnType<typeof addBay> | null = null;
      let have = 0;
      for (const o of teamOffsets(FRONTAGE.frontageM)) {
        const c = { x: post.x + tx * o, z: post.z + tz * o };
        if (ownBay(world, f.id, c, digSlotReachM())) { have++; continue; }
        const segs = traceOnWorld(world, { x: c.x - tx * h, z: c.z - tz * h }, { x: c.x + tx * h, z: c.z + tz * h }, s.facing)
          .flatMap((r) => r.slice(1).map((e, i) => [r[i], e] as const)).filter(([p, q]) => !bayExists(world, p, q));
        const cost = segs.reduce((sum, [p, q]) => sum + SECTORS.autoDigCostP * (dist(p, q) / WORKS.trench.length), 0) * (world.data.rules.proposed_defaults.army_scale ?? 1);
        if (cost > 0 && (f.p < cost || !trySpend(f, cost, 0).ok)) continue;
        for (const [p, q] of segs) {
          const fort = addBay(world, f.id, p, q, s.facing);
          markDigIn(world, fort);
          ids.push(fort.id);
          if (!centre || dist(fort.pos, post) < dist(centre.pos, post)) centre = fort;
        }
      }
      // No ground for a trench here: looked at again after another `digAfterS`.
      b.stood[u.id] = world.time;
      if (ids.length === 0) { if (have >= FRONTAGE.teams) b.bays[u.id] = []; continue; }
      b.bays[u.id] = ids;
      starts++;
      // Its post is its middle bay.
      if (centre && dist(centre.pos, post) <= digSlotReachM()) { if (reserve) b.resPosts[u.id] = { ...centre.pos }; else s.posts[u.id] = { ...centre.pos }; }
    }
  }
  // A squad that left its post leaves its bays as they are (whoever stands there next digs on).
  for (const id of Object.keys(b.bays)) if (!seen.has(Number(id)) && b.stood[Number(id)] === undefined) delete b.bays[Number(id)];
}

// ---------------------------------------------------------------- report

function report(world: World, f: Faction, b: SectorBoard): void {
  const byId = new Map(b.list.map((s) => [s.id, s]));
  const tasks = new Map(f.command.tasks.list.map((t) => [t.id, t]));
  for (const s of b.list) {
    let present = 0;
    for (const u of world.spatial.queryOwners(s.standMid.x, s.standMid.z, s.lengthM / 2 + SECTORS.coverRadiusM, 1 << f.id)) {
      if (combat(u) && nearestVertexM(u.pos, s.stand) <= SECTORS.coverRadiusM) present++;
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
      s.state = s.assigned >= need ? 'manned' : 'thin'; // (strength above the screen is the block's reserve, behind the line)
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
  clearDefence(world, f);
  f.command.defence = undefined;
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
    readLines(f, b);
    contact(world, f, b.list, dealsFor(f));
    detect(world, f, b, dealsFor(f));
    b.contactAt = world.time + SECTORS.contactEveryS;
    readThreat(b, n > 0 ? value / n : 100);
    b.coverage = standCoverage(world, f.id, b.list);
    b.lengthM = runs.reduce((m, r) => m + r.lengthM, 0);
  } else if (world.time >= b.contactAt) {
    contact(world, f, b.list, dealsFor(f));
    detect(world, f, b, dealsFor(f));
    b.contactAt = world.time + SECTORS.contactEveryS;
  }
  if (dealsFor(f)) {
    budget(world, f, b);
    digIn(world, f, b);
    b.postsOf = {};
    for (const s of b.list) for (const id of Object.keys(s.posts)) {
      const u = world.units.get(Number(id));
      if (u) (b.postsOf[u.frontId] ??= {})[u.id] = s.posts[u.id];
    }
    for (const id of Object.keys(b.resPosts)) {
      const u = world.units.get(Number(id));
      if (u && u.hp > 0) (b.postsOf[u.frontId] ??= {})[u.id] = b.resPosts[u.id];
      else { delete b.resPosts[Number(id)]; delete b.reserves[Number(id)]; }
    }
    // The operational reserves and their counter-attacks (defence.ts); their places are laid like posts.
    thinkReserves(world, f, b, () => attackForce(world, f));
    reservePosts(f, b.postsOf);
    // A mission's units (an arm of an operation, a counter-stroke) go where their intent says: laid over their front's slots (unitIntent.ts).
    for (const u of world.unitsOf(f.id)) if (u.hp > 0 && u.intent && (u.intent.owner === 'axis' || u.intent.owner === 'counter' || u.intent.owner === 'arrow')) (b.postsOf[u.frontId] ??= {})[u.id] = u.intent.goal;
    // A rifle squad on its post is deployed over its frontage, facing the enemy (squadFrontage.ts); off it, it closes up.
    b.list.forEach((s, i) => nameRearguard(world, f, s, i, b.list));
    for (const s of b.list) for (const u of sectorUnitsOf(world, f, s)) {
      const post = s.posts[u.id] ?? b.resPosts[u.id];
      // The sector's intent reaches the squad (unitIntent.ts): hold the post; after a fall-back, withdraw to the new one
      // without stopping to fight; the block's reserve stands ready behind.
      if (post && (!u.intent || u.intent.owner === 'sector')) {
        const back = world.time < s.fellAt + SECTORS.fallHoldS && dist(u.pos, post) > SECTORS.standM * 2;
        // THE REARGUARD: one squad of a sector that falls back stands where it is for `rearguardS` and fights, then
        // follows (stance delay; the others go back without stopping, covered by it).
        const rear = back && s.rear && s.rear.id === u.id && world.time < s.rear.until ? s.rear : null;
        if (rear) {
          transfer(u, { owner: 'sector', missionId: s.taskId, goal: rear.at, successM: SECTORS.standM, stance: 'delay', mayHalt: 'free', holdUntil: rear.until, facing: s.facing }, 'sector');
          (b.postsOf[u.frontId] ??= {})[u.id] = rear.at;
        } else transfer(u, { owner: 'sector', missionId: s.taskId, goal: post, successM: SECTORS.standM, stance: back ? 'withdraw' : 'hold', mayHalt: back ? 'never' : 'free', holdUntil: 0, facing: s.facing }, 'sector');
      } else if (!post) dropIntent(u);
      if (post && u.def.kind === 'infantry' && !u.routing && dist(u.pos, post) <= FRONTAGE.deployWithinM) { u.frontageM = FRONTAGE.frontageM; u.frontDir = s.facing; }
      else undeploy(u);
    }
    support(world, f, b);
  } else {
    b.postsOf = {};
    b.reserves = {};
    b.resPosts = {};
    clearDefence(world, f);
    for (const s of b.list) { s.host = null; s.assigned = 0; s.posts = {}; }
    for (const u of world.unitsOf(f.id)) if (held.has(u)) strike(b, u);
  }
  report(world, f, b);
}

/**
 * 6.0 command structure (groups/forcePlanInput.ts; COMMAND6_AB.on): THE LOOK WITHOUT THE DEALING. The line is cut, the
 * contact and the known enemy opposite each sector are read, the threats are detected and levelled (records only).
 * No post is dealt, no unit is touched, no reserve moves, no Front is read (so no ordered line of a front covers a
 * sector here, and `frontId` stays as it was).
 */
export function lookSectors(world: World, f: Faction): void {
  if (!f.alive) return;
  const b = boardOf(f);
  if (world.time >= b.cutAt) {
    const runs = frontRuns(world, f.id);
    recut(world, f, b, runs);
    b.cutAt = world.time + SECTORS.recutEveryS;
    let value = 0;
    let n = 0;
    for (const u of world.unitsOf(f.id)) if (u.hp > 0 && SECTORS.screenKinds.includes(u.def.id)) { value += u.def.costP + u.def.costM; n++; }
    contact(world, f, b.list, false);
    detect(world, f, b, false);
    b.contactAt = world.time + SECTORS.contactEveryS;
    readThreat(b, n > 0 ? value / n : 100);
    b.coverage = standCoverage(world, f.id, b.list);
    b.lengthM = runs.reduce((m, r) => m + r.lengthM, 0);
  } else if (world.time >= b.contactAt) {
    contact(world, f, b.list, false);
    detect(world, f, b, false);
    b.contactAt = world.time + SECTORS.contactEveryS;
  }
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

/**
 * A sector that has just fallen back (a new `fellAt`) names its rearguard once: of its rifle squads still forward of
 * their new posts, the one farthest forward (it has the longest way and the enemy nearest). A sector of ONE squad that
 * falls back alone leaves none (its neighbours, which stand, cover it); when its neighbour falls back with it (a
 * stretch gives ground, a salient is withdrawn: defence.ts) every second sector's squad is the rearguard: the stretch
 * goes back by alternate squads.
 */
function nameRearguard(world: World, f: Faction, s: Sector, i: number, list: readonly Sector[]): void {
  if (s.rear && (s.rear.fellAt !== s.fellAt || world.time >= s.rear.until)) s.rear = s.rear.fellAt === s.fellAt ? s.rear : null;
  if (s.rear || SECTORS.rearguardS <= 0 || s.fellAt <= 0 || world.time >= s.fellAt + SECTORS.rearguardS) return;
  const us = sectorUnitsOf(world, f, s).filter((u) => s.posts[u.id] && u.def.kind === 'infantry' && !u.routing);
  const fwd = us.filter((u) => dist(u.pos, s.posts[u.id]) > SECTORS.standM * 2);
  const together = [list[i - 1], list[i + 1]].some((n) => !!n && Math.abs(n.fellAt - s.fellAt) < SECTORS.contactEveryS + 1);
  if (fwd.length === 0 || (us.length < 2 && !(together && i % 2 === 0))) { s.rear = { id: -1, at: { x: 0, z: 0 }, until: 0, fellAt: s.fellAt }; return; }
  const u = fwd.sort((p, q) => dist(q.pos, s.posts[q.id]) - dist(p.pos, s.posts[p.id]) || p.id - q.id)[0];
  s.rear = { id: u.id, at: { x: u.pos.x, z: u.pos.z }, until: world.time + SECTORS.rearguardS, fellAt: s.fellAt };
  countSector('rearguard');
}

/**
 * Where front `s`'s free force waits while the HQ runs an operation (fronts.planFront): in depth behind the middle of
 * the sectors it holds, `SECTORS.depthBackM` back. Null when it holds none.
 */
export function frontDepthPoint(f: Faction, s: Front): V2 | null {
  if (!SECTOR_AB.on || SECTORS.depthBackM <= 0) return null;
  const mine = sectorsOf(f).filter((x) => x.frontId === s.id);
  if (mine.length === 0) return null;
  const m = mine[Math.floor((mine.length - 1) / 2)];
  return shifted(m, m.standMid, -SECTORS.depthBackM);
}

/** Does a manned sector of `f` hold the ground at `p` (its stand line within SECTORS.holdsPlaceM)? Then a garrison there would do the sector's job twice (command.assignGarrisons). */
export function sectorHolds(f: Faction, p: V2): boolean {
  if (!SECTOR_AB.on || !SECTOR_AB.ownsPlaces) return false;
  return sectorsOf(f).some((s) => s.assigned > 0 && s.state !== 'unmanned' && dist(s.standMid, p) <= SECTORS.holdsPlaceM);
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
  undeploy(u);
  dropIntent(u);
  if (f.command.sectors?.support) { delete f.command.sectors.support[u.id]; delete f.command.sectors.supPosts?.[u.id]; delete f.command.sectors.supSeats?.[u.id]; }
  if (!s) return;
  u.taskId = undefined;
  delete s.posts[u.id];
  if (f.command.sectors) { delete f.command.sectors.stood[u.id]; delete f.command.sectors.reserves[u.id]; delete f.command.sectors.resPosts[u.id]; }
  s.assigned = Math.max(0, s.assigned - 1);
  const t = f.command.tasks.list.find((x) => x.id === s.taskId);
  if (t) {
    t.assigned = s.assigned;
    if (s.assigned < Math.max(1, Math.ceil(s.required))) setTask(t, 'blocked', reason);
  }
}

/**
 * SUPPORT WEAPONS (hqOps.ts, "every armed unit has a mission"). A free crew weapon (MG, AT gun, mortar, howitzer) of a
 * front that holds is the SUPPORT of a manned sector: `SUPPORT.mg` machine guns close behind its stand line, AT guns
 * by its tank ground (`supportPosts.atQuota`, placed by `atPost`) and `supportDeep` indirect weapons in depth, the
 * most threatened sectors first, the nearest weapon (stage E 4.3; with SUPPORT.on off: `supportLine` direct-fire
 * weapons, MGs and AT guns alike). Its intent is the sector's (owner `sector`, not its screen: the attack force and
 * the home guard may still draw on it through the door); it follows the sector when the line moves. Nothing is
 * written to its task or role.
 * TENURE: a seated weapon keeps its sector, its seat and its post for `SUPPORT.tenureS`, and while it fired within
 * `quietS` (supportPosts.keeps). Before, it lost its sector whenever its front's planner read `push` for a think
 * (the front's own slots then took it forward, and the next think dealt it a sector again, not always the same), and
 * its seat was its rank among the sector's weapons by id, so that one weapon leaving moved the others 40 - 80 m.
 */
function support(world: World, f: Faction, b: SectorBoard): void {
  const sup = (b.support ??= {});
  const posts = (b.supPosts ??= {});
  const seats = (b.supSeats ??= {});
  if (!SECTOR_AB.ops || SECTORS.supportLine + SECTORS.supportDeep <= 0) {
    for (const id of Object.keys(sup)) { const u = world.unitAlive(Number(id)); if (u && u.taskId === undefined) dropIntent(u); delete sup[Number(id)]; delete posts[Number(id)]; delete seats[Number(id)]; }
    return;
  }
  const manned = new Map(b.list.filter((s) => s.host === s.id && s.assigned > 0 && s.state !== 'unmanned').map((s) => [s.id, s]));
  const pushing = new Set(f.fronts.filter((x) => x.mode === 'push' || x.mode === 'breakthrough').map((x) => x.id));
  const fit = (u: Unit): boolean => u.hp > 0 && !u.fixed && !u.routing && !u.manual && !u.spearhead && u.opRole === 'line' && u.fortId === null && u.taskId === undefined && !u.rail
    && (u.behavior === 'advance' || u.behavior === 'rally') && !worksOf(u, world.time);
  const ok = (u: Unit): boolean => fit(u) && !pushing.has(u.frontId);
  const K: Record<SupportClass, 0 | 1 | 2> = { mg: 0, deep: 1, at: 2 };
  const cls = (u: Unit): 0 | 1 | 2 => K[supportClass(u)];
  const capOf = (s: Sector): [number, number, number] => (SUPPORT.on ? [SUPPORT.mg, SECTORS.supportDeep, atQuota(world, f, s)] : [SECTORS.supportLine, SECTORS.supportDeep, 0]);
  const n = new Map<number, [number, number, number]>();
  for (const id of Object.keys(sup).map(Number)) {
    const u = world.unitAlive(id);
    const s = manned.get(sup[id]);
    const seat = seats[id];
    // (tenure: a seated weapon is not sent off because its front's planner pushes this think)
    const stays = !!u && !!s && fit(u) && keeps(world, u, seat?.since, seat?.mid, s.standMid);
    if (!u || !s || !(ok(u) || stays) || (u.intent && u.intent.owner !== 'sector')) {
      if (u && u.taskId === undefined) dropIntent(u);
      if (u && s) countSector(`supportLeft:${!fit(u) ? 'unfit' : u.intent && u.intent.owner !== 'sector' ? 'taken' : 'frontPushes'}`);
      else if (u) countSector('supportLeft:sectorGone');
      delete sup[id];
      delete posts[id];
      delete seats[id];
      continue;
    }
    const c = n.get(s.id) ?? n.set(s.id, [0, 0, 0]).get(s.id)!;
    c[cls(u)]++;
  }
  const order = [...manned.values()].sort((p, q) => q.threat - p.threat || q.enemy - p.enemy || p.id - q.id);
  // (free AT guns stand with the operational reserve while it is held: a sector short of its quota draws on them)
  const lentGun = (u: Unit): boolean => SUPPORT.on && SUPPORT.atReserve && u.def.id === 'at_gun' && u.intent?.owner === 'reserve' && reserveLent.has(u);
  const freeCrew = world.unitsOf(f.id).filter((u) => u.def.kind === 'crew' && sup[u.id] === undefined && (!u.intent || lentGun(u)) && ok(u) && gunFree(world, u, 'sector'));
  const caps = new Map(order.map((s) => [s.id, capOf(s)]));
  for (let round = 0; round < 3 && freeCrew.length > 0; round++) for (const s of order) {
    const c = n.get(s.id) ?? n.set(s.id, [0, 0, 0]).get(s.id)!;
    const cap = caps.get(s.id)!;
    for (const k of [0, 1, 2] as const) {
      if (c[k] > round || c[k] >= cap[k]) continue;
      let best = -1;
      let bd: number = SECTORS.supportReachM;
      freeCrew.forEach((u, i) => { const d = dist(u.pos, s.standMid); if (cls(u) === k && d < bd) { bd = d; best = i; } });
      if (best < 0) continue;
      const u = freeCrew.splice(best, 1)[0];
      if (u.intent) transfer(u, null, 'support');
      sup[u.id] = s.id;
      gunTaken(world, u, 'sector');
      c[k]++;
      countSector('supportJoined');
    }
  }
  // Seats: a weapon keeps the seat it was given; a new one takes the lowest free seat of its class in its sector.
  const taken = new Map<string, Set<number>>();
  const ids = Object.keys(sup).map(Number);
  const keyOf = (id: number, u: Unit): string => `${sup[id]}:${cls(u)}`;
  for (const id of ids) {
    const u = world.unitAlive(id)!;
    const st = seats[id];
    const set = taken.get(keyOf(id, u)) ?? taken.set(keyOf(id, u), new Set()).get(keyOf(id, u))!;
    if (st && st.sector === sup[id] && !set.has(st.i)) set.add(st.i);
    else delete seats[id];
  }
  for (const id of ids) {
    const u = world.unitAlive(id)!;
    const s = manned.get(sup[id])!;
    const k = cls(u);
    let st = seats[id];
    if (!st) {
      const set = taken.get(keyOf(id, u))!;
      let i = 0;
      while (set.has(i)) i++;
      set.add(i);
      seats[id] = st = { sector: s.id, i, since: world.time, mid: { ...s.standMid } };
      delete posts[id];
    }
    const i = SUPPORT.on ? st.i : ids.filter((x) => x < id && sup[x] === s.id && cls(world.unitAlive(x)!) === k).length;
    const cur = posts[id];
    const kept = !!cur && keeps(world, u, st.since, st.mid, s.standMid);
    if (!kept) {
      let at: V2 | null = null;
      let found = false;
      if (k === 2) { at = atPost(world, s, i, cur); found = !!at; }
      if (!at) {
        const side = (i % 2 === 0 ? 1 : -1) * (Math.floor(i / 2) + 0.5) * SECTORS.supportGapM;
        const m = shifted(s, s.standMid, k === 1 ? -SECTORS.supportDeepM : -SECTORS.supportBackM);
        at = { x: m.x - Math.sin(s.facing) * side, z: m.z + Math.cos(s.facing) * side };
      }
      if (!cur || (found ? dist(cur, at) > 1 : dist(cur, at) > SECTORS.postKeepM + SECTORS.supportGapM)) {
        if (cur) countSector('supportShifted');
        // (an AT gun's place is chosen for what it sees: it is not moved to the nearest cover as the other posts are)
        posts[id] = found ? (standPoint(world, u, at, { withinM: 12 }).verdict !== 'unreachable' ? at : postFor(world, f, u, at, s.facing, false) ?? at) : postFor(world, f, u, at, s.facing, false) ?? at;
        st.mid = { ...s.standMid };
        if (cur) st.since = world.time;
      }
    }
    sideOf.set(u, f);
    transfer(u, { owner: 'sector', missionId: s.taskId, goal: posts[id], successM: SECTORS.standM, stance: 'hold', mayHalt: 'free', holdUntil: 0, facing: s.facing }, 'sector');
    // (support is not the screen: it stays in the attack force's and the home guard's reach)
    screen.delete(u);
    (b.postsOf[u.frontId] ??= {})[u.id] = posts[id];
  }
}

/**
 * An axis that ends hands its AT gun straight to a sector (SUPPORT.oneHolder): the nearest manned sector within reach
 * that is short of its quota takes it where it stands; `support` lays its post at the next look. False: no sector
 * wants it (the caller lets it go).
 */
export function adoptGun(world: World, f: Faction, u: Unit): boolean {
  const b = f.command.sectors;
  if (!b || !SUPPORT.on || !SUPPORT.oneHolder || !SECTOR_AB.ops || u.def.id !== 'at_gun') return false;
  const sup = (b.support ??= {});
  const have = (s: Sector): number => Object.keys(sup).filter((id) => sup[Number(id)] === s.id && world.unitAlive(Number(id))?.def.id === 'at_gun').length;
  const s = b.list.filter((x) => x.host === x.id && x.assigned > 0 && x.state !== 'unmanned' && dist(x.standMid, u.pos) <= SECTORS.supportReachM)
    .sort((p, q) => dist(p.standMid, u.pos) - dist(q.standMid, u.pos) || p.id - q.id).find((x) => have(x) < atQuota(world, f, x));
  if (!s) return false;
  if (u.intent) transfer(u, null, 'support');
  if (!transfer(u, { owner: 'sector', missionId: s.taskId, goal: { ...u.pos }, successM: SECTORS.standM, stance: 'hold', mayHalt: 'free', holdUntil: 0, facing: s.facing }, 'sector')) return false;
  sup[u.id] = s.id;
  sideOf.set(u, f);
  gunTaken(world, u, 'sector');
  countSector('supportJoined:fromAxis');
  return true;
}

/** Sectors whose middle lies within `withinM` of the polyline `pts` (an attack axis's tail, a drawn line). */
export function sectorsNear(f: Faction, pts: readonly V2[], withinM: number): Sector[] {
  return sectorsOf(f).filter((s) => polyDist(s.standMid, pts) <= withinM);
}

/**
 * The attack force: what the budget leaves after the screens. Line units of `f` (any arm) that are on no sector's
 * screen, not under a manual order and not broken; `near` + `withinM` narrow it to a place (nearest first).
 */
export function attackForce(world: World, f: Faction, near?: V2, withinM = Infinity): Unit[] {
  // (hqOps: the units of a held operational reserve are the HQ's to draw on: reserveLent)
  const lent = (u: Unit): boolean => !!u.intent && u.intent.owner === 'reserve' && reserveLent.has(u);
  const out = world.unitsOf(f.id).filter((u) => u.hp > 0 && (!(u.intent && u.intent.owner !== 'sector') || lent(u)) && !u.fixed && u.opRole === 'line' && !u.manual && !u.spearhead && !u.routing && u.primary !== null
    && isCombatant(u.def) && (!onScreen(u) || lent(u)) && !worksOf(u, world.time) && (!near || dist(u.pos, near) <= withinM));
  return near ? out.sort((p, q) => dist(p.pos, near) - dist(q.pos, near) || p.id - q.id) : out;
}

/** Heading a sector squad faces at its post (toward the enemy), or null for a unit on no sector. */
export function sectorFacing(f: Faction, u: Unit): number | null {
  return sectorOf(f, u)?.facing ?? null;
}
