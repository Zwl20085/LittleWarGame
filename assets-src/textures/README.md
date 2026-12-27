# GPU-compressed textures (5.1)

`make_ktx2.py` writes a KTX2 (Basis Universal) copy next to each large shipped texture in
`public/assets/` and lists them in `public/assets/ktx2.json`. At run time
`src/render/textures/textureCodec.ts` loads the copy when the GPU takes BC7 or ASTC (every
desktop GPU through ANGLE/D3D11): 1 byte per texel in video memory instead of 4. Other GPUs, and
any copy that fails to load, use the original image. `?tex=img` forces the images (A/B stills).

## Encoder

On Linux: the release's Linux x86_64 archive, `bin/ktx` behind a small script at `tools/ktx/4.4.2/bin/ktx.exe`.

KTX-Software v4.4.2 (Khronos Group), Windows x64, unpacked (not installed) into `tools/ktx/4.4.2/`
(git-ignored):

- Source: https://github.com/KhronosGroup/KTX-Software/releases/download/v4.4.2/KTX-Software-4.4.2-Windows-x64.exe
- SHA-256: `1f323b0fec19794f5e6c0425a61d4b1da396872a10be862d105f4f4b2d2957fe` (matches the release's published digest)
- Authenticode: valid, signed by The Khronos Group Inc.
- Unpacked with 7-Zip: `7z x -tnsis KTX-Software-4.4.2-Windows-x64.exe bin\*` into `tools/ktx/4.4.2/`
  (the installer is never run; no system change).

Transcoder worker: three's KTX2Loader normally starts its workers from a Blob, which inherits the
page's Content Security Policy; the transcoder's emscripten bindings build functions from strings,
which the Electron shell's page policy forbids. So the Vite plugin writes the worker as a real file,
`basis/basis_worker.js` (three's KTX2Loader worker body plus basis_transcoder.js, assembled as
KTX2Loader does), `src/render/textures/workerKtx2Loader.ts` starts the workers from it, and
`electron/appProtocol.cjs` serves that one exact URL with its own policy
(`default-src 'none'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'`). The page and every other
response keep the strict policy. At start-up an embedded 8 x 8 KTX2 is transcoded as a probe; if it
fails (blocked worker, a three upgrade that changed KTX2Loader's internals), every texture loads as
its image. `tests/basisWorker.test.ts` pins those internals.

The run-time transcoder is three's own (`node_modules/three/examples/jsm/libs/basis/`), built into
`basis/` by the plugin in `vite.config.ts`. Nothing is downloaded for it.

## Running

    python assets-src/textures/make_ktx2.py            # only changed files are re-encoded
    python assets-src/textures/make_ktx2.py --force    # everything
    python assets-src/textures/make_ktx2.py --only units/

Re-run after any shipped texture changes. The inputs are the shipped images themselves, so a
compressed copy shows what the game showed before; the image sources stay where each pipeline
keeps them (`assets-src/<group>/`).

## Settings (`ktx2_table.json`)

- Albedo (sRGB), masks and normals (linear): ETC1S / BasisLZ, quality 255, effort 4 (20 MB for
  all 112 files). UASTC (quality 2, RDO lambda 1.0, Zstandard 20; the `uastc` codec in the table)
  showed no visible gain for the normals in the paired stills at 3.4 and 18 px/m and made the
  copies 41.7 MB, so it is kept in the table but unused; set a kind's codec to `uastc` to switch.
- Mips: box filter (as the GPU's own mipmap generation), wrap for tiling maps, clamp for atlases.
- Effect atlases are stored flipped (the image path uploads them flipped) and treated as linear data.
- The ground stacks become 9-layer array textures (`ground/photo/`; the procedural fallback set keeps its images).

Note: three r169 transcodes both ETC1S and UASTC to BC7 on desktop, so the codec choice changes
file size and quality, not video memory.
