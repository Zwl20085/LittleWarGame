/**
 * Tank Desant deck spots from the hull mesh itself (units stage 12): where up to RIDERS men kneel
 * on a tank's rear engine deck, in the asset's model space (x forward, y up, z right). The deck is
 * the hull part (aPart 0, upgrade parts excluded) behind the turret's rear edge (aPart 1); each
 * spot stands on the highest point of the hull's top surface under his footprint. Leader just
 * behind the turret, the rest in two pairs further back.
 */

export const RIDERS = 5;
/** Clearance behind the turret's rear edge and in from the hull's rear and sides (m, model). */
const TURRET_GAP = 0.2;
const REAR_GAP = 0.25;

/**
 * Spots for a hull mesh: positions (xyz per vertex), triangle indices (null: non-indexed), part ids,
 * optional upgrade masks. Returns RIDERS x (x, y, z) in model units, or null if the mesh has no deck
 * behind a turret.
 */
export function deckSpots(pos: ArrayLike<number>, index: ArrayLike<number> | null, part: ArrayLike<number>, upg: ArrayLike<number> | null): Float32Array | null {
  const n = part.length;
  let turretRear = Infinity;
  let hullRear = Infinity;
  let halfW = 0;
  for (let v = 0; v < n; v++) {
    const x = pos[v * 3];
    if (part[v] === 1) turretRear = Math.min(turretRear, x);
    if (part[v] === 0 && !(upg && upg[v] > 0.5)) {
      hullRear = Math.min(hullRear, x);
      halfW = Math.max(halfW, Math.abs(pos[v * 3 + 2]));
    }
  }
  if (!Number.isFinite(turretRear) || !Number.isFinite(hullRear)) return null;
  const front = turretRear - TURRET_GAP;
  const back = hullRear + REAR_GAP;
  if (front <= back) return null;
  const mid = (front + back) / 2;
  const side = Math.max(0.2, (halfW - REAR_GAP) * 0.5);
  const xz: [number, number][] = [[front, 0], [mid, -side], [mid, side], [back, -side], [back, side]];
  const out = new Float32Array(RIDERS * 3);
  for (let k = 0; k < RIDERS; k++) {
    const [x, z] = xz[k];
    // He kneels on the highest point of the deck under him (grilles and hatches do not poke through).
    let y = -Infinity;
    for (const [ex, ez] of KNEEL) y = Math.max(y, hullTop(pos, index, part, upg, x + ex, z + ez));
    if (!Number.isFinite(y)) return null;
    out[k * 3] = x;
    out[k * 3 + 1] = y;
    out[k * 3 + 2] = z;
  }
  return out;
}

/** The footprint of a kneeling man (offsets in m, model): centre and four points 0.15 m out. */
export const KNEEL: readonly (readonly [number, number])[] = [[0, 0], [0.15, 0], [-0.15, 0], [0, 0.15], [0, -0.15]];

/** The hull's half extents (model units): [|x| max, |z| max] over the hull part, upgrade parts excluded. */
export function hullHalfExtents(pos: ArrayLike<number>, part: ArrayLike<number>, upg: ArrayLike<number> | null): [number, number] {
  let l = 0;
  let w = 0;
  for (let v = 0; v < part.length; v++) {
    if (part[v] !== 0 || (upg && upg[v] > 0.5)) continue;
    l = Math.max(l, Math.abs(pos[v * 3]));
    w = Math.max(w, Math.abs(pos[v * 3 + 2]));
  }
  return [l, w];
}

/** Height of the hull's top surface over (x, z): the highest hull triangle under the point (model y; -Infinity: none). */
export function hullTop(pos: ArrayLike<number>, index: ArrayLike<number> | null, part: ArrayLike<number>, upg: ArrayLike<number> | null, x: number, z: number): number {
  const tris = index ? index.length / 3 : part.length / 3;
  let top = -Infinity;
  for (let t = 0; t < tris; t++) {
    const a = index ? index[t * 3] : t * 3;
    const b = index ? index[t * 3 + 1] : t * 3 + 1;
    const c = index ? index[t * 3 + 2] : t * 3 + 2;
    if (part[a] !== 0 || part[b] !== 0 || part[c] !== 0) continue;
    if (upg && (upg[a] > 0.5 || upg[b] > 0.5 || upg[c] > 0.5)) continue;
    const ax = pos[a * 3]; const az = pos[a * 3 + 2];
    const bx = pos[b * 3]; const bz = pos[b * 3 + 2];
    const cx = pos[c * 3]; const cz = pos[c * 3 + 2];
    const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(d) < 1e-12) continue;
    const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / d;
    const w = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / d;
    if (u < 0 || w < 0 || u + w > 1) continue;
    const y = u * pos[a * 3 + 1] + w * pos[b * 3 + 1] + (1 - u - w) * pos[c * 3 + 1];
    if (y > top) top = y;
  }
  return top;
}
