import { footprintPoints, rectsClear, type CountrysideField } from './countrysideField';
import type { RoadsideGround } from './roadside';
import type { Rng } from './rng';
import { Ground, type Building } from './terrain';
import type { V2 } from './vec';

/**
 * 5.1 countryside placer: checks a whole site (every footprint on dry, gentle, open ground, off
 * the road and rail corridors, forest edges and keep-outs, apart from every building and farm lane
 * so far) and commits it with its yard and lane (visual data for the ground: countrysideWorn).
 */

export type SiteKind = 'ribbon' | 'street' | 'suburb' | 'farm' | 'hamlet' | 'halt' | 'mill' | 'lodge' | 'works';

export interface PlaceOpts {
  /** Footprints may stand on forest ground (the site gets a clearing). */
  readonly forest?: boolean;
  /** Mills: the flood-plain rule shrinks to the bank clearance. */
  readonly bank?: boolean;
  /** Farm lane, a polyline from a road point to the site (visual track; kept free of later buildings). */
  readonly lane?: ReadonlyArray<V2>;
}

/** One placed site: its buildings, yard disc and optional lane (render reads these). */
export interface CountrysideSite {
  readonly kind: SiteKind;
  readonly buildings: ReadonlyArray<Building>;
  readonly x: number;
  readonly z: number;
  /** Yard radius (m) around (x, z): worn ground, no crops. */
  readonly yardR: number;
  readonly lane: ReadonlyArray<V2> | null;
}

const BUCKET = 32;
/** Sites that stand in rows along a road (side gardens, not open yards, between neighbours). */
const ROWS: ReadonlySet<SiteKind> = new Set<SiteKind>(['ribbon', 'street', 'suburb', 'hamlet']);
/** Lane half-width (m) kept free of later buildings. */
const LANE_HALF = 2;
const PTS: V2[] = [];

/** The lane as a thin footprint (occupancy only, never a building). */
function laneRect(a: V2, b: V2): Building {
  const L = Math.hypot(b.x - a.x, b.z - a.z);
  return { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, w: L, d: LANE_HALF * 2, h: 0, rot: -Math.atan2(b.z - a.z, b.x - a.x), kind: 'barn' };
}

export class Placer {
  readonly placed: Building[] = [];
  readonly forested: Building[] = [];
  readonly sites: CountrysideSite[] = [];
  readonly bySite: Partial<Record<SiteKind, number>> = {};
  private readonly cells = new Map<number, Building[]>();

  constructor(readonly t: RoadsideGround, readonly field: CountrysideField, readonly rng: Rng, existing: ReadonlyArray<Building>) {
    for (const b of existing) this.index(b);
  }

  private index(b: Building): void {
    const k = Math.floor(b.x / BUCKET) * 65536 + Math.floor(b.z / BUCKET);
    const list = this.cells.get(k);
    if (list) list.push(b);
    else this.cells.set(k, [b]);
  }

  /** Nothing (building or lane) within `gap` of b's walls (bucket scan out to the reach of b). */
  private clearOf(b: Building, gap: number): boolean {
    const ci = Math.floor(b.x / BUCKET);
    const cj = Math.floor(b.z / BUCKET);
    const r = 2 + Math.ceil(Math.hypot(b.w, b.d) / 2 / BUCKET);
    for (let j = cj - r; j <= cj + r; j++) for (let i = ci - r; i <= ci + r; i++) {
      for (const o of this.cells.get(i * 65536 + j) ?? []) if (!rectsClear(o, b, gap)) return false;
    }
    return true;
  }

  /** Ground, slope, corridor, forest-edge and keep-out rules for one footprint. */
  ok(b: Building, opts: PlaceOpts = {}): boolean {
    const f = this.field;
    const c = f.rules.clear;
    const t = this.t;
    if (f.keep.hits(b.x, b.z, Math.hypot(b.w, b.d) / 2)) return false;
    if (f.riverEdge(b.x, b.z) < (opts.bank ? 6 : f.rules.floodM)) return false;
    for (const p of footprintPoints(b, c.roadMarginM, PTS)) {
      if (p.x < c.edgeM || p.z < c.edgeM || p.x > t.width - c.edgeM || p.z > t.depth - c.edgeM) return false;
      const g = t.groundAt(p.x, p.z);
      if (g !== Ground.Open && g !== Ground.Mud && !(opts.forest && g === Ground.Forest)) return false;
      if (t.slopeAt(p.x, p.z) > f.rules.slopeDeg[1]) return false;
      if (f.rails.nearest(p.x, p.z).d < c.railM) return false;
    }
    for (const p of footprintPoints(b, 0, PTS)) if (f.roads.nearest(p.x, p.z).d < c.roadClearM) return false;
    if (!opts.forest) for (const p of footprintPoints(b, c.forestEdgeM, PTS)) if (t.groundAt(p.x, p.z) === Ground.Forest) return false;
    return true;
  }

  /** A lane polyline crosses no water and no building / earlier lane. */
  laneOk(pts: ReadonlyArray<V2>): boolean {
    for (let i = 0; i < pts.length - 1; i++) if (!this.segOk(pts[i], pts[i + 1])) return false;
    return true;
  }

  private segOk(a: V2, b: V2): boolean {
    const L = Math.hypot(b.x - a.x, b.z - a.z);
    for (let s = 0; s <= L; s += 3) {
      const g = this.t.groundAt(a.x + ((b.x - a.x) * s) / L, a.z + ((b.z - a.z) * s) / L);
      if (g === Ground.Water || g === Ground.Ford) return false;
    }
    return L < 4 || this.clearOf(laneRect(a, b), 0.5);
  }

  /** Place the whole site or nothing. */
  tryPlace(bs: ReadonlyArray<Building>, site: SiteKind, opts: PlaceOpts = {}): boolean {
    const c = this.field.rules.clear;
    const gap = ROWS.has(site) ? c.rowGapM : c.siteGapM;
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i];
      if (!this.clearOf(b, gap) || !this.ok(b, opts)) return false;
      for (let k = 0; k < i; k++) if (!rectsClear(bs[k], b, c.clusterGapM)) return false;
    }
    if (opts.lane && !this.laneOk(opts.lane)) return false;
    this.commit(bs, site, opts);
    return true;
  }

  private commit(bs: ReadonlyArray<Building>, site: SiteKind, opts: PlaceOpts): void {
    let x = 0;
    let z = 0;
    for (const b of bs) {
      this.placed.push(b);
      this.index(b);
      if (opts.forest) this.forested.push(b);
      x += b.x / bs.length;
      z += b.z / bs.length;
    }
    let yardR = 0;
    for (const b of bs) yardR = Math.max(yardR, Math.hypot(b.x - x, b.z - z) + Math.hypot(b.w, b.d) / 2);
    const lane = opts.lane ?? [];
    for (let i = 0; i < lane.length - 1; i++) if (Math.hypot(lane[i + 1].x - lane[i].x, lane[i + 1].z - lane[i].z) >= 4) this.index(laneRect(lane[i], lane[i + 1]));
    this.sites.push({ kind: site, buildings: bs, x, z, yardR: yardR + 3, lane: opts.lane ?? null });
    this.bySite[site] = (this.bySite[site] ?? 0) + bs.length;
  }
}
