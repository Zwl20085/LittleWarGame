import { parentPort, Worker } from 'node:worker_threads';
import { Core } from '../../src/core/core';
import { unpack } from '../../src/core/wire';
import type { GameData } from '../../src/data/types';
import type { MapDef } from '../../src/sim/mapdef';
import type { StaffAsk } from '../../src/sim/staff';
import type { MatchConfig } from '../../src/sim/types';
import { judge, openStaff } from '../../src/sim/war';

/**
 * The staff of a war without a screen in a thread of its own (src/sim/staff.ts), as in the game: the force plan is more than a quarter of
 * all the work, and a war run alone leaves the other cores idle. The war is the same with and without it.
 */
export interface Opening { readonly core: WebAssembly.Module | null; readonly data: GameData; readonly config: MatchConfig; readonly map: MapDef }
/** What a core asks and is answered, as it goes from thread to thread: packed (src/core/wire.ts) by the Rust core, else as it is. */
export type Asks = Uint8Array | StaffAsk[];
type FromStaff = { readonly answer: unknown } | { readonly error: string };
export interface StaffThread {
  send(asks: Asks): void;
  /** Waits for the next answers and gives them on. Throws when the thread has failed. */
  next(answer: (a: unknown) => void): Promise<void>;
  close(): void;
}

export function startStaff(file: string, workerData: unknown, open: Opening): StaffThread {
  const thread = new Worker(file, { workerData, execArgv: ['--enable-source-maps'] });
  const came: unknown[] = [];
  let failed: string | null = null;
  let wake: (() => void) | null = null;
  thread.on('message', (m: FromStaff) => { if ('error' in m) failed ??= m.error; else came.push(m.answer); wake?.(); });
  thread.on('error', (e: Error) => { failed ??= e.message; wake?.(); });
  thread.postMessage(open);
  return {
    send: (asks) => thread.postMessage(asks),
    next: async (answer) => {
      if (!came.length && failed === null) await new Promise<void>((done) => { wake = done; });
      wake = null;
      if (failed !== null) throw new Error(`the staff's thread failed: ${failed}`);
      for (const a of came.splice(0)) answer(a);
    },
    close: () => { void thread.terminate(); },
  };
}

/** The other side: opens the copy with the first message, then answers every ask on it. */
export function serveStaff(): void {
  const post = (m: FromStaff): void => parentPort!.postMessage(m);
  const open = async ({ core, data, config, map }: Opening): Promise<(asks: Asks) => void> => {
    if (!core) {
      const copy = openStaff(data, config, map);
      return (asks) => { for (const ask of asks as StaffAsk[]) post({ answer: judge(copy, ask) }); };
    }
    const c = await Core.load(core);
    c.call('openStaff', data, config, map);
    return (asks) => { for (const ask of unpack(asks as Uint8Array) as unknown[]) post({ answer: c.call('judge', ask) }); };
  };
  let ready: Promise<(asks: Asks) => void> | null = null;
  parentPort!.on('message', (m: Opening | Asks) => {
    void (async () => {
      if (!ready) await (ready = open(m as Opening));
      else (await ready)(m as Asks);
    })().catch((e: unknown) => post({ error: e instanceof Error ? (e.stack ?? e.message) : String(e) }));
  });
}
