import * as THREE from 'three';
import { CONTESTED, type FrontlineField } from '../sim/frontline';
import type { World } from '../sim/world';
import { FrontLines } from './frontLines';
import { FieldDiff } from './overlay/fieldDiff';
import { paintFieldCells, uploadRect } from './overlay/fieldUpload';

/** What the painter draws into: the terrain's territory overlay canvas and its texture. */
export interface FrontOverlayTarget {
  readonly overlayCanvas: HTMLCanvasElement;
  readonly overlayTex: THREE.CanvasTexture;
}

/**
 * The control field on the ground (moved from renderer.ts): a soft translucent fill per owner (the
 * 10 m grid drawn small, then upscaled with blur, no blocky cells) plus crisp ink contact lines
 * (FrontLines). Repaints and uploads only the tiles whose cells changed owner.
 */
export class FrontPainter {
  readonly lines = new FrontLines();
  /** Owner-field change detection (overlay/fieldDiff.ts). */
  readonly diff = new FieldDiff();
  /** Territory overlay uploads so far: rect uploads, bytes sent, full-texture fallbacks (instrumentation). */
  readonly uploads = { rects: 0, bytes: 0, full: 0 };
  private version = -1;
  private readonly fieldCanvas = document.createElement('canvas');
  private fieldImage: ImageData | null = null;
  private colors: THREE.Color[] | null = null;
  private cleared = false;
  private readonly uploadScratch = { buf: new Uint8Array(0) };

  constructor(private readonly gl: THREE.WebGLRenderer, private readonly target: FrontOverlayTarget, private readonly world: World) {}

  /** The next paint redraws whatever the field's version. */
  forceRepaint(): void {
    this.version = -1;
  }

  paint(field: FrontlineField, show: boolean): void {
    if (field.version === this.version) return;
    this.version = field.version;
    const cv = this.target.overlayCanvas;
    const g = cv.getContext('2d')!;
    if (!show) {
      if (this.cleared) return;
      this.cleared = true;
      g.clearRect(0, 0, cv.width, cv.height);
      this.target.overlayTex.needsUpdate = true;
      this.lines.clear();
      this.diff.reset();
      return;
    }
    this.cleared = false;
    const nx = field.nx;
    const nz = field.nz;
    // 5.0: a new field version often changes no cell. Repaint (and upload) only when cells
    // changed owner, and only the tiles around them (overlay/fieldDiff.ts).
    if (!this.diff.diff(field.owner, nx, nz)) return;
    const w = this.world;
    const cols = (this.colors ??= w.factions.map((f) => new THREE.Color(f.color)));
    // One pixel per field cell straight into the overlay texture (the terrain shader softens it).
    const direct = cv.width === nx && cv.height === nz;
    if (!direct && this.fieldCanvas.width !== nx) { this.fieldCanvas.width = nx; this.fieldCanvas.height = nz; }
    const target = direct ? g : this.fieldCanvas.getContext('2d')!;
    if (!this.fieldImage || this.fieldImage.width !== nx || this.fieldImage.height !== nz) this.fieldImage = target.createImageData(nx, nz);
    const img = this.fieldImage;
    // The changed cells as tile rectangles (overlay/fieldDiff.ts): repaint and upload only those.
    const rects = this.diff.dirtyRects();
    for (const r of rects) {
      paintFieldCells(img.data, field.owner, nx, r, cols, CONTESTED);
      target.putImageData(img, 0, 0, r.i0, r.j0, r.i1 - r.i0 + 1, r.j1 - r.j0 + 1);
    }
    if (!direct) {
      g.clearRect(0, 0, cv.width, cv.height);
      g.drawImage(this.fieldCanvas, 0, 0, cv.width, cv.height);
    }
    this.upload(rects, img.data, nx, nz, direct);
    this.lines.rebuild(field, cols, (x, z) => w.terrain.heightAt(x, z), w.terrain.def.towns);
  }

  /**
   * Sub-rect uploads (overlay/fieldUpload.ts); a full upload from the canvas when the texture is
   * not on the GPU yet or out of date (first frame, context restore), or the canvas was rescaled.
   */
  private upload(rects: ReturnType<FieldDiff['dirtyRects']>, data: Uint8ClampedArray, nx: number, nz: number, direct: boolean): void {
    let sent = direct ? 0 : -1;
    for (const r of rects) {
      if (sent < 0) break;
      const b = uploadRect(this.gl, this.target.overlayTex, data, nx, nz, r, this.uploadScratch);
      sent = b < 0 ? -1 : sent + b;
    }
    if (sent < 0) this.target.overlayTex.needsUpdate = true;
    this.uploads.rects += rects.length;
    this.uploads.bytes += sent < 0 ? nx * nz * 4 : sent;
    if (sent < 0) this.uploads.full++;
  }
}
