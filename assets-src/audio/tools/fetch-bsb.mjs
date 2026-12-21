// Fetch BigSoundBank FLACs (each page must state "CC0 (public domain)"). Usage: node assets-src/audio/tools/fetch-bsb.mjs
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const PAGES = {
  1305: 'dig-with-a-shovel', 2848: 'ww2-trucks-passage-1', 2849: 'ww2-trucks-passage-2', 2850: 'ww2-trucks-passage-3', 1443: 'truck-engine-2',
  3016: 'steam-locomotive-1', 3009: 'steam-locomotive-passage', 3023: 'marching-in-1', 3024: 'marching-in-2',
};
const logPath = 'assets-src/audio/raw/fetched.json';
const log = existsSync(logPath) ? JSON.parse(readFileSync(logPath, 'utf8')) : [];
const today = new Date().toISOString().slice(0, 10);
mkdirSync('assets-src/audio/raw/bigsoundbank', { recursive: true });
for (const [id, slug] of Object.entries(PAGES)) {
  const page = `https://bigsoundbank.com/${slug}-s${id}.html`;
  const html = await (await fetch(page, { headers: { 'user-agent': UA } })).text();
  if (!html.includes('CC0 (public domain)')) { console.log(`SKIP ${page}: no CC0 statement`); continue; }
  const out = `assets-src/audio/raw/bigsoundbank/${id}-${slug}.flac`;
  if (existsSync(out)) continue;
  const url = `https://bigsoundbank.com/UPLOAD/flac/${id}.flac`;
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  const buf = Buffer.from(await res.arrayBuffer());
  if (!res.ok || buf.subarray(0, 4).toString() !== 'fLaC') { console.log(`FAIL ${res.status} ${url}`); continue; }
  writeFileSync(out, buf);
  log.push({ file: out, url, item: slug, author: 'Joseph Sardin (BigSoundBank)', licence: 'CC0 1.0 (page: "CC0 (public domain)"; https://bigsoundbank.com/licenses.html)', page, date: today, bytes: buf.length });
  console.log(`OK ${(buf.length / 1e6).toFixed(1)} MB ${out}`);
}
writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`);
