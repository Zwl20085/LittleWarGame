/**
 * Recorded music: runs the playlists (musicPlaylist.ts) on the audio graph. Live play streams
 * through <audio> elements (a ten-minute piece would decode to 200 MB); offline renders use
 * decoded buffers.
 */
import type { AudioManifest, Mood, Track } from './manifest';
import { Playlist, type HeardStore, type TrackPlayer } from './musicPlaylist';
import { AUDIO_BASE, type SampleBank } from './sampleBank';

/** A running track: its fade gain and source. */
interface Voice {
  readonly gain: GainNode;
  left(): number;
  failed(): boolean;
  stop(at: number): void;
  /** Hold the piece (the window is hidden: the audio clock stands still). */
  hold(on: boolean): void;
}

const HEARD_KEY = 'lwg.musicHeard';

/** The pieces heard lately, so that a new game does not open with yesterday's. */
const heardStore: HeardStore = {
  load: () => {
    try {
      const v: unknown = JSON.parse(localStorage.getItem(HEARD_KEY) ?? '[]');
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  },
  save: (files) => {
    try {
      localStorage.setItem(HEARD_KEY, JSON.stringify(files));
    } catch {
      // storage unavailable: only this session remembers
    }
  },
};

export class MusicDeck implements TrackPlayer {
  private voice: Voice | null = null;
  private readonly list: Playlist;
  private readonly buffers = new Map<string, AudioBuffer>();

  constructor(private readonly ctx: BaseAudioContext, private readonly out: AudioNode, private readonly bank: SampleBank, private readonly live: boolean, r: () => number = Math.random) {
    this.list = new Playlist((m) => this.manifest.music[m] ?? [], this, r, live ? heardStore : undefined);
  }

  private get manifest(): AudioManifest {
    return this.bank.manifest;
  }

  get playing(): Mood | null {
    return this.list.playing;
  }

  /** The piece playing now. */
  get track(): Track | null {
    return this.list.current;
  }

  /** Go on to the next piece now. */
  skip(): void {
    this.list.skip(this.ctx.currentTime);
  }

  hold(on: boolean): void {
    this.voice?.hold(on);
  }

  /** Seconds of silence before the next piece (null while one plays). */
  get wait(): number | null {
    return this.list.wait(this.ctx.currentTime);
  }

  /** Offline renders: decode the tracks of these moods first. */
  async preload(moods: readonly Mood[]): Promise<void> {
    for (const m of moods) for (const t of this.manifest.music[m] ?? []) {
      if (this.buffers.has(t.file)) continue;
      const b = await this.bank.decode(t.file);
      if (b) this.buffers.set(t.file, b);
    }
  }

  /** Play the playlist of `m`; null fades to silence. */
  setMood(m: Mood | null): void {
    this.list.setMood(m, this.ctx.currentTime);
  }

  /** Once a frame. */
  update(): void {
    this.list.update(this.ctx.currentTime);
  }

  left(): number {
    return this.voice?.left() ?? 0;
  }

  failed(): boolean {
    return this.voice?.failed() ?? false;
  }

  fadeOut(seconds: number): void {
    const v = this.voice;
    if (!v) return;
    const now = this.ctx.currentTime;
    v.gain.gain.cancelScheduledValues(now);
    v.gain.gain.setValueAtTime(v.gain.gain.value, now);
    v.gain.gain.linearRampToValueAtTime(0, now + seconds);
    v.stop(now + seconds + 0.1);
    this.voice = null;
  }

  start(t: Track, fadeIn: number): boolean {
    const at = this.ctx.currentTime + 0.05;
    const g = this.ctx.createGain();
    g.connect(this.out);
    g.gain.value = 0;
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(t.gain, at + fadeIn);
    const src = this.live ? this.streamed(t, g) : this.buffered(t, g, at);
    this.voice = src ? { gain: g, ...src } : null;
    return !!src;
  }

  private buffered(t: Track, g: GainNode, at: number): Omit<Voice, 'gain'> | null {
    const b = this.buffers.get(t.file);
    if (!b) return null;
    const src = this.ctx.createBufferSource();
    src.buffer = b;
    src.connect(g);
    src.start(at);
    return {
      left: () => at + b.duration - this.ctx.currentTime,
      failed: () => false,
      stop: (when) => { try { src.stop(when); } catch { /* already stopped */ } },
      hold: () => undefined,
    };
  }

  private streamed(t: Track, g: GainNode): Omit<Voice, 'gain'> | null {
    const ctx = this.ctx as AudioContext;
    if (typeof Audio === 'undefined' || typeof ctx.createMediaElementSource !== 'function') return null;
    const el = new Audio(`${AUDIO_BASE}${t.file}`);
    el.preload = 'auto';
    const node = ctx.createMediaElementSource(el);
    node.connect(g);
    let failed = false;
    // (a pause that overtakes the start aborts it: `hold` starts it again)
    const fail = (e: unknown): void => { if (!(e instanceof DOMException && e.name === 'AbortError')) failed = true; };
    el.addEventListener('error', fail);
    void el.play().catch(fail);
    return {
      // The element's own clock: it stalls with a slow disk.
      left: () => (failed || el.ended ? 0 : Math.max(0, (Number.isFinite(el.duration) ? el.duration : t.seconds) - el.currentTime)),
      failed: () => failed,
      hold: (on) => {
        if (on) el.pause();
        else if (!el.ended) void el.play().catch(fail);
      },
      stop: (when) => {
        setTimeout(() => {
          el.removeEventListener('error', fail);
          el.pause();
          node.disconnect();
          g.disconnect();
          el.removeAttribute('src');
        }, Math.max(0, (when - ctx.currentTime) * 1000));
      },
    };
  }
}
