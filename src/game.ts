import { audio, type AudioSession } from './audio';
import type { GameData } from './data/types';
import { GameRenderer } from './render/renderer';
import { StartGate } from './render/perceptual/startGate';
import { fogVeilOn } from './render/fogVeil';
import { CommandBus, type CommandFail } from './sim/commands';
import { createMatch, openMatch, step, type Match } from './sim/sim';
import { barrageForecast } from './sim/fireMission';
import { salvoForecast } from './sim/groups/salvoPlan';
import { runToTick } from './sim/fastForward';
import { SimHost } from './simhost';
import type { MatchConfig } from './sim/types';
import { DEG } from './sim/vec';
import type { GameContext } from './ui/context';
import { h } from './ui/dom';
import { Hud } from './ui/hud';
import { t } from './ui/i18n';
import { APP_VERSION } from './ui/update';
import { CameraControls } from './ui/cameraControls';
import { InputController } from './ui/input';
import { MusicCues } from './ui/musicCues';
import { orderSkippedText } from './ui/orderSkipped';
import { showPauseMenu } from './ui/pause';
import { showResults } from './ui/results';
import { StatsOverlay } from './ui/statsOverlay';
import { onSettingsChange, prefersReducedMotion, settings, type Settings } from './ui/settings';

const MAX_TICKS_PER_FRAME = 36;
/** Max milliseconds of simulation per rendered frame. */
const SIM_BUDGET_MS = 14;

export interface GameOptions {
  /**
   * Title-screen "attract" mode: an all-AI spectator battle used as a live background —
   * no HUD, no input, no fog, no results screen.
   */
  readonly attract?: boolean;
}

/** One running match: fixed-tick sim + interpolated render + HUD. */
export class Game {
  readonly match: Match;
  readonly renderer: GameRenderer;
  readonly ctx: GameContext;
  readonly attract: boolean;
  /** Per-frame hook (real seconds) — the title screen drives its cinematic camera with it. */
  onFrame: ((dtReal: number) => void) | null = null;
  /** Skip drawing (e.g. while the title battle warms up off-screen). */
  renderSuspended = false;
  lagTicks = 0;
  private slowSmoothed = 0;
  private readonly slowBadge = h('div', { class: 'sim-slow-badge' }, t('hud.simSlow'));
  private readonly bus = new CommandBus();
  /** Simulation worker (null = run the sim on this thread, e.g. without Worker support). */
  private readonly host: SimHost | null;
  private readonly hud: Hud | null;
  private readonly input: InputController | null;
  /** 3.0 camera modes (null in attract mode, where the cinematic director drives the camera). */
  readonly camera: CameraControls | null = null;
  private acc = 0;
  private last = performance.now();
  private raf = 0;
  /** Holds the match behind the "preparing battlefield" overlay until art + shader warm are done. */
  private startGate: StartGate | null = null;
  private startOverlay: HTMLElement | null = null;
  private hudTimer = 0;
  private resultsShown = false;
  private playerDeadShown = false;
  private readonly canvas: HTMLCanvasElement;
  private readonly onResize = (): void => this.renderer.resize();
  private readonly offSettings: () => void;
  private pauseMenu: (() => void) | null = null;
  private readonly audio: AudioSession;
  private readonly cues: MusicCues;
  /** 5.0 developer stats overlay (F3 / `?stats`; null in attract mode). */
  private readonly stats: StatsOverlay | null = null;

  constructor(private readonly root: HTMLElement, data: GameData, readonly config: MatchConfig, private readonly exits: { again: () => void; menu: () => void }, opts: GameOptions = {}) {
    this.attract = !!opts.attract;
    this.canvas = h('canvas', { class: 'view' });
    root.append(this.canvas);
    this.slowBadge.style.display = 'none';
    root.append(this.slowBadge);
    // The main thread builds the same deterministic match (terrain for rendering + the mirror
    // world); the worker builds its own copy and becomes authoritative.
    this.match = createMatch(data, config);
    this.host = typeof Worker !== 'undefined' ? new SimHost(this.match, config, config.playerSlot) : null;
    if (!this.host) openMatch(this.match); // (else the worker does)
    this.renderer = new GameRenderer(this.canvas, this.match);
    const spectator = !!config.spectate || this.attract;
    this.audio = audio.session({ attract: this.attract, playerId: config.playerSlot, spectator });
    this.renderer.playerId = config.playerSlot;
    this.renderer.spectator = spectator;
    this.renderer.fog = fogVeilOn(config, this.attract);
    this.applySettings(settings());
    this.offSettings = onSettingsChange((s) => this.applySettings(s));
    this.renderer.onQualityChange = () => this.hud?.toast(t('hud.qualityLowered'), 'warn');
    const self = this;
    this.ctx = {
      match: this.match, bus: this.bus, renderer: this.renderer, playerId: config.playerSlot, spectator,
      speed: 1, paused: false, mode: { kind: 'normal' }, hudHidden: false, openPanel: null,
      issue(cmd) {
        const still = self.ctx.paused || self.startHeld;
        if (self.host) self.host.issue(config.playerSlot, cmd, still);
        else {
          self.bus.issue(self.match, config.playerSlot, cmd);
          if (still) self.bus.flush(self.match);
        }
      },
      barrageForecast(shape, salvo, done) {
        if (self.host) self.host.forecast(config.playerSlot, shape, salvo, done);
        else done((salvo ? salvoForecast : barrageForecast)(self.match.world, self.match.world.factions[config.playerSlot], shape));
      },
      toast(text, sev) { self.hud?.toast(text, sev); },
    };
    // 3.0 music wiring: the enemy's theme, offensive / capital lost / quiet cues (ui/musicCues.ts).
    this.cues = new MusicCues(config.playerSlot, spectator, !this.attract);
    this.bus.onResult = (env, out) => {
      if (!out.ok && env.actor === config.playerSlot) this.hud?.toast(t(`fail.${out.reason as CommandFail}`), 'warn');
      // 6.0: a group order part of the group could not obey says how many (never silent).
      else if (out.ok && out.skipped && env.actor === config.playerSlot) this.hud?.toast(orderSkippedText(out.skipped), 'warn');
      this.cues.onCommand(env, out);
    };
    if (this.host) {
      this.host.onCommandResult = this.bus.onResult;
      this.host.onError = (m, at) => this.showError(m, at);
      this.host.onReadyForMore = () => this.pumpWorker();
    }
    if (this.attract) {
      this.hud = null;
      this.input = null;
    } else {
      this.hud = new Hud(root, this.ctx);
      this.input = new InputController(this.canvas, this.ctx, this.hud);
      this.input.onEscape = () => this.togglePauseMenu();
      // 3.0 camera modes: keys run before the built-in ones; the mode strip sits in the HUD.
      const hud = this.hud;
      this.camera = new CameraControls(this.ctx);
      // 6.0 drawn orders first: while a drawing tool is up its keys (Esc, Enter, F, 1-8) are its own.
      this.input.keyHandlers.push((e, k) => hud.draw.keydown(e, k));
      this.input.keyHandlers.push((e, k) => this.camera!.keydown(e, k));
      this.ctx.camera = this.camera;
      hud.root.append(this.camera.el);
      const stats = new StatsOverlay(root, {
        renderer: this.renderer,
        world: () => { const w = this.match.world; return { units: w.units.size, tick: w.tick, tickHz: w.tickHz }; },
        speed: () => (this.ctx.paused ? 0 : this.ctx.speed),
      });
      this.stats = stats;
      this.input.keyHandlers.push((e, k) => {
        if (k !== 'f3') return false;
        e.preventDefault();
        stats.toggle();
        return true;
      });
      if (new URLSearchParams(location.search).has('stats')) stats.setOn(true);
    }
    window.addEventListener('resize', this.onResize);
    this.renderer.resize();
    const city = this.match.world.cityOf(config.playerSlot);
    const look = { x: (city.hq.x * 0.45 + city.vanguard[1].x * 0.55), z: (city.hq.z * 0.45 + city.vanguard[1].z * 0.55) };
    this.renderer.rig.lookAt(look.x, look.z);
    this.renderer.rig.faceHeading(city.forwardDeg * DEG, true);
    if (spectator && !this.attract) {
      this.renderer.rig.lookAt(this.match.world.terrain.width / 2, this.match.world.terrain.depth / 2);
      this.renderer.rig.setZoom(0.5);
    }
    if (!this.attract) {
      this.startGate = new StartGate(performance.now());
      this.startOverlay = h('div', { class: 'loading' }, h('div', { class: 'loading-k' }, t('setup.preparing')), h('div', { class: 'loading-bar' }));
      this.startOverlay.style.zIndex = '30'; // above the HUD: pointer input goes to the overlay while held
      root.append(this.startOverlay);
    }
    this.raf = requestAnimationFrame(this.frame);
  }

  /** The match does not advance while the start gate holds (same effect as pause, separate flag). */
  private get startHeld(): boolean {
    return this.startGate?.held === true;
  }

  private applySettings(s: Settings): void {
    const fx = this.renderer.effects;
    fx.smokeScale = s.smoke;
    fx.reducedMotion = !s.shake || prefersReducedMotion();
    // Quality re-application resizes render buffers: only when the tier actually changed
    // (settings fire for every slider tick).
    if (s.quality !== this.qualityApplied) {
      this.qualityApplied = s.quality;
      this.renderer.setQualityMode(s.quality);
    }
    this.renderer.day.drift = s.dayCycle;
    this.renderer.depthBlur = s.depthOfField;
    this.renderer.units.countersMid = s.unitCountersMid;
  }

  /** An error of the simulation is shown, so that it can be sent to us: the war goes on where it can. */
  private showError(message: string, at?: number): void {
    console.error('[sim worker]', at ?? '', message);
    if (this.attract || this.root.querySelector('.sim-error')) return;
    const text = `v${APP_VERSION} · seed ${this.match.world.config.seed} · ${Math.floor(at ?? 0)}s\n${message.split('\n').slice(0, 6).join('\n')}`;
    const box = h('div', { class: 'sim-error', role: 'alert' }, h('b', {}, t('hud.simError')), h('pre', {}, text),
      h('button', { class: 'btn', onclick: () => box.remove() }, t('hud.simErrorClose')));
    this.root.append(box);
  }

  private qualityApplied: Settings['quality'] | null = null;

  private togglePauseMenu(): void {
    if (this.pauseMenu) {
      this.pauseMenu();
      this.pauseMenu = null;
      this.ctx.paused = false;
      return;
    }
    this.ctx.paused = true;
    this.pauseMenu = showPauseMenu(this.root, { resume: () => this.togglePauseMenu(), quit: () => this.exits.menu() });
  }

  private pumpWorker(): void {
    if (!this.host || this.ctx.paused || this.startHeld || this.match.world.result) return;
    const w = this.match.world;
    if (this.host.unranTicks > 0) {
      this.acc = Math.min(this.acc + this.host.unranTicks * w.dt, w.dt * MAX_TICKS_PER_FRAME);
      this.host.unranTicks = 0;
    }
    if (!this.host.busy && this.acc >= w.dt) {
      const n = Math.min(MAX_TICKS_PER_FRAME, Math.floor(this.acc / w.dt));
      if (this.host.advance(n, this.ctx.speed)) this.acc -= n * w.dt;
    }
  }

  private readonly frame = (now: number): void => {
    const dtReal = Math.min(0.25, (now - this.last) / 1000);
    this.last = now;
    const w = this.match.world;
    const ctx = this.ctx;
    if (this.startGate?.held) {
      const st = this.startGate.update(now, this.renderer.startReady, !this.host || this.host.ready || this.host.failed);
      if (st === 'timeout') console.warn(`[start gate] released after ${this.startGate.waitedMs.toFixed(0)} ms without art/shader warm done (timeout)`);
      if (st !== 'hold') {
        this.startOverlay?.remove();
        this.startOverlay = null;
      }
    }
    const held = this.startHeld;
    // (commands given in a pause are applied at the tick it stands at and shown at once: ctx.issue)
    let alpha = 1;
    if (this.host) {
      if (!ctx.paused && !held && !w.result) {
        if (this.host.unranTicks > 0) {
          this.acc += this.host.unranTicks * w.dt;
          this.host.unranTicks = 0;
        }
        this.acc = Math.min(this.acc + dtReal * ctx.speed, w.dt * MAX_TICKS_PER_FRAME);
        this.pumpWorker();
        // Behind = requested time keeps piling up because the worker cannot keep pace.
        const behind = this.acc >= w.dt * (MAX_TICKS_PER_FRAME - 1);
        this.lagTicks = behind ? Math.round(this.acc / w.dt) : 0;
        this.slowSmoothed = this.slowSmoothed * 0.9 + (behind ? 1 : 0) * 0.1;
        this.slowBadge.style.display = this.slowSmoothed > 0.5 && !this.attract ? '' : 'none';
        // Interpolate across the last batch over the time the batch is expected to take.
        const span = (this.host.lastBatch * w.dt * 1000) / Math.max(0.25, ctx.speed);
        alpha = Math.min(1, (now - this.host.lastSnapAt) / Math.max(16, span));
      }
    } else if (!ctx.paused && !held && !w.result) {
      this.acc += dtReal * ctx.speed;
      let n = 0;
      // Time-box the simulation per frame so rendering/input stay responsive. If the sim cannot
      // keep up, the game runs slower than requested instead of freezing (shown in the HUD).
      const t0 = performance.now();
      while (this.acc >= w.dt && n < MAX_TICKS_PER_FRAME && (n === 0 || performance.now() - t0 < SIM_BUDGET_MS)) {
        this.bus.flush(this.match);
        step(this.match);
        this.acc -= w.dt;
        n++;
      }
      const behind = this.acc > w.dt * 2;
      this.lagTicks = behind ? Math.round(this.acc / w.dt) : 0;
      if (behind) this.acc = w.dt * 2;
      this.slowSmoothed = this.slowSmoothed * 0.9 + (behind ? 1 : 0) * 0.1;
      this.slowBadge.style.display = this.slowSmoothed > 0.5 && !this.attract ? '' : 'none';
    }
    this.input?.update(dtReal);
    this.camera?.update(dtReal);
    this.onFrame?.(dtReal);
    if (!this.host) alpha = ctx.paused ? 1 : Math.min(1, this.acc / w.dt);
    // Audio reads world.fx before the renderer consumes it.
    this.audio.update(dtReal, w, this.renderer.rig, ctx.paused || held, !this.renderSuspended);
    this.cues.update(w);
    this.stats?.begin();
    if (!this.renderSuspended) this.renderer.frame(alpha, ctx.paused || held ? 0 : dtReal * ctx.speed);
    this.stats?.end(!this.renderSuspended);
    this.hudTimer -= dtReal;
    if (this.hud && this.hudTimer <= 0) {
      this.hud.refresh();
      this.hudTimer = 0.2;
    }
    if (!this.attract) this.checkEnd();
    this.raf = requestAnimationFrame(this.frame);
  };

  private checkEnd(): void {
    const w = this.match.world;
    const me = w.factions[this.ctx.playerId];
    if (w.result && !this.resultsShown) {
      this.resultsShown = true;
      showResults(this.root, w, this.ctx.playerId, this.ctx.spectator, { ...this.exits, watch: () => undefined });
    } else if (!this.ctx.spectator && me && !me.alive && !this.playerDeadShown && !w.result) {
      this.playerDeadShown = true;
      this.renderer.fog = false;
      showResults(this.root, w, this.ctx.playerId, this.ctx.spectator, { ...this.exits, watch: () => undefined });
    }
  }

  /** Run the simulation forward without rendering (QA helper; also warms up the title battle). */
  async fastForward(seconds: number, budgetMs = 60000): Promise<void> {
    if (this.host) {
      await this.host.fastForward(seconds, budgetMs);
      return;
    }
    const w = this.match.world;
    const n = Math.round(seconds * w.tickHz);
    for (let i = 0; i < n && !w.result; i++) {
      this.bus.flush(this.match);
      step(this.match);
      if (w.fx.length > 3000) w.fx.length = 0;
    }
  }

  /**
   * QA helper: run the simulation to absolute game time `seconds` (tick = round(seconds x tickHz)),
   * whatever ran before (loading runs the game live, so a relative fastForward lands somewhere
   * different on every load). No-op if already past. Resolves with the tick reached. Pause first
   * (`ctx.paused = true`) to hold the state there.
   */
  async fastForwardTo(seconds: number, budgetMs = 600000): Promise<number> {
    const w = this.match.world;
    const target = Math.round(seconds * w.tickHz);
    const t0 = performance.now();
    while (w.tick < target && !w.result && performance.now() - t0 < budgetMs) {
      const before = w.tick;
      const left = budgetMs - (performance.now() - t0);
      if (this.host) await this.host.fastForwardTo(target, Math.min(left, 60000));
      else runToTick(this.match, this.bus, target, left);
      if (w.tick === before) break; // no progress (match over or worker stalled)
    }
    return w.tick;
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
    this.startOverlay?.remove();
    this.audio.dispose();
    this.cues.dispose();
    this.host?.dispose();
    window.removeEventListener('resize', this.onResize);
    this.offSettings();
    this.pauseMenu?.();
    this.input?.dispose();
    this.camera?.dispose();
    this.stats?.dispose();
    this.hud?.dispose();
    this.renderer.dispose();
    // Free the WebGL context now: the title screen and matches create one each.
    this.renderer.renderer.forceContextLoss();
    this.root.innerHTML = '';
  }
}
