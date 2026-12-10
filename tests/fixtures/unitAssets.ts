import { CLIP_NAMES } from '../../src/render/units/animClips';
import type { ClipDef } from '../../src/render/units/manifest';

/** Valid asset descriptions for the unit tests (5.0 Phase 4). */
export const tankJson = {
  kind: 'tank', id: 'medium_tank', units: ['medium_tank'], glb: 'medium_tank.glb', albedo: 'medium_tank.webp', normal: 'medium_tank_n.webp', orm: 'medium_tank_orm.webp', track: 'track.png',
  lods: ['lod0', 'lod1', 'lod2'], lodPpm: [3.5, 1.2],
  rig: { turretPivot: [0, 2.15], gunPivot: [0.92, 2.6], link: 0.16, trackDir: 1, bobY: 1.2 },
  wreck: { glb: 'medium_tank_wreck.glb', albedo: 'medium_tank_wreck.webp', normal: 'medium_tank_wreck_n.webp', orm: 'medium_tank_wreck_orm.webp', lods: ['lod0', 'lod1'] },
};

export function clipsJson(): Record<string, ClipDef> {
  const out: Record<string, ClipDef> = {};
  CLIP_NAMES.forEach((n, i) => { out[n] = { start: i * 10, frames: 10, loop: !n.startsWith('death') && n !== 'stop', stride: n === 'walk' ? 1.4 : n === 'run' ? 2.4 : 0 }; });
  return out;
}

export const soldierJson = {
  kind: 'soldier', id: 'rifleman', units: ['infantry', 'motor_inf'], glb: 'rifleman.glb', vat: 'rifleman_vat.bin', atlas: 'rifleman.png', dirt: 'rifleman_dirt.png', fps: 20, frames: CLIP_NAMES.length * 10,
  bounds: { min: [-3, -0.5, -2], max: [3, 2.5, 2] },
  lods: [{ mesh: 'lod0', vertices: 600, posOffset: 0, nrmOffset: 432000 }, { mesh: 'lod1', vertices: 200, posOffset: 576000, nrmOffset: 720000 }],
  lodPpm: [4],
  clips: clipsJson(), variants: { rifle: 1, gunner: 2, leader: 4 },
};

