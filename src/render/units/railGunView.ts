import * as THREE from 'three';
import type { Unit } from '../../sim/types';
import { railGunModel } from '../railGunModels';
import { RAIL_TOP_M } from '../trains/trackGeometry';
import { setupAmount } from './kits';
import type { UnitView } from './unitView';
import type { ViewHost } from './viewHost';

/** Where the drawn track is at (x, z) (railField.ts; the sim's lines are not smoothed). Null: no track near. */
export type TrackUnder = (x: number, z: number) => { x: number; y: number; z: number } | null;

const _b = new THREE.Matrix4();
const _t = new THREE.Matrix4();
const _e = new THREE.Euler(0, 0, 0, 'YZX');
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const ONE = new THREE.Vector3(1, 1, 1);

/** A railway gun: on the drawn track while it travels (both bogies on it), on its own piece of siding when it stands to fire. */
export function drawRailGun(h: ViewHost, v: UnitView, u: Unit, track: TrackUnder | null): void {
  const m = railGunModel(u.def.id);
  const set = setupAmount(u.setup, u.setupTimer, u.def.setupSeconds, u.def.packSeconds);
  const c = Math.cos(v.heading);
  const s = Math.sin(v.heading);
  const end = (k: number): { x: number; y: number; z: number } => {
    const x = v.x + c * m.baseM * k;
    const z = v.z + s * m.baseM * k;
    const on = set < 1 ? track?.(x, z) ?? null : null;
    const y = h.ground(x, z);
    // (while it is run onto its spur it goes over from the one to the other)
    return on ? { x: on.x + (x - on.x) * set, y: on.y + (y - on.y) * set, z: on.z + (z - on.z) * set } : { x, y, z };
  };
  const a = end(-1);
  const b = end(1);
  const heading = Math.atan2(b.z - a.z, b.x - a.x);
  const pitch = Math.atan2(b.y - a.y, Math.hypot(b.x - a.x, b.z - a.z));
  _q.setFromEuler(_e.set(0, -heading, pitch));
  _b.compose(_p.set((a.x + b.x) / 2, (a.y + b.y) / 2 + RAIL_TOP_M, (a.z + b.z) / 2), _q, ONE);
  h.batch(`rail:${u.def.id}`).push(_b, v.color);
  if (set > 0.15) h.batch(`railSiding:${u.def.id}`).push(_b, v.color);
  const up = m.low + (m.raised - m.low) * Math.max(0, (set - 0.4) / 0.6);
  const back = m.recoilM * v.recoil * v.recoil;
  _q.setFromEuler(_e.set(0, 0, up));
  _t.compose(_p.set(m.pivot[0] - Math.cos(up) * back, m.pivot[1] - Math.sin(up) * back, 0), _q, ONE);
  h.batch(`railBarrel:${u.def.id}`).push(_t.premultiply(_b), v.color);
}
