/// <reference lib="webworker" />
import { loadGameData } from '../data';
import { openCopy, type FromStaff, type StaffCopy, type ToStaff } from './staff';

/** The staff's thread (staff.ts): started by the simulation worker for the match, asked once a second by each side. */
const post = (msg: FromStaff): void => (self as unknown as Worker).postMessage(msg);

let copy: StaffCopy | null = null;
self.onmessage = (e: MessageEvent<ToStaff>): void => {
  const msg = e.data;
  try {
    if (msg.t === 'open') copy = openCopy(loadGameData(), msg.config);
    else post({ t: 'answer', answer: copy!.judge(msg.ask) });
  } catch (err: unknown) {
    post({ t: 'error', message: err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err) });
  }
};
