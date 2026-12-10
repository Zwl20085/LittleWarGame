import * as THREE from 'three';
import { bakeDecals, bakeFire, bakeSmokeSixWay } from './proceduralAtlas';

/**
 * Effect textures: procedural stand-ins baked at startup, replaced in place by the
 * Blender-rendered atlases in `public/assets/fx/` once they load (the uniforms hold the same
 * texture objects, so materials pick the new images up without recompiling). A missing file
 * leaves the stand-in: the game never waits on an effect texture.
 */
export const FX_ASSET_DIR = 'assets/fx/';

/** Shipped atlas files and the texture each replaces. */
export const FX_FILES = {
  smokeP: 'smoke_p.png',
  smokeN: 'smoke_n.png',
  fire: 'fire.png',
  decal: 'scorch.png',
} as const;

/** Sizes of the procedural stand-ins (px). */
const PROC_SIZE = { smoke: 512, fire: 512, decal: 512 } as const;

export interface FxTextures {
  readonly smokeP: THREE.Texture;
  readonly smokeN: THREE.Texture;
  readonly fire: THREE.Texture;
  readonly decal: THREE.Texture;
}

function dataTexture(data: Uint8Array, size: number): THREE.DataTexture {
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.colorSpace = THREE.NoColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  // Row 0 of the bake is the top of the image, as in the PNG files (three flips those on upload).
  t.flipY = true;
  t.needsUpdate = true;
  return t;
}

/** Bake the stand-ins (synchronous; ~50 ms). */
export function proceduralFxTextures(): FxTextures {
  const smoke = bakeSmokeSixWay(PROC_SIZE.smoke);
  return {
    smokeP: dataTexture(smoke.p, PROC_SIZE.smoke),
    smokeN: dataTexture(smoke.n, PROC_SIZE.smoke),
    fire: dataTexture(bakeFire(PROC_SIZE.fire), PROC_SIZE.fire),
    decal: dataTexture(bakeDecals(PROC_SIZE.decal), PROC_SIZE.decal),
  };
}

/**
 * Load the shipped atlases and hand each one to `apply` as it arrives. Failures are reported
 * once through `onError` and otherwise ignored (the stand-in stays).
 */
export function loadFxAtlases(apply: (key: keyof FxTextures, tex: THREE.Texture) => void, onError: (file: string, err: unknown) => void): void {
  const loader = new THREE.TextureLoader();
  for (const [key, file] of Object.entries(FX_FILES) as [keyof FxTextures, string][]) {
    loader.load(`${FX_ASSET_DIR}${file}`, (tex) => {
      tex.colorSpace = THREE.NoColorSpace;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = 4;
      apply(key, tex);
    }, undefined, (err) => onError(file, err));
  }
}
