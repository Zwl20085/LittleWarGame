// Fetch the ambience field recordings from BigSoundBank. Each page must state "CC0 (public domain)"
// (checked before the download); the file link is read from the page (FLAC if offered, else the
// WAV). Files are data only (never executed). Usage: node assets-src/audio/tools/fetch-amb.mjs
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const BUDGET = 450e6;
const PAGES = [
  ['0908', 'wind-in-tall-grass'], ['1097', 'wind-in-a-cornfield'], ['1452', 'strong-wind-and-trees-3'], ['0625', 'strong-wind-in-a-village'],
  ['0097', 'countryside'], ['0999', 'birds-waking-3'], ['1354', 'small-stream-4'], ['2754', 'mountain-stream-1'],
  ['2968', 'outside-talks-1'], ['2728', 'outdoor-market-1'], ['2749', 'forest-4'],
];
const logPath = 'assets-src/audio/raw/fetched.json';
const log = existsSync(logPath) ? JSON.parse(readFileSync(logPath, 'utf8')) : [];
const today = new Date().toISOString().slice(0, 10);
const dir = 'assets-src/audio/raw/bigsoundbank-amb';
mkdirSync(dir, { recursive: true });
let spent = 0;
for (const [id, slug] of PAGES) {
  const page = `https://bigsoundbank.com/${slug}-s${id}.html`;
  const res = await fetch(page, { headers: { 'user-agent': UA } });
  const html = await res.text();
  if (!res.ok || !html.includes('CC0 (public domain)')) { console.log(`SKIP ${page}: ${res.status} no CC0 statement`); continue; }
  const title = (html.match(/<title>([^<]*)<\/title>/) ?? [])[1]?.replace(/\s*—.*$/, "").trim() ?? slug;
  const flac = `https://bigsoundbank.com/UPLOAD/flac/${id}.flac`;
  const wav = `https://bigsoundbank.com/UPLOAD/bwf-en/${id}.wav`;
  const url = html.includes(flac) ? flac : html.includes(wav) ? wav : null;
  if (!url) { console.log(`SKIP ${page}: no FLAC/WAV link`); continue; }
  const out = `${dir}/${id}-${slug}.${url.endsWith('.flac') ? 'flac' : 'wav'}`;
  if (existsSync(out)) { console.log(`HAVE ${out}`); continue; }
  const r = await fetch(url, { headers: { 'user-agent': UA } });
  const len = Number(r.headers.get('content-length') ?? 0);
  if (spent + len > BUDGET) { console.log(`BUDGET STOP before ${url} (${(len / 1e6).toFixed(1)} MB)`); break; }
  const buf = Buffer.from(await r.arrayBuffer());
  const magic = buf.subarray(0, 4).toString();
  if (!r.ok || (magic !== 'fLaC' && magic !== 'RIFF')) { console.log(`FAIL ${r.status} ${url} magic ${magic}`); continue; }
  writeFileSync(out, buf);
  spent += buf.length;
  log.push({ file: out, url, item: slug, title: `BigSoundBank: ${title.replace(/\s*[-|].*$/, '')}`, author: 'Joseph Sardin (BigSoundBank)', licence: 'CC0 1.0 (page: "CC0 (public domain)"; https://bigsoundbank.com/licenses.html)', page, date: today, bytes: buf.length });
  writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`);
  console.log(`OK ${(buf.length / 1e6).toFixed(1)} MB ${out}  "${title}"`);
}
console.log(`SPENT ${(spent / 1e6).toFixed(1)} MB`);
