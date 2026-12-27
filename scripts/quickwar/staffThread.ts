import { parentPort, Worker } from 'node:worker_threads';
import type { GameData } from '../../src/data/types';
import { deskThere, openCopy, type FromStaff, type StaffCopy, type StaffDesk, type ToStaff } from '../../src/sim/staff';
import type { MatchConfig } from '../../src/sim/types';
import type { World } from '../../src/sim/world';

/**
 * The staff of a war without a screen in a thread of its own (src/sim/staff.ts), as in the game: the force plan is more than a quarter of
 * all the work, and a war run alone leaves the other cores idle. The war is the same with and without it.
 */
export interface StaffThread { desk(world: World): StaffDesk; /** Ends the thread; throws when it failed on the way: the rest of that war was judged by a fresh copy and may not be the same. */ close(): void }

/** Started before the match is made, so that both make their map at the same time. */
export function startStaff(file: string, workerData: unknown, config: MatchConfig): StaffThread {
  const thread = new Worker(file, { workerData, execArgv: ['--enable-source-maps'] });
  let failed: string | null = null;
  // (deskThere speaks to a browser's worker)
  const port = {
    onmessage: null as ((e: { data: FromStaff }) => void) | null,
    onerror: null as ((e: { message: string }) => void) | null,
    postMessage: (m: ToStaff): void => thread.postMessage(m),
    terminate: (): void => { void thread.terminate(); },
  };
  thread.on('message', (data: FromStaff) => port.onmessage?.({ data }));
  thread.on('error', (e: Error) => { failed ??= e.message; port.onerror?.({ message: e.message }); });
  port.postMessage({ t: 'open', config });
  return {
    desk: (world) => deskThere(port as unknown as globalThis.Worker, world, (why) => { failed = why; }),
    close: () => {
      void thread.terminate();
      if (failed !== null) throw new Error(`the staff's thread failed: ${failed}`);
    },
  };
}

/** The other side: answers every ask on its own copy of the war. */
export function serveStaff(data: GameData): void {
  const post = (m: FromStaff): void => parentPort!.postMessage(m);
  let copy: StaffCopy | null = null;
  parentPort!.on('message', (m: ToStaff) => {
    try {
      if (m.t === 'open') copy = openCopy(data, m.config);
      else post({ t: 'answer', answer: copy!.judge(m.ask) });
    } catch (e: unknown) {
      post({ t: 'error', message: e instanceof Error ? (e.stack ?? e.message) : String(e) });
    }
  });
}
