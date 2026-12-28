import * as THREE from 'three';
import type { V2 } from '../sim/vec';
import { hex6, InkBuffer, inkMesh, inkUniforms, swapGeometry, type InkView } from './overlay/inkStroke';
import type { CounterMask } from './overlay/counterMask';
import { drawOrder } from './overlay/orderInk';

/**
 * The preview of a directive's place while the player picks it (staff-map ink in screen pixels: render/overlay/orderInk.ts
 * draws the shapes, render/overlay/inkStroke.ts the strokes): four red-orange arrowheads closing in on the main effort of an
 * offensive, an ivory line with ticks on the enemy side before a threatened place. The standing orders are drawn elsewhere
 * (render/drawnInk.ts, render/opArrows.ts).
 */

/** How a directive reads (ui/hqPanel.ts DIRECTIVES). */
export type OrderKind = 'auto' | 'attack' | 'defend' | 'fallBack';

export const ORDER_COLOR: Record<OrderKind, string> = {
  auto: '#d8cfb8', attack: '#e0662e', defend: '#f1e6c8', fallBack: '#8fb4d8',
};

const LIFT = 3.5;
/** Depth pull toward the camera (NDC units, depthBias.ts): rides over trees and roofs. */
const BIAS = 0.008;

export interface OrderPreview {
  readonly kind: OrderKind;
  readonly at: V2;
  readonly home: V2;
  readonly color: string;
}

export class OrderLines {
  readonly group = new THREE.Group();
  private readonly preview: THREE.Mesh;
  private readonly view: InkView = { ppm: 1, rimK: 1 };
  private readonly buf: InkBuffer;
  private sig = '';

  constructor(heightAt: (x: number, z: number) => number) {
    this.preview = inkMesh(inkUniforms(0.8, BIAS), this.view, 6);
    this.buf = new InkBuffer(heightAt, LIFT);
    this.preview.visible = false;
    this.group.add(this.preview);
  }

  /** Unit-counter screen mask (render/overlay/counterMask.ts): the ink fades where counters sit. */
  setCounterMask(mask: CounterMask | null): void {
    this.view.mask = mask;
  }

  /** Per frame: the zoom (pixel widths). */
  sync(ppm: number): void {
    this.view.ppm = ppm;
  }

  /** The place being picked (null clears). Rebuilt only when the rounded input changes. */
  setPreview(p: OrderPreview | null): void {
    this.preview.visible = p !== null;
    if (!p) return;
    const sig = `${p.kind}|${Math.round(p.at.x)},${Math.round(p.at.z)}|${p.color}`;
    if (sig === this.sig) return;
    this.sig = sig;
    this.buf.reset();
    drawOrder(this.buf, p.kind, p.at, p.home, ORDER_COLOR[p.kind], hex6(p.color));
    swapGeometry(this.preview, this.buf);
  }

  dispose(): void {
    this.preview.geometry.dispose();
    (this.preview.material as THREE.Material).dispose();
    this.group.removeFromParent();
  }
}
