import { aliveMembers } from '../../sim/formulas';
import type { Unit } from '../../sim/types';
import { SC, SOL_STRIDE, SS, SX, SZ } from '../soldierMotion';
import { SOLDIER_SCALE } from '../unitModels';
import type { PoseInput } from './animClips';
import type { UnitView } from './unitView';
import type { ViewHost } from './viewHost';

/**
 * The commander's staff group on the authored art (5.0 Phase 4 stages 5-6): a command post prop
 * (map table, radio, field telephone, pennant; asset `staff_post`) facing where the commander
 * looks, and four figures from the soldier family round it: the commander leaning on the map
 * table and a staff officer pointing along it (officer kit: no rifle, holster, binoculars, the
 * map in hand), a runner with his rifle slung (recon kit), a radio operator in a headset
 * kneeling at the set (crew kit + headset). No rifle at the ready in the group at rest. Losses
 * come off the end of the list; a group at rest keeps its instance slots.
 */

/** Figure posts in the prop's frame (soldier model m: forward, left), facing (rad), posture, kits. */
const POSTS: readonly (readonly [number, number, number, PoseInput['posture'], readonly string[]])[] = [
  [-0.95, 0.05, 0, 'lean', ['officer']],
  [0.05, 0.95, Math.PI / 2, 'point', ['officer']],
  [1.0, -0.35, Math.PI - 0.3, 'slung', ['recon']],
  [-1.35, -0.45, Math.PI / 2, 'serve', ['crew', 'radio']],
];
/** Kit of the same role on an asset without the staff kits. */
const FALLBACK: Readonly<Record<string, string>> = { officer: 'leader', radio: '' };

/** Kit bits of staff figure k (an older asset falls back to the leader / crew / rifleman kits). */
export function staffVariant(variants: Readonly<Record<string, number>>, k: number): number {
  let bits = 0;
  for (const kit of POSTS[Math.min(k, POSTS.length - 1)][4]) {
    const alt = FALLBACK[kit];
    bits |= variants[kit] ?? (alt ? variants[alt] ?? 0 : 0);
  }
  return bits || (variants.rifle ?? 1);
}

/** What staff figure k does at rest. */
export function staffPosture(k: number): PoseInput['posture'] {
  return POSTS[Math.min(k, POSTS.length - 1)][3];
}

/** Figure k's world place and facing for a post at (x, z) facing `yaw`; out = [x, z, facing]. */
export function staffPlace(x: number, z: number, yaw: number, k: number, out: Float64Array): Float64Array {
  const [f, l, face] = POSTS[k];
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  out[0] = x + (c * f + s * l) * SOLDIER_SCALE;
  out[1] = z + (s * f - c * l) * SOLDIER_SCALE;
  out[2] = yaw + face;
  return out;
}

const _p = new Float64Array(3);
const ART = 'commander';

/** Draw the staff group on the art; false when the art has no command post (4.x path). */
export function drawStaff(h: ViewHost, v: UnitView, u: Unit, dt: number, draw: boolean): boolean {
  const art = h.art;
  const post = art?.tankFor(ART);
  const sol = art?.soldierFor(ART);
  if (!art || !post || !sol) return false;
  const alive = Math.min(POSTS.length, aliveMembers(u.def, u.hp, u.def.maxHp));
  while (v.members > alive && v.members > 0) {
    v.members--;
    staffPlace(v.x, v.z, v.turretYaw, Math.min(v.members, POSTS.length - 1), _p);
    art.killSoldier(sol, v.id, v.members, _p[0], h.ground(_p[0], _p[1]), _p[1], _p[2], SOLDIER_SCALE, v.color, staffVariant(sol.variants, v.members), u.vseed + v.members * 13);
  }
  v.drawn = draw && h.showSoldiers;
  if (!draw) return true;
  art.drawTank(post, v.id, v.x, v.y, v.z, v.turretYaw, 0, 0, SOLDIER_SCALE, 0, 0, v.color, dt);
  if (!h.showSoldiers) return true;
  const n = Math.min(v.members, POSTS.length);
  art.squadLodOf(sol, v, POSTS.length);
  const key = v.turretYaw * 64 + n * 4096;
  if (art.reuseGroup(sol, v.id, n, key)) return true;
  const start = art.groupStartOf(sol, v, POSTS.length);
  for (let k = 0; k < n; k++) {
    staffPlace(v.x, v.z, v.turretYaw, k, _p);
    const gy = h.ground(_p[0], _p[1]);
    // Where each figure stands, for the casualties left when the whole group is overrun.
    if ((k + 1) * SOL_STRIDE <= v.sol.length) {
      const o = k * SOL_STRIDE;
      v.sol[o + SX] = _p[0]; v.sol[o + SZ] = _p[1]; v.sol[o + SC] = Math.cos(_p[2]); v.sol[o + SS] = Math.sin(_p[2]);
    }
    art.drawGroupMember(sol, v.id, POSTS.length, k, _p[0], gy, _p[1], Math.cos(_p[2]), Math.sin(_p[2]), POSTS[k][3], 0, staffVariant(sol.variants, k), v.color, SOLDIER_SCALE, u.vseed);
  }
  art.freezeGroup(sol, v.id, n, key, start);
  return true;
}
