import * as THREE from 'three';

/**
 * Reusable geometry for the map ink (render/overlay/inkStroke.ts shaders). One InkBuffer per mesh,
 * kept for the match: a rebuild calls reset(), streams sections in with section() and commits.
 * The typed arrays grow by doubling and are otherwise reused; a commit uploads only the used
 * range. No per-section objects, arrays or colour parsing (colours are cached by hex).
 */

/** Stroke pattern codes (aStyle.x). */
export const DASH = { solid: 0, dash: 1, dot: 2, longDash: 3 } as const;
export type DashKind = keyof typeof DASH;

export interface StrokeStyle {
  /** Core colour (sRGB hex) and its rim (soft outline) colour. */
  readonly ink: string;
  readonly rim: string;
  /** Core opacity (0..1) before the material alpha. */
  readonly alpha?: number;
  /** Rim strength (0 = none, 1 = full). */
  readonly rimK?: number;
  readonly dash?: DashKind;
  /** End taper length (px) for polylines; 0 = none. */
  readonly taperPx?: number;
  /** Arrowhead length (px; metres for a wash) at the far end: the body ends under the head. */
  readonly headPx?: number;
  /**
   * Wash: > 0 makes the stroke a broad translucent band sized in metres (section `along`, `shift`
   * and `half` are metres), never thinner than this many px per metre (at 1440p).
   */
  readonly washMinPxPerM?: number;
}

const colourCache = new Map<string, readonly [number, number, number]>();
const parse = new THREE.Color();

/** Linear RGB of a CSS colour, cached (the palette has a few dozen colours per match). */
function linear(css: string): readonly [number, number, number] {
  let c = colourCache.get(css);
  if (!c) {
    parse.set(css);
    c = [parse.r, parse.g, parse.b];
    colourCache.set(css, c);
  }
  return c;
}

const EMPTY = new Float32Array(0);
const ATTRS = [['position', 3], ['aDir', 2], ['aSeg', 4], ['aU', 2], ['aCol', 4], ['aRim', 4], ['aStyle', 4]] as const;
type AttrName = (typeof ATTRS)[number][0];

export class InkBuffer {
  readonly geometry = new THREE.BufferGeometry();
  /** Typed-array (re)allocations so far (growth only). */
  allocations = 0;
  /** Commits (geometry uploads) so far. */
  commits = 0;
  private cap = 0;
  private icap = 0;
  private n = 0;
  private ni = 0;
  private prev = -1;
  private arrays: Record<AttrName, Float32Array> = { position: EMPTY, aDir: EMPTY, aSeg: EMPTY, aU: EMPTY, aCol: EMPTY, aRim: EMPTY, aStyle: EMPTY };
  private idx = new Uint32Array(0);
  private bound = false;
  private readonly st = new Float32Array(12);

  constructor(private readonly heightAt: (x: number, z: number) => number, private readonly lift: number) {}

  get vertexCount(): number {
    return this.n;
  }

  /** Start a rebuild (keeps the arrays). */
  reset(): void {
    this.n = 0;
    this.ni = 0;
    this.prev = -1;
  }

  /** Style for the following sections; `mark` = a small mark (never tapered or dashed). */
  style(s: StrokeStyle, mark = false): void {
    const c = linear(s.ink);
    const r = linear(s.rim);
    const st = this.st;
    st[0] = c[0]; st[1] = c[1]; st[2] = c[2]; st[3] = s.alpha ?? 1;
    st[4] = r[0]; st[5] = r[1]; st[6] = r[2]; st[7] = s.rimK ?? 1;
    st[8] = mark ? 0 : DASH[s.dash ?? 'solid']; st[9] = mark ? 0 : s.taperPx ?? 0; st[10] = s.headPx ?? 0; st[11] = s.washMinPxPerM ?? 0;
  }

  /** Start a new stroke (the next section does not join the previous one). */
  begin(): void {
    this.prev = -1;
  }

  /**
   * One cross-section: world anchor (x, z), unit direction (dx, dz), `along` / `shift` / `half`
   * (px, or metres for a wash), `u` metres from the stroke start of `total`.
   */
  section(x: number, z: number, dx: number, dz: number, along: number, shift: number, half: number, u: number, total: number): void {
    this.ensure(this.n + 2, this.ni + 6);
    const y = this.heightAt(x, z) + this.lift;
    const v = this.n;
    for (let s = 0; s < 2; s++) this.vertex(v + s, x, y, z, dx, dz, along, shift, s === 0 ? 1 : -1, half, u, total);
    this.n += 2;
    if (this.prev >= 0) {
      const p = this.prev;
      const ix = this.idx;
      ix[this.ni] = p; ix[this.ni + 1] = v; ix[this.ni + 2] = p + 1;
      ix[this.ni + 3] = p + 1; ix[this.ni + 4] = v; ix[this.ni + 5] = v + 1;
      this.ni += 6;
    }
    this.prev = v;
  }

  private vertex(i: number, x: number, y: number, z: number, dx: number, dz: number, along: number, shift: number, side: number, half: number, u: number, total: number): void {
    const a = this.arrays;
    const st = this.st;
    const p = a.position; p[i * 3] = x; p[i * 3 + 1] = y; p[i * 3 + 2] = z;
    const d = a.aDir; d[i * 2] = dx; d[i * 2 + 1] = dz;
    const g = a.aSeg; g[i * 4] = along; g[i * 4 + 1] = shift; g[i * 4 + 2] = side; g[i * 4 + 3] = half;
    const w = a.aU; w[i * 2] = u; w[i * 2 + 1] = Math.max(0, total - u);
    const c = a.aCol;
    const r = a.aRim;
    const s = a.aStyle;
    for (let k = 0; k < 4; k++) {
      c[i * 4 + k] = st[k];
      r[i * 4 + k] = st[4 + k];
      s[i * 4 + k] = st[8 + k];
    }
  }

  private ensure(verts: number, indices: number): void {
    if (verts > this.cap) {
      const cap = Math.max(256, this.cap * 2, verts);
      const grown = { ...this.arrays };
      for (const [name, size] of ATTRS) {
        grown[name] = new Float32Array(cap * size);
        grown[name].set(this.arrays[name].subarray(0, this.n * size));
      }
      this.arrays = grown;
      this.cap = cap;
      this.allocations++;
      this.bound = false;
    }
    if (indices > this.icap) {
      const icap = Math.max(384, this.icap * 2, indices);
      const next = new Uint32Array(icap);
      next.set(this.idx.subarray(0, this.ni));
      this.idx = next;
      this.icap = icap;
      this.allocations++;
      this.bound = false;
    }
  }

  /** Upload the used range and make `mesh` draw it. */
  commit(mesh: THREE.Mesh): void {
    const g = this.geometry;
    if (!this.bound) {
      this.ensure(1, 1);
      // Arrays grew (or first commit): release the old GPU buffers, bind the new arrays.
      if (g.getAttribute('position')) g.dispose();
      for (const [name, size] of ATTRS) g.setAttribute(name, new THREE.BufferAttribute(this.arrays[name], size).setUsage(THREE.DynamicDrawUsage));
      g.setIndex(new THREE.BufferAttribute(this.idx, 1).setUsage(THREE.DynamicDrawUsage));
      this.bound = true;
    }
    for (const [name, size] of ATTRS) markRange(g.getAttribute(name) as THREE.BufferAttribute, this.n * size);
    markRange(g.index!, this.ni);
    g.setDrawRange(0, this.ni);
    if (mesh.geometry !== g) {
      mesh.geometry.dispose();
      mesh.geometry = g;
    }
    this.commits++;
  }

  dispose(): void {
    this.geometry.dispose();
  }
}

function markRange(a: THREE.BufferAttribute, count: number): void {
  a.clearUpdateRanges();
  if (count > 0) a.addUpdateRange(0, count);
  a.needsUpdate = true;
}
