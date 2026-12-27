/// <reference lib="webworker" />
/**
 * Setup-panel preview worker: builds the chosen map's terrain off the main thread (a generated
 * map takes 1-2 s) and replies with a small survey-sheet thumbnail. Read-only use of the sim's
 * map generator and Terrain; nothing here touches a running match.
 */
import { generateMap } from '../../sim/mapgen';
import { MAPS } from '../../sim/maps';
import { Terrain } from '../../sim/terrain';
import { rasterSheet } from './mapRaster';
import type { PreviewReply, PreviewRequest } from './mapPreviewTypes';

const post = (msg: PreviewReply, transfer: Transferable[] = []): void => (self as unknown as Worker).postMessage(msg, transfer);

self.onmessage = (e: MessageEvent<PreviewRequest>): void => {
  const req = e.data;
  try {
    const map = req.mapId === 'generated'
      ? generateMap({ seed: req.seed, factions: req.factions, size: req.mapSize, land: req.land })
      : MAPS[req.mapId]();
    const terrain = new Terrain(map);
    const sheet = rasterSheet(terrain, {
      width: map.width,
      depth: map.depth,
      rails: (map.rails ?? []).map((l) => l.pts),
      capitals: map.cities.map((c) => c.hq),
    }, req.size);
    post({ id: req.id, ok: true, w: sheet.w, h: sheet.h, data: sheet.data.buffer as ArrayBuffer }, [sheet.data.buffer as ArrayBuffer]);
  } catch (err: unknown) {
    post({ id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
