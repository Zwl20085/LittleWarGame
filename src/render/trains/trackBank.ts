/**
 * The earth bank under a raised track bed (5.0 stage 4): from the ballast foot to a toe on the
 * ground, one smooth grassed slope. Each side of a row is BANK.cols columns whose height above the
 * ground falls as (1 - t)^BANK.curve (steepest under the ballast, running out flat at the toe) and
 * whose toe sits BANK.sinkM under the terrain, so the bank follows the ground wherever it rises or
 * falls (no floating or buried edge). Normals come from the neighbouring columns (smooth shading,
 * no facets); `lift` (height above the ground) lets the shader dissolve the toe into the field.
 * Pure: positions from the row's frame and a ground function.
 */

export const BANK = {
  /** Columns from the ballast foot (0) to the toe (cols). */
  cols: 4,
  /** Run per metre of drop at the widest; the least width beyond the foot. */
  run: 1.9,
  minM: 0.6,
  /** Profile exponent: lift = drop * (1 - t)^curve. */
  curve: 1.6,
  /** Toe under the ground (m). */
  sinkM: 0.08,
  /** Steepest rise / run across the bank (tests). */
  maxSlope: 0.9,
  /** Width at a span end (pull 0): none, the bank closes onto the ballast foot behind the abutment. */
  endShare: 0,
} as const;

export interface BankFrame {
  /** Row centre, distance along the line, lateral unit (left), along unit. */
  readonly x: number;
  readonly z: number;
  readonly s: number;
  readonly lx: number;
  readonly lz: number;
  readonly dx: number;
  readonly dz: number;
}

export interface BankColumn {
  readonly p: readonly number[];
  readonly n: readonly number[];
  readonly u: number;
  readonly lift: number;
  /** 0 at the ballast foot .. 1 at the toe. */
  readonly t: number;
}

/**
 * One side (`side` +1 right, -1 left) of a row: columns from the ballast foot `foot` (shared with
 * the ballast, at half width `halfFoot`) outward to the toe. `pull` 0..1 narrows it toward a span end.
 */
export function bankSide(f: BankFrame, side: number, halfFoot: number, foot: readonly number[], ground: (x: number, z: number) => number, pull: number): BankColumn[] {
  const gx = f.x + f.lx * side * halfFoot;
  const gz = f.z + f.lz * side * halfFoot;
  const drop = Math.max(0, foot[1] - ground(gx, gz));
  // A slightly irregular toe line (never steeper than the plain profile).
  const wob = 1 + 0.08 * (1 + Math.sin(f.s * 0.37 + side)) + 0.05 * (1 + Math.sin(f.s * 1.13 + 2 * side));
  const width = (BANK.minM + drop * BANK.run) * wob * (BANK.endShare + (1 - BANK.endShare) * Math.max(0, Math.min(1, pull)));
  const pts: number[][] = [];
  const us: number[] = [];
  const lifts: number[] = [];
  for (let j = 0; j <= BANK.cols; j++) {
    const t = j / BANK.cols;
    const u = side * (halfFoot + width * t);
    const x = f.x + f.lx * u;
    const z = f.z + f.lz * u;
    const g = ground(x, z);
    const y = j === 0 ? foot[1] : g + drop * Math.pow(1 - t, BANK.curve) - BANK.sinkM * t;
    pts.push([x, y, z]);
    us.push(u);
    lifts.push(y - g);
  }
  // Texture across the bank in metres of surface from the ballast foot (as the bed's u), so a
  // steep, narrow face near a span end is not stretched into vertical streaks.
  let run = halfFoot;
  for (let j = 0; j <= BANK.cols; j++) {
    if (j > 0) run += Math.hypot(pts[j][0] - pts[j - 1][0], pts[j][1] - pts[j - 1][1], pts[j][2] - pts[j - 1][2]);
    us[j] = side * run;
  }
  return pts.map((p, j) => {
    const a = pts[Math.max(0, j - 1)];
    const b = pts[Math.min(BANK.cols, j + 1)];
    // Across tangent x along tangent, turned to face up.
    const tx = b[0] - a[0];
    const ty = b[1] - a[1];
    const tz = b[2] - a[2];
    let nx = ty * f.dz - tz * 0;
    let ny = tz * f.dx - tx * f.dz;
    let nz = tx * 0 - ty * f.dx;
    const L = Math.hypot(nx, ny, nz) || 1;
    const sgn = ny < 0 ? -1 : 1;
    nx = (nx / L) * sgn;
    ny = (ny / L) * sgn;
    nz = (nz / L) * sgn;
    return { p, n: [nx, ny, nz], u: us[j], lift: lifts[j], t: j / BANK.cols };
  });
}
