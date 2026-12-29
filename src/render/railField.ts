import * as THREE from 'three';
import type { Terrain } from '../sim/terrain';
import type { TransportJobView, TransportState } from '../sim/transportstate';
import { sidingPoint } from '../sim/railGuns';
import { RAIL_GUN } from '../sim/railGunTable';
import type { V2 } from '../sim/vec';
import { DIET, tileOf } from './diet';
import { tintedMaterial } from './instancing';
import { Kit, paint } from './modelKit';
import { trainArtEnabled } from './trains/manifest';
import { bedHeightAlong, bedHeightNear, bedTaper, crossingAt, cumulative, lineCrossings, trackDrawn, type CrossingGap, type CrossingState, type CrossingStatus, type LineCrossing } from './trains/crossings';
import { TrackField, type GroundColorAt, type TrackFns, type TrackLine } from './trains/trackField';
import { BED_HALF_FOOT, BED_HALF_TOP, BED_TOP, GAUGE_M, RAIL_H_M, RAIL_TOP_M, SLEEPER as SLEEPER_DIMS } from './trains/trackGeometry';
import { smoothLine, straightenSpans } from './trains/lineShape';
import { groundSeason, isWinter, SNOW } from './ground/groundSnow';

/** Distance before a span over which the earth bank draws in to the ballast foot (m). */
const BANK_PULL_M = 14;
import { TrainArt } from './trains/trainArt';
import { trainGeometry, TRAIN_LEN } from './vehicleModels';

/**
 * 3.0 railways and engineer roads on the map (V30_SPEC §10), all instanced: a ballast bed,
 * sleepers every 2.4 m, two rails, a small station building at each station, dirt strips for the
 * roads engineers lay during the match, and the trains (locomotive + two wagons, faction tint).
 * Static parts are rebuilt only when `transport.version` changes (an extension or a new road);
 * trains are re-posed every frame. Cut lines show a rust-red bed so a severed railway reads at a
 * glance.
 *
 * 5.0 (trains and fortifications): the authored consist (trains/trainArt.ts: engine and tender,
 * van, flat wagon strung along the line, running gear posed from the distance run) and the
 * modelled track (trains/trackField.ts: ballast bed, sleepers at their real pitch, profiled
 * rails). `?trains=old` keeps the 4.x train and track; until the consist has loaded, or if it
 * fails, the 4.x train is drawn on the new track. `setArtEnabled` switches both at run time (A/B).
 */

const SLEEPER_STEP = 2.4;
const PIECE = 6;
const GAUGE = 1.44;
const MAX_TRAINS = 48;
const BALLAST = new THREE.Color('#5c574f');
const BALLAST_CUT = new THREE.Color('#7d4a3a');
const SLEEPER = new THREE.Color('#4b3a2a');
const RAIL = new THREE.Color('#9a9a96');
const GIRDER = new THREE.Color('#4a4d50');
const DIRT = new THREE.Color('#8c7b5e');
const TIMBER_DECK = new THREE.Color('#6e5438');
const TIMBER_RAIL = new THREE.Color('#4b3a2a');
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _e = new THREE.Euler();
const _c = new THREE.Color();

/**
 * The 5.0 track's cross-section (m), for the rail bridge art (water engineer): heights are above
 * the bed height `RailField` uses (ground, or water + 1.2 over a river).
 */
export const TRACK_SPEC = {
  gauge: GAUGE_M, bedHalfTop: BED_HALF_TOP, bedHalfFoot: BED_HALF_FOOT, bedTopY: BED_TOP, railTopY: RAIL_TOP_M,
  /** Over a bridge span there is no ballast: the sleepers' undersides sit this high, on the bridge's deck. */
  sleeperBottomY: RAIL_TOP_M - RAIL_H_M - SLEEPER_DIMS.h,
  /** Sleeper length (m): the deck must be at least this wide between its girders. */
  sleeperLength: SLEEPER_DIMS.len,
} as const;

/**
 * A rail line's water crossing: a stretch of the line (s0..s1, m along it) with its ends and the
 * deck height (`y`, a bed height). Index order is railCrossings() order.
 */
export interface RailCrossing {
  readonly line: number;
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
  readonly y: number;
}

/** A piece of straight track or road: centre, heading, length, height, and whether it bridges water. */
export interface Piece { readonly x: number; readonly z: number; readonly y: number; readonly h: number; readonly len: number; readonly cut: boolean; readonly bridge: boolean }

const SIDINGS_A_FIELD = 6;
/** The point of the ways nearest to (x, z), within 14 m. */
function nearestOn(ways: readonly (readonly V2[])[], x: number, z: number): V2 | null {
  let bd = 14 * 14;
  let qx = NaN;
  let qz = NaN;
  for (const pts of ways) for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    // (most of the ways are far off)
    if ((x < a.x - 14 && x < b.x - 14) || (x > a.x + 14 && x > b.x + 14) || (z < a.z - 14 && z < b.z - 14) || (z > a.z + 14 && z > b.z + 14)) continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const k = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / Math.max(1e-9, dx * dx + dz * dz)));
    const px = a.x + dx * k;
    const pz = a.z + dz * k;
    const d = (px - x) * (px - x) + (pz - z) * (pz - z);
    if (d < bd) { bd = d; qx = px; qz = pz; }
  }
  return Number.isNaN(qx) ? null : { x: qx, z: qz };
}

export class RailField {
  readonly group = new THREE.Group();
  private version = -1;
  private cutKey = -1;
  private statics: THREE.InstancedMesh[] = [];
  /** The player's tracks under construction: the levelled bed ahead, sleepers and rails behind the crew (rebuilt as they get on). */
  private works: THREE.InstancedMesh[] = [];
  private worksKey = '';
  /** The sidings of the railway guns: laid beside the drawn line, each when it is first known. */
  /** The sidings' track, SIDINGS_A_FIELD in each: a new one builds only the last anew. */
  private sidingTrack: TrackField[] = [];
  private sidingPts: V2[][] = [];
  private sidingsOf: TransportState['sidings'] | null = null;
  /** Rails and sleepers (sub-pixel at the overview; Phase 1a hides them there and tiles them). */
  private detail: THREE.InstancedMesh[] = [];
  /** The 4.x ballast bed (hidden while the 5.0 track is shown). */
  private oldBed: THREE.InstancedMesh | null = null;
  private detailShown = true;
  private readonly trains: THREE.InstancedMesh;
  /** 5.0 authored trains and track (null with `?trains=old`). */
  readonly art: TrainArt | null;
  readonly track: TrackField | null;
  private artOn = true;
  /** The lines with their corners rounded (render only): the track and the cars follow these. */
  /** The page's season (the vegetation's `?season=`, as ground and water read it). */
  private readonly winter = typeof location !== 'undefined' && isWinter(groundSeason(location.search));
  private snowAt: ((x: number, z: number) => number) | null = null;
  private linePts: (readonly V2[])[] = [];
  private lineCums: number[][] = [];
  private ppm = 0;
  private crossings: LineCrossing[] = [];
  /** Per crossing (index of railCrossings()): its bridge's state, set by the bridge art. */
  private crossingStatus: (CrossingStatus | undefined)[] = [];
  private trackLines: TrackLine[] = [];
  private girders: THREE.InstancedMesh | null = null;
  private girdersOn = true;
  /** Emits locomotive steam puffs while trains move along a line. */
  onSteam: ((x: number, y: number, z: number) => void) | null = null;

  /** `diet` (Phase 1a, default on): rails and sleepers tiled for culling and hidden far out. */
  constructor(private readonly terrain: Terrain, private readonly state: () => TransportState | null, private readonly colorOf: (owner: number) => string, private readonly diet = true, art = typeof location !== 'undefined' && trainArtEnabled(location.search)) {
    this.group.name = 'rails';
    this.trains = new THREE.InstancedMesh(trainGeometry(), tintedMaterial(0.75, 0.25), MAX_TRAINS);
    this.trains.name = 'rails:trains4x';
    this.trains.count = 0;
    this.trains.castShadow = true;
    this.trains.frustumCulled = false;
    this.group.add(this.trains);
    this.art = art ? new TrainArt() : null;
    this.track = art ? new TrackField() : null;
    if (this.art && this.track) {
      this.group.add(this.art.group, this.track.group);
      void this.art.load((err) => console.warn(`[trains] consist not loaded; 4.x train kept (${err instanceof Error ? err.message : String(err)})`));
    }
  }

  /** Height of the track bed at (x, z): the ground, or a bridge deck over water. */
  private bedY(x: number, z: number): { y: number; bridge: boolean } {
    const t = this.terrain;
    const i = Math.max(0, Math.min(t.nx - 1, Math.round(x / t.cell)));
    const j = Math.max(0, Math.min(t.nz - 1, Math.round(z / t.cell)));
    const w = t.waterSurface[j * t.nx + i];
    const g = t.heightAt(x, z);
    const bridge = !Number.isNaN(w) && g <= w + 0.6;
    return { y: Number.isNaN(w) ? g : Math.max(g, w + 1.2), bridge };
  }

  /** Bed height the 5.0 track and trains use: smoothed up onto rail bridge decks (no kink at the abutments). */
  /** Bed height for the cars (which do not know their line): lifted onto a crossing's deck along its own line. */
  private readonly bedHeight = (x: number, z: number): number => bedHeightNear(this.crossings, this.linePts, this.lineCums, x, z, this.trackBase(x, z));

  /** The drawn track nearest to (x, z), within 14 m: its middle and the height of its bed (railway guns: units/railGunView.ts). */
  readonly trackUnder = (x: number, z: number): { x: number; y: number; z: number } | null => {
    const p = nearestOn([...this.sidingPts, ...this.linePts], x, z);
    return p ? { x: p.x, y: this.bedHeight(p.x, p.z), z: p.z } : null;
  };

  /**
   * Track height off the crossings: the ground, kept just clear of water (the 4.x bed jumped to
   * water + 1.2 on any wet cell, a step wherever a bank cell was wet but outside a bridge).
   */
  private trackBase(x: number, z: number): number {
    const t = this.terrain;
    const i = Math.max(0, Math.min(t.nx - 1, Math.round(x / t.cell)));
    const j = Math.max(0, Math.min(t.nz - 1, Math.round(z / t.cell)));
    const w = t.waterSurface[j * t.nx + i];
    const g = t.heightAt(x, z);
    return Number.isNaN(w) ? g : Math.max(g, w + 0.05);
  }
  /** The track's view of the lines: height, spans and drawn track by distance along each line. */
  private readonly trackFns: TrackFns = {
    height: (line, s, x, z) => bedHeightAlong(this.crossings, line, s, this.trackBase(x, z)),
    span: (line, s) => crossingAt(this.crossings, line, s) >= 0,
    keep: (line, s) => trackDrawn(this.crossings, this.crossingStatus, line, s),
    // The bank meets the terrain itself; where its toe runs into a river it continues under the water
    // (stopping it at the water surface left a pale shelf lying on the river, seed 9 crossing 3).
    ground: (x, z) => this.terrain.heightAt(x, z),
    taper: (line, s) => bedTaper(this.crossings, line, s),
    // The bank draws in over the last BANK_PULL_M before a span (under the wing wall and fill cone).
    pull: (line, s) => bedTaper(this.crossings, line, s, BANK_PULL_M),
    snow: this.snowFn(),
    groundColor: null,
    water: (x, z) => {
      const t = this.terrain;
      const i = Math.max(0, Math.min(t.nx - 1, Math.round(x / t.cell)));
      const j = Math.max(0, Math.min(t.nz - 1, Math.round(z / t.cell)));
      return t.waterSurface[j * t.nx + i];
    },
  };

  private pieces(pts: readonly V2[], step: number, cut: boolean): Piece[] {
    const out: Piece[] = [];
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k];
      const b = pts[k + 1];
      const L = Math.hypot(b.x - a.x, b.z - a.z);
      if (L < 0.01) continue;
      const n = Math.max(1, Math.round(L / step));
      const h = Math.atan2(b.z - a.z, b.x - a.x);
      for (let s = 0; s < n; s++) {
        const t = (s + 0.5) / n;
        const x = a.x + (b.x - a.x) * t;
        const z = a.z + (b.z - a.z) * t;
        const { y, bridge } = this.bedY(x, z);
        out.push({ x, z, y, h, len: L / n, cut, bridge });
      }
    }
    return out;
  }

  private rebuild(st: TransportState): void {
    for (const m of this.statics) {
      this.group.remove(m);
      m.dispose();
    }
    this.statics = [];
    this.detail = [];
    const deck = (x: number, z: number): number => {
      const b = this.bedY(x, z);
      return b.bridge ? b.y : NaN;
    };
    const base = (x: number, z: number): number => this.trackBase(x, z);
    // 5.0 track: smoothed plan, each span laid straight on its chord (the deck is straight).
    this.linePts = st.lines.map((l, i) => {
      if (!this.track) return l.pts;
      const smooth = smoothLine(l.pts);
      return straightenSpans(smooth, lineCrossings(i, smooth, deck, base));
    });
    this.lineCums = this.linePts.map(cumulative);
    this.crossings = this.linePts.flatMap((pts, i) => lineCrossings(i, pts, deck, base));
    this.trackLines = st.lines.map((l, i) => ({ pts: this.linePts[i], cut: l.cut }));
    this.track?.build(this.trackLines, this.trackFns);
    const beds: Piece[] = [];
    const ties: Piece[] = [];
    for (const l of st.lines) {
      beds.push(...this.pieces(l.pts, PIECE, l.cut));
      ties.push(...this.pieces(l.pts, SLEEPER_STEP, l.cut));
    }
    const box = new THREE.BoxGeometry(1, 1, 1);
    const plain = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 });
    const metal = new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0.6, color: RAIL });
    const bed = this.instanced(box, plain, beds, (p) => [p.len + 0.3, 0.35, 4.4, 0.12], (p) => (p.cut ? BALLAST_CUT : BALLAST));
    const sleepers = this.tiled(ties, (l) => this.instanced(box, plain, l, () => [0.26, 0.14, 2.5, 0.33], () => SLEEPER));
    const railPieces = beds.flatMap((p) => [-1, 1].map((side) => ({ ...p, side })));
    const rails = this.tiled(railPieces, (l) => this.instanced(box, metal, l, (p) => [p.len + 0.05, 0.14, 0.08, 0.44], null, (p) => (p as Piece & { side: number }).side * GAUGE * 0.5));
    const railBridgeSides = beds.filter((p) => p.bridge).flatMap((p) => [-1, 1].map((side) => ({ ...p, side })));
    const railGirders = this.instanced(box, plain, railBridgeSides, (p) => [p.len + 0.15, 0.9, 0.24, 0.55], () => GIRDER, (p) => (p as Piece & { side: number }).side * (this.track ? BED_HALF_TOP + 0.12 : 2.1));
    this.girders = railGirders;
    const allRoads = st.builtRoads.flatMap((r) => this.pieces([r.a, r.b], PIECE, false));
    const dryRoads = allRoads.filter((p) => !p.bridge);
    const bridgeRoads = allRoads.filter((p) => p.bridge);
    const bridgeSides = bridgeRoads.flatMap((p) => [-1, 1].map((side) => ({ ...p, side })));
    const dirt = this.instanced(box, plain, dryRoads, (p) => [p.len + 0.4, 0.12, 8, 0.06], () => DIRT);
    const roadDeck = this.instanced(box, plain, bridgeRoads, (p) => [p.len + 0.4, 0.36, 8.2, 0.18], () => TIMBER_DECK);
    const roadRails = this.instanced(box, plain, bridgeSides, (p) => [p.len + 0.2, 0.85, 0.26, 0.72], () => TIMBER_RAIL, (p) => (p as Piece & { side: number }).side * 3.95);
    const stationGeo = stationGeometry();
    const stations = new THREE.InstancedMesh(stationGeo, tintedMaterial(0.9, 0.05), Math.max(1, st.stations.length));
    st.stations.forEach((s, k) => {
      const line = s.lines.length > 0 ? st.lines[s.lines[0]] : null;
      const h = line ? stationHeading(line.pts, s.pos) : 0;
      _p.set(s.pos.x, this.terrain.heightAt(s.pos.x, s.pos.z), s.pos.z);
      _q.setFromEuler(_e.set(0, -h, 0));
      _m.compose(_p, _q, _s.set(1, 1, 1));
      stations.setMatrixAt(k, _m);
      stations.setColorAt(k, _c.set(0, 0, 0));
    });
    stations.count = st.stations.length;
    stations.castShadow = true;
    stations.receiveShadow = true;
    this.detail = [...sleepers, ...rails];
    this.oldBed = bed;
    // Named for profiles and the program inventory (Scene/rails/<name>).
    const named: [THREE.InstancedMesh | null, string][] = [[bed, 'bed'], ...sleepers.map((m): [THREE.InstancedMesh, string] => [m, 'sleepers']), ...rails.map((m): [THREE.InstancedMesh, string] => [m, 'rail']), [railGirders, 'girders'], [dirt, 'roadDirt'], [roadDeck, 'roadDeck'], [roadRails, 'roadRails'], [stations, 'stations']];
    for (const [m, name] of named) {
      if (!m) continue;
      m.name = `rails:${name}`;
      m.matrixAutoUpdate = false;
      this.statics.push(m);
      this.group.add(m);
    }
    this.applyVisibility();
  }

  /** The sidings: the sim's curve, moved over as far as the drawn line lies off the sim's (its corners are rounded). */
  private buildSidings(st: TransportState): void {
    let from = this.sidingsOf === st.sidings ? this.sidingPts.length : 0;
    this.sidingsOf = st.sidings;
    this.sidingPts.length = from;
    for (const x of st.sidings.slice(from)) {
      const l = st.lines[x.line];
      const pts: V2[] = [];
      for (let ds = -RAIL_GUN.sidingM; ds <= RAIL_GUN.sidingM; ds += 5) {
        const on = sidingPoint(l, x.s + ds, null);
        const p = sidingPoint(l, x.s + ds, x);
        const d = nearestOn([this.linePts[x.line]], on.x, on.z) ?? on;
        pts.push({ x: p.x + d.x - on.x, z: p.z + d.z - on.z });
      }
      this.sidingPts.push(pts);
    }
    if (!this.track) return;
    from = Math.floor(from / SIDINGS_A_FIELD);
    for (const f of this.sidingTrack.splice(from)) { this.group.remove(f.group); f.dispose(); }
    for (let i = from * SIDINGS_A_FIELD; i < this.sidingPts.length; i += SIDINGS_A_FIELD) {
      const f = new TrackField();
      f.setDetail(this.ppm);
      f.build(this.sidingPts.slice(i, i + SIDINGS_A_FIELD).map((pts) => ({ pts, cut: false })), { ...this.trackFns, height: (_line, _s, x, z) => this.trackBase(x, z), span: () => false, keep: () => true, taper: undefined, pull: undefined });
      f.group.visible = this.newTrack;
      this.sidingTrack.push(f);
      this.group.add(f.group);
    }
  }

  private rebuildWorks(jobs: readonly TransportJobView[]): void {
    for (const m of this.works) {
      this.group.remove(m);
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
      m.dispose();
    }
    this.works = [];
    for (const j of jobs) {
      const w = j.way;
      if (!w) continue;
      const pts = Array.from({ length: w.length / 2 }, (_, k): V2 => ({ x: w[2 * k], z: w[2 * k + 1] }));
      const bed = this.pieces(pts, PIECE, false);
      const n = Math.round(bed.length * (j.progress ?? 0));
      const laid = bed.slice(0, n);
      const ties = laid.flatMap((p) => [-0.33, 0, 0.33].map((o) => ({ ...p, x: p.x + Math.cos(p.h) * o * p.len, z: p.z + Math.sin(p.h) * o * p.len })));
      const rails = laid.flatMap((p) => [-1, 1].map((side) => ({ ...p, side })));
      const plain = (): THREE.Material => new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0 });
      const box = (): THREE.BufferGeometry => new THREE.BoxGeometry(1, 1, 1);
      this.works.push(...[
        this.instanced(box(), plain(), bed, (p) => [p.len + 0.3, 0.16, 4.4, 0.06], (p) => (bed.indexOf(p) < n ? BALLAST : DIRT)),
        this.instanced(box(), plain(), ties, () => [0.26, 0.14, 2.5, 0.2], () => SLEEPER),
        this.instanced(box(), new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0.6, color: RAIL }), rails, (p) => [p.len + 0.05, 0.14, 0.08, 0.32], null, (p) => p.side * GAUGE * 0.5),
      ].filter((m): m is THREE.InstancedMesh => m !== null));
    }
    for (const m of this.works) {
      m.name = 'rails:works';
      m.computeBoundingSphere();
      this.group.add(m);
    }
  }

  /** One mesh for the whole list, or (Phase 1a) one per rail tile so frustum culling works. */
  private tiled<T extends Piece>(list: T[], make: (l: T[]) => THREE.InstancedMesh | null): THREE.InstancedMesh[] {
    const groups = new Map<string, T[]>();
    for (const p of list) {
      const key = this.diet ? tileOf(p.x, p.z, DIET.railTile) : '';
      let a = groups.get(key);
      if (!a) groups.set(key, (a = []));
      a.push(p);
    }
    const out: THREE.InstancedMesh[] = [];
    for (const l of groups.values()) {
      const m = make(l);
      if (!m) continue;
      m.computeBoundingSphere();
      out.push(m);
    }
    return out;
  }

  /** The 5.0 track is shown (art present and switched on). */
  private get newTrack(): boolean {
    return this.track !== null && this.artOn;
  }

  private applyVisibility(): void {
    const nt = this.newTrack;
    if (this.track) this.track.group.visible = nt;
    for (const f of this.sidingTrack) f.group.visible = nt;
    if (this.oldBed) this.oldBed.visible = !nt;
    for (const m of this.detail) m.visible = !nt && this.detailShown;
    if (this.art) this.art.group.visible = this.artOn;
    if (this.girders) this.girders.visible = this.girdersOn;
  }

  /** Rails and sleepers are drawn from `railDetailBelowPpm` up (Phase 1a; always without the diet). */
  setDetail(ppm: number): void {
    this.ppm = ppm;
    this.track?.setDetail(ppm);
    for (const f of this.sidingTrack) f.setDetail(ppm);
    const on = !this.diet || ppm >= DIET.railDetailBelowPpm;
    if (on === this.detailShown) return;
    this.detailShown = on;
    this.applyVisibility();
  }

  /** Per-car level of detail from the camera (5.0), and the zoom-dependent track detail. */
  setView(camera: THREE.Camera, ppm: number, targetDist: number): void {
    this.setDetail(ppm);
    this.art?.setView(camera, ppm, targetDist);
  }

  /**
   * Winter: the ground's snow cover at (x, z) (terrainView.snowAt, ground/groundSnow.ts) for the
   * bank, ballast and sleepers; rebuilt with it. Until it is given, winter uses the open-ground
   * cover (SNOW.open) everywhere; summer draws no snow either way.
   */
  setSnowAt(fn: ((x: number, z: number) => number) | null): void {
    this.snowAt = fn;
    (this.trackFns as { snow: TrackFns['snow'] }).snow = this.snowFn();
    if (this.track && this.trackLines.length) this.track.build(this.trackLines, this.trackFns);
  }

  /**
   * The ground's own colour (linear RGB, before lighting) at (x, z), which the earth bank blends
   * into toward its toe so grass meets grass and stubble meets stubble (renderer.ts wires
   * terrainView.groundColorAt; read once per bank vertex at build). Without it the bank's toe takes
   * the summer meadow's colour.
   */
  setGroundColorAt(fn: GroundColorAt | null): void {
    (this.trackFns as { groundColor: TrackFns['groundColor'] }).groundColor = fn;
    if (this.track && this.trackLines.length) this.track.build(this.trackLines, this.trackFns);
  }

  private snowFn(): TrackFns['snow'] {
    if (!this.winter) return null;
    return this.snowAt ?? ((): number => SNOW.open);
  }

  /** Same-session A/B: the 5.0 trains and track (true) or the 4.x ones (false). */
  setArtEnabled(on: boolean): void {
    this.artOn = on;
    this.applyVisibility();
  }

  /** Water crossings of the rail lines (rebuilt with the track), for the rail bridge art. */
  railCrossings(): readonly LineCrossing[] {
    return this.crossings;
  }

  /**
   * State of crossing `i` (index of railCrossings()): intact (sleepers and rails over the span),
   * broken (none over the fallen part), repairing (back from the fallen part's first end over
   * `progress` 0..1 of it, in 5 % steps). `gap` = the fallen part as fractions of the crossing
   * (from < to, e.g. one span of several); absent = the whole crossing, as before. Rebuilds the
   * track only when what is drawn changes.
   */
  setCrossingState(i: number, state: CrossingState, progress = 0, gap?: CrossingGap): void {
    if (!Number.isInteger(i) || i < 0) return;
    const p = state === 'repairing' ? Math.round(Math.max(0, Math.min(1, progress)) * 20) / 20 : 0;
    const g = gapOf(state, gap);
    const cur = this.crossingStatus[i];
    if ((cur?.state ?? 'intact') === state && (cur?.progress ?? 0) === p && cur?.gap?.from === g?.from && cur?.gap?.to === g?.to) return;
    this.crossingStatus[i] = g ? { state, progress: p, gap: g } : { state, progress: p };
    if (this.track && this.trackLines.length) this.track.build(this.trackLines, this.trackFns);
  }

  /** Show or hide the side girders this field draws on rail bridges (the bridge art draws its own). */
  setGirdersVisible(on: boolean): void {
    this.girdersOn = on;
    this.applyVisibility();
  }

  /** A train was destroyed (no sim event today): its cars become wrecks where they stood. */
  noteTrainDeath(id: number): void {
    this.art?.noteDeath(id);
  }

  private instanced<T extends Piece>(geo: THREE.BufferGeometry, mat: THREE.Material, list: T[], size: (p: T) => [number, number, number, number], color: ((p: T) => THREE.Color) | null, side: (p: T) => number = () => 0): THREE.InstancedMesh | null {
    if (list.length === 0) return null;
    const m = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((p, k) => {
      const [sx, sy, sz, lift] = size(p);
      const off = side(p);
      _p.set(p.x - Math.sin(p.h) * off, p.y + lift, p.z + Math.cos(p.h) * off);
      _q.setFromEuler(_e.set(0, -p.h, 0));
      _m.compose(_p, _q, _s.set(sx, sy, sz));
      m.setMatrixAt(k, _m);
      if (color) m.setColorAt(k, color(p));
    });
    m.receiveShadow = true;
    return m;
  }

  /** Per frame: rebuild static track when it changed; pose the trains (interpolated by alpha). */
  update(alpha: number, dt = 0): void {
    const st = this.state();
    if (!st) return;
    // Which lines are cut, as a number (no per-frame string): FNV over the cut flags.
    let cutKey = 2166136261;
    for (const l of st.lines) cutKey = Math.imul(cutKey ^ (l.cut ? 1 : 2), 16777619) >>> 0;
    if (st.version !== this.version || cutKey !== this.cutKey) {
      this.version = st.version;
      this.cutKey = cutKey;
      this.rebuild(st);
      this.sidingsOf = null;
    }
    if (this.sidingsOf !== st.sidings || this.sidingPts.length !== st.sidings.length) this.buildSidings(st);
    const jobs = st.jobView ?? [];
    let works = '';
    for (const j of jobs) if (j.way) works += `${j.way[0]},${j.way[1]},${j.way.length}:${Math.floor((j.progress ?? 0) * 40)};`;
    if (works !== this.worksKey) {
      this.worksKey = works;
      this.rebuildWorks(jobs);
    }
    const art = this.art;
    if (art && art.loaded && this.artOn) {
      if (this.trains.count !== 0) this.trains.count = 0;
      art.frame(st.trains, alpha, dt, this.linePts, this.bedHeight, this.colorOf, this.onSteam);
      return;
    }
    const n = Math.min(MAX_TRAINS, st.trains.length);
    for (let k = 0; k < n; k++) {
      const t = st.trains[k];
      const x = t.prev.x + (t.pos.x - t.prev.x) * alpha;
      const z = t.prev.z + (t.pos.z - t.prev.z) * alpha;
      // The model's origin is mid-train: shift it back so the locomotive leads from the train position.
      const cx = x - Math.cos(t.heading) * TRAIN_LEN * 0.5;
      const cz = z - Math.sin(t.heading) * TRAIN_LEN * 0.5;
      const by = this.bedY(cx, cz).y + 0.3;
      _p.set(cx, by, cz);
      _q.setFromEuler(_e.set(0, -t.heading, 0));
      _m.compose(_p, _q, _s.set(1, 1, 1));
      this.trains.setMatrixAt(k, _m);
      this.trains.setColorAt(k, _c.set(this.colorOf(t.owner)));
      if (this.onSteam && dt > 0 && Math.hypot(t.pos.x - t.prev.x, t.pos.z - t.prev.z) > 0.05 && Math.random() < dt * 7) {
        const sx = x - Math.cos(t.heading) * 2.2;
        const sz = z - Math.sin(t.heading) * 2.2;
        this.onSteam(sx, by + 3.4, sz);
      }
    }
    this.trains.count = n;
    this.trains.instanceMatrix.needsUpdate = true;
    if (this.trains.instanceColor) this.trains.instanceColor.needsUpdate = true;
  }

  /** Current zoom as last set (lab). */
  get pixelsPerMetre(): number {
    return this.ppm;
  }

  dispose(): void {
    for (const m of this.statics) m.dispose();
    this.rebuildWorks([]);
    this.trains.dispose();
    this.art?.dispose();
    this.track?.dispose();
    for (const f of this.sidingTrack) f.dispose();
  }
}

/** Heading of a line at its end nearest the station (the building sits along the track). */
function stationHeading(pts: readonly V2[], at: V2): number {
  const first = Math.hypot(pts[0].x - at.x, pts[0].z - at.z) < Math.hypot(pts[pts.length - 1].x - at.x, pts[pts.length - 1].z - at.z);
  const a = first ? pts[0] : pts[pts.length - 1];
  const b = first ? pts[1] ?? pts[0] : pts[pts.length - 2] ?? a;
  return Math.atan2(b.z - a.z, b.x - a.x);
}

/** Small halt: brick building with a pitched roof and a platform beside the track (+x along it). */
function stationGeometry(): THREE.BufferGeometry {
  const k = new Kit();
  const [pc, pt] = paint(0.5);
  k.box(16, 0.6, 3, 0, 0.3, 3.4, new THREE.Color('#8f8a7e'));
  k.box(9, 3.6, 5, 0, 1.8, 7.6, new THREE.Color('#8a5a44'));
  k.box(9.6, 0.4, 3.2, 0, 4.2, 6.4, new THREE.Color('#4a4038'), 0, 0.5, 0, 0);
  k.box(9.6, 0.4, 3.2, 0, 4.2, 8.8, new THREE.Color('#4a4038'), 0, -0.5, 0, 0);
  k.box(1.6, 2.4, 0.1, -2, 1.2, 5.05, new THREE.Color('#3a2e24'));
  k.box(2.2, 0.5, 0.12, 2, 3.1, 5.06, pc, pt);
  k.cyl(0.06, 0.06, 4, 5, 6.5, 2, 4.8, new THREE.Color('#333333'));
  return k.build();
}

/** A valid gap (0 <= from < to <= 1, rounded to 1 %) for a broken or repairing crossing; none for the whole span. */
function gapOf(state: CrossingState, gap: CrossingGap | undefined): CrossingGap | undefined {
  if (state === 'intact' || !gap || !Number.isFinite(gap.from) || !Number.isFinite(gap.to)) return undefined;
  const from = Math.round(Math.max(0, Math.min(1, gap.from)) * 100) / 100;
  const to = Math.round(Math.max(0, Math.min(1, gap.to)) * 100) / 100;
  if (to <= from || (from === 0 && to === 1)) return undefined;
  return { from, to };
}
