/// <reference lib="webworker" />
import { loadGameData } from '../data';
import { CommandBus, type Command } from './commands';
import { createMatch, openMatch, step, type Match } from './sim';
import { makeSnapshot, newCursor } from './snapshot';
import { runToTick } from './fastForward';
import { commandWait } from './groups/command6';
import { deskThere, setStaff, type ToStaff } from './staff';
import type { MatchConfig } from './types';
import { barrageForecast } from './fireMission';
import { salvoForecast } from './groups/salvoPlan';
import type { FireShape } from './fireTable';

/**
 * Simulation worker: owns the authoritative Match on its own core. The main thread sends
 * commands and "advance N ticks" requests and receives compact snapshots back. The force plans are judged in a second
 * thread (staff.worker.ts), which this one starts and, where a tick needs an answer that is not there yet, waits for.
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

/** Its thread is started before the match is made, so that both make their map at the same time. */
function startStaff(config: MatchConfig): Worker | null {
  try {
    const w = new Worker(new URL('./staff.worker.ts', import.meta.url), { type: 'module' });
    w.postMessage({ t: 'open', config } satisfies ToStaff);
    return w;
  } catch (err: unknown) {
    console.warn('staff: no thread of its own, judged here', err);
    return null;
  }
}

/** `run` steps the match until it is done or a tick waits for the staff; waited for and run again. */
async function through(world: Match['world'], run: () => boolean): Promise<void> {
  while (!run()) {
    const wait = commandWait(world);
    if (wait) await wait;
  }
}

async function handle(msg: ToWorker): Promise<void> {
  switch (msg.t) {
    case 'init': {
      observer = msg.config.playerSlot; // (a command may come while the match opens)
      const staff = startStaff(msg.config);
      const m = (match = createMatch(loadGameData(), msg.config));
      if (staff) setStaff(m.world, deskThere(staff, m.world, (why) => console.warn('staff: its thread failed, judged here from now on:', why)));
      await through(m.world, () => { openMatch(m); return m.world.tick >= m.world.tickHz || !!m.world.result; });
      post({ t: 'ready' });
      // (with the side's own record: he may pause at once)
      send(0, false, 0, true);
      break;
    }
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
      const m = match;
      if (!m) return;
      const t0 = performance.now();
      const budgetMs = (msg.speed ?? 1) >= 8 ? 48 : (msg.speed ?? 1) >= 4 ? 32 : 20;
      let n = 0;
      await through(m.world, () => {
        for (; n < msg.ticks && !m.world.result && (n === 0 || performance.now() - t0 < budgetMs); n++) {
          if (commandWait(m.world)) return false;
          bus.flush(m);
          step(m);
        }
        return true;
      });
      if (m.world.fx.length > 350) m.world.fx.splice(0, m.world.fx.length - 350);
      send(n, false, msg.ticks);
      break;
    }
    case 'ff':
    case 'ffTo': {
      const m = match;
      if (!m) return;
      const w = m.world;
      const target = msg.t === 'ffTo' ? msg.tick : w.tick + Math.round(msg.seconds * w.tickHz);
      const t0 = performance.now();
      let n = 0;
      await through(w, () => {
        const left = msg.budgetMs - (performance.now() - t0);
        n += runToTick(m, bus, target, left);
        return w.tick >= target || !!w.result || performance.now() - t0 >= msg.budgetMs;
      });
      send(n, true);
      break;
    }
  }
}

self.onmessage = (e: MessageEvent<ToWorker>): void => {
  handle(e.data).catch((err: unknown) => post({ t: 'error', message: err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err) }));
};
