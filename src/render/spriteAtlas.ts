/**
 * A shelf-packed sprite atlas for the 2D overlay (Phase 1a): small pre-rendered composites
 * (counter + count badge, label symbol + name) share a few large canvases, so the overlay draws
 * each with one drawImage from one source instead of several canvas calls per item per frame.
 */

export interface AtlasRect {
  readonly canvas: HTMLCanvasElement;
  /** Device-pixel rectangle inside the canvas. */
  readonly sx: number;
  readonly sy: number;
  readonly w: number;
  readonly h: number;
}

/** Side (device px) of one atlas page. */
const PAGE = 1024;
/** Gap (device px) between sprites so bilinear taps never bleed into a neighbour. */
const GAP = 1;

/** Shelf position for the next sprite; pure so it can be tested without a canvas. */
export interface Shelf {
  x: number;
  y: number;
  rowH: number;
}

/**
 * Place a w x h rectangle on a page of side `page` (shelf packing). Returns its corner, or null
 * when the page is full (the caller starts a new page and a fresh shelf). Mutates `s`.
 */
export function shelfPlace(s: Shelf, w: number, h: number, page = PAGE): { x: number; y: number } | null {
  if (w > page || h > page) return null;
  if (s.x + w > page) {
    s.x = 0;
    s.y += s.rowH + GAP;
    s.rowH = 0;
  }
  if (s.y + h > page) return null;
  const at = { x: s.x, y: s.y };
  s.x += w + GAP;
  s.rowH = Math.max(s.rowH, h);
  return at;
}

export class SpriteAtlas {
  private page: HTMLCanvasElement | null = null;
  private shelf: Shelf = { x: 0, y: 0, rowH: 0 };
  private pages = 0;

  /** Pages made so far (a cap lets the owner drop its cache and start over). */
  get pageCount(): number {
    return this.pages;
  }

  /**
   * Reserve a w x h device-pixel rectangle and paint it: `paint` gets a context translated to
   * the rectangle's corner (device pixels; scale it yourself for CSS units).
   */
  add(w: number, h: number, paint: (g: CanvasRenderingContext2D) => void): AtlasRect {
    const W = Math.max(1, Math.ceil(w));
    const H = Math.max(1, Math.ceil(h));
    let at = this.page ? shelfPlace(this.shelf, W, H) : null;
    if (!this.page || !at) {
      this.page = document.createElement('canvas');
      this.page.width = Math.max(PAGE, W);
      this.page.height = Math.max(PAGE, H);
      this.pages++;
      this.shelf = { x: 0, y: 0, rowH: 0 };
      at = shelfPlace(this.shelf, W, H, Math.max(PAGE, W, H)) ?? { x: 0, y: 0 };
    }
    const g = this.page.getContext('2d')!;
    g.save();
    g.beginPath();
    g.rect(at.x, at.y, W, H);
    g.clip();
    g.translate(at.x, at.y);
    paint(g);
    g.restore();
    return { canvas: this.page, sx: at.x, sy: at.y, w: W, h: H };
  }
}
