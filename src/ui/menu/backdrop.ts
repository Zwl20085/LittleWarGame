/**
 * Start-screen backdrop: the pre-rendered still shows at once, the live scene builds behind it
 * and cross-fades in when it is ready. On the low quality tier (or if the scene cannot start)
 * the still stays. Switching quality in the settings panel starts or stops the live scene.
 */
import type { GameData } from '../../data/types';
import { h, setText } from '../dom';
import { onSettingsChange } from '../settings';
import { ATTRACT, AttractScene, liveBackgroundEnabled } from './attract';
import { mt } from './text';

/** Served from public/ (Vite copies it to the build root); relative so file/app protocols work. */
export const STILL_URL = 'assets/menu/title-still.jpg';
/** Matches the CSS cross-fade, after which the still is taken out of compositing. */
const FADE_MS = 1200;
/**
 * Building the scene holds the main thread for several seconds (GameRenderer + the mirror match;
 * ~10 s measured on the reference machine), so it waits until the player has left the mouse and
 * keyboard alone this long: a click on the menu is never swallowed by the build.
 */
const IDLE_BEFORE_BUILD_MS = 2500;
const INPUT_EVENTS = ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const;

export class Backdrop {
  readonly el: HTMLElement;
  /** Dip-to-black layer the scenic director uses between shots. */
  readonly dip: HTMLElement;
  /** Footer caption: live / still / setting-the-table status. */
  readonly caption: HTMLElement;
  private readonly still: HTMLImageElement;
  private scene: AttractScene | null = null;
  private progress = 0;
  private covered = false;
  private fadeTimer = 0;
  private clockTimer = 0;
  private readonly offSettings: () => void;
  private mounted = false;
  private idleReached = false;
  private mountTimer = 0;

  constructor(private readonly data: GameData, private readonly onLiveChange: (live: boolean) => void) {
    this.still = h('img', { class: 'mn-still', src: STILL_URL, alt: '', decoding: 'async', fetchpriority: 'high' });
    this.dip = h('div', { class: 'mn-dip' });
    this.caption = h('span', { class: 'mn-live-k' });
    this.el = h('div', { class: 'mn-backdrop' }, this.still);
    this.offSettings = onSettingsChange(() => { if (this.idleReached) this.sync(); });
    this.clockTimer = window.setInterval(() => this.relabel(), 500);
    this.relabel();
  }

  /**
   * Call once the backdrop is in the document. The live scene is built after the still and the
   * menu have painted (building it blocks the main thread for a few seconds, and the renderer
   * sizes itself from the attached canvas).
   */
  mount(): void {
    if (this.mounted) return;
    this.mounted = true;
    for (const ev of INPUT_EVENTS) window.addEventListener(ev, this.onInput, { passive: true, capture: true });
    this.onInput();
  }

  private readonly onInput = (): void => {
    clearTimeout(this.mountTimer);
    this.mountTimer = window.setTimeout(() => {
      this.stopIdleWatch();
      this.idleReached = true;
      this.sync();
    }, IDLE_BEFORE_BUILD_MS);
  };

  private stopIdleWatch(): void {
    clearTimeout(this.mountTimer);
    for (const ev of INPUT_EVENTS) window.removeEventListener(ev, this.onInput, { capture: true });
  }

  setCovered(on: boolean): void {
    this.covered = on;
    this.scene?.setCovered(on);
  }

  relabel(): void {
    const s = this.scene;
    let text = mt('mn.still');
    if (s?.isLive) text = `${mt('mn.live')} · ${mt('mn.liveMap', { seed: ATTRACT.seed })} · T+${s.clock()}`;
    else if (s) text = mt('mn.deploying', { p: Math.round(this.progress * 100) });
    setText(this.caption, text);
  }

  dispose(): void {
    this.stopIdleWatch();
    clearTimeout(this.fadeTimer);
    clearInterval(this.clockTimer);
    this.offSettings();
    this.stop();
    this.el.remove();
  }

  /** Start or stop the live scene to match the quality setting. */
  private sync(): void {
    const want = liveBackgroundEnabled();
    if (want && !this.scene) this.start();
    else if (!want && this.scene) this.stop();
    this.relabel();
  }

  private start(): void {
    const stage = h('div', { class: 'mn-stage' });
    this.el.append(stage, this.dip);
    this.progress = 0;
    const scene = new AttractScene(stage, this.dip, this.data, {
      onProgress: (f) => { this.progress = f; this.relabel(); },
      onLive: () => this.reveal(),
    });
    scene.setCovered(this.covered);
    this.scene = scene;
  }

  private reveal(): void {
    this.el.classList.add('live');
    this.dip.classList.remove('dip');
    clearTimeout(this.fadeTimer);
    this.fadeTimer = window.setTimeout(() => { this.still.hidden = true; }, FADE_MS);
    this.onLiveChange(true);
    this.relabel();
  }

  private stop(): void {
    clearTimeout(this.fadeTimer);
    this.scene?.dispose();
    this.scene = null;
    this.dip.remove();
    this.still.hidden = false;
    this.el.classList.remove('live');
    this.onLiveChange(false);
  }
}
