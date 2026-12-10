import * as THREE from 'three';

/**
 * Far shells (5.0 Phase 5, levels 1 and 2): one instance per building, a unit geometry whose
 * vertices the shader places from the instance's dimensions (shellShader.ts SHELL_VERTEX), with
 * the facade cards tiled over it by bay and storey. A role per vertex says how to place it:
 *
 *   WALL      x, z in -0.5..0.5 (times w, d); y 0 = skirt bottom, 1 = eaves (H)
 *   GABLE     gable triangles above the eaves: y 0..1 times the roof rise
 *   ROOF      slopes: y 0 eaves .. 1 ridge; aOff = (verge sign, inset in min(w, d), eaves sign)
 *   ROOF_LOW  mansard lower slopes (same placement as ROOF)
 *   PARAPET   flat roofs: walls from the eaves up by the parapet height; FLAT the roof deck
 *   CHIM_A/B  chimney boxes at the instance's chimney positions (collapsed when it has none)
 *   SAW_*     factory north-light teeth; STACK the factory chimney
 *   RUIN      ruin walls with a jagged top; RUBBLE the mound
 *   NAVE*, TOWER, SPIRE  the church: nave walls, roof and gables east of the tower, the tower, the spire
 *
 * Town shells carry every roof form at once; `aRole` = role + 32 x forms (bit per form: 1 gable,
 * 2 hip, 4 mansard, 8 flat) says which forms a vertex belongs to; the shader collapses the others
 * (vertex attributes are capped at 16 slots, so role and forms share one).
 */
export const ROLE = {
  WALL: 0, GABLE: 1, ROOF: 2, CHIM_A: 3, CHIM_B: 4, SAW_ROOF: 5, SAW_GLASS: 6, SAW_END: 7, STACK: 8, RUIN: 9, RUBBLE: 10,
  PARAPET: 11, FLAT: 12, ROOF_LOW: 13, NAVE: 14, TOWER: 15, SPIRE: 16, NAVE_ROOF: 17, NAVE_GABLE: 18,
} as const;

export const FORM = { gable: 1, hip: 2, mansard: 4, flat: 8, all: 15 } as const;
/** Mansard break: height (of the rise) and inset (of the depth); roof_modules.py M_BREAK / M_INSET. */
export const MANSARD = { brk: 0.62, inset: 0.12 } as const;

/** Teeth of the factory sawtooth (the 4.x layout's max(3, round(w / 7)) for its 19.2 m factories). */
export const SHELL_TEETH = 3;

type V3 = readonly [number, number, number];

class ShellBuilder {
  readonly pos: number[] = [];
  readonly nrm: number[] = [];
  readonly role: number[] = [];
  readonly off: number[] = [];
  current = FORM.all as number;

  /** Convex polygon (fan), normal given (unit space before the shader's scaling). */
  poly(pts: readonly V3[], n: V3, role: number, offs?: readonly V3[]): void {
    for (let i = 1; i < pts.length - 1; i++) {
      for (const j of [0, i, i + 1]) {
        this.pos.push(...pts[j]);
        this.nrm.push(...n);
        this.role.push(role + 32 * this.current);
        this.off.push(...(offs ? offs[j] : [0, 0, 0]));
      }
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('aRole', new THREE.Float32BufferAttribute(this.role, 1));
    g.setAttribute('aOff', new THREE.Float32BufferAttribute(this.off, 3));
    // Instances are culled on the CPU; the bound only has to be finite.
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
    return g;
  }
}

/** Four walls of a unit box (y 0..1), `segs` columns per face (jagged ruin tops need several). */
function walls(s: ShellBuilder, role: number, segs = 1, inner = false): void {
  const faces: [number, number, number, number, [number, number, number]][] = [
    // x0, z0, x1, z1 seen from outside left to right, outward normal
    [-0.5, 0.5, 0.5, 0.5, [0, 0, 1]], [0.5, -0.5, -0.5, -0.5, [0, 0, -1]],
    [0.5, 0.5, 0.5, -0.5, [1, 0, 0]], [-0.5, -0.5, -0.5, 0.5, [-1, 0, 0]],
  ];
  for (const [x0, z0, x1, z1, n] of faces) {
    for (let i = 0; i < segs; i++) {
      const a = i / segs;
      const b = (i + 1) / segs;
      const xa = x0 + (x1 - x0) * a; const za = z0 + (z1 - z0) * a;
      const xb = x0 + (x1 - x0) * b; const zb = z0 + (z1 - z0) * b;
      s.poly([[xa, 0, za], [xb, 0, zb], [xb, 1, zb], [xa, 1, za]], n, role);
      if (inner) s.poly([[xb, 0, zb], [xa, 0, za], [xa, 1, za], [xb, 1, zb]], [-n[0], -n[1], -n[2]], role);
    }
  }
}

function box(s: ShellBuilder, role: number, top = true): void {
  const q: [V3[], V3][] = [
    [[[-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, 1, 0.5], [-0.5, 1, 0.5]], [0, 0, 1]],
    [[[0.5, 0, -0.5], [-0.5, 0, -0.5], [-0.5, 1, -0.5], [0.5, 1, -0.5]], [0, 0, -1]],
    [[[0.5, 0, 0.5], [0.5, 0, -0.5], [0.5, 1, -0.5], [0.5, 1, 0.5]], [1, 0, 0]],
    [[[-0.5, 0, -0.5], [-0.5, 0, 0.5], [-0.5, 1, 0.5], [-0.5, 1, -0.5]], [-1, 0, 0]],
  ];
  if (top) q.push([[[-0.5, 1, 0.5], [0.5, 1, 0.5], [0.5, 1, -0.5], [-0.5, 1, -0.5]], [0, 1, 0]]);
  for (const [pts, n] of q) s.poly(pts, n, role);
}

/** Gabled roof: two slopes with eaves and verge overhangs (when `over`), two gable triangles. */
function gableRoof(s: ShellBuilder, over: number, roofRole: number = ROLE.ROOF, gableRole: number = ROLE.GABLE): void {
  s.poly([[0.5, 0, 0.5], [0.5, 0, -0.5], [0.5, 1, 0]], [1, 0, 0], gableRole);
  s.poly([[-0.5, 0, -0.5], [-0.5, 0, 0.5], [-0.5, 1, 0]], [-1, 0, 0], gableRole);
  for (const sz of [1, -1]) {
    const pts: [number, number, number][] = sz > 0
      ? [[-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, 1, 0], [-0.5, 1, 0]]
      : [[0.5, 0, -0.5], [-0.5, 0, -0.5], [-0.5, 1, 0], [0.5, 1, 0]];
    const offs = pts.map((p) => [Math.sign(p[0]) * over, 0, p[1] === 0 ? sz * over : 0] as const);
    s.poly(pts, [0, 0.5, sz], roofRole, offs);
  }
}

/**
 * A hipped roof from rings (y in rise units, inset in min(w, d) units, z inset in depth units):
 * between consecutive rings, a trapezoid on each long side and on each end.
 */
function hippedRoof(s: ShellBuilder, rings: readonly { y: number; ix: number; iz: number; role: number; over: number }[]): void {
  for (let k = 0; k + 1 < rings.length; k++) {
    const a = rings[k];
    const b = rings[k + 1];
    const run = b.iz - a.iz;
    const rise = b.y - a.y;
    const o = (r: typeof a, sx: number, sz: number): V3 => [sx * r.over, -r.ix * sx, sz * r.over];
    for (const sz of [1, -1]) {
      const za = sz * (0.5 - a.iz);
      const zb = sz * (0.5 - b.iz);
      const pts: V3[] = [[-0.5, a.y, za], [0.5, a.y, za], [0.5, b.y, zb], [-0.5, b.y, zb]];
      const offs: V3[] = [o(a, -1, sz), o(a, 1, sz), o(b, 1, 0), o(b, -1, 0)];
      if (sz < 0) {
        pts.reverse();
        offs.reverse();
      }
      s.poly(pts, [0, run, sz * rise], b.role === ROLE.ROOF && a.role === ROLE.ROOF_LOW ? ROLE.ROOF_LOW : a.role, offs);
    }
    for (const sx of [1, -1]) {
      const pts: V3[] = [[sx * 0.5, a.y, sx * 0.5 - sx * a.iz], [sx * 0.5, a.y, -sx * 0.5 + sx * a.iz], [sx * 0.5, b.y, -sx * (0.5 - b.iz)], [sx * 0.5, b.y, sx * (0.5 - b.iz)]];
      const offs: V3[] = [o(a, sx, sx), o(a, sx, -sx), o(b, sx, 0), o(b, sx, 0)];
      s.poly(b.iz >= 0.5 - 1e-6 ? [pts[0], pts[1], pts[2]] : pts, [sx * rise, run, 0], a.role, b.iz >= 0.5 - 1e-6 ? [offs[0], offs[1], offs[2]] : offs);
    }
  }
}

/** Town shell (house, block, tower, barn) with every roof form; `detail` adds chimneys and overhangs. */
export function townShell(detail: boolean): THREE.BufferGeometry {
  const s = new ShellBuilder();
  const over = detail ? 1 : 0;
  s.current = FORM.all;
  walls(s, ROLE.WALL);
  s.current = FORM.gable;
  gableRoof(s, over);
  s.current = FORM.hip;
  // Hip: from the eaves (overhang) to a ridge inset min(w, d) / 2 from each end.
  hippedRoof(s, [{ y: 0, ix: 0, iz: 0, role: ROLE.ROOF, over }, { y: 1, ix: 0.5, iz: 0.5, role: ROLE.ROOF, over: 0 }]);
  s.current = FORM.mansard;
  hippedRoof(s, [
    { y: 0, ix: 0, iz: 0, role: ROLE.ROOF_LOW, over: over * 0.4 },
    { y: MANSARD.brk, ix: MANSARD.inset, iz: MANSARD.inset, role: ROLE.ROOF, over: 0 },
    { y: 1, ix: 0.5, iz: 0.5, role: ROLE.ROOF, over: 0 },
  ]);
  s.current = FORM.flat;
  walls(s, ROLE.PARAPET, 1, true);
  s.poly([[-0.5, 0, 0.5], [0.5, 0, 0.5], [0.5, 0, -0.5], [-0.5, 0, -0.5]], [0, 1, 0], ROLE.FLAT);
  if (detail) {
    s.current = FORM.gable | FORM.hip | FORM.mansard;
    box(s, ROLE.CHIM_A);
    box(s, ROLE.CHIM_B);
  }
  return s.build();
}

/** Church shell: nave walls, roof and gables east of the tower; the tower; its spire. */
export function churchShell(): THREE.BufferGeometry {
  const s = new ShellBuilder();
  walls(s, ROLE.NAVE);
  gableRoof(s, 1, ROLE.NAVE_ROOF, ROLE.NAVE_GABLE);
  box(s, ROLE.TOWER, false);
  const apex: V3 = [0, 1, 0];
  for (const [a, b, n] of [[[-0.5, 0, 0.5], [0.5, 0, 0.5], [0, 0.3, 1]], [[0.5, 0, -0.5], [-0.5, 0, -0.5], [0, 0.3, -1]], [[0.5, 0, 0.5], [0.5, 0, -0.5], [1, 0.3, 0]], [[-0.5, 0, -0.5], [-0.5, 0, 0.5], [-1, 0.3, 0]]] as [V3, V3, V3][]) {
    s.poly([a, b, apex], n, ROLE.SPIRE);
  }
  return s.build();
}

/** Octagonal prism of unit radius, y 0..1 (factory chimney). */
function stack(s: ShellBuilder): void {
  for (let i = 0; i < 8; i++) {
    const a0 = (i / 8) * Math.PI * 2;
    const a1 = ((i + 1) / 8) * Math.PI * 2;
    const am = (a0 + a1) / 2;
    s.poly([[Math.cos(a0), 0, -Math.sin(a0)], [Math.cos(a1), 0, -Math.sin(a1)], [Math.cos(a1), 1, -Math.sin(a1)], [Math.cos(a0), 1, -Math.sin(a0)]], [Math.cos(am), 0, -Math.sin(am)], ROLE.STACK);
  }
}

/** Factory shell: walls, SHELL_TEETH north-light teeth rising along +x, the chimney. */
export function factoryShell(): THREE.BufferGeometry {
  const s = new ShellBuilder();
  walls(s, ROLE.WALL);
  for (let i = 0; i < SHELL_TEETH; i++) {
    const x0 = i / SHELL_TEETH - 0.5;
    const x1 = (i + 1) / SHELL_TEETH - 0.5;
    // Unit-space slope rises 1 over 1 / SHELL_TEETH: normal (-SHELL_TEETH, 1, 0) before scaling.
    s.poly([[x0, 0, -0.5], [x0, 0, 0.5], [x1, 1, 0.5], [x1, 1, -0.5]], [-SHELL_TEETH, 1, 0], ROLE.SAW_ROOF);
    s.poly([[x1, 0, 0.5], [x1, 0, -0.5], [x1, 1, -0.5], [x1, 1, 0.5]], [1, 0, 0], ROLE.SAW_GLASS);
    s.poly([[x0, 0, 0.5], [x1, 0, 0.5], [x1, 1, 0.5]], [0, 0, 1], ROLE.SAW_END);
    s.poly([[x1, 0, -0.5], [x0, 0, -0.5], [x1, 1, -0.5]], [0, 0, -1], ROLE.SAW_END);
  }
  stack(s);
  return s.build();
}

/** Ruin shell: jagged wall stubs (outer and inner faces), a rubble mound, a standing chimney. */
export function ruinShell(): THREE.BufferGeometry {
  const s = new ShellBuilder();
  walls(s, ROLE.RUIN, 7, true);
  const n = 5;
  const h = (i: number, j: number): number => {
    const x = (i / n) * 2 - 1;
    const z = (j / n) * 2 - 1;
    const d = Math.min(1, Math.max(Math.abs(x), Math.abs(z)) * 0.7 + Math.hypot(x, z) * 0.4);
    return i === 0 || j === 0 || i === n || j === n ? 0 : 1 - d ** 1.6;
  };
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const p = (a: number, b: number): [number, number, number] => [a / n - 0.5, h(a, b), b / n - 0.5];
      s.poly([p(i, j + 1), p(i + 1, j + 1), p(i + 1, j), p(i, j)], [0, 1, 0], ROLE.RUBBLE);
    }
  }
  stack(s);
  return s.build();
}
