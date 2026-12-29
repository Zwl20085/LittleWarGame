import type { PlaneKind } from '../sim/airTable';

/** The sign of an aircraft over the map from afar: seen from above, nose to +x, about the middle of a box 2 wide. */
const PLANE_GLYPH: Readonly<Record<PlaneKind, string>> = {
  recon: 'M0.75 0 L0.6 0.1 L0.32 0.12 L0.32 1 L0.02 1 L0.02 0.12 L-0.62 0.07 L-0.62 0.36 L-0.86 0.36 L-0.86 -0.36 L-0.62 -0.36 L-0.62 -0.07 L0.02 -0.12 L0.02 -1 L0.32 -1 L0.32 -0.12 L0.6 -0.1 Z',
  fighter: 'M1 0 L0.72 0.1 L0.3 0.11 L0.18 0.5 L-0.08 0.86 L-0.2 0.86 L-0.16 0.1 L-0.68 0.06 L-0.78 0.32 L-0.94 0.32 L-0.92 0 L-0.94 -0.32 L-0.78 -0.32 L-0.68 -0.06 L-0.16 -0.1 L-0.2 -0.86 L-0.08 -0.86 L0.18 -0.5 L0.3 -0.11 L0.72 -0.1 Z',
  attack: 'M0.95 0 L0.8 0.13 L0.42 0.16 L0.12 0.95 L-0.16 0.95 L-0.1 0.16 L-0.66 0.08 L-0.74 0.4 L-0.94 0.4 L-0.9 0 L-0.94 -0.4 L-0.74 -0.4 L-0.66 -0.08 L-0.1 -0.16 L-0.16 -0.95 L0.12 -0.95 L0.42 -0.16 L0.8 -0.13 Z',
  bomber: 'M0.92 0 L0.82 0.11 L0.36 0.12 L0.33 0.3 L0.52 0.3 L0.52 0.42 L0.31 0.42 L0.26 0.6 L0.45 0.6 L0.45 0.72 L0.23 0.72 L0.14 1.15 L-0.04 1.15 L-0.1 0.12 L-0.74 0.08 L-0.76 0.46 L-0.98 0.46 L-0.98 -0.46 L-0.76 -0.46 L-0.74 -0.08 L-0.1 -0.12 L-0.04 -1.15 L0.14 -1.15 L0.23 -0.72 L0.45 -0.72 L0.45 -0.6 L0.26 -0.6 L0.31 -0.42 L0.52 -0.42 L0.52 -0.3 L0.33 -0.3 L0.36 -0.12 L0.82 -0.11 Z',
};
const paths = new Map<PlaneKind, Path2D>();

/** Draw the sign of `kind`, `w` px long, about (x, y), its nose toward the screen angle `angle`. */
export function drawPlaneGlyph(g: CanvasRenderingContext2D, kind: PlaneKind, x: number, y: number, w: number, angle: number, fill: string): void {
  let p = paths.get(kind);
  if (!p) paths.set(kind, (p = new Path2D(PLANE_GLYPH[kind])));
  const k = w / 2;
  g.save();
  g.translate(x, y);
  g.rotate(angle);
  g.scale(k, k);
  g.lineJoin = 'round';
  for (const [style, px] of [['#1c1a17', 5], ['#f4ecd9', 2.4]] as const) {
    g.strokeStyle = style;
    g.lineWidth = px / k;
    g.stroke(p);
  }
  g.fillStyle = fill;
  g.fill(p);
  g.restore();
}
