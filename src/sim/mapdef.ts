import type { Wonder } from './wonder';
import type { Strip } from './airstrip';
import type { CapitalRing } from './capitalRoads';
import type { SeaDef } from './naval/coast';
import type { V2 } from './vec';

export type ObjectiveType = 'settlement' | 'observation';

export interface HillDef {
  readonly x: number;
  readonly z: number;
  readonly r: number;
  readonly h: number;
  /** Optional flat plateau height (m) — the hill is clipped to this. */
  readonly plateau?: number;
}

export interface RidgeDef {
  readonly a: V2;
  readonly b: V2;
  readonly width: number;
  readonly h: number;
}

export interface CityDef {
  readonly name: { zh: string; en: string };
  readonly hq: V2;
  readonly exit: V2;
  readonly truck: V2;
  readonly vanguard: V2[];
  readonly recon: V2;
  readonly strongpoints: { pos: V2; facingDeg: number }[];
  /** Direction toward the battlefield (radians), for initial facing. */
  readonly forwardDeg: number;
  /** 6.0 the capital's ring roads and gates (capitalRoads.ts; the roads themselves are in MapDef.roads). Absent: a map without them (labs, tests). */
  readonly ring?: CapitalRing;
  /** The ground of the capital's airfield (airstrip.ts), level and kept free. Absent on a map made by hand. */
  readonly strip?: Strip;
}

export interface ObjectiveDef {
  readonly id: string;
  readonly type: ObjectiveType;
  readonly pos: V2;
  readonly name: { zh: string; en: string };
  /** Settlement size (generated maps): drives capture time, income and production slots. */
  readonly kind?: 'point' | 'village' | 'town' | 'city';
  /** Counts toward the majority-control resolve bleed (GAME_DESIGN §5.3). */
  readonly strategic?: boolean;
  readonly radius?: number;
}

/** Named geographic features, for map labels, terrain readouts and AI terrain analysis. */
export type FeatureKind = 'mountain' | 'hill' | 'river' | 'lake' | 'forest' | 'town' | 'city' | 'pass' | 'bridge' | 'ford' | 'wonder';

export interface MapFeature {
  readonly kind: FeatureKind;
  readonly name: { zh: string; en: string };
  readonly pos: V2;
  /** Approximate extent radius (m) for label placement / hover hit-testing. */
  readonly radius: number;
  /** Of a wonder (wonder.ts): what it is and the way it is turned (rad). */
  readonly wonder?: Wonder;
}

export type SettlementKind = 'village' | 'town' | 'city' | 'capital';

export interface TownDef {
  readonly x: number;
  readonly z: number;
  readonly r: number;
  readonly buildings: number;
  /** Layout style: villages are organic clusters, towns/cities get street grids and landmarks. */
  readonly kind?: SettlementKind;
  /** The way its street grid is turned (rad): the one its roads meet (roadShape.ts); absent: drawn by lot. */
  readonly streetAng?: number;
}

/** 6.0 one stretch of a river's width profile (riverProfile.ts), by arc length along `RiverDef.points`. */
export interface RiverStretch {
  readonly s0: number;
  readonly s1: number;
  /** Channel width (m); the wider of two neighbours eases to the narrower inside its own length. */
  readonly width: number;
  /** Shallow: foot troops wade it (Ground.Ford); vehicles need a deck. Else deep water. */
  readonly fordable: boolean;
}

export interface RiverDef {
  readonly points: V2[];
  /** Channel width (m). With a `profile`: the narrowest stretch's width (local width: riverProfile.widthAtS). */
  readonly width: number;
  /** Ford points. With a `profile`: the middles of its fordable stretches (labels, AI chokepoints). */
  readonly fords: V2[];
  /**
   * 6.0 width profile: contiguous stretches from 0 to the river's length. Absent (hand-made test maps): constant
   * `width`, shallow around each ford point.
   */
  readonly profile?: RiverStretch[];
}

/** 3.0 railway station: `placeIdx` = objective index of its settlement, or −1 − cityIdx for a capital. */
export interface RailStationDef {
  readonly pos: V2;
  readonly placeIdx: number;
}

/** 3.0 railway line between two stations (indices into `MapDef.stations`), as a polyline a → b. */
export interface RailLineDef {
  readonly a: number;
  readonly b: number;
  readonly pts: V2[];
}

export interface MapDef {
  readonly id: string;
  readonly name: { zh: string; en: string };
  readonly width: number;
  readonly depth: number;
  readonly seed: number;
  readonly baseHeight: number;
  readonly noiseAmp: number;
  readonly hills: HillDef[];
  readonly ridges: RidgeDef[];
  readonly roads: V2[][];
  readonly forests: { x: number; z: number; r: number }[];
  readonly towns: TownDef[];
  readonly mud: { x: number; z: number; r: number }[];
  /** Rivers: deep water is impassable; roads crossing become bridges; fords are shallow crossings. */
  readonly rivers: RiverDef[];
  readonly cities: CityDef[];
  readonly objectives: ObjectiveDef[];
  /** Named features (generated maps fill this; hand-made maps may leave it empty). */
  readonly features?: MapFeature[];
  /**
   * Optional precomputed heightfield on a 4 m grid ((width/4+1) × (depth/4+1), row-major by z).
   * When present it replaces hills/ridges/noise. Generated maps use this.
   */
  readonly heightfield?: Float32Array;
  /** 3.0 railways (railgen.ts; generated maps only): a data layer beside the roads, not a ground type. */
  readonly rails?: RailLineDef[];
  readonly stations?: RailStationDef[];
  /** The sea round the land (generated maps; the fixed test maps have none). */
  readonly sea?: SeaDef;
}
