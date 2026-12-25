import { isCombatant } from './formulas';
import { enemyDistance } from './frontai';
import { SECTORS } from './sectorTable';
import { contact, restand } from './sectorContact';
import { detect } from './defence';
import { cutRun, frontRuns, nearestVertexM, placeMap, pointAlong, polyLen, type FrontRun } from './sectorLine';
import { Ground } from './terrain';
import { crossings } from './terrainai';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage B: the continuous front (docs/V6_DESIGN.md section 3.1).
 *
 * The front of a side (sectorLine.ts: the edge of its holdings against a hostile side's) is cut into SECTORS of about
 * 250 m. The line is looked at again every `recutEveryS`; a sector is cut afresh only when it has left the line, and
 * a new sector takes over the id of the one it replaces (hysteresis). Per sector the board carries where it is stood,
 * the known enemy opposite, our strength round it and how it is held: read by the force plan (groups/forcePlanInput.ts:
 * its stretches), the threat records (defence.ts), the map ink (render/sectorInk.ts) and the lab. No unit belongs to a
 * sector: the battle groups hold the line. Plain data (travels with HighCommand in the snapshot).
 */

/** manned: our troops cover the whole of it; thin: a part; unmanned: none of it. */
export type SectorState = 'manned' | 'thin' | 'unmanned';

export interface Sector {
  readonly id: number;
  pts: V2[];
  a: V2;
  b: V2;
  mid: V2;
  lengthM: number;
  /** Heading toward the enemy (rad). */
  facing: number;
  river: 'none' | 'watch' | 'crossing';
  /** The screen in squads (0.5 = a watch shared with a neighbour). */
  required: number;
  /** Known enemy strength opposite (strength.strengthAt). */
  enemy: number;
  state: SectorState;
  /** Order along the line (run × 1e6 + vertex). */
  ord: number;
  /**
   * Where it is stood (sectorContact.ts): the cut line moved `shiftM` along `facing` (+ toward the enemy: our troops
   * have gone ahead; - back: fallen back, or pushed back). `stand` / `standMid` are `pts` / `mid` so moved.
   */
  shiftM: number;
  stand: V2[];
  standMid: V2;
  /** Value of our troops round it, and what that makes of the enemy opposite: 0 nothing, 1 threatened, 2 outmatched. */
  own: number;
  threat: 0 | 1 | 2;
}

export interface SectorBoard {
  seq: number;
  list: Sector[];
  /** When the line is cut, and the contact read, next. */
  cutAt: number;
  contactAt: number;
}

export const createSectorBoard = (): SectorBoard => ({ seq: 1, list: [], cutAt: 0, contactAt: 0 });

const boardOf = (f: Faction): SectorBoard => (f.command.sectors ??= createSectorBoard());

/** The faction's sectors (data for the UI, the lab and the drawn orders). */
export const sectorsOf = (f: Faction): readonly Sector[] => f.command.sectors?.list ?? [];

const combat = (u: Unit): boolean => u.hp > 0 && !u.routing && u.primary !== null && isCombatant(u.def);

// ---------------------------------------------------------------- coverage


// ---------------------------------------------------------------- the cut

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

/**
 * Look at the line again. A sector stays as it is while it lies on the line; stretches of line without a sector are
 * cut afresh, and a new sector takes over the nearest dropped one (its id).
 */
function recut(world: World, f: Faction, b: SectorBoard, runs: readonly FrontRun[]): void {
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
      id: b.seq++, pts, a: pts[0], b: pts[0], mid, lengthM: 0, facing: 0, river: 'none', required: 1, enemy: 0, state: 'unmanned', ord: 0, shiftM: 0, stand: pts, standMid: mid, own: 0, threat: 0,
    };
    if (old) taken.add(old);
    shape(world, f, s, pts);
    out.push(s);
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

/** How a sector is held: which of the points of its stand line have a friendly combat unit within the cover radius. */
function readHeld(world: World, f: number, list: readonly Sector[]): void {
  for (const s of list) {
    const ok = s.stand.filter((p) => world.spatial.findOwner(p.x, p.z, SECTORS.coverRadiusM, 1 << f, combat)).length;
    s.state = ok === 0 ? 'unmanned' : ok < s.stand.length ? 'thin' : 'manned';
  }
}

/**
 * THE LOOK (groups/forcePlanInput.ts calls it). The line is cut, the contact and the known enemy opposite each sector are read, the threats are detected and levelled (records only).
 * No unit is touched: who stands where is the battle groups' (groups/forcePlan.ts dealSectors).
 */
export function lookSectors(world: World, f: Faction): void {
  if (!f.alive) return;
  const b = boardOf(f);
  if (world.time >= b.cutAt) {
    const runs = frontRuns(world, f.id);
    recut(world, f, b, runs);
    b.cutAt = world.time + SECTORS.recutEveryS;
    contact(world, f, b.list);
    detect(world, f, b);
    readHeld(world, f.id, b.list);
    b.contactAt = world.time + SECTORS.contactEveryS;
  } else if (world.time >= b.contactAt) {
    contact(world, f, b.list);
    detect(world, f, b);
    readHeld(world, f.id, b.list);
    b.contactAt = world.time + SECTORS.contactEveryS;
  }
}
