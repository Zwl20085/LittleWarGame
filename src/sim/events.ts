import { fullValue } from './formulas';
import { unitValue } from './strength';
import type { Objective, Unit } from './types';
import { markContact } from './doctrines';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

/**
 * Battle-event log (user request: "a mechanism for the battle event, strategy choice, analysis").
 * A compact, deterministic record of the fighting:
 *  - engagements: fire-fights clustered by settlement (or 400 m field cell), losses per side,
 *    peak forces, duration and result (captured / repulsed / stalemate / won);
 *  - captures: settlements changing hands;
 *  - samples: per faction every 10 s — stuck, idle and fighting units.
 * Write-only during a match: the AI never reads it, it consumes no RNG, so it cannot change the
 * deterministic outcome. Arrays are bounded (oldest dropped).
 */
export const EVENTS = {
  maxRecords: 4000,
  quietCloseS: 30,
  fieldCell: 400,
  areaPad: 150,
  peakEveryS: 5,
  sampleEveryS: 10,
  /** Engagements removing less HP than this in total are counted as skirmishes, not stored. */
  minEngagementHp: 60,
} as const;

export interface SideTally {
  loss: number; // value lost
  hp: number; // hp lost
  killed: number;
  dealt: number; // hp removed from others
  peak: number; // peak value present in the area
}

export interface EngagementRecord {
  readonly id: number;
  readonly area: string;
  readonly kind: 'settlement' | 'field';
  readonly pos: V2;
  readonly t0: number;
  readonly holder: number;
  tLast: number;
  t1: number;
  readonly sides: Record<number, SideTally>;
  captureBy: number;
  outcome: 'captured' | 'repulsed' | 'stalemate' | 'won' | 'open';
  winner: number;
}

export interface CaptureRecord {
  readonly t: number;
  readonly obj: string;
  readonly kind: string;
  readonly from: number;
  readonly to: number;
  readonly engagement: number;
}

export interface FactionSample {
  units: number;
  stuck: number;
  idle: number;
  fighting: number;
}

export interface BattleSample {
  readonly t: number;
  readonly f: FactionSample[];
}

export interface BattleLog {
  readonly engagements: EngagementRecord[];
  readonly captures: CaptureRecord[];
  readonly samples: BattleSample[];
  skirmishes: number;
  nextId: number;
  /** Off = hot hooks (hits, per-second upkeep) return at once (for overhead measurements). */
  enabled: boolean;
  /** Runtime indices (not part of the record). */
  readonly openEng: Map<string, EngagementRecord>;
  readonly lastPos: Map<number, V2>;
  readonly lastAttack: Map<number, string>;
  areaGrid: Int16Array | null;
  gridNx: number;
}

export function createBattleLog(): BattleLog {
  return {
    engagements: [], captures: [], samples: [], skirmishes: 0, nextId: 1, enabled: true,
    openEng: new Map(), lastPos: new Map(), lastAttack: new Map(), areaGrid: null, gridNx: 0,
  };
}

function push<T>(arr: T[], rec: T): void {
  arr.push(rec);
  if (arr.length > EVENTS.maxRecords) arr.splice(0, arr.length - EVENTS.maxRecords);
}

const valueOf = (u: Unit): number => unitValue(u); // 6.0: the one strength estimate (strength.ts)

// ---------------------------------------------------------------- areas

const GRID = 50;

/** Settlement index whose area (radius + pad) covers p, else -1 (grid built once per world). */
function settlementAt(world: World, p: V2): number {
  const log = world.battle;
  if (!log.areaGrid) {
    const nx = Math.ceil(world.terrain.width / GRID) + 1;
    const nz = Math.ceil(world.terrain.depth / GRID) + 1;
    const g = new Int16Array(nx * nz).fill(-1);
    for (let j = 0; j < nz; j++) {
      for (let i = 0; i < nx; i++) {
        const c = { x: (i + 0.5) * GRID, z: (j + 0.5) * GRID };
        let best = -1;
        let bd = Infinity;
        world.objectives.forEach((o, k) => {
          const d = dist(o.pos, c);
          if (d < o.radius + EVENTS.areaPad && d < bd) {
            bd = d;
            best = k;
          }
        });
        g[j * nx + i] = best;
      }
    }
    log.areaGrid = g;
    log.gridNx = nx;
  }
  const i = Math.max(0, Math.min(log.gridNx - 1, Math.floor(p.x / GRID)));
  const j = Math.max(0, Math.floor(p.z / GRID));
  return log.areaGrid[j * log.gridNx + i] ?? -1;
}

/** Area key used to cluster fighting: objective id, or a 400 m field cell. */
export function areaKey(world: World, p: V2): string {
  const k = settlementAt(world, p);
  if (k >= 0) return world.objectives[k].id;
  return `field:${Math.floor(p.x / EVENTS.fieldCell)},${Math.floor(p.z / EVENTS.fieldCell)}`;
}

function tally(e: EngagementRecord, f: number): SideTally {
  return (e.sides[f] ??= { loss: 0, hp: 0, killed: 0, dealt: 0, peak: 0 });
}

// ---------------------------------------------------------------- hooks

/** Damage hook (from applyDamage): open / feed the engagement at the victim's area. */
export function noteHit(world: World, victim: Unit, attackerOwner: number, hp: number, killed: boolean): void {
  const log = world.battle;
  if (hp <= 0 || attackerOwner < 0 || attackerOwner === victim.owner) return;
  // 3.0: the first battle between two factions reveals their doctrines to each other (doctrines.ts).
  if ((world.factions[attackerOwner]?.contactAt[victim.owner] ?? 0) < 0) markContact(world, attackerOwner, victim.owner);
  if (!log.enabled) return;
  const maxHp = victim.fixed ? 1400 : victim.def.maxHp;
  const value = fullValue(victim.def) * (hp / maxHp);
  const key = areaKey(world, victim.pos);
  let e = log.openEng.get(key);
  if (!e) {
    const obj = world.objectives.find((o) => o.id === key);
    e = {
      id: log.nextId++, area: key, kind: obj ? 'settlement' : 'field', pos: obj ? obj.pos : { x: victim.pos.x, z: victim.pos.z },
      t0: world.time, holder: obj ? obj.owner : -1, tLast: world.time, t1: -1, sides: {}, captureBy: -1, outcome: 'open', winner: -1,
    };
    log.openEng.set(key, e);
  }
  e.tLast = world.time;
  const v = tally(e, victim.owner);
  v.hp += hp;
  v.loss += value;
  if (killed) v.killed++;
  tally(e, attackerOwner).dealt += hp;
}

/** Capture hook (from updateObjective). */
export function noteCapture(world: World, o: Objective, from: number, to: number): void {
  const log = world.battle;
  const e = log.openEng.get(o.id);
  if (e) {
    e.captureBy = to;
    closeEngagement(world, e);
  }
  push(log.captures, { t: world.time, obj: o.id, kind: o.kind, from, to, engagement: e?.id ?? -1 });
}

// ---------------------------------------------------------------- per-second upkeep

function closeEngagement(world: World, e: EngagementRecord): void {
  const log = world.battle;
  log.openEng.delete(e.area);
  e.t1 = world.time;
  const total = Object.values(e.sides).reduce((a, s) => a + s.hp, 0);
  if (total < EVENTS.minEngagementHp && e.captureBy < 0) {
    log.skirmishes++;
    return;
  }
  const sides = Object.entries(e.sides).map(([k, s]) => ({ f: Number(k), s }));
  if (e.captureBy >= 0) {
    e.outcome = 'captured';
    e.winner = e.captureBy;
  } else if (e.kind === 'settlement' && e.holder >= 0) {
    const held = world.objectives.find((o) => o.id === e.area)?.owner === e.holder;
    e.outcome = held ? 'repulsed' : 'stalemate';
    e.winner = held ? e.holder : -1;
  } else {
    sides.sort((a, b) => a.s.loss - b.s.loss);
    const [lo, hi] = [sides[0], sides[sides.length - 1]];
    const decisive = sides.length >= 2 && hi.s.loss > 0 && hi.s.loss >= Math.max(1, lo.s.loss) * 2;
    e.outcome = decisive ? 'won' : 'stalemate';
    e.winner = decisive ? lo.f : -1;
  }
  push(log.engagements, e);
}

/** Once per game second (sim.step): close quiet engagements, peaks, samples. */
export function battleSecond(world: World): void {
  const log = world.battle;
  if (!log.enabled) return;
  const t = world.time;
  for (const e of [...log.openEng.values()]) if (t - e.tLast > EVENTS.quietCloseS) closeEngagement(world, e);
  if (Math.round(t) % EVENTS.peakEveryS === 0) for (const e of log.openEng.values()) updatePeak(world, e);
  if (Math.round(t) % EVENTS.sampleEveryS === 0) sample(world);
}

function updatePeak(world: World, e: EngagementRecord): void {
  const o = e.kind === 'settlement' ? world.objectives.find((x) => x.id === e.area) : undefined;
  const r = o ? o.radius + EVENTS.areaPad : EVENTS.fieldCell * 0.6;
  const now: Record<number, number> = {};
  for (const u of world.spatial.query(e.pos.x, e.pos.z, r)) if (u.hp > 0) now[u.owner] = (now[u.owner] ?? 0) + valueOf(u);
  for (const [k, v] of Object.entries(now)) {
    const s = tally(e, Number(k));
    if (v > s.peak) s.peak = Math.round(v);
  }
}

function sample(world: World): void {
  const log = world.battle;
  const out: FactionSample[] = world.factions.map(() => ({ units: 0, stuck: 0, idle: 0, fighting: 0 }));
  const seen = new Map<number, V2>();
  for (const u of world.units.values()) {
    if (u.hp <= 0 || u.fixed || isSupplyTruck(u.def)) continue;
    const s = out[u.owner];
    if (!s) continue;
    s.units++;
    const prev = log.lastPos.get(u.id);
    seen.set(u.id, { x: u.pos.x, z: u.pos.z });
    const fighting = world.time - u.lastFiredAt < EVENTS.sampleEveryS || world.time - u.lastDamagedAt < EVENTS.sampleEveryS;
    if (fighting) s.fighting++;
    const moved = prev ? dist(prev, u.pos) : 99;
    if (u.path.length > 0 && moved < 3 && !fighting) s.stuck++;
    else if (!fighting && moved < 3 && u.behavior === 'advance') s.idle++;
  }
  log.lastPos.clear();
  for (const [k, v] of seen) log.lastPos.set(k, v);
  push(log.samples, { t: world.time, f: out });
}

/** End of a lab run: close every fight still open, so that the analysis sees it. */
export function finalizeBattleLog(world: World): void {
  for (const e of [...world.battle.openEng.values()]) closeEngagement(world, e);
}

/** Plain-JSON copy of the records (for media/stats dumps). */
export function battleRecords(log: BattleLog): Pick<BattleLog, 'engagements' | 'captures' | 'samples' | 'skirmishes'> {
  return { engagements: log.engagements, captures: log.captures, samples: log.samples, skirmishes: log.skirmishes };
}
