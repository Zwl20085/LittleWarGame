/** The sign of a ship on the map, the minimap and the cards: her side view, drawn into a 48 x 20 box standing on the waterline (y = 17). */
export const SHIP_GLYPH: Readonly<Record<string, string>> = {
  supply_ship: 'M2 10 L8 10 L8 5 L13 5 L13 2 L16 2 L16 5 L17 5 L17 10 L21 10 L21 4 L22.4 4 L22.4 10 L31 10 L31 4 L32.4 4 L32.4 10 L40 10 L46 8 L43 17 L4 17 Z',
  troop_ship: 'M2 9 L7 9 L7 2 L8.4 2 L8.4 9 L12 9 L12 6 L16 6 L16 4 L21 4 L21 1 L25 1 L25 4 L27 4 L27 2 L32 2 L32 6 L35 6 L35 9 L38 9 L38 2 L39.4 2 L39.4 9 L41 9 L47 7 L43 17 L4 17 Z',
  merchant_ship: 'M2 10 L9 10 L9 3 L10.4 3 L10.4 10 L18 10 L18 6 L20 6 L20 2 L23 2 L23 6 L28 6 L28 10 L36 10 L36 3 L37.4 3 L37.4 10 L41 10 L46 8 L43 17 L4 17 Z',
  destroyer: 'M1 11 L6 11 L6 9 L1.5 8.4 L6 8 L10 8 L10 11 L15 11 L16 5 L19 5 L19 11 L22 11 L23 4 L26 4 L26 11 L28 11 L28 6 L30 6 L30 1 L31 1 L31 6 L34 6 L34 10 L36 10 L36 8 L46 7.4 L40.5 9 L40.5 10.4 L47 9.6 L43 17 L3 17 Z',
  submarine: 'M1 12.4 L17 12 L18 7 L20.4 7 L20.4 2.6 L21.6 2.6 L21.6 7 L27 7 L28 12 L31 12 L31 10.6 L37 10.6 L37 12 L44 12.4 L47 14.4 L43 17 L5 17 Z',
  carrier: 'M1 9 L22 9 L22 5 L25 5 L25 1.6 L26.4 1.6 L26.4 5 L31 5 L31 9 L47 9 L46.4 10.8 L43 11.4 L41 17 L5 17 L3 11.4 L1 10.8 Z',
  battleship: 'M1 11 L5 11 L5 9 L0.5 7.4 L5 7.4 L11 7.4 L11 11 L14 11 L14 6 L18 6 L18 8 L20 8 L20 2.4 L24 2.4 L24 8 L26 8 L26 1 L31 1 L31 8 L32 8 L32 5.6 L37 5.6 L42 4 L38 7 L38 10.4 L39.4 10.4 L39.4 8 L44 8 L48 6.6 L44.4 10.2 L47.6 10 L44 17 L3.4 17 Z',
};
export const GLYPH_W = 48;
export const GLYPH_H = 20;

/** An anchor in a 20 x 24 box: the sign of a port. */
const ANCHOR = 'M10 1 A3 3 0 1 1 9.99 1 Z M8.8 7 L8.8 9 L5 9 L5 11.2 L8.8 11.2 L8.8 20 C5.6 19.4 3.8 17.4 3.4 15 L5.4 15.6 L2.4 11 L0.4 16 L1.6 15.4 C2 20 5.6 23 10 23.4 C14.4 23 18 20 18.4 15.4 L19.6 16 L17.6 11 L14.6 15.6 L16.6 15 C16.2 17.4 14.4 19.4 11.2 20 L11.2 11.2 L15 11.2 L15 9 L11.2 9 L11.2 7 Z';
let anchor: Path2D | null = null;
/** An anchor `h` px high standing at (x, y). */
export function drawAnchor(g: CanvasRenderingContext2D, x: number, y: number, h: number, fill: string): void {
  anchor ??= new Path2D(ANCHOR);
  const k = h / 24;
  g.save();
  g.translate(x - 10 * k, y - h);
  g.scale(k, k);
  g.lineJoin = 'round';
  g.lineWidth = 2.4 / k;
  g.strokeStyle = '#1c1a17';
  g.stroke(anchor);
  g.fillStyle = fill;
  g.fill(anchor);
  g.restore();
}

const paths = new Map<string, Path2D>();
/** Draw the sign of `type`, `w` px wide, its waterline centred on (x, y). */
export function drawShipGlyph(g: CanvasRenderingContext2D, type: string, x: number, y: number, w: number, fill: string, edge = '#1c1a17'): void {
  const d = SHIP_GLYPH[type];
  if (!d) return;
  let p = paths.get(type);
  if (!p) paths.set(type, (p = new Path2D(d)));
  const k = w / GLYPH_W;
  g.save();
  g.translate(x - w / 2, y - 17 * k);
  g.scale(k, k);
  g.lineJoin = 'round';
  g.lineWidth = 2.6 / k > 6 ? 6 : 2.6 / k;
  g.strokeStyle = edge;
  g.stroke(p);
  g.fillStyle = fill;
  g.fill(p);
  g.restore();
}
