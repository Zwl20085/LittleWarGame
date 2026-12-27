import { routesOf } from '../render/opArrows';
import { attackAxes } from '../sim/drawnOrders';
import type { Faction } from '../sim/types';
import type { V2 } from '../sim/vec';

/** What the minimap shows of a side's orders. */
export interface MinimapOrders {
  /** Ways of the operations: the HQ's arms (a sealed pincer: its ring) and the arrows the player drew (`mine`). */
  readonly arrows: readonly { readonly points: readonly V2[]; readonly mine: boolean }[];
  /** Defence lines drawn. */
  readonly lines: readonly (readonly V2[])[];
}

/** Operations and drawn lines alone: the ways of single groups and units would cover a map of 210 pixels. */
export function minimapOrders(f: Faction): MinimapOrders {
  return {
    arrows: [
      ...routesOf(f).filter((r) => !r.part).map((r) => ({ points: r.opRoute, mine: false })),
      ...attackAxes(f).filter((a) => a.state !== 'done' && a.state !== 'failed' && a.points.length >= 2).map((a) => ({ points: a.points, mine: true })),
    ],
    lines: (f.drawn?.lines ?? []).filter((l) => l.points.length >= 2).map((l) => l.points),
  };
}
