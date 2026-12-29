import type { Recipe, Rgb, StageSpec } from '../recipeTypes';
import { SMOKE_FILL } from '../layout';
import { HOT, PAL } from './palette';

/**
 * The one template of every burst: a shell, a rocket, a bomb, a missile, a charge, a round into water. A burst is the
 * same few parts in the same order, and a `BlastLook` says how much of each: 1 the flash, 2 sparks, 3 bare flame,
 * 4 fire that turns into smoke (the picture itself burns and goes out), 5 earth or water thrown up (one tall upright
 * picture, with a few clumps flying round it), 6 dust rolling out along the ground, 7 clods and grit that fall, 8 thin
 * smoke that hangs. A part that is not named is not there. A new weapon is a row of numbers here (or an old row at
 * another scale: arsenal.ts), never a new set of stages. Only 8 counts as lasting smoke, which a crowded view leaves out
 * (coverageBudget.ts): the burst itself is always whole.
 *
 * All values are for scale 1 (a field-gun shell); the scale of the weapon makes them grow (DEFAULT_SCALE).
 */
export interface BlastLook {
  /** Width of the flash (m), how long it lasts (s, 0.08), and the light it throws on the ground (1 = as wide). */
  readonly flash: number;
  readonly flashS?: number;
  readonly sparks?: { readonly n: number; readonly speed: number; readonly life?: number; readonly size?: number; /** Half-angle round straight up (deg). */ readonly cone?: number; readonly glow?: boolean };
  /** Bare flame: pictures, width at the end (m), life (s), speed outward (m/s). */
  readonly fire?: { readonly n: number; readonly size: number; readonly life: number; readonly out: number };
  /** Fire that turns to smoke. `heat`: how bright, `heatS`: how long it glows (s); `up`, `out`: speeds (m/s); `at`: height (m); `rise`: pull of the heat (m/s²). */
  readonly smoke?: {
    readonly n: number; readonly size: number; readonly life: number; readonly heat: number; readonly heatS: number; readonly up: number; readonly out?: number;
    readonly at?: number; readonly rise?: number; readonly tone: readonly Rgb[]; readonly to?: readonly Rgb[]; readonly alpha?: number; readonly delay?: number; /** In front of the earth and dust (else behind them). */ readonly over?: boolean;
  };
  /** Thrown up: height (m), life (s), how many pictures; `clumps` more fly round it at `speed` (m/s), up to `cone` deg from straight up. */
  readonly jet?: { readonly high: number; readonly life: number; readonly n?: number; readonly clumps?: number; readonly speed?: number; readonly cone?: number; readonly tone: readonly Rgb[]; readonly tip: readonly Rgb[] };
  /** Dust (or foam) along the ground: how fast it runs out (m/s), its size and life. */
  readonly skirt?: { readonly n: number; readonly out: number; readonly size: number; readonly life: number; readonly tone: readonly Rgb[]; readonly alpha?: number };
  readonly clods?: { readonly n: number; readonly speed: number; readonly size?: number; readonly tone?: readonly Rgb[] };
  /** Drops or grit that patter down. */
  readonly grit?: { readonly n: number; readonly speed: number; readonly tone: readonly Rgb[]; readonly life?: number };
  /** Thin smoke that stays: life (s), size (m), how dense. */
  readonly hang?: { readonly n: number; readonly size: number; readonly life: number; readonly alpha: number; readonly tone: readonly Rgb[]; readonly at?: number };
}

const r = (v: number, k: number): readonly [number, number] => [v * (1 - k), v * (1 + k)];

/** The stages of a look, first to last. */
export function blast(id: string, b: BlastLook): Recipe {
  const s: StageSpec[] = [];
  const fs = b.flashS ?? 0.08;
  s.push({
    name: 'flash', pool: 'fire', count: [1, 1], scale: { count: 0, life: 0.2 }, lift: r(b.flash * 0.18, 0.15), speed: [0, 0], life: r(fs, 0.15),
    size0: r(b.flash * 0.7, 0.05), size1: r(b.flash, 0.08), grow: 0.6, color0: [HOT.flash], alpha: [1, 1], fadeOut: 1.5, variant: 3, add: 1,
  });
  if (b.sparks?.glow !== false) s.push({
    name: 'groundGlow', pool: 'fire', count: [1, 1], scale: { count: 0, life: 0.2 }, maxTier: 1, lift: [0.4, 0.4], speed: [0, 0], life: r(fs * 1.4, 0.1),
    size0: r(b.flash * 0.7, 0), size1: r(b.flash * 0.9, 0), color0: [HOT.groundGlow], alpha: [0.25, 0.25], fadeOut: 2, variant: 3, add: 1,
  });
  if (b.sparks) {
    const q = b.sparks;
    const life = q.life ?? 0.35;
    s.push({
      name: 'sparks', pool: 'streak', count: r(q.n, 0.15), farCount: 0.2, minPx: 0.4, maxTier: 1, lift: [0.5, 1], axis: 'up', cone: [0, q.cone ?? 80], speed: r(q.speed, 0.38), drag: [1.2, 1.8], grav: 9.8,
      life: r(life, 0.4), size0: r(q.size ?? 0.19, 0.15), size1: r((q.size ?? 0.19) * 0.45, 0.1), aux: [0.03, 0.045], color0: [HOT.spark], color1: [HOT.sparkCool], colT: life, alpha: [1, 1], fadeOut: 0.8, add: 1,
    });
  }
  if (b.fire) {
    const q = b.fire;
    for (const v of [0, 1]) s.push({
      name: v ? 'tongues' : 'fire', pool: 'fire', count: r(q.n / 2, 0.2), farCount: v ? 0.4 : 1, scale: { count: 0.35 }, lift: r(q.size * 0.3, 0.4), shape: 'sphere', radius: [0, q.size * 0.25], axis: 'up', cone: [0, 80],
      speed: r(q.out * (v ? 1.7 : 0.8), 0.35), drag: [5, 6.5], grav: -3, life: r(q.life * (v ? 0.8 : 1), 0.25), size0: r(q.size * (v ? 0.3 : 0.45), 0.15), size1: r(q.size * (v ? 0.7 : 1), 0.15), grow: 2.2, spin: [0.3, 1.4],
      color0: [HOT.fireball], color1: [HOT.fireballCool], colT: q.life, alpha: [0.92, 1], fadeOut: 0.8, variant: v, add: v ? 0.6 : 0.45,
    });
  }
  const smoke = (q: NonNullable<BlastLook['smoke']>): void => {
    s.push({
      name: 'smoke', pool: 'smoke', band: 'short', count: r(q.n, 0.15), scale: { count: 0.3 }, delay: [0, q.delay ?? 0.06], shape: 'sphere', radius: [0, q.size * 0.22], lift: r(q.at ?? q.size * 0.3, 0.3), axis: 'up', cone: [0, 75], speed: r(Math.max(q.up, q.out ?? 0), 0.4),
      drag: [1.6, 2.3], grav: -(q.rise ?? 1), wind: 0.55, turb: [0.5, 1.4], life: r(q.life, 0.22), size0: r(q.size * 0.4, 0.15), size1: r(q.size, 0.15), grow: 3, spin: [0.1, 0.45], color0: q.tone, ...(q.to ? { color1: q.to, colT: q.life * 0.6 } : {}),
      jitter: 0.1, alpha: r(q.alpha ?? 0.94, 0.05), fadeIn: 0.02, fadeOut: 1.2, variant: 1, heat: q.heat, heatS: q.heatS,
    });
  };
  if (b.smoke && !b.smoke.over) smoke(b.smoke);
  if (b.skirt) {
    const q = b.skirt;
    s.push({
      name: 'skirt', pool: 'smoke', band: 'short', count: r(q.n, 0.15), scale: { count: 0.4 }, delay: [0.02, 0.12], shape: 'ring', radius: [1, 2.5], lift: r(q.size * 0.14, 0.2), axis: 'radial', cone: [0, 7], speed: r(q.out, 0.25),
      drag: [1.8, 2.5], wind: 0.5, turb: [0.4, 1.2], life: r(q.life, 0.25), size0: r(q.size * 0.4, 0.15), size1: r(q.size, 0.15), grow: 2, spin: [0.1, 0.4], color0: q.tone, jitter: 0.1, alpha: r(q.alpha ?? 0.8, 0.1),
      fadeIn: 0.05, fadeOut: 1.3, variant: 1,
    });
  }
  if (b.jet) {
    const q = b.jet;
    const quad = q.high / JET_FILL / SMOKE_FILL;
    s.push({
      // (upright: its foot stands on the ground, whatever the camera does)
      name: 'jet', pool: 'smoke', band: 'short', count: [q.n ?? 1, q.n ?? 1], scale: { count: 0 }, shape: 'disc', radius: [0, (q.n ?? 1) > 1 ? q.high * 0.12 : 0], lift: r((q.high / JET_FILL) * JET_FOOT, 0), upright: true, speed: [0, 0], wind: 0.25,
      life: r(q.life, 0.12), size0: r(quad, 0.08), size1: r(quad * 1.12, 0.08), grow: 1, color0: q.tone, color1: q.tip, colT: q.life * 0.8, jitter: 0.06, alpha: [1, 1], fadeOut: 1.2, variant: 3, heat: b.fire || b.smoke ? 0.5 : 0, heatS: 0.3,
    });
    if (q.clumps) s.push({
      name: 'clumps', pool: 'smoke', band: 'short', count: r(q.clumps, 0.2), farCount: 0.4, scale: { count: 0.4 }, chain: { links: 3, rootSpeed: 0.55, tipSize: 0.7, tipColor: q.tip, linkDelay: 0.012 }, lift: [0.6, 1.2], shape: 'disc', radius: [0.3, 1.4],
      axis: 'up', cone: [12, q.cone ?? 48], speed: r(q.speed ?? 52, 0.25), drag: [2.3, 2.9], grav: 7, wind: 0.3, turb: [0.4, 1.2], life: r(q.life * 0.7, 0.2), size0: r(q.high * 0.13, 0.15), size1: r(q.high * 0.42, 0.2), grow: 1.6,
      spin: [0.1, 0.5], color0: q.tone, jitter: 0.1, alpha: [0.9, 1], fadeIn: 0.02, fadeOut: 1.3, variant: 1,
    });
  }
  if (b.smoke?.over) smoke(b.smoke);
  if (b.clods) {
    const q = b.clods;
    const z = q.size ?? 0.6;
    const tone = q.tone ?? [PAL.clod, PAL.clodDark, PAL.earthDark];
    s.push({
      name: 'clods', pool: 'debris', count: r(q.n, 0.18), farCount: 0.25, minPx: 0.8, maxTier: 1, lift: [0.4, 1], axis: 'up', cone: [8, 64], speed: r(q.speed, 0.45), drag: [0.2, 0.4], grav: 9.8,
      life: [12, 14], size0: [z * 0.3, z * 1.5], size1: [z * 0.26, z * 1.2], aux: [z * 0.13, z * 0.35], spin: [4, 12], color0: tone, jitter: 0.25, alpha: [1, 1], land: true,
      onLand: {
        name: 'landDust', pool: 'smoke', count: [0.35, 0.5], scale: { count: 0 }, minPx: 2, maxTier: 0, lift: [0.2, 0.4], speed: [0.5, 1.2], drag: [2, 2], wind: 0.4, life: [1.1, 1.8], size0: [0.6, 0.9], size1: [2, 2.9],
        grow: 2.5, color0: [PAL.dust], alpha: [0.5, 0.6], fadeOut: 1.4, variant: 0,
      },
    });
  }
  if (b.grit) {
    const q = b.grit;
    const life = q.life ?? 1.6;
    s.push({
      name: 'grit', pool: 'streak', count: r(q.n, 0.18), farCount: 0.15, minPx: 0.5, maxTier: 1, lift: [0.3, 0.8], shape: 'disc', radius: [0.2, 1], axis: 'up', cone: [4, 62], speed: r(q.speed, 0.4), drag: [0.9, 1.5], grav: 9.8,
      life: r(life, 0.3), size0: [0.14, 0.27], size1: [0.12, 0.2], aux: [0.03, 0.06], color0: q.tone, alpha: [1, 1], fadeOut: 2, land: true,
    });
  }
  if (b.hang) {
    const q = b.hang;
    s.push({
      name: 'hang', pool: 'smoke', count: r(q.n, 0.2), smoky: true, scale: { count: 0.3 }, delay: [0.8, 2.2], shape: 'disc', radius: [0, q.size * 0.4], lift: r(q.at ?? q.size * 0.4, 0.4), speed: [0.4, 1.2], drag: [0.6, 0.8], grav: -0.15, wind: 0.8, turb: [1, 2.5],
      life: r(q.life, 0.2), size0: r(q.size * 0.6, 0.15), size1: r(q.size, 0.15), grow: 1, spin: [0.02, 0.12], color0: q.tone, alpha: r(q.alpha, 0.12), fadeIn: 2, fadeOut: 1.2, variant: 2,
    });
  }
  return { id, stages: s };
}

/** The jet's picture: how much of its quad it is high, and how far its middle is over its foot (in quads; assets-src/fx/bake `jet`). */
export const JET_FILL = 0.86;
export const JET_FOOT = 0.31;

/** What the ground is made of: earth, or snow over earth. */
export interface Soil { readonly deep: readonly Rgb[]; readonly tip: readonly Rgb[]; readonly dust: readonly Rgb[] }
export const SOIL = {
  summer: { deep: [PAL.earthDark, PAL.earthBrown], tip: [PAL.earthTan, PAL.burstBrown], dust: [PAL.burstBrown, PAL.earthTan, PAL.earthBrown] },
  winter: { deep: [PAL.earthDark, PAL.earthBrown], tip: [PAL.snowDirty, PAL.earthTip], dust: [PAL.snow, PAL.snowDirty] },
} as const satisfies Record<string, Soil>;

const NEUTRAL_DUST = [PAL.burstBrown, PAL.smokeDark];
const WATER = [PAL.water, PAL.foam];

/** Every kind of burst (arsenal.ts gives each weapon one of them). */
export function blastLooks(g: Soil): Readonly<Record<BlastId, BlastLook>> {
  return {
    // A field-gun shell: it digs in, and the ground goes up in a tall dark crown.
    shell: {
      flash: 12, sparks: { n: 18, speed: 44 }, fire: { n: 7, size: 6, life: 0.22, out: 14 },
      jet: { high: 33, life: 4.2, n: 2, tone: g.deep, tip: g.tip }, smoke: { n: 5, size: 19, life: 4.2, heat: 1.6, heatS: 0.35, up: 14, at: 4, tone: [PAL.soot, PAL.oilGrey], to: [PAL.smokeDark] },
      skirt: { n: 11, out: 15, size: 16, life: 4.2, tone: g.dust }, clods: { n: 16, speed: 19 }, grit: { n: 34, speed: 32, tone: [PAL.earthDark, PAL.clod, PAL.earthBrown] },
      hang: { n: 2, size: 15, life: 7, alpha: 0.18, tone: NEUTRAL_DUST },
    },
    // A mortar bomb goes off on top of the ground: a flat star of splinters and a low grey puff.
    mortar: {
      flash: 11, sparks: { n: 34, speed: 52, cone: 90 }, fire: { n: 4, size: 5, life: 0.16, out: 16 },
      jet: { high: 17, life: 2.4, n: 2, clumps: 4, speed: 40, cone: 72, tone: g.deep, tip: g.tip }, smoke: { n: 5, size: 15, life: 3, heat: 1.2, heatS: 0.25, up: 5, out: 8, tone: [PAL.burstGrey, PAL.smokeDark] },
      skirt: { n: 8, out: 17, size: 11, life: 2.6, tone: g.dust, alpha: 0.65 }, clods: { n: 6, speed: 15, size: 0.4 }, grit: { n: 30, speed: 30, tone: [PAL.clod, PAL.earthBrown] },
      hang: { n: 1, size: 12, life: 6, alpha: 0.24, tone: NEUTRAL_DUST },
    },
    // A rocket of a salvo: more fire than earth. A ball of flame that rolls up into black smoke, and burning bits flung far.
    rocket: {
      flash: 16, flashS: 0.11, sparks: { n: 46, speed: 48, life: 0.8, size: 0.26 }, fire: { n: 12, size: 10, life: 0.5, out: 20 },
      smoke: { n: 9, size: 21, life: 4.6, heat: 4.5, heatS: 0.9, up: 11, rise: 2.4, tone: [PAL.soot, PAL.oilGrey], to: [PAL.oilGrey, PAL.smokeDark], over: true },
      jet: { high: 12, life: 2.4, tone: [PAL.earthDark, PAL.soot], tip: g.tip },
      skirt: { n: 8, out: 21, size: 13, life: 3, tone: g.dust, alpha: 0.7 }, clods: { n: 7, speed: 22, size: 0.45, tone: [PAL.metalHot, PAL.clodDark] },
      hang: { n: 2, size: 15, life: 8, alpha: 0.26, tone: [PAL.smokeDark] },
    },
    // A bomb goes deep before it bursts: a huge column of earth, very little fire, a ring of dust that runs out over the fields.
    bomb: {
      flash: 13, flashS: 0.1, sparks: { n: 10, speed: 40 }, fire: { n: 6, size: 8, life: 0.3, out: 14 },
      jet: { high: 56, life: 5.6, n: 2, tone: [PAL.earthDark, PAL.clod], tip: [g.deep[1], PAL.burstBrown] }, smoke: { n: 8, size: 22, life: 6, heat: 1.2, heatS: 0.5, up: 14, rise: 0.6, tone: [PAL.earthDark, PAL.burstBrown, PAL.soot] },
      skirt: { n: 22, out: 30, size: 19, life: 5, tone: g.dust }, clods: { n: 30, speed: 24, size: 0.9 }, grit: { n: 46, speed: 38, tone: [PAL.earthDark, PAL.clod, PAL.earthBrown], life: 2.2 },
      hang: { n: 4, size: 19, life: 10, alpha: 0.2, tone: [PAL.burstBrown, PAL.smokeDark] },
    },
    // A missile's warhead: a great ball of fire that lifts off and hangs as a dark head on its stem, over a wall of dust.
    missile: {
      flash: 26, flashS: 0.3, sparks: { n: 60, speed: 66, life: 1, size: 0.3 }, fire: { n: 12, size: 13, life: 0.4, out: 22 },
      smoke: { n: 18, size: 27, life: 10, over: true, heat: 8, heatS: 3.6, up: 16, rise: 2.6, at: 7, delay: 0.5, tone: [PAL.soot, PAL.burstBrown, PAL.oilGrey], to: [PAL.oilGrey, PAL.smokeDark] },
      jet: { high: 23, life: 3.6, n: 2, tone: [PAL.earthDark, PAL.soot], tip: g.tip },
      skirt: { n: 28, out: 40, size: 20, life: 6.5, tone: g.dust, alpha: 0.88 }, clods: { n: 24, speed: 28, size: 0.8 }, grit: { n: 34, speed: 42, tone: [PAL.earthDark, PAL.clod], life: 2.4 },
      hang: { n: 5, size: 22, life: 14, alpha: 0.26, tone: [PAL.smokeDark] },
    },
    // The heaviest shells of the railway guns and battleships: a shell's crown and a missile's fire together.
    heavy: {
      flash: 18, flashS: 0.16, sparks: { n: 34, speed: 56, life: 0.6, size: 0.24 }, fire: { n: 11, size: 10, life: 0.45, out: 20 },
      jet: { high: 41, life: 5.2, n: 4, tone: g.deep, tip: g.tip }, smoke: { n: 9, size: 22, life: 6.5, over: true, heat: 3.8, heatS: 1.1, up: 12, rise: 1.4, tone: [PAL.soot, PAL.burstBrown, PAL.earthDark] },
      skirt: { n: 20, out: 27, size: 18, life: 5, tone: g.dust, alpha: 0.85 }, clods: { n: 24, speed: 25, size: 0.8 }, grit: { n: 40, speed: 38, tone: [PAL.earthDark, PAL.clod, PAL.earthBrown], life: 2 },
      hang: { n: 4, size: 18, life: 10, alpha: 0.2, tone: [PAL.burstBrown, PAL.smokeDark] },
    },
    // A solid shot into the ground: a hard white flash, a spurt of earth, no fire to speak of.
    shot: {
      flash: 13, flashS: 0.06, sparks: { n: 26, speed: 60, cone: 70 }, jet: { high: 28, life: 2.6, tone: g.deep, tip: g.tip },
      skirt: { n: 7, out: 11, size: 13, life: 2.8, tone: g.dust, alpha: 0.65 }, clods: { n: 9, speed: 17, size: 0.5 }, grit: { n: 22, speed: 34, tone: [PAL.clod, PAL.earthBrown] },
      smoke: { n: 2, size: 12, life: 2.6, heat: 1, heatS: 0.2, up: 4, tone: [PAL.burstGrey, PAL.earthTan] },
    },
    // An anti-tank rocket or grenade: a tight ball of fire and a dark puff.
    charge: {
      flash: 14, sparks: { n: 30, speed: 46 }, fire: { n: 7, size: 9, life: 0.3, out: 14 }, smoke: { n: 7, size: 18, life: 4, over: true, heat: 2.6, heatS: 0.5, up: 7, tone: [PAL.burstGrey, PAL.smokeDark] },
      jet: { high: 18, life: 2.4, tone: g.deep, tip: g.tip }, skirt: { n: 11, out: 16, size: 15, life: 3.4, tone: g.dust, alpha: 0.7 }, clods: { n: 9, speed: 18, size: 0.5 },
      hang: { n: 2, size: 13, life: 8, alpha: 0.18, tone: NEUTRAL_DUST },
    },
    // Stores going up: fire on fire, burning rounds flung in arcs, and thick black smoke.
    ammo: {
      flash: 26, flashS: 0.2, sparks: { n: 90, speed: 42, life: 1.7, size: 0.3 }, fire: { n: 14, size: 14, life: 0.45, out: 20 },
      smoke: { n: 15, size: 26, over: true, life: 9, heat: 6, heatS: 1.4, up: 13, rise: 3, delay: 0.7, tone: [PAL.oilBlack, PAL.soot], to: [PAL.oilGrey] },
      skirt: { n: 15, out: 24, size: 17, life: 4, tone: g.dust, alpha: 0.7 }, clods: { n: 22, speed: 22, size: 0.6, tone: [PAL.wood, PAL.metal, PAL.metalHot] },
      hang: { n: 4, size: 18, life: 12, alpha: 0.4, tone: [PAL.smokeDark] },
    },
    // In the air: a hard dark ball.
    air: {
      flash: 12, sparks: { n: 24, speed: 44, cone: 180, glow: false }, fire: { n: 6, size: 6, life: 0.24, out: 12 },
      smoke: { n: 8, size: 19, life: 7, heat: 2.2, heatS: 0.4, up: 5, at: 0, rise: 0.2, tone: [PAL.oilGrey, PAL.burstGrey] },
    },
    // An aircraft that is hit for good: petrol goes up in a ball, bits of it rain down, a black cloud stays where it was.
    aircraft: {
      flash: 13, flashS: 0.1, sparks: { n: 34, speed: 30, life: 1.1, size: 0.26, cone: 180, glow: false }, fire: { n: 12, size: 10, life: 0.6, out: 14 },
      smoke: { n: 9, size: 20, life: 7, over: true, heat: 5, heatS: 0.9, up: 5, at: 0, rise: 0.8, tone: [PAL.oilBlack, PAL.soot], to: [PAL.oilGrey] },
      clods: { n: 9, speed: 12, size: 0.5, tone: [PAL.metal, PAL.metalHot] },
    },
    // Into the sea: a white column that stands and falls back as rain, and a ring of foam.
    splash: {
      flash: 8, jet: { high: 38, life: 3.6, n: 2, tone: WATER, tip: WATER }, skirt: { n: 12, out: 12, size: 8, life: 3.2, tone: [PAL.foam], alpha: 0.5 },
      grit: { n: 30, speed: 26, tone: [PAL.water], life: 1.5 }, hang: { n: 2, size: 14, life: 5.5, alpha: 0.24, tone: [PAL.foam] },
    },
    // A torpedo against a hull: the water goes up as a broad wall, with fire and black smoke in it.
    torpedo: {
      flash: 20, flashS: 0.14, sparks: { n: 30, speed: 46, life: 0.7 }, fire: { n: 9, size: 11, life: 0.5, out: 16 },
      jet: { high: 51, life: 4.6, n: 5, tone: WATER, tip: WATER }, smoke: { n: 10, size: 26, life: 8, heat: 4.5, heatS: 0.9, up: 13, rise: 1.8, tone: [PAL.oilBlack, PAL.oilGrey] },
      skirt: { n: 20, out: 20, size: 11, life: 4.4, tone: [PAL.foam], alpha: 0.62 }, grit: { n: 50, speed: 32, tone: [PAL.water], life: 2 }, clods: { n: 12, speed: 24, tone: [PAL.metal, PAL.metalHot] },
      hang: { n: 4, size: 19, life: 8, alpha: 0.3, tone: [PAL.foam, PAL.smokeGrey] },
    },
    // Depth charges: no flash and no smoke; the sea heaves up in a white dome.
    depth: {
      flash: 1, jet: { high: 31, life: 4, n: 5, tone: WATER, tip: WATER }, skirt: { n: 20, out: 18, size: 12, life: 4.5, tone: [PAL.foam], alpha: 0.62 },
      grit: { n: 40, speed: 24, tone: [PAL.water], life: 1.6 }, hang: { n: 3, size: 16, life: 6, alpha: 0.28, tone: [PAL.foam] },
    },
    // Against a house: brick and plaster, rolling down its front.
    building: {
      flash: 8, fire: { n: 5, size: 6, life: 0.3, out: 10 }, smoke: { n: 12, size: 20, life: 5, heat: 1.6, heatS: 0.35, up: 5, out: 9, at: 1, rise: -1.4, tone: [PAL.masonry, PAL.plaster, PAL.masonryDark], alpha: 0.72 },
      clods: { n: 12, speed: 11, size: 0.5, tone: [PAL.masonry, PAL.masonryDark, PAL.brick, PAL.rubble] }, grit: { n: 26, speed: 20, tone: [PAL.plaster, PAL.masonryDark, PAL.brick], life: 1.3 },
    },
    // Against armour: a white crack, a fan of spall, a small dark puff.
    armour: {
      flash: 5, flashS: 0.06, sparks: { n: 30, speed: 34, life: 0.4, cone: 95, glow: false }, smoke: { n: 4, size: 7, life: 2.8, heat: 1.6, heatS: 0.3, up: 2.5, tone: [PAL.oilGrey], alpha: 0.75 },
      clods: { n: 4, speed: 11, size: 0.3, tone: [PAL.metal] },
    },
    // A tank or a truck blows up.
    vehicle: {
      flash: 14, flashS: 0.11, sparks: { n: 60, speed: 34, life: 0.9, size: 0.27 }, fire: { n: 12, size: 11, life: 0.8, out: 12 },
      smoke: { n: 12, size: 25, over: true, life: 7, heat: 5.5, heatS: 1.1, up: 8, out: 12, rise: 2.2, at: 3, tone: [PAL.oilBlack, PAL.soot], to: [PAL.oilGrey] },
      skirt: { n: 14, out: 23, size: 9, life: 2.2, tone: g.dust, alpha: 0.55 }, clods: { n: 12, speed: 15, size: 0.8, tone: [PAL.metal, PAL.metalHot] },
    },
  };
}

export type BlastId = 'shell' | 'mortar' | 'rocket' | 'bomb' | 'missile' | 'heavy' | 'shot' | 'charge' | 'ammo' | 'air' | 'aircraft' | 'splash' | 'torpedo' | 'depth' | 'building' | 'armour' | 'vehicle';
/** The recipe of a look. */
export const blastRecipe = (id: BlastId): string => `blast.${id}`;
export const blastRecipes = (g: Soil): Recipe[] => (Object.entries(blastLooks(g)) as [BlastId, BlastLook][]).map(([id, b]) => blast(blastRecipe(id), b));
