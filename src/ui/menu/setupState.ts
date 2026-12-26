/**
 * Skirmish setup state: what the setup panel edits, how it persists (localStorage `lwg.setup`)
 * and how it becomes a MatchConfig. Moved unchanged from the 5.0 menu.ts.
 */
import type { Difficulty, DoctrineId, InfoMode, MatchConfig, Personality } from '../../sim/types';
import { DOCTRINE_IDS, isDoctrineId } from '../../sim/doctrines';

const STORE_KEY = 'lwg.setup';

export type MapChoice = MatchConfig['mapId'];
export type MapSize = NonNullable<MatchConfig['mapSize']>;
export type DoctrineChoice = DoctrineId | 'random';

export interface SetupState {
  readonly mapId: MapChoice;
  readonly mapSize: MapSize;
  readonly factions: number;
  readonly teams: 'ffa' | '2v2';
  readonly difficulty: Difficulty;
  readonly infoMode: InfoMode;
  readonly seed: number;
  readonly spectate: boolean;
  /** 6.0: may the weak sides unite (three and four sides, not in 2v2)? */
  readonly pacts: boolean;
  /** The player's force doctrine (production mix + preferred battle plans). */
  readonly doctrine: Personality;
  /** 3.0: each side's war doctrine (index = faction slot; slot 0 is the player's own unless spectating). */
  readonly aiDoctrines: readonly DoctrineChoice[];
}

export const DOCTRINE_CHOICES: readonly DoctrineChoice[] = ['random', ...DOCTRINE_IDS];
export const ALL_RANDOM: readonly DoctrineChoice[] = ['random', 'random', 'random', 'random'];
export const SLOT_ROMAN: readonly string[] = ['I', 'II', 'III', 'IV'];
export const DOCTRINES: readonly Personality[] = ['balanced', 'infantry', 'armor', 'mechanized', 'artillery'];

/** UI-side seed (the match itself is deterministic for a given seed). */
export const randomSeed = (): number => Math.floor(Math.random() * 1e6);

export function defaultState(): SetupState {
  return { mapId: 'generated', mapSize: 'medium', factions: 4, teams: 'ffa', difficulty: 'normal', infoMode: 'open', seed: randomSeed(), spectate: false, pacts: true, doctrine: 'balanced', aiDoctrines: ALL_RANDOM };
}

/** Validates a stored setup field by field; anything unknown falls back to the default. */
export function parseState(raw: string | null, def: SetupState = defaultState()): SetupState {
  if (!raw) return def;
  try {
    const v = JSON.parse(raw) as Partial<SetupState>;
    const mapId: MapChoice = v.mapId === 'four_cities' || v.mapId === 'greystone_pinecreek' || v.mapId === 'two_wings' ? v.mapId : 'generated';
    return {
      ...def,
      mapId,
      mapSize: v.mapSize === 'large' ? 'large' : 'medium',
      factions: Math.min(4, Math.max(2, Number(v.factions) || 4)),
      teams: v.teams === '2v2' ? '2v2' : 'ffa',
      difficulty: v.difficulty === 'easy' || v.difficulty === 'hard' ? v.difficulty : 'normal',
      infoMode: v.infoMode === 'fog' ? 'fog' : 'open',
      spectate: !!v.spectate,
      pacts: v.pacts !== false,
      doctrine: DOCTRINES.includes(v.doctrine as Personality) ? (v.doctrine as Personality) : 'balanced',
      aiDoctrines: ALL_RANDOM.map((_, i) => { const c = Array.isArray(v.aiDoctrines) ? v.aiDoctrines[i] : undefined; return isDoctrineId(c) ? c : 'random'; }),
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

export function maxFactions(mapId: MapChoice): number {
  return mapId === 'greystone_pinecreek' || mapId === 'two_wings' ? 2 : 4;
}

export function toConfig(s: SetupState): MatchConfig {
  const factions = Math.min(maxFactions(s.mapId), s.factions);
  // 3.0.1: the player's slot takes its pick (random = whatever the AI choices leave); the auto HQ and auto research follow it.
  const doctrines = Array.from({ length: factions }, (_, i): DoctrineChoice => s.aiDoctrines[i] ?? 'random');
  return { mapId: s.mapId, mapSize: s.mapSize, factions, teams: factions === 4 ? s.teams : 'ffa', infoMode: s.infoMode, seed: s.seed, difficulty: s.difficulty, playerSlot: 0, spectate: s.spectate, pacts: s.pacts, personalities: s.spectate ? undefined : [s.doctrine], doctrines };
}

/** Quick battle (V22_SPEC §6): fought under fog of war on a fresh generated map. */
export function quickConfig(s: SetupState): MatchConfig {
  return toConfig({ ...s, mapId: 'generated', mapSize: 'medium', factions: 4, difficulty: 'normal', infoMode: 'fog', spectate: false, seed: randomSeed(), aiDoctrines: ALL_RANDOM });
}

/** Spectate: all-AI on a fresh generated map, everything visible. */
export function spectateConfig(s: SetupState): MatchConfig {
  return toConfig({ ...s, mapId: 'generated', factions: 4, spectate: true, infoMode: 'open', seed: randomSeed(), aiDoctrines: ALL_RANDOM });
}
