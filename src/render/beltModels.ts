import * as THREE from 'three';
import { GeoBuilder, trs } from './instancing';
import { registerStructureKind, type StructureKindDef } from './structureKinds';

/**
 * 5.2 works built into a trench line (sim/beltWorks.ts), drawn instanced by StructureViews: `mg_nest`
 * (sandbags and logs), `gun_casemate` (earth-banked concrete box, gun in a wide embrasure), `mg_cupola`
 * (concrete drum under a steel dome) and `gun_fort` (stepped concrete, heavy gun). Generic period forms.
 * Local frame as in worksModels.ts: +x toward the enemy; `body` at unit height, the rest absolute metres.
 */
const BOX = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
const CYL = new THREE.CylinderGeometry(1, 1, 1, 12).toNonIndexed();
const DOME = new THREE.SphereGeometry(1, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2).toNonIndexed();

const C = {
  sand: new THREE.Color('#8f7f5e'), log: new THREE.Color('#5c4c38'), logDark: new THREE.Color('#463a2b'), earth: new THREE.Color('#6d5d43'),
  concrete: new THREE.Color('#97938a'), concreteDark: new THREE.Color('#77736a'), slit: new THREE.Color('#15140f'), steel: new THREE.Color('#4a4d49'),
};

const box = (b: GeoBuilder, w: number, h: number, d: number, x: number, y: number, z: number, c: THREE.Color, ry = 0): void => {
  b.add(BOX, trs(x, y, z, 0, ry, 0, w, h, d), c);
};
/** Barrel along +x from x0, `len` long. */
const barrel = (b: GeoBuilder, r: number, len: number, x0: number, y: number, c: THREE.Color): void => {
  b.add(CYL, trs(x0 + len / 2, y, 0, 0, 0, -Math.PI / 2, r, len, r), c);
};

function wreck(fx: number, fz: number, c: THREE.Color): THREE.BufferGeometry {
  const b = new GeoBuilder();
  box(b, fx * 0.8, 0.35, fz * 0.8, 0, 0.17, 0, C.slit);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2;
    box(b, fx * 0.32, 0.5 + (i % 3) * 0.3, fz * 0.16, Math.cos(a) * fx * 0.36, 0.3, Math.sin(a) * fz * 0.36, i % 2 ? c : C.earth, a * 1.7);
  }
  return b.build();
}

function nest(): StructureKindDef {
  const body = new GeoBuilder();
  const roof = new GeoBuilder();
  const skirt = new GeoBuilder();
  for (let i = 0; i < 9; i++) {
    const a = -2 + (i / 8) * 4;
    if (i === 4) box(body, 0.7, 0.5, 1.3, 1.9, 0.25, 0, C.sand);
    else box(body, 0.8, 1, 1.25, Math.cos(a) * 1.9, 0.5, Math.sin(a) * 1.9, C.sand, -a);
  }
  box(body, 0.1, 0.4, 1.3, 1.7, 0.72, 0, C.slit);
  for (let i = 0; i < 7; i++) box(roof, 0.5, 0.22, 4.1, -1.6 + i * 0.52, 0.11, 0, i % 2 ? C.log : C.logDark);
  box(roof, 2.6, 0.25, 3, -0.1, 0.32, 0, C.earth);
  barrel(skirt, 0.07, 1.3, 1.6, 0.95, C.steel);
  box(skirt, 5, 0.3, 5.2, 0, 0.05, 0, C.earth);
  return { body: body.build(), roof: roof.build(), skirt: skirt.build(), ruin: wreck(4, 4, C.logDark), height: 1.25, footprint: { x: 4.2, z: 4.2 }, flag: null };
}

function casemate(): StructureKindDef {
  const body = new GeoBuilder();
  const roof = new GeoBuilder();
  const skirt = new GeoBuilder();
  box(body, 4.6, 1, 5.4, -0.2, 0.5, 0, C.concrete);
  for (const s of [-1, 1]) box(body, 1, 0.9, 1.5, 2.4, 0.45, s * 1.9, C.concrete, s * 0.4);
  box(body, 0.1, 0.42, 2.5, 2.13, 0.56, 0, C.slit);
  box(roof, 5.4, 0.45, 6, -0.1, 0.22, 0, C.concreteDark);
  box(roof, 3.4, 0.3, 4.4, -0.7, 0.55, 0, C.earth);
  barrel(skirt, 0.13, 2.9, 1.8, 1.15, C.steel);
  box(skirt, 0.3, 0.9, 1.1, 2.2, 1.15, 0, C.steel);
  for (const s of [-1, 1]) box(skirt, 5.4, 1.1, 1.6, -0.6, 0.4, s * 3.3, C.earth, s * 0.06);
  return { body: body.build(), roof: roof.build(), skirt: skirt.build(), ruin: wreck(5.4, 6, C.concreteDark), height: 1.95, footprint: { x: 5.6, z: 6 }, flag: null };
}

function cupola(): StructureKindDef {
  const body = new GeoBuilder();
  const roof = new GeoBuilder();
  const skirt = new GeoBuilder();
  body.add(CYL, trs(0, 0.5, 0, 0, 0, 0, 2.5, 1, 2.5), C.concrete);
  for (let i = -2; i <= 2; i++) box(body, 0.12, 0.2, 1, Math.cos(i * 0.42) * 2.48, 0.74, Math.sin(i * 0.42) * 2.48, C.slit, -i * 0.42);
  roof.add(CYL, trs(0, 0.17, 0, 0, 0, 0, 2.8, 0.34, 2.8), C.concreteDark);
  roof.add(DOME, trs(0, 0.32, 0, 0, 0, 0, 1.35, 0.8, 1.35), C.steel);
  barrel(skirt, 0.08, 1.3, 2.3, 1.2, C.steel);
  skirt.add(CYL, trs(0, 0.2, 0, 0, 0, 0, 3.7, 0.55, 3.7), C.earth);
  return { body: body.build(), roof: roof.build(), skirt: skirt.build(), ruin: wreck(5, 5, C.concreteDark), height: 1.65, footprint: { x: 5.2, z: 5.2 }, flag: null };
}

function gunFort(): StructureKindDef {
  const body = new GeoBuilder();
  const roof = new GeoBuilder();
  const skirt = new GeoBuilder();
  box(body, 6.4, 1, 7.6, -0.6, 0.5, 0, C.concrete);
  // Embrasure stepped inward, as cast.
  for (const s of [-1, 1]) {
    box(body, 1.1, 0.92, 1.9, 3.1, 0.46, s * 2.8, C.concrete, s * 0.35);
    box(body, 0.6, 0.72, 0.6, 2.8, 0.4, s * 1.6, C.concreteDark);
  }
  box(body, 0.12, 0.4, 2.7, 2.63, 0.52, 0, C.slit);
  box(roof, 7.6, 0.7, 8.6, -0.4, 0.35, 0, C.concreteDark);
  box(roof, 4.6, 0.5, 5.6, -1.1, 0.95, 0, C.concrete);
  roof.add(DOME, trs(-1.6, 1.2, -1.6, 0, 0, 0, 0.8, 0.6, 0.8), C.steel);
  barrel(skirt, 0.18, 3.8, 2.2, 1.45, C.steel);
  box(skirt, 0.4, 1.1, 1.4, 2.8, 1.45, 0, C.steel);
  for (const s of [-1, 1]) box(skirt, 7, 1.3, 1.6, -1, 0.45, s * 4.5, C.earth, s * 0.06);
  return { body: body.build(), roof: roof.build(), skirt: skirt.build(), ruin: wreck(7.6, 8.6, C.concrete), height: 2.6, footprint: { x: 7.6, z: 8.6 }, flag: null };
}

/** Register the built-in works (worksModels.registerWorksModels). */
export function registerBeltModels(): void {
  registerStructureKind('mg_nest', nest());
  registerStructureKind('gun_casemate', casemate());
  registerStructureKind('mg_cupola', cupola());
  registerStructureKind('gun_fort', gunFort());
}
