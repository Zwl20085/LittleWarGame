"""
Vegetation atlas (5.0 vegetation, stage 1): leaf clusters, needle sprays, fern fronds, dense hedge
leaves and bark strips painted with vegpaint.py into one 2048 x 2048 atlas:

  veg_albedo.webp  sRGB RGB + alpha cut-out (bark opaque)
  veg_normal.webp  RG tangent normal (x right, y up), B per-leaf variation 0..1 (season tint,
                   brightness), linear

REGIONS gives each tile's UV rectangle (u0, v0, u1, v1), Blender convention (v up from the bottom
row); vegmesh.py maps cards and tubes into them. Twig clusters grow from the bottom centre of
their tile toward the top; sprays and fronds from the left edge toward the right.
"""
import math
import os

import numpy as np

from vegpaint import Canvas, fbm, height_to_normal, hsv_jitter, pad_colour

ATLAS = 2048
TILE = 512

# 4 x 4 tiles of 512; row 0 is the bottom. Bark strips are 256 wide in the bottom row.
_T = {
    'oak': (0, 3), 'beech': (1, 3), 'birch': (2, 3), 'fruit': (3, 3),
    'spruce': (0, 2), 'fir': (1, 2), 'pine': (2, 2), 'hedge': (3, 2),
    'fern': (0, 1), 'dense': (1, 1), 'hazel': (2, 1), 'pine_top': (3, 1),
}
BARKS = ('bark_oak', 'bark_beech', 'bark_birch', 'bark_spruce', 'bark_pine', 'bark_fruit', 'bark_twig', 'rock')


def _regions():
    r = {}
    for k, (i, j) in _T.items():
        r[k] = (i * TILE / ATLAS, j * TILE / ATLAS, (i + 1) * TILE / ATLAS, (j + 1) * TILE / ATLAS)
    for k, name in enumerate(BARKS):
        r[name] = (k * 256 / ATLAS, 0.0, (k + 1) * 256 / ATLAS, TILE / ATLAS)
    return r


REGIONS = _regions()

# Summer leaf colours (sRGB): deliberately close to the 4.x palette's tree greens.
GREENS = {
    'oak': (0.36, 0.45, 0.20), 'beech': (0.40, 0.49, 0.21), 'birch': (0.48, 0.54, 0.25),
    'fruit': (0.39, 0.49, 0.22), 'hedge': (0.36, 0.45, 0.20), 'hazel': (0.42, 0.50, 0.22),
    'spruce': (0.22, 0.32, 0.23), 'fir': (0.20, 0.30, 0.21), 'pine': (0.31, 0.40, 0.23),
    'fern': (0.42, 0.53, 0.22),
}
TWIG = (0.27, 0.22, 0.17)


# ---------------------------------------------------------------- broadleaf twig clusters
def _branching(rng, start, heading, length, depth, out):
    """Random twig tree inside the tile (output px); collects (points, width) strokes."""
    pts = [np.array(start, np.float32)]
    ang = heading
    seg = length / 5
    for _ in range(5):
        ang += rng.normal(0, 0.12)
        p = pts[-1] + seg * np.array([math.cos(ang), math.sin(ang)], np.float32)
        pts.append(p)
    out.append((pts, 2.2 + depth * 2.2, 0.9 + depth * 0.6))
    if depth > 0:
        for k in range(1, 5):
            if rng.random() < 0.85:
                side = 1 if k % 2 else -1
                _branching(rng, pts[k], ang + side * rng.uniform(0.55, 1.05), length * rng.uniform(0.45, 0.65), depth - 1, out)
    return out


def broadleaf_cluster(kind, rng, size=TILE):
    """A twig with leaves: tip-heavy, irregular outline, holes; base at the bottom centre."""
    spec = {
        'oak': dict(shape='ovate', lobes=4, n=420, L=(36, 58), W=(0.45, 0.6)),
        'beech': dict(shape='ovate', lobes=0, n=460, L=(32, 50), W=(0.55, 0.7)),
        'birch': dict(shape='triangle', lobes=0, n=480, L=(22, 34), W=(0.7, 0.85)),
        'fruit': dict(shape='ovate', lobes=0, n=420, L=(32, 48), W=(0.5, 0.62)),
        'hedge': dict(shape='round', lobes=3, n=650, L=(20, 30), W=(0.75, 0.9)),
        'hazel': dict(shape='ovate', lobes=0, n=420, L=(34, 50), W=(0.8, 0.95)),
    }[kind]
    c = Canvas(size, size)
    strokes = _branching(rng, (size * 0.5, 6), math.pi / 2 + rng.normal(0, 0.08), size * 0.5, 3, [])
    for pts, w0, w1 in strokes:
        c.stroke(pts, w0, w1, TWIG)
    anchors = []
    for pts, w0, _ in strokes:
        for k in range(1, len(pts)):
            # Thin outer twigs carry the leaves (weighted by repetition).
            for _ in range(1 + int(w0 < 4) * 3):
                anchors.append((pts[k], w0, pts[k] - pts[k - 1]))
    green = GREENS[kind]
    for i in range(spec['n']):
        p, w0, d = anchors[rng.integers(len(anchors))]
        base_ang = math.atan2(d[1], d[0])
        ang = base_ang + rng.choice([-1, 1]) * rng.uniform(0.4, 1.3)
        L = rng.uniform(*spec['L'])
        W = L * rng.uniform(*spec['W'])
        col = hsv_jitter(green, rng, 0.025, 0.15, 0.2)
        tilt = rng.normal(0, 0.55, 2)
        jitter = rng.normal(0, 9, 2)
        c.leaf(p[0] + jitter[0], p[1] + jitter[1], ang, L, W, col, spec['shape'], float(rng.random()), tuple(tilt), 0.3, spec['lobes'])
    if kind == 'fruit':
        for _ in range(9):
            p, _, _ = anchors[rng.integers(len(anchors))]
            red = hsv_jitter((0.62, 0.2, 0.12), rng, 0.04, 0.1, 0.15)
            c.leaf(p[0] - 5, p[1] - 4, -math.pi / 2, 10, 10, red, 'round', 0.0, (0.0, 0.0), 0.0, 0)
    return c.result()


# ---------------------------------------------------------------- conifers, ferns
def conifer_spray(kind, rng, size=TILE):
    """A flat branch: stem along +u (left to right), side branchlets, dense needles."""
    c = Canvas(size, size)
    green = GREENS[kind]
    stem = [(6, size / 2)]
    for k in range(1, 7):
        x = 6 + (size - 20) * k / 6
        stem.append((x, size / 2 + rng.normal(0, 4)))
    c.stroke(stem, 5, 1.5, TWIG)
    starts, ends, var = [], [], []
    flat = kind == 'fir'
    branches = []
    for k in range(1, 15):
        t = k / 15
        x0 = 6 + (size - 30) * t
        y0 = size / 2
        reach = (1 - t) ** 0.7 * size * (0.32 if not flat else 0.28) + 18
        for side in (-1, 1):
            a = side * rng.uniform(0.75, 1.0)
            x1 = x0 + math.cos(a) * reach
            y1 = y0 + math.sin(a) * reach
            branches.append(((x0, y0), (x1, y1)))
    for (x0, y0), (x1, y1) in branches + [((6, size / 2), (size - 12, size / 2))]:
        c.stroke([(x0, y0), (x1, y1)], 2.4, 1, TWIG)
        L = math.hypot(x1 - x0, y1 - y0)
        n = int(L * (1.3 if flat else 1.6))
        t = rng.random(n)
        bx, by = x0 + (x1 - x0) * t, y0 + (y1 - y0) * t
        da = math.atan2(y1 - y0, x1 - x0)
        side = np.where(rng.random(n) < 0.5, -1, 1)
        spread = (0.6 if flat else 1.0) + rng.normal(0, 0.25, n)
        ang = da + side * spread + rng.normal(0, 0.2, n) * (0 if flat else 1)
        nl = rng.uniform(9, 15, n) * (1.0 if flat else 0.9)
        starts.append(np.stack([bx, by], 1))
        ends.append(np.stack([bx + np.cos(ang) * nl, by + np.sin(ang) * nl], 1))
        var.append(rng.random(n))
    dark = tuple(v * 0.7 for v in green)
    light = hsv_jitter(green, rng, 0.0, 0.0, 0.0)
    light = tuple(min(1, v * 1.35) for v in light)
    c.needles(np.concatenate(starts), np.concatenate(ends), dark, light, 2.0, rng, np.concatenate(var))
    return c.result()


def pine_tufts(rng, size=TILE, top=False):
    """Clusters of long needles bursting from twig tips (pine); `top`: one big rounded tuft."""
    c = Canvas(size, size)
    green = GREENS['pine']
    centres = [(size / 2, size / 2)] if top else [(size * 0.3, size * 0.33), (size * 0.68, size * 0.36), (size * 0.5, size * 0.66), (size * 0.26, size * 0.7), (size * 0.75, size * 0.71), (size * 0.5, size * 0.42)]
    c.stroke([(size / 2, 4), (size / 2, size * 0.45)], 7, 3, TWIG)
    # A dense core under each tuft (no see-through rings or dots when the card is large on screen).
    for (cx, cy) in centres:
        r = size * (0.3 if top else 0.13)
        for k in range(10):
            a = k * 0.63
            c.leaf(cx + math.cos(a) * r * 0.15, cy + math.sin(a) * r * 0.15, a, r * 1.1, r * 0.9, tuple(v * 0.62 for v in GREENS['pine']), 'round', 0.5, (0.0, 0.0), 0.0, 0)
    starts, ends = [], []
    for (cx, cy) in centres:
        n = 5200 if top else 2600
        a = rng.uniform(0, 2 * math.pi, n)
        L = rng.uniform(0.55, 1, n) * (size * (0.4 if top else 0.19))
        r0 = rng.uniform(0, 0.25, n) * L
        x0 = cx + np.cos(a) * r0 + rng.normal(0, 3, n)
        y0 = cy + np.sin(a) * r0 + rng.normal(0, 3, n)
        starts.append(np.stack([x0, y0], 1))
        ends.append(np.stack([cx + np.cos(a) * L, cy + np.sin(a) * L], 1))
    dark = tuple(v * 0.75 for v in green)
    light = tuple(min(1, v * 1.4) for v in green)
    s, e = np.concatenate(starts), np.concatenate(ends)
    c.needles(s, e, dark, light, 2.2, rng, rng.random(len(s)))
    return c.result()


def fern_frond(rng, size=TILE):
    """One arching frond along +u: rachis and paired pinnae shrinking to the tip."""
    c = Canvas(size, size)
    green = GREENS['fern']
    pts = [(4 + (size - 16) * k / 8, size / 2 + math.sin(k / 8 * math.pi) * 10) for k in range(9)]
    c.stroke(pts, 4, 1.2, (0.35, 0.36, 0.17))
    for k in range(1, 30):
        t = k / 30
        x = 4 + (size - 16) * t
        y = size / 2 + math.sin(t * math.pi) * 10
        L = (1 - t) ** 0.8 * size * 0.3 + 10
        for side in (-1, 1):
            col = hsv_jitter(green, rng, 0.02, 0.1, 0.15)
            c.leaf(x, y, side * 1.2 + 0.15, L, L * 0.28, col, 'lance', float(rng.random()), (0.0, -side * 0.3), 0.4, int(L / 5))
    return c.result()


def dense_leaves(rng, size=TILE):
    """Opaque, wrap-around mass of small leaves (bush hulls at the middle zoom band)."""
    c = Canvas(size, size, background=(0.2, 0.26, 0.11))
    green = GREENS['hedge']
    for _ in range(1700):
        x, y = rng.uniform(0, size), rng.uniform(0, size)
        ang = rng.uniform(0, 2 * math.pi)
        L = rng.uniform(14, 26)
        col = hsv_jitter(green, rng, 0.03, 0.15, 0.25)
        tilt = tuple(rng.normal(0, 0.6, 2))
        v = float(rng.random())
        for ox in (-size, 0, size):
            for oy in (-size, 0, size):
                if -30 < x + ox < size + 30 and -30 < y + oy < size + 30:
                    c.leaf(x + ox, y + oy, ang, L, L * 0.75, col, 'round', v, tilt, 0.25, 0)
    return c.result()


# ---------------------------------------------------------------- bark
# CC0 bark photographs (Poly Haven, assets-src/vegetation/textures/<slug>/, images only) per strip;
# beech and birch stay painted (smooth grey, white with lenticels).
PHOTO_BARK = {
    'bark_oak': 'jolcham_oak_bark_01', 'bark_spruce': 'knotted_pine_bark', 'bark_pine': 'pine_bark',
    'bark_fruit': 'bark_willow', 'bark_twig': 'bark_brown_02',
}
TEX_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'textures')


def _read_rgb(path):
    """An image as float RGB, row 0 = bottom (PIL outside Blender, bpy inside)."""
    try:
        from PIL import Image
        a = np.asarray(Image.open(path).convert('RGB'), np.float32) / 255.0
        return a[::-1].copy()
    except ImportError:
        import bpy
        img = bpy.data.images.load(path)
        img.colorspace_settings.name = 'Non-Color'
        w, h = img.size
        px = np.empty(w * h * 4, np.float32)
        img.pixels.foreach_get(px)
        bpy.data.images.remove(img)
        return px.reshape(h, w, 4)[..., :3].copy()


def _resample(a, h, w):
    """Box / nearest resample to (h, w) (enough for a 4x reduction)."""
    ys = (np.arange(h) + 0.5) * a.shape[0] / h
    xs = (np.arange(w) + 0.5) * a.shape[1] / w
    return a[ys.astype(int)][:, xs.astype(int)]


def photo_bark(slug, w=256, h=512, repeat=4):
    """Strip from a tileable bark photo: the tile repeated `repeat` times up the trunk."""
    base = os.path.join(TEX_DIR, slug, slug)
    col = _read_rgb(base + '_diff_1k.jpg')
    nrm = _read_rgb(base + '_nor_gl_1k.jpg') * 2.0 - 1.0
    th = h // repeat
    col = np.concatenate([_resample(col, th, w)] * repeat, 0)
    nrm = np.concatenate([_resample(nrm, th, w)] * repeat, 0)
    nrm = nrm / np.maximum(np.linalg.norm(nrm, axis=-1, keepdims=True), 1e-4)
    lum = col.mean(-1)
    var = (lum - lum.min()) / max(1e-4, lum.max() - lum.min())
    return col.astype(np.float32), np.ones((h, w), np.float32), nrm.astype(np.float32), var.astype(np.float32)


def rock_strip(rng, w=256, h=512):
    """Weathered field stone: mid grey-brown, low saturation, with cracks, pits and lichen; wraps in u."""
    base = fbm(h, w, rng, 6, 4, 8)
    cracks = np.abs(fbm(h, w, rng, 5, 6, 12) - 0.5) < 0.025
    pits = fbm(h, w, rng, 3, 24, 48) > 0.72
    hgt = base * 0.8 - cracks * 0.35 - pits * 0.12
    grey = np.array((0.52, 0.49, 0.44), np.float32)
    col = grey[None, None, :] * (0.78 + 0.44 * base[..., None])
    col = col * (1 - 0.3 * cracks[..., None]) * (1 - 0.1 * pits[..., None])
    lichen = np.clip((fbm(h, w, rng, 4, 8, 16) - 0.62) * 6, 0, 1)[..., None]
    col = col * (1 - 0.45 * lichen) + np.array((0.46, 0.47, 0.32), np.float32) * 0.45 * lichen
    n = height_to_normal(hgt.astype(np.float32), 6)
    return np.clip(col, 0, 1).astype(np.float32), np.ones((h, w), np.float32), n, base.astype(np.float32)


def bark(kind, rng, w=256, h=512):
    """Bark strip (u around the trunk, v up it): albedo, normal, variation."""
    if kind == 'rock':
        return rock_strip(rng, w, h)
    if kind in PHOTO_BARK and os.path.isfile(os.path.join(TEX_DIR, PHOTO_BARK[kind], PHOTO_BARK[kind] + '_diff_1k.jpg')):
        return photo_bark(PHOTO_BARK[kind], w, h)
    if kind in ('bark_oak', 'bark_fruit'):
        ridges = fbm(h, w, rng, 5, sx=10, sy=2)
        cracks = np.abs(np.sin((np.arange(w)[None, :] / w * 9 + fbm(h, w, rng, 4, 3, 2) * 3) * math.pi))
        hgt = ridges * 0.6 + cracks ** 0.4 * 0.6
        base = np.array((0.30, 0.26, 0.22) if kind == 'bark_oak' else (0.27, 0.22, 0.18), np.float32)
        col = base * (0.45 + 0.8 * hgt[..., None])
        strength = 5
    elif kind == 'bark_beech':
        hgt = fbm(h, w, rng, 5, 4, 3) * 0.4
        base = np.array((0.46, 0.46, 0.42), np.float32)
        moss = fbm(h, w, rng, 4, 3, 2)
        col = base * (0.85 + 0.3 * hgt[..., None])
        patch = np.clip((moss[..., None] - 0.6) * 8, 0, 1)
        col = col * (1 - 0.18 * patch) + np.array((0.02, 0.03, 0.0)) * patch
        strength = 2
    elif kind == 'bark_birch':
        hgt = fbm(h, w, rng, 4, 3, 6) * 0.3
        col = np.ones((h, w, 3), np.float32) * np.array((0.78, 0.77, 0.72), np.float32)
        col *= (0.9 + 0.2 * hgt[..., None])
        for _ in range(110):
            y, x = rng.integers(h), rng.integers(w)
            L, t = rng.integers(10, 40), rng.integers(1, 4)
            col[y:y + t, max(0, x - L // 2):x + L // 2] *= 0.25
        lower = np.clip(1 - np.arange(h)[:, None] / (h * 0.18), 0, 1) * fbm(h, w, rng, 4, 6, 4)
        col *= (1 - 0.8 * (lower[..., None] > 0.35))
        strength = 2
    elif kind in ('bark_spruce', 'bark_pine'):
        plates = fbm(h, w, rng, 5, 8, 10)
        hgt = np.floor(plates * 6) / 6 * 0.6 + plates * 0.4
        base = np.array((0.30, 0.25, 0.22), np.float32)
        col = base * (0.55 + 0.7 * hgt[..., None])
        if kind == 'bark_pine':
            up = np.clip((np.arange(h)[:, None] / h - 0.45) / 0.3, 0, 1)[..., None]
            col = col * (1 - up) + np.array((0.62, 0.40, 0.25), np.float32) * (0.75 + 0.4 * hgt[..., None]) * up
        strength = 4
    else:
        hgt = fbm(h, w, rng, 4, 6, 8) * 0.4
        base = np.array((0.30, 0.27, 0.22) if kind == 'bark_twig' else (0.25, 0.22, 0.17), np.float32)
        col = base * (0.8 + 0.4 * hgt[..., None])
        strength = 2
    n = height_to_normal(hgt.astype(np.float32), strength)
    return np.clip(col, 0, 1).astype(np.float32), np.ones((h, w), np.float32), n, fbm(h, w, rng, 3, 2, 2)


# ---------------------------------------------------------------- atlas
def _paste(dst, src, region):
    u0, v0, u1, v1 = region
    x0, y0 = int(round(u0 * ATLAS)), int(round(v0 * ATLAS))
    h, w = src.shape[:2]
    dst[y0:y0 + h, x0:x0 + w] = src


def _edge_fade(shape, px=10):
    """0 at the tile border rising to 1 at `px` texels: nothing is cut by a straight tile edge."""
    h, w = shape
    y = np.minimum(np.arange(h), h - 1 - np.arange(h))[:, None]
    x = np.minimum(np.arange(w), w - 1 - np.arange(w))[None, :]
    return np.clip(np.minimum(x, y) / px, 0, 1).astype(np.float32)


def build_atlas(seed=7, log=print):
    """Paint every tile; returns (albedo RGBA float, normal-packed RGB float), row 0 = bottom."""
    rng = np.random.default_rng(seed)
    alb = np.zeros((ATLAS, ATLAS, 4), np.float32)
    nrm = np.zeros((ATLAS, ATLAS, 3), np.float32)
    nrm[..., :2] = 0.5
    jobs = [(k, (lambda k=k: broadleaf_cluster(k, rng))) for k in ('oak', 'beech', 'birch', 'fruit', 'hedge', 'hazel')]
    jobs += [('spruce', lambda: conifer_spray('spruce', rng)), ('fir', lambda: conifer_spray('fir', rng))]
    jobs += [('pine', lambda: pine_tufts(rng)), ('pine_top', lambda: pine_tufts(rng, top=True))]
    jobs += [('fern', lambda: fern_frond(rng)), ('dense', lambda: dense_leaves(rng))]
    jobs += [(k, (lambda k=k: bark(k, rng))) for k in BARKS]
    for name, job in jobs:
        rgb, a, n, var = job()
        if not name.startswith('bark') and name != 'dense':
            a = a * _edge_fade(a.shape)
        rgb = pad_colour(rgb, a)
        _paste(alb, np.concatenate([rgb, a[..., None]], -1), REGIONS[name])
        _paste(nrm, np.stack([n[..., 0] * 0.5 + 0.5, n[..., 1] * 0.5 + 0.5, var], -1), REGIONS[name])
        log('painted', name, f'cover {a.mean():.2f}')
    return alb, nrm
