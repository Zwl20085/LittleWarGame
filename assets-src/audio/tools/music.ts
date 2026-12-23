/**
 * Build the shipped music from assets-src/audio/music.json: stereo Opus in the browser tool, one
 * file per piece, playlists and sources in manifest.json, CREDITS.md and SOURCES.md. The effects
 * in the manifest are left as they are. Files no playlist uses are deleted.
 *
 *   npx vite --config .probe/5.1/audio/tools/vite.render.config.mjs   (port 5291)
 *   BROWSER_EXE=<chromium> npx vite-node --config .probe/5.1/audio/tools/vite.render.config.mjs assets-src/audio/tools/music.ts
 * (the config turns file watching off: scanning .probe takes minutes)
 */
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { SOUND_IDS } from '../../../src/audio/recipes';
import { credits, validateManifest, type AudioManifest, type Mood, type Source, type Track } from '../../../src/audio/samples/manifest';
import { RAW, Tool } from './lib';
import { addSource, readFetched, writeSources } from './sources';

interface Piece { mood: Mood[]; out: string; file: string; title: string }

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
for (const p of pieces) {
  const source = addSource(`${RAW}/${p.file}`, fetched, sources);
  const r = await tool.track(`${RAW}/${p.file}`, BITRATE, [`TITLE=${p.title}`, 'LICENSE=see CREDITS.md']);
  const file = `music/${p.out}.ogg`;
  writeFileSync(`${OUT}/${file}`, r.ogg);
  total += r.ogg.length;
  const gain = Math.min(2, 10 ** (Math.min(TARGET_LUFS - r.lufs, LOUDEST_LUFS - r.loudest) / 20));
  const track: Track = { file, title: p.title, gain: Math.round(gain * 1000) / 1000, seconds: Math.round(r.seconds * 10) / 10, source };
  for (const m of p.mood) (music[m] ??= []).push(track);
  console.log(`${file} ${track.seconds} s ${r.lufs.toFixed(1)} LUFS, loudest ${r.loudest.toFixed(1)}, gain ${track.gain}, ${(r.ogg.length / 1e6).toFixed(2)} MB`);
}
await tool.close();

const manifest: AudioManifest = { version: 1, sounds: prev.sounds, music, sources };
const problems = validateManifest(manifest, SOUND_IDS);
if (problems.length) throw new Error(problems.join('; '));
const used = new Set(pieces.map((p) => `${p.out}.ogg`));
for (const f of readdirSync(`${OUT}/music`)) if (!used.has(f)) rmSync(`${OUT}/music/${f}`);
writeFileSync(`${OUT}/manifest.json`, `${JSON.stringify(manifest, null, 1)}\n`);
writeFileSync(`${OUT}/CREDITS.md`, credits(manifest));
writeSources(fetched);
console.log(`WROTE ${(total / 1e6).toFixed(2)} MB of music`);
