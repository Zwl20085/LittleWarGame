"""
Regenerate the scorch decals of LittleWarGame. (The smoke and fire flipbooks: `bake/`, a fluid simulation in Rust.)

Run inside Blender 5.x (it uses mathutils' noise only):
    blender --background --python assets-src/fx/make_scorch.py -- <repo root>
It writes <repo>/public/assets/fx/scorch.png: 1024x1024, 2x2 variants, R soot darkness, G thrown earth, A coverage.
"""
import math
import os
import sys

import bpy
import numpy as np

REPO = sys.argv[sys.argv.index('--') + 1] if '--' in sys.argv else os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(REPO, 'public', 'assets', 'fx')


def log(*a):
    print('[fx]', *a, flush=True)


def save_png(arr, path):
    """arr: H x W x 4 floats 0..1, top row first; written as non-colour data."""
    h, w, _ = arr.shape
    img = bpy.data.images.new(os.path.basename(path), w, h, alpha=True, float_buffer=False)
    img.colorspace_settings.name = 'Non-Color'
    img.pixels.foreach_set(np.ascontiguousarray(arr[::-1]).astype(np.float32).ravel())
    img.filepath_raw = path
    img.file_format = 'PNG'
    img.save()
    bpy.data.images.remove(img)
    log('wrote', path, f'{os.path.getsize(path) / 1048576:.1f} MB')


def fbm2(u, v, seed, octaves=5):
    from mathutils import Vector, noise
    out = np.zeros_like(u)
    flat_u = u.ravel()
    flat_v = v.ravel()
    res = np.empty(flat_u.shape, np.float32)
    for i in range(flat_u.size):
        res[i] = noise.fractal(Vector((flat_u[i], flat_v[i], seed)), 0.55, 2.1, octaves)
    out[:] = res.reshape(u.shape)
    # mathutils fractal noise is roughly zero-centred: normalise to about 0..1.
    return np.clip(0.5 + (out - out.mean()) / (4.0 * max(1e-6, float(out.std()))), 0, 1)


def make_decals():
    size = 1024
    cell = size // 2
    A = np.zeros((size, size, 4), np.float32)
    rng = np.random.default_rng(11)
    n = 256  # compute at 256 and upsample (fbm in Python is slow)
    y, x = np.mgrid[0:n, 0:n].astype(np.float32)
    u = (x + 0.5) / n * 2 - 1
    v = (y + 0.5) / n * 2 - 1
    r = np.hypot(u, v)
    ang = np.arctan2(v, u)
    for k in range(4):
        warp = fbm2(u * 2.5, v * 2.5, k * 3.1, 4) * 0.25
        rough = fbm2(u * 7, v * 7, 10 + k, 5)
        fingers = fbm2(np.cos(ang) * 2.2 + k, np.sin(ang) * 2.2, 20 + k, 3)
        reach = 0.5 + 0.35 * fingers
        rr = r + warp
        # A solid burnt core that breaks up toward ragged, finger-like edges.
        soot = np.clip((reach - rr) / (reach * 0.75), 0, 1) ** 0.6 * np.clip(0.8 + (rough - 0.5) * 0.5, 0, 1)
        ring = np.exp(-((rr - reach * 0.85) / 0.1) ** 2) * np.clip(0.3 + rough, 0, 1)
        flecks = np.zeros_like(r)
        for _ in range(140):
            a0 = rng.uniform(-math.pi, math.pi)
            d0 = rng.uniform(0.3, 0.95)
            fx, fy = math.cos(a0) * d0, math.sin(a0) * d0
            sz = rng.uniform(0.008, 0.03)
            flecks = np.maximum(flecks, np.exp(-(((u - fx) ** 2 + (v - fy) ** 2) / (sz * sz))))
        # Radial streaks of thrown soil fanning out of the crater.
        rays = np.zeros_like(r)
        for _ in range(30):
            a0 = rng.uniform(-math.pi, math.pi)
            width = rng.uniform(0.02, 0.07)
            reach_r = rng.uniform(0.6, 0.98)
            d = np.angle(np.exp(1j * (ang - a0)))
            along = np.clip((rr - 0.25) / 0.2, 0, 1) * np.clip((reach_r - rr) / 0.15, 0, 1)
            rays = np.maximum(rays, np.exp(-(d / width) ** 2) * along * (0.6 + 0.8 * rough))
        earth = np.clip(ring * 0.9 + flecks + rays * 0.85, 0, 1)
        cov = np.clip(np.maximum(soot, earth), 0, 1) * np.clip((1 - r) / 0.08, 0, 1)
        tile = np.dstack([soot, earth, np.zeros_like(r), cov]).astype(np.float32)
        big = np.repeat(np.repeat(tile, cell // n, axis=0), cell // n, axis=1)
        c, rw = k % 2, k // 2
        A[rw * cell:(rw + 1) * cell, c * cell:(c + 1) * cell] = big
        log('decal', k)
    save_png(A, os.path.join(OUT, 'scorch.png'))


if __name__ == '__main__':
    make_decals()
