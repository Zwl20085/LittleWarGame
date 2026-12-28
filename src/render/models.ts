import * as THREE from 'three';
import { GeoBuilder } from './instancing';

// ---------------------------------------------------------------- 2.0 defensive buildings (instanced parts)

/**
 * Part geometries for pillboxes (炮楼), drawn by render/structures.ts through shared InstancedMeshes. Local frame: +x toward the enemy (the building's facing), y up, metres.
 * Parts are vertex-coloured; the per-instance colour multiplies them (damage darkening).
 */
export interface StructureParts {
  /** Pillbox: octagonal concrete drum (unit height, scaled by construction), roof with embrasure band, sandbag skirt. */
  readonly pbBody: THREE.BufferGeometry;
  readonly pbRoof: THREE.BufferGeometry;
  readonly pbSkirt: THREE.BufferGeometry;
  /** Foundation slab with formwork (construction), and a heap of broken concrete (ruin). */
  readonly footing: THREE.BufferGeometry;
  readonly rubble: THREE.BufferGeometry;
  /** Pole and a small swallow-tail pennant; the cloth takes the faction colour (tint 1). */
  readonly pennant: THREE.BufferGeometry;
}

export const PILLBOX_SIZE = { r: 3.2, h: 2.4 } as const;

const STRUCT_COL = {
  concrete: new THREE.Color('#9c9a92'),
  concreteDark: new THREE.Color('#7d7b74'),
  slit: new THREE.Color('#1c1b19'),
  bag: new THREE.Color('#b5a479'),
  timber: new THREE.Color('#6a5842'),
};

function m4(x: number, y: number, z: number, ry = 0, sx = 1, sy = 1, sz = 1, rz = 0): THREE.Matrix4 {
  return new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, rz, 'YXZ')), new THREE.Vector3(sx, sy, sz));
}

function pillboxParts(): Pick<StructureParts, 'pbBody' | 'pbRoof' | 'pbSkirt'> {
  const { r } = PILLBOX_SIZE;
  const drum = new THREE.CylinderGeometry(r * 0.94, r, 1, 8, 1);
  const body = new GeoBuilder().add(drum, m4(0, 0.5, 0, Math.PI / 8), STRUCT_COL.concrete).build();
  const roof = new GeoBuilder();
  // Embrasure band: dark slits all round except the rear, then the overhanging roof slab.
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    if (Math.abs(Math.atan2(Math.sin(a - Math.PI), Math.cos(a - Math.PI))) < Math.PI / 4) continue;
    roof.add(BOX_G, m4(Math.cos(a) * r * 0.9, -0.35, -Math.sin(a) * r * 0.9, a, 0.25, 0.32, 1.3), STRUCT_COL.slit);
  }
  roof.add(new THREE.CylinderGeometry(r * 1.08, r * 1.02, 0.45, 8, 1), m4(0, 0.05, 0, Math.PI / 8), STRUCT_COL.concreteDark);
  roof.add(new THREE.CylinderGeometry(r * 0.55, r * 0.7, 0.3, 8, 1), m4(0, 0.4, 0, Math.PI / 8), STRUCT_COL.concrete);
  const skirt = new GeoBuilder();
  for (let k = 0; k < 14; k++) {
    const a = (k / 14) * Math.PI * 2;
    const rr = r + 0.75;
    skirt.add(BOX_G, m4(Math.cos(a) * rr, 0.3, -Math.sin(a) * rr, a + Math.PI / 2, 1.5, 0.6, 0.8), STRUCT_COL.bag.clone().multiplyScalar(0.9 + (k % 3) * 0.05));
    if (k % 2 === 0) skirt.add(BOX_G, m4(Math.cos(a) * rr, 0.85, -Math.sin(a) * rr, a + Math.PI / 2 + 0.1, 1.4, 0.5, 0.75), STRUCT_COL.bag);
  }
  return { pbBody: body, pbRoof: roof.build(), pbSkirt: skirt.build() };
}

function footingGeo(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  b.add(BOX_G, m4(0, 0.15, 0, 0, 1, 0.3, 1), STRUCT_COL.concreteDark);
  // Formwork boards on two sides.
  for (const s of [-1, 1]) b.add(BOX_G, m4(0, 0.45, s * 0.5, 0, 1, 0.5, 0.04), STRUCT_COL.timber);
  return b.build();
}

function rubbleGeo(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  const chunks: [number, number, number, number, number][] = [[0, 0, 1.6, 0.7, 0.3], [1.2, 0.8, 1.1, 0.5, 1.1], [-1.1, 0.6, 1.3, 0.6, 2.0], [0.4, -1.2, 1.2, 0.45, 0.7], [-0.6, -0.9, 0.9, 0.4, 2.6], [1.6, -0.4, 0.8, 0.35, 1.7]];
  for (const [x, z, s, h, a] of chunks) b.add(BOX_G, m4(x, h / 2, z, a, s, h, s * 0.8), STRUCT_COL.concreteDark);
  return b.build();
}

function pennantGeo(): THREE.BufferGeometry {
  const b = new GeoBuilder();
  b.add(new THREE.CylinderGeometry(0.07, 0.09, 4.2, 6), m4(0, 2.1, 0), new THREE.Color('#4a4236'));
  b.add(BOX_G, m4(-0.75, 3.75, 0, 0, 1.5, 0.75, 0.05), new THREE.Color(0, 0, 0), 1);
  return b.build();
}

const BOX_G = new THREE.BoxGeometry(1, 1, 1);
let structureParts: StructureParts | null = null;

export function getStructureParts(): StructureParts {
  structureParts ??= { ...pillboxParts(), footing: footingGeo(), rubble: rubbleGeo(), pennant: pennantGeo() };
  return structureParts;
}
