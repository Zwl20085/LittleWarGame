/**
 * Audit of the v2 cuts (assets-src/audio/cuts.json, the first recorded pass): re-creates every
 * one-shot take the old way (auto onset segments or explicit segments, prepCore.cutTake) from
 * the decode cache and measures it with the same review as the new takes. Writes
 * .probe/5.1/audio/review/audit-v2.json and prints counts per family.
 *
 *   npx vite-node assets-src/audio/tools/audit-old.ts
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { cutTake } from '../../../src/audio/samples/prepCore';
import { cleanFilter, monoOf, normalise } from '../../../src/audio/samples/analysis/edit';
import { noiseFloorDb } from '../../../src/audio/samples/analysis/events';
import { reviewTake, type Nature } from '../../../src/audio/samples/analysis/review';
import { RAW, readWav } from './lib';

interface Auto { merge: number; minLen: number; maxLen: number; max: number; skip?: number }
interface SrcSpec { file: string; auto?: Auto; segments?: [number, number][]; loop?: unknown; noHum?: boolean }
const cuts = JSON.parse(readFileSync('assets-src/audio/cuts.json', 'utf8')) as { sounds: Record<string, { family: string; loop?: boolean; sources: SrcSpec[] }> };
const analysis = JSON.parse(readFileSync(`${RAW}/analysis.json`, 'utf8')) as Record<string, { seconds: number; onsets: number[] }>;
const survey = JSON.parse(readFileSync('.probe/5.1/audio/review/survey/survey.json', 'utf8')) as Record<string, { speech: [number, number][] }>;
const NATURE: Record<string, Omit<Nature, 'loop'>> = { mgFast: { burst: true }, mgSlow: { burst: true }, rifleVolley: { burst: true }, collapse: { burst: true }, brewUp: { burst: true }, mortarWhistle: { tonal: true }, shellArrival: { tonal: true } };

function autoSegments(path: string, a: Auto): [number, number][] {
  const an = analysis[path];
  const groups: number[] = [];
  for (const t of an.onsets) if (!groups.length || t - groups[groups.length - 1] >= a.merge) groups.push(t);
  const segs: [number, number][] = [];
  groups.forEach((t, i) => {
    const end = Math.min(i + 1 < groups.length ? groups[i + 1] - 0.02 : an.seconds, t + a.maxLen);
    if (end - t >= a.minLen) segs.push([t, end]);
  });
  return segs.slice(a.skip ?? 0, (a.skip ?? 0) + a.max);
}

const rows: unknown[] = [];
const fam: Record<string, { takes: number; extra: number; speech: number; preRoll: number; chopped: number; tone: number; gap: number; anyFlag: number }> = {};
for (const [id, s] of Object.entries(cuts.sounds)) {
  if (s.loop) continue;
  for (const src of s.sources) {
    const path = `${RAW}/${src.file}`;
    const p = readWav(`${RAW}/_cache/${createHash('sha1').update(path).digest('hex').slice(0, 16)}.wav`);
    const x = cleanFilter(monoOf(p.chs), p.sr, src.noHum ? 25 : 28, src.noHum ? [] : [60, 120, 180]);
    const floor = noiseFloorDb(x, p.sr);
    const segs = src.segments ?? autoSegments(path, src.auto!);
    for (const [a, b] of segs) {
      const raw = cutTake(x, p.sr, a, b, b - a + 0.01);
      const [y] = normalise([raw], -1);
      let pk = 0, pk2 = 0;
      for (const v of raw) pk = Math.max(pk, Math.abs(v));
      for (const v of y) pk2 = Math.max(pk2, Math.abs(v));
      const r = reviewTake([y], p.sr, { loop: false, ...(NATURE[id] ?? {}) }, floor + 20 * Math.log10(pk2 / Math.max(1e-9, pk)));
      const slate = (survey[path]?.speech ?? []).some(([s0, s1]) => a < s1 && a + r.seconds > s0);
      const flags = [...r.flags.filter((f) => f !== 'speech'), ...(slate || r.speechS > 0 ? ['speech'] : [])];
      const f = (fam[s.family] ??= { takes: 0, extra: 0, speech: 0, preRoll: 0, chopped: 0, tone: 0, gap: 0, anyFlag: 0 });
      f.takes++;
      if (flags.some((g) => g.startsWith('extra-onsets'))) f.extra++;
      if (flags.includes('speech')) f.speech++;
      if (flags.includes('pre-roll')) f.preRoll++;
      if (flags.includes('chopped-tail')) f.chopped++;
      if (flags.includes('tone')) f.tone++;
      if (flags.includes('gap')) f.gap++;
      if (flags.length) f.anyFlag++;
      rows.push({ id, file: src.file, at: a, until: b, seconds: +r.seconds.toFixed(2), onsets: r.onsets, preRollMs: +r.preRollMs.toFixed(0), tailDb: +r.tailDb.toFixed(1), flags });
    }
  }
}
writeFileSync('.probe/5.1/audio/review/audit-v2.json', `${JSON.stringify({ families: fam, takes: rows }, null, 1)}\n`);
console.log('family        takes  flagged  extra-onsets  speech  pre-roll  chopped-tail  tone  gap');
for (const [k, f] of Object.entries(fam)) console.log(`${k.padEnd(13)} ${String(f.takes).padStart(5)} ${String(f.anyFlag).padStart(8)} ${String(f.extra).padStart(13)} ${String(f.speech).padStart(7)} ${String(f.preRoll).padStart(9)} ${String(f.chopped).padStart(13)} ${String(f.tone).padStart(5)} ${String(f.gap).padStart(4)}`);
