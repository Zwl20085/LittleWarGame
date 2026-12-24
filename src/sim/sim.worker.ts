/// <reference lib="webworker" />
import { COMMAND6_AB } from './groups/contracts';
import { loadGameData } from '../data';
import { CommandBus, type Command } from './commands';
import { createMatch, step, type Match } from './sim';
import { makeSnapshot, newCursor } from './snapshot';
import { runToTick } from './fastForward';
import type { MatchConfig } from './types';

/**
 * Simulation worker: owns the authoritative Match on its own core. The main thread sends
 * commands and "advance N ticks" requests and receives compact snapshots back.
 */
export type ToWorker =
  | { t: 'init'; config: MatchConfig; command6?: boolean }
  | { t: 'cmd'; actor: number; cmd: Command }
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

function send(ran: number, ff = false, req = ran): void {
  if (!match) return;
  const snap = makeSnapshot(match, cursor, observer);
  const o = snap.objectives;
  const transfer: Transferable[] = [snap.units.buffer, o.owner.buffer, o.contested.buffer, o.activeAt.buffer, o.leader.buffer, o.progress.buffer];
  if (snap.front) transfer.push(snap.front.owner.buffer);
  if (snap.frontView) transfer.push(snap.frontView.owner.buffer);
  post({ t: 'snap', snap, ran, req, ff }, transfer);
}

self.onmessage = (e: MessageEvent<ToWorker>): void => {
  const msg = e.data;
  try {
    switch (msg.t) {
      case 'init':
        // (6.0: the page's switch of the command structure, `?command6`, holds in the worker too)
        COMMAND6_AB.on = !!msg.command6;
        match = createMatch(loadGameData(), msg.config);
        observer = msg.config.playerSlot;
        post({ t: 'ready' });
        send(0);
        break;
      case 'cmd':
        if (match) bus.issue(match, msg.actor, msg.cmd);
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
