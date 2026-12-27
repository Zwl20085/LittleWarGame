import * as THREE from 'three';
import { ValueNoise } from '../sim/noise';
import { Ground, type Terrain } from '../sim/terrain';
import { PAL } from './palette';
import { rockWeight, townShare } from './ground/groundBlend';
import { countrysideWorn } from '../sim/countryside';
import { wonderGround } from './wonder/wonder';

/** Per grid-node terrain attributes (4 m grid, row-major by z). */
export interface TerrainAttribs {
  readonly color: Float32Array;
  readonly normal: Float32Array;
  /** 0..1 farmland weight (field patchwork drawn in the fragment shader). */
  readonly farm: Float32Array;
  /** Low-frequency field-orientation angle (radians). */
  readonly fieldAngle: Float32Array;
}

const HYPSO = [
  { t: 0, c: new THREE.Color('#83985a') },
  { t: 0.22, c: new THREE.Color('#90a05f') },
  { t: 0.45, c: new THREE.Color('#979f66') },
  { t: 0.65, c: new THREE.Color('#94976c') },
  { t: 0.85, c: new THREE.Color('#908e7a') },
  { t: 1, c: new THREE.Color('#a19e98') },
];

function hypso(t: number, out: THREE.Color): THREE.Color {
  for (let k = 1; k < HYPSO.length; k++) {
    if (t <= HYPSO[k].t) {
      const a = HYPSO[k - 1];
      const b = HYPSO[k];
      return out.copy(a.c).lerp(b.c, (t - a.t) / (b.t - a.t));
    }
  }
  return out.copy(HYPSO[HYPSO.length - 1].c);
}

/**
 * Diorama ground colouring: hypsometric tint, rock on steep slopes, valley darkening
 * (curvature AO), ground types with soft borders, wet banks, gravel fords, river beds.
 */
export function computeTerrainAttribs(t: Terrain, surface: Float32Array = t.heights): TerrainAttribs {
  const nx = t.nx;
  const nz = t.nz;
  const G = t.ground;
  const cell = t.cell;
  const n = nx * nz;
  const color = new Float32Array(n * 3);
  const normal = new Float32Array(n * 3);
  const farm = new Float32Array(n);
  const fieldAngle = new Float32Array(n);
  const noise = new ValueNoise(t.def.seed + 11);
  const sAt = (i: number, j: number): number => surface[Math.min(nz - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))];
  const gAt = (i: number, j: number): number => G[Math.min(nz - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))];
  const relMax = Math.max(45, t.maxHeight);
  const town = townShare(t);
  const wonder = t.def.features?.find((f) => f.kind === 'wonder'); // (no fields round it, and little grass)
  const bare = wonder?.wonder ? wonderGround(wonder.wonder.look) : null;
  const c = new THREE.Color();
  const tmp = new THREE.Color();
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const x = i * cell;
      const z = j * cell;
      const h = surface[k];
      const dx = (sAt(i + 1, j) - sAt(i - 1, j)) / (2 * cell);
      const dz = (sAt(i, j + 1) - sAt(i, j - 1)) / (2 * cell);
      const inv = 1 / Math.hypot(dx, 1, dz);
      normal[k * 3] = -dx * inv;
      normal[k * 3 + 1] = inv;
      normal[k * 3 + 2] = -dz * inv;
      const slope = (Math.atan(Math.hypot(dx, dz)) * 180) / Math.PI;
      // Curvature: positive on ridges, negative in valleys.
      const c1 = h - (sAt(i - 3, j) + sAt(i + 3, j) + sAt(i, j - 3) + sAt(i, j + 3)) / 4;
      const c2 = h - (sAt(i - 9, j) + sAt(i + 9, j) + sAt(i, j - 9) + sAt(i, j + 9)) / 4;
      const ao = Math.min(1.1, Math.max(0.7, 1 + c1 * 0.018 + c2 * 0.007));
      const rel = Math.min(1, h / relMax);
      const nf = noise.fbm(x / 45, z / 45, 3);
      hypso(Math.min(1, rel + (nf - 0.5) * 0.08), c);
      // Meadow variation at low altitude.
      c.lerp(PAL.grassB, Math.max(0, nf - 0.45) * 0.5 * (1 - rel));
      // Rock: steep faces and high crests.
      const strata = 0.9 + 0.2 * noise.sample(x / 9 + h * 0.15, z / 9);
      // Inside woods the forest floor holds moderate slopes (ground/groundBlend.ts rockWeight, the same rule).
      let fShare = 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) if (gAt(i + di, j + dj) === Ground.Forest) fShare += 1 / 9;
      const rockW = rockWeight(slope, rel, fShare);
      if (rockW > 0) c.lerp(tmp.copy(PAL.rock).multiplyScalar(strata), rockW);
      // Ground types over a 3×3 neighbourhood so borders are soft.
      let wF = 0, wT = 0, wM = 0, wR = 0, wW = 0, wFd = 0;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          const gg = gAt(i + di, j + dj);
          if (gg === Ground.Forest) wF++;
          else if (gg === Ground.Town) wT++;
          else if (gg === Ground.Mud) wM++;
          else if (gg === Ground.Road) wR++;
          else if (gg === Ground.Water) wW++;
          else if (gg === Ground.Ford) wFd++;
        }
      }
      c.lerp(PAL.forestFloor, (wF / 9) * 0.8);
      c.lerp(PAL.town, town[k] * 0.75);
      c.lerp(PAL.mud, (wM / 9) * 0.8);
      if (!Number.isNaN(t.waterSurface[k])) c.lerp(PAL.bank, 0.55);
      c.lerp(PAL.riverBed, (wW / 9) * 0.9);
      c.lerp(PAL.gravel, (wFd / 9) * 0.9);
      // Worn verge tint only; the carriageway itself is drawn crisply in the terrain shader.
      if (wR > 0) c.lerp(tmp.copy(PAL.roadEdge).lerp(PAL.road, 0.3 + nf * 0.3), Math.min(1, (wR / 9) * 0.45));
      if (bare) {
        const d = Math.hypot(x - wonder!.pos.x, z - wonder!.pos.z) / wonder!.radius + (noise.fbm(x / 70 + 9, z / 70 - 4, 3) - 0.5) * 0.5;
        if (d < 1.3) c.lerp(tmp.copy(bare.c).multiplyScalar(0.92 + nf * 0.16), bare.share * Math.min(1, (1.3 - d) * 4));
      }
      const v = (0.94 + 0.1 * noise.sample(x / 260, z / 260)) * ao;
      c.multiplyScalar(v);
      color[k * 3] = c.r;
      color[k * 3 + 1] = c.g;
      color[k * 3 + 2] = c.b;
      // Farmland: flat open lowland inside broad agricultural zones.
      const zone = noise.fbm(x / 520 + 31, z / 520 - 7, 2);
      const open = G[k] === Ground.Open && wF === 0 && wW === 0 && wFd === 0 && wR < 2 && wT < 3 && !(wonder && Math.hypot(x - wonder.pos.x, z - wonder.pos.z) < wonder.radius + 20) ? 1 : 0;
      farm[k] = open * Math.min(1, Math.max(0, (zone - 0.36) * 5)) * Math.min(1, Math.max(0, (12 - slope) / 5)) * Math.min(1, Math.max(0, (0.62 - rel) * 6));
      fieldAngle[k] = (noise.fbm(x / 900 - 50, z / 900 + 80, 2) - 0.5) * 2.4;
    }
  }
  // Soften the farmland mask so field edges fade out instead of following the 4 m grid stairs.
  wornYards(countrysideWorn(t), farm, color); // before the blur: yard edges fade like field edges
  const soft = blur3(blur3(farm, nx, nz), nx, nz);
  return { color, normal, farm: soft, fieldAngle };
}

/** One 3×3 box-blur pass over a grid (edges clamp). */
function blur3(src: Float32Array, nx: number, nz: number): Float32Array {
  const out = new Float32Array(src.length);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      let s = 0;
      for (let dj = -1; dj <= 1; dj++) {
        const jj = Math.min(nz - 1, Math.max(0, j + dj));
        for (let di = -1; di <= 1; di++) s += src[jj * nx + Math.min(nx - 1, Math.max(0, i + di))];
      }
      out[j * nx + i] = s / 9;
    }
  }
  return out;
}

/** 5.1 countryside yards and lanes (sim countrysideWorn): no crops on them, packed-earth tint. */
function wornYards(worn: Float32Array | null, farm: Float32Array, color: Float32Array): void {
  if (!worn) return;
  const tint = [PAL.town.r, PAL.town.g, PAL.town.b];
  for (let k = 0; k < worn.length; k++) {
    const w = worn[k];
    if (w <= 0) continue;
    // A hard cut (before the blur): the crop edge then fades over the blur like any field edge,
    // instead of a partial crop mask that the ground's noise breaks into mottled patches.
    farm[k] *= w > 0.12 ? 0 : 1 - w;
    for (let c = 0; c < 3; c++) color[k * 3 + c] += (tint[c] - color[k * 3 + c]) * w * 0.55;
  }
}
