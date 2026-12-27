import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { AudioManifest, Track } from '../src/audio/samples/manifest';
import { gapSeconds, moodFor, Playlist, PLAYLIST, ShuffleBag, type TrackPlayer } from '../src/audio/samples/musicPlaylist';

const track = (n: string, seconds = 100): Track => ({ file: `music/${n}.ogg`, title: n, zh: n, gain: 1, seconds, source: 's' });
const LIST = ['a', 'b', 'c', 'd', 'e'].map((n) => track(n));

/** Deterministic random numbers. */
const lcg = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

class FakePlayer implements TrackPlayer {
  now = 0;
  readonly log: { t: string; at: number; fadeIn: number }[] = [];
  readonly fades: { at: number; seconds: number }[] = [];
  private end = 0;
  start(t: Track, fadeIn: number): boolean {
    this.log.push({ t: t.title, at: this.now, fadeIn });
    this.end = this.now + t.seconds;
    return true;
  }
  left(): number { return Math.max(0, this.end - this.now); }
  failed(): boolean { return false; }
  fadeOut(seconds: number): void { this.fades.push({ at: this.now, seconds }); }
}

function play(p: Playlist, f: FakePlayer, seconds: number): void {
  for (const until = f.now + seconds; f.now < until; f.now += 0.1) p.update(f.now);
}

describe('music playlist', () => {
  it('plays every track once before any returns, and never one twice in a row', () => {
    for (let seed = 1; seed < 60; seed++) {
      const bag = new ShuffleBag(lcg(seed));
      let last: string | null = null;
      for (let round = 0; round < 4; round++) {
        const seen = new Set<string>();
        for (let i = 0; i < LIST.length; i++) {
          const t: Track = bag.draw(LIST, last)!;
          expect(t.file).not.toBe(last);
          last = t.file;
          seen.add(t.file);
        }
        expect(seen.size).toBe(LIST.length);
      }
    }
  });

  it('a piece heard last in another mood is avoided, a single piece may repeat, no pieces give null', () => {
    const bag = new ShuffleBag(lcg(3));
    for (let i = 0; i < 40; i++) expect(bag.draw(LIST, LIST[2].file)!.file).not.toBe(LIST[2].file);
    expect(new ShuffleBag().draw([LIST[0]], LIST[0].file)!.file).toBe(LIST[0].file);
    expect(new ShuffleBag().draw([], null)).toBeNull();
  });

  it('leaves 20 to 60 s of silence between pieces and lets each play its own ending', () => {
    expect([gapSeconds(0), gapSeconds(1)]).toEqual([...PLAYLIST.gap]);
    expect(PLAYLIST.gap[0]).toBeGreaterThanOrEqual(20);
    const f = new FakePlayer();
    const p = new Playlist(() => LIST, f, lcg(9));
    p.setMood('match', 0);
    play(p, f, 1500);
    expect(f.log.length).toBeGreaterThan(8);
    expect(new Set(f.log.slice(0, 5).map((x) => x.t)).size).toBe(5);
    f.log.forEach((x, i) => {
      expect(x.fadeIn).toBe(PLAYLIST.fadeIn);
      if (!i) return;
      const silence = x.at - (f.log[i - 1].at + 100);
      expect(silence).toBeGreaterThan(19.9);
      expect(silence).toBeLessThan(60.3);
    });
    expect(f.fades.every((x) => x.seconds === 0)).toBe(true);
  });

  it('the intensity of the fight does not change the piece; outcome and title do', () => {
    expect(moodFor({ mode: 'title', outcome: null, battle: false })).toBe('menu');
    expect(moodFor({ mode: 'battle', outcome: null, battle: false })).toBe('match');
    expect(moodFor({ mode: 'battle', outcome: 'victory', battle: false })).toBe('victory');
    expect(moodFor({ mode: 'aftermath', outcome: null, battle: false })).toBe('defeat');
    const f = new FakePlayer();
    const p = new Playlist(() => LIST, f, lcg(5));
    p.setMood('match', 0);
    play(p, f, 30);
    p.setMood('match', f.now);
    play(p, f, 30);
    expect(f.log.length).toBe(1);
    p.setMood('victory', f.now);
    expect(p.playing).toBeNull();
    expect(f.fades.at(-1)!.seconds).toBe(PLAYLIST.moodFade);
    play(p, f, PLAYLIST.moodFade + 1);
    expect(p.playing).toBe('victory');
    p.setMood(null, f.now);
    play(p, f, 200);
    expect(f.log.length).toBe(2);
  });

  it('a battle takes over from a quiet piece once it was heard a while, seldom, and plays out', () => {
    expect(moodFor({ mode: 'battle', outcome: null, battle: true })).toBe('battle');
    expect(moodFor({ mode: 'battle', outcome: 'victory', battle: true })).toBe('victory');
    const quiet = ['a', 'b', 'c', 'd'].map((n) => track(n, 400));
    const loud = ['X', 'Y', 'Z'].map((n) => track(n, 300));
    const f = new FakePlayer();
    const p = new Playlist((m) => (m === 'battle' ? loud : quiet), f, lcg(5));
    p.setMood('match', 0);
    play(p, f, 28); // (20 s into the piece)
    p.setMood('battle', f.now);
    play(p, f, 60);
    expect(p.playing).toBe('match');
    play(p, f, 60);
    expect(p.playing).toBe('battle');
    expect(f.fades.at(-1)!.seconds).toBe(PLAYLIST.moodFade);
    // The battle dies down and flares up: its piece plays on.
    const n = f.log.length;
    p.setMood('match', f.now);
    play(p, f, 100);
    p.setMood('battle', f.now);
    play(p, f, 100);
    p.setMood('match', f.now);
    expect(f.log.length).toBe(n);
    play(p, f, 200);
    expect(p.playing).toBe('match');
    // A second battle soon after does not cut the quiet piece again.
    p.setMood('battle', f.now);
    play(p, f, 130);
    expect(p.playing).toBe('match');
  });

  it('a battle ends the silence between two pieces; without battle pieces the quiet ones go on', () => {
    const f = new FakePlayer();
    const p = new Playlist((m) => (m === 'battle' ? [track('X', 300)] : LIST), f, lcg(5));
    p.setMood('match', 0);
    play(p, f, 110); // (the piece of 100 s began at 8 s)
    expect(p.playing).toBeNull();
    p.setMood('battle', f.now);
    play(p, f, 1);
    expect(p.playing).toBe('battle');
    const g = new FakePlayer();
    const bare = new Playlist((m) => (m === 'battle' ? [] : LIST), g, lcg(5));
    bare.setMood('match', 0);
    play(bare, g, 20);
    bare.setMood('battle', g.now);
    play(bare, g, 80);
    expect(g.log.length).toBe(1);
    play(bare, g, 80);
    expect(g.log.length).toBe(2);
    expect(bare.playing).toBe('match');
  });

  it('skips to the next piece on request, and remembers what was heard in the last game', () => {
    const f = new FakePlayer();
    let saved: readonly string[] = [];
    const store = { load: () => saved, save: (x: readonly string[]) => { saved = x; } };
    const p = new Playlist(() => LIST, f, lcg(5), store);
    p.setMood('match', 0);
    play(p, f, 20);
    p.skip(f.now);
    play(p, f, PLAYLIST.skipFade + 0.5);
    expect(f.log.length).toBe(2);
    const g = new FakePlayer();
    const next = new Playlist(() => LIST, g, lcg(5), store);
    next.setMood('match', 0);
    play(next, g, 380);
    expect(new Set([...f.log, ...g.log.slice(0, 3)].map((x) => x.t)).size).toBe(5);
  });

  it('waits for the manifest, and a track that cannot play gives way to another soon', () => {
    const f = new FakePlayer();
    let list: Track[] = [];
    const p = new Playlist(() => list, f, lcg(7));
    p.setMood('match', 0);
    play(p, f, 60);
    expect(f.log.length).toBe(0);
    list = LIST;
    play(p, f, 1);
    expect(f.log.length).toBe(1);
    const broken = new Playlist(() => LIST, { start: () => false, left: () => 0, failed: () => true, fadeOut: () => undefined }, lcg(7));
    broken.setMood('match', 0);
    for (let t = 0; t < 100; t++) broken.update(t);
    expect(broken.playing).toBeNull();
    // (a stream fails only after it was started)
    let starts = 0;
    const late = new Playlist(() => LIST, { start: () => !!++starts, left: () => 0, failed: () => true, fadeOut: () => undefined }, lcg(7));
    late.setMood('match', 0);
    for (let t = 0; t < 30; t++) late.update(t);
    expect(starts).toBeGreaterThanOrEqual(3);
  });

  it('the shipped match playlist has 8 to 12 long pieces, at least 40 minutes, none of the old loops', () => {
    const file = 'public/assets/audio/manifest.json';
    if (!existsSync(file)) return;
    const m = JSON.parse(readFileSync(file, 'utf8')) as AudioManifest;
    const match = m.music.match ?? [];
    expect(match.length).toBeGreaterThanOrEqual(8);
    expect(match.length).toBeLessThanOrEqual(12);
    expect(match.reduce((s, t) => s + t.seconds, 0)).toBeGreaterThan(40 * 60);
    expect((m.music.battle ?? []).length).toBeGreaterThanOrEqual(2);
    expect(Math.min(...match.map((t) => t.seconds))).toBeGreaterThan(240);
    expect(Math.min(...(m.music.menu ?? []).map((t) => t.seconds))).toBeGreaterThan(240);
    for (const t of Object.values(m.music).flat()) expect(m.sources[t!.source].page).not.toContain('opengameart');
  });
});
