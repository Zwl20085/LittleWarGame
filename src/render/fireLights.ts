import * as THREE from 'three';
import { bandRamp } from './post/postSettings';

/**
 * 5.0 Phase 1 fire and explosion light: a small fixed pool of point lights that follow the
 * brightest flashes and fires near the view at the close band. Below the close band the whole
 * pool is hidden: every lit fragment pays for every point light even at intensity 0 (measured
 * 0.75 ms GPU at the overview for 4 lights), and the additive glow sprites carry the effect there.
 * Hiding and showing switches lit materials between two program variants; both are linked up front
 * by the shader pre-warm (perceptual/shaderWarm.ts compiles the scene once more with this pool shown),
 * so a band change costs a cache lookup, not a shader compile.
 */
export const FIRE_LIGHT = {
  /** Candidate sources kept at once (oldest replaced first). */
  maxSources: 64,
  /** Close band: lights fade in between these ppm values. */
  ppmOn: 3,
  ppmFull: 3.8,
  /** The pool is hidden again below this ppm (hysteresis against flipping at the band edge). */
  ppmHide: 2.7,
  /** Lifetime (s) of an explosion / gun flash light. */
  flashLife: 0.28,
  muzzleLife: 0.12,
  /** A fire source stays lit this long after its last emission (s): wreck fires re-emit ~1-5 / s. */
  fireHold: 0.9,
  /** Fires merge with a live fire source closer than this (m). */
  fireMergeM: 4,
  /**
   * Luminous intensity (cd) per metre of blast radius (capped at `flashMax`), of a big gun flash
   * and of a full fire. Tuned so a close shell burst lifts whole-frame brightness by ~4 % at most.
   */
  flashPerRadius: 90,
  flashMax: 1000,
  muzzle: 450,
  fire: 260,
  /** Light range (m): blast radius multiple (clamped) and fixed ranges for guns and fires. */
  flashRangeK: 5,
  flashRangeMin: 14,
  flashRangeMax: 28,
  muzzleRange: 16,
  fireRange: 16,
  /** Height of the light above the source point (m): lights the ground around it, not a dot. */
  lift: 1.6,
  /** Fire flicker depth (0-1). */
  flicker: 0.35,
  flashColor: '#ffc58a',
  fireColor: '#ff8c3c',
} as const;

/** A candidate light source (struct for the allocator; positions in world metres). */
export interface FireSource {
  x: number;
  y: number;
  z: number;
  /** Current luminous intensity (cd). */
  power: number;
}

/** Largest light pool (scratch size of the allocator). */
export const MAX_FIRE_LIGHTS = 16;
const SCORE = new Float64Array(MAX_FIRE_LIGHTS);

/**
 * Pick up to `cap` sources for the light pool: the strongest within `radius` of (cx, cz),
 * weighted down toward the edge of that radius. Writes source indices into `out`, strongest
 * first, and returns how many were picked. Ties keep the lower index (stable).
 */
export function pickLights(src: readonly FireSource[], n: number, cap: number, cx: number, cz: number, radius: number, out: Int32Array): number {
  const r2 = radius * radius;
  let count = 0;
  const limit = Math.min(cap, out.length, MAX_FIRE_LIGHTS);
  const score = SCORE;
  if (limit <= 0 || !(radius > 0)) return 0;
  for (let i = 0; i < Math.min(n, src.length); i++) {
    const s = src[i];
    if (!(s.power > 0)) continue;
    const dx = s.x - cx;
    const dz = s.z - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= r2) continue;
    const v = s.power * (1 - d2 / r2);
    if (count === limit && v <= score[count - 1]) continue;
    let j = count < limit ? count++ : count - 1;
    while (j > 0 && score[j - 1] < v) {
      score[j] = score[j - 1];
      out[j] = out[j - 1];
      j--;
    }
    score[j] = v;
    out[j] = i;
  }
  return count;
}

interface Source extends FireSource {
  life: number;
  maxLife: number;
  peak: number;
  range: number;
  fire: boolean;
  seed: number;
}

/** The light pool and its candidate sources. */
export class FireLights {
  readonly group = new THREE.Group();
  private lights: THREE.PointLight[] = [];
  private readonly sources: Source[] = [];
  private readonly picked = new Int32Array(MAX_FIRE_LIGHTS);
  private readonly flashColor = new THREE.Color(FIRE_LIGHT.flashColor);
  private readonly fireColor = new THREE.Color(FIRE_LIGHT.fireColor);
  private time = 0;
  /**
   * Lights the current quality tier may use (<= the pool size). The pool itself keeps its size across
   * tiers: removing lights changes every lit program's key and relinked them all mid-battle (perceptual
   * hitch survey). 0 hides the pool, which is the overview's 0-light variant the warm already has.
   */
  private active = Number.POSITIVE_INFINITY;
  private next = 0;

  constructor(count: number) {
    this.setCount(count);
  }

  get count(): number {
    return this.lights.length;
  }

  /** How many pool lights the tier uses; the pool size (and every program key) stays. */
  setActive(n: number): void {
    this.active = Math.max(0, Math.floor(n));
  }

  /** Resize the pool (allocation only: lit materials recompile for the new count; tiers use setActive). */
  setCount(count: number): void {
    const n = Math.max(0, Math.min(this.picked.length, Math.floor(count)));
    if (n === this.lights.length) return;
    for (const l of this.lights) {
      this.group.remove(l);
      l.dispose();
    }
    this.lights = [];
    for (let i = 0; i < n; i++) {
      const l = new THREE.PointLight(this.fireColor, 0, FIRE_LIGHT.fireRange, 2);
      l.castShadow = false;
      this.lights.push(l);
      this.group.add(l);
    }
  }

  private add(x: number, y: number, z: number, peak: number, range: number, life: number, fire: boolean): void {
    if (this.lights.length === 0) return;
    let s: Source;
    if (this.sources.length < FIRE_LIGHT.maxSources) {
      s = { x: 0, y: 0, z: 0, power: 0, life: 0, maxLife: 0, peak: 0, range: 0, fire: false, seed: 0 };
      this.sources.push(s);
    } else {
      s = this.sources[this.next];
      this.next = (this.next + 1) % FIRE_LIGHT.maxSources;
    }
    s.x = x; s.y = y + FIRE_LIGHT.lift; s.z = z;
    s.life = 0; s.maxLife = life; s.peak = peak; s.power = peak; s.range = range; s.fire = fire;
    s.seed = Math.random() * 100;
  }

  /** Explosion of blast radius `radius` (m); `life` (s) overrides the default flash length. */
  explosion(x: number, y: number, z: number, radius: number, life: number = FIRE_LIGHT.flashLife): void {
    const r = Math.max(1, radius);
    const range = Math.min(FIRE_LIGHT.flashRangeMax, Math.max(FIRE_LIGHT.flashRangeMin, r * FIRE_LIGHT.flashRangeK));
    this.add(x, y, z, Math.min(FIRE_LIGHT.flashMax, r * FIRE_LIGHT.flashPerRadius), range, life, false);
  }

  /** Big gun muzzle flash. */
  muzzle(x: number, y: number, z: number): void {
    this.add(x, y, z, FIRE_LIGHT.muzzle, FIRE_LIGHT.muzzleRange, FIRE_LIGHT.muzzleLife, false);
  }

  /** A burning wreck emitted flames (intensity 1 → 0 as it burns out). */
  fire(x: number, y: number, z: number, intensity: number): void {
    if (this.lights.length === 0) return;
    const m2 = FIRE_LIGHT.fireMergeM * FIRE_LIGHT.fireMergeM;
    for (const s of this.sources) {
      if (!s.fire || s.life >= s.maxLife) continue;
      const dx = s.x - x;
      const dz = s.z - z;
      if (dx * dx + dz * dz < m2) {
        s.life = 0;
        s.peak = FIRE_LIGHT.fire * Math.max(0.2, intensity);
        return;
      }
    }
    this.add(x, y, z, FIRE_LIGHT.fire * Math.max(0.2, intensity), FIRE_LIGHT.fireRange, FIRE_LIGHT.fireHold, true);
  }

  /** Age the sources and point the pool at the strongest near (cx, cz) within `radius` m. */
  update(dt: number, ppm: number, cx: number, cz: number, radius: number): void {
    this.group.visible = this.lights.length > 0 && this.active > 0 && (ppm >= FIRE_LIGHT.ppmOn || (this.group.visible && ppm > FIRE_LIGHT.ppmHide));
    this.time += dt;
    for (const s of this.sources) {
      s.life += dt;
      if (s.life >= s.maxLife) { s.power = 0; continue; }
      const t = s.life / s.maxLife;
      s.power = s.fire
        ? s.peak * (1 - FIRE_LIGHT.flicker * (0.5 + 0.5 * Math.sin(this.time * 23 + s.seed) * Math.sin(this.time * 13 + s.seed * 1.7)))
        : s.peak * (1 - t) * (1 - t);
    }
    const band = bandRamp(ppm, FIRE_LIGHT.ppmOn, FIRE_LIGHT.ppmFull);
    const n = band > 0 ? pickLights(this.sources, this.sources.length, Math.min(this.lights.length, this.active), cx, cz, radius, this.picked) : 0;
    for (let i = 0; i < this.lights.length; i++) {
      const l = this.lights[i];
      if (i >= n) {
        l.intensity = 0;
        continue;
      }
      const s = this.sources[this.picked[i]];
      l.position.set(s.x, s.y, s.z);
      l.intensity = s.power * band;
      l.distance = s.range;
      l.color.copy(s.fire ? this.fireColor : this.flashColor);
    }
  }

  /** Put out every light source (effects lab restart). */
  clear(): void {
    for (const s of this.sources) {
      s.life = s.maxLife;
      s.power = 0;
    }
  }

  dispose(): void {
    this.setCount(0);
  }
}
