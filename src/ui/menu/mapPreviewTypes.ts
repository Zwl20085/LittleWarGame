/** Messages between the setup panel and its preview worker (mapPreview.worker.ts). */
import type { MapLand } from '../../sim/mapgen';
import type { MatchConfig } from '../../sim/types';

export interface PreviewRequest {
  readonly id: number;
  readonly mapId: MatchConfig['mapId'];
  readonly mapSize: NonNullable<MatchConfig['mapSize']>;
  readonly land: MapLand;
  readonly factions: number;
  readonly seed: number;
  /** Longer side of the thumbnail in pixels. */
  readonly size: number;
}

export type PreviewReply =
  | { readonly id: number; readonly ok: true; readonly w: number; readonly h: number; readonly data: ArrayBuffer }
  | { readonly id: number; readonly ok: false; readonly error: string };

/** Cache key: two requests with the same key draw the same picture. */
export function previewKey(r: Omit<PreviewRequest, 'id'>): string {
  return r.mapId === 'generated' ? `gen:${r.mapSize}:${r.land}:${r.factions}:${r.seed}:${r.size}` : `${r.mapId}:${r.size}`;
}
