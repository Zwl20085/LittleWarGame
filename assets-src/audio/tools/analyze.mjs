// Analyse every raw file (duration, rate, channels, clipping, noise floor, onsets) in the browser tool.
// Needs the render dev server (vite --config .probe/5.1/audio/tools/vite.render.config.mjs) and BROWSER_EXE.
import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const port = process.argv[2] ?? '5291';
const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = walk('assets-src/audio/raw').filter((f) => /\.(wav|flac|mp3|ogg)$/i.test(f)).map((f) => f.replace(/\\/g, '/'));
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXE });
const page = await browser.newPage();
await page.goto(`http://localhost:${port}/assets-src/audio/tools/prep.html`, { waitUntil: 'domcontentloaded', timeout: 180000 });
await page.waitForFunction(() => document.title === 'audio-prep-ready', null, { timeout: 120000 });
const out = {};
for (const f of files) {
  try {
    out[f] = await page.evaluate((u) => window.audioPrep.analyze(u), `/${f.split('/').map(encodeURIComponent).join('/')}`);
    const a = out[f];
    console.log(`${a.seconds.toFixed(1).padStart(6)}s ${a.rate} ch${a.channels} peak ${a.stats.peakDb.toFixed(1)} clip ${a.stats.clipped} floor ${a.stats.floorDb.toFixed(0)} loud ${a.stats.loudDb.toFixed(0)} onsets ${a.onsets.length}  ${f.split('/').slice(-1)[0]}`);
  } catch (e) { console.log(`FAIL ${f}: ${e.message.split('\n')[0]}`); }
}
writeFileSync('assets-src/audio/raw/analysis.json', `${JSON.stringify(out, null, 1)}\n`);
await browser.close();
