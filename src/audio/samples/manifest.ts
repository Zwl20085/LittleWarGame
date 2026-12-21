/**
 * Recorded-audio manifest (public/assets/audio/manifest.json): which bank sounds and music
 * moods have recorded takes, where the files are, how loud they play, their loop points and
 * where each recording came from (source + licence). Any sound id without takes falls back to
 * its synth recipe; any mood without tracks falls back to the generative score.
 * Pure: types, the validator and the credits generator (tested in tests/audio-samples.test.ts).
 */

export const MANIFEST_VERSION = 1;
/** Licences the repo accepts for shipped audio (assets-src/LICENSES.md + the 5.1 audio rule). */
export const ACCEPTED_LICENCES = ['CC0-1.0', 'PD-USGov', 'PD', 'CC-BY-3.0', 'CC-BY-4.0'] as const;
export type Licence = (typeof ACCEPTED_LICENCES)[number];
export const MOODS = ['menu', 'calm', 'tension', 'battle', 'victory', 'defeat'] as const;
export type Mood = (typeof MOODS)[number];
export type Perspective = 'close' | 'distant' | 'any';

/** One recorded take of a sound. */
export interface Take {
  readonly file: string;
  /** Extra gain (linear) on top of the sound's gain. */
  readonly gain: number;
  readonly perspective: Perspective;
  /** Loop region (s) for loop sounds; the file is sealed so the whole file loops when absent. */
  readonly loopStart?: number;
  readonly loopEnd?: number;
  readonly source: string;
}

export interface SoundEntry {
  readonly family: string;
  /** Linear gain matching the recordings to the synth bank's level. */
  readonly gain: number;
  readonly loop: boolean;
  readonly takes: readonly Take[];
}

export interface Track {
  readonly file: string;
  readonly title: string;
  readonly gain: number;
  readonly seconds: number;
  /** Tempo for bar-aligned crossfades (absent: time-based crossfade). */
  readonly bpm?: number;
  readonly source: string;
}

export interface Source {
  readonly title: string;
  readonly author: string;
  readonly licence: Licence;
  /** Page that states the licence. */
  readonly page: string;
  /** The downloaded file's URL. */
  readonly url: string;
  readonly fetched: string;
}

export interface AudioManifest {
  readonly version: number;
  readonly sounds: Readonly<Record<string, SoundEntry>>;
  readonly music: Readonly<Partial<Record<Mood, readonly Track[]>>>;
  readonly sources: Readonly<Record<string, Source>>;
}

export const EMPTY_MANIFEST: AudioManifest = { version: MANIFEST_VERSION, sounds: {}, music: {}, sources: {} };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isStr = (x: unknown): x is string => typeof x === 'string' && x.length > 0;
const safePath = (p: string): boolean => /^[a-z0-9_\-/]+\.(ogg|opus|wav)$/i.test(p) && !p.includes('..');

/**
 * Validate an untrusted manifest. Returns the problems found (empty = valid). `knownIds`
 * (bank sound ids) catches typos that would silently never play.
 */
export function validateManifest(m: unknown, knownIds: readonly string[]): string[] {
  const err: string[] = [];
  if (!isObj(m)) return ['manifest is not an object'];
  if (m.version !== MANIFEST_VERSION) err.push(`version must be ${MANIFEST_VERSION}`);
  const sources = isObj(m.sources) ? m.sources : (err.push('sources missing'), {});
  for (const [k, s] of Object.entries(sources)) {
    if (!isObj(s)) { err.push(`source ${k}: not an object`); continue; }
    for (const f of ['title', 'author', 'page', 'url', 'fetched'] as const) if (!isStr(s[f])) err.push(`source ${k}: ${f} missing`);
    if (!(ACCEPTED_LICENCES as readonly unknown[]).includes(s.licence)) err.push(`source ${k}: licence ${String(s.licence)} not accepted`);
  }
  const used = new Set<string>();
  const sounds = isObj(m.sounds) ? m.sounds : (err.push('sounds missing'), {});
  for (const [id, e] of Object.entries(sounds)) {
    if (!knownIds.includes(id)) err.push(`sound ${id}: not a bank sound id`);
    if (!isObj(e)) { err.push(`sound ${id}: not an object`); continue; }
    if (!isNum(e.gain) || e.gain <= 0 || e.gain > 8) err.push(`sound ${id}: gain out of range`);
    if (typeof e.loop !== 'boolean') err.push(`sound ${id}: loop must be boolean`);
    if (!Array.isArray(e.takes) || !e.takes.length) { err.push(`sound ${id}: no takes`); continue; }
    e.takes.forEach((t: unknown, i: number) => {
      if (!isObj(t)) { err.push(`sound ${id}[${i}]: not an object`); return; }
      if (!isStr(t.file) || !safePath(t.file)) err.push(`sound ${id}[${i}]: bad file path`);
      if (!isNum(t.gain) || t.gain <= 0 || t.gain > 8) err.push(`sound ${id}[${i}]: gain out of range`);
      if (!['close', 'distant', 'any'].includes(String(t.perspective))) err.push(`sound ${id}[${i}]: bad perspective`);
      if ((t.loopStart !== undefined || t.loopEnd !== undefined) && !(isNum(t.loopStart) && isNum(t.loopEnd) && t.loopEnd > t.loopStart && t.loopStart >= 0)) err.push(`sound ${id}[${i}]: bad loop points`);
      if (!isStr(t.source) || !(t.source in sources)) err.push(`sound ${id}[${i}]: unknown source`);
      else used.add(t.source);
    });
  }
  const music = isObj(m.music) ? m.music : (err.push('music missing'), {});
  for (const [mood, list] of Object.entries(music)) {
    if (!(MOODS as readonly string[]).includes(mood)) err.push(`music ${mood}: unknown mood`);
    if (!Array.isArray(list)) { err.push(`music ${mood}: not a list`); continue; }
    list.forEach((t: unknown, i: number) => {
      if (!isObj(t)) { err.push(`music ${mood}[${i}]: not an object`); return; }
      if (!isStr(t.file) || !safePath(t.file)) err.push(`music ${mood}[${i}]: bad file path`);
      if (!isStr(t.title)) err.push(`music ${mood}[${i}]: title missing`);
      if (!isNum(t.gain) || t.gain <= 0 || t.gain > 8) err.push(`music ${mood}[${i}]: gain out of range`);
      if (!isNum(t.seconds) || t.seconds <= 0) err.push(`music ${mood}[${i}]: seconds missing`);
      if (t.bpm !== undefined && !(isNum(t.bpm) && t.bpm > 20 && t.bpm < 300)) err.push(`music ${mood}[${i}]: bad bpm`);
      if (!isStr(t.source) || !(t.source in sources)) err.push(`music ${mood}[${i}]: unknown source`);
      else used.add(t.source);
    });
  }
  for (const k of Object.keys(sources)) if (!used.has(k)) err.push(`source ${k}: unused`);
  return err;
}

/** Credits list (markdown) for every recording, attribution-required licences first. */
export function credits(m: AudioManifest): string {
  const rows = Object.entries(m.sources).sort(([, a], [, b]) => Number(b.licence.startsWith('CC-BY')) - Number(a.licence.startsWith('CC-BY')) || a.author.localeCompare(b.author));
  const lines = ['# Audio credits', '', 'Recorded sounds and music in the game. Attribution is required for CC-BY items and given here; CC0 / public-domain items are credited as a courtesy.', '', '| Recording | Author | Licence | Source |', '|---|---|---|---|'];
  for (const [, s] of rows) lines.push(`| ${s.title.replace(/\|/g, '/')} | ${s.author.replace(/\|/g, '/')} | ${s.licence} | ${s.page} |`);
  return `${lines.join('\n')}\n`;
}
