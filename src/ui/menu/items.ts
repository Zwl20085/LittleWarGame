/**
 * The start screen's main column: which entries exist in this build/run. Pure, so the list is
 * unit-tested; the menu binds each id to its action.
 */
export type MenuItemId = 'start' | 'setup' | 'spectate' | 'labs' | 'settings' | 'language' | 'quit';
/** Entries that open a panel over the same background instead of acting at once. */
export type MenuPanelId = 'setup' | 'labs' | 'settings';

export interface MenuEnv {
  /** Running inside the desktop shell (Electron): only then can the game quit itself. */
  readonly desktop: boolean;
  /** Developer run (Vite dev server, or `?dev` in the URL): only then is Labs listed. */
  readonly dev: boolean;
}

export interface MenuItemDef {
  readonly id: MenuItemId;
  /** Glyph drawn beside the entry (a unit id from ui/icons.ts NATO set, or '' for none). */
  readonly glyph: string;
  readonly panel: MenuPanelId | null;
}

const ALL: readonly MenuItemDef[] = [
  { id: 'start', glyph: 'medium_tank', panel: null },
  { id: 'setup', glyph: 'commander', panel: 'setup' },
  { id: 'spectate', glyph: 'recon', panel: null },
  { id: 'labs', glyph: 'engineer', panel: 'labs' },
  { id: 'settings', glyph: 'supply_truck', panel: 'settings' },
  { id: 'language', glyph: '', panel: null },
  { id: 'quit', glyph: '', panel: null },
];

/**
 * Entries for this run, in display order. "Continue" is not listed: the game has no saved
 * matches (add it here first when a save format exists).
 */
export function menuItems(env: MenuEnv): readonly MenuItemDef[] {
  return ALL.filter((it) => (it.id !== 'quit' || env.desktop) && (it.id !== 'labs' || env.dev));
}

export function isPanel(id: string): id is MenuPanelId {
  return id === 'setup' || id === 'labs' || id === 'settings';
}
