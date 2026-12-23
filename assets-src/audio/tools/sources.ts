/** Provenance shared by the audio build tools: manifest sources and SOURCES.md from raw/fetched.json. */
import { readFileSync, writeFileSync } from 'node:fs';
import type { Licence, Source } from '../../../src/audio/samples/manifest';
import { RAW } from './lib';

export interface Fetched { file: string; url: string; item: string; author: string; licence: string; page: string; date: string; title?: string; licenceId?: Licence; dropped?: string }

export const readFetched = (): Fetched[] => JSON.parse(readFileSync(`${RAW}/fetched.json`, 'utf8')) as Fetched[];

function licenceOf(f: Fetched): Licence {
  if (f.licenceId) return f.licenceId;
  if (f.licence.startsWith('CC0')) return 'CC0-1.0';
  if (f.licence.startsWith('PD-USGov')) return 'PD-USGov';
  throw new Error(`unmapped licence ${f.licence}`);
}

/** Add the source of a raw file to `sources`; returns its key. */
export function addSource(path: string, fetched: readonly Fetched[], sources: Record<string, Source>): string {
  const i = fetched.findIndex((e) => e.file === path);
  if (i < 0) throw new Error(`not in fetched.json: ${path}`);
  const f = fetched[i];
  const key = `S${String(i + 1).padStart(3, '0')}`;
  sources[key] = { title: f.title ?? `${f.item}: ${path.split('/').pop()}`, author: f.author, licence: licenceOf(f), page: f.page, url: f.url, fetched: f.date };
  return key;
}

export function writeSources(fetched: readonly Fetched[]): void {
  const name = (f: Fetched): string => f.file.replace(`${RAW}/`, '');
  const lines = ['# Raw audio sources (5.1)', '', 'Every raw download, where it came from and under which licence (licence checked on the page / item metadata before download). Raw files live in `assets-src/audio/raw/` (git-ignored; re-fetch with `assets-src/audio/tools/fetch*.mjs`). Shipped files: `public/assets/audio/` (see `CREDITS.md` there).', '', '| Raw file | URL | Author | Licence | Page | Fetched |', '|---|---|---|---|---|---|'];
  for (const f of fetched) lines.push(`| \`${name(f)}\` | ${f.url} | ${f.author} | ${f.licence} | ${f.page} | ${f.date} |`);
  const dropped = fetched.filter((f) => f.dropped);
  if (dropped.length) lines.push('', '## Downloaded but not shipped', '', ...dropped.map((f) => `- \`${name(f)}\`: ${f.dropped}`));
  writeFileSync('assets-src/audio/SOURCES.md', `${lines.join('\n')}\n`);
}
