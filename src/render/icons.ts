import * as THREE from 'three';
import { UNIT_CARDS } from './unitCards';

const cache = new Map<string, THREE.Texture>();
const canvasCache = new Map<string, HTMLCanvasElement>();

/** NATO-flavoured unit counter icon on a faction-coloured plate. `ghost` = remembered-only (hollow). */
export function unitIcon(unitType: string, color: string, roman: string, ghost = false): THREE.Texture {
  const key = `${unitType}|${color}|${ghost}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const t = new THREE.CanvasTexture(unitIconCanvas(unitType, color, roman, ghost));
  t.colorSpace = THREE.SRGBColorSpace;
  cache.set(key, t);
  return t;
}

/** A pre-scaled icon inside the shared atlas canvas. */
export interface AtlasSlot {
  readonly canvas: HTMLCanvasElement;
  readonly sx: number;
  readonly sy: number;
  readonly w: number;
  readonly h: number;
}

const ATLAS = 2048;
const atlasSlots = new Map<string, AtlasSlot>();
let atlas: HTMLCanvasElement | null = null;
let cursorX = 0;
let cursorY = 0;
let rowH = 0;

/**
 * Counter artwork pre-scaled to a device-pixel size and packed into one atlas canvas, so the
 * overlay draws thousands of counters as unscaled blits from a single source (batches well).
 */
export function unitIconSlot(unitType: string, color: string, roman: string, w: number, h: number, ghost = false): AtlasSlot {
  const key = `${unitType}|${color}|${roman}|${ghost}|${w}x${h}`;
  const hit = atlasSlots.get(key);
  if (hit) return hit;
  if (!atlas || cursorY + h + 1 > ATLAS) {
    // (Re)start a fresh atlas page when full; old slots keep their own canvas reference.
    atlas = document.createElement('canvas');
    atlas.width = ATLAS;
    atlas.height = ATLAS;
    cursorX = 0;
    cursorY = 0;
    rowH = 0;
  }
  if (cursorX + w + 1 > ATLAS) {
    cursorX = 0;
    cursorY += rowH + 1;
    rowH = 0;
  }
  const g = atlas.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(unitIconCanvas(unitType, color, roman, ghost), cursorX, cursorY, w, h);
  const slot = { canvas: atlas, sx: cursorX, sy: cursorY, w, h };
  atlasSlots.set(key, slot);
  cursorX += w + 1;
  rowH = Math.max(rowH, h);
  return slot;
}

/** Counter artwork as a 96×64 canvas (drawn into the 2D overlay). */
export function unitIconCanvas(unitType: string, color: string, roman: string, ghost = false): HTMLCanvasElement {
  const key = `${unitType}|${color}|${roman}|${ghost}`;
  const hit = canvasCache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = 96;
  c.height = 64;
  const g = c.getContext('2d')!;
  g.lineWidth = 4;
  g.strokeStyle = ghost ? color : '#1f231e';
  g.fillStyle = ghost ? 'rgba(233,223,200,0.15)' : color;
  roundRect(g, 6, 8, 84, 50, 6);
  g.fill();
  g.stroke();
  g.strokeStyle = ghost ? color : '#f4ecd9';
  g.fillStyle = ghost ? color : '#f4ecd9';
  if (unitType === 'bunker') g.fillRect(30, 24, 36, 18);
  const sign = UNIT_CARDS[unitType]?.sign;
  if (sign) {
    // (the sign's box of 36 x 24 onto the plate)
    const k = 2.2;
    g.save();
    g.translate(48, 33);
    g.scale(k, k);
    g.translate(-18, -12);
    g.lineWidth = 3.5 / k;
    if (sign.line) g.stroke(new Path2D(sign.line));
    if (sign.solid) g.fill(new Path2D(sign.solid));
    g.restore();
  }
  g.font = 'bold 15px "Oswald", sans-serif';
  g.fillStyle = ghost ? color : '#1f231e';
  g.textAlign = 'right';
  g.fillText(roman, 90, 7 + 4);
  canvasCache.set(key, c);
  return c;
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}
