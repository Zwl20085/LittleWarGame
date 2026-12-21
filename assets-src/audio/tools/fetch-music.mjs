// Fetch music: OpenGameArt (page must show only the CC0 licence) and Wikimedia Commons (API LicenseShortName
// must be "Public domain"; US military band recordings). Usage: node assets-src/audio/tools/fetch-music.mjs
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const OGA = [
  { page: 'call-to-battle', file: 'trampent.mp3', author: 'Eldritch Grim (OpenGameArt)', title: 'Call to Battle' },
  { page: 'the-battlefield', file: 'the_battlefield.wav', author: 'Umplix (OpenGameArt)', title: 'The Battlefield' },
  { page: 'determined-pursuit-epic-orchestra-loop', file: 'determined_pursuit_loop.wav', author: 'Emma_MA (OpenGameArt)', title: 'Determined Pursuit' },
  { page: 'at-home-orchestral', file: 'cinematic-calm.wav', author: 'Wolfgang_ (OpenGameArt)', title: 'At Home (Orchestral)' },
  { page: 'laments-of-the-war', file: 'Lament%20of%20the%20War%20-%20Lossless%20FLAC.flac', author: 'Cethiel (OpenGameArt)', title: 'Laments of the War' },
];
const COMMONS = [
  { name: 'Holst-_mars.ogg', title: 'Holst: Mars (The Planets), US Air Force Band' },
  { name: 'Holst_The_Planets_Jupiter.ogg', title: 'Holst: Jupiter (The Planets), US Air Force Band' },
  { name: 'Sousa_The_Liberty_Bell_United_States_Marine_Band.ogg', title: 'Sousa: The Liberty Bell, US Marine Band' },
  { name: 'March_Grandioso_-_Concert_Band_-_United_States_Air_Force_Band_of_the_Rockies.mp3', title: 'Seitz: March Grandioso, US Air Force Band of the Rockies' },
  { name: 'Taps_with_Brass_Accompaniment_-_Concert_Band_-_United_States_Air_Force_Heritage_of_America_Band.mp3', title: 'Taps with brass accompaniment, US Air Force Heritage of America Band' },
];
const logPath = 'assets-src/audio/raw/fetched.json';
const log = existsSync(logPath) ? JSON.parse(readFileSync(logPath, 'utf8')) : [];
const today = new Date().toISOString().slice(0, 10);
const get = async (url) => fetch(url, { headers: { 'user-agent': UA } });
async function save(out, url, entry) {
  if (existsSync(out)) return;
  const res = await get(url);
  if (!res.ok) { console.log(`FAIL ${res.status} ${url}`); return; }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 150e6) { console.log(`TOO BIG ${url}`); return; }
  writeFileSync(out, buf);
  log.push({ ...entry, file: out, url, date: today, bytes: buf.length });
  console.log(`OK ${(buf.length / 1e6).toFixed(1)} MB ${out}`);
}
mkdirSync('assets-src/audio/raw/opengameart', { recursive: true });
mkdirSync('assets-src/audio/raw/wikimedia', { recursive: true });
for (const o of OGA) {
  const page = `https://opengameart.org/content/${o.page}`;
  const html = await (await get(page)).text();
  const names = [...html.matchAll(/license-name'>([^<]+)</g)].map((m) => m[1]);
  if (!names.length || names.some((n) => n !== 'CC0')) { console.log(`SKIP ${page}: licences ${names}`); continue; }
  await save(`assets-src/audio/raw/opengameart/${decodeURIComponent(o.file).replace(/[^A-Za-z0-9._-]/g, '_')}`, `https://opengameart.org/sites/default/files/${o.file}`, { item: o.page, title: o.title, author: o.author, licence: 'CC0 1.0 (OpenGameArt licence field)', licenceId: 'CC0-1.0', page });
}
for (const c of COMMONS) {
  const api = `https://commons.wikimedia.org/w/api.php?action=query&format=json&prop=imageinfo&iiprop=url|extmetadata&titles=File:${encodeURIComponent(c.name)}`;
  const d = await (await get(api)).json();
  const p = Object.values(d.query.pages)[0];
  const ii = p.imageinfo?.[0];
  const lic = ii?.extmetadata?.LicenseShortName?.value;
  if (lic !== 'Public domain') { console.log(`SKIP ${c.name}: ${lic}`); continue; }
  const url = ii.url.split('?')[0];
  await save(`assets-src/audio/raw/wikimedia/${c.name}`, url, { item: c.name, title: c.title, author: 'United States Armed Forces band (US Government work)', licence: 'Public domain, US Government work (Wikimedia Commons)', licenceId: 'PD-USGov', page: `https://commons.wikimedia.org/wiki/File:${c.name}` });
}
writeFileSync(logPath, `${JSON.stringify(log, null, 2)}\n`);
