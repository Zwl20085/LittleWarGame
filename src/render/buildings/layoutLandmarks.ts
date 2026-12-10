import { brokenBay, rand } from './look';
import { BASE_DROP, doorBay, eachBay, faces, NO_CHIMNEY, OLD_DROP, ROOF_CODE, SHELL_KIT, wallHeight, type Ctx, type ShellParams } from './layoutCore';
import { roof } from './layoutRoofs';
import { RUBBLE_HEIGHT, RUBBLE_SIZE, rubbleHeight, ruins } from './layoutRuins';

/**
 * Factory, church and barn assembly (5.0 Phase 5). Every piece stays inside the footprint the sim
 * uses (w along local x, d along z); heights follow the 4.x drawing (factory chimney where its
 * smoke rises, church nave at 0.62 h with the west tower to about 2.6 h, barn walls at 0.6 h).
 */

export function planFactory(c: Ctx): ShellParams {
  const f = c.dims.factory!;
  const { b, seed, state } = c.inp;
  const e = c.e;
  const H = wallHeight(b);
  const sy = H / f.height;
  const fs = faces(b.w, b.d, f.bay);
  const front = doorBay(fs[0].n, seed, 20);
  const back = rand(seed, 21) < 0.6 ? doorBay(fs[1].n, seed, 22) : -1;
  const th = Math.min(b.d, b.w) * 0.2;
  const teeth = Math.max(3, Math.round(b.w / 7));
  // Chimney where the 4.x drawing had it (its smoke points stay valid), base on the ground.
  const cx = b.w * 0.38;
  const cz = b.d * 0.3;
  const top = b.h * 2.6 - (OLD_DROP - BASE_DROP);
  const kit = state === 2 ? SHELL_KIT.ruinFactory : SHELL_KIT.factory;
  const shell: ShellParams = { dim: [b.w, b.d, H, th], row: [H, H, H, front], bay: [fs[0].n, fs[2].n, back, seed % 5], chim: [cx, cz, top, 1.25], type: [kit, 0, 0, 0] };
  e.add('fac_chimney', cx, 0, cz, 0, 1, top / f.chimney, 1);
  if (state === 2) {
    for (const face of fs) {
      eachBay(face, (i, x, z, yaw, w) => {
        const r = rand(seed, 800 + face.index * 37 + i);
        if (r < 0.15) return;
        e.add('fac_ruin', x, 0, z, yaw, w / f.bay, 0.35 + r * 0.85, 1);
      });
    }
    e.add('rubble', 0, 0, 0, rand(seed, 963) < 0.5 ? 0 : Math.PI, b.w / RUBBLE_SIZE, rubbleHeight(H) / RUBBLE_HEIGHT, b.d / RUBBLE_SIZE);
    e.add('rubble_spill', 0, 0, b.d / 2 + 2.2, 0, 2.2, 1.2, 1.4);
    e.add('fac_truss', -b.w * 0.2, H * 0.35, -b.d / 2, -Math.PI / 2, b.d / f.toothDepth, 1, 1);
    return shell;
  }
  for (const face of fs) {
    eachBay(face, (i, x, z, yaw, w) => {
      const door = (face.index === 0 && i === front) || (face.index === 1 && i === back);
      const broken = state === 1 && !door && brokenBay(seed, face.index, 0, i);
      e.add(door ? 'fac_door' : broken ? 'fac_bay_d' : 'fac_bay', x, 0, z, yaw, w / f.bay, sy, 1);
    });
  }
  const tw = b.w / teeth;
  const brokenTooth = state === 1 ? Math.floor(rand(seed, 610) * teeth) : -1;
  for (let i = 0; i < teeth; i++) {
    e.add(i === brokenTooth ? 'fac_saw_d' : 'fac_saw', -b.w / 2 + i * tw, H, 0, 0, tw / f.tooth, th / f.toothRise, b.d / f.toothDepth);
  }
  return shell;
}

/** Church geometry shared by the modules and the shell. */
export interface ChurchFrame {
  /** Tower side (m), at the -x end, centred on z. */
  readonly s: number;
  readonly naveH: number;
  readonly rise: number;
  readonly towerBody: number;
  readonly belfry: number;
  readonly spire: number;
}

export function churchFrame(b: { w: number; d: number; h: number }): ChurchFrame {
  const s = Math.max(3.4, Math.min(7.2, b.d * 0.75, b.w * 0.28));
  const naveH = b.h * 0.62 - (OLD_DROP - BASE_DROP);
  return { s, naveH, rise: b.d * 0.62, towerBody: b.h * 1.15, belfry: b.h * 0.35, spire: b.h * 1.1 };
}

export function planChurch(c: Ctx): ShellParams {
  const L = c.dims.landmark!;
  const t = c.dims.town;
  const { b, seed, state } = c.inp;
  const e = c.e;
  const k = churchFrame(b);
  const naveL = b.w - k.s;
  const nx = -b.w / 2 + k.s + naveL / 2;
  const nBays = Math.max(2, Math.round(naveL / L.churchBay));
  const nEnd = Math.max(1, Math.round(b.d / L.churchBay));
  const towerTop = k.towerBody + k.belfry;
  const shell: ShellParams = {
    dim: [b.w, b.d, k.naveH, k.rise], row: [k.s, towerTop, k.spire, k.towerBody], bay: [nBays, nEnd, -1, seed % 5],
    chim: [NO_CHIMNEY, 0, NO_CHIMNEY, 0], type: [state === 2 ? SHELL_KIT.ruinTown : SHELL_KIT.church, ROOF_CODE.gable, 0, 0],
  };
  const tx = -b.w / 2 + k.s / 2;
  if (state === 2) {
    ruins({ ...c, roof: 'gable' }, { w: b.w, d: b.d, top: Math.min(k.naveH, 7.5), fallen: k.naveH + k.rise * 0.5, rows: null, bay: L.churchBay });
    // The tower stump stands: its base cut down, no belfry or spire.
    e.add('tower_base', tx, 0, 0, -Math.PI / 2, k.s / L.towerSide, (k.towerBody * (0.55 + rand(seed, 990) * 0.25)) / L.towerBase, k.s / L.towerSide);
    return shell;
  }
  const sy = k.naveH / L.churchWall;
  for (const s of [1, -1]) {
    for (let i = 0; i < nBays; i++) {
      const x = nx - naveL / 2 + (i + 0.5) * (naveL / nBays);
      e.add('church_bay', s > 0 ? x : x, 0, (s * b.d) / 2, s > 0 ? 0 : Math.PI, naveL / nBays / L.churchBay, sy, 1);
    }
  }
  for (let i = 0; i < nEnd; i++) {
    const z = -b.d / 2 + (i + 0.5) * (b.d / nEnd);
    e.add('church_bay', b.w / 2, 0, -z, Math.PI / 2, b.d / nEnd / L.churchBay, sy, 1);
  }
  // West wall of the nave beside the tower (plain render returns).
  const ret = (b.d - k.s) / 2;
  if (ret > 0.3) for (const s of [1, -1]) e.add('band', -b.w / 2 + k.s, 0, s * (k.s / 2 + ret / 2), -Math.PI / 2, ret / t.bay, k.naveH, 1);
  const cr = { ...c, roof: 'gable' as const };
  roof(cr, { w: naveL, d: b.d, H: k.naveH, rh: k.rise, end: 'roof_end', dormers: false, x0: nx });
  const ts = k.s / L.towerSide;
  e.add('tower_base', tx, 0, 0, -Math.PI / 2, ts, k.towerBody / L.towerBase, ts);
  e.add('tower_belfry', tx, k.towerBody, 0, -Math.PI / 2, ts, k.belfry / L.belfry, ts);
  e.add('tower_spire', tx, towerTop, 0, -Math.PI / 2, ts, k.spire / L.spire, ts);
  return shell;
}

export function planBarn(c: Ctx): ShellParams {
  const L = c.dims.landmark!;
  const { b, seed, state } = c.inp;
  const e = c.e;
  const H = b.h * 0.6 - (OLD_DROP - BASE_DROP);
  const rh = b.h * 0.5;
  const fs = faces(b.w, b.d, L.barnBay);
  const shell: ShellParams = {
    dim: [b.w, b.d, H, rh], row: [H, H, H, -1], bay: [fs[0].n, fs[2].n, -1, seed % 5], chim: [NO_CHIMNEY, 0, NO_CHIMNEY, 0],
    type: [state === 2 ? SHELL_KIT.ruinTown : SHELL_KIT.barn, ROOF_CODE[c.roof], 0, 0],
  };
  if (state === 2) {
    ruins(c, { w: b.w, d: b.d, top: Math.min(H, 4), fallen: H, rows: null, bay: L.barnBay });
    return shell;
  }
  const doorAt = Math.floor(fs[2].n / 2);
  for (const f of fs) {
    eachBay(f, (i, x, z, yaw, w) => {
      const door = f.index === 2 && i === doorAt;
      e.add(door ? 'barn_door' : 'barn_bay', x, 0, z, yaw, w / L.barnBay, H / L.barnWall, 1, rand(seed, 1000 + f.index * 13 + i) < 0.3 ? 0 : 2);
    });
  }
  roof(c, { w: b.w, d: b.d, H, rh, end: 'barn_end', dormers: false });
  return shell;
}
