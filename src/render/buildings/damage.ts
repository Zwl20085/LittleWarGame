import type { Building, Terrain } from '../../sim/terrain';
import { buildingIndexAt, buildingsNear } from '../../sim/buildings';
import { footprintGap, HitSlots, wallPoint } from './hitSlots';
import type { DamageState } from './look';

/**
 * Render-side building damage (5.0 Phase 5). The sim keeps its building damage ledger inside the
 * worker (sim/buildings.ts: accumulated HE per building, collapse at a per-kind threshold) and
 * does not ship it in snapshots; it does ship every explosion. This ledger reads those events:
 *
 * - collapse (ruined) is exact: the sim marks a collapse with an HE explosion centred on the
 *   building (x, z) with radius min(16, 6 + max(w, d) / 2); that signature selects the building.
 * - damage (shell holes, blown windows) is inferred from blasts landing on or against the
 *   footprint (same 2.5 m pad as the sim): one large blast or two smaller ones.
 *
 * No sim field is added. Events trimmed by the worker under load (it keeps the last 350 per
 * snapshot) can be missed; the state then lags until the next hit.
 */

/** Pad round a footprint for a blast to count (sim/buildings.ts noteBuildingHit uses 2.5). */
const PAD = 2.5;
/** Damage score that marks a building damaged: radius >= 6 scores 2, radius >= 2.5 scores 1. */
const DAMAGED_AT = 2;
const MIN_RADIUS = 2.5;

export interface BlastEvent {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly kind: string;
  /** Burst height (world y); the footprint's ground when unknown. */
  readonly y?: number;
}

/** A blast marks buildings whose footprint lies within this reach (m) of its centre. */
export function blastReach(radius: number): number {
  return 0.5 + radius * 0.6;
}

/** Small-arms rounds ending this close (m) to a footprint may chip its wall; the share that do. */
const CHIP_REACH = 5.0;
const CHIP_SHARE = 0.6;
const CHIP_RADIUS = 0.9;

/** Rounds: path sample step (m), the stretch before the end sampled (m), the muzzle stretch skipped, the share that chip. */
const SHOT_STEP = 2.5;
const SHOT_RANGE = 80;
const SHOT_SKIP = 2.5;
const SHOT_SHARE = 0.85;
/** Render-side wear per chip and per small blast (damaged at DAMAGED_AT = 2). */
const CHIP_WEAR = 0.12;
/** Render-side wear of a blast mark on a building (scaled by radius / 4, at most this). */
const BLAST_WEAR = 0.5;
const SMALL_BLAST_WEAR = 0.35;
/** Rounds per volley by weapon (sim weapon ids); others ROUNDS_DEFAULT. */
const ROUNDS: Readonly<Record<string, number>> = { rifle: 8, recon_rifle: 8, engineer_rifle: 6, mg: 25, coax_mg: 20 };
const ROUNDS_DEFAULT = 6;
/** Volley spread round its target (m), footprint pad (m), wear per round on a building. */
const VOLLEY_SPREAD = 3.0;
const VOLLEY_PAD = 5.0;
const ROUND_WEAR = 0.01;

export function roundsPerVolley(weapon: string): number {
  return ROUNDS[weapon] ?? ROUNDS_DEFAULT;
}

/** Shooters this close (m) to a wall draw fire onto it; the share of their shots that chip it. */
const COVER_REACH = 6.0;
const COVER_SHARE = 0.5;
/** A soldier dying this close (m) to a wall marks it (chip radius); a dead vehicle burns like a blast. */
const DEATH_REACH = 4.0;
const DEATH_CHIP = 1.5;
const VEHICLE_BLAST = 5;

export interface Point3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Deterministic value in [0, 1) of a point (which rounds strike). */
function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(Math.round(x * 16) | 0, 0x27d4eb2d) ^ Math.imul(Math.round(z * 16) | 0, 0x165667b1) ^ Math.imul(Math.round(y * 16) | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** The sim's collapse signature for building `b`. */
export function isCollapseBlast(b: Building, e: BlastEvent): boolean {
  if (e.kind !== 'he') return false;
  if (Math.abs(e.x - b.x) > 1e-3 || Math.abs(e.z - b.z) > 1e-3) return false;
  return Math.abs(e.radius - Math.min(16, 6 + Math.max(b.w, b.d) * 0.5)) < 1e-3;
}

/** A burnt, churned patch of ground (the ground scar map's `scorch`). */
export interface GroundScorch {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly soot: number;
  readonly churn: number;
  readonly seed: number;
}

/** Where a ruin's collapse marks the ground: burnt and strewn a little past its walls. */
export function ruinScorch(b: Building, seed: number): GroundScorch {
  return { x: b.x, z: b.z, radius: Math.hypot(b.w, b.d) * 0.62 + 1.5, soot: 0.7, churn: 0.9, seed };
}

export class DamageLedger {
  private readonly score = new Map<number, number>();
  private readonly states = new Map<number, DamageState>();
  /** Bumped whenever a building changes state. */
  version = 0;
  /** Buildings whose state changed since the last drain. */
  private readonly changed = new Set<number>();

  /** Progressive marks (blasts, small-arms chips) between the stepped states. */
  readonly hits: HitSlots;

  constructor(private readonly terrain: Terrain, private readonly lookup: (t: Terrain, x: number, z: number, pad: number) => number = buildingIndexAt) {
    this.hits = new HitSlots(terrain.buildings.length);
  }

  stateOf(k: number): DamageState {
    return this.states.get(k) ?? 0;
  }

  private readonly sides = new Map<number, number>();

  /** World angle atan2(dx, dz) from the building centre to its last off-centre hit (NaN: none). */
  hitAngle(k: number): number {
    return this.sides.get(k) ?? NaN;
  }

  private readonly near: number[] = [];

  /** Feed one explosion; returns the index of a building whose state changed, or -1. */
  note(e: BlastEvent): number {
    this.mark(e);
    if (!(e.radius >= MIN_RADIUS)) {
      // Small blasts (anti-tank rounds, grenades) against a wall wear the building down too.
      const ks = this.lookup(this.terrain, e.x, e.z, PAD);
      return ks >= 0 && this.wear(ks, SMALL_BLAST_WEAR) ? ks : -1;
    }
    // A collapse blast sits on its building's centre: look it up without the pad first, so a
    // neighbour whose padded footprint also covers the point cannot take it.
    const kc = this.lookup(this.terrain, e.x, e.z, 0);
    const collapse = kc >= 0 && isCollapseBlast(this.terrain.buildings[kc], e);
    const k = collapse ? kc : this.lookup(this.terrain, e.x, e.z, PAD);
    if (k < 0) return -1;
    const prev = this.stateOf(k);
    if (prev === 2) return -1;
    const b = this.terrain.buildings[k];
    if (!collapse && Math.hypot(e.x - b.x, e.z - b.z) > 0.5) this.sides.set(k, Math.atan2(e.x - b.x, e.z - b.z));
    let next: DamageState = prev;
    if (collapse) next = 2;
    else {
      const s = (this.score.get(k) ?? 0) + (e.radius >= 6 ? 2 : 1);
      this.score.set(k, s);
      if (s >= DAMAGED_AT) next = 1;
    }
    if (next === prev) return -1;
    this.states.set(k, next);
    if (next === 2) this.hits.clear(k);
    this.changed.add(k);
    this.version++;
    return k;
  }

  /**
   * Render-side stepping: marks that do not reach the sim's thresholds (chips, small blasts)
   * still add up; enough of them turn the building damaged in this ledger (never in the sim).
   * Returns whether its state changed.
   */
  private wear(k: number, amount: number): boolean {
    if (this.stateOf(k) !== 0) return false;
    const s = (this.score.get(k) ?? 0) + amount;
    this.score.set(k, s);
    if (s < DAMAGED_AT) return false;
    this.states.set(k, 1);
    this.changed.add(k);
    this.version++;
    return true;
  }

  /** Ground beside a hit wall gets debris (the renderer routes it to the scar map); null: none. */
  onGround: ((x: number, z: number, radius: number) => void) | null = null;

  /** A death at `p`: a vehicle burns like a blast; a soldier falling at a wall marks it. */
  death(p: Point3, vehicle: boolean): void {
    if (vehicle) {
      this.mark({ x: p.x, z: p.z, radius: VEHICLE_BLAST, kind: 'he', y: p.y + 1 });
      return;
    }
    let best = -1;
    let gap = DEATH_REACH;
    for (const k of buildingsNear(this.terrain, p, DEATH_REACH, this.near)) {
      const g = footprintGap(this.terrain.buildings[k], p.x, p.z);
      if (g <= gap && this.stateOf(k) !== 2) { gap = g; best = k; }
    }
    if (best < 0) return;
    const b = this.terrain.buildings[best];
    const w = wallPoint(b, p.x, p.z);
    if (this.hits.add(best, { x: w.x, y: p.y + 1, z: w.z }, DEATH_CHIP, 'chip', b) !== 'none') this.wear(best, CHIP_WEAR * 3);
  }

  /**
   * A shooter at `from` firing toward `to`: men fighting from beside a building draw fire onto
   * the wall they shelter behind. A (deterministic) share of such shots chips that wall.
   */
  cover(from: Point3, to: Point3): void {
    if (hash3(from.x + to.x, from.y, from.z + to.z) > COVER_SHARE) return;
    let best = -1;
    let gap = COVER_REACH;
    for (const k of buildingsNear(this.terrain, from, COVER_REACH, this.near)) {
      const g = footprintGap(this.terrain.buildings[k], from.x, from.z);
      if (g <= gap && this.stateOf(k) !== 2) { gap = g; best = k; }
    }
    if (best < 0) return;
    const b = this.terrain.buildings[best];
    const w = wallPoint(b, from.x, from.z);
    this.hits.add(best, { x: w.x, y: from.y + 1.2, z: w.z }, CHIP_RADIUS, 'chip', b);
    this.wear(best, CHIP_WEAR);
  }

  /**
   * One 'tracer' event is a whole squad volley (sim combat.ts): `roundsPerVolley(weapon)` rounds
   * spread round `to` (deterministic, from the event data). Each round landing within
   * VOLLEY_PAD m of a footprint chips the wall facing the shooters, at about the height it flew,
   * and wears the building a little (damaged after about a minute of the busiest fire).
   */
  volley(from: Point3, to: Point3, weapon: string): void {
    const n = roundsPerVolley(weapon);
    const dx = from.x - to.x;
    const dz = from.z - to.z;
    const L = Math.hypot(dx, dz) || 1;
    for (let i = 0; i < n; i++) {
      const a = hash3(to.x + i * 1.7, to.y, to.z - i * 0.9) * Math.PI * 2;
      const r = 0.5 + hash3(to.z + i, to.x - i * 2.3, to.y) * VOLLEY_SPREAD;
      const px = to.x + Math.cos(a) * r;
      const pz = to.z + Math.sin(a) * r;
      let best = -1;
      let gap = VOLLEY_PAD;
      for (const k of buildingsNear(this.terrain, { x: px, z: pz }, VOLLEY_PAD, this.near)) {
        const g = footprintGap(this.terrain.buildings[k], px, pz);
        if (g <= gap && this.stateOf(k) !== 2) { gap = g; best = k; }
      }
      if (best < 0) continue;
      const b = this.terrain.buildings[best];
      // The wall facing the shooters: the one nearest a point a few metres toward them.
      const w = wallPoint(b, px + (dx / L) * 4, pz + (dz / L) * 4);
      const y = to.y + 0.2 + hash3(px, pz, i) * 2.2;
      this.hits.add(best, { x: w.x, y, z: w.z }, CHIP_RADIUS, 'chip', b);
      this.wear(best, ROUND_WEAR);
    }
  }

  /** A small-arms round ending at (x, y, z): chips the wall it ends at, if any. */
  chip(x: number, y: number, z: number, from?: { readonly x: number; readonly z: number }): void {
    // Rounds aimed at men beside a building often strike it: some of those ending near a wall
    // (a deterministic share) chip the nearest wall at about the height they flew.
    if (hash3(x, y, z) > CHIP_SHARE) return;
    let best = -1;
    let gap = CHIP_REACH;
    for (const k of buildingsNear(this.terrain, { x, z }, CHIP_REACH, this.near)) {
      const g = footprintGap(this.terrain.buildings[k], x, z);
      if (g <= gap && this.stateOf(k) !== 2) { gap = g; best = k; }
    }
    if (best < 0) return;
    const b = this.terrain.buildings[best];
    const w = wallPoint(b, from && gap === 0 ? from.x : x, from && gap === 0 ? from.z : z);
    this.hits.add(best, { x: w.x, y, z: w.z }, CHIP_RADIUS, 'chip', b);
    this.wear(best, CHIP_WEAR);
  }

  /**
   * A small-arms round flying from `from` to `to`: where its path first enters a footprint below
   * the roof, a (deterministic) share of rounds chips the wall it meets.
   */
  shot(from: Point3, to: Point3): void {
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const len = Math.hypot(dx, dz);
    if (!(len > SHOT_SKIP) || hash3(to.x, to.y, to.z) > SHOT_SHARE) return;
    // Only the last SHOT_RANGE m before the end matter (the fight round the target); the
    // sampling then costs at most SHOT_RANGE / SHOT_STEP lookups per round.
    const f0 = Math.max(0, 1 - SHOT_RANGE / len);
    const n = Math.max(1, Math.ceil(((1 - f0) * len) / SHOT_STEP));
    let px = from.x + dx * f0;
    let pz = from.z + dz * f0;
    for (let i = 1; i <= n; i++) {
      const f = f0 + ((1 - f0) * i) / n;
      if (f * len < SHOT_SKIP) continue;
      const x = from.x + dx * f;
      const z = from.z + dz * f;
      const k = this.lookup(this.terrain, x, z, 0);
      if (k >= 0) {
        const b = this.terrain.buildings[k];
        const y = from.y + (to.y - from.y) * f;
        const ground = typeof this.terrain.heightAt === 'function' ? this.terrain.heightAt(b.x, b.z) : 0;
        if (y > ground + b.h || this.stateOf(k) === 2) return;
        const w = wallPoint(b, px, pz);
        this.hits.add(k, { x: w.x, y, z: w.z }, CHIP_RADIUS, 'chip', b);
        this.wear(k, CHIP_WEAR);
        return;
      }
      px = x;
      pz = z;
    }
  }

  private mark(e: BlastEvent): void {
    if (!(e.radius > 0)) return;
    const reach = blastReach(e.radius);
    for (const k of buildingsNear(this.terrain, e, reach, this.near)) {
      if (this.stateOf(k) === 2) continue;
      const b = this.terrain.buildings[k];
      // Buckets overlap: a building listed twice is marked once.
      if (this.marked.has(k) || footprintGap(b, e.x, e.z) > reach) continue;
      this.marked.add(k);
      const added = this.hits.add(k, { x: e.x, y: e.y ?? 0, z: e.z }, e.radius, 'blast', b);
      if (added === 'none') continue;
      this.wear(k, BLAST_WEAR * Math.min(1, e.radius / 4));
      if (added === 'new' && this.onGround) {
        const w = wallPoint(b, e.x, e.z);
        this.onGround(w.x, w.z, Math.min(4, 1 + e.radius * 0.35));
      }
    }
    this.marked.clear();
  }

  private readonly marked = new Set<number>();

  /** Force a state (labs, tests, screenshots). */
  set(k: number, s: DamageState): void {
    if (this.stateOf(k) === s) return;
    if (s === 0) this.states.delete(k);
    else this.states.set(k, s);
    this.changed.add(k);
    this.version++;
  }

  /** Buildings changed since the last call (cleared). */
  drain(): number[] {
    const out = [...this.changed];
    this.changed.clear();
    return out;
  }
}
