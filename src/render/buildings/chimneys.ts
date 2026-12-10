import { NO_CHIMNEY, SHELL_KIT } from './layoutCore';

/** Kind code (4th float per pot): a house chimney pot, a factory or works stack. */
export const POT_HOUSE = 1;
export const POT_STACK = 2;
/** Outer radius (m) of a factory stack at its lip (shell base radius 1.25 tapering to 0.66 of it). */
export const STACK_RADIUS = 0.83;

/** Pots stand this far (m) above the shell chimney box top (H + rise + 0.9, shellShader.ts). */
const POT_LIFT = 0.4;
/** Shell kits whose chimneys are the two town boxes (CHIM_A / CHIM_B roles). */
const TOWN_KITS: ReadonlySet<number> = new Set([SHELL_KIT.house, SHELL_KIT.block, SHELL_KIT.tower, SHELL_KIT.barn]);

/**
 * Chimney pots of a building from its shell parameters (5.0 Phase 5, stage 4), so level-0 and
 * level-1 buildings give the same smoke positions: `m` the building frame (column-major 4x4),
 * `dim` (w, d, H, rise), `chim` (x1, z1, x2, z2 local; factory: x, z, top, radius), `kit` the
 * shell kit. Writes [x, y, z, kind] (POT_HOUSE / POT_STACK) from float index `o` of `out`; returns the count. Ruins
 * have none; never writes past the end of `out`.
 */
export function shellChimneys(m: ArrayLike<number>, dim: ArrayLike<number>, chim: ArrayLike<number>, kit: number, out: Float32Array, o: number): number {
  const local: [number, number, number, number][] = [];
  if (TOWN_KITS.has(kit)) {
    const top = dim[2] + dim[3] + 0.9 + POT_LIFT;
    for (let k = 0; k < 2; k++) if (chim[k * 2] < NO_CHIMNEY * 0.9) local.push([chim[k * 2], top, chim[k * 2 + 1], POT_HOUSE]);
  } else if (kit === SHELL_KIT.factory && chim[0] < NO_CHIMNEY * 0.9) {
    // The stack's lip: its top (chim[2] above the base), radius STACK_RADIUS there.
    local.push([chim[0], chim[2], chim[1], POT_STACK]);
  }
  let n = 0;
  for (const [x, y, z, kind] of local) {
    const at = o + n * 4;
    if (at + 4 > out.length) break;
    out[at] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[at + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    out[at + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    out[at + 3] = kind;
    n++;
  }
  return n;
}

/**
 * The buildings whose pots are listed: `version` moves only when that set changes (not when
 * its order does), so the smoke side re-reads only on a real change while the camera pans.
 */
export class ChimneySet {
  version = 0;
  private ids: number[] = [];

  update(ids: readonly number[]): boolean {
    const sorted = [...ids].sort((a, b) => a - b);
    const same = sorted.length === this.ids.length && sorted.every((v, i) => v === this.ids[i]);
    if (same) return false;
    this.ids = sorted;
    this.version++;
    return true;
  }
}

/**
 * Whether a building's change of shown level (-1 none, 0-2) or state changes the chimney list
 * (levels 0 and 1 carry chimneys): a fade step within a level does not.
 */
export function movesChimneyList(wasLevel: number, level: number, stateChanged: boolean): boolean {
  const had = wasLevel >= 0 && wasLevel <= 1;
  const has = level >= 0 && level <= 1;
  return had !== has || stateChanged;
}
