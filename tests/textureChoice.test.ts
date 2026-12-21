import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  chooseTextureSource, ktx2Key, ktx2Url, mipsToDrop, parseKtx2Manifest, supportFromExtensions, textureOverrideFromSearch,
  type CompressedSupport, type Ktx2Entry,
} from '../src/render/textures/textureChoice';

const NONE: CompressedSupport = { bptc: false, astc: false, s3tc: false, etc2: false };
const ENTRY: Ktx2Entry = { ktx2: 'units/medium_tank.ktx2', kind: 'albedo', layers: 1 };

describe('chooseTextureSource', () => {
  it('uses the KTX2 copy when the GPU takes BC7 or ASTC', () => {
    expect(chooseTextureSource({ ...NONE, bptc: true }, ENTRY, null, true)).toBe('ktx2');
    expect(chooseTextureSource({ ...NONE, astc: true }, ENTRY, null, true)).toBe('ktx2');
  });
  it('keeps the original image on GPUs with only BC1/BC3, ETC2 or no compressed formats', () => {
    expect(chooseTextureSource({ ...NONE, s3tc: true }, ENTRY, null, true)).toBe('image');
    expect(chooseTextureSource({ ...NONE, etc2: true }, ENTRY, null, true)).toBe('image');
    expect(chooseTextureSource(NONE, ENTRY, null, true)).toBe('image');
  });
  it('keeps the image when the renderer is not registered or the texture has no copy', () => {
    expect(chooseTextureSource(null, ENTRY, null, true)).toBe('image');
    expect(chooseTextureSource({ ...NONE, bptc: true }, null, null, true)).toBe('image');
    expect(chooseTextureSource({ ...NONE, bptc: true }, null, 'ktx2', true)).toBe('image');
  });
  it('keeps the image where the transcoder failed its start-up probe, even with ?tex=ktx2', () => {
    expect(chooseTextureSource({ ...NONE, bptc: true }, ENTRY, null, false)).toBe('image');
    expect(chooseTextureSource({ ...NONE, bptc: true }, ENTRY, 'ktx2', false)).toBe('image');
  });
  it('honours ?tex=img and ?tex=ktx2', () => {
    expect(chooseTextureSource({ ...NONE, bptc: true }, ENTRY, 'img', true)).toBe('image');
    expect(chooseTextureSource(NONE, ENTRY, 'ktx2', true)).toBe('ktx2');
    expect(chooseTextureSource(null, ENTRY, 'ktx2', true)).toBe('image');
  });
});

describe('texture codec helpers', () => {
  it('reads the override from the query string', () => {
    expect(textureOverrideFromSearch('?quick&tex=img')).toBe('img');
    expect(textureOverrideFromSearch('?tex=ktx2')).toBe('ktx2');
    expect(textureOverrideFromSearch('?tex=bogus')).toBeNull();
    expect(textureOverrideFromSearch('')).toBeNull();
  });
  it('maps WebGL extension names to support flags', () => {
    const s = supportFromExtensions((n) => n === 'EXT_texture_compression_bptc' || n === 'WEBGL_compressed_texture_s3tc');
    expect(s).toEqual({ bptc: true, astc: false, s3tc: true, etc2: false });
  });
  it('keys and rewrites asset URLs below assets/', () => {
    expect(ktx2Key('assets/units/medium_tank.webp')).toBe('units/medium_tank.webp');
    expect(ktx2Key('./assets/fx/fire.png?v=2')).toBe('fx/fire.png');
    expect(ktx2Key('textures/x.webp')).toBeNull();
    expect(ktx2Url('./assets/units/medium_tank.webp', ENTRY)).toBe('./assets/units/medium_tank.ktx2');
  });
  it('drops top mips for a smaller base, never the last level', () => {
    expect(mipsToDrop(1, 11)).toBe(0);
    expect(mipsToDrop(0.5, 11)).toBe(1);
    expect(mipsToDrop(0.25, 11)).toBe(2);
    expect(mipsToDrop(0.001, 3)).toBe(2);
    expect(mipsToDrop(0, 11)).toBe(0);
  });
  it('parses the manifest and drops malformed entries', () => {
    const m = parseKtx2Manifest({ files: {
      'a.webp': { ktx2: 'a.ktx2', kind: 'normal', layers: 1 },
      'g.webp': { ktx2: 'g.ktx2', kind: 'albedo', layers: 9 },
      'bad1.webp': { ktx2: 'bad1.png', kind: 'albedo' },
      'bad2.webp': { ktx2: 'bad2.ktx2', kind: 'hdr' },
      'bad3.webp': null,
    } });
    expect([...m.keys()]).toEqual(['a.webp', 'g.webp']);
    expect(m.get('g.webp')?.layers).toBe(9);
    expect(parseKtx2Manifest(null).size).toBe(0);
    expect(parseKtx2Manifest({ files: 3 }).size).toBe(0);
  });
});

describe('shipped ktx2.json', () => {
  it('lists only copies that exist, with linear normals and masks', () => {
    const raw = JSON.parse(readFileSync('public/assets/ktx2.json', 'utf8')) as { files: Record<string, { ktx2: string; kind: string }> };
    const m = parseKtx2Manifest(raw);
    expect(m.size).toBe(Object.keys(raw.files).length);
    for (const [key, e] of m) {
      expect(readFileSync(`public/assets/${e.ktx2}`).subarray(0, 12)).toEqual(Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]));
      if (/_n\.|_normal\.|_m\.|_orm\.|^fx\//.test(key)) expect(e.kind).not.toBe('albedo');
    }
  });
});
