import * as THREE from 'three';

/**
 * Edge padding of the impostor atlases (stage 10, Lead: the level-1 leaf cut showed a dark "ink"
 * outline). The bake clears every frame to a dark olive (albedo) or flat normal at alpha 0; bilinear
 * and mip filtering at a cut edge then mixed that clear colour into the visible rim. Each pass gives
 * every still-empty texel (alpha 0) the mean colour of its filled 8-neighbours in the same frame cell
 * and marks it filled with alpha 1/255 (below every alpha test, so the cover is unchanged).
 * `iterations` passes pad that many texels outward; mipmaps are rebuilt from the padded level 0.
 */

/** Alpha of a padded texel: filled for the next pass, invisible to every alpha test (>= 0.04). */
export const PAD_ALPHA = 1 / 255;
/** Texels of padding: beyond the 2x2 bilinear footprint of the first 3 mips' rims. */
export const PAD_ITERATIONS = 8;

/** CPU reference of one padding run over RGBA8 `data` (w x h, square frame cells of `cell` texels). */
export function padReference(data: Uint8Array, w: number, h: number, cell: number, iterations: number): Uint8Array {
  let src = new Uint8Array(data);
  for (let it = 0; it < iterations; it++) {
    const dst = new Uint8Array(src);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        if (src[o + 3] !== 0) continue;
        const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
        let r = 0, g = 0, b = 0, n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const nx = x + dx, ny = y + dy;
            if ((dx === 0 && dy === 0) || nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            if (Math.floor(nx / cell) !== cx || Math.floor(ny / cell) !== cy) continue;
            const q = (ny * w + nx) * 4;
            if (src[q + 3] === 0) continue;
            r += src[q]; g += src[q + 1]; b += src[q + 2]; n++;
          }
        }
        if (n === 0) continue;
        dst[o] = Math.round(r / n); dst[o + 1] = Math.round(g / n); dst[o + 2] = Math.round(b / n); dst[o + 3] = 1;
      }
    }
    src = dst;
  }
  return src;
}

/** GLSL twin of one padReference pass (WebGL2: texelFetch). */
export const PAD_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D uSrc;
uniform float uCell;
out highp vec4 padOut;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 size = textureSize(uSrc, 0);
  vec4 c = texelFetch(uSrc, p, 0);
  if (c.a > 0.5 / 255.0) { padOut = c; return; }
  ivec2 cellOf = ivec2(floor(vec2(p) / uCell));
  vec3 sum = vec3(0.0);
  float n = 0.0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      if (dx == 0 && dy == 0) continue;
      ivec2 q = p + ivec2(dx, dy);
      if (any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, size))) continue;
      if (ivec2(floor(vec2(q) / uCell)) != cellOf) continue;
      vec4 s = texelFetch(uSrc, q, 0);
      if (s.a <= 0.5 / 255.0) continue;
      sum += s.rgb;
      n += 1.0;
    }
  }
  padOut = n > 0.0 ? vec4(sum / n, ${PAD_ALPHA.toFixed(8)}) : c;
}
`;

const PAD_VERTEX = /* glsl */ `
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

/** Pad `rt` in place on the GPU (an even number of ping-pong passes ends back in `rt`). */
export function padAtlas(renderer: THREE.WebGLRenderer, rt: THREE.WebGLRenderTarget, cell: number, iterations = PAD_ITERATIONS): void {
  const w = rt.width, h = rt.height;
  const tmp = new THREE.WebGLRenderTarget(w, h, { depthBuffer: false, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  tmp.texture.colorSpace = rt.texture.colorSpace;
  const mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: PAD_VERTEX, fragmentShader: PAD_FRAGMENT, uniforms: { uSrc: { value: null }, uCell: { value: cell } }, depthTest: false, depthWrite: false });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const prev = renderer.getRenderTarget();
  const n = iterations + (iterations % 2);
  for (let i = 0; i < n; i++) {
    const [src, dst] = i % 2 === 0 ? [rt, tmp] : [tmp, rt];
    mat.uniforms.uSrc.value = src.texture;
    renderer.setRenderTarget(dst);
    renderer.render(scene, cam);
  }
  renderer.setRenderTarget(prev);
  quad.geometry.dispose();
  mat.dispose();
  tmp.dispose();
}
