import * as THREE from 'three';

/**
 * The white water of the ships: the wave each pushes up at the stem, the foam that washes along her sides, the arms that open behind
 * her and the churned lane astern. One mesh, one material and one draw call for all of them, however large the fleets.
 *
 * A ship leaves a strip on the water that follows where she has been (so it bends when she turns, and lies there and fades when she
 * stops). The shader works out from the place on the strip (metres behind the stem, metres off the keel line) how much foam there is, and
 * a foam picture fixed to the sea, not to the ship, tears it into lace.
 */

/** Points kept of where the stern has been, one every STEP of her length. */
const TRACK = 20;
const STEP = 0.16;
/** Cross sections over her own length: bow to stern. */
const HULL = [-0.06, 0.03, 0.1, 0.2, 0.32, 0.6, 1] as const;
/** Sections of the water piled up against her bow, each side. */
const BOW = [-0.012, 0.02, 0.05, 0.09, 0.14, 0.2, 0.27] as const;
/** Points across a section: the edges of the arms, and those of the lane (narrow, or it would crack into steps in a turn). */
const ACROSS = 4;
const VERTS = (HULL.length + TRACK) * ACROSS + BOW.length * 4;
const TRIS = (HULL.length + TRACK - 1) * (ACROSS - 1) * 2 + (BOW.length - 1) * 4;
const FLOATS = 11;
/** Seconds until the lane has gone from the water. */
const FADE_S = 26;
/** Height of the strip over the level of the sea (m): clear of the ripples. */
const LIFT = 0.3;

/** Half the beam at `u` of the length from the stem (0) to the stern (1), as a share of the full half beam: the waterline of shipModels.ts. */
const waterline = (u: number): number => (u <= 0 ? 0 : u < 0.34 ? 1 - (1 - u / 0.34) ** 1.9 : u > 0.8 ? 1 - 0.3 * ((u - 0.8) / 0.2) ** 2 : 1);

/** Where one ship has been. */
export interface WakeTrack {
  /** x, z, heading, time, way (0..1) of each point, newest at `head`. */
  readonly pts: Float64Array;
  head: number;
  n: number;
}
export const newWakeTrack = (): WakeTrack => ({ pts: new Float64Array(TRACK * 5), head: 0, n: 0 });

/** Her stern is at (x, z) at time `now`: a new point when she has gone a step, none kept across a jump (in time: more than the tick the drawn time may step back). */
export function trackWake(t: WakeTrack, x: number, z: number, heading: number, now: number, way: number, lengthM: number): void {
  if (t.n > 0) {
    const o = t.head * 5;
    const d = Math.hypot(x - t.pts[o], z - t.pts[o + 1]);
    if (d > lengthM * 2 || now < t.pts[o + 3] - 1) t.n = 0;
    else if (d < lengthM * STEP) return;
  }
  t.head = (t.head + 1) % TRACK;
  t.n = Math.min(TRACK, t.n + 1);
  t.pts.set([x, z, heading, now, way], t.head * 5);
}

const N = 256;
let foamPx: Uint8Array | null = null;
/** How sharply she turned between point `o` of her track and the later place (x, z, heading): 1/m, positive toward the side of growing heading. Her stern slides sideways too, which does not count. */
function bendOf(x: number, z: number, heading: number, p: Float64Array, o: number): number {
  const dx = x - p[o];
  const dz = z - p[o + 1];
  // (where the two sections across the strip would cross, seen from the one and from the other: the nearer)
  const along = Math.min(dx * Math.cos(p[o + 2]) + dz * Math.sin(p[o + 2]), dx * Math.cos(heading) + dz * Math.sin(heading));
  return Math.sin(heading - p[o + 2]) / Math.max(1, along);
}

/** Tileable foam picture: R torn cells (lace), G broad patches, B fine grain. Worked out once; the texture is each match's own. */
function foamPixels(): Uint8Array {
  let s = 71;
  const rnd = (): number => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const cells = (n: number): ((u: number, v: number) => number) => {
    const p = Float32Array.from({ length: n * n * 2 }, rnd);
    // Distance to the border between the two nearest seeds: 0 on it.
    return (u, v) => {
      const x = u * n;
      const y = v * n;
      let a = 9;
      let b = 9;
      for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
        const cx = Math.floor(x) + i;
        const cy = Math.floor(y) + j;
        const o = ((((cy % n) + n) % n) * n + (((cx % n) + n) % n)) * 2;
        const d = Math.hypot(cx + p[o] - x, cy + p[o + 1] - y);
        if (d < a) { b = a; a = d; } else if (d < b) b = d;
      }
      return b - a;
    };
  };
  const value = (n: number): ((u: number, v: number) => number) => {
    const g = Float32Array.from({ length: n * n }, rnd);
    return (u, v) => {
      const x = u * n;
      const y = v * n;
      const i = Math.floor(x);
      const j = Math.floor(y);
      const fx = (x - i) ** 2 * (3 - 2 * (x - i));
      const fy = (y - j) ** 2 * (3 - 2 * (y - j));
      const at = (a: number, b: number): number => g[(b % n) * n + (a % n)];
      const p = at(i, j) + (at(i + 1, j) - at(i, j)) * fx;
      const q = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * fx;
      return p + (q - p) * fy;
    };
  };
  const big = cells(9);
  const small = cells(23);
  const w1 = value(6);
  const w2 = value(13);
  const patch = [value(4), value(9), value(19)];
  const grain = [value(32), value(75)];
  const px = new Uint8Array(N * N * 4);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const u = i / N;
    const v = j / N;
    // bent, or the cells would look like honeycomb
    const x = u + (w1(u, v) - 0.5) * 0.09 + (w2(u, v) - 0.5) * 0.04;
    const y = v + (w1(v, u) - 0.5) * 0.09 + (w2(v, u) - 0.5) * 0.04;
    const lace = Math.max(1 - big(x, y) * 2.6, (1 - small(x, y) * 2.4) * 0.8);
    const o = (j * N + i) * 4;
    px[o] = 255 * Math.max(0, Math.min(1, lace));
    px[o + 1] = 255 * (patch[0](u, v) * 0.5 + patch[1](u, v) * 0.32 + patch[2](u, v) * 0.18);
    px[o + 2] = 255 * (grain[0](u, v) * 0.6 + grain[1](u, v) * 0.4);
    px[o + 3] = 255;
  }
  return px;
}

function foamTexture(): THREE.DataTexture {
  foamPx ??= foamPixels();
  const t = new THREE.DataTexture(foamPx, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

const VERT_HEAD = `
attribute vec4 aAt;   // metres behind the stem, metres off the keel line, length, half beam
attribute vec4 aFoam; // way 0..1, seconds since the ship was here, 1: the water piled at the bow, 1 at its crest
varying vec4 vAt;
varying vec4 vFoam;
varying vec2 vSea;
`;

const FRAG_HEAD = `
uniform sampler2D uFoamMap;
varying vec4 vAt;
varying vec4 vFoam;
varying vec2 vSea;
float wkLine(float u) {
  float bow = 1.0 - pow(1.0 - clamp(u / 0.34, 0.0, 1.0), 1.9);
  float aft = max(0.0, (u - 0.8) / 0.2);
  return bow * (1.0 - 0.3 * min(1.0, aft * aft));
}
`;

const FRAG = `
{
  float L = vAt.z, B = vAt.w, d = vAt.x, y = abs(vAt.y);
  float u = d / L, way = vFoam.x, age = vFoam.y;
  vec3 n1 = texture2D(uFoamMap, vSea / 13.0).rgb;
  vec3 n2 = texture2D(uFoamMap, mat2(0.8, 0.6, -0.6, 0.8) * vSea / 31.0 + 0.37).rgb;
  float lace = n1.r * 0.72 + n2.r * 0.28;
  float ragged = n2.g * 0.65 + n1.g * 0.35;
  float cover, milk = 0.0, swell = 0.0;
  if (vFoam.z > 0.5) {
    // the water piled at the bow: solid at the stem, breaking up along its crest and where it falls off
    float c = vFoam.w + (ragged - 0.5) * 0.5;
    float body = smoothstep(0.0, 0.4, c) * (1.0 - 0.75 * smoothstep(0.6, 1.05, c));
    cover = way * body * (0.62 + 0.4 * exp(-u * 16.0)) * (0.72 + 0.56 * ragged) * (1.0 - smoothstep(0.1, 0.27, u));
    milk = way * body * 0.34 * (1.0 - smoothstep(0.12, 0.27, u));
  } else {
    float side = wkLine(u) * B;
    float astern = max(0.0, u - 0.97);
    float fresh = 1.0 - smoothstep(0.0, ${FADE_S.toFixed(1)}, age);
    // the arm: breaking at the bow, a thin broken crest further out
    float arm = B * (1.0 - pow(1.0 - clamp(u / 0.34, 0.0, 1.0), 1.9)) + 0.6 + max(0.0, d) * 0.17;
    float wide = 0.7 + 0.055 * d;
    float off = (y - arm - (ragged - 0.5) * wide * 1.6) / wide;
    float armK = exp(-off * off * (off > 0.0 ? 5.0 : 1.3)) * exp(-u * 1.1) * smoothstep(-0.02, 0.03, u) * (1.0 - smoothstep(1.9, 2.6, u));
    // short crests one behind the other inside the arms, at a slant
    float inside = (1.0 - smoothstep(arm - wide, arm + wide * 0.5, y)) * smoothstep(0.25, 0.8, u);
    float phase = (d * 0.74 - y * 1.25) / (L * 0.115);
    float crest = pow(0.5 + 0.5 * sin(phase * 6.2832 + ragged * 3.0), 3.0);
    float outer = smoothstep(arm - wide * 5.0, arm, y);
    swell = inside * crest * (0.25 + 0.75 * outer) * exp(-u * 0.75) * (1.0 - smoothstep(1.9, 2.6, u));
    // foam washed along her side, wider aft
    float wash = u < 1.03 ? (1.0 - smoothstep(0.0, 1.0, (y - side) / (1.0 + 2.6 * clamp(u, 0.0, 1.0)))) * (0.6 + 0.35 * exp(-u * 5.0)) * (0.6 + 0.8 * ragged) * smoothstep(0.0, 0.03, u) : 0.0;
    // the lane her screws churn
    float lane = B * (0.62 + 0.3 * min(1.0, astern * 2.5) + 0.13 * astern);
    float inLane = 1.0 - smoothstep(0.55, 1.12, y / lane + (ragged - 0.5) * 0.7);
    float edge = (y / lane - 0.85) * 3.2;
    float rim = exp(-edge * edge);
    float churn = inLane * smoothstep(0.93, 1.02, u) * (exp(-astern * 1.5) * 0.95 + 0.38 * exp(-astern * 0.45) * (0.55 + 0.6 * rim));
    cover = way * (max(max(armK * 1.05, wash), churn) + swell * 0.16) * fresh;
    milk = way * fresh * (max(inLane * smoothstep(0.93, 1.05, u) * exp(-astern * 0.5), wash * 0.7) * 0.42 + swell * 0.14 + exp(-off * off * 0.45) * exp(-u * 1.5) * smoothstep(0.0, 0.08, u) * (1.0 - smoothstep(1.9, 2.6, u)) * 0.2);
  }
  // More cover closes the holes of the lace; its edges are thin, so the sea shows through them.
  float fine = texture2D(uFoamMap, mat2(0.6, -0.8, 0.8, 0.6) * vSea / 5.3).r * 0.5 + n1.b * 0.5;
  float cut = 1.0 - cover;
  float web = lace * 0.46 + ragged * 0.3 + fine * 0.24;
  float foam = smoothstep(cut - 0.24, cut + 0.36, web) * smoothstep(0.02, 0.25, cover);
  foam *= 0.62 + 0.38 * smoothstep(0.2, 0.62, fine + max(0.0, cover - 0.7) * 0.5);
  float a = 1.0 - (1.0 - foam * 0.95) * (1.0 - milk);
  // milky green where there is air in the water, white where it breaks, grey in the hollows between
  vec3 white = vec3(0.76, 0.9, 0.98) * (0.66 + 0.34 * smoothstep(0.15, 0.7, fine * 0.65 + lace * 0.35));
  diffuseColor.rgb = mix(vec3(0.33, 0.53, 0.52), white, clamp(foam / max(a, 0.01), 0.0, 1.0));
  diffuseColor.a = a;
}`;

/** What one ship gives the wakes each frame. */
export interface WakeShip {
  readonly track: WakeTrack;
  readonly lengthM: number;
  readonly beamM: number;
  x: number;
  z: number;
  heading: number;
}

export class ShipWakes {
  readonly mesh: THREE.Mesh;
  private readonly geo = new THREE.BufferGeometry();
  private readonly mat: THREE.MeshLambertMaterial;
  private readonly tex = foamTexture();
  private buf!: THREE.InterleavedBuffer;
  private data = new Float32Array(0);
  private cap = 0;
  private n = 0;
  private o = 0;

  constructor(private readonly level: number, sides: THREE.Plane[]) {
    this.mat = new THREE.MeshLambertMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true, clippingPlanes: sides, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    this.mat.onBeforeCompile = (s) => {
      s.uniforms.uFoamMap = { value: this.tex };
      s.vertexShader = s.vertexShader.replace('#include <common>', `#include <common>\n${VERT_HEAD}`)
        .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);')
        .replace('#include <begin_vertex>', 'vec3 transformed = position;\nvAt = aAt;\nvFoam = aFoam;\nvSea = position.xz + vec2(position.y * 0.8, position.y * 0.5);');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\n${FRAG_HEAD}`)
        .replace('#include <map_fragment>', FRAG)
        // (lit from above on both faces)
        .replace('#include <normal_fragment_begin>', 'float faceDirection = 1.0;\nvec3 normal = normalize(vNormal);\nvec3 nonPerturbedNormal = normal;');
    };
    this.mat.customProgramCacheKey = () => 'ship-wakes';
    this.grow(24);
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.name = 'shipWakes';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.visible = false;
  }

  private grow(cap: number): void {
    const old = this.data;
    this.cap = cap;
    this.data = new Float32Array(cap * VERTS * FLOATS);
    this.data.set(old);
    this.geo.dispose(); // (its buffers on the card; it goes on with the new ones)
    this.buf = new THREE.InterleavedBuffer(this.data, FLOATS).setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('position', new THREE.InterleavedBufferAttribute(this.buf, 3, 0));
    this.geo.setAttribute('aAt', new THREE.InterleavedBufferAttribute(this.buf, 4, 3));
    this.geo.setAttribute('aFoam', new THREE.InterleavedBufferAttribute(this.buf, 4, 7));
    const idx = new Uint32Array(cap * TRIS * 3);
    let k = 0;
    const strip = (from: number, sections: number, across: number): void => {
      for (let i = 0; i < sections - 1; i++) for (let j = 0; j < across - 1; j++) {
        const a = from + i * across + j;
        const b = a + across;
        idx[k++] = a; idx[k++] = a + 1; idx[k++] = b;
        idx[k++] = a + 1; idx[k++] = b + 1; idx[k++] = b;
      }
    };
    for (let s = 0; s < cap; s++) {
      const v = s * VERTS;
      const bow = v + (HULL.length + TRACK) * ACROSS;
      strip(v, HULL.length + TRACK, ACROSS);
      strip(bow, BOW.length, 2);
      strip(bow + BOW.length * 2, BOW.length, 2);
    }
    this.geo.setIndex(new THREE.BufferAttribute(idx, 1));
  }

  begin(): void {
    this.n = 0;
  }

  private vert(x: number, y: number, z: number, d: number, off: number, L: number, b: number, way: number, age: number, bow: number, crest: number): void {
    const a = this.data;
    let o = this.o;
    a[o++] = x; a[o++] = y; a[o++] = z;
    a[o++] = d; a[o++] = off; a[o++] = L; a[o++] = b;
    a[o++] = way; a[o++] = age; a[o++] = bow; a[o++] = crest;
    this.o = o;
  }

  /** The water round one ship going `way` (0..1 of her best speed) at time `now`; `left`: how much of what lies behind her is still to be seen (she sinks). */
  add(s: WakeShip, way: number, now: number, left = 1): void {
    const t = s.track;
    if (way < 0.03 && (t.n === 0 || now - t.pts[t.head * 5 + 3] > FADE_S)) return;
    if (this.n >= this.cap) this.grow(this.cap * 2);
    this.o = this.n * VERTS * FLOATS;
    this.n++;
    const { lengthM: L, beamM } = s;
    const b = beamM / 2;
    const c = Math.cos(s.heading);
    const n = Math.sin(s.heading);
    const y = this.level + LIFT;
    const across = (x: number, z: number, cx: number, cz: number, d: number, w: number, age: number, bend = 0): void => {
      const astern = Math.max(0, d / L - 1);
      const m = b * (1.35 + 0.2 * astern) + 1.5;
      // (the arms have died away two lengths astern)
      const h = m + 1 + Math.max(0, d) * 0.26 * Math.max(0, Math.min(1, 2 - astern));
      // (in a turn the arm on the inside ends before the middle of the circle, or the strip would fold over itself)
      const p = bend < 0 ? Math.max(m, Math.min(h, -0.9 / bend)) : h;
      const q = bend > 0 ? Math.max(m, Math.min(h, 0.9 / bend)) : h;
      this.vert(x + cz * p, y, z - cx * p, d, p, L, b, w, age, 0, 0);
      this.vert(x + cz * m, y, z - cx * m, d, m, L, b, w, age, 0, 0);
      this.vert(x - cz * m, y, z + cx * m, d, -m, L, b, w, age, 0, 0);
      this.vert(x - cz * q, y, z + cx * q, d, -q, L, b, w, age, 0, 0);
    };
    for (const u of HULL) across(s.x + c * L * (0.5 - u), s.z + n * L * (0.5 - u), c, n, u * L, way, 0);
    let px = s.x - c * L * 0.5;
    let pz = s.z - n * L * 0.5;
    let d = L;
    let older = 0;
    for (let i = 0; i < TRACK; i++) {
      // (short of points: the rest of the strip lies folded up at the last one)
      const at = i < t.n ? ((t.head - i + TRACK) % TRACK) * 5 : -1;
      if (at >= 0) {
        const p = t.pts;
        d += Math.hypot(p[at] - px, p[at + 1] - pz);
        const newer = i === 0 ? bendOf(px, pz, s.heading, p, at) : older;
        const next = ((t.head - i - 1 + TRACK) % TRACK) * 5;
        older = i + 1 < t.n ? bendOf(p[at], p[at + 1], p[at + 2], p, next) : 0;
        const bend = Math.abs(newer) > Math.abs(older) ? newer : older;
        px = p[at];
        pz = p[at + 1];
        // Towards the end of what is kept it runs out softly.
        const end = Math.min(1, (t.n - 1 - i) / 6);
        across(px, pz, Math.cos(p[at + 2]), Math.sin(p[at + 2]), d, p[at + 4] * end * left, Math.max(0, now - p[at + 3]), bend);
      } else {
        for (let j = 0; j < ACROSS; j++) this.vert(px, y, pz, d, 0, L, b, 0, FADE_S, 0, 0);
      }
    }
    // The wave at the bow: a sheet that climbs the plates and falls away outward.
    const high = L * 0.034 * way * way * (1 + 0.12 * Math.sin(now * 2.3 + L));
    for (const side of [1, -1]) for (const u of BOW) {
      const w = waterline(u) * b;
      const k = Math.min(1, (u - BOW[0]) / (BOW[BOW.length - 1] - BOW[0]));
      const h = high * Math.min(1, k * 7) * (1 - k) ** 1.2;
      const fx = s.x + c * L * (0.5 - u);
      const fz = s.z + n * L * (0.5 - u);
      const open = Math.max(0, Math.min(1, u / 0.03 + 0.2)); // (closed at the stem)
      const top = (w + (0.12 + h * 0.4) * open) * side;
      const foot = (w + (0.3 + h * 1.05) * open + Math.max(0, u) * L * 0.05) * side;
      this.vert(fx - n * top, y + h, fz + c * top, u * L, top, L, b, way, 0, 1, 1);
      this.vert(fx - n * foot, y - 0.1, fz + c * foot, u * L, foot, L, b, way, 0, 1, 0);
    }
  }

  end(): void {
    this.mesh.visible = this.n > 0;
    // (never empty: the warm-up draws the hidden meshes once, so that the first ship to sail does not wait for her shader)
    this.geo.setDrawRange(0, Math.max(1, this.n) * TRIS * 3);
    if (!this.n) return;
    this.buf.clearUpdateRanges();
    this.buf.addUpdateRange(0, this.n * VERTS * FLOATS);
    this.buf.needsUpdate = true;
  }
}
