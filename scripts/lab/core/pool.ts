import { availableParallelism } from 'node:os';
import { parentPort, Worker, workerData } from 'node:worker_threads';

/** Worker threads for the lab tools: each runs the same bundled file; results come back in task order. */
type Reply<R> = { readonly i: number; readonly ok: R } | { readonly i: number; readonly error: string };

/** Threads used when --jobs is not given: all but two of the machine's. */
export const defaultJobs = (): number => Math.max(1, availableParallelism() - 2);

export async function runPool<S, T, R>(file: string, setup: S, tasks: readonly T[], jobs: number, each: (done: number) => void = () => undefined): Promise<R[]> {
  const out = new Array<R>(tasks.length);
  let next = 0;
  let done = 0;
  const one = (): Promise<void> => new Promise((resolve, reject) => {
    const w = new Worker(file, { workerData: setup, execArgv: ['--enable-source-maps'] });
    const fail = (e: Error): void => { void w.terminate(); next = tasks.length; reject(e); };
    const feed = (): void => {
      if (next >= tasks.length) { void w.terminate().then(() => resolve()); return; }
      w.postMessage({ i: next, task: tasks[next] });
      next++;
    };
    w.on('message', (m: Reply<R>) => {
      if ('error' in m) { fail(new Error(m.error)); return; }
      out[m.i] = m.ok;
      each(++done);
      feed();
    });
    w.on('error', fail);
    feed();
  });
  await Promise.all(Array.from({ length: Math.min(Math.max(1, jobs), tasks.length) }, one));
  return out;
}

/** Worker side: answer every task with `handle(task)`. */
export function serve<S, T, R>(make: (setup: S) => (task: T) => R | Promise<R>): void {
  const handle = make(workerData as S);
  parentPort!.on('message', async (m: { i: number; task: T }) => {
    let reply: Reply<R>;
    try {
      reply = { i: m.i, ok: await handle(m.task) };
    } catch (e: unknown) {
      reply = { i: m.i, error: e instanceof Error ? (e.stack ?? e.message) : String(e) };
    }
    parentPort!.postMessage(reply);
  });
}
