import { describe, expect, it } from 'vitest';
import { packRect, paintFieldCells, rectBytes, uploadRect } from '../src/render/overlay/fieldUpload';
import { FieldDiff } from '../src/render/overlay/fieldDiff';

/** 4 x 3 RGBA image, pixel (i, j) = [i*10, j*10, 7, alpha], alpha 255 except (1,1) = 40. */
function image(): Uint8ClampedArray {
  const d = new Uint8ClampedArray(4 * 3 * 4);
  for (let j = 0; j < 3; j++) for (let i = 0; i < 4; i++) {
    const p = (j * 4 + i) * 4;
    d.set([i * 10, j * 10, 7, i === 1 && j === 1 ? 40 : 255], p);
  }
  return d;
}

describe('overlay rectangle packing', () => {
  it('writes texture rows bottom-up (flipY), premultiplied, and returns w*h*4 bytes', () => {
    const out = new Uint8Array(64);
    const r = { i0: 1, j0: 0, i1: 2, j1: 1 };
    expect(packRect(image(), 4, r, out)).toBe(16);
    expect(rectBytes(r)).toBe(16);
    // first packed row = canvas row 1 (bottom of the rect): (1,1) premultiplied by 40/255, then (2,1)
    expect([...out.subarray(0, 8)]).toEqual([Math.round((10 * 40) / 255), Math.round((10 * 40) / 255), Math.round((7 * 40) / 255), 40, 20, 10, 7, 255]);
    // second packed row = canvas row 0
    expect([...out.subarray(8, 16)]).toEqual([10, 0, 7, 255, 20, 0, 7, 255]);
  });
});

/** Minimal renderer / GL double recording what the helper does. */
function fakes(opts: { uploaded?: boolean; version?: number; lost?: boolean } = {}) {
  const calls: string[] = [];
  const tex = { version: 3 } as never;
  const glTex = {};
  const gl = {
    TEXTURE_2D: 1, UNPACK_FLIP_Y_WEBGL: 2, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 3, UNPACK_ALIGNMENT: 4, UNPACK_ROW_LENGTH: 5, UNPACK_SKIP_PIXELS: 6, UNPACK_SKIP_ROWS: 7, RGBA: 8, UNSIGNED_BYTE: 9,
    isContextLost: () => !!opts.lost,
    pixelStorei: (k: number, v: unknown) => calls.push(`pixelStorei ${k}=${String(v)}`),
    texSubImage2D: (_t: number, _l: number, x: number, y: number, w: number, h: number, _f: number, _ty: number, data: Uint8Array) => calls.push(`texSubImage2D ${x},${y} ${w}x${h} ${data.length}`),
  };
  const renderer = {
    getContext: () => gl,
    properties: { get: () => (opts.uploaded === false ? {} : { __webglTexture: glTex, __version: opts.version ?? 3 }) },
    state: { bindTexture: (_t: number, t: unknown) => calls.push(t === glTex ? 'bind overlay' : 'bind ?'), unbindTexture: () => calls.push('unbind') },
  } as never;
  return { calls, tex, renderer };
}

describe('overlay rectangle upload', () => {
  it('uploads exactly the dirty rect at the flipped row, flags off, and restores the binding', () => {
    const f = fakes();
    const scratch = { buf: new Uint8Array(0) };
    const bytes = uploadRect(f.renderer, f.tex, image(), 4, 3, { i0: 1, j0: 0, i1: 2, j1: 1 }, scratch);
    expect(bytes).toBe(16);
    expect(f.calls[0]).toBe('bind overlay');
    expect(f.calls).toContain('pixelStorei 2=false');
    expect(f.calls).toContain('pixelStorei 3=false');
    expect(f.calls).toContain('texSubImage2D 1,1 2x2 16');
    expect(f.calls[f.calls.length - 1]).toBe('unbind');
  });
  it('falls back (-1, no GL calls) before the first upload, after a version change or a lost context', () => {
    for (const o of [{ uploaded: false }, { version: 2 }, { lost: true }]) {
      const f = fakes(o);
      expect(uploadRect(f.renderer, f.tex, image(), 4, 3, { i0: 0, j0: 0, i1: 0, j1: 0 }, { buf: new Uint8Array(0) })).toBe(-1);
      expect(f.calls).toEqual([]);
    }
  });
});

describe('field diff statistics', () => {
  it('counts looks, empty looks and dirty cells', () => {
    const d = new FieldDiff();
    const o = new Int8Array(9);
    d.diff(o, 3, 3);
    d.diff(o, 3, 3);
    const o2 = Int8Array.from(o);
    o2[4] = 1;
    d.diff(o2, 3, 3);
    expect(d.stats).toEqual({ looks: 3, empty: 1, dirtyCells: 9 + 1 });
  });
});

describe('territory wash pixels', () => {
  it('faction colour at 40, contested amber at 48, neutral clear — only inside the rect', () => {
    const d = new Uint8ClampedArray(3 * 2 * 4).fill(9);
    const owner = Int8Array.from([0, -2, -1, 1, 0, 0]);
    paintFieldCells(d, owner, 3, { i0: 0, j0: 0, i1: 2, j1: 0 }, [{ r: 1, g: 0, b: 0 }, { r: 0, g: 0, b: 1 }], -2);
    expect([...d.subarray(0, 12)]).toEqual([255, 0, 0, 40, 235, 195, 95, 48, 0, 0, 0, 0]);
    expect([...d.subarray(12, 16)]).toEqual([9, 9, 9, 9]);
  });
});
