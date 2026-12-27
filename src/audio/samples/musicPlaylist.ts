/**
 * Playlist logic of the recorded music (pure: time, tracks and the player are passed in).
 * One playlist per mood (menu, match, battle, victory, defeat). A piece plays to its own end, then
 * there is silence for a while, then the next one starts; every piece is heard before any returns.
 * The war (warMood.ts) picks the list the next piece comes from. Only a battle may cut a quiet piece
 * short, and seldom (PLAYLIST.turn): fighting that flares up and dies down never restarts the music.
 */
import type { Mood, Track } from './manifest';

/** Timing of the playlists (seconds). */
export const PLAYLIST = {
  /** Silence between two pieces, drawn anew each time. */
  gap: [20, 60],
  fadeIn: 2,
  /** Fade of a running piece when the mood changes (menu to match, match to victory). */
  moodFade: 6,
  /** Fade of a piece the player skips. */
  skipFade: 1.5,
  /** Wait before the first piece of a mood, counted from the end of the old piece's fade. */
  lead: { menu: 1, match: 8, battle: 0, victory: 0, defeat: 0 },
  /** A battle takes over from a quiet piece that has played `heard` s, once in `every` s at most. */
  turn: { heard: 120, every: 600 },
  /** A piece that could not be played: try another one after this. */
  retry: 5,
} as const satisfies { gap: readonly [number, number]; lead: Record<Mood, number> } & Record<string, unknown>;

export interface MoodState {
  readonly mode: 'title' | 'battle' | 'aftermath';
  readonly outcome: 'victory' | 'defeat' | null;
  /** A battle is on (warMood.ts). */
  readonly battle: boolean;
}

export function moodFor(s: MoodState): Mood {
  if (s.mode === 'title') return 'menu';
  return s.outcome ?? (s.mode === 'aftermath' ? 'defeat' : s.battle ? 'battle' : 'match');
}

/** Silence before the next piece; `r` is a uniform random number in [0, 1). */
export function gapSeconds(r: number): number {
  const [lo, hi] = PLAYLIST.gap;
  return lo + (hi - lo) * r;
}

/** Remembers the files heard across starts of the game. */
export interface HeardStore {
  load(): readonly string[];
  save(files: readonly string[]): void;
}

/** Random order without repeats: every track of a list once, then a new round. One memory for all lists. */
export class ShuffleBag {
  private readonly heard: Set<string>;

  constructor(private readonly r: () => number = Math.random, private readonly store?: HeardStore) {
    this.heard = new Set(store?.load());
  }

  /** Next track; never `avoid` (the piece heard last, in any mood) while another one exists. */
  draw(list: readonly Track[], avoid: string | null): Track | null {
    if (!list.length) return null;
    const free = (): Track[] => list.filter((t) => !this.heard.has(t.file) && t.file !== avoid);
    let pool = free();
    if (!pool.length) {
      for (const t of list) this.heard.delete(t.file);
      pool = free();
    }
    if (!pool.length) pool = [...list];
    const t = pool[Math.floor(this.r() * pool.length) % pool.length];
    this.heard.delete(t.file); // (the newest stands last)
    this.heard.add(t.file);
    this.store?.save([...this.heard]);
    return t;
  }
}

/** What the playlist needs from the audio side. */
export interface TrackPlayer {
  /** Start a track with a fade-in; false when it cannot play. */
  start(t: Track, fadeIn: number): boolean;
  /** Seconds left of the running track (0 once it ended or failed). */
  left(): number;
  /** The running track broke off (missing or unreadable file). */
  failed(): boolean;
  /** Fade the running track to silence and drop it. */
  fadeOut(seconds: number): void;
}

const inWar = (m: Mood | null): boolean => m === 'match' || m === 'battle';

export class Playlist {
  private mood: Mood | null = null;
  private track: Track | null = null;
  /** The list the running piece came from, and when it started. */
  private from: Mood | null = null;
  private startedAt = 0;
  private nextAt = 0;
  private turnedAt = -Infinity;
  private last: string | null = null;
  private readonly bag: ShuffleBag;

  constructor(private readonly tracks: (m: Mood) => readonly Track[], private readonly player: TrackPlayer, private readonly r: () => number = Math.random, store?: HeardStore) {
    this.bag = new ShuffleBag(r, store);
    this.last = store?.load().at(-1) ?? null;
  }

  get current(): Track | null {
    return this.track;
  }

  get playing(): Mood | null {
    return this.track ? this.from : null;
  }

  /** Seconds of silence left before the next piece (null while one plays or no mood is set). */
  wait(now: number): number | null {
    return this.mood && !this.track ? Math.max(0, this.nextAt - now) : null;
  }

  /** Follow the game's mood; null fades to silence. The same mood again changes nothing. */
  setMood(m: Mood | null, now: number): void {
    if (m === this.mood) return;
    const war = inWar(m) && inWar(this.mood);
    this.mood = m;
    if (war) return; // (a running piece plays on; see `turn`)
    this.turnedAt = -Infinity;
    const fade = this.track ? PLAYLIST.moodFade : 0;
    this.stop(fade);
    if (m) this.nextAt = now + fade + PLAYLIST.lead[m];
  }

  /** The player wants another piece (or the next one now, in a silence). */
  skip(now: number): void {
    if (!this.mood) return;
    const fade = this.track ? PLAYLIST.skipFade : 0;
    this.stop(fade);
    this.nextAt = now + fade;
  }

  /** Once a frame. */
  update(now: number): void {
    if (!this.mood) return;
    if (this.mood === 'battle') this.turn(now);
    if (this.track) {
      if (this.player.left() > 0) return;
      const failed = this.player.failed();
      this.stop(0);
      this.nextAt = now + (failed ? PLAYLIST.retry : gapSeconds(this.r()));
    } else if (now >= this.nextAt) this.begin(now, this.mood);
  }

  /** A battle is on: end the silence, or the quiet piece, for a piece of its own. */
  private turn(now: number): void {
    if (this.from === 'battle' && this.track) return;
    if (!this.tracks('battle').length || now - this.turnedAt < PLAYLIST.turn.every) return;
    if (this.track && now - this.startedAt < PLAYLIST.turn.heard) return;
    const fade = this.track ? PLAYLIST.moodFade : 0;
    this.stop(fade);
    this.nextAt = now + fade;
    this.turnedAt = now;
  }

  private stop(fade: number): void {
    if (this.track) this.player.fadeOut(fade);
    this.track = null;
    this.from = null;
  }

  private begin(now: number, mood: Mood): void {
    const own = this.tracks(mood);
    // (a build without battle pieces plays the quiet ones on)
    const from: Mood = !own.length && mood === 'battle' ? 'match' : mood;
    const t = this.bag.draw(own.length ? own : this.tracks(from), this.last);
    if (!t) return; // The manifest is still loading.
    this.last = t.file;
    if (!this.player.start(t, PLAYLIST.fadeIn)) {
      this.nextAt = now + PLAYLIST.retry;
      return;
    }
    this.track = t;
    this.from = from;
    this.startedAt = now;
  }
}
