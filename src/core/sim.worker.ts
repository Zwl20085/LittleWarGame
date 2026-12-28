/// <reference lib="webworker" />
import { loadGameData } from '../data';
import type { Command, CommandEnvelope, CommandOutcome } from '../sim/commands';
import type { BarrageForecast } from '../sim/fireMission';
import type { FireShape } from '../sim/fireTable';
import type { SalvoArm } from '../sim/indirectTable';
import type { MatchConfig } from '../sim/types';
import { Core, STEP } from './core';
import type { FromStaff, ToStaff } from './staff.worker';
import { pack, unpack } from './wire';

/**
 * Simulation worker: owns the authoritative war, in the Rust core (sim/war.ts names what it can be asked). The main thread sends
 * commands and "advance N ticks" requests and receives compact snapshots back. The force plans are judged in a second
 * thread (staff.worker.ts), and where a tick needs an answer that is not there yet, this one waits for it. The page starts
 * that thread and hands over a line to it: started by this worker, it did not load in the desktop game (6.3.4, WebView2).
 */
export type ToWorker =
  /** `core`: where the code of the core is; `map`: the map of the match as it was made (sim/world.ts makeMap), packed (wire.ts). */
  | { t: 'init'; config: MatchConfig; core: string; map: Uint8Array; staff: MessagePort }
  /** The staff's thread has failed. */
  | { t: 'staffFailed'; why: string }
  /** `now`: the game is paused; the command is applied at this tick (as it would be before the next one) and shown at once. */
  | { t: 'cmd'; actor: number; cmd: Command; now?: boolean }
  /** The barrage preview: what an order of this shape would do (answers 'forecast'; changes nothing). */
  | { t: 'forecast'; actor: number; shape: FireShape; arm: SalvoArm | 'rail' | null }
  | { t: 'advance'; ticks: number; speed?: number }
  | { t: 'ff'; seconds: number; budgetMs: number }
  /** Debug: run to an absolute tick (no-op if already past); replies like 'ff'. */
  | { t: 'ffTo'; tick: number; budgetMs: number };
export type FromWorker =
  | { t: 'ready' }
  /** `snap`: a packed Snapshot (none after an error). `still`: a command in a pause, no batch of ticks has ended. */
  | { t: 'snap'; snap?: Uint8Array; ran: number; req: number; ff?: boolean; still?: boolean }
  | { t: 'forecast'; forecast: BarrageForecast }
  | { t: 'cmdResult'; env: CommandEnvelope; out: CommandOutcome }
  /** The staff's thread is given up. */
  | { t: 'staffGone' }
  /** `fatal`: the war could not be opened. */
  | { t: 'error'; message: string; at?: number; fatal?: boolean };

const post = (msg: FromWorker, transfer: Transferable[] = []): void => (self as unknown as Worker).postMessage(msg, transfer);

let core: Core | null = null;
let hz = 20;

function send(c: Core, ran: number, ff = false, req = ran, still = false): void {
  for (const r of c.call<{ env: CommandEnvelope; out: CommandOutcome }[]>('results')) post({ t: 'cmdResult', ...r });
  const snap = c.raw('snapshot', still);
  post({ t: 'snap', snap, ran, req, ff, still }, [snap.buffer]);
}

/** An error in the war's own code is told, once for each; the war goes on with the next tick. */
const told = new Set<string>();
function tell(err: unknown, fatal = false): void {
  const what = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
  if (told.has(what)) return;
  told.add(what);
  post({ t: 'error', message: what, at: core ? core.tick / hz : 0, fatal });
}

/** The line to the staff's thread; null: there is none (any more), and the core judges for itself. */
let staff: MessagePort | null = null;
/** Who waits for an answer of the staff. */
let wake: (() => void) | null = null;
/** The staff has not answered for this long (ms): its thread is given up. */
const STAFF_PATIENCE_MS = 15000;

/** It is asked to open before the match is made, so that both open at the same time. */
function openStaff(staff: MessagePort, code: WebAssembly.Module, args: unknown[]): void {
  staff.onmessage = (e: MessageEvent<FromStaff>) => {
    if (e.data.t === 'error') { giveUp(e.data.message); return; }
    try { core!.call('answer', unpack(e.data.answer)); } catch (err: unknown) { tell(err); }
    wake?.();
  };
  staff.postMessage({ t: 'open', code, args } satisfies ToStaff);
}
function giveUp(why: string): void {
  if (!staff) return;
  staff.close();
  staff = null;
  post({ t: 'staffGone' });
  tell(`the staff's thread failed, its plans are judged in the war's own from now on: ${why}`);
  try { core?.call('staffHere'); } catch (err: unknown) { tell(err); core!.skip(-1); }
  wake?.();
}
/** So long is a packed empty list. */
const NOTHING = pack([]).length;
/** What the war wants judged goes to the staff at once: it has a few ticks for it. */
function passOn(c: Core): void {
  if (!staff) return;
  const asks = c.raw('asks');
  if (asks.length <= NOTHING) return;
  staff.postMessage({ t: 'asks', asks } satisfies ToStaff, [asks.buffer]);
}

/** `run` steps the war until it is done (true) or a tick waits for the staff; waited for and run again. */
async function through(c: Core, run: () => boolean): Promise<void> {
  for (;;) {
    const done = run();
    passOn(c);
    if (done) return;
    if (!c.call<boolean>('waits')) continue;
    if (!staff) { c.skip(-1); continue; } // (it has failed here as well: that side goes without)
    await new Promise<void>((done) => {
      const late = setTimeout(() => giveUp('no answer'), STAFF_PATIENCE_MS);
      wake = () => { clearTimeout(late); wake = null; done(); };
    });
  }
}

/** `run` steps the war; a tick that throws is told and left behind (the same tick is not run a second time). */
function guarded(c: Core, run: () => void): void {
  const at = c.tick;
  try { run(); } catch (err: unknown) { tell(err); c.skip(at); }
}

async function open(config: MatchConfig, url: string, packed: Uint8Array): Promise<void> {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
  const code = await WebAssembly.compile(await answer.arrayBuffer());
  const data = loadGameData();
  const map = unpack(packed);
  if (staff) openStaff(staff, code, [data, config, map]);
  const c = await Core.load(code);
  c.call('openWar', data, config, !!staff, map);
  core = c;
  hz = data.rules.simulation.tick_hz;
  await through(c, () => c.call<boolean>('opened'));
  post({ t: 'ready' });
  // (with the side's own record: he may pause at once)
  send(c, 0, false, 0, true);
}

let opening: Promise<void> | null = null;
let opened = false;
async function handle(msg: ToWorker): Promise<void> {
  if (msg.t === 'init') {
    staff = msg.staff;
    return (opening = open(msg.config, msg.core, msg.map).finally(() => { opened = true; }));
  }
  if (msg.t === 'staffFailed') { giveUp(msg.why); return; }
  if (!opened) await opening?.catch(() => undefined); // (what is ordered while it opens is not lost)
  const c = core;
  if (!c) return;
  switch (msg.t) {
    case 'cmd':
      c.call('command', msg.actor, msg.cmd);
      if (msg.now) {
        c.call('flush');
        send(c, 0, false, 0, true);
      }
      break;
    case 'forecast':
      post({ t: 'forecast', forecast: c.call<BarrageForecast>('forecast', msg.actor, msg.shape, msg.arm) });
      break;
    case 'advance': {
      const t0 = performance.now();
      const budgetMs = (msg.speed ?? 1) >= 8 ? 48 : (msg.speed ?? 1) >= 4 ? 32 : 20;
      let n = 0;
      await through(c, () => {
        while (n < msg.ticks && (n === 0 || performance.now() - t0 < budgetMs)) {
          let did: number = STEP.done;
          guarded(c, () => { did = c.step(); });
          if (did === STEP.waits) return false;
          if (did === STEP.over) break;
          n++;
          passOn(c);
        }
        return true;
      });
      send(c, n, false, msg.ticks);
      break;
    }
    case 'ff':
    case 'ffTo': {
      const target = msg.t === 'ffTo' ? msg.tick : c.tick + Math.round(msg.seconds * hz);
      const t0 = performance.now();
      let n = 0;
      await through(c, () => {
        const left = msg.budgetMs - (performance.now() - t0);
        guarded(c, () => { n += c.call<number>('runTo', target, left); });
        return c.tick >= target || c.call<boolean>('over') || performance.now() - t0 >= msg.budgetMs;
      });
      send(c, n, true);
      break;
    }
  }
}

self.onmessage = (e: MessageEvent<ToWorker>): void => {
  handle(e.data).catch((err: unknown) => {
    tell(err, e.data.t === 'init');
    // (whoever asked for ticks is answered all the same, or he waits for ever)
    if (e.data.t === 'advance') post({ t: 'snap', ran: e.data.ticks, req: e.data.ticks });
    else if (e.data.t === 'ff' || e.data.t === 'ffTo') post({ t: 'snap', ran: 0, req: 0, ff: true });
  });
};
