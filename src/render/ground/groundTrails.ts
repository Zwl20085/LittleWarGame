import type { Rules } from '../../data/types';
import { moveClassOf, transportRules } from '../../sim/transport';
import type { Unit } from '../../sim/types';
import { VEHICLE_SCALE } from '../unitModels';
import { TANKS } from '../vehicleModels';
import { MarkKind } from './scarMarks';
import type { ScarMap } from './scarMap';
import { TrackRecorder, type TrackSource } from './trackRecorder';

/** Tread centre inset from the hull side on the tank models (m, before the 1.75x model scale). */
const TRACK_INSET = 0.54;
const DEFAULT_TRACKED_GAUGE = 3.6;
const WHEELED_GAUGE = 2.9;
/** Ground code of roads (sim Ground.Road) and the longer rut step there (packed surface). */
const ROAD = 1;
export const ROAD_STEP_SCALE = 2.5;
/** A squad's passage only flattens grass a little; paths appear where many pass. */
const TRAMPLE_STRENGTH = 0.35;

/** Gauge (m between tread centres) of a drawn vehicle type. */
export function rutGauge(unitId: string, tracked: boolean): number {
  if (!tracked) return WHEELED_GAUGE;
  const s = TANKS[unitId];
  return s ? (s.width - TRACK_INSET) * VEHICLE_SCALE : DEFAULT_TRACKED_GAUGE;
}

/** Width (m) of the path a squad tramples. */
export const TRAMPLE_WIDTH = 3;
/** Ground codes (sim Ground) where foot traffic leaves no visible path: road, town, water, ford. */
const NO_TRAMPLE = new Set([1, 3, 5, 6]);

/** The mark a unit leaves when it moves (none while riding a truck, a tank or a train). */
export function trailKind(u: Unit, rules: Rules): MarkKind | null {
  if (u.mounted || u.ridingTankId != null) return null;
  if (u.def.kind === 'infantry') return MarkKind.Trample;
  if (u.def.kind !== 'vehicle') return null;
  return moveClassOf(transportRules(rules), u.def) === 'wheeled' ? MarkKind.RutWheeled : MarkKind.RutTracked;
}

interface MutableSource {
  id: number;
  x: number;
  z: number;
  mark: MarkKind | null;
  width: number;
  stepScale: number;
}

/**
 * Feeds the scar map with vehicle ruts from the mirrored sim world, once per sim snapshot
 * (tick change), so trails follow the sim's own positions at any game speed.
 */
export class GroundTrails {
  private readonly recorder = new TrackRecorder();
  private lastTick = -1;
  private readonly src: MutableSource = { id: 0, x: 0, z: 0, mark: null, width: 0, stepScale: 1 };

  /** Infantry trampling on / off (lower tiers drop it). */
  trample = true;

  constructor(private readonly scars: ScarMap, private readonly rules: Rules, private readonly groundAt: (x: number, z: number) => number) {}

  update(units: ReadonlyMap<number, Unit>, tick: number): void {
    if (tick === this.lastTick) return;
    this.lastTick = tick;
    for (const s of this.recorder.update(this.sources(units))) this.scars.trail(s.kind, s, s.width, s.kind === MarkKind.Trample ? TRAMPLE_STRENGTH : 1, s.seed);
  }

  /** One reused source object per unit (the recorder reads it before the next is yielded). */
  private *sources(units: ReadonlyMap<number, Unit>): Generator<TrackSource> {
    const src = this.src;
    for (const u of units.values()) {
      let mark = trailKind(u, this.rules);
      if (mark === null || (mark === MarkKind.Trample && !this.trample)) continue;
      const g = this.groundAt(u.pos.x, u.pos.z);
      // Squads on roads and in towns keep their trail alive (no gap) but leave no mark there.
      if (mark === MarkKind.Trample && NO_TRAMPLE.has(g)) mark = null;
      src.id = u.id;
      src.x = u.pos.x;
      src.z = u.pos.z;
      src.mark = mark;
      src.width = mark === MarkKind.Trample ? TRAMPLE_WIDTH : rutGauge(u.def.id, mark === MarkKind.RutTracked);
      src.stepScale = g === ROAD ? ROAD_STEP_SCALE : 1;
      yield src;
    }
  }

  clear(): void {
    this.recorder.clear();
  }
}
