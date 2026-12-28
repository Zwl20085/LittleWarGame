import type { SalvoArm } from './sim/indirectTable';
import type { Command, CommandEnvelope, CommandOutcome } from './sim/commands';
import type { Match } from './sim/sim';
import { applySnapshot, type Snapshot } from './sim/snapshot';
import type { MatchConfig } from './sim/types';
import type { FromWorker, ToWorker } from './core/sim.worker';
import { unpack } from './core/wire';
import { workerError } from './core/workerError';
import type { BarrageForecast } from './sim/fireMission';
import type { FireShape } from './sim/fireTable';

/**
 * Main-thread side of the simulation worker. `match` is a read-only mirror updated from
 * snapshots; rendering and the HUD read it exactly as they read a local simulation.
 */
export class SimHost {
  private readonly worker: Worker;
  /** The staff's thread (core/staff.worker.ts). It answers to the simulation, not to this thread. */
  private readonly staff: Worker;
  private inflight = false;
  ready = false;
  /** performance.now() when the latest snapshot arrived (for interpolation). */
  lastSnapAt = 0;
  lastBatch = 1;
  unranTicks = 0;
  onCommandResult: ((env: CommandEnvelope, out: CommandOutcome) => void) | null = null;
  /** `at`: the game time of it (s), where it is known. */
  onError: ((message: string, at?: number) => void) | null = null;
  /** The worker has failed: nobody waits for it behind the loading screen any longer. */
  failed = false;
  onReadyForMore: (() => void) | null = null;
  private ffResolve: (() => void) | null = null;

  /** `map`: the map of `match` as it was made (makeMap), packed before the match built on it. */
  constructor(readonly match: Match, config: MatchConfig, map: Uint8Array, private readonly observer: number) {
    // The worker plans every route; nothing on this thread reads the mirror's navigation grids, so
    // terrain changes replayed here (fallen / repaired bridges, pontoons, engineer roads) skip the
    // grid refresh (a visible frame hitch on large maps). Caveat: the grids createMatch built for
    // the deployment go stale; code on this thread that wants pathing must rebuild them first.
    match.world.onTerrainChanged = null;
    this.worker = new Worker(new URL('./core/sim.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => this.onMessage(e.data);
    this.worker.onerror = (e) => { this.failed = true; this.onError?.(workerError(e, 'sim.worker')); };
    this.staff = new Worker(new URL('./core/staff.worker.ts', import.meta.url), { type: 'module' });
    this.staff.onerror = (e) => this.post({ t: 'staffFailed', why: workerError(e, 'staff.worker') });
    const line = new MessageChannel();
    this.staff.postMessage(line.port1, [line.port1]);
    this.post({ t: 'init', config, core: new URL('core/sim.wasm', document.baseURI).href, map, staff: line.port2 }, [line.port2]);
  }

  private post(msg: ToWorker, transfer: Transferable[] = []): void {
    this.worker.postMessage(msg, transfer);
  }

  private onMessage(msg: FromWorker): void {
    switch (msg.t) {
      case 'ready':
        this.ready = true;
        this.failed = false; // (an error on the way, such as a lost staff thread, has not stopped it)
        break;
      case 'snap':
        try {
          if (msg.snap) applySnapshot(this.match, unpack(msg.snap) as Snapshot, this.observer);
        } catch (err: unknown) {
          // (the next snapshot is asked for all the same)
          this.onError?.(err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err), this.match.world.time);
        }
        if (msg.still) break; // (a command in a pause: no batch of ticks has ended)
        this.lastSnapAt = performance.now();
        this.lastBatch = Math.max(1, msg.ran);
        if (!msg.ff && msg.req > msg.ran) {
          this.unranTicks += msg.req - msg.ran;
        }
        // A fast-forward resolves on its own reply only: an earlier advance batch (or the
        // initial snapshot) can still be in the queue when the fast-forward is posted, and
        // resolving on it returned while the worker was still busy fast-forwarding.
        if (this.ffResolve && !msg.ff) break;
        this.inflight = false;
        if (this.ffResolve) {
          const r = this.ffResolve;
          this.ffResolve = null;
          r();
        } else {
          this.onReadyForMore?.();
        }
        break;
      case 'forecast': {
        const done = this.forecastDone;
        this.forecastDone = null;
        done?.(msg.forecast);
        break;
      }
      case 'cmdResult':
        this.onCommandResult?.(msg.env, msg.out);
        break;
      case 'staffGone':
        this.staff.terminate();
        break;
      case 'error':
        this.failed = !this.ready; // (once it runs it goes on after an error)
        this.onError?.(msg.message, msg.at);
        break;
    }
  }

  get busy(): boolean {
    return this.inflight || !this.ready;
  }

  /** `now`: the game is paused, the answer comes at once and not with the next tick. */
  issue(actor: number, cmd: Command, now = false): void {
    this.post({ t: 'cmd', actor, cmd, now });
  }

  private forecastDone: ((f: BarrageForecast) => void) | null = null;
  /**
   * What a barrage would do, asked of the simulation: the mirror's front and supply maps are those of the start, so its own
   * answer promised a post where the order was then refused. False while the last question is open.
   */
  forecast(actor: number, shape: FireShape, arm: SalvoArm | null, done: (f: BarrageForecast) => void): boolean {
    if (!this.ready || this.forecastDone) return false;
    this.forecastDone = done;
    this.post({ t: 'forecast', actor, shape, arm });
    return true;
  }

  /** Ask the worker for `ticks` more ticks; ignored while a batch is still in flight. */
  advance(ticks: number, speed = 1): boolean {
    if (this.busy || ticks <= 0) return false;
    this.inflight = true;
    this.post({ t: 'advance', ticks, speed });
    return true;
  }

  /** Fast-forward up to `seconds` of game time within `budgetMs` of worker time. */
  fastForward(seconds: number, budgetMs = 1500): Promise<void> {
    return this.sendFastForward({ t: 'ff', seconds, budgetMs });
  }

  /** Debug: fast-forward to the absolute `tick` (no-op if already past) within `budgetMs` of worker time. */
  fastForwardTo(tick: number, budgetMs = 1500): Promise<void> {
    return this.sendFastForward({ t: 'ffTo', tick, budgetMs });
  }

  private sendFastForward(msg: ToWorker): Promise<void> {
    return new Promise((resolve) => {
      const go = (): void => {
        this.inflight = true;
        this.ffResolve = resolve;
        this.post(msg);
      };
      if (this.ready && !this.inflight) go();
      else {
        const wait = (): void => (this.ready && !this.inflight ? go() : void setTimeout(wait, 20));
        wait();
      }
    });
  }

  dispose(): void {
    this.worker.terminate();
    this.staff.terminate();
  }
}
