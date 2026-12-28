import type { SalvoArm } from '../sim/indirectTable';
import type { GameRenderer } from '../render/renderer';
import type { Command } from '../sim/commands';
import type { PlaneKind } from '../sim/airTable';
import type { Match } from '../sim/sim';
import type { BarrageForecast } from '../sim/fireMission';
import type { FireShape } from '../sim/fireTable';
import type { DirectiveKind } from '../sim/types';
import type { V2 } from '../sim/vec';

export type InputMode =
  | { kind: 'normal' }
  | { kind: 'attackMove' }
  /** The coast where the selected battle group is to land (sim/groups/landing.ts). */
  | { kind: 'landing' }
  /** 6.0 battle groups: a task of the selected group waits for its place on the map (ui/groupsPanel.ts). */
  | { kind: 'groupTask'; groupId: number; task: 'hold' | 'attack' | 'reserve' | 'withdraw' }
  /**
   * 2.2: a directive was just issued and its optional place is being picked on the map:
   * click = axis (main effort / threatened place), drag (fortify) = a fortified line.
   */
  | { kind: 'directive'; directive: DirectiveKind }
  /** 3.0 engineering map picks: a road a -> b (a = first point), or a station then a town for a rail extension. */
  | { kind: 'engineer'; tool: 'road'; a: V2 | null }
  | { kind: 'engineer'; tool: 'extend'; station: number | null }
  /** 6.0 stage C: a pontoon site on a river, or a bridge to lay charges on (ui/engineering.ts). */
  | { kind: 'engineer'; tool: 'pontoon' }
  | { kind: 'engineer'; tool: 'demolish' }
  /** 6.1: a place for the recon aircraft or a strike is being picked (ui/airPanel.ts). */
  | { kind: 'air'; plane: PlaneKind }
  /** 6.0 drawn orders (ui/drawTools.ts): a defence line, an attack arrow or a barrage is being drawn on the map. */
  | { kind: 'draw'; tool: 'line' | 'arrow' | 'barrage' };

/** Shared state between the loop, input handling and HUD panels. */
export interface GameContext {
  readonly match: Match;
  readonly renderer: GameRenderer;
  readonly playerId: number;
  readonly spectator: boolean;
  speed: number;
  paused: boolean;
  mode: InputMode;
  hudHidden: boolean;
  issue(cmd: Command): void;
  /** What a barrage of this shape would do, from the simulation itself (`done` may come some frames later, or not at all while a question is open). */
  barrageForecast(shape: FireShape, arm: SalvoArm | null, done: (f: BarrageForecast) => void): void;
  toast(text: string, severity?: 'info' | 'warn' | 'alert'): void;
  openPanel: string | null;
  /** 3.0 camera modes (ui/cameraControls.ts); absent in attract mode. */
  camera?: { followGroup(groupId: number): void };
  /** 6.0 battle groups: the group selected in the groups panel (ui/groupsPanel.ts); the camera's follow key rides with it. */
  selectedGroup?: number | null;
}
