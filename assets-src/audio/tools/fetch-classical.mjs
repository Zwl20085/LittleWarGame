// Fetch the in-game classical pieces from the Musopen Kickstarter recordings on archive.org. The item's
// licenseurl must be the Public Domain Mark before any file is fetched (the project bought the recordings
// and released them to the public domain; the works themselves are out of copyright). Data only, never executed.
//   node assets-src/audio/tools/fetch-classical.mjs
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const ITEM = 'MusopenCollectionAsFlac';
const PDM = 'http://creativecommons.org/publicdomain/mark/1.0/';
const DIR = 'assets-src/audio/raw/musopen';
const LOG = 'assets-src/audio/raw/fetched.json';
const pieces = JSON.parse(readFileSync('assets-src/audio/music.json', 'utf8')).tracks.filter((t) => t.item === ITEM);
const meta = await (await fetch(`https://archive.org/metadata/${ITEM}`, { headers: { 'user-agent': UA } })).json();
if (meta.metadata?.licenseurl !== PDM) throw new Error(`licence changed: ${meta.metadata?.licenseurl}`);
mkdirSync(DIR, { recursive: true });
const log = JSON.parse(readFileSync(LOG, 'utf8'));
for (const p of pieces) {
  const entry = meta.files.find((f) => f.name === p.name);
  const out = `assets-src/audio/raw/${p.file}`;
  if (!entry) { console.log(`MISSING ${p.name}`); continue; }
  if (existsSync(out)) { console.log(`HAVE ${out}`); continue; }
  const url = `https://archive.org/download/${ITEM}/${p.name.split('/').map(encodeURIComponent).join('/')}`;
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  const buf = Buffer.from(await res.arrayBuffer());
  if (!res.ok || buf.length !== Number(entry.size) || buf.subarray(0, 4).toString() !== 'fLaC') { console.log(`FAIL ${res.status} ${url} ${buf.length}`); continue; }
  writeFileSync(out, buf);
  log.push({ file: out, url, item: ITEM, title: p.title, author: `${p.performer} (Musopen Kickstarter recordings)`, licence: 'Public Domain Mark 1.0 (item metadata licenseurl)', licenceId: 'PD', page: `https://archive.org/details/${ITEM}`, date: new Date().toISOString().slice(0, 10), bytes: buf.length });
  writeFileSync(LOG, `${JSON.stringify(log, null, 2)}\n`);
  console.log(`OK ${(buf.length / 1e6).toFixed(1)} MB ${out}`);
}
