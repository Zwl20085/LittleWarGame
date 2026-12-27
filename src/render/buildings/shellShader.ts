/**
 * GLSL of the far building shells (5.0 Phase 5; shells.ts has the roles, materials.ts the
 * material). The vertex part places a unit shell from the instance attributes:
 *   aDim  (w, d, wall height H, roof rise / tooth rise)
 *   aRow  (ground storey top, storey height, upper storeys top, front door bay); church: (tower
 *         side, tower top, spire height, tower body)
 *   aBay  (front bays, side bays, back door bay, side-window key)
 *   aChim (chimney x1, z1, x2, z2; factory: x, z, top, radius)
 *   aLook (wall, roof, paint palette indices, damage state + seed fraction)
 *   aType (kit x 8 + roof form code, parapet height, cross-fade code, building index: hit table)
 * The fragment part picks the facade card for each fragment with the same rows, bays, doors,
 * side windows and roof form as the level-0 layout (layout*.ts) and samples it with gradients
 * from the continuous facade coordinate, so tiling by bay and storey shows no seams.
 */

/** Card order of the uniform arrays (names as in facade.json). */
export const CARD_NAMES = [
  'h_ground', 'h_door', 'h_upper', 'h_side_g', 'h_side_u', 'h_band', 'h_gable', 'h_roof', 'chimney',
  'b_ground', 'b_door', 'b_upper', 'b_cornice', 'r_wall', 'r_rubble',
  'f_bay', 'f_door', 'f_saw_glass', 'f_saw_roof', 'f_saw_end', 'f_chimney',
  'm_lower', 'm_upper', 'flat', 'b_parapet', 'c_bay', 'c_tower', 'c_belfry', 'c_spire', 'barn_bay', 'barn_door', 'barn_gable',
  // A roof segment with a dormer; the mansard lower slope without its dormer (level 0's per-segment choice).
  'h_roof_d', 'm_lower_p',
] as const;

/** Cards an older facade bake may lack: the shell then uses the stand-in (and no dormer choice). */
export const CARD_FALLBACK: Readonly<Partial<Record<(typeof CARD_NAMES)[number], (typeof CARD_NAMES)[number]>>> = { h_roof_d: 'h_roof', m_lower_p: 'm_lower' };

const C = Object.fromEntries(CARD_NAMES.map((n, i) => [n, i])) as Record<(typeof CARD_NAMES)[number], number>;

/** Ordered-dither cross-fade (levels.ts blendOf): code = t + 2 * mode; mode 0 keeps cells < t. */
export const DITHER_GLSL = /* glsl */ `
bool bDitherOut(float code) {
  if (code > 0.999 && code < 1.001) return false;
  if (code > 1.999) {
    float tt = code - 2.0;
    if (tt < 0.001) return false;
    vec2 p = mod(floor(gl_FragCoord.xy), 4.0);
    float b = (mod(p.x + 2.0 * mod(p.y, 2.0), 4.0) * 4.0 + p.y + 0.5) / 16.0;
    return b < tt;
  }
  vec2 p = mod(floor(gl_FragCoord.xy), 4.0);
  float b = (mod(p.x + 2.0 * mod(p.y, 2.0), 4.0) * 4.0 + p.y + 0.5) / 16.0;
  return b >= code;
}
`;

export const SHELL_VERTEX = /* glsl */ `
attribute float aRole;
attribute vec3 aOff;
attribute vec4 aDim;
attribute vec4 aRow;
attribute vec4 aBay;
attribute vec4 aChim;
attribute vec4 aLook;
attribute vec4 aType;
uniform float uSkirt;
uniform float uRoofDepth;
uniform float uRoofRise;
uniform float uOverhang;
uniform float uVerge;
uniform float uRuinMax;
#ifndef SHELL_DEPTH
varying vec3 vLocal;
varying vec3 vLN;
varying vec3 vTl;
varying vec3 vUl;
varying float vRole;
varying vec4 vDim;
varying vec4 vRow;
varying vec4 vBay;
varying vec4 vChim;
varying vec4 vLook;
varying vec4 vType;
varying vec3 vTv;
varying vec3 vBv;
varying vec3 vWorldB;
varying vec3 vWorldN;
#endif

void shellXform(out vec3 p, out vec3 n) {
  float w = aDim.x; float d = aDim.y; float H = aDim.z; float rh = aDim.w;
  int rf = int(aRole + 0.5);
  int role = rf - (rf / 32) * 32;
  int form = rf / 32;
  int kr = int(aType.x + 0.5);
  int code = kr - (kr / 8) * 8;
  vec3 q = position;
  vec3 s = vec3(w, 1.0, d);
  n = normal;
  if (form != 15 && ((form >> code) & 1) == 0) { p = vec3(0.0); n = vec3(0.0, 1.0, 0.0); return; }
  float mn = min(w, d);
  if (role == 0) {
    p = vec3(q.x * w, mix(uSkirt, H, q.y), q.z * d);
  } else if (role == 1 || role == 5 || role == 6 || role == 7) {
    p = vec3(q.x * w, H + q.y * rh, q.z * d);
    s = vec3(w, rh, d);
  } else if (role == 2 || role == 13 || role == 17) {
    float slope = rh / (0.5 * d);
    float oz = aOff.z * uOverhang * d / uRoofDepth;
    float x0 = role == 17 ? mix(-0.5 * w + aRow.x, 0.5 * w, q.x + 0.5) : q.x * w;
    p = vec3(x0 + aOff.x * uVerge + aOff.y * mn, H + q.y * rh - abs(oz) * slope + 0.12 * rh / uRoofRise, q.z * d + oz);
    s = vec3(abs(n.x) > 0.01 ? mn : w, rh, d);
  } else if (role == 3 || role == 4) {
    vec2 c = role == 3 ? aChim.xy : aChim.zw;
    if (c.x > 9000.0) {
      p = vec3(0.0);
    } else {
      float top = H + rh + 0.9;
      float base = H + rh * (1.0 - abs(c.y) / (0.5 * d)) - 0.6;
      p = vec3(c.x + q.x * 0.8, mix(base, top, q.y), c.y + q.z * 0.6);
    }
  } else if (role == 8) {
    if (aChim.w < 0.5 || aChim.w > 50.0) {
      p = vec3(0.0);
    } else {
      float r = aChim.w * mix(1.0, 0.66, q.y);
      p = vec3(aChim.x + q.x * r, mix(uSkirt, aChim.z, q.y), aChim.y + q.z * r);
    }
  } else if (role == 9) {
    // As the modules (layoutRuins.ts): walls up to max(ruin height, 0.55 H), a smooth surviving
    // profile round the perimeter (incommensurate waves), corners standing highest.
    float hr = min(H, max(uRuinMax, H * 0.55));
    float sd = fract(aLook.w) * 6.283;
    float ang = atan(q.z * d, q.x * w);
    float v = 0.5 * cos(ang * 1.3 + sd) + 0.3 * cos(ang * 2.7 + sd * 2.1) + 0.2 * cos(ang * 5.1 + sd * 3.7);
    float lift = smoothstep(0.32, 0.5, min(abs(q.x), abs(q.z))) * 0.45;
    float top = hr * clamp(0.3 + v * 0.45 + lift, 0.12, 1.0);
    p = vec3(q.x * w, mix(uSkirt, top, q.y), q.z * d);
  } else if (role == 10) {
    float rb = clamp(H * 0.16, 1.2, 5.0) * 0.8;
    p = vec3(q.x * w * 1.15, q.y * rb, q.z * d * 1.15);
    s = vec3(w * 1.15, rb, d * 1.15);
  } else if (role == 11) {
    p = vec3(q.x * w, H + q.y * aType.y, q.z * d);
  } else if (role == 12) {
    p = vec3(q.x * w, H + 0.05, q.z * d);
  } else if (role == 14) {
    p = vec3(mix(-0.5 * w + aRow.x, 0.5 * w, q.x + 0.5), mix(uSkirt, H, q.y), q.z * d);
    s = vec3(w - aRow.x, 1.0, d);
  } else if (role == 18) {
    p = vec3(mix(-0.5 * w + aRow.x, 0.5 * w, q.x + 0.5), H + q.y * rh, q.z * d);
    s = vec3(w - aRow.x, rh, d);
  } else if (role == 15) {
    float ts = aRow.x;
    p = vec3(-0.5 * w + 0.5 * ts + q.x * ts, mix(uSkirt, aRow.y, q.y), q.z * ts);
    s = vec3(ts, 1.0, ts);
  } else {
    float ts = aRow.x * 1.02;
    p = vec3(-0.5 * w + 0.5 * aRow.x + q.x * ts, aRow.y + q.y * aRow.z, q.z * ts);
    s = vec3(ts, aRow.z, ts);
  }
  n = normalize(n / s);
}

#ifndef SHELL_DEPTH
void shellVaryings(vec3 p, vec3 n) {
  vec3 up = vec3(0.0, 1.0, 0.0);
  vec3 U = abs(n.y) > 0.95 ? vec3(0.0, 0.0, -1.0) : normalize(up - n * dot(up, n));
  vec3 T = cross(U, n);
  mat3 im = mat3(instanceMatrix);
  vTv = normalMatrix * (im * T);
  vBv = normalMatrix * (im * U);
  vWorldN = normalize(mat3(modelMatrix) * (im * n));
  vLocal = p; vLN = n; vTl = T; vUl = U;
  vRole = float(int(aRole + 0.5) - (int(aRole + 0.5) / 32) * 32); vDim = aDim; vRow = aRow; vBay = aBay; vChim = aChim; vLook = aLook; vType = aType;
}
#endif
`;

export const SHELL_SELECT = /* glsl */ `
uniform sampler2D uAlb;
uniform sampler2D uNrm;
uniform sampler2D uMsk;
uniform vec4 uCard[${CARD_NAMES.length}];
uniform vec2 uCardM[${CARD_NAMES.length}];
uniform vec2 uCardPx;
uniform float uGroundNom;
uniform float uBlockGroundNom;
uniform float uSideNom;
uniform float uStackNom;
uniform float uFactoryNom;
uniform float uRoofDepth;
uniform float uOverhang;
uniform float uRoofBay;
varying vec3 vLocal;
varying vec3 vLN;
varying vec3 vTl;
varying vec3 vUl;
varying float vRole;
varying vec4 vDim;
varying vec4 vRow;
varying vec4 vBay;
varying vec4 vChim;
varying vec4 vLook;
varying vec4 vType;
varying vec3 vTv;
varying vec3 vBv;
varying vec3 vWorldB;
varying vec3 vWorldN;
vec3 bMsk;
vec2 bUv;
vec2 bDx;
vec2 bDy;

// Same rule as look.ts sideWindow().
bool sideWin(float row, float bay) { return mod(bay * 7.0 + row * 3.0 + vBay.w, 5.0) < 1.5; }

void wallCard(int kit, float along, float bw, bool side, bool door, out int id, out vec2 f) {
  float y = vLocal.y; float H = vDim.z;
  float gt = vRow.x; float sh = vRow.y; float ut = vRow.z;
  float bay = floor(along / bw);
  float fu = fract(along / bw);
  if (kit == 2) {
    id = door ? ${C.f_door} : ${C.f_bay};
    f = vec2(fu, (y * uFactoryNom / H + 0.5) / (uFactoryNom + 0.5));
    return;
  }
  if (kit == 7) {
    id = door ? ${C.barn_door} : ${C.barn_bay};
    f = vec2(fu, (y * 4.5 / H + 0.5) / 5.0);
    return;
  }
  bool block = kit == 1 || kit == 5;
  if (kit == 5) side = false;
  if (y < gt) {
    float nom = side ? uSideNom : block ? uBlockGroundNom : uGroundNom;
    f = vec2(fu, (y * nom / gt + 0.5) / (nom + 0.5));
    id = side ? ${C.h_side_g} : block ? (door ? ${C.b_door} : ${C.b_ground}) : (door ? ${C.h_door} : ${C.h_ground});
  } else if (y < ut - 0.01 && sh > 0.0) {
    float row = floor((y - gt) / sh) + 1.0;
    f = vec2(fu, fract((y - gt) / sh));
    id = side ? (sideWin(row, bay) ? ${C.h_side_u} : ${C.h_band}) : block ? ${C.b_upper} : ${C.h_upper};
  } else {
    f = vec2(fu, clamp((y - ut) / max(0.05, H - ut), 0.0, 1.0));
    id = block ? ${C.b_cornice} : ${C.h_band};
  }
}

// Level 0's dormers (layoutRoofs dormerMask, carried in aType.y on pitched and mansard roofs):
// bit 2i for the +z slope of roof segment i along the ridge, 2i + 1 for the -z slope; segments as
// in roofSegments (hip ends take min(w, d) / 2 each). u: the position across the segment; seg:
// whether the fragment lies on a segment at all (the hip ends do not), so plain and dormer cards
// both tile on level 0's segment grid there.
bool roofDormer(int form, out float u, out bool seg) {
  u = 0.0; seg = false;
  if (form == 3 || abs(vLN.z) < abs(vLN.x)) return false;
  float w = vDim.x; float d = vDim.y;
  float span = w - ((form == 1 || form == 2) ? min(w, d) : 0.0);
  if (span <= 0.3) return false;
  float n = max(1.0, floor(span / uRoofBay + 0.5));
  float t = (vLocal.x + 0.5 * span) / (span / n);
  int i = int(floor(t));
  if (i < 0 || float(i) >= n) return false;
  u = fract(t); seg = true;
  if (i >= 12) return false;
  int bit = 2 * i + (vLN.z > 0.0 ? 0 : 1);
  return ((int(vType.y + 0.5) >> bit) & 1) == 1;
}

void roofCard(int role, float along, float bw, out int id, out vec2 f) {
  float H = vDim.z; float rh = vDim.w;
  int form = int(vType.x + 0.5) - (int(vType.x + 0.5) / 8) * 8;
  float fu = fract(along / bw);
  float du; bool seg;
  bool dormer = roofDormer(form, du, seg);
  if (seg) fu = du;
  if (role == 13) {
    id = dormer ? ${C.m_lower} : ${C.m_lower_p};
    f = vec2(fu, clamp((vLocal.y - H) / (0.62 * rh), 0.0, 1.0));
    return;
  }
  if (form == 2) { id = ${C.m_upper}; f = vec2(fu, clamp((vLocal.y - H - 0.62 * rh) / (0.38 * rh), 0.0, 1.0)); return; }
  float over = uOverhang * vDim.y / uRoofDepth * rh / (0.5 * vDim.y);
  id = dormer ? ${C.h_roof_d} : ${C.h_roof};
  f = vec2(fu, clamp((vLocal.y - H + over) / (rh + over), 0.0, 1.0));
}

void shellPick(out int id, out vec2 f) {
  float w = vDim.x; float d = vDim.y; float H = vDim.z; float rh = vDim.w;
  int role = int(vRole + 0.5);
  int kit = int(vType.x + 0.5) / 8;
  vec3 p = vLocal; vec3 n = vLN;
  bool fb = abs(n.z) >= abs(n.x);
  float along = fb ? (n.z > 0.0 ? p.x + 0.5 * w : 0.5 * w - p.x) : (n.x > 0.0 ? 0.5 * d - p.z : p.z + 0.5 * d);
  float len = fb ? w : d;
  float bw = len / max(fb ? vBay.x : vBay.y, 1.0);
  float bay = floor(along / bw);
  float tooth = fract((p.x + 0.5 * w) / (w / 3.0));
  if (role == 0) {
    bool door = fb && ((n.z > 0.0 && abs(bay - vRow.w) < 0.5) || (n.z < 0.0 && abs(bay - vBay.z) < 0.5));
    if (kit == 7) door = !fb && n.x > 0.0 && abs(bay - floor(vBay.y / 2.0)) < 0.5;
    wallCard(kit, along, bw, !fb, door, id, f);
  } else if (role == 1 || role == 18) {
    id = kit == 7 ? ${C.barn_gable} : ${C.h_gable}; f = vec2(along / d, (p.y - H) / rh);
  } else if (role == 2 || role == 13 || role == 17) {
    roofCard(role, along, fb ? bw : 2.9, id, f);
  } else if (role == 3 || role == 4) {
    vec2 c = role == 3 ? vChim.xy : vChim.zw;
    float a = fb ? (n.z > 0.0 ? p.x - c.x : c.x - p.x) : (n.x > 0.0 ? c.y - p.z : p.z - c.y);
    id = ${C.chimney}; f = vec2(a / 0.96 + 0.5, (p.y - (H + rh - 1.3) + 0.5) / 3.15);
  } else if (role == 5) {
    id = ${C.f_saw_roof}; f = vec2(p.z / d + 0.5, tooth);
  } else if (role == 6) {
    id = ${C.f_saw_glass}; f = vec2(0.5 - p.z / d, (p.y - H) / rh);
  } else if (role == 7) {
    id = ${C.f_saw_end}; f = vec2(n.z > 0.0 ? tooth : 1.0 - tooth, (p.y - H) / rh);
  } else if (role == 8) {
    float ang = atan(p.z - vChim.y, p.x - vChim.x);
    float sy = vChim.z / uStackNom;
    id = ${C.f_chimney}; f = vec2(fract(ang / 0.7853982) * 0.5 + 0.25, (p.y / sy + 0.5) / (uStackNom + 0.5));
  } else if (role == 9) {
    if (kit == 4) { id = ${C.f_bay}; f = vec2(fract(along / bw), (p.y + 0.5) / (uFactoryNom + 0.5)); }
    else { id = ${C.r_wall}; f = vec2(fract(along / 2.9), (p.y + 0.5) / 6.5); }
  } else if (role == 10) {
    id = ${C.r_rubble}; f = vec2(p.x / (w * 1.15) + 0.5, 0.5 - p.z / (d * 1.15));
  } else if (role == 11) {
    id = ${C.b_parapet}; f = vec2(fract(along / 3.2), clamp((p.y - H) / max(0.1, vType.y), 0.0, 1.0));
  } else if (role == 12) {
    id = ${C.flat}; f = vec2(p.x / w + 0.5, 0.5 - p.z / d);
  } else if (role == 14) {
    float nl = w - vRow.x;
    float al = fb ? (n.z > 0.0 ? p.x - (-0.5 * w + vRow.x) : 0.5 * w - p.x) : along;
    float nb = fb ? vBay.x : vBay.y;
    float bwn = (fb ? nl : d) / max(nb, 1.0);
    id = ${C.c_bay}; f = vec2(fract(al / bwn), (p.y * 9.0 / H + 0.5) / 9.5);
  } else if (role == 15) {
    float ts = vRow.x;
    float at = fb ? (n.z > 0.0 ? p.x - (-0.5 * w) : (-0.5 * w + ts) - p.x) : (n.x > 0.0 ? 0.5 * ts - p.z : p.z + 0.5 * ts);
    if (p.y < vRow.w) { id = ${C.c_tower}; f = vec2(at / ts, (p.y * 8.0 / vRow.w + 0.5) / 8.5); }
    else { id = ${C.c_belfry}; f = vec2(at / ts, (p.y - vRow.w) / max(0.5, vRow.y - vRow.w)); }
  } else {
    id = ${C.c_spire}; f = vec2(0.5 + (fb ? p.x - (-0.5 * w + 0.5 * vRow.x) : p.z) / vRow.x, (p.y - vRow.y) / vRow.z);
  }
}

void shellSample(inout vec4 diffuseColor) {
  if (bDitherOut(vType.z)) discard;
  vec2 m = vec2(dot(vLocal, vTl), dot(vLocal, vUl));
  vec2 gx = dFdx(m);
  vec2 gy = dFdy(m);
  int id; vec2 f;
  shellPick(id, f);
  vec4 r = uCard[id];
  vec2 cm = uCardM[id];
  vec2 inset = 0.5 / max(abs(r.zw) * uCardPx, vec2(1.0));
  bUv = r.xy + r.zw * clamp(f, inset, 1.0 - inset);
  bDx = r.zw * gx / cm;
  bDy = r.zw * gy / cm;
  vec3 alb = textureGrad(uAlb, bUv, bDx, bDy).rgb;
  bMsk = textureGrad(uMsk, bUv, bDx, bDy).rgb;
  // Roof colour on sloped surfaces, wall colour on walls (as the module material does).
  vec3 tintR = vWorldN.y > 0.2 ? uRoof[int(vLook.y + 0.5)] : uWall[int(vLook.x + 0.5)];
  alb *= mix(vec3(1.0), tintR, bMsk.r) * mix(vec3(1.0), uPaint[int(vLook.z + 0.5)], bMsk.b);
  alb = bGlass(alb, bMsk.g, vWorldB);
  if (vLook.w >= 1.0 && bMsk.g < 0.22) {
    float k = bHash(floor(vLocal * 0.35) + vec3(fract(vLook.w) * 31.0));
    if (k < 0.45) { alb = vec3(0.03, 0.028, 0.025); bMsk.g = 0.95; }
  }
  // Window cards are centred on their window: the soot-lick column across the card (hitsGlsl).
  bool winCard = id == ${C.h_ground} || id == ${C.h_upper} || id == ${C.b_ground} || id == ${C.b_upper};
  float lickX = winCard ? f.x * 2.0 - 1.0 : 9.0;
  diffuseColor.rgb = bWeather(alb, vWorldB, vWorldN, vLook.w, bHitSide(vType.w), vDim.z - vLocal.y, vLocal.y);
  diffuseColor.rgb = bHitFx(diffuseColor.rgb, vWorldB, vWorldN, 1.0 - smoothstep(0.12, 0.22, bMsk.g), vType.w, vDim.z - vLocal.y, lickX);
}
`;
