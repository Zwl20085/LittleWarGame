import { FADE_BAND, FADE_BAND_FAR } from './lod';
import { SEAT_GLSL } from './snowSeat';

/**
 * Winter seating in the vegetation mesh shader (5.0 vegetation, stage 7). Applied only to winter
 * programs (string edits on the injected source), so every other season compiles exactly the
 * stage-6 source. Each plant carries the ground's snow level (snowSeat.ts, in aTree.w):
 * - the level-scale for the cross-fade is unpacked from it;
 * - the drift skirt shrinks, flattens and thins with the level, and is gone on bare ground;
 * - the lowest trunk takes a snow line whose height follows the level;
 * - both fade out before the impostor swap (the impostors carry neither), so the swap agrees.
 */

/** Pieces of the stage-6 source this edits (checked: each must be found). */
const ANCHORS = {
  fade: 'vFade = vegFade(uVegLevel, uVegThr, aTree.w, instanceMatrix[3].xyz, vegSeed(instanceMatrix[3].xz));',
  rest: 'vec3 transformed = vegRest(position, aVeg.z, aTree.y);',
  decl: 'uniform float uVegLevel;',
  varyings: 'varying float vVegR;',
  drift: 'if (vegDrift) vegTexel = vec4(VEG_SNOW, 1.0 - smoothstep(0.55, 1.0, vVegR + 0.3 * (vegHashF(floor(vVegObj.xz * 9.0)) - 0.5)));',
  snow: 'diffuseColor.rgb = mix( diffuseColor.rgb, VEG_SNOW * ( 0.78 + 0.22 * vAo ), snow );',
  twig: 'if (vegTw) vegTexel = vegTwig(vVegObj, vVegObjN);',
} as const;

// Stage 8: the bare-crown haze faded where its hull is seen edge-on (no hard grey disc outline) and
// darkened toward twig colour, so it reads as a fine tangle around the branches, not a pane.
const SEAT_TWIG = /* glsl */ `
if (vegTw) {
  vegTexel = vegTwig(vVegObj, vVegObjN);
  float seatFacing = abs(dot(normalize(vNormal), normalize(vViewPosition)));
  vegTexel.a *= 0.75 * smoothstep(0.15, 0.65, seatFacing);
  vegTexel.rgb *= 0.72;
}`;

const SEAT_VERTEX = /* glsl */ `
vec3 transformed = vegRest(position, aVeg.z, aTree.y);
vVegSnow = vegSeatSnow(aTree.w);
{
  // Fade toward the impostor swap (level 1 -> impostor threshold of this plant's group).
  float seatPpm = uLodOrtho > 0.5 ? uLodK : uLodK / max(1e-3, distance(cameraPosition, instanceMatrix[3].xyz));
  float seatSwap = uVegThr.y * vegSeatScale(aTree.w) * 1.12;
  vVegSeatFade = uVegThr.z > 1.5 ? smoothstep(seatSwap, seatSwap * 1.6, seatPpm) : 1.0;
}
if (aVeg.z > 0.5 && aVeg.z < 0.7) {
  if (vVegSnow < 0.07 || vVegSeatFade < 0.01) transformed = vec3(0.0);
  else {
    transformed.xz *= mix(1.0, 0.35 + 0.65 * vVegSnow, aVeg.y);
    transformed.y *= 0.5 + 0.5 * vVegSnow;
  }
}`;

const SEAT_DRIFT = /* glsl */ `
if (vegDrift) {
  float seatEdge = 0.45 + 0.55 * vVegSnow;
  vegTexel = vec4(VEG_SNOW, (1.0 - smoothstep(0.55 * seatEdge, seatEdge, vVegR + 0.3 * (vegHashF(floor(vVegObj.xz * 9.0)) - 0.5))) * vVegSeatFade);
}`;

const SEAT_SNOW = /* glsl */ `
// Snow splashed up the lowest trunk, as high as the ground's snow is deep.
if ( vPart < 0.1 ) {
  float seatLine = ( 0.08 + 0.42 * vVegSnow ) * step( 0.07, vVegSnow );
  snow = max( snow, 0.85 * vVegSeatFade * ( 1.0 - smoothstep( seatLine * 0.55, seatLine, vVegObj.y ) ) * step( 0.001, seatLine ) );
}
diffuseColor.rgb = mix( diffuseColor.rgb, VEG_SNOW * ( 0.78 + 0.22 * vAo ), snow );`;

function swap(src: string, from: string, to: string): string {
  if (!src.includes(from)) throw new Error(`winterSeat: shader anchor not found: ${from.slice(0, 60)}`);
  return src.replace(from, to);
}

/** Edit a winter mesh program's injected source (vegMaterial.ts, after its own injection). */
export function seatWinterShader(shader: { vertexShader: string; fragmentShader: string }): void {
  let v = shader.vertexShader;
  v = swap(v, ANCHORS.decl, `${SEAT_GLSL}\n${ANCHORS.decl}`);
  v = swap(v, ANCHORS.varyings, `${ANCHORS.varyings} varying float vVegSnow; varying float vVegSeatFade;`);
  v = swap(v, ANCHORS.rest, SEAT_VERTEX);
  v = swap(v, ANCHORS.fade, 'vFade = vegFade(uVegLevel, uVegThr, vegSeatScale(aTree.w), instanceMatrix[3].xyz, vegSeed(instanceMatrix[3].xz));');
  // Stage 8d: winter keeps the narrow level-0 band (lod.ts winterBand0).
  v = swap(v, `i < 0.5 ? ${FADE_BAND.toFixed(2)} : ${FADE_BAND_FAR.toFixed(2)}`, `i < 0.5 ? ${FADE_BAND_FAR.toFixed(2)} : ${FADE_BAND_FAR.toFixed(2)}`);
  let f = shader.fragmentShader;
  f = swap(f, ANCHORS.varyings, `${ANCHORS.varyings} varying float vVegSnow; varying float vVegSeatFade;`);
  f = swap(f, ANCHORS.drift, SEAT_DRIFT);
  f = swap(f, ANCHORS.snow, SEAT_SNOW);
  f = swap(f, ANCHORS.twig, SEAT_TWIG);
  shader.vertexShader = v;
  shader.fragmentShader = f;
}
