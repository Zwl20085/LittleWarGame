"""
5.0 "Scorched Ground": tiling ground material set, generated procedurally (self-made, no
downloads, CC0 by authorship). Every map tiles seamlessly: noise is synthesised in the
frequency domain or on wrapped lattices, splats wrap around the edges.

Run inside Blender 5.x (uses its bundled numpy and image writer):
    blender -b --python assets-src/ground/make_ground_textures.py -- [outDir] [size]
or from the Blender MCP:  exec(open(path).read())  with GROUND_OUT / GROUND_SIZE set in globals.

Output (outDir, default public/assets/ground):
    ground_albedo.webp   layers stacked vertically (size x size*L), sRGB albedo
    ground_normal.webp   same stacking: R,G = world normal x,z (0.5 + 0.5 n), B = height 0..1
    ground_meta.json     per layer: name, tile size (m), mean linear albedo, height amplitude (m)

Image row 0 of each layer is world z = 0 of the tile (no flip): the game uploads the decoded
rows straight into a 2D array texture, u along +x, v along +z.
"""
import json
import math
import os
import sys

import numpy as np

try:
    import bpy  # noqa: F401
except ImportError:  # pragma: no cover - the script needs Blender's image writer
    bpy = None

# ---------------------------------------------------------------------------- helpers


def rng(seed):
    return np.random.default_rng(seed)


def freq_grid(n):
    f = np.fft.fftfreq(n) * n
    fx, fz = np.meshgrid(f, f)
    return np.sqrt(fx * fx + fz * fz)


def spectral(n, seed, beta=2.0, kmin=1.0, kmax=None):
    """Periodic 1/f^beta noise, normalised to 0..1, energy only between kmin and kmax cycles."""
    k = freq_grid(n)
    r = rng(seed)
    phase = np.exp(2j * np.pi * r.random((n, n)))
    amp = np.where(k > 0, np.power(np.maximum(k, 1e-6), -beta / 2.0), 0.0)
    amp = np.where(k < kmin, 0.0, amp)
    if kmax is not None:
        amp = amp * np.clip((kmax * 1.3 - k) / (kmax * 0.3), 0.0, 1.0)
    v = np.real(np.fft.ifft2(amp * phase * r.standard_normal((n, n))))
    return norm01(v)


def norm01(v):
    lo, hi = np.percentile(v, 0.5), np.percentile(v, 99.5)
    return np.clip((v - lo) / max(1e-9, hi - lo), 0.0, 1.0)


def blur(v, sigma_px):
    """Periodic gaussian blur (FFT)."""
    if sigma_px <= 0:
        return v
    n = v.shape[0]
    f = np.fft.fftfreq(n)
    fx, fz = np.meshgrid(f, f)
    g = np.exp(-2.0 * (np.pi * sigma_px) ** 2 * (fx * fx + fz * fz))
    return np.real(np.fft.ifft2(np.fft.fft2(v) * g))


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def voronoi(n, cells, seed):
    """Periodic jittered-grid Voronoi: (F1, F2) in cell units and the nearest cell's random id."""
    r = rng(seed)
    jit = r.random((cells, cells, 2))
    ids = r.random((cells, cells))
    coord = (np.arange(n) + 0.5) / n * cells
    px, pz = np.meshgrid(coord, coord)
    cx = np.floor(px).astype(int)
    cz = np.floor(pz).astype(int)
    f1 = np.full((n, n), 9.0)
    f2 = np.full((n, n), 9.0)
    idn = np.zeros((n, n))
    for dz in (-1, 0, 1):
        for dx in (-1, 0, 1):
            gx = cx + dx
            gz = cz + dz
            wx = gx % cells
            wz = gz % cells
            sx = gx + jit[wz, wx, 0]
            sz = gz + jit[wz, wx, 1]
            d = np.hypot(px - sx, pz - sz)
            closer = d < f1
            f2 = np.where(closer, f1, np.minimum(f2, d))
            idn = np.where(closer, ids[wz, wx], idn)
            f1 = np.where(closer, d, f1)
    return f1, f2, idn


class Splat:
    """Accumulates wrapped stroke samples: coverage weight and weighted colour / height."""

    def __init__(self, n):
        self.n = n
        self.w = np.zeros(n * n)
        self.col = np.zeros((3, n * n))
        self.h = np.zeros(n * n)

    def strokes(self, x0, z0, ang, length, width_px, cols, heights, samples=10):
        n = self.n
        t = np.linspace(-0.5, 1.0, samples)[None, :]
        # Thick strokes: a few offset rows across the width.
        offs = np.linspace(-0.5, 0.5, max(1, int(round(width_px))))
        for o in offs:
            xs = x0[:, None] + np.cos(ang)[:, None] * length[:, None] * t - np.sin(ang)[:, None] * o
            zs = z0[:, None] + np.sin(ang)[:, None] * length[:, None] * t + np.cos(ang)[:, None] * o
            taper = (1.0 - np.clip(t, 0, 1)) * 0.7 + 0.3
            idx = (np.floor(zs).astype(int) % n) * n + (np.floor(xs).astype(int) % n)
            w = np.broadcast_to(taper, idx.shape).ravel()
            idx = idx.ravel()
            self.w += np.bincount(idx, weights=w, minlength=n * n)
            hh = (heights[:, None] * (0.4 + 0.6 * np.clip(t, 0, 1))).ravel() if heights is not None else w
            self.h += np.bincount(idx, weights=hh * w, minlength=n * n)
            for c in range(3):
                cc = np.repeat(cols[:, c], t.shape[1])
                self.col[c] += np.bincount(idx, weights=cc * w, minlength=n * n)

    def blobs(self, x0, z0, rx, rz, ang, cols, heights):
        """Filled ellipses (leaves, pebbles) drawn as dense stroke bundles."""
        n_lines = 6
        for k in range(n_lines):
            f = (k + 0.5) / n_lines * 2.0 - 1.0
            half = np.sqrt(np.maximum(0.0, 1.0 - f * f))
            ox = -np.sin(ang) * f * rz
            oz = np.cos(ang) * f * rz
            self.strokes(x0 + ox - np.cos(ang) * rx * half * 0.5, z0 + oz - np.sin(ang) * rx * half * 0.5, ang, 2.0 * rx * half, 1, cols, heights * (0.6 + 0.4 * half), samples=8)

    def result(self, n):
        w = self.w.reshape(n, n)
        col = (self.col / np.maximum(self.w, 1e-6)).reshape(3, n, n)
        h = (self.h / np.maximum(self.w, 1e-6)).reshape(n, n)
        return w, col, h


def lerp(a, b, t):
    return a + (b - a) * t


def palette(r, count, cols, jitter=0.06):
    """Random colours drawn from a small palette with brightness jitter (n x 3)."""
    cols = np.array(cols, dtype=float)
    pick = cols[r.integers(0, len(cols), count)]
    j = 1.0 + (r.random((count, 1)) - 0.5) * 2 * jitter
    return np.clip(pick * j, 0, 1)


def stack_col(*chans):
    return np.stack(chans, axis=0)


def tint(base, n):
    return np.broadcast_to(np.array(base, dtype=float)[:, None, None], (3, n, n)).copy()


# ---------------------------------------------------------------------------- layers
# Each layer returns (albedo sRGB 3xNxN in 0..1, height NxN in 0..1). Pixel size = tile / N.


def layer_grass(n, tile, seed):
    r = rng(seed)
    px = n / tile  # pixels per metre
    clump = spectral(n, seed + 1, beta=2.6, kmin=2)
    patch = spectral(n, seed + 2, beta=3.0, kmin=1)
    soil = tint((0.30, 0.25, 0.17), n) * (0.8 + 0.4 * spectral(n, seed + 3, 2.0)[None])
    s = Splat(n)
    count = int(n * n * 0.22)
    x0 = r.random(count) * n
    z0 = r.random(count) * n
    # Density follows tufts: reject blades in sparse places.
    keep = r.random(count) < 0.25 + 0.75 * clump[z0.astype(int) % n, x0.astype(int) % n]
    x0, z0 = x0[keep], z0[keep]
    m = len(x0)
    ang = r.random(m) * 2 * np.pi
    length = (0.03 + 0.07 * r.random(m) ** 1.5) * px
    greens = [(0.33, 0.40, 0.16), (0.40, 0.46, 0.19), (0.46, 0.49, 0.22), (0.30, 0.36, 0.15), (0.55, 0.53, 0.28), (0.62, 0.56, 0.33)]
    cols = palette(r, m, greens, 0.12)
    dry = patch[z0.astype(int) % n, x0.astype(int) % n]
    cols = cols * (1 - 0.35 * dry[:, None]) + np.array([0.66, 0.58, 0.36]) * 0.35 * dry[:, None]
    s.strokes(x0, z0, ang, length, 1.6, cols, 0.5 + 0.5 * r.random(m))
    w, col, hb = s.result(n)
    cover = 1.0 - np.exp(-w * 0.9)
    alb = soil * (1 - cover[None]) + col * cover[None]
    height = 0.55 * cover * (0.5 + 0.5 * hb) + 0.35 * clump + 0.1 * spectral(n, seed + 4, 1.5)
    shade = 0.72 + 0.28 * norm01(blur(height, 1.2))
    return np.clip(alb * shade[None], 0, 1), norm01(height)


def layer_stubble(n, tile, seed):
    r = rng(seed)
    px = n / tile
    rows = 24
    zc = (np.arange(n) + 0.5) / n * rows
    wob = spectral(n, seed + 1, beta=3.0, kmin=1)
    _, Z = np.meshgrid(np.arange(n), zc)
    rowd = np.abs(((Z + (wob - 0.5) * 0.35) % 1.0) - 0.5)
    soil_h = 0.4 + 0.05 * smooth(0.5, 0.15, rowd) + 0.3 * spectral(n, seed + 2, 2.2)
    soil = tint((0.52, 0.45, 0.32), n) * (0.85 + 0.3 * spectral(n, seed + 3, 2.0)[None])
    s = Splat(n)
    # Stubs: short stalks standing in the rows, seen nearly end-on.
    count = int(n * n * 0.05)
    x0 = r.random(count) * n
    row = r.integers(0, rows, count)
    z0 = (row + 0.5 + r.normal(0, 0.22, count)) / rows * n
    ang = r.random(count) * 2 * np.pi
    length = (0.012 + 0.02 * r.random(count)) * px
    cols = palette(r, count, [(0.78, 0.68, 0.42), (0.70, 0.60, 0.36), (0.84, 0.75, 0.50)], 0.08)
    s.strokes(x0, z0, ang, length, 1.5, cols, 0.8 + 0.2 * r.random(count), samples=4)
    # Straw litter between the rows, lying mostly along them (hides most of the soil).
    count = int(n * n * 0.06)
    x0 = r.random(count) * n
    z0 = r.random(count) * n
    ang = r.normal(0, 0.5, count)
    length = (0.05 + 0.12 * r.random(count)) * px
    cols = palette(r, count, [(0.80, 0.71, 0.47), (0.66, 0.57, 0.36)], 0.1)
    s.strokes(x0, z0, ang, length, 1, cols, 0.4 + 0.2 * r.random(count))
    w, col, hb = s.result(n)
    cover = 1.0 - np.exp(-w * 0.8)
    alb = soil * (1 - cover[None]) + col * cover[None]
    height = soil_h * 0.6 + cover * hb * 0.5
    shade = 0.75 + 0.25 * norm01(blur(height, 1.5))
    return np.clip(alb * shade[None], 0, 1), norm01(height)


def layer_plough(n, tile, seed):
    rows = 24  # furrow spacing tile/rows = 0.33 m
    zc = (np.arange(n) + 0.5) / n * rows
    X, Z = np.meshgrid(np.arange(n), zc)
    wob = spectral(n, seed + 1, beta=3.2, kmin=1)
    ph = (Z + (wob - 0.5) * 0.5) % 1.0
    ridge = np.sin(ph * np.pi) ** 1.5  # rounded ridges, sharp troughs
    f1, f2, idn = voronoi(n, 110, seed + 2)
    clods = smooth(0.9, 0.1, f1) * (0.5 + 0.5 * idn)
    f1b, _, idb = voronoi(n, 260, seed + 3)
    crumbs = smooth(0.8, 0.0, f1b) * idb
    height = 0.62 * ridge + 0.25 * clods * (0.4 + 0.6 * ridge) + 0.1 * crumbs + 0.08 * spectral(n, seed + 4, 2.0)
    height = norm01(height)
    moist = 1.0 - ridge  # troughs stay damp and dark
    base = lerp(np.array((0.47, 0.37, 0.26))[:, None, None], np.array((0.27, 0.20, 0.14))[:, None, None], moist[None] * 0.8)
    var = 0.85 + 0.3 * spectral(n, seed + 5, 2.4)[None]
    top = 0.88 + 0.22 * smooth(0.55, 0.95, height)[None]  # dry clod tops catch the light
    edge = 1.0 - 0.25 * smooth(0.04, 0.0, f2 - f1)[None]
    return np.clip(base * var * top * edge, 0, 1), height


def layer_road(n, tile, seed):
    f1, f2, idn = voronoi(n, 70, seed + 1)
    sparse = idn > 0.82
    pebble = np.where(sparse, smooth(0.42, 0.18, f1), 0.0)
    f1b, _, idb = voronoi(n, 300, seed + 2)
    grit = smooth(0.5, 0.0, f1b) * (idb > 0.5)
    pack = spectral(n, seed + 3, beta=2.2)
    height = 0.55 * pebble + 0.12 * grit + 0.3 * pack
    base = tint((0.60, 0.52, 0.39), n) * (0.88 + 0.22 * spectral(n, seed + 4, 2.6)[None])
    stone_col = np.array((0.62, 0.59, 0.54))[:, None, None] * (0.75 + 0.5 * ((idn * 7.3) % 1.0))[None]
    alb = base * (1 - pebble[None]) + stone_col * pebble[None]
    alb = alb * (1 - 0.18 * grit[None] * (idb[None] - 0.5))
    shade = 0.8 + 0.2 * norm01(blur(height, 1.0))
    return np.clip(alb * shade[None], 0, 1), norm01(height)


def layer_forest(n, tile, seed):
    r = rng(seed)
    px = n / tile
    humus = tint((0.24, 0.19, 0.13), n) * (0.8 + 0.4 * spectral(n, seed + 1, 2.0)[None])
    moss = smooth(0.6, 0.8, spectral(n, seed + 2, beta=2.8, kmin=2))
    s = Splat(n)
    count = int(n * n * 0.012)
    x0 = r.random(count) * n
    z0 = r.random(count) * n
    rx = (0.025 + 0.03 * r.random(count)) * px
    rz = rx * (0.45 + 0.25 * r.random(count))
    ang = r.random(count) * 2 * np.pi
    leaves = [(0.52, 0.36, 0.18), (0.45, 0.31, 0.16), (0.60, 0.45, 0.22), (0.38, 0.30, 0.18), (0.42, 0.40, 0.22), (0.30, 0.22, 0.13)]
    s.blobs(x0, z0, rx, rz, ang, palette(r, count, leaves, 0.12), 0.5 + 0.5 * r.random(count))
    # Needles and twigs.
    count = int(n * n * 0.01)
    x0 = r.random(count) * n
    z0 = r.random(count) * n
    s.strokes(x0, z0, r.random(count) * 6.28, (0.03 + 0.05 * r.random(count)) * px, 1, palette(r, count, [(0.40, 0.30, 0.18), (0.30, 0.24, 0.15)], 0.1), 0.3 + 0.2 * r.random(count))
    count = int(n * n * 0.0004)
    x0 = r.random(count) * n
    z0 = r.random(count) * n
    s.strokes(x0, z0, r.random(count) * 6.28, (0.15 + 0.35 * r.random(count)) * px, 2, palette(r, count, [(0.26, 0.20, 0.14), (0.34, 0.28, 0.20)], 0.1), 0.9 + 0.1 * r.random(count), samples=40)
    w, col, hb = s.result(n)
    cover = 1.0 - np.exp(-w * 0.7)
    alb = humus * (1 - cover[None]) + col * cover[None]
    moss_col = tint((0.30, 0.36, 0.15), n) * (0.8 + 0.4 * spectral(n, seed + 3, 1.6)[None])
    alb = alb * (1 - moss[None] * 0.8) + moss_col * moss[None] * 0.8
    height = cover * (0.4 + 0.6 * hb) * 0.7 + moss * 0.2 + 0.2 * spectral(n, seed + 4, 2.4)
    shade = 0.72 + 0.28 * norm01(blur(height, 1.2))
    return np.clip(alb * shade[None], 0, 1), norm01(height)


def layer_gravel(n, tile, seed):
    f1, f2, idn = voronoi(n, 120, seed + 1)
    stone = smooth(0.48, 0.12, f1) * (idn > 0.25)
    f1b, _, idb = voronoi(n, 40, seed + 2)
    big = smooth(0.35, 0.1, f1b) * (idb > 0.9)
    earth = tint((0.50, 0.44, 0.34), n) * (0.85 + 0.3 * spectral(n, seed + 3, 2.2)[None])
    hue = (idn * 13.1) % 1.0
    stone_col = lerp(np.array((0.46, 0.45, 0.43))[:, None, None], np.array((0.68, 0.62, 0.52))[:, None, None], hue[None])
    cover = np.maximum(stone, big)
    alb = earth * (1 - cover[None]) + stone_col * cover[None] * (0.85 + 0.3 * smooth(0.0, 0.4, 0.45 - f1)[None])
    height = 0.6 * stone + 0.8 * big + 0.15 * spectral(n, seed + 4, 2.0)
    shade = 0.75 + 0.25 * norm01(blur(height, 0.8))
    return np.clip(alb * shade[None], 0, 1), norm01(height)


def layer_mud(n, tile, seed):
    r = rng(seed)
    px = n / tile
    low = spectral(n, seed + 1, beta=2.8, kmin=1)
    wet = smooth(0.55, 0.25, low)
    f1, _, idn = voronoi(n, 90, seed + 2)
    pebble = smooth(0.3, 0.1, f1) * (idn > 0.8)
    base = lerp(np.array((0.40, 0.33, 0.24))[:, None, None], np.array((0.20, 0.17, 0.12))[:, None, None], wet[None])
    base = base * (0.9 + 0.2 * spectral(n, seed + 3, 2.4)[None])
    s = Splat(n)
    count = int(n * n * 0.02)
    x0 = r.random(count) * n
    z0 = r.random(count) * n
    keep = low[z0.astype(int) % n, x0.astype(int) % n] > 0.6
    x0, z0 = x0[keep], z0[keep]
    m = len(x0)
    s.strokes(x0, z0, r.random(m) * 6.28, (0.03 + 0.05 * r.random(m)) * px, 1, palette(r, m, [(0.40, 0.42, 0.20), (0.52, 0.50, 0.28)], 0.1), np.ones(m))
    w, col, _ = s.result(n)
    cover = 1.0 - np.exp(-w * 0.8)
    stone = np.array((0.50, 0.48, 0.44))[:, None, None] * (0.8 + 0.4 * idn[None])
    alb = base * (1 - pebble[None]) + stone * pebble[None]
    alb = alb * (1 - cover[None]) + col * cover[None]
    height = 0.6 * low + 0.3 * pebble + 0.2 * cover
    return np.clip(alb, 0, 1), norm01(height)


def layer_rock(n, tile, seed):
    ridged = 1.0 - np.abs(spectral(n, seed + 1, beta=2.2) * 2 - 1)
    f1, f2, idn = voronoi(n, 6, seed + 2)
    crack = smooth(0.05, 0.0, f2 - f1) * smooth(0.3, 0.6, spectral(n, seed + 7, 2.4))
    f1b, f2b, _ = voronoi(n, 20, seed + 3)
    crack2 = smooth(0.03, 0.0, f2b - f1b) * 0.4 * smooth(0.45, 0.7, spectral(n, seed + 8, 2.4))
    plate = 0.6 * spectral(n, seed + 9, beta=2.6) + 0.4 * idn
    height = 0.45 * ridged + 0.25 * plate + 0.2 * spectral(n, seed + 4, 1.8) - 0.35 * crack - 0.15 * crack2
    height = norm01(height)
    base = lerp(np.array((0.42, 0.40, 0.37))[:, None, None], np.array((0.58, 0.55, 0.50))[:, None, None], (0.3 + 0.7 * plate)[None] * 0.8)
    lichen = smooth(0.7, 0.85, spectral(n, seed + 5, beta=2.0, kmin=3))
    base = base * (1 - lichen[None] * 0.5) + np.array((0.55, 0.55, 0.40))[:, None, None] * lichen[None] * 0.5
    alb = base * (0.85 + 0.25 * spectral(n, seed + 6, 2.8)[None]) * (1 - 0.5 * np.maximum(crack, crack2)[None])
    return np.clip(alb, 0, 1), height


def layer_churn(n, tile, seed):
    r = rng(seed)
    px = n / tile
    f1, f2, idn = voronoi(n, 48, seed + 1)
    clod = smooth(0.85, 0.15, f1) * (0.3 + 0.7 * idn)
    f1b, _, idb = voronoi(n, 150, seed + 2)
    crumb = smooth(0.7, 0.05, f1b) * idb
    big = spectral(n, seed + 3, beta=3.0, kmin=1)
    height = 0.45 * clod + 0.2 * crumb + 0.35 * big
    height = norm01(height)
    damp = smooth(0.5, 0.15, height)
    base = lerp(np.array((0.36, 0.28, 0.19))[:, None, None], np.array((0.17, 0.13, 0.09))[:, None, None], damp[None])
    base = base * (0.88 + 0.24 * ((idn * 5.7) % 1.0))[None] * (1 - 0.3 * smooth(0.05, 0.0, f2 - f1)[None])
    s = Splat(n)
    count = int(n * n * 0.004)
    x0 = r.random(count) * n
    z0 = r.random(count) * n
    s.strokes(x0, z0, r.random(count) * 6.28, (0.03 + 0.06 * r.random(count)) * px, 1, palette(r, count, [(0.42, 0.42, 0.22), (0.55, 0.50, 0.30)], 0.1), np.ones(count))
    w, col, _ = s.result(n)
    cover = (1.0 - np.exp(-w * 0.8)) * 0.7
    alb = base * (1 - cover[None]) + col * cover[None]
    return np.clip(alb, 0, 1), height


# name, generator, tile size (m), height amplitude (m)
LAYERS = [
    ("grass", layer_grass, 6.0, 0.05),
    ("stubble", layer_stubble, 6.0, 0.05),
    ("plough", layer_plough, 8.0, 0.12),
    ("road", layer_road, 6.0, 0.03),
    ("forest", layer_forest, 6.0, 0.05),
    ("gravel", layer_gravel, 4.0, 0.03),
    ("mud", layer_mud, 6.0, 0.04),
    ("rock", layer_rock, 10.0, 0.25),
    ("churn", layer_churn, 6.0, 0.12),
]

# ---------------------------------------------------------------------------- output


def srgb_to_linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def normal_map(h01, tile, amp):
    n = h01.shape[0]
    h = h01 * amp
    d = tile / n
    dx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) / (2 * d)
    dz = (np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)) / (2 * d)
    inv = 1.0 / np.sqrt(dx * dx + dz * dz + 1.0)
    return -dx * inv, -dz * inv


def save_stack(path, rgb_layers, n):
    """rgb_layers: list of 3xNxN arrays in 0..1 -> one N x N*L image, layer 0 on top."""
    img = np.concatenate([np.transpose(a, (1, 2, 0)) for a in rgb_layers], axis=0)  # (N*L, N, 3)
    h = img.shape[0]
    rgba = np.ones((h, n, 4), dtype=np.float32)
    rgba[:, :, :3] = img
    name = os.path.basename(path)
    if name in bpy.data.images:
        bpy.data.images.remove(bpy.data.images[name])
    im = bpy.data.images.new(name, width=n, height=h, alpha=False, float_buffer=False)
    im.colorspace_settings.name = "Non-Color"
    im.pixels.foreach_set(np.flipud(rgba).ravel())  # Blender rows run bottom-up
    im.file_format = "WEBP"
    im.filepath_raw = path
    im.save(filepath=path, quality=92)
    bpy.data.images.remove(im)


def build(out_dir, n):
    os.makedirs(out_dir, exist_ok=True)
    albedo, normal, meta = [], [], []
    for k, (name, fn, tile, amp) in enumerate(LAYERS):
        alb, h = fn(n, tile, 1000 + 97 * k)
        nx, nz = normal_map(h, tile, amp)
        albedo.append(alb)
        normal.append(np.stack([0.5 + 0.5 * nx, 0.5 + 0.5 * nz, h], axis=0))
        mean = srgb_to_linear(alb).reshape(3, -1).mean(axis=1)
        meta.append({"name": name, "tile": tile, "amp": amp, "mean": [round(float(v), 4) for v in mean]})
        print(f"layer {k} {name}: mean linear {mean.round(3)}")
    save_stack(os.path.join(out_dir, "ground_albedo.webp"), albedo, n)
    save_stack(os.path.join(out_dir, "ground_normal.webp"), normal, n)
    with open(os.path.join(out_dir, "ground_meta.json"), "w", encoding="utf-8") as f:
        json.dump({"size": n, "layers": meta}, f, indent=1)


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    g = globals()
    out = g.get("GROUND_OUT") or (argv[0] if argv else os.path.join(os.getcwd(), "public", "assets", "ground"))
    size = int(g.get("GROUND_SIZE") or (argv[1] if len(argv) > 1 else 1024))
    build(out, size)


if __name__ == "__main__" or "GROUND_OUT" in globals():
    main()
