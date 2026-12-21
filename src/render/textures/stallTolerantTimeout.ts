/**
 * A timeout that counts only time the page was free to run (5.1 texture loading). Start-up can
 * block the main thread for seconds (shader compiles); a plain setTimeout then fires in the same
 * catch-up burst as the worker's reply and wrongly declares the transcoder dead. Here the clock
 * advances in short ticks and a late tick counts at most two tick lengths, so a stall costs
 * almost none of the budget and queued replies are handled before the next tick.
 */

export const TIMEOUT_TICK_MS = 250;

/** `job`, rejected after `ms` of unstalled time; a value that arrives later is handed to `late` (to free it). */
export function withStallTolerantTimeout<T>(job: Promise<T>, ms: number, what: string, late: (v: T) => void, now: () => number = () => performance.now()): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let expired = false;
    let settled = false;
    let counted = 0;
    let last = now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = (): void => {
      if (settled) return;
      const t = now();
      counted += Math.min(t - last, TIMEOUT_TICK_MS * 2);
      last = t;
      if (counted < ms) {
        timer = setTimeout(tick, TIMEOUT_TICK_MS);
        return;
      }
      expired = true;
      reject(new Error(`${what}: nothing after ${ms} ms`));
    };
    timer = setTimeout(tick, TIMEOUT_TICK_MS);
    const stop = (): void => {
      settled = true;
      if (timer !== null) clearTimeout(timer);
    };
    job.then((v) => {
      stop();
      if (expired) late(v);
      else resolve(v);
    }, (err: unknown) => {
      stop();
      if (!expired) reject(err);
    });
  });
}
