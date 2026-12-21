// Fetch the raw audio listed in assets-src/audio/fetch-list.json (archive.org items, CC0 checked per item
// from its metadata before any file is fetched). Raw files land in assets-src/audio/raw/<source>/<item>/.
// Files are data only: nothing from raw/ is ever executed. Usage: node assets-src/audio/tools/fetch.mjs
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const CC0 = 'https://creativecommons.org/publicdomain/zero/1.0/';
const LIMIT = 1.5e9;
const list = JSON.parse(readFileSync('assets-src/audio/fetch-list.json', 'utf8'));
const log = existsSync('assets-src/audio/raw/fetched.json') ? JSON.parse(readFileSync('assets-src/audio/raw/fetched.json', 'utf8')) : [];
let total = log.reduce((n, e) => n + e.bytes, 0);
const today = new Date().toISOString().slice(0, 10);
for (const [item, files] of Object.entries(list.archive)) {
  const meta = await (await fetch(`https://archive.org/metadata/${item}`, { headers: { 'user-agent': UA } })).json();
  const lic = meta.metadata.licenseurl;
  if (lic !== CC0) { console.log(`SKIP ${item}: licence ${lic}`); continue; }
  for (const f of files) {
    const name = `${f}.wav`;
    const entry = meta.files.find((x) => x.name === name);
    if (!entry) { console.log(`MISSING ${item}/${name}`); continue; }
    const out = `assets-src/audio/raw/archive.org/${item}/${name}`;
    if (existsSync(out) && statSync(out).size === Number(entry.size)) continue;
    if (total + Number(entry.size) > LIMIT) { console.log('BUDGET STOP'); process.exit(1); }
    const url = `https://archive.org/download/${item}/${encodeURIComponent(name).replace(/%2F/g, '/')}`;
    const res = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'follow' });
    if (!res.ok) { console.log(`FAIL ${res.status} ${url}`); continue; }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.subarray(0, 4).toString() !== 'RIFF') { console.log(`NOT WAV ${url}`); continue; }
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, buf);
    total += buf.length;
    log.push({ file: out, url, item, author: 'USC Cinema / Sunset Editorial sound effects collection (digitised by archive.org)', licence: 'CC0 1.0 (item metadata licenseurl)', page: `https://archive.org/details/${item}`, date: today, bytes: buf.length });
    console.log(`OK ${(buf.length / 1e6).toFixed(1)} MB ${out}`);
  }
}
mkdirSync('assets-src/audio/raw', { recursive: true });
writeFileSync('assets-src/audio/raw/fetched.json', `${JSON.stringify(log, null, 2)}\n`);
console.log(`TOTAL ${(total / 1e6).toFixed(1)} MB in ${log.length} files`);
