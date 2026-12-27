/** Plain-text table of the lab tools: a head line, a rule, the rows; `left[i]`: column i is left-aligned. */
export function layout(head: readonly string[], rows: readonly (readonly string[])[], left: readonly boolean[]): string {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (c: readonly string[]): string => c.map((x, i) => (left[i] ? x.padEnd(w[i]) : x.padStart(w[i]))).join(' | ').trimEnd();
  return [line(head), w.map((n) => '-'.repeat(n)).join('-|-'), ...rows.map(line)].join('\n');
}

export const pct = (x: number): string => (Number.isNaN(x) ? '-' : (100 * x).toFixed(0));
export const num = (x: number, d = 0): string => (Number.isNaN(x) ? '-' : Number.isFinite(x) ? x.toFixed(d) : 'inf');
