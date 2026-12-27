/** Player settings shared by the title screen and the in-game pause menu (VISUAL_UX §9 "设置"). */
export interface Settings {
  readonly uiScale: number; // 0.8 – 1.5
  readonly smoke: number; // 0 – 1.5
  readonly shake: boolean;
  /** Audio volumes 0 – 1 and mute (src/audio). */
  readonly volMaster: number;
  readonly volMusic: number;
  readonly volSfx: number;
  readonly muted: boolean;
  /** Render quality: 'auto' lowers shadows/resolution when frames are slow (src/render/quality). */
  readonly quality: 'auto' | 'high' | 'medium' | 'low';
  /** Ask GitHub for a newer release on start (V22_SPEC §9). */
  readonly checkUpdates: boolean;
  /** 3.0: time-of-day drift over the war (off = the fixed 2.x late-afternoon light). */
  readonly dayCycle: boolean;
  /**
   * 5.0: depth of field at close zoom (high and medium tiers; on by default). Saved under a new key
   * so players who had the 3.0 tilt-shift (`depthBlur`, off by default) get the new default.
   */
  readonly depthOfField: boolean;
  /** 5.1: small unit counters stay above the troops at the mid zoom (off: they fade in further out). */
  readonly unitCountersMid: boolean;
  /** 6.0: ambient occlusion (soft contact shading; high and medium tiers; on by default). */
  readonly ambientOcclusion: boolean;
  /** How often the troops wire home (ui/wirePanel.ts); off: only the HQ's event log is shown there. */
  readonly telegrams: 'off' | 'few' | 'normal' | 'many';
}

const KEY = 'lwg.settings';
/** Earlier music defaults (5.1.0, first 5.1.1 build): too loud over the battle. */
const OLD_VOL_MUSIC: readonly unknown[] = [0.55, 0.4];
export const SETTINGS_DEFAULTS: Settings = { uiScale: 1, smoke: 1, shake: true, volMaster: 0.8, volMusic: 0.3, volSfx: 0.8, muted: false, quality: 'auto', checkUpdates: true, dayCycle: true, depthOfField: true, unitCountersMid: false, ambientOcclusion: true, telegrams: 'normal' };
const DEFAULTS = SETTINGS_DEFAULTS;
const QUALITIES: readonly Settings['quality'][] = ['auto', 'high', 'medium', 'low'];
export const TELEGRAM_RATES: readonly Settings['telegrams'][] = ['off', 'few', 'normal', 'many'];

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const vol = (v: unknown, d: number): number => (Number.isFinite(Number(v ?? d)) ? clamp(Number(v ?? d), 0, 1) : d);

/** Every settings change saves all fields, so an untouched old music default moves to the new one. */
export function migrateMusicVolume(saved: unknown): number {
  return OLD_VOL_MUSIC.includes(saved) ? DEFAULTS.volMusic : vol(saved, DEFAULTS.volMusic);
}

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULTS;
    const v = JSON.parse(raw) as Partial<Settings>;
    return {
      uiScale: clamp(Number(v.uiScale ?? DEFAULTS.uiScale) || 1, 0.8, 1.5),
      smoke: clamp(Number(v.smoke ?? DEFAULTS.smoke), 0, 1.5),
      shake: typeof v.shake === 'boolean' ? v.shake : DEFAULTS.shake,
      volMaster: vol(v.volMaster, DEFAULTS.volMaster),
      volMusic: migrateMusicVolume(v.volMusic),
      volSfx: vol(v.volSfx, DEFAULTS.volSfx),
      muted: typeof v.muted === 'boolean' ? v.muted : DEFAULTS.muted,
      checkUpdates: typeof v.checkUpdates === 'boolean' ? v.checkUpdates : DEFAULTS.checkUpdates,
      dayCycle: typeof v.dayCycle === 'boolean' ? v.dayCycle : DEFAULTS.dayCycle,
      depthOfField: typeof v.depthOfField === 'boolean' ? v.depthOfField : DEFAULTS.depthOfField,
      unitCountersMid: typeof v.unitCountersMid === 'boolean' ? v.unitCountersMid : DEFAULTS.unitCountersMid,
      ambientOcclusion: typeof v.ambientOcclusion === 'boolean' ? v.ambientOcclusion : DEFAULTS.ambientOcclusion,
      telegrams: TELEGRAM_RATES.includes(v.telegrams as Settings['telegrams']) ? (v.telegrams as Settings['telegrams']) : DEFAULTS.telegrams,
      quality: QUALITIES.includes(v.quality as Settings['quality']) ? (v.quality as Settings['quality']) : DEFAULTS.quality,
    };
  } catch {
    return DEFAULTS;
  }
}

let current: Settings = load();
const listeners = new Set<(s: Settings) => void>();

export function settings(): Settings {
  return current;
}

export function updateSettings(patch: Partial<Settings>): Settings {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // storage unavailable: settings still apply for this session
  }
  applyUiScale();
  for (const fn of listeners) fn(current);
  return current;
}

export function onSettingsChange(fn: (s: Settings) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function applyUiScale(): void {
  document.documentElement.style.setProperty('--ui', String(current.uiScale));
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}
