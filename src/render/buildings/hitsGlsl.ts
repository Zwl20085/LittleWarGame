import { HIT_SLOTS, HIT_TEX_W, HIT_TEXELS } from './hitSlots';

/**
 * Progressive battle damage in the building shaders (5.0 Phase 5, stage 3): reads the hit table
 * (hitSlots.ts) of the building `k` being drawn (k < 0: none, e.g. props) and marks the surface round each hit, in world
 * space so modules and shells agree:
 * - blast: soot climbing from the burst, shrapnel pocks with plaster chipped off round them, a
 *   breach with a brick rim where the burst touched the wall, roof tiles gone over the rafters
 *   near a roof hit, windows blown out within reach;
 * - chip (small arms, negative radius): pocks and chipped plaster only.
 * No discard (the breach is a dark fill), so the early depth test stays on. Needs bHash / bNoise.
 */
export const HITS_GLSL = /* glsl */ `
uniform highp sampler2D uHits;
uniform float uTime;
/** Fire glow inside burning buildings' windows (bHitFx output, added as emissive light). */
vec3 bGlow = vec3(0.0);
vec4 bHitTexel(float k, int j) {
  int t = int(k + 0.5) * ${HIT_TEXELS} + j;
  return texelFetch(uHits, ivec2(t - (t / ${HIT_TEX_W}) * ${HIT_TEX_W}, t / ${HIT_TEX_W}), 0);
}
/** World angle of the last blast side (> 50: none). */
float bHitSide(float k) { return k < -0.5 ? 99.0 : bHitTexel(k, 0).y; }
vec3 bHitFx(vec3 col, vec3 p, vec3 n, float glass, float k, float eaveDist, float lickX) {
  // Props (k = -1) have no row in the hit table.
  if (k < -0.5) return col;
  vec4 hd = bHitTexel(k, 0);
  int cnt = int(hd.x + 0.5);
  float burn = hd.z;
  if (cnt == 0 && burn < 0.5) return col;
  float wall = 1.0 - smoothstep(0.25, 0.5, abs(n.y));
  float roof = smoothstep(0.25, 0.5, n.y);
  float soot = 0.0; float pock = 0.0; float breach = 9.0; float tiles = 0.0; float blown = 0.0; float chip = 0.0; float grime = 0.0;
  float rag = 0.75 + 0.5 * bNoise(p * 1.7);
  for (int j = 1; j <= ${HIT_SLOTS}; j++) {
    if (j > cnt) break;
    vec4 h = bHitTexel(k, j);
    float r = abs(h.w);
    vec3 d = p - h.xyz;
    float dr = length(d);
    if (h.w > 0.0) {
      // Smoke climbs: the soot reaches further above the burst than below it.
      float ds = length(vec3(d.x, d.y * (d.y > 0.0 ? 0.55 : 1.4), d.z));
      soot = max(soot, 1.0 - smoothstep(r * 0.3, r * 1.05 * rag, ds));
      pock = max(pock, 1.0 - smoothstep(r * 0.35, r * 1.9, dr));
      breach = min(breach, dr / (r * rag));
      tiles = max(tiles, 1.0 - smoothstep(r * 0.4 * rag, r * 0.75 * rag, dr));
      blown = max(blown, 1.0 - smoothstep(r * 1.1, r * 1.7, dr));
    } else {
      // Small-arms fire: pocked over twice its radius, and grime that builds up where many
      // chips gather (merged marks grow, so a wall under steady fire darkens).
      float cz = 1.0 - smoothstep(r * 0.5, r * 2.0, dr);
      chip = max(chip, cz);
      grime += cz * (0.12 + 0.1 * r);
    }
  }
  // Round pocks on a 22 cm lattice (readable at battle zoom), denser near the bursts, each a
  // random size and offset in its cell; plaster flaked off round them in ragged patches.
  vec3 cp = p * 4.5;
  vec3 ci = floor(cp);
  float cell = bHash(ci + 17.0);
  vec3 off = vec3(bHash(ci + 3.0), bHash(ci + 5.0), bHash(ci + 9.0)) * 0.5 + 0.25;
  float pit = 1.0 - smoothstep(0.12 + 0.2 * bHash(ci + 29.0), 0.2 + 0.2 * bHash(ci + 29.0), length(cp - ci - off));
  float pk = max(pock * 0.5, chip * 0.85) * wall;
  // Capped low: on the busiest walls the pocks, flakes and broken windows must stay readable.
  col *= 1.0 - min(0.22, grime) * wall;
  blown = max(blown, chip * 0.85);
  float flake = smoothstep(0.55, 0.6, bNoise(p * 3.1) * 0.6 + bNoise(p * 7.3) * 0.4 + pk * 0.45 - 0.2) * step(0.02, pk);
  col = mix(col, col * vec3(0.72, 0.5, 0.38), flake * 0.8);
  col = mix(col, vec3(0.05, 0.045, 0.04), step(1.0 - pk * 0.9, cell) * pit);
  // Roofs keep their tile colour: soot is lighter there (the missing-tile patches carry the hit).
  col *= 1.0 - soot * mix(0.82, 0.4, roof) * (0.75 + 0.25 * rag);
  col = mix(col, vec3(0.025, 0.022, 0.02), blown * glass);
  // Rafters run down the slope: along the eaves of this roof face, every 0.6 m.
  vec2 eaveDir = normalize(vec2(-n.z, n.x) + vec2(1e-4, 0.0));
  float along = dot(p.xz, eaveDir) * 1.6;
  // Fire (fx town fires; burn level 0-2 in the header, fading between levels over 2 s).
  if (burn > 0.01) {
    float b1 = clamp(burn, 0.0, 1.0);
    float b2 = clamp(burn - 1.0, 0.0, 1.0);
    // Roof: the tiles keep their colour; soot and char darken them in broad soft gradients from
    // the ridge and the fire seat (large-scale noise), the boundary ragged, not a line.
    float up = clamp(-eaveDist / 4.0, 0.0, 1.0);
    float big = bNoise(p * 0.22 + 3.1);
    float charF = up * 0.55 + big * 0.55 + bNoise(p * 0.7) * 0.2 + b1 * 0.2 + b2 * 0.3 - 0.62;
    float charM = smoothstep(0.0, 0.45, charF);
    col *= 1.0 - roof * b1 * charM * 0.85;
    // Holes where the tiles fell in: noise-shaped, bigger near the ridge and the fire seat, a few
    // at level 1; sooted tiles round them; inside, the dark attic, charred rafters (some burnt
    // short) and a couple of battens.
    // Ragged at tile size, by noise (a hash per tile cell gave straight, grid-aligned edges).
    float holeF = big * 0.55 + bNoise(p * 1.3 + 5.0) * 0.35 + up * 0.4 + (bNoise(p * 3.6 + 11.0) - 0.5) * 0.1;
    float thr = 1.02 - 0.1 * b1 - 0.32 * b2;
    float hole = roof * step(0.5, b1) * smoothstep(thr, thr + 0.02, holeF);
    col *= 1.0 - 0.6 * roof * b1 * smoothstep(thr - 0.15, thr, holeF);
    // Rafters ~20 cm, each a little off the 0.6 m spacing and its own shade; some burnt short.
    float rid = floor(along);
    float cut = bHash(vec3(rid, 7.0, k));
    float ra = fract(along + (bHash(vec3(rid, 5.0, k)) - 0.5) * 0.2);
    float rafter = (1.0 - smoothstep(0.32, 0.36, ra)) * (1.0 - step(0.55, cut) * step(1.0 + (cut - 0.55) * 8.0, -eaveDist));
    // Battens: few rows, broken along their length.
    float bRow = floor(p.y * 1.4 + 0.3);
    float batten = step(fract(p.y * 1.4 + 0.3), 0.14) * step(bHash(vec3(bRow, 3.0, k)), 0.18) * step(0.45, bNoise(p * 1.5 + 2.0));
    vec3 timber = vec3(0.055, 0.033, 0.021) * (0.55 + 0.5 * cut + 0.3 * bNoise(p * 4.0));
    // About half of the hole area is plain dark attic (timbers fallen in or out of the light).
    float wood = max(rafter, batten) * step(0.5, bNoise(p * 0.5 + 9.0));
    col = mix(col, mix(vec3(0.012, 0.01, 0.009), timber, wood), hole);
    // Walls: soot licks above each window (window bays pass their column: lickX 0 under the
    // window's centre line, +-1 at the bay edges), widening and ragged as they climb to the eaves;
    // a soft band under the eaves; the lowest metre of the wall keeps its paint.
    float lrag = (bNoise(vec3(p.x * 2.5, p.y * 1.2, p.z * 2.5)) - 0.5) * 0.35;
    float halfW = 0.36 + 0.25 * (1.0 - smoothstep(0.0, 4.5, eaveDist)) + lrag;
    float lick = (1.0 - smoothstep(halfW - 0.12, halfW + 0.08, abs(lickX))) * (1.0 - smoothstep(4.2, 5.6, eaveDist));
    float streak = smoothstep(0.35, 0.6, bNoise(vec3(p.x * 1.6, p.y * 0.15, p.z * 1.6)));
    float underEave = 1.0 - smoothstep(0.0, 2.0, eaveDist);
    float low = 1.0 - smoothstep(3.0, 6.5, eaveDist) * 0.7;
    // Sunlit plaster sits on the shoulder of the tone curve: soot reads black only near full
    // strength (probe 09:09Z: a 0.2x albedo still read mid-brown), so the lick cores go to ~0.95.
    float wsoot = max(lick * (0.82 * b1 + 0.14 * b2) * (0.9 + 0.2 * bNoise(p * 1.9)),
                      (streak * 0.4 * (1.0 - smoothstep(0.5, 5.0, eaveDist)) + underEave * (0.7 + 0.25 * b2)) * low);
    col = mix(col, vec3(0.03, 0.026, 0.022), wall * b1 * min(0.97, wsoot));
    // Windows: the glass gone dark (frames stay); at level 2 the fire inside: deep orange-red,
    // uneven between windows (per-window seed: some black, some bright), brighter low in the
    // opening, each flickering out of phase; a little stronger with distance (mid zoom).
    col = mix(col, vec3(0.03, 0.025, 0.02), glass * 0.85 * b1);
    float win = bHash(floor(p * vec3(0.9, 0.6, 0.9)) + 3.0);
    float lit = step(0.28, win) * (0.45 + 0.8 * (win - 0.28));
    float lowWin = 1.0 - 0.7 * fract(p.y * 0.6);
    float flick = 0.7 + 0.3 * sin(uTime * (1.7 + win * 1.9) + win * 17.0) * sin(uTime * 1.1 + win * 5.0);
    float far = 1.0 + clamp((length(cameraPosition - p) - 80.0) / 300.0, 0.0, 1.2);
    bGlow = vec3(1.0, 0.22, 0.03) * glass * b2 * lit * lowWin * flick * far * 2.6;
    // A faint deep-red glow along parts of the hole rims at level 2 (no blobs).
    float rimBand = smoothstep(thr, thr + 0.02, holeF) * (1.0 - smoothstep(thr + 0.03, thr + 0.06, holeF));
    bGlow += vec3(0.5, 0.04, 0.005) * roof * rimBand * b2 * step(0.68, bNoise(p * 1.7 + 4.0)) * 0.1;
  }
  // Blast-stripped tiles (shell hits): rafters across the hole.
  float raft = step(0.7, fract(along));
  col = mix(col, mix(vec3(0.02, 0.018, 0.016), vec3(0.13, 0.08, 0.05), raft), step(0.35, tiles) * roof);
  // Breach where a burst touched the wall: dark inside, a ring of broken brick round it.
  float inside = 1.0 - smoothstep(0.2, 0.23, breach);
  float rim = (1.0 - smoothstep(0.23, 0.34, breach)) - inside;
  col = mix(col, vec3(0.2, 0.09, 0.06), rim * wall * 0.85);
  col = mix(col, vec3(0.012, 0.011, 0.01), inside * wall);
  return col;
}
`;
