// Part of the Rust core (scripts/quickwar/watched.ts): after a change run `npm run core:check` (docs/CORE.md).
import type { Unit } from '../../src/sim/types';
import { dist, type V2 } from '../../src/sim/vec';
import type { World } from '../../src/sim/world';
import type { Fires } from '../lab/core/fires';
import type { WarRecord } from '../lab/record/record';
import { worldHash } from '../lab/record/recorder';

/** Read-only observer of a war: everything the 5.1 gates looked at, and who holds the resource points behind each capital. */
export const PROBE = { discM: 40, discEveryS: 20, homeEveryS: 60, capturesAtS: 300 } as const;

/** Objectives whose nearest capital is a side's own; `rear`: also on the far side of that capital, away from the middle of the map. */
export interface Homeland { readonly home: ReadonlySet<string>; readonly rear: ReadonlySet<string> }

export function homelands(objectives: readonly { readonly id: string; readonly pos: V2 }[], capitals: readonly V2[], centre: V2): Homeland[] {
  return capitals.map((hq, f) => {
    const home = objectives.filter((o) => capitals.every((c, k) => k === f || dist(hq, o.pos) < dist(c, o.pos)));
    const rear = home.filter((o) => (o.pos.x - hq.x) * (centre.x - hq.x) + (o.pos.z - hq.z) * (centre.z - hq.z) < 0);
    return { home: new Set(home.map((o) => o.id)), rear: new Set(rear.map((o) => o.id)) };
  });
}

/** Most units with a centre within `r` of one of them. */
export function densestDisc(ps: readonly V2[], r: number): { readonly n: number; readonly at: V2 | null } {
  const grid = new Map<string, V2[]>();
  const key = (x: number, z: number): string => `${Math.floor(x / r)},${Math.floor(z / r)}`;
  for (const p of ps) { const k = key(p.x, p.z); const c = grid.get(k); if (c) c.push(p); else grid.set(k, [p]); }
  let best: { n: number; at: V2 | null } = { n: 0, at: null };
  for (const p of ps) {
    let n = 0;
    for (const dx of [-r, 0, r]) for (const dz of [-r, 0, r]) for (const o of grid.get(key(p.x + dx, p.z + dz)) ?? []) if (dist(o, p) <= r) n++;
    if (n > best.n) best = { n, at: { x: p.x, z: p.z } };
  }
  return best;
}

/** At one moment, per side: its own places held of all its home / rear places, and places held in all. */
export interface HomeSample { readonly t: number; readonly held: readonly { readonly home: number; readonly rear: number; readonly all: number; readonly units: number; readonly incP: number; readonly incM: number }[] }

export interface WarResult {
  readonly seed: number;
  readonly endS: number;
  readonly wallS: number;
  readonly winner: readonly number[] | null;
  readonly eliminatedAt: readonly (number | null)[];
  readonly captures300: number;
  readonly captures: number;
  /** Class -> units destroyed, units lost (all sides): from the war recorder (war.killsOf); with --norecord from stats.ts, where a fixed crew's kills count for its unit type. */
  readonly kills: Readonly<Record<string, readonly [number, number]>>;
  readonly disc: { readonly n: number; readonly t: number; readonly at: V2 | null };
  /** Shooting events of foot squads, and those on the move. */
  readonly foot: readonly [number, number];
  readonly homeOf: readonly { readonly home: number; readonly rear: number }[];
  readonly samples: readonly HomeSample[];
  /** With --fires: kills by arm, the guns' time, every loss (scripts/lab/core/fires.ts). */
  readonly fires?: Fires;
  /** Hash of the end state (recorder.worldHash): the same war has the same one. */
  readonly hash?: string;
  /** What the war recorder kept (scripts/lab/record); absent with --norecord. */
  readonly record?: WarRecord;
}

const onField = (u: Unit): boolean => u.hp > 0 && !u.rail && !u.mounted && u.ridingTankId == null;

/** Per-tick scratch, mutated in place; `result` reads it out. */
export class WarProbe {
  private captures = 0;
  private captures300 = 0;
  private readonly owner: Map<string, number>;
  private readonly foot: [number, number] = [0, 0];
  private disc: { n: number; t: number; at: V2 | null } = { n: 0, t: 0, at: null };
  private readonly samples: HomeSample[] = [];
  private readonly lands: Homeland[];

  constructor(private readonly w: World) {
    this.owner = new Map(w.objectives.map((o) => [o.id, o.owner]));
    this.lands = homelands(w.objectives, w.factions.map((f) => w.hqPos(f.id)), { x: w.terrain.width / 2, z: w.terrain.depth / 2 });
  }

  /** After the tick that ran at time `t`. */
  tick(t: number): void {
    for (const u of this.w.aliveUnits) if (u.lastFiredAt === t && u.def.kind === 'infantry') { this.foot[0]++; if (u.moving) this.foot[1]++; }
  }

  second(s: number): void {
    const w = this.w;
    for (const o of w.objectives) if (this.owner.get(o.id) !== o.owner) { this.captures++; this.owner.set(o.id, o.owner); }
    if (s <= PROBE.capturesAtS) this.captures300 = this.captures;
    if (s % PROBE.discEveryS === 0) {
      const d = densestDisc(w.aliveUnits.filter(onField).map((u) => u.pos), PROBE.discM);
      if (d.n > this.disc.n) this.disc = { ...d, t: s };
    }
    if (s % PROBE.homeEveryS === 0) this.samples.push({ t: s, held: w.factions.map((f) => this.holdings(f.id)) });
  }

  private holdings(f: number): HomeSample['held'][number] {
    const w = this.w;
    const mine = w.objectives.filter((o) => o.owner === f);
    return {
      home: mine.filter((o) => this.lands[f].home.has(o.id)).length, rear: mine.filter((o) => this.lands[f].rear.has(o.id)).length, all: mine.length,
      units: w.factions[f].alive ? w.unitsOf(f).length : 0, incP: Math.round(w.factions[f].incomeP), incM: Math.round(w.factions[f].incomeM),
    };
  }

  result(seed: number): WarResult {
    const w = this.w;
    const kills: Record<string, [number, number]> = {};
    for (const side of w.stats.byType) for (const [id, r] of Object.entries(side)) { const k = (kills[id] ??= [0, 0]); k[0] += r.kills; k[1] += r.lost; }
    return {
      seed, endS: Math.round(w.time), wallS: 0, winner: w.result ? w.result.winners : null, eliminatedAt: w.factions.map((f) => (f.eliminatedAt === null ? null : Math.round(f.eliminatedAt))),
      captures300: this.captures300, captures: this.captures, kills, disc: this.disc, foot: this.foot, homeOf: this.lands.map((l) => ({ home: l.home.size, rear: l.rear.size })), samples: this.samples, hash: worldHash(w),
    };
  }
}
