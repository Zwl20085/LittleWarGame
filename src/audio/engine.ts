import type { CameraRig } from '../render/camera';
import { vegSeasonFromSearch } from '../render/vegetation/manifest';
import { ledger } from '../sim/bridgeLedger';
import type { World } from '../sim/world';
import { onSettingsChange, settings, type Settings } from '../ui/settings';
import { AlertWatcher } from './alerts';
import { Ambience, type Season } from './ambience';
import { BattleListener, type BridgeReader } from './battle';
import { isMusicEvent, type MusicEventKind } from './director';
import { FortuneWatch } from './fortune';
import { LossWatch } from './losses';
import { menuIntensity } from './menu';
import { Mixer, newReq, PRIO } from './mixer';
import { Music, type MusicMode, type MusicMood } from './music';
import { RECIPES, SOUND_IDS } from './recipes';
import type { Mood } from './samples/manifest';
import { moodFor, MusicDeck } from './samples/musicDeck';
import { SampleBank } from './samples/sampleBank';
import { VehicleSounds } from './vehicles';

export interface SessionOptions {
  /** Title-screen spectator battle: cinematic theme, no alerts. */
  readonly attract: boolean;
  readonly playerId: number;
  readonly spectator: boolean;
}

const CAT_UI = 15;
/** Battle effects sit a little under the score and UI cues (never fatiguing). */
const SFX_TRIM = 0.7;
const TOTAL_BUFFERS = SOUND_IDS.reduce((n, id) => n + RECIPES[id].variants, 0);
/** Menu theme driver period (ms) while no match session drives the score. */
const MENU_TICK_MS = 50;

/** The mirror world's bridge ledger (sites, states, version). */
const readBridges: BridgeReader = (w) => ledger(w);

/** Season of the page (`?season=`, as the ground and vegetation read it). */
function pageSeason(): Season {
  return typeof location !== 'undefined' && vegSeasonFromSearch(location.search) === 'winter' ? 'winter' : 'summer';
}
/** One running Game's view of the audio engine. */
export class AudioSession {
  private battle: BattleListener | null = null;
  private alerts: AlertWatcher | null = null;
  private fortune: FortuneWatch | null = null;
  private vehicles: VehicleSounds | null = null;
  private ambience: Ambience | null = null;
  private losses: LossWatch | null = null;
  private smooth = 0;
  private wasPaused = false;
  private costAcc = 0;
  private costN = 0;
  private threatsSeen = 0;
  /** Average main-thread cost of update() over the last ~second (ms). */
  costMs = 0;
  disposed = false;

  constructor(private readonly engine: AudioEngine, readonly opts: SessionOptions) {}

  /** Call once per rendered frame, before the renderer consumes `world.fx`. */
  update(dt: number, w: World, rig: CameraRig, paused: boolean, feed: boolean): void {
    const mix = this.engine.mixer;
    if (this.disposed || !mix) return;
    const t0 = performance.now();
    mix.pump(4);
    if (!this.battle) {
      this.battle = new BattleListener(mix, readBridges);
      this.alerts = new AlertWatcher(mix, this.opts.playerId, this.opts.spectator, !this.opts.attract, w);
      this.fortune = new FortuneWatch(this.opts.playerId, this.opts.spectator, this.opts.attract);
      this.vehicles = new VehicleSounds(mix);
      this.ambience = new Ambience(mix, pageSeason());
      this.losses = new LossWatch(mix, this.opts.playerId, !this.opts.attract && !this.opts.spectator);
    }
    const battle = this.battle;
    battle.update(dt, w, rig, paused, feed);
    this.vehicles!.update(dt, w, battle.ear, paused || !feed);
    this.ambience!.update(dt, w, battle.ear, this.smooth, paused);
    this.losses!.update(dt, w, feed);
    this.alerts!.update(dt, w, paused);
    // Smoothed intensity: quick to rise, slow to settle (no pumping).
    let target = battle.intensity;
    if (this.alerts!.dangerUntil > mix.ctx.currentTime) target = Math.max(target, 0.75);
    if (!paused) this.smooth += (target - this.smooth) * Math.min(1, dt / (target > this.smooth ? 1.5 : 6));
    // ---- 3.0 music hook (WP-L): the player's HQ under attack is the "home threatened"
    // situation. Other situation events (offensive launched, capitals, doctrine) are wired
    // by the game through musicEvent() / setDoctrineTheme() in src/audio/index.ts.
    if (this.alerts!.threats !== this.threatsSeen) {
      this.threatsSeen = this.alerts!.threats;
      if (!this.opts.attract && !this.opts.spectator) this.engine.musicEvent('homeThreatened');
    }
    // Heavy near-field fire ducks the score a little (scaled by the effects volume).
    mix.duckMusic(battle.intensity * this.engine.sfxLevel);
    const me = w.factions[this.opts.playerId];
    const over = !!w.result || (!this.opts.spectator && !this.opts.attract && !!me && !me.alive);
    const mode: MusicMode = this.opts.attract ? 'title' : over ? 'aftermath' : 'battle';
    this.fortune!.update(dt, w, paused);
    this.engine.drive(this.smooth, mode, this.fortune!);
    if (paused !== this.wasPaused) {
      this.wasPaused = paused;
      this.engine.setPaused(paused);
    }
    this.costAcc += performance.now() - t0;
    if (++this.costN >= 60) {
      this.costMs = this.costAcc / this.costN;
      this.costAcc = 0;
      this.costN = 0;
    }
  }

  get intensity(): number {
    return this.smooth;
  }

  get listener(): BattleListener | null {
    return this.battle;
  }

  get movement(): VehicleSounds | null {
    return this.vehicles;
  }

  get alertCues(): number {
    return this.alerts?.cues ?? 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.battle?.dispose();
    this.vehicles?.dispose();
    this.ambience?.dispose();
    this.engine.end(this);
  }
}

/**
 * Process-wide audio engine. Created lazily on the first user gesture (autoplay rules);
 * survives title → match transitions so the score crossfades instead of restarting.
 */
export class AudioEngine {
  mixer: Mixer | null = null;
  private music: Music | null = null;
  private current: AudioSession | null = null;
  private installed = false;
  private failed = false;
  private paused = false;
  private lastClick = 0;
  private readonly clickReq = newReq();
  /** Doctrine theme requested before the score existed (applied when it starts). */
  private doctrine: unknown = null;
  /** Effects volume (0–1, squared like the bus) for the music duck. */
  sfxLevel = 1;
  /** Menu theme requested (plays once the context is unlocked). */
  private menu = false;
  private menuTimer: ReturnType<typeof setInterval> | null = null;
  private menuT0 = 0;
  /** Recorded music playlists (assets/audio); the generator plays whenever the deck has nothing. */
  private deck: MusicDeck | null = null;
  private deckMood: Mood | null = null;
  private moodSince = 0;
  /** Generator level the game asks for (0 after stopMenuTheme), and the level applied. */
  private genWanted = 1;
  private genLevel = 1;

  /** Idempotent: hook the first-gesture unlock, UI clicks, settings and the debug handle. */
  install(): void {
    if (this.installed || typeof window === 'undefined') return;
    this.installed = true;
    const unlock = (): void => this.unlock();
    for (const ev of ['pointerdown', 'keydown', 'touchstart'] as const) window.addEventListener(ev, unlock, { capture: true, passive: true });
    document.addEventListener('click', (e) => this.onClick(e), { capture: true, passive: true });
    document.addEventListener('visibilitychange', () => {
      const c = this.mixer?.live;
      if (!c) return;
      if (document.hidden) void c.suspend().catch(() => undefined);
      else void c.resume().catch(() => undefined);
    });
    onSettingsChange((s) => this.applyVolumes(s));
    (window as unknown as { __audio: unknown }).__audio = { stats: () => this.stats(), unlock: () => this.unlock() };
  }

  /** Create / resume the AudioContext (must run inside a user gesture). */
  unlock(): void {
    if (this.failed) return;
    if (!this.mixer) {
      try {
        this.mixer = new Mixer();
        this.music = new Music(this.mixer);
        this.music.setDoctrine(this.doctrine);
        const samples = new SampleBank(this.mixer.ctx);
        this.mixer.samples = samples;
        this.deck = new MusicDeck(this.mixer.ctx, this.mixer.musicIn, samples, true);
        void samples.load(SOUND_IDS);
        this.applyVolumes(settings());
        this.mixer.pump(6);
        if (this.menu) this.startMenu();
      } catch (err: unknown) {
        this.failed = true;
        this.mixer = null;
        console.warn('[audio] disabled:', err instanceof Error ? err.message : err);
        return;
      }
    }
    if (this.mixer.live?.state === 'suspended' && !document.hidden) void this.mixer.live.resume().catch(() => undefined);
  }

  /**
   * Start-screen theme: an evolving title score (calm → stirring → calm, ~100 s arc) driven
   * by its own timer while no match session runs. Safe before the first gesture (it starts on
   * unlock) and idempotent.
   */
  playMenuTheme(): void {
    this.install();
    this.menu = true;
    this.startMenu();
  }

  /** Fade the menu theme out (seconds) and stop driving it. */
  stopMenuTheme(fade = 2): void {
    this.menu = false;
    if (this.menuTimer !== null) clearInterval(this.menuTimer);
    this.menuTimer = null;
    if (!this.current) {
      this.genWanted = 0;
      this.deck?.setMood(null);
      this.deckMood = null;
      this.music?.fade(0, fade);
      this.genLevel = 0;
    }
  }

  private startMenu(): void {
    if (!this.music || !this.mixer || this.menuTimer !== null) return;
    this.genWanted = 1;
    this.applyGen();
    this.menuT0 = this.mixer.ctx.currentTime;
    this.menuTimer = setInterval(() => {
      if (this.current || !this.mixer) return;
      this.drive(menuIntensity(this.mixer.ctx.currentTime - this.menuT0), 'title');
    }, MENU_TICK_MS);
  }

  session(opts: SessionOptions): AudioSession {
    this.install();
    this.current?.dispose();
    this.genWanted = 1;
    this.applyGen();
    this.current = new AudioSession(this, opts);
    return this.current;
  }

  /** A session ended (its Game was disposed). */
  end(s: AudioSession): void {
    if (this.current === s) this.current = null;
    if (this.paused) this.setPaused(false);
  }

  drive(intensity: number, mode: MusicMode, mood?: MusicMood): void {
    if (!this.music) return;
    this.music.setMode(mode);
    if (mood) this.music.setMood(mood);
    this.music.update(intensity);
    this.driveDeck(intensity, mode, mood?.outcome ?? null);
  }

  /** Recorded playlists follow the game's mood; the generator fades under them. */
  private driveDeck(intensity: number, mode: MusicMode, outcome: 'victory' | 'defeat' | null): void {
    const deck = this.deck;
    const m = this.mixer;
    if (!deck || !m) return;
    const now = m.ctx.currentTime;
    if (this.genWanted > 0) {
      const want = moodFor({ mode, intensity, outcome }, this.deckMood, now - this.moodSince);
      if (want !== this.deckMood) {
        this.deckMood = want;
        this.moodSince = now;
        deck.setMood(deck.has(want) ? want : null);
      } else if (!deck.playing && deck.has(want)) {
        // The manifest finished loading after the mood was chosen.
        deck.setMood(want);
      }
      deck.update();
    }
    this.applyGen();
  }

  private applyGen(): void {
    const target = this.deck?.playing ? 0 : this.genWanted;
    if (target === this.genLevel || !this.music) return;
    this.genLevel = target;
    this.music.fade(target, 3);
  }

  /** Situation event for the score; ignored (with a warning) when the kind is unknown. */
  musicEvent(kind: MusicEventKind): void {
    if (!isMusicEvent(kind)) {
      console.warn('[audio] unknown music event:', kind);
      return;
    }
    this.music?.event(kind);
  }

  /** Doctrine colour of the score; unknown / null ids select the default score. */
  setDoctrineTheme(id: string | null): void {
    this.doctrine = id;
    this.music?.setDoctrine(id);
  }

  setPaused(p: boolean): void {
    this.paused = p;
    this.applyVolumes(settings());
  }

  private applyVolumes(s: Settings): void {
    const m = this.mixer;
    if (!m) return;
    const t = m.ctx.currentTime;
    const sq = (v: number): number => v * v;
    m.master.gain.setTargetAtTime(s.muted ? 0 : sq(s.volMaster), t, 0.05);
    // Paused: the score is ducked (not stopped) so the pause dossier stays calm.
    m.musicBus.gain.setTargetAtTime(sq(s.volMusic) * 0.9 * (this.paused ? 0.35 : 1), t, 0.25);
    m.sfxBus.gain.setTargetAtTime(sq(s.volSfx) * SFX_TRIM, t, 0.05);
    m.uiBus.gain.setTargetAtTime(sq(s.volSfx) * 0.9, t, 0.05);
    this.sfxLevel = s.muted ? 0 : Math.min(1, sq(s.volSfx) * 1.25);
    this.music?.setAudible(!s.muted && s.volMaster > 0.001 && s.volMusic > 0.001);
  }

  /** Subtle switch click for buttons and toggles, or heavy rubber-stamp thud on directive orders. */
  private onClick(e: Event): void {
    const m = this.mixer;
    const el = e.target as Element | null;
    if (!m || !el || typeof el.closest !== 'function') return;
    const btn = el.closest('button, .btn, [role="button"], input[type="checkbox"], select, summary');
    if (!btn) return;
    const now = performance.now();
    if (now - this.lastClick < 40) return;
    this.lastClick = now;
    const isStamp = !!btn.closest('.dir-btn, .hq-force, [data-dir]');
    const q = this.clickReq;
    q.id = isStamp ? 'stamp' : 'click';
    q.gain = isStamp ? 0.34 : 0.22;
    q.rate = 0.95 + Math.random() * 0.1;
    q.bus = 'ui';
    q.prio = PRIO.own;
    q.cat = CAT_UI;
    q.catMax = 2;
    m.play(q);
  }

  stats(): Record<string, unknown> {
    const m = this.mixer;
    const s = this.current;
    const L = s?.listener;
    return {
      state: m ? m.ctx.state : this.failed ? 'failed' : 'locked',
      buffers: m ? `${m.ready}/${TOTAL_BUFFERS}` : '0',
      level: m ? m.level().map((x) => Math.round(x * 1000) / 1000) : null,
      voices: m ? m.activeVoices() : 0,
      voicePeak: m?.voicePeak ?? 0,
      dropped: m?.dropped ?? 0,
      stolen: m?.stolen ?? 0,
      culled: L?.culled ?? 0,
      loops: m?.loops ?? 0,
      band: L?.band ?? null,
      beds: L?.beds() ?? null,
      movement: s?.movement ? { tanks: s.movement.heardTanks, marchers: s.movement.marchers, diggers: s.movement.diggers, voices: s.movement.voices() } : null,
      intensity: s ? Math.round(s.intensity * 1000) / 1000 : 0,
      rawIntensity: L ? Math.round(L.intensity * 1000) / 1000 : 0,
      combat: L ? Math.round(L.combat * 1000) / 1000 : 0,
      zoomGain: L ? Math.round(L.zoomGain * 100) / 100 : 0,
      musicMode: this.music?.modeNow ?? null,
      musicLevel: this.music?.level ?? 0,
      musicSituation: this.music?.situation ?? null,
      musicSamples: this.music?.samplesReady ?? 0,
      recordedTakes: m?.samples?.takesReady ?? 0,
      recordedMood: this.deck?.playing ?? null,
      recordedTrack: this.deck?.title ?? null,
      musicNotesPerSec: this.music ? Math.round(this.music.notesPerSec * 10) / 10 : 0,
      paused: this.paused,
      alertCues: s?.alertCues ?? 0,
      updateMs: s ? Math.round(s.costMs * 1000) / 1000 : 0,
      hot: L ? [Math.round(L.hotX), Math.round(L.hotZ)] : null,
      rates: L?.rates() ?? {},
      plays: m ? { ...m.plays } : {},
    };
  }
}

export const audio = new AudioEngine();
