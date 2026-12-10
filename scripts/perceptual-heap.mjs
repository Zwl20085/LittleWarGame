// Perceptual rendering: sampling heap profile of the live page (CDP HeapProfiler, read-only) and
// attribution of allocated bytes per second to original source lines through the build's source maps.
// Collected objects are included (includeObjectsCollectedByMajorGC / MinorGC), so this measures churn,
// not what stays alive.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SourceMapConsumer } from 'source-map-js';

/** Start sampling on a CDP session; returns a stop function giving the raw profile. */
export async function startHeapSampling(cdp, intervalBytes = 32768) {
  await cdp.send('HeapProfiler.enable');
  await cdp.send('HeapProfiler.startSampling', { samplingInterval: intervalBytes, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
  return async () => {
    const { profile } = await cdp.send('HeapProfiler.stopSampling');
    await cdp.send('HeapProfiler.disable');
    return profile;
  };
}

const consumers = new Map();
function consumerFor(distDir, url) {
  const file = url.split('/').pop()?.split('?')[0];
  if (!file) return null;
  if (consumers.has(file)) return consumers.get(file);
  const mapPath = join(distDir, 'assets', `${file}.map`);
  const c = existsSync(mapPath) ? new SourceMapConsumer(JSON.parse(readFileSync(mapPath, 'utf8'))) : null;
  consumers.set(file, c);
  return c;
}

/** Top allocating functions (self bytes / s) with their original source location when a map exists. */
export function topAllocators(profile, seconds, distDir, n = 10) {
  const acc = new Map();
  const walk = (node) => {
    const f = node.callFrame;
    if (node.selfSize > 0) {
      const c = f.url ? consumerFor(distDir, f.url) : null;
      const o = c ? c.originalPositionFor({ line: f.lineNumber + 1, column: f.columnNumber }) : null;
      const where = o?.source ? `${o.source.replace(/^.*?src\//, 'src/')}:${o.line}` : `${f.url.split('/').pop() || '(native)'}:${f.lineNumber + 1}`;
      const key = `${o?.name || f.functionName || '(anonymous)'} @ ${where}`;
      acc.set(key, (acc.get(key) ?? 0) + node.selfSize);
    }
    for (const ch of node.children ?? []) walk(ch);
  };
  walk(profile.head);
  const rows = [...acc.entries()].map(([fn, bytes]) => ({ fn, mbPerSec: bytes / seconds / 1048576 })).sort((a, b) => b.mbPerSec - a.mbPerSec);
  return { totalMBPerSec: rows.reduce((s, r) => s + r.mbPerSec, 0), top: rows.slice(0, n) };
}
