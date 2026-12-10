import { hashFinal, hashMix } from '../fx/rng';
import { MarkKind, type Segment } from './scarMarks';

/** What the recorder needs from a unit (read from the mirrored sim world; never written). */
export interface TrackSource {
  readonly id: number;
  readonly x: number;
  readonly z: number;
  /** Which mark the unit leaves: tracked / wheeled ruts or trampling; null leaves none. */
  readonly mark: MarkKind | null;
  /** Gauge of ruts / width of a trampled path (m), carried onto the segment. */
  readonly width: number;
  /** Step multiplier (roads: longer segments, fewer marks); 1 when omitted. */
  readonly stepScale?: number;
}

export interface TrackStep {
  /** Metres moved before a segment is emitted. */
  readonly step: number;
  /** A jump longer than this (rail, embarking, respawn) restarts the trail without a segment. */
  readonly jump: number;
}

export const TRACK_STEPS: Readonly<Record<number, TrackStep>> = {
  [MarkKind.RutTracked]: { step: 3, jump: 40 },
  [MarkKind.RutWheeled]: { step: 4, jump: 60 },
  [MarkKind.Trample]: { step: 8, jump: 30 },
};

export interface TrackSegment extends Segment {
  readonly kind: MarkKind;
  readonly width: number;
  readonly seed: number;
}

interface Trail {
  x: number;
  z: number;
  n: number;
  seen: number;
}

/**
 * Turns unit positions into trail segments: each unit's last mark point is remembered and a
 * segment is emitted once the unit is `step` metres away from it. Positions come from the sim
 * (snapshot), not from interpolated render positions, and segment seeds come from the unit id
 * and its segment count, so the same war leaves the same trails.
 */
export class TrackRecorder {
  private readonly trails = new Map<number, Trail>();
  private gen = 0;

  /** Feed every unit once per sim snapshot; returns the segments emitted. */
  update(units: Iterable<TrackSource>): TrackSegment[] {
    const out: TrackSegment[] = [];
    const g = ++this.gen;
    for (const u of units) {
      const t = this.trails.get(u.id);
      if (u.mark === null) {
        // Not marking here (road, town, riding): carry the trail along so no segment spans the gap.
        if (t) {
          t.x = u.x;
          t.z = u.z;
          t.seen = g;
        }
        continue;
      }
      const cfg = TRACK_STEPS[u.mark];
      if (!cfg) continue;
      if (!t) {
        this.trails.set(u.id, { x: u.x, z: u.z, n: 0, seen: g });
        continue;
      }
      t.seen = g;
      const d = Math.hypot(u.x - t.x, u.z - t.z);
      if (d > cfg.jump) {
        t.x = u.x;
        t.z = u.z;
        continue;
      }
      if (d < cfg.step * (u.stepScale ?? 1)) continue;
      out.push({ kind: u.mark, width: u.width, x0: t.x, z0: t.z, x1: u.x, z1: u.z, seed: hashFinal(hashMix(hashMix(0x51ed270b, u.id), t.n)) });
      t.x = u.x;
      t.z = u.z;
      t.n++;
    }
    // Forget units that were not in this snapshot (dead, removed).
    for (const [id, t] of this.trails) if (t.seen !== g) this.trails.delete(id);
    return out;
  }

  get tracked(): number {
    return this.trails.size;
  }

  clear(): void {
    this.trails.clear();
  }
}
