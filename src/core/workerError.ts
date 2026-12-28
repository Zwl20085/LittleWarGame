/**
 * What an `error` event of a worker says. One without a message is not from the worker's code: its script did not load, and
 * the browser keeps the reason to itself (it is in the dev tools: Ctrl+Shift+I, Network).
 */
export function workerError(e: Event, what: string): string {
  const { message, filename, lineno } = e as Partial<ErrorEvent>;
  if (!message) return `${what}: its script could not be loaded`;
  return `${what}: ${message}${filename ? ` (${filename.split('/').pop()}:${lineno ?? 0})` : ''}`;
}
