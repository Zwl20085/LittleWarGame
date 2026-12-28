/**
 * Map preview for the setup panel: one lazily created worker, the latest request wins (older
 * replies are dropped), a small cache of drawn sheets, and a debounce so typing a seed or
 * clicking through sizes does not queue map builds.
 */
import { h } from '../dom';
import { mt } from './text';
import { workerError } from '../../core/workerError';
import { previewKey, type PreviewReply, type PreviewRequest } from './mapPreviewTypes';

const DEBOUNCE_MS = 260;
const CACHE_MAX = 8;
const SHEET_PX = 220;

export type PreviewSpec = Omit<PreviewRequest, 'id' | 'size'>;

export class MapPreview {
  readonly el: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly caption: HTMLElement;
  private worker: Worker | null = null;
  private failed = false;
  private seq = 0;
  private timer = 0;
  private inflightKey = '';
  /** A request for `inflightKey` is queued or being built in the worker. */
  private awaiting = false;
  private readonly cache = new Map<string, ImageData>();

  constructor() {
    this.canvas = h('canvas', { class: 'mn-preview-c', width: SHEET_PX, height: SHEET_PX, 'aria-hidden': 'true' });
    this.caption = h('div', { class: 'mn-preview-k' });
    this.el = h('figure', { class: 'mn-preview busy' }, this.canvas, this.caption);
  }

  /** Show the map for `spec` (debounced; cached sheets appear at once). */
  show(spec: PreviewSpec): void {
    const req = { ...spec, size: SHEET_PX };
    const key = previewKey(req);
    const hit = this.cache.get(key);
    // The same map is already being drawn (a re-render of the panel): keep waiting for it.
    if (!hit && this.awaiting && key === this.inflightKey) return;
    clearTimeout(this.timer);
    this.seq++; // any reply still in flight is now stale
    this.awaiting = false;
    if (hit) {
      this.paint(hit);
      return;
    }
    this.setState('busy');
    this.timer = window.setTimeout(() => this.request(req, key), DEBOUNCE_MS);
  }

  /** Re-render the caption after a language change. */
  relabel(): void {
    const busy = this.el.classList.contains('busy');
    this.caption.textContent = this.failed ? mt('mn.previewNone') : busy ? mt('mn.previewBusy') : mt('mn.preview');
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = null;
  }

  private request(req: Omit<PreviewRequest, 'id'>, key: string): void {
    const w = this.ensureWorker();
    if (!w) return;
    const id = ++this.seq;
    this.inflightKey = key;
    this.awaiting = true;
    w.postMessage({ ...req, id } satisfies PreviewRequest);
  }

  private ensureWorker(): Worker | null {
    if (this.worker || this.failed) return this.worker;
    try {
      this.worker = new Worker(new URL('./mapPreview.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<PreviewReply>) => this.onReply(e.data);
      this.worker.onerror = (e: ErrorEvent) => {
        console.warn(workerError(e, 'mapPreview.worker'));
        this.fail();
      };
    } catch (err: unknown) {
      console.warn('Map preview unavailable', err);
      this.fail();
    }
    return this.worker;
  }

  private onReply(r: PreviewReply): void {
    if (r.id !== this.seq) return; // a newer request is on its way
    this.awaiting = false;
    if (!r.ok) {
      console.warn('Map preview failed', r.error);
      this.setState('none');
      return;
    }
    const img = new ImageData(new Uint8ClampedArray(r.data), r.w, r.h);
    if (this.cache.size >= CACHE_MAX) this.cache.delete(this.cache.keys().next().value as string);
    this.cache.set(this.inflightKey, img);
    this.paint(img);
  }

  private paint(img: ImageData): void {
    this.canvas.width = img.width;
    this.canvas.height = img.height;
    this.canvas.getContext('2d')?.putImageData(img, 0, 0);
    this.setState('ready');
  }

  private fail(): void {
    this.failed = true;
    this.worker?.terminate();
    this.worker = null;
    this.setState('none');
  }

  private setState(s: 'busy' | 'ready' | 'none'): void {
    this.el.classList.toggle('busy', s === 'busy');
    this.el.classList.toggle('none', s === 'none');
    this.relabel();
  }
}
