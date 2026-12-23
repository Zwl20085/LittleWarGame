// v4 gap-filling fetch: archive.org USC sound-effect items (licence re-checked per item from its
// metadata: licenseurl must be CC0 1.0 before any file of the item is fetched). FLAC is taken when
// the item offers it (smaller), else the WAV. Each item lands in its own new directory
// assets-src/audio/raw/v4/<item>/; files are data only (decoded, never executed).
// `v5` fetches the list for the sounds that were still synthesised in 5.1.0.
//   node assets-src/audio/tools/fetch-v4.mjs [v5] [dry]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const CC0 = 'https://creativecommons.org/publicdomain/zero/1.0/';
/** Hard cap for this pass (MB), well inside the owner's raw budget. */
const BUDGET = 130e6;
const PASS = process.argv.includes('v5') ? 'v5' : 'v4';
const DIR = `assets-src/audio/raw/${PASS}`;
const LOG = 'assets-src/audio/raw/fetched.json';
const list = JSON.parse(readFileSync('assets-src/audio/fetch-list.json', 'utf8'))[PASS];
const dry = process.argv.includes('dry');
const log = existsSync(LOG) ? JSON.parse(readFileSync(LOG, 'utf8')) : [];
const today = new Date().toISOString().slice(0, 10);
let spent = 0;
for (const [item, names] of Object.entries(list)) {
  const meta = await (await fetch(`https://archive.org/metadata/${item}`, { headers: { 'user-agent': UA } })).json();
  if (meta.metadata?.licenseurl !== CC0) { console.log(`SKIP ${item}: licence ${meta.metadata?.licenseurl}`); continue; }
  for (const base of names) {
    const entry = meta.files.find((x) => x.name === `${base}.flac`) ?? meta.files.find((x) => x.name === `${base}.wav`);
    if (!entry) { console.log(`MISSING ${item}/${base}`); continue; }
    const out = `${DIR}/${item}/${entry.name}`;
    const size = Number(entry.size);
    if (existsSync(out)) { console.log(`HAVE ${out}`); continue; }
    if (spent + size > BUDGET) { console.log(`BUDGET STOP before ${entry.name} (${(size / 1e6).toFixed(1)} MB)`); process.exit(1); }
    spent += size;
    if (dry) { console.log(`WOULD ${(size / 1e6).toFixed(1)} MB ${out}`); continue; }
    const url = `https://archive.org/download/${item}/${encodeURIComponent(entry.name).replace(/%2F/g, '/')}`;
    const res = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'follow' });
    if (!res.ok) { console.log(`FAIL ${res.status} ${url}`); continue; }
    const buf = Buffer.from(await res.arrayBuffer());
    const magic = buf.subarray(0, 4).toString('latin1');
    if (magic !== 'fLaC' && magic !== 'RIFF') { console.log(`NOT AUDIO ${url} (${magic})`); continue; }
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, buf);
    log.push({ file: out, url, item, author: 'USC Cinema / Sunset Editorial sound effects collection (digitised by archive.org)', licence: 'CC0 1.0 (item metadata licenseurl)', page: `https://archive.org/details/${item}`, date: today, bytes: buf.length });
    writeFileSync(LOG, `${JSON.stringify(log, null, 2)}\n`);
    console.log(`OK ${(buf.length / 1e6).toFixed(1)} MB ${out}`);
  }
}
console.log(`${dry ? 'PLANNED' : 'SPENT'} ${(spent / 1e6).toFixed(1)} MB`);
