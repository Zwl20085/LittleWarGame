import { DiffBatch } from './diffBatch';
import * as THREE from 'three';
import type { Terrain } from '../sim/terrain';
import type { Fort } from '../sim/types';
import { vhash } from './formations';
import { tintedMaterial, trs } from './instancing';
import { CHAIN_ID, CUT, endKey, isBayPiece, stampBayEarth, type BayScarSink } from './fieldWorksBays';
import { sweepCut } from './trenchCut';
import { joinSweeps, sweepParapet } from './trenchParapet';
import { LabourCrews, type CrewUnitView } from './fieldWorksCrews';
import { fieldWorkParts } from './fieldWorkParts';
import { CREST, FIRE_STEP, sweepTrench, TRENCH_X } from './trenchSweep';
import { EarthSweeps } from './fieldWorksEarth';

/**
 * Linear field works — zig-zag fire trenches and town sandbag barricades — drawn for every
 * fort through one merged earthworks mesh plus a handful of shared InstancedMeshes (sandbags,
 * revetment posts, wire coils, crates, owner pennants): 6 draw calls however many works stand.
 * Everything is rebuilt only when a work appears / disappears / grows a visible step / is
 * wrecked (a cheap numeric signature is checked per frame, no allocation); trench sweeps are
 * cached per work so a rebuild is mostly typed-array copies.
 */

export type LineWorkKind = 'trench' | 'sandbag';

export function isLineWork(kind: Fort['kind']): kind is LineWorkKind {
  return kind === 'trench' || kind === 'sandbag';
}

/** Trench traverse: bay length and zig-zag amplitude (m). */
const BAY = 12;
const AMP = 3.2;
/** Sandbag (barricade course) size: length, height, depth (m, already visually exaggerated). */
const BAG = { l: 1.3, h: 0.55, d: 0.8 } as const;
const WALL_ROWS = 6;
/** Construction progress is shown in 1/STEPS increments (bounds rebuild frequency). */
const STEPS = 48;
/** Badly damaged works that vanish from the sim leave a ruin for this long (sim seconds). */
const RUIN_SECONDS = 60;

const WHITE = new THREE.Color(1, 1, 1);
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _fc = new THREE.Color();

interface Known {
  fort: Fort;
  seen: number;
  /** Sim time when the ruin expires (NaN = standing). */
  ruinUntil: number;
  /** The work's instances as last laid, replayed while it is unchanged (null until laid). */
  cache: WorkCache | null;
  /** Its lay key this rebuild (set when it is to be laid again). */
  key: number;
}

/** One work's instances per batch (16 matrix floats + 3 colour floats each) and its dust site. */
interface WorkCache {
  key: number;
  readonly mats: number[][];
  readonly cols: number[][];
  /** Where its instances were last written, per batch (DiffBatch.keepRun). */
  readonly at: number[];
  site: number[];
}

/** Placement frame for one straight piece: origin, along (ux,uz), toward-enemy (fx,fz). */
interface Frame {
  x: number;
  z: number;
  ux: number;
  uz: number;
  fx: number;
  fz: number;
  /** Yaw putting local +x along the piece and local +z toward the enemy. */
  yaw: number;
  /** Local +x runs backward along the piece (yaw turned half round to face the enemy). */
  flip: boolean;
}
const _fr: Frame = { x: 0, z: 0, ux: 1, uz: 0, fx: 0, fz: 1, yaw: 0, flip: false };

export class FieldWorks {
  readonly group = new THREE.Group();
  private readonly earth: THREE.Mesh;
  /** Per trench (or chain of bays): its sweep and its slot in the merged earth buffers. */
  private readonly sweeps: EarthSweeps;
  private buildNo = 0;
  private readonly path: number[] = [];
  private readonly bags: DiffBatch;
  private readonly posts: DiffBatch;
  private readonly wire: DiffBatch;
  private readonly crates: DiffBatch;
  private readonly flags: DiffBatch;
  /** 5.1 labour detachments shown at rear sites under construction. */
  readonly crews: LabourCrews;
  /** 5.1: the ground's scar map (bare earth under trenches); bays already stamped. */
  private scars: BayScarSink | null = null;
  private readonly stamped = new Set<number>();
  private readonly known = new Map<number, Known>();
  /** Works to lay again this rebuild (reused). */
  private readonly changed: Known[] = [];
  private frame = 0;
  private sig = NaN;
  /** Construction sites (tip of a growing work) for work dust; first `siteCount` are live. */
  readonly sites: THREE.Vector3[] = [];
  siteCount = 0;
  private readonly pts: number[] = [];
  /** Rebuilds (frames whose picture changed), works laid anew in them, and merges of the trench earth (tests, profile). */
  readonly stats = { rebuilds: 0, laid: 0, earthFlushes: 0, earthPatches: 0 };
  /** The batches in a fixed order (put / replay index): bags, posts, wire, crates, flags. */
  private batchList: DiffBatch[] = [];
  /** The work being laid: its instances are recorded here. */
  private rec: WorkCache | null = null;

  constructor(terrain: Terrain, private readonly colorOf: (owner: number) => string) {
    this.surface = (x, z) => terrain.heightAt(x, z);
    const parts = fieldWorkParts();
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
    // 5.1: the trench cut lies on the ground; a polygon offset keeps its floor over the ground. Its
    // outer toes fade out (vertex alpha, trenchCut.ts): drawn in the transparent pass, after the ground.
    const earthMat = new THREE.MeshStandardMaterial({ vertexColors: true, transparent: true, roughness: 1, metalness: 0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    this.earth = new THREE.Mesh(new THREE.BufferGeometry(), earthMat);
    this.earth.castShadow = true;
    this.earth.receiveShadow = true;
    this.earth.frustumCulled = false;
    this.group.name = 'fieldWorks';
    this.earth.name = 'fieldWorks:earth';
    this.group.add(this.earth);
    this.sweeps = new EarthSweeps(this.earth, this.stats);
    this.bags = new DiffBatch(this.group, parts.bag, mat, 512).named('fieldWorks:bags');
    this.posts = new DiffBatch(this.group, parts.post, mat, 128).named('fieldWorks:posts');
    this.wire = new DiffBatch(this.group, parts.wire, mat, 32).named('fieldWorks:wire');
    this.crates = new DiffBatch(this.group, parts.crate, mat, 16).named('fieldWorks:crates');
    this.flags = new DiffBatch(this.group, parts.pennant, tintedMaterial(0.85, 0.02), 16).named('fieldWorks:flags');
    this.crews = new LabourCrews(terrain);
    this.group.add(this.crews.group);
    for (const b of this.batches()) b.mesh.receiveShadow = true;
    this.batchList = this.batches();
  }

  private batches(): DiffBatch[] {
    return [this.bags, this.posts, this.wire, this.crates, this.flags];
  }

  /**
   * 5.1: height of the RENDERED ground (renderer: terrainView.surfaceAt — eased banks, ramps). The
   * sim's heightAt differs by up to metres near rivers: works draped on it stood as slabs above
   * the visible ground there (r2-front-close). Defaults to the sim height until set.
   */
  surface: (x: number, z: number) => number;

  setSurface(fn: (x: number, z: number) => number): void {
    this.surface = fn;
    this.crews.setSurface(fn);
  }

  /** 5.1: the ground's scar map, for bare earth under and behind trench bays (renderer.ts). */
  setScarSink(sink: BayScarSink | null): void {
    this.scars = sink;
  }

  /** Instance bytes the batches uploaded since the last call (only instances that changed; tests, profile). */
  takeUploadBytes(): number {
    let b = 0;
    for (const x of this.batchList) {
      b += x.uploadBytes;
      x.uploadBytes = 0;
    }
    return b;
  }

  /**
   * Per frame: cheap change check; rebuilds the instance batches only when something changed.
   * `units` (optional) lets the labour crews stand aside where engineers are doing the work.
   */
  sync(forts: readonly Fort[], time: number, units?: Iterable<CrewUnitView>): void {
    this.crews.update(forts, units, time);
    const f = ++this.frame;
    let h = 2166136261;
    for (const fort of forts) {
      if (!isLineWork(fort.kind)) continue;
      let k = this.known.get(fort.id);
      if (!k) {
        k = { fort, seen: f, ruinUntil: NaN, cache: null, key: NaN };
        this.known.set(fort.id, k);
      }
      k.fort = fort;
      k.seen = f;
      k.ruinUntil = NaN;
      h = mix(h, fort.id);
      h = mix(h, stepOf(fort.progress));
      h = mix(h, fort.hp > 0 ? 1 : 2);
      h = mix(h, fort.owner);
      h = mix(h, fort.tier ?? 0);
    }
    for (const [id, k] of this.known) {
      if (k.seen === f) continue;
      // Gone from the sim: a battered work leaves a ruin for a while, a dismantled one just goes.
      if (Number.isNaN(k.ruinUntil)) {
        if (k.fort.hp < k.fort.maxHp * 0.5 && k.fort.progress > 0.3) k.ruinUntil = time + RUIN_SECONDS;
        else {
          this.known.delete(id);
          continue;
        }
      }
      if (time > k.ruinUntil) {
        this.known.delete(id);
        continue;
      }
      h = mix(mix(h, id), 3);
    }
    h = mix(h, this.known.size);
    if (h === this.sig) return;
    this.sig = h;
    this.stats.rebuilds++;
    this.rebuild();
  }

  /** Push an instance into batch `bi` (bags, posts, wire, crates, flags) and record it for the work being laid. */
  private put(bi: number, m: THREE.Matrix4, c: THREE.Color): void {
    this.batchList[bi].push(m, c);
    const rec = this.rec;
    if (!rec) return;
    const ms = rec.mats[bi];
    const o = ms.length;
    ms.length = o + 16;
    // float32-exact, as the instance buffers hold them (DiffBatch.pushRaw compares without rounding).
    for (let i = 0; i < 16; i++) ms[o + i] = Math.fround(m.elements[i]);
    rec.cols[bi].push(Math.fround(c.r), Math.fround(c.g), Math.fround(c.b));
  }

  /** Replay a work's recorded instances (no terrain reads, no matrices built; unchanged slots are not written). */
  private replay(c: WorkCache): void {
    for (let bi = 0; bi < c.mats.length; bi++) {
      const ms = c.mats[bi];
      const cs = c.cols[bi];
      const b = this.batchList[bi];
      if (b.keepRun(c.at[bi], ms.length / 16)) continue;
      c.at[bi] = b.count;
      for (let i = 0, j = 0; i < ms.length; i += 16, j += 3) b.pushRaw(ms, i, cs[j], cs[j + 1], cs[j + 2]);
    }
    if (c.site.length) this.site(c.site[0], c.site[1], c.site[2]);
  }

  private rebuild(): void {
    const all = this.batches();
    for (const b of all) b.begin();
    this.siteCount = 0;
    this.buildNo++;
    // Unchanged works first, in the order they were last laid, then the changed ones (moved to the
    // end of `known`): the unchanged keep their instance slots, so only the changed tail uploads
    // (DiffBatch), and a work under construction stays at the end while it grows.
    const changed = this.changed;
    changed.length = 0;
    for (const k of this.known.values()) {
      const fort = k.fort;
      const wrecked = fort.hp <= 0 || !Number.isNaN(k.ruinUntil);
      // Laid again only when what it is drawn for changed (progress step, wrecked, owner, place).
      const key = mix(mix(mix(mix(mix(mix(mix(2166136261, fort.tier ?? 0), stepOf(fort.progress)), wrecked ? 1 : 0), fort.owner), Math.round(fort.pos.x * 10)), Math.round(fort.pos.z * 10)), Math.round(fort.facing * 1000));
      const c = k.cache;
      if (c && c.key === key) {
        this.replay(c);
        if (fort.kind === 'trench') this.keepEarth(fort.id);
        continue;
      }
      k.key = key;
      changed.push(k);
    }
    for (const k of changed) {
      const fort = k.fort;
      const wrecked = fort.hp <= 0 || !Number.isNaN(k.ruinUntil);
      this.known.delete(fort.id);
      this.known.set(fort.id, k);
      this.stats.laid++;
      const c = k.cache;
      const nc = c ?? { key: k.key, mats: this.batchList.map(() => []), cols: this.batchList.map(() => []), at: this.batchList.map(() => 0), site: [] };
      nc.key = k.key;
      for (const a of nc.mats) a.length = 0;
      for (const a of nc.cols) a.length = 0;
      nc.site = [];
      for (let bi = 0; bi < this.batchList.length; bi++) nc.at[bi] = this.batchList[bi].count;
      k.cache = nc;
      this.rec = nc;
      _fc.set(this.colorOf(fort.owner));
      if (fort.kind === 'trench') this.trench(fort, wrecked);
      else this.wall(fort, wrecked);
      this.rec = null;
    }
    changed.length = 0;
    this.chainEarth();
    for (const b of all) b.end();
    this.sweeps.flush(this.buildNo);
  }

  /** Straight-piece frame from a→b with the parapet side chosen toward `facing`. */
  private frameOf(ax: number, az: number, bx: number, bz: number, facing: number, out: Frame): Frame {
    const len = Math.hypot(bx - ax, bz - az) || 1;
    out.x = ax;
    out.z = az;
    out.ux = (bx - ax) / len;
    out.uz = (bz - az) / len;
    // Local +z for yaw = -a is (-sin a, cos a) = (-uz, ux); flip to the enemy side.
    const s = Math.cos(facing) * -out.uz + Math.sin(facing) * out.ux >= 0 ? 1 : -1;
    out.fx = -out.uz * s;
    out.fz = out.ux * s;
    out.yaw = -Math.atan2(out.uz, out.ux) + (s < 0 ? Math.PI : 0);
    out.flip = s < 0;
    return out;
  }

  private site(x: number, y: number, z: number): void {
    if (this.siteCount >= this.sites.length) this.sites.push(new THREE.Vector3());
    this.sites[this.siteCount++].set(x, y, z);
    if (this.rec) this.rec.site = [x, y, z];
  }

  private pushPennant(x: number, z: number, yaw: number): void {
    this.put(4, trs(x, this.surface(x, z), z, 0, yaw, 0, 1, 1, 1, _m), _fc);
  }

  /** Zig-zag trench axis (flat x,z pairs) from start to end; both ends on the axis. */
  private trenchPath(fort: Fort): void {
    const [s, e] = endsOf(fort);
    const len = Math.hypot(e.x - s.x, e.z - s.z);
    const ux = (e.x - s.x) / (len || 1);
    const uz = (e.z - s.z) / (len || 1);
    const bays = Math.max(2, Math.round(len / BAY));
    const pts = this.pts;
    pts.length = 0;
    for (let k = 0; k <= bays; k++) {
      const d = (k / bays) * len;
      const off = k === 0 || k === bays ? 0 : (k % 2 ? AMP : -AMP) * (0.8 + 0.4 * vhash(fort.id, k, 41));
      pts.push(s.x + ux * d - uz * off, s.z + uz * d + ux * off);
    }
  }

  /**
   * Trench: swept earthworks along the dug part of the zig-zag (cached per work and progress
   * step), sandbags on the parapet crest, revetment posts on the fire step, owner pennant.
   */
  private trench(fort: Fort, wrecked: boolean): void {
    const bay = isBayPiece(fort);
    const [s, e] = endsOf(fort);
    if (bay) {
      this.pts.length = 0;
      this.pts.push(s.x, s.z, e.x, e.z);
    } else this.trenchPath(fort);
    const pts = this.pts;
    // Enemy on the axis' left ((-dz, dx)) → side +1.
    const side = Math.cos(fort.facing) * -(e.z - s.z) + Math.sin(fort.facing) * (e.x - s.x) >= 0 ? 1 : -1;
    let total = 0;
    for (let i = 2; i < pts.length; i += 2) total += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
    const p = wrecked ? 1 : stepOf(fort.progress) / STEPS;
    // 5.1 bays: the earth is the chain's cut (sweepChain); only the bay's furniture here.
    if (bay) {
      this.bayWork(fort, wrecked, side, p);
      return;
    }
    const flatten = wrecked ? 0.4 : 1;
    let budget = total * Math.max(0.04, p);
    const path = this.path;
    path.length = 0;
    path.push(pts[0], pts[1]);
    const seed = fort.id;
    let bagK = 0;
    let tipX = pts[0];
    let tipZ = pts[1];
    for (let i = 0; i + 3 < pts.length && budget > 0.5; i += 2) {
      const ax = pts[i];
      const az = pts[i + 1];
      const segLen = Math.hypot(pts[i + 2] - ax, pts[i + 3] - az);
      const len = Math.min(segLen, budget);
      budget -= len;
      const ux = (pts[i + 2] - ax) / segLen;
      const uz = (pts[i + 3] - az) / segLen;
      const fx = -uz * side;
      const fz = ux * side;
      const yaw = -Math.atan2(uz, ux);
      // Sub-divide so the earthworks drape over the ground between corners.
      const subs = Math.max(1, Math.ceil(len / 4));
      for (let k = 1; k <= subs; k++) path.push(ax + ux * ((len * k) / subs), az + uz * ((len * k) / subs));
      tipX = ax + ux * len;
      tipZ = az + uz * len;
      // Sandbags along the crest (clear of the mitred corners), second course here and there.
      const cl = CREST.lat * TRENCH_X;
      for (let d = 1.6; d < len - 1.2; d += BAG.l * 1.02) {
        const r = vhash(seed, bagK++, 42);
        let x = ax + ux * d + fx * cl;
        let z = az + uz * d + fz * cl;
        let y = this.surface(x, z) + CREST.y * TRENCH_X * flatten + BAG.h * 0.3;
        let yawJ = (r - 0.5) * 0.22;
        let roll = 0;
        if (wrecked) {
          if (r < 0.45) continue;
          x += (vhash(seed, bagK, 43) - 0.5) * 7;
          z += (vhash(seed, bagK, 44) - 0.5) * 7;
          y = this.surface(x, z) + BAG.h * 0.4;
          yawJ = r * 6;
          roll = (vhash(seed, bagK, 45) - 0.5) * 0.8;
        }
        _c.setScalar(0.86 + r * 0.2);
        this.put(0, trs(x, y, z, roll, yaw + yawJ, 0, BAG.l, BAG.h, BAG.d, _m), _c);
        if (!wrecked && r > 0.5 && d + BAG.l < len - 1.2) {
          this.put(0, trs(x + ux * BAG.l * 0.5 + fx * 0.15, y + BAG.h * 0.9, z + uz * BAG.l * 0.5 + fz * 0.15, 0, yaw - yawJ, 0, BAG.l, BAG.h, BAG.d * 0.9, _m), _c);
        }
      }
      const pl = FIRE_STEP * TRENCH_X - 0.05;
      for (let d = 2.2; d < len - 1.5; d += 4.2) {
        const x = ax + ux * d + fx * pl;
        const z = az + uz * d + fz * pl;
        const lean = wrecked ? (vhash(seed, i * 31 + Math.round(d), 46) - 0.5) * 1.6 : 0;
        this.put(1, trs(x, this.surface(x, z), z, lean, yaw, 0, 1, wrecked ? 0.5 : 1, 1, _m), WHITE);
      }
    }
    this.earthOf(fort, wrecked, side, flatten);
    if (!wrecked && p < 1) this.site(tipX, this.surface(tipX, tipZ) + 1, tipZ);
    if (!wrecked && pts.length >= 4) {
      // Owner pennant on the spoil bank behind the middle of the line.
      const ax = e.x - s.x;
      const az = e.z - s.z;
      const al = Math.hypot(ax, az) || 1;
      const mx = (s.x + e.x) / 2 - (-az / al) * side * 4.2 * TRENCH_X;
      const mz = (s.z + e.z) / 2 - (ax / al) * side * 4.2 * TRENCH_X;
      this.pushPennant(mx, mz, -Math.atan2(az, ax));
    }
  }

  /**
   * 5.1 bay furniture on the cut (trenchCut.ts). No duckboards: on the floor they read as rail
   * track and lit the cut's darkest band (r4d stills). The parapet's continuous sandbag course is
   * part of the chain's earth sweep (trenchParapet.ts); a trench system (tier 1) adds wire
   * out front, a dugout entrance behind every third bay and a sandbagged MG nest every fifth.
   */
  private bayWork(fort: Fort, wrecked: boolean, side: number, p: number): void {
    const [s, e] = endsOf(fort);
    const len = Math.hypot(e.x - s.x, e.z - s.z) || 1;
    const ux = (e.x - s.x) / len;
    const uz = (e.z - s.z) / len;
    const fx = -uz * side;
    const fz = ux * side;
    const yaw = -Math.atan2(uz, ux);
    const mx = (s.x + e.x) / 2;
    const mz = (s.z + e.z) / 2;
    if (!wrecked && p < 1) this.site(mx, this.surface(mx, mz) + 1, mz);
    if (wrecked || p < 0.6) return;
    const crest = CUT.crestLat * CUT.lateral;
    if ((fort.tier ?? 0) < 1 || p < 1) return;
    const wx = mx + fx * 10;
    const wz = mz + fz * 10;
    this.put(2, trs(wx, this.surface(wx, wz), wz, 0, yaw, 0, len / 5.2, 1, 1, _m), WHITE);
    if (fort.id % 3 === 0) {
      const dx = mx - fx * 2.6 * CUT.lateral;
      const dz = mz - fz * 2.6 * CUT.lateral;
      this.put(3, trs(dx, this.surface(dx, dz) - 0.5, dz, 0, yaw, 0, 1.2, 0.8, 1.1, _m), WHITE);
    }
    if (fort.id % 5 === 0) {
      for (let k = 0; k < 6; k++) {
        const a = Math.PI * (k / 5) - Math.PI / 2;
        const ox = mx + fx * crest + (ux * Math.sin(a) + fx * Math.cos(a)) * 1.5;
        const oz = mz + fz * crest + (uz * Math.sin(a) + fz * Math.cos(a)) * 1.5;
        _c.setScalar(CUT.bagTone + vhash(fort.id, k, 74) * 0.1);
        this.put(0, trs(ox, this.surface(ox, oz) + CUT.crestY + BAG.h * 0.4, oz, 0, yaw + a, 0, BAG.l, BAG.h, BAG.d, _m), _c);
      }
    }
  }

  /** 5.1: bays chained end to end (start of one = end of the previous) are swept as one earthwork. */
  private chainEarth(): void {
    const bays: Known[] = [];
    for (const k of this.known.values()) if (isBayPiece(k.fort)) bays.push(k);
    if (bays.length === 0) return;
    const byStart = new Map<string, Known>();
    for (const k of bays) byStart.set(endKey(endsOf(k.fort)[0]), k);
    const hasPrev = new Set<number>();
    for (const k of bays) {
      const n = byStart.get(endKey(endsOf(k.fort)[1]));
      if (n && n !== k) hasPrev.add(n.fort.id);
    }
    const visited = new Set<number>();
    const heads = [...bays.filter((k) => !hasPrev.has(k.fort.id)), ...bays];
    for (const h of heads) {
      if (visited.has(h.fort.id)) continue;
      const chain: Known[] = [];
      let c: Known | undefined = h;
      while (c && !visited.has(c.fort.id)) {
        visited.add(c.fort.id);
        chain.push(c);
        c = byStart.get(endKey(endsOf(c.fort)[1]));
      }
      this.sweepChain(chain);
    }
  }

  /**
   * Sweep one chain as one cut: every bay that is started (or wrecked) adds its length, its points
   * carrying the bay's progress as depth (a scrape deepening as it is dug; a wrecked bay slumps to
   * `CUT.wreckedK`). An unstarted bay ends a stretch. Pennant behind the middle of a finished chain.
   */
  private sweepChain(chain: readonly Known[]): void {
    let path: number[] = [];
    let ks: number[] = [];
    let first: Fort | null = null;
    let key = 0;
    const flush = (): void => {
      // Taper both ends of a stretch to a shallow scrape: a trench ends in the ground, not a box end.
      if (ks.length >= 3) {
        ks[0] = Math.min(ks[0], CUT.endK);
        ks[ks.length - 1] = Math.min(ks[ks.length - 1], CUT.endK);
      }
      if (first && path.length >= 4) this.chainSweep(first, key, path, ks);
      path = [];
      ks = [];
      first = null;
    };
    for (const k of chain) {
      const f = k.fort;
      const wrecked = f.hp <= 0 || !Number.isNaN(k.ruinUntil);
      const depth = wrecked ? CUT.wreckedK : f.progress < 0.02 ? 0 : stepOf(f.progress) / STEPS;
      if (depth <= 0) {
        flush();
        continue;
      }
      const [s, e] = endsOf(f);
      if (!first) {
        first = f;
        key = mix(2166136261, f.id);
        path.push(s.x, s.z);
        ks.push(depth);
      } else ks[ks.length - 1] = Math.min(ks[ks.length - 1], depth);
      key = mix(mix(key, f.id), stepOf(f.progress) * 2 + (wrecked ? 1 : 0));
      const len = Math.hypot(e.x - s.x, e.z - s.z);
      const subs = Math.max(1, Math.ceil(len / 4));
      for (let i = 1; i <= subs; i++) {
        path.push(s.x + ((e.x - s.x) * i) / subs, s.z + ((e.z - s.z) * i) / subs);
        ks.push(depth);
      }
      this.stampBay(f, depth);
    }
    flush();
    const mid = chain[chain.length >> 1]?.fort;
    if (mid && chain.length >= 3 && mid.hp > 0 && mid.progress >= 1) {
      const [s, e] = endsOf(mid);
      const side = Math.cos(mid.facing) * -(e.z - s.z) + Math.sin(mid.facing) * (e.x - s.x) >= 0 ? 1 : -1;
      const l = Math.hypot(e.x - s.x, e.z - s.z) || 1;
      const back = 3.4 * CUT.lateral;
      _fc.set(this.colorOf(mid.owner));
      this.pushPennant((s.x + e.x) / 2 + ((e.z - s.z) / l) * side * back, (s.z + e.z) / 2 - ((e.x - s.x) / l) * side * back, -Math.atan2(e.z - s.z, e.x - s.x));
    }
  }

  private chainSweep(first: Fort, key: number, path: readonly number[], ks: readonly number[]): void {
    const c = this.sweeps.slot(CHAIN_ID + first.id);
    if (c.key !== key) {
      const [s, e] = endsOf(first);
      const side = Math.cos(first.facing) * -(e.z - s.z) + Math.sin(first.facing) * (e.x - s.x) >= 0 ? 1 : -1;
      c.key = key;
      const h = (x: number, z: number): number => this.surface(x, z);
      c.arrays = joinSweeps(sweepCut(path, ks, side, h, CUT.lateral, first.id), sweepParapet(path, ks, side, h, CUT.lateral, first.id));
      c.fresh = true;
    }
    c.frame = this.buildNo;
  }

  /** Bare earth on the ground scar map under and behind a bay, once it is a third dug (marks persist). */
  private stampBay(f: Fort, depth: number): void {
    if (!this.scars || depth < CUT.stampFrom || this.stamped.has(f.id)) return;
    this.stamped.add(f.id);
    stampBayEarth(this.scars, f);
  }

  /** Earthworks sweep for the current dug path, reused until the work grows or is wrecked. */
  private earthOf(fort: Fort, wrecked: boolean, side: number, flatten: number): void {
    const key = stepOf(fort.progress) * 2 + (wrecked ? 1 : 0);
    const c = this.sweeps.slot(fort.id);
    if (c.key !== key) {
      c.key = key;
      c.arrays = sweepTrench(this.path, side, (x, z) => this.surface(x, z), flatten);
      c.fresh = true;
    }
    c.frame = this.buildNo;
  }

  /** An unchanged trench keeps its cached sweep (and its place) in the merged earthworks. */
  private keepEarth(id: number): void {
    this.sweeps.keep(id, this.buildNo);
  }

  private wall(fort: Fort, wrecked: boolean): void {
    const [s, e] = endsOf(fort);
    const len = Math.max(BAG.l * 2, Math.hypot(e.x - s.x, e.z - s.z));
    const fr = this.frameOf(s.x, s.z, e.x, e.z, fort.facing, _fr);
    const p = wrecked ? 1 : stepOf(fort.progress) / STEPS;
    const built = len * Math.max(0.05, p);
    const seed = fort.id * 7 + 3;
    const n = Math.max(1, Math.round(len / BAG.l));
    const bl = len / n;
    let k = 0;
    const rows = wrecked ? 2 : WALL_ROWS;
    for (let r = 0; r < rows; r++) {
      const off = r % 2 ? bl / 2 : 0;
      // Bottom two courses are two bags deep; the wall tapers above.
      const depthZ = r < 2 ? [-BAG.d * 0.52, BAG.d * 0.52] : r < 4 ? [0] : [BAG.d * 0.1];
      for (let i = 0; i < n + (r % 2); i++) {
        const d = Math.min(len - bl * 0.25, Math.max(bl * 0.25, (i + 0.5) * bl - off));
        if (d > built) continue;
        // Loopholes: gaps in the top course.
        if (!wrecked && r === rows - 1 && i % 5 === 2) continue;
        for (const dz of depthZ) {
          const rr = vhash(seed, k++, 47);
          if (wrecked && rr < 0.45) continue;
          const x = s.x + fr.ux * d + fr.fx * dz;
          const z = s.z + fr.uz * d + fr.fz * dz;
          const y = this.surface(x, z) + BAG.h * (r + 0.45);
          _c.setScalar(0.84 + rr * 0.22);
          this.put(0, trs(x, y, z, 0, fr.yaw + (rr - 0.5) * 0.18, 0, bl * 1.02, BAG.h, BAG.d, _m), _c);
        }
      }
    }
    if (wrecked) {
      // Spilled bags thrown both ways.
      for (let i = 0; i < Math.round(len / 2); i++) {
        const d = vhash(seed, i, 48) * len;
        const side = (vhash(seed, i, 49) - 0.5) * 9;
        const x = s.x + fr.ux * d + fr.fx * side;
        const z = s.z + fr.uz * d + fr.fz * side;
        _c.setScalar(0.8 + vhash(seed, i, 50) * 0.2);
        this.put(0, trs(x, this.surface(x, z) + BAG.h * 0.4, z, (vhash(seed, i, 51) - 0.5) * 0.6, vhash(seed, i, 52) * 6.3, 0, BAG.l, BAG.h, BAG.d, _m), _c);
      }
      return;
    }
    if (p < 1) {
      const x = s.x + fr.ux * built;
      const z = s.z + fr.uz * built;
      this.site(x, this.surface(x, z) + 1, z);
      return;
    }
    // Finished: concertina wire out front, a few ammunition crates behind.
    const coils = Math.max(1, Math.round(len / 5.2));
    const cl = len / coils;
    for (let i = 0; i < coils; i++) {
      const d = (i + 0.5) * cl;
      const wob = (vhash(seed, i, 53) - 0.5) * 1.2;
      const x = s.x + fr.ux * d + fr.fx * (5.5 + wob);
      const z = s.z + fr.uz * d + fr.fz * (5.5 + wob);
      this.put(2, trs(x, this.surface(x, z), z, 0, fr.yaw + (vhash(seed, i, 54) - 0.5) * 0.2, 0, cl / 5.2, 1, 1, _m), WHITE);
    }
    const crates = 1 + Math.floor(vhash(seed, 0, 55) * 3);
    for (let i = 0; i < crates; i++) {
      const d = (0.15 + 0.7 * vhash(seed, i, 56)) * len;
      const x = s.x + fr.ux * d - fr.fx * (2.2 + vhash(seed, i, 57) * 1.5);
      const z = s.z + fr.uz * d - fr.fz * (2.2 + vhash(seed, i, 57) * 1.5);
      this.put(3, trs(x, this.surface(x, z), z, 0, fr.yaw + vhash(seed, i, 58) * 1.2, 0, 1, 1, 1, _m), WHITE);
    }
    this.pushPennant(s.x - fr.fx * 2.4 + fr.ux * 0.6, s.z - fr.fz * 2.4 + fr.uz * 0.6, fr.yaw);
  }

  dispose(): void {
    for (const b of this.batches()) b.dispose();
    this.crews.dispose();
    this.earth.geometry.dispose();
    this.group.removeFromParent();
  }
}

const _s = { x: 0, z: 0 };
const _e = { x: 0, z: 0 };

/**
 * Work endpoints. Falls back to a line across `facing` through `pos` (of `length`, or a default
 * per kind) when the sim gives none or a degenerate span. Returns shared scratch objects.
 */
function endsOf(fort: Fort): [{ x: number; z: number }, { x: number; z: number }] {
  const a = fort.start;
  const b = fort.end;
  if (a && b && Math.hypot(b.x - a.x, b.z - a.z) > 2) {
    _s.x = a.x; _s.z = a.z; _e.x = b.x; _e.z = b.z;
    return [_s, _e];
  }
  const half = Math.max(2, (fort.length ?? (fort.kind === 'trench' ? 60 : 14)) / 2);
  const px = -Math.sin(fort.facing);
  const pz = Math.cos(fort.facing);
  _s.x = fort.pos.x - px * half; _s.z = fort.pos.z - pz * half;
  _e.x = fort.pos.x + px * half; _e.z = fort.pos.z + pz * half;
  return [_s, _e];
}

function stepOf(progress: number): number {
  return Math.max(1, Math.min(STEPS, Math.ceil(Math.max(0, progress) * STEPS)));
}

function mix(h: number, v: number): number {
  return Math.imul(h ^ (v | 0), 16777619) >>> 0;
}
