/**
 * Playlist logic of the recorded music (pure: time, tracks and the player are passed in).
 * One playlist per mood (menu, match, victory, defeat). A piece plays to its end, then the game is
 * silent for a while, then the next one starts; the whole playlist is heard before any piece returns.
 * Fighting does not change the piece: a battle that flares up and dies down never restarts the music.
 */
import type { Mood, Track } from './manifest';

/** Timing of the playlists (seconds). */
export const PLAYLIST = {
  /** Silence between two pieces, drawn anew each time. */
  gap: [20, 60],
  fadeIn: 5,
  /** Fade over the last seconds of a piece (its own ending is under it). */
  fadeOut: 5,
  /** Fade of a running piece when the mood changes (menu to match, match to victory). */
  moodFade: 6,
  /** Wait before the first piece of a mood, counted from the end of the old piece's fade. */
  lead: { menu: 1, match: 8, victory: 0, defeat: 0 },
} as const satisfies { gap: readonly [number, number]; lead: Record<Mood, number> } & Record<string, unknown>;

export interface MoodState {
  readonly mode: 'title' | 'battle' | 'aftermath';
  readonly outcome: 'victory' | 'defeat' | null;
}

export function moodFor(s: MoodState): Mood {
  if (s.mode === 'title') return 'menu';
  return s.outcome ?? (s.mode === 'aftermath' ? 'defeat' : 'match');
}

/** Silence before the next piece; `r` is a uniform random number in [0, 1). */
export function gapSeconds(r: number): number {
  const [lo, hi] = PLAYLIST.gap;
  return lo + (hi - lo) * r;
}

/** Shuffled order without repeats: every track once, then a new shuffle. */
export class ShuffleBag {
  private rest: Track[] = [];

  constructor(private readonly r: () => number = Math.random) {}

  /** Next track; never `avoid` (the piece heard last, in any mood) while another one exists. */
  draw(list: readonly Track[], avoid: string | null): Track | null {
    if (!list.length) return null;
    if (!this.rest.length) this.rest = [...list];
    let pool = this.rest.filter((t) => t.file !== avoid);
    // Only the piece just heard is left (another mood played it): count it as played.
    if (!pool.length && list.length > 1) {
      this.rest = [...list];
      pool = this.rest.filter((t) => t.file !== avoid);
    }
    if (!pool.length) pool = this.rest;
    const t = pool[Math.floor(this.r() * pool.length) % pool.length];
    this.rest = this.rest.filter((x) => x !== t);
    return t;
  }
}

/** What the playlist needs from the audio side. */
export interface TrackPlayer {
  /** Start a track with a fade-in; false when it cannot play. */
  start(t: Track, fadeIn: number): boolean;
  /** Seconds left of the running track (0 once it ended or failed). */
  left(): number;
  /** Fade the running track to silence and drop it. */
  fadeOut(seconds: number): void;
}

export class Playlist {
  private mood: Mood | null = null;
  private track: Track | null = null;
  /** Time the running piece is over, once its closing fade has started. */
  private endsAt: number | null = null;
  private nextAt = 0;
  private last: string | null = null;
  private readonly bags = new Map<Mood, ShuffleBag>();

  constructor(private readonly tracks: (m: Mood) => readonly Track[], private readonly player: TrackPlayer, private readonly r: () => number = Math.random) {}

  get current(): Track | null {
    return this.track;
  }

  get playing(): Mood | null {
    return this.track ? this.mood : null;
  }

  /** Seconds of silence left before the next piece (null while one plays or no mood is set). */
  wait(now: number): number | null {
    return this.mood && !this.track ? Math.max(0, this.nextAt - now) : null;
  }

  /** Follow the game's mood; null fades to silence. The same mood again changes nothing. */
  setMood(m: Mood | null, now: number): void {
    if (m === this.mood) return;
    const fade = this.track ? PLAYLIST.moodFade : 0;
    if (this.track && this.endsAt === null) this.player.fadeOut(fade);
    this.track = null;
    this.endsAt = null;
    this.mood = m;
    if (m) this.nextAt = now + fade + PLAYLIST.lead[m];
  }

  /** Once a frame. */
  update(now: number): void {
    if (!this.mood) return;
    if (this.track) this.follow(now);
    else if (now >= this.nextAt) this.begin(now, this.mood);
  }

  private follow(now: number): void {
    if (this.endsAt === null) {
      const left = this.player.left();
      if (left > PLAYLIST.fadeOut) return;
      this.player.fadeOut(left);
      this.endsAt = now + left;
    }
    if (now < this.endsAt) return;
    this.track = null;
    this.endsAt = null;
    this.nextAt = now + gapSeconds(this.r());
  }

  private begin(now: number, mood: Mood): void {
    let bag = this.bags.get(mood);
    if (!bag) this.bags.set(mood, (bag = new ShuffleBag(this.r)));
    const t = bag.draw(this.tracks(mood), this.last);
    if (!t) return; // The manifest is still loading.
    this.last = t.file;
    if (this.player.start(t, PLAYLIST.fadeIn)) this.track = t;
    else this.nextAt = now + gapSeconds(this.r());
  }
}
