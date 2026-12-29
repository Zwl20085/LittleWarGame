import * as THREE from 'three';
import type { MapFeature } from '../../sim/mapdef';
import { wonderSandM, type WonderLook } from '../../sim/wonder';
import { blackHole } from './blackHole';
import { dragon } from './dragon';
import { Mason } from './mason';
import { gate, hall } from './monoliths';
import { obelisk } from './obelisk';
import { brokenRing, RING_HEART } from './ring';
import { temple } from './temple';
import { wonderMaterial } from './wonderMaterial';

/**
 * The wonder of a generated map (sim/wonder.ts says which, where, and how big its massive parts are). One mesh built in code at
 * load, one material: one draw and one shadow draw at any zoom. The ring has a second, unlit one: the light in its middle.
 */
const MODELS: Readonly<Record<WonderLook, { readonly make: (k: Mason) => void; readonly dirt: string; readonly dirtM: number; readonly bare: number; readonly glow: string }>> = {
  dragon: { make: dragon, dirt: '#b39f74', dirtM: 9, bare: 0.95, glow: '#000000' },
  ring: { make: brokenRing, dirt: '#6d634f', dirtM: 12, bare: 0.6, glow: '#ff9a4a' },
  temple: { make: temple, dirt: '#77734f', dirtM: 11, bare: 0.5, glow: '#000000' },
  gate: { make: gate, dirt: '#8d8064', dirtM: 16, bare: 0.75, glow: '#ffc06a' },
  hall: { make: hall, dirt: '#8d8064', dirtM: 13, bare: 0.75, glow: '#ffc06a' },
  obelisk: { make: obelisk, dirt: '#85796a', dirtM: 10, bare: 0.7, glow: '#ffb765' },
};

/** The bare earth it stands in: its colour, and how much of the grass it takes (0..1). */
export function wonderGround(look: WonderLook): { readonly c: THREE.Color; readonly share: number } {
  return { c: new THREE.Color(MODELS[look].dirt), share: MODELS[look].bare };
}

/** The wonder, or null: this map has none. `heightAt`: the drawn ground. */
export function buildWonder(f: MapFeature | undefined, heightAt: (x: number, z: number) => number, winter: boolean): THREE.Group | null {
  if (!f?.wonder) return null;
  const { look, turn } = f.wonder;
  const { make, dirt, dirtM, glow } = MODELS[look];
  const [cs, sn] = [Math.cos(turn), Math.sin(turn)];
  const at = (u: number, v: number): number => heightAt(f.pos.x + u * cs - v * sn, f.pos.z + u * sn + v * cs);
  const groundM = at(0, 0) - (look === 'dragon' ? wonderSandM(0, 0) : 0);
  const k = new Mason(Math.round(f.pos.x * 31 + f.pos.z * 17), winter, (u, v) => at(u, v) - groundM, new THREE.Color(dirt), dirtM);
  make(k);
  const mesh = new THREE.Mesh(k.geometry(), wonderMaterial(new THREE.Color(glow)));
  mesh.name = 'wonder';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  const group = new THREE.Group();
  group.add(mesh);
  if (look === 'ring') group.add(blackHole(new THREE.Vector3(...RING_HEART), groundM));
  group.position.set(f.pos.x, groundM, f.pos.z);
  group.rotation.y = -turn;
  group.updateMatrixWorld(true);
  return group;
}
