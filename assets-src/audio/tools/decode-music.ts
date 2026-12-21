/**
 * Decode the shipped music tracks (public/assets/audio/music/*.ogg) into the float-WAV decode
 * cache, so the tempo estimate (tempo.py) measures exactly what the game streams (time 0 of the
 * shipped file is the bar grid origin the music deck uses). Prints "<cache wav> <shipped file>".
 *
 *   BROWSER_EXE=<chromium> npx vite-node assets-src/audio/tools/decode-music.ts   (render server on 5291)
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { AudioManifest } from '../../../src/audio/samples/manifest';
import { RAW, Tool } from './lib';

const OUT = 'public/assets/audio';
const m = JSON.parse(readFileSync(`${OUT}/manifest.json`, 'utf8')) as AudioManifest;
const files = [...new Set(Object.values(m.music).flat().map((t) => t.file))];
const tool = await Tool.open();
for (const f of files) {
  const path = `${OUT}/${f}`;
  await tool.decode(path);
  console.log(`${RAW}/_cache/${createHash('sha1').update(path).digest('hex').slice(0, 16)}.wav ${f}`);
}
await tool.close();
