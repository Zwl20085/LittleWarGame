import * as THREE from 'three';
import { GeoBuilder, trs } from './instancing';
import { registerStructureKind, type StructureKindDef } from './structureKinds';

/**
 * The `strongpoint` of a capital's ring in the structure-kind registry, drawn instanced by StructureViews: a perimeter
 * blockhouse with an observation cupola.
 * Local frame: +x toward the facing, y up, metres; `body` is built at unit height (it rises with
 * construction progress), roof / skirt / ruin at absolute heights.
 */

const BOX = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
const CYL = new THREE.CylinderGeometry(1, 1, 1, 10).toNonIndexed();
const DOME = new THREE.SphereGeometry(1, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).toNonIndexed();

const C = {
  concrete: new THREE.Color('#9d988c'), concreteDark: new THREE.Color('#7f7a6f'), glass: new THREE.Color('#3a4247'),
  earth: new THREE.Color('#6d5d43'), wire: new THREE.Color('#4a4640'), charred: new THREE.Color('#3b3632'), steel: new THREE.Color('#5a5c58'),
};

type B = GeoBuilder;
const box = (b: B, w: number, h: number, d: number, x: number, y: number, z: number, c: THREE.Color, ry = 0): void => {
  b.add(BOX, trs(x, y, z, 0, ry, 0, w, h, d), c);
};
const cyl = (b: B, r: number, h: number, x: number, y: number, z: number, c: THREE.Color, rx = 0): void => {
  b.add(CYL, trs(x, y, z, rx, 0, 0, r, h, r), c);
};

/** Burnt-out remains over a footprint: low wall stubs and heaps. */
function ruinOf(fx: number, fz: number, h: number): THREE.BufferGeometry {
  const b = new GeoBuilder();
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    box(b, fx * 0.3, h * (0.15 + (i % 3) * 0.12), 0.5, Math.cos(a) * fx * 0.35, h * 0.1, Math.sin(a) * fz * 0.35, C.charred, a);
  }
  box(b, fx * 0.7, 0.6, fz * 0.6, 0, 0.3, 0, C.earth);
  return b.build();
}

function strongpoint(): StructureKindDef {
  const body = new GeoBuilder();
  const roof = new GeoBuilder();
  const skirt = new GeoBuilder();
  box(body, 8, 1, 8, 0, 0.5, 0, C.concrete);
  for (const a of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) box(body, 0.16, 0.16, 3.4, Math.cos(a) * 4.05, 0.6, Math.sin(a) * 4.05, C.glass, -a);
  box(roof, 8.6, 0.5, 8.6, 0, 0.25, 0, C.concreteDark);
  cyl(roof, 1.1, 1.2, 0, 1.1, 0, C.concreteDark);
  roof.add(DOME, trs(0, 1.7, 0, 0, 0, 0, 1.1, 0.7, 1.1), C.steel);
  box(skirt, 11, 1.1, 11, 0, 0.2, 0, C.earth);
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    cyl(skirt, 0.05, 1, Math.cos(a) * 7, 0.5, Math.sin(a) * 7, C.wire);
  }
  return { body: body.build(), roof: roof.build(), skirt: skirt.build(), ruin: ruinOf(8, 8, 3), height: 2.8, footprint: { x: 8, z: 8 }, flag: { back: 3, top: 4.4 } };
}

let registered = false;

/** Register the strongpoint of a capital's ring (idempotent). */
export function registerWorksModels(): void {
  if (registered) return;
  registered = true;
  registerStructureKind('strongpoint', strongpoint());
}
