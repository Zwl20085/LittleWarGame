// Fetch the pieces of music.json that name a Wikimedia Commons file (`commons`). The file page must state the
// public domain before anything is downloaded, and the bytes must have the recorded SHA-1. Data only, never executed.
//   node assets-src/audio/tools/fetch-commons.mjs      (behind a proxy: NODE_USE_ENV_PROXY=1)
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const HEADERS = { 'user-agent': 'LittleWarAudioFetch/1.0' };
const RAW = 'assets-src/audio/raw';
const LOG = `${RAW}/fetched.json`;

/** Commons limits the request rate: wait and try again. */
async function get(url) {
  for (let n = 0; n < 20; n++) {
    const res = await fetch(url, { headers: HEADERS });
    if (res.ok) return res;
    if (res.status !== 429) throw new Error(`HTTP ${res.status} ${url}`);
    console.log(`rate limited (${res.headers.get('retry-after')} s): ${url}`);
    await new Promise((r) => setTimeout(r, 1000 * Math.max(5, Number(res.headers.get('retry-after')) || 0)));
  }
  throw new Error(`still rate limited: ${url}`);
}

const pieces = JSON.parse(readFileSync('assets-src/audio/music.json', 'utf8')).tracks.filter((t) => t.commons);
mkdirSync(RAW, { recursive: true });
const log = existsSync(LOG) ? JSON.parse(readFileSync(LOG, 'utf8')) : [];
for (const p of pieces) {
  const out = `${RAW}/${p.file}`;
  if (existsSync(out)) { console.log(`HAVE ${out}`); continue; }
  const q = new URLSearchParams({ action: 'query', format: 'json', titles: `File:${p.commons}`, prop: 'imageinfo', iiprop: 'url|size|sha1|extmetadata', iiextmetadatafilter: 'License' });
  const info = Object.values((await (await get(`https://commons.wikimedia.org/w/api.php?${q}`)).json()).query.pages)[0].imageinfo[0];
  if (info.extmetadata.License?.value !== 'pd') throw new Error(`${p.commons}: licence ${info.extmetadata.License?.value}`);
  const url = info.url.split('?')[0];
  const buf = Buffer.from(await (await get(url)).arrayBuffer());
  if (createHash('sha1').update(buf).digest('hex') !== p.sha1) throw new Error(`${p.commons}: the file changed`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, buf);
  log.push({ file: out, url, item: 'commons', title: p.title, author: `${p.performer} (Musopen Kickstarter recordings)`, licence: 'Public domain (Wikimedia Commons file page)', licenceId: 'PD', page: info.descriptionurl, date: new Date().toISOString().slice(0, 10), bytes: buf.length });
  writeFileSync(LOG, `${JSON.stringify(log, null, 2)}\n`);
  console.log(`OK ${(buf.length / 1e6).toFixed(1)} MB ${out}`);
}
