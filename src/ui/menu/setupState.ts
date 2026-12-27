/**
 * Skirmish setup state: what the setup panel edits, how it persists (localStorage `lwg.setup`)
 * and how it becomes a MatchConfig. Moved unchanged from the 5.0 menu.ts.
 */
import type { Difficulty, InfoMode, MatchConfig } from '../../sim/types';
import { TEMPLATE_SETS } from '../../data/templateRules';
import type { MapLand } from '../../sim/mapgen';
import type { TemplateChoice } from '../../sim/template';

const STORE_KEY = 'lwg.setup';

export type MapSize = NonNullable<MatchConfig['mapSize']>;

export interface SetupState {
  readonly mapSize: MapSize;
  readonly land: MapLand;
  readonly factions: number;
  readonly teams: 'ffa' | '2v2';
  readonly difficulty: Difficulty;
  readonly infoMode: InfoMode;
  readonly seed: number;
  readonly spectate: boolean;
  /** 6.0: may the weak sides unite (three and four sides, not in 2v2)? */
  readonly pacts: boolean;
  /** Each side's configuration of the tactical template (index = faction slot; slot 0 is the player's own unless spectating). */
  readonly templates: readonly TemplateChoice[];
}

export const TEMPLATE_CHOICES: readonly TemplateChoice[] = ['random', ...Array.from({ length: TEMPLATE_SETS }, (_, i) => i + 1)];
export const ALL_RANDOM: readonly TemplateChoice[] = ['random', 'random', 'random', 'random'];
export const SLOT_ROMAN: readonly string[] = ['I', 'II', 'III', 'IV'];

/** UI-side seed (the match itself is deterministic for a given seed). */
export const randomSeed = (): number => Math.floor(Math.random() * 1e6);

export function defaultState(): SetupState {
  return { mapSize: 'medium', land: 'plains', factions: 4, teams: 'ffa', difficulty: 'normal', infoMode: 'open', seed: randomSeed(), spectate: false, pacts: true, templates: ALL_RANDOM };
}

/** Validates a stored setup field by field; anything unknown falls back to the default. */
export function parseState(raw: string | null, def: SetupState = defaultState()): SetupState {
  if (!raw) return def;
  try {
    const v = JSON.parse(raw) as Partial<SetupState>;
    return {
      ...def,
      mapSize: v.mapSize === 'large' ? 'large' : 'medium',
      land: v.land === 'mountains' ? 'mountains' : 'plains',
      factions: Math.min(4, Math.max(2, Number(v.factions) || 4)),
      teams: v.teams === '2v2' ? '2v2' : 'ffa',
      difficulty: v.difficulty === 'easy' || v.difficulty === 'hard' ? v.difficulty : 'normal',
      infoMode: v.infoMode === 'fog' ? 'fog' : 'open',
      spectate: !!v.spectate,
      pacts: v.pacts !== false,
      templates: ALL_RANDOM.map((_, i) => { const c = Array.isArray(v.templates) ? v.templates[i] : undefined; return TEMPLATE_CHOICES.includes(c as TemplateChoice) ? (c as TemplateChoice) : 'random'; }),
    };
  } catch {
    return def;
  }
}

export function loadState(): SetupState {
  try {
    return parseState(localStorage.getItem(STORE_KEY));
  } catch {
    return defaultState();
  }
}

export function saveState(s: SetupState): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(s));
  } catch {
    // storage unavailable: setup still works for this session
  }
}

export function toConfig(s: SetupState): MatchConfig {
  const factions = s.factions;
  const templates = Array.from({ length: factions }, (_, i): TemplateChoice => s.templates[i] ?? 'random');
  return { mapId: 'generated', mapSize: s.mapSize, land: s.land, factions, teams: factions === 4 ? s.teams : 'ffa', infoMode: s.infoMode, seed: s.seed, difficulty: s.difficulty, playerSlot: 0, spectate: s.spectate, pacts: s.pacts, templates };
}

/** Quick battle (V22_SPEC §6): fought under fog of war on a fresh generated map. */
export function quickConfig(s: SetupState): MatchConfig {
  return toConfig({ ...s, mapSize: 'medium', land: 'plains', factions: 4, difficulty: 'normal', infoMode: 'fog', spectate: false, seed: randomSeed(), templates: ALL_RANDOM });
}

/** Spectate: all-AI on a fresh generated map, everything visible. */
export function spectateConfig(s: SetupState): MatchConfig {
  return toConfig({ ...s, factions: 4, spectate: true, infoMode: 'open', seed: randomSeed(), templates: ALL_RANDOM });
}
