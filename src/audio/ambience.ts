import type { World } from '../sim/world';
import { farness, type Ear } from './distance';
import type { LoopVoice, Mixer } from './mixer';
import type { SoundId } from './recipes';

export type Season = 'summer' | 'winter';
/** No weather exists in the sim yet; 'rain' is ready for when it does. */
export type Weather = 'clear' | 'rain';

/** What lies around the camera target (fractions of a sample grid, 0–1). */
export interface Surroundings {
  water: number;
  town: number;
  forest: number;
  open: number;
}

const GRID = 5;
const SCAN_S = 1;
/** Ground codes (sim/terrain.ts Ground, a const enum: copied here to keep this file sim-free). */
const G = { open: 0, road: 1, forest: 2, town: 3, mud: 4, water: 5, ford: 6 } as const;

/** Bed levels for the surroundings, season, zoom (0 close … 1 far) and battle intensity (pure). */
export function bedTargets(s: Surroundings, season: Season, weather: Weather, far: number, battle: number): Record<'wind' | 'birds' | 'forest' | 'river' | 'town' | 'snow' | 'rain', number> {
  const calm = 1 - Math.min(1, battle * 1.4);
  return {
    wind: 0.09 + 0.07 * s.open + 0.08 * far + (season === 'winter' ? 0.05 : 0),
    // Birds fall silent under fire and are too small to hear from high up.
    birds: season === 'summer' ? 0.16 * (0.4 * s.forest + 0.6 * s.open) * calm * (1 - far) : 0,
    // Leaves and woodland birds (the recording carries its own birds: thinned, not silenced, under fire).
    forest: season === 'summer' ? 0.2 * s.forest * (0.4 + 0.6 * calm) * (1 - far) : 0,
    // Water and voices are small, near sounds: gone by the time the camera is high up.
    river: 0.32 * Math.sqrt(s.water) * (1 - far) * (1 - far),
    town: 0.22 * s.town * (1 - 0.6 * battle) * (1 - far),
    snow: season === 'winter' ? 0.14 * (1 - 0.4 * far) : 0,
    rain: weather === 'rain' ? 0.3 : 0,
  };
}

/** Bed → [sound id, synth variant]. Recorded beds pick a random take instead (variation between runs). */
const BEDS: Record<keyof ReturnType<typeof bedTargets>, (season: Season) => [SoundId, number]> = {
  wind: (s) => (s === 'winter' ? ['ambWindWinter', 0] : ['ambWind', 0]),
  birds: () => ['ambBirds', 0],
  forest: () => ['ambForest', 0],
  river: () => ['ambRiver', 0],
  town: () => ['ambTown', 0],
  snow: () => ['ambSnow', 0],
  rain: () => ['ambRain', 0],
};

/**
 * Ambient beds by season and place: samples the terrain around the camera once a second and
 * crossfades wind, birds (summer), river, town murmur and snow hush. Loops are created only
 * when first needed and never for a bed whose level stays zero.
 */
export class Ambience {
  private t = 0;
  private readonly voices = new Map<string, LoopVoice>();
  weather: Weather = 'clear';
  readonly around: Surroundings = { water: 0, town: 0, forest: 0, open: 0 };

  constructor(private readonly mix: Mixer, readonly season: Season) {}

  update(dt: number, w: World, ear: Ear, battle: number, silent: boolean): void {
    this.t -= dt;
    if (this.t > 0) return;
    this.t = SCAN_S;
    this.sample(w, ear);
    const far = farness(ear.halfH);
    const targets = bedTargets(this.around, this.season, this.weather, far, battle);
    // High up, the air between camera and ground takes the top off every bed.
    const cut = 16000 * Math.pow(2500 / 16000, far);
    const now = this.mix.ctx.currentTime;
    for (const k of Object.keys(targets) as (keyof typeof targets)[]) {
      const g = silent ? 0 : targets[k];
      let v = this.voices.get(k);
      if (!v && g > 0.005) {
        const [id, synthVariant] = BEDS[k](this.season);
        const variant = this.mix.samples?.has(id) ? Math.floor(Math.random() * 16) : synthVariant;
        v = this.mix.loop(id, variant, 'amb') ?? undefined;
        if (v) this.voices.set(k, v);
      }
      v?.gain.gain.setTargetAtTime(g, now, 2.5);
      v?.filter.frequency.setTargetAtTime(cut, now, 2.5);
    }
  }

  private sample(w: World, ear: Ear): void {
    const r = Math.max(60, ear.halfH * 1.2);
    let water = 0, town = 0, forest = 0, open = 0, n = 0;
    for (let i = 0; i < GRID; i++) {
      for (let j = 0; j < GRID; j++) {
        const x = ear.x + ((i / (GRID - 1)) * 2 - 1) * r;
        const z = ear.z + ((j / (GRID - 1)) * 2 - 1) * r;
        if (!w.terrain.inBounds(x, z)) continue;
        n++;
        const g = w.terrain.groundAt(x, z) as number;
        if (g === G.water || g === G.ford) water++;
        else if (g === G.town || w.terrain.buildingH(x, z) > 0) town++;
        else if (g === G.forest) forest++;
        else open++;
      }
    }
    const k = n ? 1 / n : 0;
    this.around.water = water * k;
    this.around.town = town * k;
    this.around.forest = forest * k;
    this.around.open = open * k;
  }

  dispose(): void {
    for (const v of this.voices.values()) v.stop(1.5);
    this.voices.clear();
  }
}
