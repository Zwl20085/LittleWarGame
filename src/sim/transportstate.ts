import type { RoadNet } from './roadnet';
import type { V2 } from './vec';

/**
 * 3.0 roads and railways: the run-time state on `world.transport` (V30_SPEC §10). Static
 * geometry comes from the map (`MapDef.roads / rails / stations`); ownership, cuts, trains and
 * engineer jobs change during the match. Plain data only (snapshot.ts mirrors a small part).
 */

/** `RailStation.placeIdx` of a station that belongs to no settlement. */
export const RAILHEAD = -1000;

export interface RailStation {
  readonly id: number;
  readonly pos: V2;
  /** Objective index of its settlement, −1 − cityIdx for a capital, or RAILHEAD: a halt engineers built in the open. */
  readonly placeIdx: number;
  /** A railhead: the faction whose ground it stands on (rail.ts railSecond); −1 for the others, whose settlement says it. */
  held: number;
  /** Lines touching this station. */
  readonly lines: number[];
}

export interface RailLine {
  readonly id: number;
  /** Station ids at the two ends (pts run a → b). */
  readonly a: number;
  readonly b: number;
  readonly pts: V2[];
  /** Cumulative length at each point. */
  readonly cum: number[];
  readonly len: number;
  /** Track torn up (a station fell to an enemy of its holder); engineers rebuild it. */
  cut: boolean;
  /** Where it is torn up: metres along it (while `cut`). */
  cutS: number;
  /** Faction that may run trains on it now (all stations held, track whole, no enemy ground across), else −1. */
  owner: number;
  /** Faction that last held every station of the line (−1 = never). */
  heldBy: number;
  /** Laid by engineers during the match. */
  readonly built: boolean;
}

export type TrainState = 'boarding' | 'running' | 'unloading';

export interface Train {
  readonly id: number;
  readonly owner: number;
  readonly from: number;
  readonly to: number;
  /** Route polyline (lines concatenated in travel order), its cumulative lengths and the line ids used. */
  readonly path: V2[];
  readonly cum: number[];
  readonly len: number;
  readonly lines: number[];
  state: TrainState;
  /** Distance travelled along `path`. */
  s: number;
  pos: V2;
  prev: V2;
  heading: number;
  /** Unit ids aboard (boarding order). */
  readonly riders: number[];
  /** Boarding: leaves at this time even if not full. Unloading: riders get off at this time. */
  timer: number;
  /** 5.0: a bridge ahead fell; the train runs only to here (path distance) and unloads. */
  stopAt?: number;
}

export type TransportJobKind = 'road' | 'rail';

/** Engineer job: lay a road a → b, rebuild a cut rail line where it is torn up, or lay track from a station. */
export interface TransportJob {
  readonly id: number;
  readonly owner: number;
  readonly kind: TransportJobKind;
  /** Where the work goes, from its start to its end: the road, the new track, or the one place where a line is torn up. */
  readonly pts: V2[];
  readonly cum: number[];
  /** Rail: the cut line to rebuild (−1 = new track). */
  readonly lineId: number;
  /** New track: the station it starts from and the objective index of the town it reaches (RAILHEAD: open ground). */
  readonly fromStation: number;
  readonly toPlace: number;
  readonly workSeconds: number;
  progress: number;
  /** Last time an engineer worked on it. */
  workedAt: number;
  /** Engineer assigned to it (unit id, −1 = none). */
  worker: number;
  readonly startedAt: number;
  /** What the job cost when ordered (refunded if it is dropped before any work). */
  readonly costP?: number;
  readonly costM?: number;
  /** New track is paid for as it is laid: what the whole of it costs. */
  readonly payM?: number;
}

/** An engineer road: a → b, and the water gaps it bridged (mirrored to the main thread, transportsnap.ts). */
export interface BuiltRoad {
  readonly a: V2;
  readonly b: V2;
  readonly gaps?: readonly (readonly [V2, V2])[];
}

/** What the main thread knows of the engineer jobs (transportsnap.ts): enough for the Engineering panel. */
export interface TransportJobView {
  readonly owner: number;
  readonly kind: TransportJobKind;
  readonly lineId: number;
  /** The observer's own jobs only (−1 for other factions' jobs). */
  readonly worker: number;
  /** New track, of the observer's own jobs (of all when he only looks on): its way (x, z, …) and how much of it lies (0..1), for the map. */
  readonly way?: Float32Array;
  readonly progress?: number;
}

/** A piece of track beside a line, joined to it at both ends: its middle is at metre `s`, `side` +1 on the right of the way the line runs. */
export interface Siding {
  readonly line: number;
  readonly s: number;
  readonly side: -1 | 1;
  /** The sides that know of it (bits). */
  seenBy: number;
}

export interface TransportState {
  readonly roads: RoadNet;
  readonly stations: RailStation[];
  readonly lines: RailLine[];
  readonly trains: Train[];
  /** Units on a rail trip that are not aboard yet (walking to a station or waiting), in order. */
  readonly riders: number[];
  readonly jobs: TransportJob[];
  /** Engineer roads laid so far (render + snapshot). */
  readonly builtRoads: BuiltRoad[];
  /** The sidings the railway guns fire from (railGuns.ts builds them; none is ever taken up). */
  sidings: Siding[];
  nextId: number;
  /** Main-thread mirror only: the open jobs as last reported by the worker (the worker uses `jobs`). */
  jobView?: TransportJobView[];
  /** Bumped when lines / stations / built roads change (render rebuilds its meshes). */
  version: number;
}
