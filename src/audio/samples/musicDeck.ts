/**
 * Recorded music playlists (manifest `music`): one playlist per mood (menu, calm, tension,
 * battle, victory, defeat), several tracks each, never the same track twice in a row.
 * Mood changes and track ends cross-fade (equal-power, CROSSFADE_S; a bar-aligned start when
 * the track has a bpm). Live play streams through <audio> elements (no 90 MB decodes);
 * offline renders use decoded buffers. Moods without tracks fall back to the generative score.
 */
import type { AudioManifest, Mood, Track } from './manifest';
import { AUDIO_BASE, type SampleBank } from './sampleBank';

export const CROSSFADE_S = 4;
/** A mood holds at least this long before the battle may calm it down (s). */
export const MOOD_DWELL_S = 25;
/** ...and at least this long before it may escalate (s). */
export const ESCALATE_S = 6;

export interface MoodState {
  readonly mode: 'title' | 'battle' | 'aftermath';
  readonly intensity: number;
  readonly outcome: 'victory' | 'defeat' | null;
}

/**
 * Mood for the game state, with hysteresis and a dwell (pure). Title and outcomes switch at
 * once; within a battle the mood steps calm ↔ tension ↔ battle on intensity thresholds.
 */
export function moodFor(s: MoodState, prev: Mood | null, heldFor: number): Mood {
  if (s.mode === 'title') return 'menu';
  if (s.outcome) return s.outcome;
  if (s.mode === 'aftermath') return 'defeat';
  const x = s.intensity;
  const want: Mood = x >= 0.62 ? 'battle' : x >= 0.3 ? 'tension' : 'calm';
  if (!prev || prev === 'menu' || prev === 'victory' || prev === 'defeat') return want;
  const rank: Record<Mood, number> = { menu: 0, calm: 0, tension: 1, battle: 2, victory: 0, defeat: 0 };
  if (rank[want] > rank[prev]) return heldFor >= ESCALATE_S ? want : prev;
  if (heldFor < MOOD_DWELL_S) return prev;
  // Hysteresis: only leave a mood once well past its lower threshold.
  if (prev === 'battle' && x > 0.45) return 'battle';
  if (prev === 'tension' && x > 0.2 && want === 'calm') return 'tension';
  return want;
}

/** Next track of a playlist: random, never `last` when there is a choice. */
export function nextTrack(list: readonly Track[], last: string | null, r: () => number = Math.random): Track {
  const pool = list.length > 1 ? list.filter((t) => t.file !== last) : list;
  return pool[Math.floor(r() * pool.length) % pool.length];
}

interface Voice {
  readonly gain: GainNode;
  readonly track: Track;
  readonly start: number;
  stop(at: number): void;
}

export class MusicDeck {
  private voice: Voice | null = null;
  private mood: Mood | null = null;
  private readonly last = new Map<Mood, string>();
  private readonly buffers = new Map<string, AudioBuffer>();

  constructor(private readonly ctx: BaseAudioContext, private readonly out: AudioNode, private readonly bank: SampleBank, private readonly live: boolean) {}

  private get manifest(): AudioManifest {
    return this.bank.manifest;
  }

  has(m: Mood): boolean {
    return (this.manifest.music[m]?.length ?? 0) > 0;
  }

  get playing(): Mood | null {
    return this.voice ? this.mood : null;
  }

  get title(): string | null {
    return this.voice?.track.title ?? null;
  }

  /** Offline renders: decode the tracks of these moods first. */
  async preload(moods: readonly Mood[]): Promise<void> {
    for (const m of moods) for (const t of this.manifest.music[m] ?? []) {
      if (this.buffers.has(t.file)) continue;
      const b = await this.bank.decode(t.file);
      if (b) this.buffers.set(t.file, b);
    }
  }

  /** Play `mood` (cross-fading from whatever plays); null fades the deck out. */
  setMood(m: Mood | null): void {
    if (m === this.mood && (this.voice || m === null)) return;
    this.mood = m;
    if (!m || !this.has(m)) {
      this.fadeOut(CROSSFADE_S);
      return;
    }
    this.start(nextTrack(this.manifest.music[m] ?? [], this.last.get(m) ?? null));
  }

  /** Once a frame: start the next track of the mood before the current one ends. */
  update(): void {
    const v = this.voice;
    if (!v || !this.mood) return;
    const now = this.ctx.currentTime;
    if (now >= v.start + v.track.seconds - CROSSFADE_S - 0.5) this.start(nextTrack(this.manifest.music[this.mood] ?? [], v.track.file));
  }

  private fadeOut(seconds: number): void {
    const v = this.voice;
    if (!v) return;
    const now = this.ctx.currentTime;
    v.gain.gain.cancelScheduledValues(now);
    v.gain.gain.setValueAtTime(v.gain.gain.value, now);
    v.gain.gain.linearRampToValueAtTime(0, now + seconds);
    v.stop(now + seconds + 0.1);
    this.voice = null;
  }

  /** Bar-aligned start: the next bar line of the outgoing track when it has a bpm. */
  private startAt(): number {
    const now = this.ctx.currentTime + 0.05;
    const v = this.voice;
    if (!v?.track.bpm) return now;
    const bar = (4 * 60) / v.track.bpm;
    return v.start + Math.ceil((now - v.start) / bar) * bar;
  }

  private start(t: Track): void {
    const at = this.startAt();
    if (this.voice) {
      const old = this.voice;
      old.gain.gain.cancelScheduledValues(at);
      old.gain.gain.setValueAtTime(old.gain.gain.value, at);
      old.gain.gain.linearRampToValueAtTime(0, at + CROSSFADE_S);
      old.stop(at + CROSSFADE_S + 0.1);
    }
    const g = this.ctx.createGain();
    g.gain.value = 0;
    g.connect(this.out);
    g.gain.setValueAtTime(0, at);
    g.gain.linearRampToValueAtTime(t.gain, at + CROSSFADE_S);
    const stop = this.live ? this.streamed(t, g, at) : this.buffered(t, g, at);
    this.voice = stop ? { gain: g, track: t, start: at, stop } : null;
    if (this.mood) this.last.set(this.mood, t.file);
  }

  private buffered(t: Track, g: GainNode, at: number): ((at: number) => void) | null {
    const b = this.buffers.get(t.file);
    if (!b) return null;
    const src = this.ctx.createBufferSource();
    src.buffer = b;
    src.connect(g);
    src.start(at);
    return (when) => { try { src.stop(when); } catch { /* already stopped */ } };
  }

  private streamed(t: Track, g: GainNode, at: number): ((at: number) => void) | null {
    const ctx = this.ctx as AudioContext;
    if (typeof Audio === 'undefined' || typeof ctx.createMediaElementSource !== 'function') return null;
    const el = new Audio(`${AUDIO_BASE}${t.file}`);
    el.preload = 'auto';
    const node = ctx.createMediaElementSource(el);
    node.connect(g);
    const delay = Math.max(0, (at - ctx.currentTime) * 1000);
    const timer = setTimeout(() => { void el.play().catch(() => undefined); }, delay);
    return (when) => {
      setTimeout(() => {
        clearTimeout(timer);
        el.pause();
        node.disconnect();
        g.disconnect();
        el.src = '';
      }, Math.max(0, (when - ctx.currentTime) * 1000));
    };
  }
}
