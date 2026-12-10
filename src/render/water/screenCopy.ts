import * as THREE from 'three';

/**
 * Copy of the opaque scene (colour and depth) for the river's refraction, soft edges and
 * reflections (water stage 2). Taken from the water mesh's onBeforeRender, i.e. after every
 * opaque object and before the water, by one framebuffer blit (which also resolves the post
 * chain's MSAA) into a single-sample target of the same formats: no extra scene render. Without
 * a render target (`?post=off`) or a depth texture there is nothing to copy and the water draws
 * its stage-1 path.
 */
export class ScreenCopy {
  private target: THREE.WebGLRenderTarget | null = null;
  readonly size = new THREE.Vector2(1, 1);

  get color(): THREE.Texture | null {
    return this.target?.texture ?? null;
  }

  get depth(): THREE.DepthTexture | null {
    return this.target?.depthTexture ?? null;
  }

  private ensure(src: THREE.WebGLRenderTarget, renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
    const t = this.target;
    const st = src.texture;
    if (t && t.width === src.width && t.height === src.height && t.texture.internalFormat === st.internalFormat && t.texture.type === st.type) return t;
    t?.depthTexture?.dispose();
    t?.dispose();
    const depthTexture = new THREE.DepthTexture(src.width, src.height, src.depthTexture?.type ?? THREE.UnsignedIntType);
    const next = new THREE.WebGLRenderTarget(src.width, src.height, {
      type: st.type, format: st.format, internalFormat: st.internalFormat, depthTexture, depthBuffer: true, stencilBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false, samples: 0,
    });
    renderer.initRenderTarget(next);
    this.target = next;
    this.size.set(src.width, src.height);
    return next;
  }

  /** Copy the current render target's colour and depth; false when there is none to copy. */
  capture(renderer: THREE.WebGLRenderer): boolean {
    const src = renderer.getRenderTarget();
    if (!src || !src.depthTexture || src.stencilBuffer) return false;
    const dst = this.ensure(src, renderer);
    const props = renderer.properties;
    const sp = props.get(src) as { __webglFramebuffer?: WebGLFramebuffer; __webglMultisampledFramebuffer?: WebGLFramebuffer };
    const dp = props.get(dst) as { __webglFramebuffer?: WebGLFramebuffer };
    const read = sp.__webglMultisampledFramebuffer ?? sp.__webglFramebuffer;
    const draw = dp.__webglFramebuffer;
    if (!read || !draw) return false;
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const state = renderer.state;
    state.bindFramebuffer(gl.READ_FRAMEBUFFER, read);
    state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw);
    gl.blitFramebuffer(0, 0, src.width, src.height, 0, 0, src.width, src.height, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    state.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    // Back to drawing the scene where three.js left it.
    state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, read);
    return true;
  }

  dispose(): void {
    this.target?.depthTexture?.dispose();
    this.target?.dispose();
    this.target = null;
  }
}
