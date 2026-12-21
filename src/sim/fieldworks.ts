import { FIELDWORKS_TABLE } from './fieldworksTable';
import { traceTrenchLine } from './trenchLine';
import { worldLineProbe } from './trenchProbe';
import { trySpend } from './economy';
import type { Faction, Fort, Unit } from './types';
import { dist, type V2 } from './vec';
import { segDist, WORKS } from './works';
import type { World } from './world';
import { workMul } from './upgradestats';

/**
 * 5.1 trench bays: a traced trench line (trenchLine.ts) is stored as consecutive short straight
 * `trench` forts sharing their end points (no new snapshot field; the renderer chains them back
 * into one line). Cost, hit points and digging time scale with the bay's length against the
 * 46 m `WORKS.trench` piece. Also the labour rule: which sites the rear's labour detachments build
 * without units (fortplans.ts calls `labourStep`).
 */

const T = FIELDWORKS_TABLE;

/** Trace a trench line on the world's ground (runs of bay vertices). */
export function traceOnWorld(world: World, a: V2, b: V2, facing: number): V2[][] {
  return traceTrenchLine(worldLineProbe(world), a, b, facing);
}

const share = (a: V2, b: V2): number => Math.max(0.1, dist(a, b) / WORKS.trench.length);

/** 5.1: bays of a front's own dig-in line (fortplans.planFrontLines): cheaper, dug closer to the enemy. */
const digInBays = new WeakMap<World, Set<number>>();
export function markDigIn(world: World, fort: Fort): void {
  let s = digInBays.get(world);
  if (!s) digInBays.set(world, (s = new Set()));
  s.add(fort.id);
}
export const isDigInBay = (world: World, fort: Fort): boolean => digInBays.get(world)?.has(fort.id) ?? false;
/** No-build radius around a site: a dig-in bay's (digIn.noBuildEnemyM) or `otherM`. */
export const noBuildEnemyMFor = (world: World, fort: Fort | null, otherM: number): number =>
  (fort && isDigInBay(world, fort) ? T.digIn.noBuildEnemyM : otherM);
/** How far from its line slot a rifle squad may dig a dig-in bay (m). */
export const digSlotReachM = (): number => T.digIn.slotReachBays * T.bayM;

/**
 * 5.1: may `u` dig the dig-in bay `fort`? Engineers roam; a rifle squad only a bay within
 * digSlotReachM of its line slot, and (`taking` a new bay) only once it stands at that slot.
 */
export function digsFromSlot(u: Unit, slot: V2 | undefined, fort: Fort, taking: boolean): boolean {
  if (u.def.id === 'engineer') return true;
  if (!slot || dist(fort.pos, slot) > digSlotReachM()) return false;
  return !taking || dist(u.pos, slot) <= T.digIn.slotArriveM;
}

/** Digging rate multiplier for the digger's morale (FIELDWORKS_TABLE.digMorale). */
export const digMoraleMul = (u: Unit): number => (u.routing ? 0 : T.digMorale[u.moraleState]);

/** P cost of digging the bay a–b. */
export function bayCostP(world: World, a: V2, b: V2): number {
  return WORKS.trench.costP * share(a, b) * (world.data.rules.proposed_defaults.army_scale ?? 1);
}

/** P cost of a bay of a front's own dig-in line (digIn.costShare of bayCostP). */
export const digInBayCostP = (world: World, a: V2, b: V2): number => bayCostP(world, a, b) * T.digIn.costShare;

/** A trench bay fort from a to b (not registered). */
export function newBay(world: World, owner: number, a: V2, b: V2, facing: number, progress = 0): Fort {
  const hp = WORKS.trench.hp * share(a, b);
  return {
    id: world.newId(), owner, kind: 'trench', pos: { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 }, facing,
    start: { ...a }, end: { ...b }, length: dist(a, b), hp, maxHp: hp, progress, occupant: null,
  };
}

/** A standing trench (any owner) already covers the bay a–b. */
export function bayExists(world: World, a: V2, b: V2): Fort | null {
  const m = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
  for (const f of world.forts) {
    if (f.hp <= 0 || f.kind !== 'trench') continue;
    if ((f.start && f.end ? segDist(m, f.start, f.end) : dist(m, f.pos)) < 3) return f;
  }
  return null;
}

/** Register a paid bay. */
export function addBay(world: World, owner: number, a: V2, b: V2, facing: number): Fort {
  const fort = newBay(world, owner, a, b, facing);
  world.forts.push(fort);
  return fort;
}

const tracedAt = new WeakMap<Faction, number>();

/**
 * 5.1 replacement for `works.startLine(…, 'trench', …)`: a traced trench line `lengthM` long
 * centred on `c`, square to `facing`, as bays (cost and pacing as startLine: paid in P now, one
 * new line per faction every `WORKS.startEverySeconds`, none within 0.7 × length of another
 * standing trench). Returns the centre bay (truthy like startLine's fort) or null.
 */
export function startTracedLine(world: World, f: Faction, c: V2, facing: number, lengthM: number = WORKS.trench.length): Fort | null {
  if (world.time - (tracedAt.get(f) ?? -1e9) < WORKS.startEverySeconds) return null;
  for (const w of world.forts) if (w.hp > 0 && (w.kind === 'trench' || w.kind === 'sandbag') && dist(w.pos, c) < lengthM * 0.7) return null;
  const ax = -Math.sin(facing) * (lengthM / 2);
  const az = Math.cos(facing) * (lengthM / 2);
  const runs = traceOnWorld(world, { x: c.x - ax, z: c.z - az }, { x: c.x + ax, z: c.z + az }, facing);
  const bays = runs.flatMap((r) => r.slice(1).map((e, i) => [r[i], e] as const));
  if (bays.length === 0) return null;
  const cost = bays.reduce((sum, [a, b]) => sum + bayCostP(world, a, b), 0);
  if (f.p < cost || !trySpend(f, cost, 0).ok) return null;
  tracedAt.set(f, world.time);
  const forts = bays.map(([a, b]) => addBay(world, f.id, a, b, facing));
  return forts.reduce((best, x) => (dist(x.pos, c) < dist(best.pos, c) ? x : best));
}

/** Seconds of one rifleman's digging for this bay. */
export const bayWorkSeconds = (f: Fort): number => WORKS.trench.workSeconds * (f.start && f.end ? share(f.start, f.end) : 1);

/** One digging step on a bay (unit executor, ~0.4 s). True while busy. */
export function digBay(u: Unit, fort: Fort, moveTo: (p: V2) => void, stop: () => void): boolean {
  if (fort.progress >= 1 || fort.hp <= 0) return false;
  if (segDist(u.pos, fort.start ?? fort.pos, fort.end ?? fort.pos) > 8) {
    if (u.pathFailed && u.dest && dist(u.dest, fort.pos) < 45) return false;
    moveTo(fort.pos);
  } else {
    stop();
    // 5.1: a suppressed digger digs at half rate (digMorale); pinned adds nothing (and drops the job).
    const rate = (u.def.id === 'engineer' ? 2 : 1) * workMul(u) * digMoraleMul(u) * 0.4 / bayWorkSeconds(fort);
    fort.progress = Math.min(1, fort.progress + rate);
  }
  u.status = 'status.digging';
  return true;
}

/** Short trench pieces are bays of a traced line (the old 46 m pieces are dug by works.dig). */
export const isBay = (f: Fort): boolean => f.kind === 'trench' && (f.length ?? WORKS.trench.length) < WORKS.trench.length * 0.6;

// ---------------------------------------------------------------- labour detachments

/**
 * A site the rear's labour builds: inside `rearR` of `rear` (the capital) and no known armed enemy
 * within `labour.safeM`. `enemyNear` is passed in (structures.ts owns it; avoids an import cycle).
 */
export function labourSite(owner: number, site: Fort, rear: V2, rearR: number, enemyNear: (p: V2, r: number) => boolean): boolean {
  return site.owner === owner && dist(site.pos, rear) <= rearR && !enemyNear(site.pos, T.labour.safeM);
}

const lastLabour = new WeakMap<object, number>();

/** Seconds of labour to credit this HQ think (capped), and remember the time. */
export function labourDt(world: World, key: object): number {
  const last = lastLabour.get(key);
  lastLabour.set(key, world.time);
  return last === undefined ? 0 : Math.max(0, Math.min(T.labour.maxDtS, world.time - last));
}
