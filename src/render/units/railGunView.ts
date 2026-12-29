import * as THREE from 'three';
import type { Unit } from '../../sim/types';
import { railGunModel } from '../railGunModels';
import { RAIL_TOP_M } from '../trains/trackGeometry';
import { setupAmount } from './kits';
import type { UnitView } from './unitView';
import type { ViewHost } from './viewHost';

/** Where the drawn track is at (x, z), sidings too (railField.ts; the sim's lines are not smoothed). Null: no track near. */
export type TrackUnder = (x: number, z: number) => { x: number; y: number; z: number } | null;

const _b = new THREE.Matrix4();
const _t = new THREE.Matrix4();
const _r = new THREE.Matrix4();
const _e = new THREE.Euler(0, 0, 0, 'YZX');
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const ONE = new THREE.Vector3(1, 1, 1);

/** A railway gun: its carriage on the drawn track, both bogies, whatever it does; the mounting turned and the barrel raised as it is laid. */
export function drawRailGun(h: ViewHost, v: UnitView, u: Unit, track: TrackUnder | null): void {
  const m = railGunModel(u.def.id);
  const set = setupAmount(u.setup, u.setupTimer, u.def.setupSeconds, u.def.packSeconds);
  const c = Math.cos(v.heading);
  const s = Math.sin(v.heading);
  const end = (k: number): { x: number; y: number; z: number } => {
    const x = v.x + c * m.baseM * k;
    const z = v.z + s * m.baseM * k;
    return track?.(x, z) ?? { x, y: h.ground(x, z), z };
  };
  const a = end(-1);
  const b = end(1);
  const heading = Math.atan2(b.z - a.z, b.x - a.x);
  const pitch = Math.atan2(b.y - a.y, Math.hypot(b.x - a.x, b.z - a.z));
  _q.setFromEuler(_e.set(0, -heading, pitch));
  _b.compose(_p.set((a.x + b.x) / 2, (a.y + b.y) / 2 + RAIL_TOP_M, (a.z + b.z) / 2), _q, ONE);
  h.batch(`rail:${u.def.id}`).push(_b, v.color);
  v.turretRel = heading - v.turretYaw;
  railGunParts(v, _b, Math.max(0, (set - 0.2) / 0.8), _r, _t);
  h.batch(`railMount:${u.def.id}`).push(_r, v.color);
  h.batch(`railBarrel:${u.def.id}`).push(_t, v.color);
}

/** Where the mounting and the barrel (`up`: share of its firing angle) are on a carriage at `body`. */
export function railGunParts(v: UnitView, body: THREE.Matrix4, up: number, mount: THREE.Matrix4, barrel: THREE.Matrix4): void {
  const m = railGunModel(v.unitType);
  _q.setFromEuler(_e.set(0, v.turretRel, 0));
  mount.compose(_p.set(0, 0, 0), _q, ONE).premultiply(body);
  const el = m.low + (m.raised - m.low) * up;
  const back = m.recoilM * v.recoil * v.recoil;
  _q.setFromEuler(_e.set(0, 0, el));
  barrel.compose(_p.set(m.pivot[0] - Math.cos(el) * back, m.pivot[1] - Math.sin(el) * back, 0), _q, ONE).premultiply(mount);
}
