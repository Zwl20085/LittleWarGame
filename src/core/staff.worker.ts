/// <reference lib="webworker" />
import { Core } from './core';
import { unpack } from './wire';

/**
 * The staff's thread (sim/staff.ts): started by the page for the match (simhost.ts), which hands it its end of the line to
 * sim.worker.ts; asked over that once a second by each side.
 */
export type ToStaff =
  /** The arguments of `openStaff`, after the code of the core. */
  | { t: 'open'; code: WebAssembly.Module; args: unknown[] }
  /** What `asks` has given; one 'answer' for each. */
  | { t: 'asks'; asks: Uint8Array };
export type FromStaff = { t: 'answer'; answer: Uint8Array } | { t: 'error'; message: string };

let core: Promise<Core> | null = null;
async function open(code: WebAssembly.Module, args: unknown[]): Promise<Core> {
  const c = await Core.load(code);
  c.call('openStaff', ...args);
  return c;
}
async function handle(msg: ToStaff, post: (msg: FromStaff, transfer?: Transferable[]) => void): Promise<void> {
  if (msg.t === 'open') { await (core = open(msg.code, msg.args)); return; }
  const c = await core!;
  for (const ask of unpack(msg.asks) as unknown[]) {
    const answer = c.raw('judge', ask);
    post({ t: 'answer', answer }, [answer.buffer]);
  }
}
self.onmessage = (e: MessageEvent<MessagePort>): void => {
  const line = e.data;
  const post = (msg: FromStaff, transfer: Transferable[] = []): void => line.postMessage(msg, transfer);
  line.onmessage = (m: MessageEvent<ToStaff>) => void handle(m.data, post).catch((err: unknown) => post({ t: 'error', message: err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err) }));
};
