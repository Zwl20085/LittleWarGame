import type { CameraRig } from '../render/camera';
import { vegSeasonFromSearch } from '../render/vegetation/manifest';
import { ledger } from '../sim/bridgeLedger';
import type { World } from '../sim/world';
import type { Command } from '../sim/commands';
import { onSettingsChange, settings, type Settings } from '../ui/settings';
import { AlertWatcher } from './alerts';
import { Ambience, type Season } from './ambience';
import { BattleListener, type BridgeReader } from './battle';
import { LEVELS } from './levels';
import { LossWatch } from './losses';
import { Mixer, newReq, PRIO } from './mixer';
import { OrderSounds } from './orders';
import { MusicDeck } from './samples/musicDeck';
import { moodFor, type MoodState } from './samples/musicPlaylist';
import type { Track } from './samples/manifest';
import { SampleBank } from './samples/sampleBank';
import { SOUND_IDS } from './sounds';
import { VehicleSounds } from './vehicles';
import { WarMood } from './warMood';

export interface SessionOptions {
  /** Title-screen spectator battle: cinematic theme, no alerts. */
  readonly attract: boolean;
  readonly playerId: number;
  readonly spectator: boolean;
}

const CAT_UI = 15;
/** Menu music driver period (ms) while no match session drives the music. */
const MENU_TICK_MS = 250;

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
  private orders: OrderSounds | null = null;
  private readonly mood = new WarMood();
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

  /** The player's order was taken (`ok`) or refused. */
  order(cmd: Command, ok: boolean): void {
    this.orders?.play(cmd, ok);
    if (ok && cmd.type === 'setDirective' && cmd.kind === 'offensive') this.mood.moment();
  }

  /** Call once per rendered frame, before the renderer consumes `world.fx`. `speed`: game seconds per second. */
  update(dt: number, w: World, rig: CameraRig, paused: boolean, feed: boolean, speed = 1): void {
    const mix = this.engine.mixer;
    if (this.disposed || !mix) return;
    const t0 = performance.now();
    if (!this.battle) {
      this.battle = new BattleListener(mix, readBridges);
      this.alerts = new AlertWatcher(mix, this.opts.playerId, this.opts.spectator, !this.opts.attract, w);
      this.orders = new OrderSounds(mix);
      this.vehicles = new VehicleSounds(mix);
      this.ambience = new Ambience(mix, pageSeason());
      this.losses = new LossWatch(mix, this.opts.playerId, !this.opts.attract && !this.opts.spectator);
    }
    const battle = this.battle;
    battle.update(dt, w, rig, paused, feed, speed);
    this.vehicles!.update(dt, w, battle.ear, paused || !feed);
    this.ambience!.update(dt, w, battle.ear, this.smooth, paused);
    this.losses!.update(dt, w, feed);
    this.alerts!.update(dt, w, paused);
    // Smoothed intensity: quick to rise, slow to settle (no pumping).
    let target = battle.intensity;
    if (this.alerts!.dangerUntil > mix.ctx.currentTime) target = Math.max(target, 0.75);
    if (!paused) this.smooth += (target - this.smooth) * Math.min(1, dt / (target > this.smooth ? 1.5 : 6));
    // The player's capital under attack is a great moment for the music (warMood.ts).
    if (this.alerts!.threats !== this.threatsSeen) {
      this.threatsSeen = this.alerts!.threats;
      this.mood.moment();
    }
    if (!paused) this.mood.update(dt, this.smooth);
    // Heavy near-field fire ducks the music (scaled by the effects volume).
    mix.duckMusic(battle.intensity * this.engine.sfxLevel);
    this.engine.drive(this.moodState(w));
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

  private moodState(w: World): MoodState {
    if (this.opts.attract) return { mode: 'title', outcome: null, battle: false };
    const me = w.factions[this.opts.playerId];
    const fell = !this.opts.spectator && !!me && !me.alive;
    const outcome = w.result ? (this.opts.spectator || w.result.winners.includes(this.opts.playerId) ? 'victory' : 'defeat') : fell ? 'defeat' : null;
    return { mode: outcome ? 'aftermath' : 'battle', outcome, battle: this.mood.battle };
  }

  get warHeat(): number {
    return this.mood.heat;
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
 * survives title → match transitions so the music crossfades instead of restarting.
 */
export class AudioEngine {
  mixer: Mixer | null = null;
  private current: AudioSession | null = null;
  private installed = false;
  private failed = false;
  private paused = false;
  private lastClick = 0;
  private readonly clickReq = newReq();
  /** Effects volume (0–1, squared like the bus) for the music duck. */
  sfxLevel = 1;
  /** Menu theme requested (plays once the context is unlocked). */
  private menu = false;
  private menuTimer: ReturnType<typeof setInterval> | null = null;
  /** Recorded music playlists (assets/audio). */
  private deck: MusicDeck | null = null;
  /** The game wants music (false after stopMenuTheme). */
  private musicOn = true;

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
      this.deck?.hold(document.hidden);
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
        const samples = new SampleBank(this.mixer.ctx);
        this.mixer.samples = samples;
        this.deck = new MusicDeck(this.mixer.ctx, this.mixer.musicIn, samples, true);
        void samples.load(SOUND_IDS);
        this.applyVolumes(settings());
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

  /** Start-screen music, driven by its own timer while no match session runs. Safe before the first gesture; idempotent. */
  playMenuTheme(): void {
    this.install();
    this.menu = true;
    this.startMenu();
  }

  /** Fade the menu music out and stop driving it. */
  stopMenuTheme(): void {
    this.menu = false;
    if (this.menuTimer !== null) clearInterval(this.menuTimer);
    this.menuTimer = null;
    if (!this.current) {
      this.musicOn = false;
      this.deck?.setMood(null);
    }
  }

  private startMenu(): void {
    if (!this.mixer || this.menuTimer !== null) return;
    this.musicOn = true;
    this.menuTimer = setInterval(() => {
      if (this.current || !this.mixer) return;
      this.drive({ mode: 'title', outcome: null, battle: false });
    }, MENU_TICK_MS);
  }

  session(opts: SessionOptions): AudioSession {
    this.install();
    this.current?.dispose();
    this.musicOn = true;
    this.current = new AudioSession(this, opts);
    return this.current;
  }

  /** A session ended (its Game was disposed). */
  end(s: AudioSession): void {
    if (this.current === s) this.current = null;
    this.mixer?.duckMusic(0);
    if (this.paused) this.setPaused(false);
  }

  drive(state: MoodState): void {
    if (this.musicOn) this.deck?.setMood(moodFor(state));
    this.deck?.update();
  }

  /** The piece playing now (null: silence between two pieces, or no sound yet). */
  nowPlaying(): Track | null {
    return this.deck?.track ?? null;
  }

  nextTrack(): void {
    this.deck?.skip();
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
    m.musicBus.gain.setTargetAtTime(sq(s.volMusic) * LEVELS.music * (this.paused ? LEVELS.pausedMusic : 1), t, 0.25);
    m.sfxBus.gain.setTargetAtTime(sq(s.volSfx) * LEVELS.sfx, t, 0.05);
    m.uiBus.gain.setTargetAtTime(sq(s.volSfx) * LEVELS.ui, t, 0.05);
    this.sfxLevel = s.muted ? 0 : Math.min(1, sq(s.volSfx) * 1.25);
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
      recordedTakes: m?.samples?.takesReady ?? 0,
      recordedMood: this.deck?.playing ?? null,
      recordedTrack: this.deck?.track?.title ?? null,
      warHeat: s ? Math.round(s.warHeat * 100) / 100 : 0,
      musicWait: this.deck?.wait ?? null,
      paused: this.paused,
      alertCues: s?.alertCues ?? 0,
      updateMs: s ? Math.round(s.costMs * 1000) / 1000 : 0,
      hot: L ? [Math.round(L.hotX), Math.round(L.hotZ)] : null,
      rates: L?.rates() ?? {},
      totals: L?.totals() ?? {},
      plays: m ? { ...m.plays } : {},
    };
  }
}

export const audio = new AudioEngine();
