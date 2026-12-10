import * as THREE from 'three';
import { tileOf } from '../diet';
import { addBed, addRails, addSleepers, TRACK_KIND, TrackMesh, type TrackP } from './trackGeometry';
import { trackMaterial } from './trackMaterial';

/**
 * The 5.0 railway track drawn from trackGeometry.ts: ballast bed everywhere (its shader paints
 * sleepers and rails for the far zooms), modelled rails from RAILS_PPM up and modelled sleepers
 * from SLEEPERS_PPM up, each in square tiles so frustum culling keeps only the visible ones. Cut
 * lines keep their bed (rust-red) and sleepers but lose their rails. Rebuilt only when the lines
 * change (RailField calls build).
 */

export const RAILS_PPM = 1.6;
export const SLEEPERS_PPM = 3.6;
const BED_TILE = 800;
const RAIL_TILE = 800;
const SLEEPER_TILE = 300;
/** Triangles per modelled sleeper (trackGeometry.ts box: five quads). */
const SLEEPER_TRIS = 10;

export interface TrackLine {
  readonly pts: readonly TrackP[];
  readonly cut: boolean;
}

/** Per line (index into the lines given to build) and distance along it (m). */
export interface TrackFns {
  /** Bed height. */
  height(line: number, s: number, x: number, z: number): number;
  /** On a bridge span (no ballast there). */
  span(line: number, s: number): boolean;
  /** Sleepers and rails drawn here (false over a broken span, partly over one being repaired). */
  keep(line: number, s: number): boolean;
  /** Ground height, for the shoulders of a raised bed. */
  ground(x: number, z: number): number;
  /** Bed thickness share 0..1 (thinned where it meets a deck); full when absent. */
  taper?(line: number, s: number): number;
  /** Bank width share 0..1 (drawn in toward a span end); full when absent. */
  pull?(line: number, s: number): number;
  /** Winter: the ground's snow cover 0..1 at (x, z) (ground/groundSnow.ts); absent or null in summer. */
  snow?: ((x: number, z: number) => number) | null;
  /** The ground's colour (linear RGB) at (x, z): the bank takes it toward its toe; absent: meadow. */
  groundColor?: GroundColorAt | null;
  /** Water surface height at (x, z), NaN off water: the bank is wet earth at and under it. */
  water?: ((x: number, z: number) => number) | null;
}

/** Wet share 0..1 per bank vertex: 1 from 0.2 m under the water surface, 0 from 0.2 m above it. */
export function wetPerVertex(m: TrackMesh, water: ((x: number, z: number) => number) | null | undefined): Float32Array {
  const out = new Float32Array(m.kind.length);
  if (!water) return out;
  for (let v = 0; v < m.kind.length; v++) {
    if (m.kind[v] !== TRACK_KIND.bank) continue;
    const w = water(m.pos[v * 3], m.pos[v * 3 + 2]);
    if (Number.isNaN(w)) continue;
    out[v] = Math.max(0, Math.min(1, (w + 0.2 - m.pos[v * 3 + 1]) / 0.4));
  }
  return out;
}

/** Linear RGB of the ground at (x, z). */
export type GroundColorAt = (x: number, z: number) => readonly [number, number, number];

/** Ground colour per vertex of the earth bank (zeros elsewhere and without an accessor). */
export function groundColorPerVertex(m: TrackMesh, at: GroundColorAt | null | undefined): Float32Array {
  const out = new Float32Array(m.pos.length);
  if (!at) return out;
  for (let v = 0; v < m.kind.length; v++) {
    if (m.kind[v] !== TRACK_KIND.bank) continue;
    const c = at(m.pos[v * 3], m.pos[v * 3 + 2]);
    out[v * 3] = c[0];
    out[v * 3 + 1] = c[1];
    out[v * 3 + 2] = c[2];
  }
  return out;
}

/** Snow cover per vertex of a built mesh from the ground's accessor (zeros without one). */
export function snowPerVertex(m: TrackMesh, snow: ((x: number, z: number) => number) | null | undefined): Float32Array {
  const n = m.pos.length / 3;
  const out = new Float32Array(n);
  if (!snow) return out;
  for (let v = 0; v < n; v++) out[v] = snow(m.pos[v * 3], m.pos[v * 3 + 2]);
  return out;
}

const PLAIN: TrackFns = { height: () => 0, span: () => false, keep: () => true, ground: () => -Infinity };

export class TrackField {
  readonly group = new THREE.Group();
  private readonly mat = trackMaterial();
  private beds: THREE.Mesh[] = [];
  private rails: THREE.Mesh[] = [];
  private sleepers: THREE.Mesh[] = [];
  private ppm = 0;
  private snow: ((x: number, z: number) => number) | null = null;
  private groundColor: GroundColorAt | null = null;
  private water: ((x: number, z: number) => number) | null = null;
  /** Triangles of each set (survey and tests). */
  readonly stats = { bed: 0, rails: 0, sleepers: 0 };

  constructor() {
    this.group.name = 'track';
  }

  build(lines: readonly TrackLine[], f: TrackFns = PLAIN): void {
    this.clear();
    this.snow = f.snow ?? null;
    this.groundColor = f.groundColor ?? null;
    this.water = f.water ?? null;
    this.beds = this.tiled(lines, BED_TILE, (m, li, pts, s0) => addBed(m, pts, (s, x, z) => f.height(li, s, x, z), lines[li].cut, { s0, span: (s) => f.span(li, s), ground: f.ground, taper: f.taper ? (s) => f.taper!(li, s) : undefined, pull: f.pull ? (s) => f.pull!(li, s) : undefined }), false);
    this.rails = this.tiled(lines, RAIL_TILE, (m, li, pts, s0) => {
      if (!lines[li].cut) addRails(m, pts, (s, x, z) => f.height(li, s, x, z), (s) => f.keep(li, s), s0);
    }, false);
    this.sleepers = this.sleeperTiles(lines, f);
    this.stats.bed = count(this.beds);
    this.stats.rails = count(this.rails);
    this.stats.sleepers = count(this.sleepers);
    this.setDetail(this.ppm);
  }

  /** Lines cut into tile pieces (each piece knows where it starts along its line) and drawn per tile. */
  private tiled(lines: readonly TrackLine[], tile: number, add: (m: TrackMesh, line: number, pts: readonly TrackP[], s0: number) => void, shadow: boolean): THREE.Mesh[] {
    const byTile = new Map<string, TrackMesh>();
    lines.forEach((l, li) => {
      for (const piece of splitByTile(l.pts, tile)) {
        let m = byTile.get(piece.key);
        if (!m) byTile.set(piece.key, (m = new TrackMesh()));
        add(m, li, piece.pts, piece.s0);
      }
    });
    return [...byTile.values()].filter((m) => m.triangles > 0).map((m) => this.mesh(m, shadow));
  }

  private sleeperTiles(lines: readonly TrackLine[], f: TrackFns): THREE.Mesh[] {
    const byTile = new Map<string, TrackMesh>();
    for (let li = 0; li < lines.length; li++) {
      // Whole line at once (the sleeper pitch runs from the line's start), each sleeper binned by its tile.
      const sink = new TrackMesh();
      addSleepers(sink, lines[li].pts, (s, x, z) => f.height(li, s, x, z), (s) => f.keep(li, s));
      for (let t = 0; t < sink.triangles; t += SLEEPER_TRIS) {
        const o = t * 9;
        const key = tileOf(sink.pos[o], sink.pos[o + 2], SLEEPER_TILE);
        let m = byTile.get(key);
        if (!m) byTile.set(key, (m = new TrackMesh()));
        for (let k = t; k < t + SLEEPER_TRIS; k++) copyTri(sink, k, m);
      }
    }
    // Rails and sleepers cast no shadow (60k shadow triangles at the close zoom for 6-26 cm shadows).
    return [...byTile.values()].map((m) => this.mesh(m, false));
  }

  private mesh(m: TrackMesh, shadow: boolean): THREE.Mesh {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(m.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(m.nrm, 3));
    g.setAttribute('aUv', new THREE.Float32BufferAttribute(m.uv, 2));
    g.setAttribute('aKind', new THREE.Float32BufferAttribute(m.kind, 1));
    g.setAttribute('aSeed', new THREE.Float32BufferAttribute(m.seed, 1));
    g.setAttribute('aLift', new THREE.Float32BufferAttribute(m.lift, 1));
    g.setAttribute('aSnow', new THREE.BufferAttribute(snowPerVertex(m, this.snow), 1));
    g.setAttribute('aBankT', new THREE.Float32BufferAttribute(m.bankT, 1));
    g.setAttribute('aGround', new THREE.BufferAttribute(groundColorPerVertex(m, this.groundColor), 3));
    g.setAttribute('aWet', new THREE.BufferAttribute(wetPerVertex(m, this.water), 1));
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, this.mat);
    mesh.name = 'track:bed';
    mesh.receiveShadow = true;
    mesh.castShadow = shadow;
    mesh.matrixAutoUpdate = false;
    this.group.add(mesh);
    return mesh;
  }

  /** Rails and sleepers by zoom (pixels per metre at the view centre). */
  setDetail(ppm: number): void {
    this.ppm = ppm;
    for (const m of this.rails) m.visible = ppm >= RAILS_PPM;
    for (const m of this.sleepers) m.visible = ppm >= SLEEPERS_PPM;
  }

  private clear(): void {
    for (const m of [...this.beds, ...this.rails, ...this.sleepers]) {
      this.group.remove(m);
      m.geometry.dispose();
    }
    this.beds = [];
    this.rails = [];
    this.sleepers = [];
  }

  dispose(): void {
    this.clear();
    this.mat.dispose();
  }
}

function count(list: readonly THREE.Mesh[]): number {
  return list.reduce((n, m) => n + m.geometry.getAttribute('position').count / 3, 0);
}

function copyTri(src: TrackMesh, t: number, dst: TrackMesh): void {
  for (let v = t * 3; v < t * 3 + 3; v++) {
    dst.pos.push(src.pos[v * 3], src.pos[v * 3 + 1], src.pos[v * 3 + 2]);
    dst.nrm.push(src.nrm[v * 3], src.nrm[v * 3 + 1], src.nrm[v * 3 + 2]);
    dst.uv.push(src.uv[v * 2], src.uv[v * 2 + 1]);
    dst.kind.push(src.kind[v]);
    dst.seed.push(src.seed[v]);
  }
}

/** A polyline split where it crosses tile borders (split at points: pieces share their end point). */
export function splitByTile(pts: readonly TrackP[], tile: number): { key: string; pts: TrackP[]; s0: number }[] {
  const out: { key: string; pts: TrackP[]; s0: number }[] = [];
  if (pts.length < 2) return out;
  let cur: TrackP[] = [pts[0]];
  let key = tileOf(pts[0].x, pts[0].z, tile);
  let s = 0;
  let s0 = 0;
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1];
    const b = pts[k];
    const L = Math.hypot(b.x - a.x, b.z - a.z);
    // Sub-steps so long segments change tile near the border.
    const n = Math.max(1, Math.ceil(L / (tile / 8)));
    for (let i = 1; i <= n; i++) {
      const p = { x: a.x + ((b.x - a.x) * i) / n, z: a.z + ((b.z - a.z) * i) / n };
      const kk = tileOf(p.x, p.z, tile);
      cur.push(p);
      s += L / n;
      if (kk !== key) {
        out.push({ key, pts: cur, s0 });
        cur = [p];
        key = kk;
        s0 = s;
      }
    }
  }
  if (cur.length > 1) out.push({ key, pts: cur, s0 });
  return out;
}
