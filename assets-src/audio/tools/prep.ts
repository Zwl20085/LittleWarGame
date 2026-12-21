/**
 * SUPERSEDED for effects by build.ts + takes.json (v3 clean cuts); kept for the music tracks and
 * for reproducing the v2 cuts (cuts.json). Running it overwrites the shipped effects.
 *
 * Build the shipped recorded audio: cuts / loops / tracks from assets-src/audio/raw (per
 * cuts.json and music.json), quality-gated, peak-normalised, Opus-encoded in the browser tool
 * (src/audio/samples/prepTool.ts), written to public/assets/audio/, plus manifest.json,
 * assets-src/audio/SOURCES.md and public/assets/audio/CREDITS.md.
 *
 *   npx vite --config .probe/5.1/audio/tools/vite.render.config.mjs   (port 5291)
 *   BROWSER_EXE=<chromium> npx vite-node assets-src/audio/tools/prep.ts [only=id,id]
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { credits, validateManifest, type AudioManifest, type Licence, type Mood, type SoundEntry, type Source, type Take, type Track } from '../../../src/audio/samples/manifest';
import { SOUND_IDS } from '../../../src/audio/recipes';

interface Auto { merge: number; minLen: number; maxLen: number; max: number; skip?: number }
interface SrcSpec { file: string; perspective: Take['perspective']; auto?: Auto; segments?: [number, number][]; loop?: { at: number | 'best'; len: number; from?: number; to?: number }; noHum?: boolean }
interface SoundSpec { family: string; gain: number; loop?: boolean; sources: SrcSpec[] }
interface Fetched { file: string; url: string; item: string; author: string; licence: string; page: string; date: string; title?: string; licenceId?: Licence }
interface MusicSpec { mood: Mood[]; file: string; title: string; gain?: number; bpm?: number }

const OUT = 'public/assets/audio';
const RAW = 'assets-src/audio/raw';
const port = 5291;
const only = process.argv.find((a) => a.startsWith('only='))?.slice(5).split(',') ?? null;
const cuts = JSON.parse(readFileSync('assets-src/audio/cuts.json', 'utf8')) as { defaults: { notch: number[]; highpass: number; bitrate: number }; sounds: Record<string, SoundSpec> };
const music = existsSync('assets-src/audio/music.json') ? (JSON.parse(readFileSync('assets-src/audio/music.json', 'utf8')) as { tracks: MusicSpec[] }).tracks : [];
const analysis = JSON.parse(readFileSync(`${RAW}/analysis.json`, 'utf8')) as Record<string, { seconds: number; onsets: number[]; stats: { floorDb: number } }>;
const rawAnalysis = analysis;
const fetched = JSON.parse(readFileSync(`${RAW}/fetched.json`, 'utf8')) as Fetched[];

/** Group onsets closer than `merge` and turn each group into [start, end) up to the next group. */
function autoSegments(path: string, a: Auto): [number, number][] {
  const an = analysis[path];
  if (!an) throw new Error(`no analysis for ${path}`);
  const groups: number[] = [];
  for (const t of an.onsets) if (!groups.length || t - groups[groups.length - 1] >= a.merge) groups.push(t);
  const segs: [number, number][] = [];
  groups.forEach((t, i) => {
    const end = Math.min(i + 1 < groups.length ? groups[i + 1] - 0.02 : an.seconds, t + a.maxLen);
    if (end - t >= a.minLen) segs.push([t, end]);
  });
  return segs.slice(a.skip ?? 0, (a.skip ?? 0) + a.max);
}

function sourceKey(path: string, sources: Record<string, Source>): string {
  const f = fetched.find((e) => e.file === path);
  if (!f) throw new Error(`not in fetched.json: ${path}`);
  const key = `S${String(fetched.indexOf(f) + 1).padStart(3, '0')}`;
  const licence: Licence = f.licenceId ?? (f.licence.startsWith('CC0') ? 'CC0-1.0' : f.licence.startsWith('PD-USGov') ? 'PD-USGov' : (() => { throw new Error(`unmapped licence ${f.licence}`); })());
  sources[key] = { title: f.title ?? `${f.item}: ${path.split('/').pop()}`, author: f.author, licence, page: f.page, url: f.url, fetched: f.date };
  return key;
}

const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXE });
const page = await browser.newPage();
await page.goto(`http://localhost:${port}/assets-src/audio/tools/prep.html`, { waitUntil: 'domcontentloaded', timeout: 180000 });
await page.waitForFunction(() => document.title === 'audio-prep-ready', null, { timeout: 120000 });
const url = (p: string): string => `/${p.split('/').map(encodeURIComponent).join('/')}`;
type Prep = { oggB64: string; seconds: number; lufs: number; stats: { peakDb: number; clipped: number; floorDb: number } };
const run = (op: Record<string, unknown>): Promise<Prep> => page.evaluate((o) => (window as unknown as { audioPrep: { prep(o: unknown): Promise<Prep> } }).audioPrep.prep(o), op);
const best = (p: string, l: NonNullable<SrcSpec['loop']>): Promise<number> => page.evaluate(([u, len, from, to]) => (window as unknown as { audioPrep: { bestLoop(u: string, l: number, f: number, t: number): Promise<number> } }).audioPrep.bestLoop(u, len, from, to), [url(p), l.len, l.from ?? 0, l.to ?? 1e9] as const);

const prev: AudioManifest = existsSync(`${OUT}/manifest.json`) ? JSON.parse(readFileSync(`${OUT}/manifest.json`, 'utf8')) : { version: 1, sounds: {}, music: {}, sources: {} };
const sounds: Record<string, SoundEntry> = only ? { ...prev.sounds } : {};
const sources: Record<string, Source> = {};
const report: string[] = [];
let bytes = 0;
mkdirSync(`${OUT}/sfx`, { recursive: true });
mkdirSync(`${OUT}/music`, { recursive: true });

for (const [id, spec] of Object.entries(cuts.sounds)) {
  if (only && !only.includes(id)) continue;
  const takes: Take[] = [];
  for (const s of spec.sources) {
    const path = `${RAW}/${s.file}`;
    const src = sourceKey(path, sources);
    const hum = s.noHum ? { notch: [], highpass: 25 } : { notch: cuts.defaults.notch, highpass: cuts.defaults.highpass };
    const ops: Record<string, unknown>[] = [];
    if (s.loop) {
      const at = s.loop.at === 'best' ? await best(path, s.loop) : s.loop.at;
      ops.push({ mode: 'loop', at, len: s.loop.len });
    } else for (const [a, b] of s.segments ?? autoSegments(path, s.auto!)) ops.push({ mode: 'take', at: a, until: b, maxLen: b - a + 0.01 });
    for (const op of ops) {
      const n = takes.length;
      const file = `sfx/${id}_${n}.ogg`;
      const r = await run({ ...op, ...hum, url: url(path), bitrate: cuts.defaults.bitrate, tags: [`TITLE=${id} ${n}`, 'LICENSE=see CREDITS.md'] });
      // Noise floor is judged on the whole raw recording (a short take is all signal, no gaps).
      const rawFloor = rawAnalysis[path]?.stats.floorDb ?? -99;
      const bad = r.stats.clipped > 40 ? 'clipped' : !spec.loop && rawFloor > -30 ? 'noisy' : r.seconds < 0.15 ? 'too short' : '';
      report.push(`${bad ? 'REJECT ' + bad.padEnd(9) : 'ok'.padEnd(17)} ${file.padEnd(26)} ${r.seconds.toFixed(2)}s floor ${r.stats.floorDb.toFixed(0)} clip ${r.stats.clipped}  <- ${s.file} ${JSON.stringify(op)}`);
      if (bad) continue;
      const buf = Buffer.from(r.oggB64, 'base64');
      writeFileSync(`${OUT}/${file}`, buf);
      bytes += buf.length;
      takes.push({ file, gain: 1, perspective: s.perspective, source: src });
    }
  }
  if (takes.length) sounds[id] = { family: spec.family, gain: spec.gain, loop: !!spec.loop, takes };
}

const tracks: Partial<Record<Mood, Track[]>> = only ? { ...prev.music } as Partial<Record<Mood, Track[]>> : {};
for (const [i, m] of music.entries()) {
  if (only && !m.mood.some((md) => only.includes(`music:${md}`))) continue;
  const path = `${RAW}/${m.file}`;
  if (!existsSync(path)) { report.push(`MISSING music ${m.file}`); continue; }
  const src = sourceKey(path, sources);
  const file = `music/track_${i}.ogg`;
  const r = await run({ mode: 'track', url: url(path), stereo: true, peakDb: -1, highpass: 25, bitrate: 80000, tags: [`TITLE=${m.title}`] });
  const buf = Buffer.from(r.oggB64, 'base64');
  writeFileSync(`${OUT}/${file}`, buf);
  bytes += buf.length;
  // Tracks play at about -20 LUFS (the generator's level), never boosted more than 2x.
  const lufsGain = Math.min(2, Math.pow(10, (-20 - r.lufs) / 20));
  for (const md of m.mood) (tracks[md] ??= []).push({ file, title: m.title, gain: Math.round((m.gain ?? 1) * lufsGain * 1000) / 1000, seconds: Math.round(r.seconds * 10) / 10, ...(m.bpm ? { bpm: m.bpm } : {}), source: src });
  report.push(`ok music ${file} ${r.seconds.toFixed(1)}s ${r.lufs.toFixed(1)} LUFS ${(buf.length / 1e6).toFixed(2)} MB <- ${m.file}`);
}
await browser.close();

// Keep sources of entries carried over from a previous partial run.
for (const e of [...Object.values(sounds).flatMap((s) => s.takes), ...Object.values(tracks).flat()]) if (!sources[e.source] && prev.sources[e.source]) sources[e.source] = prev.sources[e.source];
const manifest: AudioManifest = { version: 1, sounds, music: tracks, sources };
const problems = validateManifest(manifest, SOUND_IDS);
writeFileSync(`${OUT}/manifest.json`, `${JSON.stringify(manifest, null, 1)}\n`);
writeFileSync(`${OUT}/CREDITS.md`, credits(manifest));
const srcLines = ['# Raw audio sources (5.1)', '', 'Every raw download, where it came from and under which licence (licence checked on the page / item metadata before download). Raw files live in `assets-src/audio/raw/` (git-ignored; re-fetch with `assets-src/audio/tools/fetch*.mjs`). Shipped files: `public/assets/audio/` (see `CREDITS.md` there).', '', '| Raw file | URL | Author | Licence | Page | Fetched |', '|---|---|---|---|---|---|'];
for (const f of fetched) srcLines.push(`| \`${f.file.replace(`${RAW}/`, '')}\` | ${f.url} | ${f.author} | ${f.licence} | ${f.page} | ${f.date} |`);
writeFileSync('assets-src/audio/SOURCES.md', `${srcLines.join('\n')}\n`);
console.log(report.join('\n'));
console.log(`WROTE ${(bytes / 1e6).toFixed(2)} MB this run; manifest problems: ${problems.length ? problems.join('; ') : 'none'}`);
