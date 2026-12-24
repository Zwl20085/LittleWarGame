import { dist, type V2 } from './vec';

/**
 * 6.0 P1 THE NECK (docs/AI_DESIGN.md section 7: one corridor model for both sides).
 *
 * A penetration (an arm of an operation, an enemy's wedge in our line) is fed through the CORRIDOR behind it: the
 * strip from its BASE (where it left its own line) to its HEAD (its lead). The corridor is as wide, at each station
 * along it, as the nearest opposing troops on its two WALLS let it be. Its NECK is its narrowest station. Both sides
 * read this ONE function:
 *   the attacker (sectorAxis.ts)   posts a shoulder on each wall that has closed to less than half the table width;
 *                                  an arm whose neck cannot be kept open stops and consolidates: its depth is limited
 *                                  by what its shoulders cost;
 *   the defender (defence.ts)      aims the counter-stroke at the neck, not at the middle of the pocket's base.
 * Pure geometry on plain points (no world, no cache): `walls` are the positions of the troops that press on the
 * corridor (the enemy of the side that penetrates), as the asking side knows them.
 *
 * This is the seam for stage D (docs/SUPPLY_DESIGN.md): when the supply trace exists, "open" will mean "a truck gets
 * through under the denial field"; until then it means "no opposing troops within the table width".
 */
export const NECK = {
  /** Stations along the corridor are this far apart (m); a wall troop counts for the stations within this of it along the axis. */
  stepM: 60,
  bandM: 40,
  /** A wall farther out than this does not press on the corridor (m): the widest a corridor is counted. */
  openM: 400,
  /** THE TABLE WIDTH: a corridor narrower than this at its neck is in danger (m). A wall nearer than half of it wants a shoulder. */
  minWidthM: 240,
  /** A corridor shorter than this has no neck worth a shoulder (m). */
  minDepthM: 150,
  /** A shoulder post is this many units, stands this far out from the axis on its wall (m). */
  shoulderUnits: 3,
  shoulderOutM: 110,
} as const;

export interface NeckStation {
  /** Metres from the base along the axis; the point on the axis. */
  readonly alongM: number;
  readonly at: V2;
  /** Distance of the nearest wall troop on the left and on the right of the axis (looking base -> head), at most NECK.openM each. */
  readonly leftM: number;
  readonly rightM: number;
}

export interface Neck {
  readonly depthM: number;
  /** Unit vector base -> head and its left normal. */
  readonly dir: V2;
  readonly left: V2;
  readonly stations: readonly NeckStation[];
  /** The narrowest station (of equals: the one nearest the base, where a cut frees the most), null for a corridor too short to have one. */
  readonly neck: NeckStation | null;
  /** Its width (m; 2 x openM when nothing presses). */
  readonly widthM: number;
}

/** The corridor base -> head against the troops at `walls`. */
export function neckOf(base: V2, head: V2, walls: readonly V2[]): Neck {
  const depthM = dist(base, head);
  const dir = depthM > 1 ? { x: (head.x - base.x) / depthM, z: (head.z - base.z) / depthM } : { x: 1, z: 0 };
  const left = { x: -dir.z, z: dir.x };
  const stations: NeckStation[] = [];
  if (depthM < NECK.minDepthM) return { depthM, dir, left, stations, neck: null, widthM: NECK.openM * 2 };
  const n = Math.max(1, Math.round(depthM / NECK.stepM));
  const along = walls.map((p) => (p.x - base.x) * dir.x + (p.z - base.z) * dir.z);
  const side = walls.map((p) => (p.x - base.x) * left.x + (p.z - base.z) * left.z);
  let neck: NeckStation | null = null;
  // (the first and the last station are the base and the head themselves: the line and the fight, not the corridor)
  for (let k = 1; k < n; k++) {
    const a = (depthM * k) / n;
    let l: number = NECK.openM;
    let r: number = NECK.openM;
    for (let i = 0; i < walls.length; i++) {
      if (Math.abs(along[i] - a) > NECK.bandM) continue;
      if (side[i] >= 0) l = Math.min(l, side[i]);
      else r = Math.min(r, -side[i]);
    }
    const st: NeckStation = { alongM: a, at: { x: base.x + dir.x * a, z: base.z + dir.z * a }, leftM: l, rightM: r };
    stations.push(st);
    if (!neck || l + r < neck.leftM + neck.rightM - 1e-6) neck = st;
  }
  return { depthM, dir, left, stations, neck, widthM: neck ? neck.leftM + neck.rightM : NECK.openM * 2 };
}

export interface ShoulderWant {
  /** Where the post stands (out on the wall, beside the pressed station nearest the base) and the way it faces (outward). */
  readonly at: V2;
  readonly facing: number;
  readonly side: 'left' | 'right';
  /** How near the wall has come there (m). */
  readonly wallM: number;
}

/**
 * The shoulders a corridor wants: one on each wall that has come nearer than half the table width anywhere along it,
 * at the pressed station nearest the base (the root is what a cut aims for).
 */
export function shouldersWanted(c: Neck): ShoulderWant[] {
  const out: ShoulderWant[] = [];
  for (const side of ['left', 'right'] as const) {
    const st = c.stations.find((s) => (side === 'left' ? s.leftM : s.rightM) < NECK.minWidthM / 2);
    if (!st) continue;
    const k = side === 'left' ? 1 : -1;
    out.push({
      at: { x: st.at.x + c.left.x * k * NECK.shoulderOutM, z: st.at.z + c.left.z * k * NECK.shoulderOutM },
      facing: Math.atan2(c.left.z * k, c.left.x * k), side, wallM: side === 'left' ? st.leftM : st.rightM,
    });
  }
  return out;
}

/** How deep a corridor may go with `units` to spare for its shoulders: all the way, or to the station before the first it cannot cover. */
export function depthAffordable(c: Neck, units: number): number {
  const posts = Math.floor(units / NECK.shoulderUnits);
  if (shouldersWanted(c).length <= posts) return c.depthM;
  const pressed = c.stations.filter((s) => Math.min(s.leftM, s.rightM) < NECK.minWidthM / 2);
  // (with fewer posts than pressed walls it holds short of the pressed station its posts do not reach)
  return pressed.length > 0 ? Math.max(0, pressed[Math.min(posts, pressed.length - 1)].alongM - NECK.stepM) : c.depthM;
}
