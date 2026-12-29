// Render listening samples of the game's sound offline, through the real audio graph.
//   node scripts/audio-render.mjs [out dir = media/stats/audio] [job ...]      (no job: list them)
// A WAV per job, and a line with its loudness. BROWSER_EXE picks the Chromium when Playwright has none of its own.
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const [out = 'media/stats/audio', ...jobs] = process.argv.slice(2);
const server = await createServer({ server: { port: 0, watch: null, hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXE });
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('PAGE', e.message));
  page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'error') console.error('PAGE', m.text()); });
  await page.goto(`http://localhost:${server.httpServer.address().port}/src/audio/offline/render.html`);
  await page.waitForFunction(() => document.title === 'audio-render-ready', null, { timeout: 120000 });
  if (!jobs.length) console.log((await page.evaluate(() => window.audioRender.jobs())).join('\n'));
  mkdirSync(out, { recursive: true });
  for (const job of jobs) {
    const { wavB64, ...r } = await page.evaluate((j) => window.audioRender.render(j), job);
    writeFileSync(`${out}/${job}.wav`, Buffer.from(wavB64, 'base64'));
    console.log(JSON.stringify(r));
  }
} finally {
  await browser.close();
  await server.close();
}
