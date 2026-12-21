/**
 * The start screen's live background: a real all-AI match on a fixed, picturesque generated map,
 * warmed up in the simulation worker and framed by the scenic director. It renders at half rate
 * while a panel covers the menu, stops while the window is hidden, and never starts on the low
 * quality tier (the pre-rendered still stays instead).
 */
import type { GameData } from '../../data/types';
import { Game } from '../../game';
import type { MatchConfig } from '../../sim/types';
import { fmtTime } from '../dom';
import { prefersReducedMotion, settings } from '../settings';
import { GOLDEN_HOUR_PHASE } from '../../render/sunLight';
import { SCENIC, ScenicDirector } from './scenic';

/**
 * Background match and warm-up budget (tunable). Two sides on the smallest generated map: the
 * scene build holds the main thread, and a 2-side map builds in about half the time of a 4-side
 * one. Seed 256: two rivers, six river towns, four rail bridges.
 */
export const ATTRACT = {
  seed: 256,
  factions: 2,
  mapSize: 'medium' as const,
  /** Game seconds to fast-forward before the scene is revealed (columns are on the roads by then). */
  warmupSeconds: 120,
  /** Worker budget per warm-up slice (ms) and the wall-clock cap before revealing anyway. */
  sliceMs: 1200,
  maxWarmMs: 15000,
  /** While covered by a panel, draw one frame in this many. */
  coveredDivisor: 2,
} as const;

export interface AttractHooks {
  readonly onProgress: (fraction: number) => void;
  readonly onLive: () => void;
}

/** Whether this run should build the live scene at all (else the still is the background). */
export function liveBackgroundEnabled(): boolean {
  return settings().quality !== 'low' && typeof Worker !== 'undefined';
}

export class AttractScene {
  private game: Game | null = null;
  private director: ScenicDirector | null = null;
  private timer = 0;
  private disposed = false;
  private covered = false;
  private frameNo = 0;
  private live = false;
  private readonly onVis = (): void => this.applyRunState();

  constructor(private readonly host: HTMLElement, private readonly dip: HTMLElement, data: GameData, private readonly hooks: AttractHooks) {
    const cfg: MatchConfig = { mapId: 'generated', mapSize: ATTRACT.mapSize, factions: ATTRACT.factions, infoMode: 'open', seed: ATTRACT.seed, difficulty: 'normal', playerSlot: 0, spectate: true };
    const built = performance.now();
    try {
      this.game = new Game(host, data, cfg, { again: () => undefined, menu: () => undefined }, { attract: true });
      // User-timing entries (DevTools / perf probes): how long the build held the main thread.
      performance.measure('lwg.menu.sceneBuild', { start: built });
    } catch (err: unknown) {
      // The start screen keeps its still backdrop; log for diagnosis.
      console.error('Start-screen scene failed to start', err);
      return;
    }
    const game = this.game;
    game.ctx.paused = true;
    game.renderSuspended = true;
    document.addEventListener('visibilitychange', this.onVis);
    this.timer = window.setTimeout(() => void this.warm(performance.now()), 30);
  }

  /** A panel covers most of the menu: keep the scene alive at a lower draw rate. */
  setCovered(on: boolean): void {
    this.covered = on;
    this.applyRunState();
  }

  get isLive(): boolean {
    return this.live;
  }

  clock(): string {
    const w = this.game?.match.world;
    return w ? fmtTime(w.time) : '--:--';
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    document.removeEventListener('visibilitychange', this.onVis);
    this.director?.dispose();
    this.game?.dispose();
    this.game = null;
    this.host.remove();
  }

  private async warm(began: number): Promise<void> {
    const game = this.game;
    if (this.disposed || !game) return;
    await game.fastForward(10, ATTRACT.sliceMs);
    if (this.disposed) return;
    const w = game.match.world;
    this.hooks.onProgress(Math.min(1, w.time / ATTRACT.warmupSeconds));
    if (w.time < ATTRACT.warmupSeconds && !w.result && performance.now() - began < ATTRACT.maxWarmMs) {
      this.timer = window.setTimeout(() => void this.warm(began), 0);
      return;
    }
    performance.measure('lwg.menu.sceneWarm', { start: began });
    this.reveal(game);
  }

  private reveal(game: Game): void {
    // A diorama, not a map: no rings, labels, counters or ink; golden-hour light; low cinematic pitch.
    game.renderer.setDiorama(true);
    game.renderer.day.hold = GOLDEN_HOUR_PHASE;
    game.renderer.rig.minElevation = SCENIC.elevationDeg;
    const director = new ScenicDirector(game.match.world, game.renderer, this.dip, prefersReducedMotion());
    this.director = director;
    director.start();
    game.onFrame = (dt) => this.onFrame(game, director, dt);
    this.live = true;
    this.applyRunState();
    this.hooks.onLive();
  }

  private onFrame(game: Game, director: ScenicDirector, dt: number): void {
    director.update(dt);
    this.frameNo++;
    if (this.covered && !document.hidden) game.renderSuspended = this.frameNo % ATTRACT.coveredDivisor !== 0;
  }

  private applyRunState(): void {
    const game = this.game;
    if (!game || !this.live) return;
    const hidden = document.hidden;
    game.ctx.paused = hidden;
    game.renderSuspended = hidden;
  }
}
