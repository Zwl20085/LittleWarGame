import { describe, expect, it } from 'vitest';
import { texSubUpload } from '../src/render/gl/subUpload';

/** Renderer / GL double recording what the helper does. */
function fakes(opts: { uploaded?: boolean; version?: number; lost?: boolean } = {}) {
  const calls: string[] = [];
  const glTex = {};
  const gl = {
    TEXTURE_2D: 1, UNPACK_FLIP_Y_WEBGL: 2, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 3, UNPACK_ALIGNMENT: 4, UNPACK_ROW_LENGTH: 5, UNPACK_SKIP_PIXELS: 6, UNPACK_SKIP_ROWS: 7, RGBA: 8, UNSIGNED_BYTE: 9, FLOAT: 10,
    isContextLost: () => !!opts.lost,
    pixelStorei: (k: number, v: unknown) => calls.push(`pixelStorei ${k}=${String(v)}`),
    texSubImage2D: (_t: number, _l: number, x: number, y: number, w: number, h: number, f: number, ty: number, data: ArrayBufferView) => calls.push(`texSubImage2D ${x},${y} ${w}x${h} f${f} t${ty} ${data.byteLength}`),
  };
  const renderer = {
    getContext: () => gl,
    properties: { get: () => (opts.uploaded === false ? {} : { __webglTexture: glTex, __version: opts.version ?? 3 }) },
    state: { bindTexture: (_t: number, t: unknown) => calls.push(t === glTex ? 'bind' : 'bind ?'), unbindTexture: () => calls.push('unbind') },
  } as never;
  return { calls, tex: { version: 3 } as never, renderer, gl };
}

describe('raw sub-rect texture upload', () => {
  it('binds the texture, resets the unpack state, uploads the region, unbinds', () => {
    const f = fakes();
    expect(texSubUpload(f.renderer, f.tex, 5, 7, 2, 3, new Uint8Array(24), 8, 9)).toBe(true);
    expect(f.calls[0]).toBe('bind');
    for (const k of ['2=false', '3=false', '4=1', '5=0', '6=0', '7=0']) expect(f.calls).toContain(`pixelStorei ${k}`);
    expect(f.calls).toContain('texSubImage2D 5,7 2x3 f8 t9 24');
    expect(f.calls[f.calls.length - 1]).toBe('unbind');
  });
  it('sends float data as given (e.g. an RGBA32F table row range)', () => {
    const f = fakes();
    expect(texSubUpload(f.renderer, f.tex, 0, 4, 8, 1, new Float32Array(32), 8, 10)).toBe(true);
    expect(f.calls).toContain('texSubImage2D 0,4 8x1 f8 t10 128');
  });
  it('returns false and does nothing before the first upload, after a version change or with a lost context', () => {
    for (const o of [{ uploaded: false }, { version: 2 }, { lost: true }]) {
      const f = fakes(o);
      expect(texSubUpload(f.renderer, f.tex, 0, 0, 1, 1, new Uint8Array(4), 8, 9)).toBe(false);
      expect(f.calls).toEqual([]);
    }
  });
});
