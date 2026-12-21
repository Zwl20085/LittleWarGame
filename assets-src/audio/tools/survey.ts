/**
 * Survey raw effects reels before cutting: every event in each file (onset groups up to the
 * decay), with its onsets, speech, steady tones and outlier score among the file's events,
 * plus speech / tone regions anywhere in the file (announcer slates, line-up tones).
 * Writes .probe/5.1/audio/review/survey/survey.json; survey.py draws one strip per file.
 *
 *   BROWSER_EXE=<chromium> npx vite-node assets-src/audio/tools/survey.ts [merge=0.5] [maxLen=8] [file-substring ...]
 */
import { mkdirSync, readdirSync, statSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eventSpans, countOnsets, noiseFloorDb } from '../../../src/audio/samples/analysis/events';
import { detectSpeech, detectTones } from '../../../src/audio/samples/analysis/foreign';
import { features, outlierScores } from '../../../src/audio/samples/analysis/review';
import { cleanFilter, monoOf } from '../../../src/audio/samples/analysis/edit';
import { RAW, Tool } from './lib';

const OUT = '.probe/5.1/audio/review/survey';
const arg = (k: string, d: number): number => Number(process.argv.find((a) => a.startsWith(`${k}=`))?.slice(k.length + 1) ?? d);
const filters = process.argv.slice(2).filter((a) => !a.includes('=') && a !== 'resume');
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f.startsWith('_') ? [] : walk(p)) : [p]; });
const files = walk(RAW).map((f) => f.replace(/\\/g, '/')).filter((f) => /\.(wav|flac|mp3|ogg)$/i.test(f) && !f.includes('/opengameart/') && !f.includes('/wikimedia/')).filter((f) => !filters.length || filters.some((s) => f.includes(s)));

mkdirSync(OUT, { recursive: true });
const prev: Record<string, unknown> = existsSync(`${OUT}/survey.json`) ? JSON.parse(readFileSync(`${OUT}/survey.json`, 'utf8')) : {};
const tool = await Tool.open();
const result: Record<string, unknown> = { ...prev };
for (const f of files) {
  if (result[f] && process.argv.includes('resume')) continue;
  let pcm;
  try { pcm = await tool.decode(f); } catch (e) { console.log(`DECODE FAIL ${f}: ${String(e).split('\n')[0]}`); continue; }
  const x = cleanFilter(monoOf(pcm.chs), pcm.sr, 28, [60, 120, 180]);
  const sr = pcm.sr;
  const floor = noiseFloorDb(x, sr);
  const spans = eventSpans(x, sr, arg('merge', 0.5), arg('maxLen', 8), floor);
  const segs = spans.map((s) => x.subarray(Math.round(s.start * sr), Math.round(s.end * sr)));
  const out = outlierScores(segs.map((s) => features(s, sr)));
  const events = spans.map((s, i) => {
    const seg = segs[i];
    const oc = countOnsets(seg, sr, floor);
    const sp = seg.length > sr * 0.5 ? detectSpeech(seg, sr).regions.reduce((a, r) => a + r.t1 - r.t0, 0) : 0;
    const tones = detectTones(seg, sr).filter((t) => t.steady).map((t) => Math.round(t.hz));
    return { i, start: +s.start.toFixed(3), end: +s.end.toFixed(3), dur: +(s.end - s.start).toFixed(2), peakDb: +s.peakDb.toFixed(1), onsets: oc.main, doubt: oc.doubtful, second: +oc.secondRelDb.toFixed(1), reason: s.reason, speech: +sp.toFixed(2), tones, outlier: +out[i].toFixed(2) };
  });
  const speech = detectSpeech(x, sr).regions.map((r) => [+r.t0.toFixed(2), +r.t1.toFixed(2)]);
  const tones = detectTones(x, sr).filter((t) => t.steady).map((t) => [+t.t0.toFixed(2), +t.t1.toFixed(2), Math.round(t.hz)]);
  result[f] = { seconds: +(x.length / sr).toFixed(2), channels: pcm.chs.length, floorDb: +floor.toFixed(1), events, speech, tones };
  writeFileSync(`${OUT}/survey.json`, `${JSON.stringify(result, null, 1)}\n`);
  console.log(`${f.replace(`${RAW}/`, '').padEnd(80)} floor ${floor.toFixed(0)} events ${events.length} speech ${speech.length} tones ${tones.length}`);
}
await tool.close();
writeFileSync(`${OUT}/survey.json`, `${JSON.stringify(result, null, 1)}\n`);
