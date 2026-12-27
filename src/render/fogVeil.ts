import type { MatchConfig } from '../sim/types';
import { observerOf } from '../sim/terrainrules';
import { capitalVisionRadius, settlementVisionRadius } from '../sim/visionSettlements';
import type { World } from '../sim/world';

/**
 * 5.1 fog veil, the pure part (no three.js): whether a match draws the veil at all, which
 * observers clear it (fogShroud.ts paints the result into its texture) and the painting itself.
 */

/** A clear disc in world metres. */
export interface VeilDisc {
  readonly x: number;
  readonly z: number;
  readonly r: number;
}

/** RGBA of the veil where unseen: colour 0-255, alpha 0-1 (the blend alpha, applied in linear light). */
export interface VeilInk {
  readonly color: readonly [number, number, number];
  readonly alpha: number;
}

/** Display gamma the linear frame is encoded with (sRGB, approximately). */
const DISPLAY_GAMMA = 2.2;

/**
 * Blend alpha (linear light) that darkens the displayed ground by the fraction `shown` under a black
 * veil. Three blends in linear light and encodes to sRGB after, so a linear alpha a leaves
 * (1 − a)^(1/2.2) of the displayed brightness: alpha 0.6 read as only about a third darker on screen.
 */
export function linearVeilAlpha(shown: number): number {
  const s = Math.min(1, Math.max(0, shown));
  return 1 - (1 - s) ** DISPLAY_GAMMA;
}

/**
 * Start-path flag (game.ts): the veil and the renderer's fog filtering apply when the match is fought
 * in fog mode by a player. Spectators (`spectate`, the title's attract battle) see every side, as the
 * sim's fogview does for them, so they get no veil: a veil for one faction over all sides' units
 * would misstate what that faction knows.
 */
export function fogVeilOn(config: Pick<MatchConfig, 'infoMode' | 'spectate'>, attract: boolean): boolean {
  return config.infoMode === 'fog' && !config.spectate && !attract;
}

/**
 * The discs `f` sees: every own living unit that is not riding a train (observerOf: hill factor,
 * artillery optics, perches, manned works), the capital watch ring and every held settlement's
 * watch; an owned observation point at least `observationPointM`.
 */
export function veilDiscs(w: World, f: number, observationPointM: number): VeilDisc[] {
  const out: VeilDisc[] = [];
  for (const u of w.unitsOf(f)) {
    if (u.hp <= 0 || u.rail?.stage === 'aboard') continue;
    out.push({ x: u.pos.x, z: u.pos.z, r: observerOf(w, u).r });
  }
  // Ships, and the lookouts of the ports (naval/navy.ts seaSight).
  for (const u of w.ships) if (u.owner === f && u.hp > 0) out.push({ x: u.pos.x, z: u.pos.z, r: u.def.vision });
  const hq = w.hqPos(f);
  out.push({ x: hq.x, z: hq.z, r: capitalVisionRadius(w) });
  for (const o of w.objectives) {
    if (o.owner !== f) continue;
    const r = settlementVisionRadius(w, o);
    out.push({ x: o.pos.x, z: o.pos.z, r: o.type === 'observation' ? Math.max(observationPointM, r) : r });
  }
  return out;
}

/**
 * Fill `px` (nx × nz RGBA texels, texel (i, j) centred on world (i, j) × cellM) with the veil ink,
 * then zero the alpha of every texel whose centre lies inside a disc.
 */
export function paintVeil(px: Uint8Array, nx: number, nz: number, cellM: number, discs: readonly VeilDisc[], ink: VeilInk): void {
  const [r, g, b] = ink.color;
  const a = Math.round(ink.alpha * 255);
  for (let i = 0; i < nx * nz * 4; i += 4) {
    px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a;
  }
  for (const d of discs) clearDisc(px, nx, nz, cellM, d);
}

function clearDisc(px: Uint8Array, nx: number, nz: number, c: number, d: VeilDisc): void {
  if (!(d.r > 0)) return;
  const i0 = Math.max(0, Math.floor((d.x - d.r) / c));
  const i1 = Math.min(nx - 1, Math.ceil((d.x + d.r) / c));
  const j0 = Math.max(0, Math.floor((d.z - d.r) / c));
  const j1 = Math.min(nz - 1, Math.ceil((d.z + d.r) / c));
  const r2 = d.r * d.r;
  for (let j = j0; j <= j1; j++) {
    const dz = j * c - d.z;
    for (let i = i0; i <= i1; i++) {
      const dx = i * c - d.x;
      if (dx * dx + dz * dz <= r2) px[(j * nx + i) * 4 + 3] = 0;
    }
  }
}
