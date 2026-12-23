/**
 * Recorded sound bank: loads public/assets/audio/manifest.json, decodes the takes in the
 * background (one at a time, so the first ones are ready fast) and hands the Mixer a take
 * per play: matched to the distance band (close / distant takes), round-robin with no
 * immediate repeat, or a fixed take for class-indexed loops (engine idle per tank class).
 * An id with recordings is silent until its takes are decoded; only ids without any (or a build
 * without recordings) use the synth bank. Decoded buffers are cached per URL
 * so offline renders (one context per file) decode each take once.
 */
import { EMPTY_MANIFEST, validateManifest, type AudioManifest, type Perspective, type SoundEntry } from './manifest';

export interface Picked {
  readonly buf: AudioBuffer;
  readonly gain: number;
}

interface Loaded {
  readonly buf: AudioBuffer;
  readonly gain: number;
  readonly perspective: Perspective;
}

const decoded = new Map<string, Promise<AudioBuffer | null>>();

/** Base URL of the shipped audio (relative so the Electron file:// build works). */
export const AUDIO_BASE = './assets/audio/';

export class SampleBank {
  manifest: AudioManifest = EMPTY_MANIFEST;
  private readonly loaded = new Map<string, Loaded[]>();
  private readonly last = new Map<string, number>();
  /** Problems found in the manifest (it is then ignored). */
  problems: string[] = [];
  takesReady = 0;
  /** The manifest was read, or could not be: `manifest` is final. */
  settled = false;
  failed = 0;

  constructor(private readonly ctx: BaseAudioContext, private readonly base = AUDIO_BASE) {}

  /** Fetch and validate the manifest, then decode every take; resolves when all are tried. */
  async load(knownIds: readonly string[]): Promise<void> {
    await this.readManifest(knownIds);
    this.settled = true;
    for (const [id, e] of Object.entries(this.manifest.sounds)) await this.decodeTakes(id, e);
  }

  private async readManifest(knownIds: readonly string[]): Promise<void> {
    let m: unknown;
    try {
      const res = await fetch(`${this.base}manifest.json`);
      if (!res.ok) return;
      m = await res.json();
    } catch {
      return;
    }
    this.problems = validateManifest(m, knownIds);
    if (this.problems.length) {
      console.warn('[audio] recorded-audio manifest rejected:', this.problems.slice(0, 5).join('; '));
      return;
    }
    this.manifest = m as AudioManifest;
  }

  private async decodeTakes(id: string, e: SoundEntry): Promise<void> {
    const list: Loaded[] = [];
    for (const t of e.takes) {
      const buf = await this.decode(t.file);
      if (!buf) continue;
      list.push({ buf, gain: e.gain * t.gain, perspective: t.perspective });
      this.takesReady++;
    }
    if (list.length) this.loaded.set(id, list);
  }

  /** Decode one shipped file (cached across contexts). */
  decode(file: string): Promise<AudioBuffer | null> {
    const url = `${this.base}${file}`;
    let p = decoded.get(url);
    if (!p) {
      p = fetch(url)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((b) => this.ctx.decodeAudioData(b))
        .catch((err: unknown) => {
          this.failed++;
          console.warn('[audio] could not load', url, err instanceof Error ? err.message : err);
          return null;
        });
      decoded.set(url, p);
    }
    return p;
  }

  has(id: string): boolean {
    return this.loaded.has(id);
  }

  /** `id` has recordings, or it is not known yet whether it has: the synth bank must not stand in. */
  expects(id: string): boolean {
    return !this.settled || id in this.manifest.sounds;
  }

  /** Decoded takes of `id` (0 when it plays the synth fallback). */
  count(id: string): number {
    return this.loaded.get(id)?.length ?? 0;
  }

  /**
   * A take for `id`: `variant` >= 0 picks that take (loops indexed by class); otherwise a
   * random take of the wanted perspective (any if none), never the one played last.
   */
  pick(id: string, perspective: 'close' | 'distant', variant = -1): Picked | null {
    const list = this.loaded.get(id);
    if (!list) return null;
    if (variant >= 0) return list[variant % list.length];
    let pool = list.filter((t) => t.perspective === perspective || t.perspective === 'any');
    if (!pool.length) pool = list;
    const prev = this.last.get(id) ?? -1;
    let i = Math.floor(Math.random() * pool.length);
    if (pool.length > 1 && list.indexOf(pool[i]) === prev) i = (i + 1 + Math.floor(Math.random() * (pool.length - 1))) % pool.length;
    this.last.set(id, list.indexOf(pool[i]));
    return pool[i];
  }
}
