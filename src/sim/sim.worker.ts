/// <reference lib="webworker" />
import { loadGameData } from '../data';
import { CommandBus, type Command } from './commands';
import { createMatch, openMatch, step, type Match } from './sim';
import { makeSnapshot, newCursor } from './snapshot';
import { runToTick } from './fastForward';
import type { MatchConfig } from './types';
import { barrageForecast } from './fireMission';
import { salvoForecast } from './groups/salvoPlan';
import type { FireShape } from './fireTable';

/**
 * Simulation worker: owns the authoritative Match on its own core. The main thread sends
 * commands and "advance N ticks" requests and receives compact snapshots back.
 */
export type ToWorker =
  | { t: 'init'; config: MatchConfig }
  /** `now`: the game is paused; the command is applied at this tick (as it would be before the next one) and shown at once. */
  | { t: 'cmd'; actor: number; cmd: Command; now?: boolean }
  /** The barrage preview: what an order of this shape would do (answers 'forecast'; changes nothing). */
  | { t: 'forecast'; actor: number; shape: FireShape; salvo?: boolean }
  | { t: 'advance'; ticks: number; speed?: number }
  | { t: 'ff'; seconds: number; budgetMs: number }
  /** Debug: run to an absolute tick (no-op if already past); replies like 'ff'. */
  | { t: 'ffTo'; tick: number; budgetMs: number };

let match: Match | null = null;
const bus = new CommandBus();
const cursor = newCursor();
let observer = 0;

const post = (msg: unknown, transfer: Transferable[] = []): void => (self as unknown as Worker).postMessage(msg, transfer);

bus.onResult = (env, out) => post({ t: 'cmdResult', env, out });

function send(ran: number, ff = false, req = ran, still = false): void {
  if (!match) return;
  const snap = makeSnapshot(match, cursor, observer, still);
  const o = snap.objectives;
  const transfer: Transferable[] = [snap.units.buffer, o.owner.buffer, o.contested.buffer, o.activeAt.buffer, o.leader.buffer, o.progress.buffer];
  if (snap.front) transfer.push(snap.front.owner.buffer);
  if (snap.frontView) transfer.push(snap.frontView.owner.buffer);
  post({ t: 'snap', snap, ran, req, ff, still }, transfer);
}

self.onmessage = (e: MessageEvent<ToWorker>): void => {
  const msg = e.data;
  try {
    switch (msg.t) {
      case 'init':
        match = createMatch(loadGameData(), msg.config);
        openMatch(match);
        observer = msg.config.playerSlot;
        post({ t: 'ready' });
        // (with the side's own record: he may pause at once)
        send(0, false, 0, true);
        break;
      case 'cmd':
        if (!match) return;
        bus.issue(match, msg.actor, msg.cmd);
        if (msg.now) {
          bus.flush(match);
          send(0, false, 0, true);
        }
        break;
      case 'forecast':
        if (match) post({ t: 'forecast', forecast: (msg.salvo ? salvoForecast : barrageForecast)(match.world, match.world.factions[msg.actor], msg.shape) });
        break;
      case 'advance': {
        if (!match) return;
        const t0 = performance.now();
        const budgetMs = (msg.speed ?? 1) >= 8 ? 48 : (msg.speed ?? 1) >= 4 ? 32 : 20;
        let n = 0;
        for (; n < msg.ticks && !match.world.result && (n === 0 || performance.now() - t0 < budgetMs); n++) {
          bus.flush(match);
          step(match);
        }
        if (match.world.fx.length > 350) match.world.fx.splice(0, match.world.fx.length - 350);
        send(n, false, msg.ticks);
        break;
      }
      case 'ff': {
        if (!match) return;
        const w = match.world;
        send(runToTick(match, bus, w.tick + Math.round(msg.seconds * w.tickHz), msg.budgetMs), true);
        break;
      }
      case 'ffTo': {
        if (!match) return;
        send(runToTick(match, bus, msg.tick, msg.budgetMs), true);
        break;
      }
    }
  } catch (err: unknown) {
    post({ t: 'error', message: err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err) });
  }
};
