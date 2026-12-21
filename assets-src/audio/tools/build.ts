/**
 * Build the shipped recorded effects from assets-src/audio/takes.json (reviewed cut list):
 * cut, clean, measure every candidate take (review/takes.json + a 16-bit WAV per take for the
 * contact sheets), ship only takes without flags (or with an explicit, noted acceptance),
 * encode to Opus, and write manifest.json (music entries carried over), CREDITS.md and
 * SOURCES.md. Then `python assets-src/audio/tools/sheets.py` draws the contact sheets.
 *
 *   npx vite --config .probe/5.1/audio/tools/vite.render.config.mjs   (port 5291)
 *   BROWSER_EXE=<chromium> npx vite-node assets-src/audio/tools/build.ts [only=id,id]
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { noiseFloorDb } from '../../../src/audio/samples/analysis/events';
import { monoOf } from '../../../src/audio/samples/analysis/edit';
import { features, outlierScores, reviewTake, REVIEW, type Nature, type TakeReview } from '../../../src/audio/samples/analysis/review';
import { credits, validateManifest, type AudioManifest, type Licence, type SoundEntry, type Source, type Take } from '../../../src/audio/samples/manifest';
import { SOUND_IDS } from '../../../src/audio/recipes';
import { cleaned, composeBed, loopCut, oneShot, type Cut, type LoopSpec, type TakeSpec } from './cutTake';
import { RAW, Tool, writeWav, type Pcm } from './lib';

interface SrcSpec { file: string; perspective: Take['perspective']; takes?: TakeSpec[]; loop?: LoopSpec; noHum?: boolean; accept?: Record<string, string> }
interface ComposeSpec { len: number; seed: number; reverb?: number; layers: { from: string; perspective?: string; count: number; dist: [number, number]; gainDb: number }[] }
interface SoundSpec { family: string; gain: number; loop?: boolean; stereo?: boolean; cap: number; nature?: Omit<Nature, 'loop'>; sources?: SrcSpec[]; compose?: ComposeSpec[] }
interface Fetched { file: string; url: string; item: string; author: string; licence: string; page: string; date: string; title?: string; licenceId?: Licence; dropped?: string }
interface Row { id: string; k: number; srcIndex: number; family: string; file: string; perspective: string; t0: number; t1: number; endReason: string; note: string; outlier: number; ships: boolean; accepted?: string; review: TakeReview; wav: string; ogg?: string; bytes?: number }

const OUT = 'public/assets/audio';
const SOFT_FLAGS = ['chopped-tail', 'outlier'];
/** Informational flags: shown on the sheets, never a reason to reject. */
const INFO_FLAGS = ['long-fade'];
const REV = '.probe/5.1/audio/review';
const only = process.argv.find((a) => a.startsWith('only='))?.slice(5).split(',') ?? null;
const spec = JSON.parse(readFileSync('assets-src/audio/takes.json', 'utf8')) as { defaults: { notch: number[]; highpass: number; bitrate: number; bitrateStereo: number }; sounds: Record<string, SoundSpec> };
const fetched = JSON.parse(readFileSync(`${RAW}/fetched.json`, 'utf8')) as Fetched[];
const prev: AudioManifest = existsSync(`${OUT}/manifest.json`) ? JSON.parse(readFileSync(`${OUT}/manifest.json`, 'utf8')) : { version: 1, sounds: {}, music: {}, sources: {} };
const prevRows: Row[] = existsSync(`${REV}/takes.json`) ? JSON.parse(readFileSync(`${REV}/takes.json`, 'utf8')) : [];

function sourceKey(path: string, sources: Record<string, Source>): string {
  const f = fetched.find((e) => e.file === path);
  if (!f) throw new Error(`not in fetched.json: ${path}`);
  const key = `S${String(fetched.indexOf(f) + 1).padStart(3, '0')}`;
  const licence: Licence = f.licenceId ?? (f.licence.startsWith('CC0') ? 'CC0-1.0' : f.licence.startsWith('PD-USGov') ? 'PD-USGov' : (() => { throw new Error(`unmapped licence ${f.licence}`); })());
  sources[key] = { title: f.title ?? `${f.item}: ${path.split('/').pop()}`, author: f.author, licence, page: f.page, url: f.url, fetched: f.date };
  return key;
}

const tool = await Tool.open();
const pcmCache = new Map<string, { p: Pcm; floor: number }>();
async function load(file: string, noHum: boolean): Promise<{ p: Pcm; floor: number }> {
  const key = `${file}|${noHum}`;
  let v = pcmCache.get(key);
  if (!v) {
    const raw = await tool.decode(`${RAW}/${file}`);
    const p = cleaned(raw, noHum ? 25 : spec.defaults.highpass, noHum ? [] : spec.defaults.notch);
    v = { p, floor: noiseFloorDb(monoOf(p.chs), p.sr) };
    pcmCache.set(key, v);
  }
  return v;
}

interface Cand { cut: Cut; src: SrcSpec; floor: number; accepted?: string; srcIndex: number }

async function candidates(id: string, s: SoundSpec, shipped: Map<string, Float32Array[]>): Promise<Cand[]> {
  const out: Cand[] = [];
  for (const src of s.sources ?? []) {
    const { p, floor } = await load(src.file, !!src.noHum);
    if (src.loop) out.push({ cut: loopCut(p, src.loop, !!s.stereo, !!(s.nature?.ambience || s.nature?.sparse)), src, floor, srcIndex: 0 });
    for (const [k, t] of (src.takes ?? []).entries()) out.push({ cut: oneShot(p, floor, t, s.cap, !!s.stereo, !!s.nature?.sustained), src, floor, accepted: src.accept?.[String(k)], srcIndex: k });
  }
  for (const [ci, c] of (s.compose ?? []).entries()) {
    const all = c.layers.map((l) => ({ from: l.from, takes: (shipped.get(l.from) ?? []), count: l.count, dist: l.dist, gainDb: l.gainDb }));
    for (const l of all) if (!l.takes.length) console.log(`WARN ${id}: compose layer ${l.from} has no shipped takes (skipped)`);
    const layers = all.filter((l) => l.takes.length);
    if (!layers.length) throw new Error(`${id}: compose has no material`);
    const chs = composeBed(48000, c.len, layers, c.seed, c.reverb);
    let pk = 0;
    for (const ch of chs) for (const v of ch) pk = Math.max(pk, Math.abs(v));
    const g = Math.pow(10, -1 / 20) / Math.max(1e-9, pk);
    const src: SrcSpec = { file: `compose:${layers.map((l) => l.from).join('+')}`, perspective: 'distant' };
    out.push({ cut: { chs: chs.map((ch) => ch.map((v) => v * g)), t0: 0, t1: c.len, gainDb: 20 * Math.log10(g), endReason: `composed seed ${c.seed}`, fadeOut: 0, note: `composed: ${layers.map((l) => `${l.count}x ${l.from} @${l.dist.join('-')} m`).join(', ')}` }, src, floor: -90, srcIndex: ci });
    void ci;
  }
  return out;
}

const sounds: Record<string, SoundEntry> = only ? { ...prev.sounds } : {};
const sources: Record<string, Source> = {};
const rows: Row[] = only ? prevRows.filter((r) => !only.includes(r.id)) : [];
const shipped = new Map<string, Float32Array[]>();
mkdirSync(`${OUT}/sfx`, { recursive: true });
mkdirSync(`${REV}/wav`, { recursive: true });
if (!only) for (const f of readdirSync(`${OUT}/sfx`)) if (f.endsWith('.ogg')) rmSync(`${OUT}/sfx/${f}`);
if (!only) for (const f of readdirSync(`${REV}/wav`)) if (f.endsWith('.wav')) rmSync(`${REV}/wav/${f}`);

const needed = only ? new Set([...only, ...only.flatMap((i) => (spec.sounds[i]?.compose ?? []).flatMap((c) => c.layers.map((l) => l.from)))]) : null;
for (const [id, s] of Object.entries(spec.sounds)) {
  if (needed && !needed.has(id)) continue;
  const cands = await candidates(id, s, shipped);
  if (only && !only.includes(id)) {
    // Still needed as compose material: keep the shipped mono takes in memory.
    const okRows = new Set(prevRows.filter((r) => r.id === id && r.ships).map((r) => r.k));
    shipped.set(id, cands.filter((_, k) => okRows.has(k)).map((c) => monoOf(c.cut.chs)));
    continue;
  }
  for (const f of readdirSync(`${OUT}/sfx`)) if (f.startsWith(`${id}_`)) rmSync(`${OUT}/sfx/${f}`);
  const nature: Nature = { loop: !!s.loop, ...(s.nature ?? {}) };
  const reviews = cands.map((c) => reviewTake(c.cut.chs, 48000, nature, c.floor + c.cut.gainDb, s.loop ? undefined : c.cut.fadeOut));
  // Outliers are judged among the events of one recording (other event classes in the same reel).
  const group = cands.map((c) => c.src.file);
  const outl = new Array<number>(cands.length).fill(0);
  for (const pv of new Set(group)) {
    const idx = cands.map((_, i) => i).filter((i) => group[i] === pv && !s.loop);
    outlierScores(idx.map((i) => features(monoOf(cands[i].cut.chs), 48000))).forEach((v, j) => { outl[idx[j]] = v; });
  }
  const takes: Take[] = [];
  const kept: Float32Array[] = [];
  for (const [k, c] of cands.entries()) {
    const flags = [...reviews[k].flags, ...(outl[k] > REVIEW.outlier ? ['outlier'] : [])];
    const review = { ...reviews[k], flags };
    // A noted acceptance can only overrule soft flags (truncated tail, odd one out), never speech, tones, extra onsets, noise.
    const hard = flags.filter((f) => !INFO_FLAGS.includes(f));
    const ships = hard.length === 0 || (!!c.accepted && hard.every((f) => SOFT_FLAGS.includes(f)));
    const wav = `wav/${id}_${k}.wav`;
    writeWav(`${REV}/${wav}`, { sr: 48000, chs: c.cut.chs });
    const row: Row = { id, k, srcIndex: c.srcIndex, family: s.family, file: c.src.file, perspective: c.src.perspective, t0: +c.cut.t0.toFixed(3), t1: +c.cut.t1.toFixed(3), endReason: c.cut.endReason, note: c.cut.note, outlier: +outl[k].toFixed(2), ships, accepted: c.accepted, review, wav };
    if (ships) {
      const n = takes.length;
      const file = `sfx/${id}_${n}.ogg`;
      const stereo = c.cut.chs.length > 1;
      const enc = await tool.encode({ sr: 48000, chs: c.cut.chs }, stereo ? spec.defaults.bitrateStereo : spec.defaults.bitrate, [`TITLE=${id} ${n}`, 'LICENSE=see CREDITS.md']);
      writeFileSync(`${OUT}/${file}`, enc.ogg);
      const srcKey = c.src.file.startsWith('compose:') ? null : sourceKey(`${RAW}/${c.src.file}`, sources);
      takes.push({ file, gain: 1, perspective: c.src.perspective, source: srcKey ?? 'COMPOSED' });
      kept.push(monoOf(c.cut.chs));
      row.ogg = file;
      row.bytes = enc.ogg.length;
    }
    rows.push(row);
    console.log(`${ships ? (c.accepted ? 'ACCEPT' : 'ship  ') : 'REJECT'} ${id}_${k} ${review.seconds.toFixed(2)}s on ${review.onsets} pre ${review.preRollMs.toFixed(0)}ms tail ${review.tailDb.toFixed(0)}/${review.tailAboveFloorDb.toFixed(0)}fl out ${outl[k].toFixed(1)} ${flags.join(',')} ${c.cut.endReason} <- ${c.src.file.split('/').pop()} @${c.cut.t0.toFixed(2)}`);
  }
  shipped.set(id, kept);
  if (takes.length) sounds[id] = { family: s.family, gain: s.gain, loop: !!s.loop, takes };
  else delete sounds[id];
}
await tool.close();

// Composed beds credit the recordings they were built from.
for (const [id, e] of Object.entries(sounds)) {
  const s = spec.sounds[id];
  if (!e.takes.some((t) => t.source === 'COMPOSED')) continue;
  const from = s.compose![0].layers.map((l) => l.from);
  const srcKey = sounds[from[0]]?.takes[0]?.source;
  sounds[id] = { ...e, takes: e.takes.map((t) => (t.source === 'COMPOSED' ? { ...t, source: srcKey ?? t.source } : t)) };
}
for (const e of [...Object.values(sounds).flatMap((s) => s.takes), ...Object.values(prev.music).flat()]) if (e && !sources[e.source] && prev.sources[e.source]) sources[e.source] = prev.sources[e.source];
const manifest: AudioManifest = { version: 1, sounds, music: prev.music, sources };
const problems = validateManifest(manifest, SOUND_IDS);
writeFileSync(`${OUT}/manifest.json`, `${JSON.stringify(manifest, null, 1)}\n`);
writeFileSync(`${OUT}/CREDITS.md`, credits(manifest));
writeFileSync(`${REV}/takes.json`, `${JSON.stringify(rows, null, 1)}\n`);
const srcLines = ['# Raw audio sources (5.1)', '', 'Every raw download, where it came from and under which licence (licence checked on the page / item metadata before download). Raw files live in `assets-src/audio/raw/` (git-ignored; re-fetch with `assets-src/audio/tools/fetch*.mjs`). Shipped files: `public/assets/audio/` (see `CREDITS.md` there).', '', '| Raw file | URL | Author | Licence | Page | Fetched |', '|---|---|---|---|---|---|'];
for (const f of fetched) srcLines.push(`| \`${f.file.replace(`${RAW}/`, '')}\` | ${f.url} | ${f.author} | ${f.licence} | ${f.page} | ${f.date} |`);
const dropped = fetched.filter((f) => f.dropped);
if (dropped.length) srcLines.push('', '## Downloaded but not shipped', '', ...dropped.map((f) => `- \`${f.file.replace(`${RAW}/`, '')}\`: ${f.dropped}`));
writeFileSync('assets-src/audio/SOURCES.md', `${srcLines.join('\n')}\n`);
const sfxBytes = rows.reduce((a, r) => a + (r.bytes ?? 0), 0);
console.log(`ROWS ${rows.length} shipped ${rows.filter((r) => r.ships).length}; sfx ${(sfxBytes / 1e6).toFixed(2)} MB; manifest problems: ${problems.length ? problems.join('; ') : 'none'}`);
