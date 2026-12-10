"""
Vegetation texture painter (5.0 vegetation, stage 1): numpy rasteriser for leaves, needles, stems
and bark, drawn at 2x and box-filtered down. Pure numpy (no bpy), so it also runs outside Blender.

Conventions: colours are sRGB 0..1 (the atlas is stored as painted); row 0 of every array is the
BOTTOM of the image (Blender's pixel order, and the order vegkit.save_rgba writes); tangent-space
normals with x along +u (right) and y along +v (up). Every painter takes a numpy Generator, so
the output is reproducible from the seed in make_vegetation.py.
"""
import math

import numpy as np


class Canvas:
    """Supersampled RGBA + tangent normal + per-leaf variation channel."""

    def __init__(self, w, h, ss=2, background=None):
        self.ss = ss
        self.W, self.H = w * ss, h * ss
        self.rgb = np.zeros((self.H, self.W, 3), np.float32)
        self.a = np.zeros((self.H, self.W), np.float32)
        self.n = np.zeros((self.H, self.W, 3), np.float32)
        self.n[..., 2] = 1
        self.var = np.zeros((self.H, self.W), np.float32)
        if background is not None:
            self.rgb[:] = background
            self.a[:] = 1

    # ------------------------------------------------------------ compositing
    def _over(self, y0, y1, x0, x1, cov, rgb, n, var):
        """Composite a coverage patch (H, W) over the canvas window [y0:y1, x0:x1]."""
        a = self.a[y0:y1, x0:x1]
        c = cov[..., None]
        self.rgb[y0:y1, x0:x1] = rgb * c + self.rgb[y0:y1, x0:x1] * (1 - c)
        self.n[y0:y1, x0:x1] = n * c + self.n[y0:y1, x0:x1] * (1 - c)
        if np.ndim(var) == 0:
            self.var[y0:y1, x0:x1] = var * cov + self.var[y0:y1, x0:x1] * (1 - cov)
        else:
            self.var[y0:y1, x0:x1] = var * cov + self.var[y0:y1, x0:x1] * (1 - cov)
        self.a[y0:y1, x0:x1] = cov + a * (1 - cov)

    def _window(self, cx, cy, r, wrap=False):
        s = self.ss
        x0, x1 = int(math.floor((cx - r) * s)), int(math.ceil((cx + r) * s)) + 1
        y0, y1 = int(math.floor((cy - r) * s)), int(math.ceil((cy + r) * s)) + 1
        if not wrap:
            x0, y0 = max(0, x0), max(0, y0)
            x1, y1 = min(self.W, x1), min(self.H, y1)
        return x0, x1, y0, y1

    # ------------------------------------------------------------ primitives
    def leaf(self, cx, cy, ang, length, width, color, shape='ovate', var=0.5, tilt=(0.0, 0.0), vein=0.25, lobes=0):
        """One leaf: base at (cx, cy) (output pixels), pointing along `ang` (rad, 0 = +x)."""
        r = length * 1.05
        x0, x1, y0, y1 = self._window(cx + math.cos(ang) * length * 0.5, cy + math.sin(ang) * length * 0.5, r * 0.6 + width)
        if x1 <= x0 or y1 <= y0:
            return
        s = self.ss
        ys, xs = np.mgrid[y0:y1, x0:x1].astype(np.float32)
        px, py = (xs + 0.5) / s - cx, (ys + 0.5) / s - cy
        ca, sa = math.cos(ang), math.sin(ang)
        u = (px * ca + py * sa) / length            # 0 at the base, 1 at the tip
        v = (-px * sa + py * ca) / (width * 0.5)    # -1..1 across
        prof = _profile(u, shape, lobes)
        edge = (prof - np.abs(v)) * width * 0.5 * s  # signed distance in supersampled px
        cov = np.clip(edge + 0.5, 0, 1) * (u > -0.02) * (u < 1.02)
        if not cov.any():
            return
        base = np.asarray(color, np.float32)
        shade = 0.82 + 0.3 * np.clip(u, 0, 1) - 0.12 * np.abs(v)
        mid = np.exp(-(v * width * 0.5 * s / 1.2) ** 2) * (u < 0.95)
        veins = 0.5 + 0.5 * np.cos((u * 7 + np.abs(v) * 2.2) * math.pi)
        lum = shade * (1 - vein * 0.35 * mid) * (1 - 0.06 * veins * (np.abs(v) < 0.85))
        rgb = base[None, None, :] * lum[..., None]
        rgb = rgb + mid[..., None] * np.array([0.04, 0.05, 0.02], np.float32) * vein
        # Tilted leaf plane plus a fold along the midrib (the two halves face slightly apart).
        fold = np.sign(v) * 0.45 * np.clip(1 - np.abs(v) * 0.4, 0, 1)
        nx = tilt[0] + fold * -sa
        ny = tilt[1] + fold * ca
        nz = np.ones_like(nx)
        inv = 1 / np.sqrt(nx * nx + ny * ny + nz * nz)
        n = np.stack([nx * inv, ny * inv, nz * inv], -1).astype(np.float32)
        self._over(y0, y1, x0, x1, cov, rgb, n, var)

    def stroke(self, pts, w0, w1, color, var=0.5, normal_round=True):
        """Thick tapered polyline (stem, twig, rachis); pts in output pixels."""
        pts = np.asarray(pts, np.float32)
        total = np.r_[0, np.cumsum(np.linalg.norm(np.diff(pts, axis=0), axis=1))]
        L = max(total[-1], 1e-6)
        for k in range(len(pts) - 1):
            a, b = pts[k], pts[k + 1]
            wa = w0 + (w1 - w0) * total[k] / L
            wb = w0 + (w1 - w0) * total[k + 1] / L
            self._segment(a, b, wa, wb, color, var, normal_round)

    def _segment(self, a, b, wa, wb, color, var, normal_round):
        r = max(wa, wb)
        cx, cy = (a + b) / 2
        x0, x1, y0, y1 = self._window(cx, cy, float(np.linalg.norm(b - a)) / 2 + r + 1)
        if x1 <= x0 or y1 <= y0:
            return
        s = self.ss
        ys, xs = np.mgrid[y0:y1, x0:x1].astype(np.float32)
        px, py = (xs + 0.5) / s, (ys + 0.5) / s
        d = b - a
        l2 = float(d @ d) or 1e-6
        t = np.clip(((px - a[0]) * d[0] + (py - a[1]) * d[1]) / l2, 0, 1)
        qx, qy = a[0] + d[0] * t - px, a[1] + d[1] * t - py
        dist = np.sqrt(qx * qx + qy * qy)
        half = (wa + (wb - wa) * t) * 0.5
        cov = np.clip((half - dist) * s + 0.5, 0, 1)
        if not cov.any():
            return
        across = np.clip((qx * -d[1] + qy * d[0]) / (math.sqrt(l2) * np.maximum(half, 1e-3)), -1, 1)
        lum = 0.75 + 0.35 * (1 - across * across) - 0.15 * across
        rgb = np.asarray(color, np.float32)[None, None, :] * lum[..., None]
        if normal_round:
            ln = math.sqrt(l2)
            nx, ny = -across * d[1] / ln * 0.8, across * d[0] / ln * 0.8
        else:
            nx, ny = np.zeros_like(across), np.zeros_like(across)
        nz = np.sqrt(np.clip(1 - nx * nx - ny * ny, 0.05, 1))
        n = np.stack([nx * np.ones_like(across), ny * np.ones_like(across), nz], -1).astype(np.float32)
        self._over(y0, y1, x0, x1, cov, rgb, n, var)

    def needles(self, starts, ends, color_a, color_b, width, rng, var=None):
        """Many thin needles at once, as dot splats (sum-coverage, then clipped)."""
        starts, ends = np.asarray(starts, np.float32), np.asarray(ends, np.float32)
        m = len(starts)
        steps = 7
        t = np.linspace(0, 1, steps, dtype=np.float32)
        P = starts[:, None, :] + (ends - starts)[:, None, :] * t[None, :, None]
        s = self.ss
        col = np.asarray(color_a, np.float32)[None] + (np.asarray(color_b, np.float32) - np.asarray(color_a, np.float32))[None] * rng.random((m, 1), dtype=np.float32)
        tip = 0.75 + 0.35 * t
        d = ends - starts
        dl = np.linalg.norm(d, axis=1, keepdims=True) + 1e-6
        nrm = np.concatenate([-d[:, 1:2] / dl * 0.0, d[:, 0:1] / dl * 0.0, np.ones((m, 1), np.float32)], 1)
        tiltn = rng.normal(0, 0.45, (m, 2)).astype(np.float32)
        rad = max(1, int(round(width * s * 0.5)))
        for oy in range(-rad, rad + 1):
            for ox in range(-rad, rad + 1):
                if ox * ox + oy * oy > rad * rad + 0.5:
                    continue
                xi = np.floor(P[..., 0] * s).astype(np.int64) + ox
                yi = np.floor(P[..., 1] * s).astype(np.int64) + oy
                ok = (xi >= 0) & (xi < self.W) & (yi >= 0) & (yi < self.H)
                xi, yi = xi[ok], yi[ok]
                c = (col[:, None, :] * tip[None, :, None])[ok]
                nn = np.broadcast_to(np.concatenate([tiltn, np.ones((m, 1), np.float32)], 1)[:, None, :], (m, steps, 3))[ok]
                self.rgb[yi, xi] = c
                n = nn / np.linalg.norm(nn, axis=1, keepdims=True)
                self.n[yi, xi] = n
                self.a[yi, xi] = 1
                if var is not None:
                    self.var[yi, xi] = np.broadcast_to(np.asarray(var, np.float32)[:, None], (m, steps))[ok]
        del nrm

    # ------------------------------------------------------------ output
    def result(self):
        """Box-filtered to output size: rgb premultiplied-then-divided (no dark fringes), a, n, var."""
        s = self.ss
        h, w = self.H // s, self.W // s

        def down(x):
            return x.reshape(h, s, w, s, *x.shape[2:]).mean(axis=(1, 3))

        a = down(self.a)
        rgb = down(self.rgb * self.a[..., None]) / np.maximum(a[..., None], 1e-4)
        n = down(self.n * self.a[..., None])
        n = n + (1 - a[..., None]) * np.array([0, 0, 1], np.float32)
        n = n / np.linalg.norm(n, axis=-1, keepdims=True)
        var = down(self.var * self.a) / np.maximum(a, 1e-4)
        return rgb.astype(np.float32), a.astype(np.float32), n.astype(np.float32), var.astype(np.float32)


def _profile(u, shape, lobes):
    """Half-width (0..1) along a leaf, u = 0 base .. 1 tip."""
    uc = np.clip(u, 0, 1)
    if shape == 'ovate':
        p = np.sin(np.pi * np.clip(uc, 0, 1) ** 0.75) * (1 - 0.25 * uc)
    elif shape == 'round':
        p = np.sqrt(np.clip(1 - (2 * uc - 1) ** 2, 0, 1))
    elif shape == 'lance':
        p = np.clip(np.sin(np.pi * uc ** 0.9), 0, 1) ** 1.4
    elif shape == 'triangle':
        p = np.clip(1.15 * (1 - uc) * np.minimum(1, uc * 6), 0, 1)
    else:
        p = np.sin(np.pi * uc)
    if lobes:
        p = p * (0.72 + 0.28 * np.abs(np.cos(uc * lobes * np.pi)))
    return p * (u >= 0) * (u <= 1)


# ---------------------------------------------------------------- helpers
def hsv_jitter(rgb, rng, dh=0.03, ds=0.12, dv=0.15):
    """Small random hue / saturation / value change of an sRGB triple."""
    import colorsys
    h, s, v = colorsys.rgb_to_hsv(*rgb)
    h = (h + rng.uniform(-dh, dh)) % 1
    s = min(1, max(0, s * (1 + rng.uniform(-ds, ds))))
    v = min(1, max(0, v * (1 + rng.uniform(-dv, dv))))
    return colorsys.hsv_to_rgb(h, s, v)


def fbm(h, w, rng, octaves=5, sx=4.0, sy=4.0, wrap=True):
    """Tileable value-noise fBm (0..1) of shape (h, w); sx, sy = base cells across."""
    out = np.zeros((h, w), np.float32)
    amp, tot = 1.0, 0.0
    for o in range(octaves):
        cx, cy = max(1, int(round(sx * 2 ** o))), max(1, int(round(sy * 2 ** o)))
        grid = rng.random((cy + 1, cx + 1)).astype(np.float32)
        if wrap:
            grid[-1, :] = grid[0, :]
            grid[:, -1] = grid[:, 0]
        ys = np.linspace(0, cy, h, endpoint=False, dtype=np.float32)
        xs = np.linspace(0, cx, w, endpoint=False, dtype=np.float32)
        y0, x0 = np.floor(ys).astype(int), np.floor(xs).astype(int)
        fy, fx = ys - y0, xs - x0
        fy, fx = fy * fy * (3 - 2 * fy), fx * fx * (3 - 2 * fx)
        g00 = grid[y0][:, x0]
        g01 = grid[y0][:, x0 + 1]
        g10 = grid[y0 + 1][:, x0]
        g11 = grid[y0 + 1][:, x0 + 1]
        top = g00 + (g01 - g00) * fx[None, :]
        bot = g10 + (g11 - g10) * fx[None, :]
        out += amp * (top + (bot - top) * fy[:, None])
        tot += amp
        amp *= 0.5
    return out / tot


def height_to_normal(hgt, strength, wrap=True):
    """Tangent normal from a height field (x right, y up = row index up)."""
    if wrap:
        dx = (np.roll(hgt, -1, 1) - np.roll(hgt, 1, 1)) * 0.5
        dy = (np.roll(hgt, -1, 0) - np.roll(hgt, 1, 0)) * 0.5
    else:
        dy, dx = np.gradient(hgt)
    n = np.stack([-dx * strength, -dy * strength, np.ones_like(hgt)], -1)
    return (n / np.linalg.norm(n, axis=-1, keepdims=True)).astype(np.float32)


def pad_colour(rgb, a, iters=10):
    """Fill transparent texels with the colour of the nearest leaves (push-pull), so mipmaps and
    bilinear taps at cut-out edges blend toward leaf colour instead of black."""
    h, w = a.shape
    levels = [(rgb * a[..., None], a.copy())]
    while min(levels[-1][1].shape) > 4 and len(levels) < iters:
        c, wt = levels[-1]
        hh, ww = c.shape[0] // 2, c.shape[1] // 2
        c2 = c[:hh * 2, :ww * 2].reshape(hh, 2, ww, 2, 3).sum(axis=(1, 3))
        w2 = wt[:hh * 2, :ww * 2].reshape(hh, 2, ww, 2).sum(axis=(1, 3))
        levels.append((c2, w2))
    fill = levels[-1][0] / np.maximum(levels[-1][1][..., None], 1e-6)
    for c, wt in reversed(levels[:-1]):
        up = np.repeat(np.repeat(fill, 2, 0), 2, 1)
        up = np.pad(up, ((0, c.shape[0] - up.shape[0]), (0, c.shape[1] - up.shape[1]), (0, 0)), mode='edge')
        own = c / np.maximum(wt[..., None], 1e-6)
        k = np.clip(wt, 0, 1)[..., None]
        fill = own * k + up * (1 - k)
    return np.where(a[..., None] > 0.999, rgb, fill).astype(np.float32)
