import type * as THREE from 'three';

/**
 * Raw partial texture upload (one texSubImage2D) into a texture three.js already holds on the GPU,
 * for data that changes in small regions (territory overlay, per-building hit tables, ...):
 * the region is sent instead of the whole texture. `x`, `y` are texel coordinates in the GL
 * texture as stored (row 0 = the first uploaded row: for a flipY texture that is the bottom row of
 * the source image). `data` holds exactly w x h texels, tightly packed, in `format` / `type`
 * (e.g. RGBA + UNSIGNED_BYTE, RGBA + FLOAT); it is sent as is: FLIP_Y and PREMULTIPLY_ALPHA are
 * off, so pack it the way the texture stores it. Three's binding cache is kept in sync and the
 * unpack state reset. Returns false (and touches nothing) when the texture is not on the GPU yet,
 * is out of date (version change) or the context is lost: the caller then sets needsUpdate.
 */
export function texSubUpload(renderer: THREE.WebGLRenderer, tex: THREE.Texture, x: number, y: number, w: number, h: number, data: ArrayBufferView, format: number, type: number): boolean {
  const p = renderer.properties.get(tex) as { __webglTexture?: WebGLTexture; __version?: number };
  const gl = renderer.getContext() as WebGL2RenderingContext;
  if (!p.__webglTexture || p.__version !== tex.version || gl.isContextLost()) return false;
  renderer.state.bindTexture(gl.TEXTURE_2D, p.__webglTexture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
  gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
  gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
  gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, h, format, type, data);
  renderer.state.unbindTexture();
  return true;
}
