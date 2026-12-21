import * as THREE from 'three';
import type { Building } from '../../sim/terrain';
import { balconyState, brokenBay, rand, shutterState, sideWindow, type BuildingLook } from './look';
import { buildingLook, buildingRoof } from './layoutFarm';
import {
  blockRows, doorBay, eachBay, Emitter, faces, frameOf, houseRows, NO_CHIMNEY, roofRise, ROOF_CODE, SHELL_KIT, wallHeight,
  type BuildingPlan, type Ctx, type Face, type KitDimsSet, type PlanInput, type Rows, type ShellParams,
} from './layoutCore';
import { planBarn, planChurch, planFactory } from './layoutLandmarks';
import { dormerMask, roof } from './layoutRoofs';
import { ruins, ruinTop } from './layoutRuins';

export * from './layoutCore';

/**
 * Assembly of one building from kit modules (5.0 Phase 5): walls from bays scaled to the
 * footprint the sim and the town layout assume (w along local x, d along local z, eaves at `b.h`
 * above the 4.x base, rotation `b.rot` as the 4.x drawing), storeys stacked to the wall height, a
 * roof of the building's form, chimneys, damage variants and ruins. Pure: the same building and
 * state always give the same placements. Also the parameters of the building's far shell
 * (shells.ts), so the levels agree on rows, bays, doors and roof form.
 */

/** `modules` false: only the shell parameters (cheap; used for every building at load). */
export function planBuilding(inp: PlanInput, dims: KitDimsSet, modules = true): BuildingPlan {
  const frame = frameOf(inp);
  const e = new Emitter(frame, modules);
  const look = buildingLook(inp.seed, inp.archetype, inp.b);
  const roofType = inp.roof ?? buildingRoof(inp.seed, inp.archetype, inp.b);
  const c: Ctx = { e, inp, dims, look, roof: roofType };
  let shell: ShellParams;
  switch (inp.archetype) {
    case 'factory':
      if (!dims.factory) throw new Error('factory dims missing');
      shell = planFactory(c);
      break;
    case 'church':
      if (!dims.landmark) throw new Error('landmark dims missing');
      shell = planChurch(c);
      break;
    case 'barn':
      if (!dims.landmark) throw new Error('landmark dims missing');
      shell = planBarn(c);
      break;
    default:
      shell = planTown(c);
  }
  return {
    archetype: inp.archetype, state: inp.state, roof: roofType, look, seed: inp.seed, base: new THREE.Vector3().setFromMatrixPosition(frame), yaw: inp.b.rot,
    modules: e.modules, shell,
  };
}

/** House, apartment block, tower (a tall block, windows on every face). */
function planTown(c: Ctx): ShellParams {
  const { b, seed, state, archetype } = c.inp;
  const t = c.dims.town;
  const blockLike = archetype !== 'house';
  const H = wallHeight(b);
  const rows = blockLike ? blockRows(H, t) : houseRows(H, t);
  const bw = blockLike ? t.blockBay : t.bay;
  const fs = faces(b.w, b.d, bw);
  const rh = roofRise(b, seed, archetype, c.roof);
  const front = doorBay(fs[0].n, seed, 20);
  const back = rand(seed, 21) < 0.5 ? doorBay(fs[1].n, seed, 22) : -1;
  const chim = c.roof === 'flat' ? [NO_CHIMNEY, 0, NO_CHIMNEY, 0] as [number, number, number, number] : chimneys(b, seed, blockLike);
  const kit = state === 2 ? SHELL_KIT.ruinTown : SHELL_KIT[archetype as 'house' | 'block' | 'tower'];
  const shell: ShellParams = {
    dim: [b.w, b.d, H, rh], row: [rows.groundTop, rows.storeyH, rows.upperTop, front], bay: [fs[0].n, fs[2].n, back, seed % 5], chim,
    // type[2]: the parapet height on flat roofs, else the dormer bitmask (layoutRoofs dormerMask).
    type: [kit, ROOF_CODE[c.roof], c.roof === 'flat' ? t.parapet : dormerMask(seed, state, c.roof, b.w, b.d, t.bay, archetype === 'block'), 0],
  };
  if (state === 2) {
    ruins(c, { w: b.w, d: b.d, top: ruinTop(H, t.ruinHeight), fallen: H, rows, bay: bw });
    return shell;
  }
  for (const f of fs) eachBay(f, (i, x, z, yaw, w) => wallBay(c, rows, H, f, i, x, z, yaw, w, i === (f.index === 0 ? front : f.index === 1 ? back : -2)));
  roof(c, { w: b.w, d: b.d, H, rh, end: 'roof_end', dormers: archetype === 'block' });
  for (let k = 0; k < 2; k++) {
    const cx = chim[k * 2];
    if (cx === NO_CHIMNEY) continue;
    c.e.add('chimney', cx, H + rh - t.chimneyTop + 0.9, chim[k * 2 + 1], 0, 1, 1, 1);
  }
  return shell;
}

/** Chimney stacks: houses one on a slope (85 %), blocks and towers two on the ridge. */
function chimneys(b: Building, seed: number, blockLike: boolean): [number, number, number, number] {
  if (blockLike) return [-0.32 * b.w, 0, 0.32 * b.w, 0];
  if (rand(seed, 30) > 0.85) return [NO_CHIMNEY, 0, NO_CHIMNEY, 0];
  const side = rand(seed, 31) < 0.5 ? -1 : 1;
  return [side * b.w * 0.28, b.d * 0.16 * (rand(seed, 32) < 0.5 ? -1 : 1), NO_CHIMNEY, 0];
}

function wallBay(c: Ctx, rows: Rows, H: number, f: Face, i: number, x: number, z: number, yaw: number, w: number, door: boolean): void {
  const { seed, state, archetype } = c.inp;
  const t = c.dims.town;
  const e = c.e;
  const look: BuildingLook = c.look;
  const block = archetype !== 'house';
  // Towers stand free: every face has windows; blocks and houses have plain party-wall sides.
  const side = f.index >= 2 && archetype !== 'tower';
  const sx = w / (block ? t.blockBay : t.bay);
  const ss = w / t.bay;
  const groundNominal = block ? t.blockPlinth + t.blockGround : t.plinth + t.storey;
  const gy = rows.groundTop / groundNominal;
  const broken = (row: number): boolean => state === 1 && brokenBay(seed, f.index, row, i);
  if (side) e.add('side_ground', x, 0, z, yaw, ss, rows.groundTop / (t.plinth + t.storey), 1);
  else if (door) e.add(block ? 'blk_door' : 'bay_door', x, 0, z, yaw, sx, gy, 1);
  else if (block) e.add(broken(0) ? 'blk_ground_d' : 'blk_ground', x, 0, z, yaw, sx, gy, 1);
  else e.add(broken(0) ? 'bay_ground_d' : 'bay_ground', x, 0, z, yaw, sx, gy, 1, shutterState(seed, look, f.index, 0, i));
  for (let r = 1; r < rows.storeys; r++) {
    const y = rows.groundTop + (r - 1) * rows.storeyH;
    if (side) {
      if (sideWindow(seed, r, i)) e.add('side_upper', x, y, z, yaw, ss, rows.storeyH / t.storey, 1);
      else e.add('band', x, y, z, yaw, ss, rows.storeyH, 1);
    } else if (block) {
      e.add(broken(r) ? 'blk_upper_d' : 'blk_upper', x, y, z, yaw, sx, rows.storeyH / t.blockStorey, 1, balconyState(seed, f.index, r, i));
    } else {
      e.add(broken(r) ? 'bay_upper_d' : 'bay_upper', x, y, z, yaw, sx, rows.storeyH / t.storey, 1, shutterState(seed, look, f.index, r, i));
    }
  }
  const band = H - rows.upperTop;
  if (block) e.add('blk_cornice', x, rows.upperTop, z, yaw, w / t.blockBay, Math.max(0.2, band) / t.cornice, 1);
  else if (band > 0.05) e.add('band', x, rows.upperTop, z, yaw, ss, band, 1);
}
