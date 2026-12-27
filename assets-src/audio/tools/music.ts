/**
 * Build the shipped music from assets-src/audio/music.json: stereo Opus in the browser tool, one
 * file per piece, playlists and sources in manifest.json, CREDITS.md and SOURCES.md. The effects
 * in the manifest are left as they are; so is a piece whose raw file is not on this machine. Files no playlist uses are deleted.
 *
 *   npx vite --port 5291
 *   BROWSER_EXE=<chromium> npx vite-node assets-src/audio/tools/music.ts
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { SOUND_IDS } from '../../../src/audio/sounds';
import { credits, validateManifest, type AudioManifest, type Mood, type Source, type Track } from '../../../src/audio/samples/manifest';
import { RAW, Tool } from './lib';
import { addSource, readFetched, writeSources } from './sources';

interface Piece { mood: Mood[]; out: string; file: string; title: string; zh: string }

const OUT = 'public/assets/audio';
/** Stereo music at the game's low level: transparent enough at this rate, about 0.47 MB a minute. */
const BITRATE = 64000;
/** Loudness a piece plays at before the bus: on average, and at most in its loudest 10 s. */
const TARGET_LUFS = -20;
const LOUDEST_LUFS = -15;

const pieces = (JSON.parse(readFileSync('assets-src/audio/music.json', 'utf8')) as { tracks: Piece[] }).tracks;
const prev = JSON.parse(readFileSync(`${OUT}/manifest.json`, 'utf8')) as AudioManifest;
const fetched = readFetched();
const music: Partial<Record<Mood, Track[]>> = {};
const sources: Record<string, Source> = {};
for (const e of Object.values(prev.sounds)) for (const t of e.takes) sources[t.source] = prev.sources[t.source];

const tool = await Tool.open();
let total = 0;
const earlier = new Map(Object.values(prev.music).flatMap((l) => l ?? []).map((t) => [t.file, t]));
for (const t of earlier.values()) sources[t.source] = prev.sources[t.source];
for (const p of pieces) {
  const kept = earlier.get(`music/${p.out}.ogg`);
  if (kept && !existsSync(`${RAW}/${p.file}`)) {
    for (const m of p.mood) (music[m] ??= []).push({ ...kept, title: p.title, zh: p.zh });
    continue;
  }
  if (!existsSync(`${RAW}/${p.file}`)) {
    console.log(`NOT FETCHED ${p.out}`);
    continue;
  }
  const source = addSource(`${RAW}/${p.file}`, fetched, sources);
  const r = await tool.track(`${RAW}/${p.file}`, BITRATE, [`TITLE=${p.title}`, 'LICENSE=see CREDITS.md']);
  const file = `music/${p.out}.ogg`;
  writeFileSync(`${OUT}/${file}`, r.ogg);
  total += r.ogg.length;
  const gain = Math.min(2, 10 ** (Math.min(TARGET_LUFS - r.lufs, LOUDEST_LUFS - r.loudest) / 20));
  const track: Track = { file, title: p.title, zh: p.zh, gain: Math.round(gain * 1000) / 1000, seconds: Math.round(r.seconds * 10) / 10, source };
  for (const m of p.mood) (music[m] ??= []).push(track);
  console.log(`${file} ${track.seconds} s ${r.lufs.toFixed(1)} LUFS, loudest ${r.loudest.toFixed(1)}, gain ${track.gain}, ${(r.ogg.length / 1e6).toFixed(2)} MB`);
}
await tool.close();

const usedSources = new Set([...Object.values(prev.sounds).flatMap((e) => e.takes), ...Object.values(music).flat()].map((t) => t.source));
for (const k of Object.keys(sources)) if (!usedSources.has(k)) delete sources[k];

const manifest: AudioManifest = { version: 1, sounds: prev.sounds, music, sources };
const problems = validateManifest(manifest, SOUND_IDS);
if (problems.length) throw new Error(problems.join('; '));
const used = new Set(pieces.map((p) => `${p.out}.ogg`));
for (const f of readdirSync(`${OUT}/music`)) if (!used.has(f)) rmSync(`${OUT}/music/${f}`);
writeFileSync(`${OUT}/manifest.json`, `${JSON.stringify(manifest, null, 1)}\n`);
writeFileSync(`${OUT}/CREDITS.md`, credits(manifest));
writeSources(fetched);
console.log(`WROTE ${(total / 1e6).toFixed(2)} MB of music`);
