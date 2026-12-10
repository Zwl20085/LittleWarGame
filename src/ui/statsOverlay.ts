import * as THREE from 'three';
import type { GameRenderer } from '../render/renderer';

/** What the overlay reads besides the renderer. */
export interface StatsSource {
  readonly renderer: GameRenderer;
  /** Live units, simulation tick and ticks per game second. */
  world(): { readonly units: number; readonly tick: number; readonly tickHz: number };
  /** Requested speed (0 when paused). */
  speed(): number;
}

/** Refresh period of the read-out (s): about four times a second. */
const WINDOW_S = 0.25;

interface Acc {
  frames: number;
  frameSum: number;
  frameMax: number;
  cpuSum: number;
  cpuN: number;
  calls: number;
  tris: number;
  gpuSum: number;
  gpuN: number;
}

const emptyAcc = (): Acc => ({ frames: 0, frameSum: 0, frameMax: 0, cpuSum: 0, cpuN: 0, calls: 0, tris: 0, gpuSum: 0, gpuN: 0 });

type TimerExt = { readonly TIME_ELAPSED_EXT: number; readonly GPU_DISJOINT_EXT: number };

/**
 * 5.0 developer stats overlay (F3 or `?stats`): fps, frame time (avg / worst over the window),
 * `renderer.frame` CPU ms, draw calls and triangles per whole frame (every render() pass summed,
 * shadow map and tilt-shift included), GPU frame ms (EXT_disjoint_timer_query_webgl2 when
 * exposed), live units, pixels per metre, quality tier, achieved simulation speed and the camera
 * projection. Off = nothing measured and three.js `info` left on auto-reset (zero cost).
 */
export class StatsOverlay {
  readonly el: HTMLDivElement;
  private on = false;
  private acc = emptyAcc();
  private lastFrameAt = 0;
  private windowAt = 0;
  private tick0 = 0;
  private cpuT0 = 0;
  private gl: WebGL2RenderingContext | null = null;
  private timer: TimerExt | null = null;
  private query: WebGLQuery | null = null;
  private readonly pending: WebGLQuery[] = [];

  constructor(parent: HTMLElement, private readonly src: StatsSource) {
    this.el = document.createElement('div');
    this.el.className = 'stats-overlay';
    Object.assign(this.el.style, {
      position: 'absolute', left: '8px', top: '64px', zIndex: '50', pointerEvents: 'none', display: 'none',
      font: '11px/1.35 ui-monospace, Consolas, monospace', whiteSpace: 'pre', color: '#f1ead8',
      background: 'rgba(20, 18, 14, 0.78)', padding: '6px 8px', borderRadius: '3px',
    });
    parent.append(this.el);
  }

  get active(): boolean {
    return this.on;
  }

  toggle(): void {
    this.setOn(!this.on);
  }

  setOn(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    const r = this.src.renderer.renderer;
    this.el.style.display = on ? '' : 'none';
    if (on) {
      const gl = r.getContext();
      this.gl = gl instanceof WebGL2RenderingContext ? gl : null;
      this.timer = (this.gl?.getExtension('EXT_disjoint_timer_query_webgl2') as TimerExt | null) ?? null;
      r.info.autoReset = false;
      this.acc = emptyAcc();
      this.lastFrameAt = 0;
      this.windowAt = performance.now();
      this.tick0 = this.src.world().tick;
      this.el.textContent = '…';
    } else {
      r.info.autoReset = true;
      r.info.reset();
      this.dropQueries();
    }
  }

  /** Call right before `renderer.frame` (no-op when off). */
  begin(): void {
    if (!this.on) return;
    const now = performance.now();
    if (this.lastFrameAt > 0) {
      const ms = now - this.lastFrameAt;
      this.acc.frames++;
      this.acc.frameSum += ms;
      this.acc.frameMax = Math.max(this.acc.frameMax, ms);
    }
    this.lastFrameAt = now;
    this.src.renderer.renderer.info.reset();
    const gl = this.gl;
    if (gl && this.timer) {
      this.pollGpu();
      this.query = gl.createQuery();
      if (this.query) gl.beginQuery(this.timer.TIME_ELAPSED_EXT, this.query);
    }
    this.cpuT0 = performance.now();
  }

  /** Call right after `renderer.frame` (or in its place when rendering was skipped). */
  end(rendered: boolean): void {
    if (!this.on) return;
    const now = performance.now();
    const a = this.acc;
    if (rendered) {
      a.cpuSum += now - this.cpuT0;
      a.cpuN++;
      const info = this.src.renderer.renderer.info.render;
      a.calls += info.calls;
      a.tris += info.triangles;
    }
    if (this.gl && this.timer && this.query) {
      this.gl.endQuery(this.timer.TIME_ELAPSED_EXT);
      this.pending.push(this.query);
      this.query = null;
    }
    if (now - this.windowAt >= WINDOW_S * 1000) this.publish(now);
  }

  private pollGpu(): void {
    const gl = this.gl;
    const ext = this.timer;
    if (!gl || !ext) return;
    while (this.pending.length > 0 && gl.getQueryParameter(this.pending[0], gl.QUERY_RESULT_AVAILABLE)) {
      const q = this.pending.shift()!;
      if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) {
        this.acc.gpuSum += gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
        this.acc.gpuN++;
      }
      gl.deleteQuery(q);
    }
  }

  private dropQueries(): void {
    const gl = this.gl;
    if (gl) for (const q of this.pending) gl.deleteQuery(q);
    this.pending.length = 0;
    this.query = null;
  }

  private publish(now: number): void {
    const a = this.acc;
    const secs = (now - this.windowAt) / 1000;
    const r = this.src.renderer;
    const w = this.src.world();
    const rig = r.rig;
    const n = Math.max(1, a.cpuN);
    const f1 = (v: number): string => v.toFixed(1);
    const f2 = (v: number): string => v.toFixed(2);
    const simSpeed = (w.tick - this.tick0) / w.tickHz / Math.max(1e-3, secs);
    const cam = rig.camera;
    const proj = cam instanceof THREE.PerspectiveCamera
      ? `persp fov ${f1(cam.fov)}° near ${cam.near.toFixed(0)} far ${cam.far.toFixed(0)}`
      : 'ortho';
    this.el.textContent = [
      `fps      ${f1(a.frames / Math.max(1e-3, secs))}`,
      `frame    ${f2(a.frames ? a.frameSum / a.frames : 0)} avg  ${f1(a.frameMax)} worst ms`,
      `cpu      ${f2(a.cpuSum / n)} ms renderer.frame`,
      `gpu      ${this.timer ? (a.gpuN ? `${f2(a.gpuSum / a.gpuN)} ms` : '…') : 'n/a'}`,
      `calls    ${(a.calls / n).toFixed(0)}`,
      `tris     ${(a.tris / n / 1000).toFixed(0)} k`,
      `units    ${w.units}`,
      `ppm      ${f2(r.pixelsPerMetre())}  zoom ${f2(rig.zoom)}  elev ${rig.elevationDeg.toFixed(0)}°`,
      `quality  tier ${r.qualityLevel}`,
      `sim      ${f2(simSpeed)}x of ${this.src.speed()}x`,
      `camera   ${proj}`,
    ].join('\n');
    this.acc = emptyAcc();
    this.windowAt = now;
    this.tick0 = w.tick;
  }

  dispose(): void {
    if (this.on) this.setOn(false);
    this.el.remove();
  }
}
