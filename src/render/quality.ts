/** Render quality tiers, highest first. `auto` starts at the device's tier and follows the frame time (GOVERNOR). */
export type QualityMode = 'auto' | 'high' | 'medium' | 'low';
export type QualityLevel = 0 | 1 | 2;

export interface QualityProfile {
  /** Shadow map resolution (0 = shadows off). */
  readonly shadowMap: number;
  /** Soldier figures cast shadows when zoomed in. */
  readonly soldierShadows: boolean;
  /** Device pixel ratio cap. */
  readonly maxPixelRatio: number;
  /** Ground clutter (rocks, shrubs). */
  readonly scatter: boolean;
  /** Town detail (street furniture, gardens, yards, telegraph poles) and chimney smoke. */
  readonly townProps: boolean;
  /** Procedural ground texture in the terrain shader (2.2). */
  readonly groundDetail: boolean;
}

export const QUALITY_PROFILES: readonly QualityProfile[] = [
  { shadowMap: 2048, soldierShadows: true, maxPixelRatio: 2, scatter: true, townProps: true, groundDetail: true },
  // 6.0: rocks and shrubs, street furniture and gardens (static, tiled, instanced or merged) are on
  // every tier: a village at medium or low was bare for the sake of a few draw calls.
  { shadowMap: 1024, soldierShadows: false, maxPixelRatio: 1.5, scatter: true, townProps: true, groundDetail: true },
  { shadowMap: 0, soldierShadows: false, maxPixelRatio: 1, scatter: true, townProps: true, groundDetail: true },
];

const LEVEL_OF: Record<Exclude<QualityMode, 'auto'>, QualityLevel> = { high: 0, medium: 1, low: 2 };

/** One step of relief inside a tier: cheaper knobs lowered before the tier itself is. */
export interface Relief {
  /** Factor on the tier's device pixel ratio (render resolution). */
  readonly pixelRatio: number;
  /** Factor on the player's smoke amount. */
  readonly smoke: number;
}

/**
 * Every number of the auto governor (6.0). The owner plays on medium: it must not fall to low on a
 * shader-compile stall or a few heavy seconds, so a step down needs a long sustained overload, and
 * medium first gives up resolution and smoke (`relief`, in order) before the tier changes. With
 * sustained headroom it climbs back the same way (never above the device's starting tier).
 */
export const GOVERNOR = {
  /** Smoothed frame time (ms) above which the machine counts as overloaded. */
  slowMs: 24,
  /** Smoothed frame time (ms) at or under which it counts as having headroom (a steady 60 Hz is 16.7). */
  fastMs: 18,
  /** Frames of the first seconds in auto mode are not judged (asset upload, shader warm-up). */
  warmupS: 45,
  /** Overload must last this long (s) before a step down; time under `slowMs` pays it back twice as fast. */
  downHoldS: 18,
  /** Headroom must last this long (s) before a step up; any frame time over `fastMs` restarts it. */
  upHoldS: 40,
  /** Minimum spacing between two automatic changes (s). */
  cooldownS: 20,
  /** A frame gap longer than this (s) is a pause or a hidden tab, not a slow frame. */
  gapS: 0.1,
  /** Automatic changes per match (steps of relief and tier, both directions); then the state stays. */
  maxChanges: 10,
  /** Steps up per match; a step up that had to be taken back within `regretS` ends climbing. */
  maxUps: 3,
  regretS: 90,
  /** The tier that takes relief steps before stepping down (medium -> low). */
  reliefLevel: 1,
  /** Relief steps in order (index 0 = none). */
  relief: [
    { pixelRatio: 1, smoke: 1 },
    { pixelRatio: 0.85, smoke: 1 },
    { pixelRatio: 0.7, smoke: 1 },
    { pixelRatio: 0.7, smoke: 0.6 },
  ] as readonly Relief[],
} as const;

/** What the starting tier is guessed from (auto mode). */
export interface DeviceHint {
  /** Unmasked WebGL renderer string ('' when the browser hides it). */
  readonly gpu: string;
  /** Logical CPU cores (navigator.hardwareConcurrency; 0 = unknown). */
  readonly cores: number;
}

/**
 * Starting tier for auto mode (2.2). 2.1 always started high and waited for 3 s of slow frames,
 * so weak machines stuttered through the opening of every match: software rasterisers start
 * low, integrated / mobile GPUs and machines with few cores (the simulation worker needs one
 * of them) start medium; everything else starts high and still steps down when slow.
 */
export function initialLevel(hint: DeviceHint): QualityLevel {
  const gpu = hint.gpu.toLowerCase();
  if (/swiftshader|llvmpipe|softpipe|software|basic render|microsoft basic/.test(gpu)) return 2;
  // Intel Arc cards are discrete; every other Intel GPU (HD / UHD / Iris) is integrated.
  const integrated = /intel|mali|adreno|powervr|videocore|apple a\d/.test(gpu) && !/\barc\b/.test(gpu);
  if (integrated) return 1;
  if (hint.cores > 0 && hint.cores <= 4) return 1;
  return 0;
}

/** Device hint from a live WebGL context (renderer string where the browser exposes it). */
export function deviceHint(gl: WebGLRenderingContext | WebGL2RenderingContext): DeviceHint {
  let gpu = '';
  try {
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    gpu = String((ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) ?? '');
  } catch {
    gpu = '';
  }
  const cores = typeof navigator !== 'undefined' ? navigator.hardwareConcurrency ?? 0 : 0;
  return { gpu, cores };
}

/**
 * Decides the active quality tier. In auto mode it watches the smoothed real frame time (GOVERNOR):
 * a long sustained overload first takes relief steps inside the medium tier (resolution, then
 * smoke), then lowers the tier; sustained headroom climbs back, with hysteresis and a cap on changes.
 */
export class QualityGovernor {
  level: QualityLevel = 0;
  /** Index into GOVERNOR.relief (0 = none); only ever above 0 in auto mode on the relief tier. */
  reliefStep = 0;
  /** Where auto mode starts (from the device hint). */
  private autoStart: QualityLevel = 0;
  private mode: QualityMode = 'auto';
  private ema = 16;
  private slowFor = 0;
  private fastFor = 0;
  private sinceChange: number = GOVERNOR.cooldownS;
  /** Judged frame time so far in auto mode (s): the warm-up clock. */
  private judged = 0;
  private changes = 0;
  private ups = 0;
  private sinceUp = Infinity;
  private climbing = true;
  private reliefDirty = false;

  /** Set the auto-mode starting tier (applies now when in auto mode and nothing stepped yet). */
  setAutoStart(level: QualityLevel): void {
    this.autoStart = level;
    if (this.mode === 'auto' && this.level < level) this.level = level;
  }

  setMode(mode: QualityMode): QualityLevel {
    const was = this.mode;
    this.mode = mode;
    if (mode !== 'auto') this.level = LEVEL_OF[mode];
    else if (was !== 'auto') {
      // Back to auto: start at the device's tier again and let the frame-time watch decide.
      this.level = this.autoStart;
      this.ema = 16;
      this.sinceChange = GOVERNOR.cooldownS;
    }
    if (mode !== 'auto' || was !== 'auto') {
      if (this.reliefStep !== 0) this.reliefDirty = true;
      this.reliefStep = 0;
    }
    this.slowFor = 0;
    this.fastFor = 0;
    return this.level;
  }

  get profile(): QualityProfile {
    return QUALITY_PROFILES[this.level];
  }

  /** The relief in force (resolution and smoke factors inside the tier). */
  get relief(): Relief {
    return GOVERNOR.relief[this.reliefStep];
  }

  /** True once after the relief step changed without a tier change (the renderer re-applies resolution and smoke). */
  takeReliefChange(): boolean {
    const d = this.reliefDirty;
    this.reliefDirty = false;
    return d;
  }

  private changed(up: boolean): void {
    this.slowFor = 0;
    this.fastFor = 0;
    this.sinceChange = 0;
    this.ema = 16;
    this.changes++;
    if (up) {
      this.ups++;
      this.sinceUp = 0;
    } else if (this.sinceUp < GOVERNOR.regretS) this.climbing = false;
  }

  /**
   * Feed one frame's real duration; returns the new level when the tier changed, else null (a
   * relief step is reported by takeReliefChange).
   * `canStep(next)`: false holds a due tier step (and keeps the measured time) until the next tier's programs are
   * drawn by the shader warm, so a step never relinks programs inside a frame (perceptual/shaderWarm.ts).
   */
  update(realDt: number, canStep?: (next: QualityLevel) => boolean): QualityLevel | null {
    if (this.mode !== 'auto') return null;
    // Ignore pauses / tab switches: a 100 ms+ gap is not a slow frame.
    if (!(realDt > 0) || realDt > GOVERNOR.gapS) return null;
    this.judged += realDt;
    if (this.judged < GOVERNOR.warmupS) return null;
    this.sinceChange += realDt;
    this.sinceUp += realDt;
    this.ema += (realDt * 1000 - this.ema) * 0.08;
    if (this.ema > GOVERNOR.slowMs) this.slowFor += realDt;
    else this.slowFor = Math.max(0, this.slowFor - realDt * 2);
    this.fastFor = this.ema <= GOVERNOR.fastMs ? this.fastFor + realDt : 0;
    if (this.changes >= GOVERNOR.maxChanges || this.sinceChange < GOVERNOR.cooldownS) return null;
    if (this.slowFor >= GOVERNOR.downHoldS) {
      if (this.level === GOVERNOR.reliefLevel && this.reliefStep < GOVERNOR.relief.length - 1) {
        this.reliefStep++;
        this.reliefDirty = true;
        this.changed(false);
        return null;
      }
      if (this.level >= 2) return null;
      if (canStep && !canStep((this.level + 1) as QualityLevel)) return null;
      this.level = (this.level + 1) as QualityLevel;
      // The lower tier starts without relief: it is far cheaper than the relieved tier above it.
      if (this.reliefStep !== 0) this.reliefDirty = true;
      this.reliefStep = 0;
      this.changed(false);
      return this.level;
    }
    if (this.fastFor >= GOVERNOR.upHoldS && this.climbing && this.ups < GOVERNOR.maxUps) {
      if (this.reliefStep > 0) {
        this.reliefStep--;
        this.reliefDirty = true;
        this.changed(true);
        return null;
      }
      if (this.level <= this.autoStart) return null;
      if (canStep && !canStep((this.level - 1) as QualityLevel)) return null;
      this.level = (this.level - 1) as QualityLevel;
      // Back on the relief tier fully relieved: the next climbs give resolution and smoke back.
      this.reliefStep = this.level === GOVERNOR.reliefLevel ? GOVERNOR.relief.length - 1 : 0;
      if (this.reliefStep !== 0) this.reliefDirty = true;
      this.changed(true);
      return this.level;
    }
    return null;
  }
}
