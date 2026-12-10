import { LAYER } from '../ground/groundShaderLib';

/**
 * Shore term of the 5.0 ground shader (water stage 2), injected by ground/groundMaterial.ts after
 * the scar shading (it uses the ground shader's helpers and layer stacks). Per vertex the ground
 * carries `aShore` = (nearest water level or NO_SHORE, signed distance from the waterline in m,
 * how far up the bank the band may reach; shoreField.ts), all continuous, so every edge below is
 * a smooth contour broken by noise, never the 4 m grid:
 *   - the shore band up to a height above the water (a low strand on a gentle bank, the face
 *     of a steep one), capped by the band width from the waterline: pebbles (the gravel layer)
 *     low along the water, muddy sand (the mud layer) above, a soft undercut lip on steep banks;
 *     roads and the war's scars keep their own ground;
 *   - wet ground just above the waterline (darker, glossy right at the edge);
 *   - under the water the bed takes the river's colour and darkens with depth.
 * The plan's own bank mud / gravel and slope rock along rivers are switched off when this term
 * is on (terrainView.ts, shoreField.ts bankWeightsOff).
 * `uShoreOn` = 0 switches it off at runtime (water A/B).
 */

/** uBedTint: how much of the river colour the bed takes here (1; less when the water absorbs per colour itself). */
/** uShoreIce: winter ice on the river (no wet band, no underwater tint at the waterline). */
export const SHORE_UNIFORMS = { uShoreOn: { value: 1 }, uBedTint: { value: 1 }, uShoreIce: { value: 0 } };

export const SHORE_VERT_PARS = /* glsl */ `
attribute vec3 aShore;
varying vec3 vShore;
`;

export const SHORE_VERT_MAIN = /* glsl */ `
vShore = aShore;
`;

export const SHORE_FRAG_PARS = /* glsl */ `
uniform float uShoreOn;
uniform float uBedTint;
uniform float uShoreIce;
varying vec3 vShore;
`;

export const SHORE_FRAG = /* glsl */ `
if (uShoreOn > 0.5 && vShore.x > -500.0) {
  float dh = vWPos.y - vShore.x;
  float dist = vShore.y;
  float nS = rnoise(wp * 0.23 + 5.0);
  float nF = vnoise(mat2(0.8, -0.6, 0.6, 0.8) * wp * 1.1 + 2.0);
  // The band follows the height above the water (a smooth contour of the drawn ground): a low
  // strand on a gentle bank, the face of a steep one; the distance only caps it (<= width + 1 m).
  float steep = clamp((vShore.z - 1.2) / 1.8, 0.0, 1.0);
  // Along the river the strand widens and narrows (~50 m noise): a gentle bank gets a visible
  // pebble-and-sand strand of 1-3.5 m, wider where the noise is high; bars at bends lie low and
  // are covered because they sit just above or under the water.
  float nL = vnoise(wp * 0.02 + 13.0);
  float rise = (0.4 + 0.6 * nL + 2.3 * steep) * (0.8 + 0.4 * nS);
  float cap = max(vShore.z, 1.5) * (0.7 + 1.6 * nL * (1.0 - steep));
  float dE = dh + (nF - 0.5) * 0.12;
  float band = (1.0 - smoothstep(rise - 0.12, rise + 0.08, dE)) * (1.0 - smoothstep(cap, cap + 1.0, dist));
  band *= (1.0 - onRoad) * (1.0 - clamp(gScar.b * 1.5 + gScar.g, 0.0, 1.0));
  if (band > 0.003) {
    // Pebbles in a low strip along the water, soft into the mud above.
    // Gentle strands are mostly pebbles and sand; steep faces mostly mud.
    float pebH = (0.15 + 0.35 * nS) + (0.25 + 0.35 * nL) * (1.0 - steep);
    float peb = 1.0 - smoothstep(pebH - 0.1, pebH + 0.1, dE);
    vec3 shoreCol = mix(uLayerTint[${LAYER.mud}], uLayerTint[${LAYER.gravel}], peb);
    float shoreRough = mix(uLayerRough[${LAYER.mud}], uLayerRough[${LAYER.gravel}], peb);
    if (!farG) {
      vec3 albM = uLayerTint[${LAYER.mud}];
      vec3 albG = uLayerTint[${LAYER.gravel}];
      vec2 grM = vec2(0.0), grG = vec2(0.0);
      float hM = 0.5, hG = 0.5;
      if (peb < 0.98) {
        sampleLayer(${LAYER.mud}, wp, vec2(1.0, 0.0), vec2(0.0, 1.0), sdx, sdy, mpp, nA, albM, grM, hM);
        albM *= uLayerTint[${LAYER.mud}] * uLayerInvMean[${LAYER.mud}];
      }
      if (peb > 0.02) {
        sampleLayer(${LAYER.gravel}, wp, vec2(1.0, 0.0), vec2(0.0, 1.0), sdx, sdy, mpp, nA, albG, grG, hG);
        albG *= uLayerTint[${LAYER.gravel}] * uLayerInvMean[${LAYER.gravel}];
      }
      // Height blend: pebbles poke through the mud where they meet.
      // Gentle strands stay pebbles and sand to their top; mud shows on steep faces.
      float kG = clamp((peb - 0.5) * 1.6 + (hG - hM) * 0.8 + 0.5 + (1.0 - steep) * 0.7, 0.0, 1.0);
      shoreCol = mix(albM, albG * 0.82, kG);
      gGrad = mix(gGrad, mix(grM, grG, kG), band);
    }
    // Damp and darker toward the water; the upper band lets the bank's grass through in patches.
    shoreCol *= mix(0.85, 1.0, smoothstep(0.1, 0.8, dh));
    float through = smoothstep(0.35, 0.9, dE / max(rise, 0.2)) * smoothstep(0.45, 0.7, nF) * 0.7;
    band *= 1.0 - through;
    diffuseColor.rgb = mix(diffuseColor.rgb, shoreCol, band);
    gRough = mix(gRough, shoreRough, band);
  }
  // Undercut lip where the bank-top grass overhangs the band edge.
  float lip = smoothstep(rise - 0.3, rise - 0.08, dE) * (1.0 - smoothstep(rise - 0.04, rise + 0.12, dE));
  // Only a steep bank has an undercut worth a shadow.
  diffuseColor.rgb *= 1.0 - 0.08 * lip * steep * (0.6 + 0.8 * nF);
  // Wet band: up to ~0.25-0.7 m above the water, its upper edge broken by the ground noise.
  float wetTop = 0.25 + 0.45 * nF;
  float wet = (1.0 - smoothstep(wetTop * 0.35, wetTop, dh)) * (1.0 - uShoreIce);
  float film = (1.0 - smoothstep(0.0, 0.15, dh)) * (1.0 - uShoreIce);
  diffuseColor.rgb *= mix(1.0, 0.58, wet);
  gRough = mix(gRough, 0.36, max(film * 0.85, wet * 0.25));
  // Under water: silt and weed, absorbed toward green-brown with depth.
  float under = smoothstep(0.0, 0.1, -dh) * uBedTint * (1.0 - uShoreIce);
  float keep = exp(-max(-dh, 0.0) * 0.8);
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * mix(vec3(0.34, 0.4, 0.28), vec3(0.8, 0.86, 0.72), keep), under);
}
`;
