/**
 * Large-scale form for the generative score (pure, tested). The 3.x score varied bar by bar
 * but not section by section: one key (D minor) outside battle, a ±10 % dynamic arc, fixed
 * tempi and the same texture in every phrase, so minutes of play sounded like one loop. A
 * section here is four 8-bar phrases; across sections the key moves round related keys, the
 * tempo breathes, the dynamics build and relax, and some phrases thin out (a breakdown).
 */
import type { MusicMode } from './score';

export interface SectionShape {
  /** Semitones from the home key. */
  readonly transpose: number;
  /** Velocity scale for the phrase. */
  readonly dyn: number;
  /** Tempo factor for the phrase. */
  readonly tempo: number;
  /** Thin texture: percussion, ostinato and trumpets rest. */
  readonly sparse: boolean;
}

export const PHRASES_PER_SECTION = 4;
/** Keys per section, calm / title (home, subdominant, relative major's area, back). */
const CALM_KEYS = [0, 5, -4, 3, 0, -2, 7, 0] as const;
/** Keys per pair of phrases in battle (the 3.x tonal cycle). */
const BATTLE_KEYS = [0, 0, 5, 0, -2, 3, -5, 0] as const;
/** Dynamic arc over the four phrases of a section. */
const DYN = [0.8, 0.93, 1.12, 0.92] as const;
const TEMPO_CALM = [1, 0.95, 1.05, 0.98] as const;
const TEMPO_BATTLE = [1, 1.04, 0.97, 1.06] as const;

/** Shape of phrase number `phrase` (0-based, counted over the match) in `mode`. */
export function sectionShape(phrase: number, mode: MusicMode, fill: boolean): SectionShape {
  const p = Math.max(0, phrase);
  const section = Math.floor(p / PHRASES_PER_SECTION);
  const inSec = p % PHRASES_PER_SECTION;
  if (fill) return { transpose: 0, dyn: 1, tempo: 1, sparse: false };
  if (mode === 'battle') {
    return { transpose: BATTLE_KEYS[Math.floor(p / 2) % BATTLE_KEYS.length], dyn: DYN[inSec], tempo: TEMPO_BATTLE[inSec], sparse: inSec === 0 && section % 3 === 2 };
  }
  return { transpose: CALM_KEYS[section % CALM_KEYS.length], dyn: DYN[inSec], tempo: TEMPO_CALM[inSec], sparse: inSec === 0 && section % 2 === 1 };
}

/** Layers that rest in a sparse phrase. */
export const SPARSE_REST: ReadonlySet<string> = new Set(['perc', 'ostinato', 'brass']);
