"""
Town prop kit (5.0 Phase 5, stage 5): generic period street and yard furniture of a 1940s
central-European town, built from code like the building modules. Each prop stands on its
origin (ground at z = 0), X along its length; fences and walls are 2.2 m segments the layout
scales along X. Materials reuse the building painters (painted planks, stone, iron, hay, cloth).
"""
import math
import random

from mathutils import Vector

import facadepaint as FP
from buildkit import Mesh
from ruin_modules import obox

SEG = 2.2     # fence / wall segment length (m)
DIMS = dict(propSegment=SEG)


def materials(M):
    return dict(
        M,
        picket=FP.paint('p_picket', planks=0.0, peel=0.5, base=(0.42, 0.42, 0.4)),
        rail=FP.paint('p_rail', tinted=False, base=(0.2, 0.15, 0.1), planks=0.0, peel=0.0),
        plank=FP.paint('p_plank', tinted=False, base=(0.24, 0.18, 0.12), planks=0.18, peel=0.0),
        cartwood=FP.paint('p_cart', planks=0.2, peel=0.7),
        iron=FP.flat('p_iron', (0.05, 0.05, 0.055), rough=0.55, noise=0.15),
        lamp=FP.glass('p_lamp', dirt=0.7, panes=(0.2, 0.25)),
        hay=FP.flat('p_hay', (0.5, 0.41, 0.2), rough=0.95, noise=0.35, bump=0.6),
        log=FP.flat('p_log', (0.28, 0.2, 0.13), rough=0.9, noise=0.3, bump=0.4),
        cloth=FP.flat('p_cloth', (0.62, 0.6, 0.55), rough=0.9, noise=0.15),
        canvas=FP.flat('p_canvas', (0.45, 0.2, 0.15), rough=0.85, noise=0.2),
        crate=FP.paint('p_crate', tinted=False, base=(0.32, 0.25, 0.16), planks=0.12, peel=0.0),
        barrel=FP.flat('p_barrel', (0.22, 0.15, 0.09), rough=0.8, noise=0.2, bump=0.2),
        wallstone=FP.stone('p_wall', block=(0.45, 0.22), base=(0.42, 0.4, 0.35)),
    )


def hcyl(m, c, axis, r, length, mat, seg=8):
    """Horizontal cylinder along X (axis 'x') or Y (axis 'y'), centred at c, with end caps."""
    pts0, pts1 = [], []
    for i in range(seg):
        a = 2 * math.pi * i / seg
        u, v = r * math.cos(a), r * math.sin(a)
        if axis == 'x':
            pts0.append(Vector((c[0] - length / 2, c[1] + u, c[2] + v)))
            pts1.append(Vector((c[0] + length / 2, c[1] + u, c[2] + v)))
        else:
            pts0.append(Vector((c[0] + u, c[1] - length / 2, c[2] + v)))
            pts1.append(Vector((c[0] + u, c[1] + length / 2, c[2] + v)))
    for i in range(seg):
        j = (i + 1) % seg
        mid = (pts0[i] + pts0[j]) / 2 - Vector(c)
        mid[0 if axis == 'x' else 1] = 0
        m.poly([pts0[i], pts0[j], pts1[j], pts1[i]], mat, tuple(mid))
    n = (1, 0, 0) if axis == 'x' else (0, 1, 0)
    m.poly(list(reversed(pts0)), mat, tuple(-x for x in n))
    m.poly(pts1, mat, n)


def fence_picket(M, name='fence_picket'):
    """Light picket section (<= 40 triangles): five pickets with pointed tops at alternating
    heights, front and back faces only (no sides: 4 cm boards), and two rails behind them as
    front/back quads. The layout scales it along X."""
    m = Mesh(name)
    n, half = 5, 0.05
    for i in range(n):
        x = -SEG / 2 + (i + 0.5) * SEG / n
        top = 1.0 if i % 2 == 0 else 1.1
        for y, out in ((-0.02, (0, -1, 0)), (0.02, (0, 1, 0))):
            pts = [(x - half, y, 0.05), (x + half, y, 0.05), (x + half, y, top), (x, y, top + 0.09), (x - half, y, top)]
            m.poly(pts if out[1] < 0 else list(reversed(pts)), M['picket'], out)
    for z in (0.3, 0.8):
        for y, out in ((0.03, (0, -1, 0)), (0.07, (0, 1, 0))):
            pts = [(-SEG / 2, y, z), (SEG / 2, y, z), (SEG / 2, y, z + 0.08), (-SEG / 2, y, z + 0.08)]
            m.poly(pts if out[1] < 0 else list(reversed(pts)), M['rail'], out)
    return m


def fence_rail(M, name='fence_rail'):
    m = Mesh(name)
    for x in (-SEG / 2 + 0.06, SEG / 2 - 0.06):
        m.box(x - 0.07, x + 0.07, -0.07, 0.07, 0.0, 1.2, M['rail'])
    r = random.Random(3)
    for z in (0.45, 0.95):
        obox(m, (0, 0.0, z), (SEG, 0.08, 0.1), (0, 0, (r.random() - 0.5) * 0.04), M['rail'])
    return m


def wall_low(M, name='wall_low'):
    """Low rubble-stone wall (<= 40 triangles): the wall and three capstones of uneven height
    and width, so the top reads as laid stones rather than one flat slab."""
    m = Mesh(name)
    m.box(-SEG / 2, SEG / 2, -0.2, 0.2, 0.0, 0.85, M['wallstone'], skip='-z')
    r = random.Random(23)
    x = -SEG / 2
    for i in range(3):
        w = SEG / 3
        h = 0.08 + r.random() * 0.06
        m.box(x, x + w - 0.02, -0.23 - r.random() * 0.03, 0.23 + r.random() * 0.03, 0.85, 0.85 + h, M['stone'], skip='-z')
        x += w
    return m


def gate(M, name='gate'):
    m = Mesh(name)
    for x in (-0.65, 0.65):
        m.box(x - 0.09, x + 0.09, -0.09, 0.09, 0.0, 1.35, M['rail'])
    for z in (0.25, 0.95):
        m.box(-0.55, 0.55, -0.03, 0.03, z, z + 0.1, M['cartwood'])
    for i in range(6):
        x = -0.5 + i * 0.2
        m.box(x - 0.04, x + 0.04, -0.05, -0.02, 0.15, 1.1, M['cartwood'])
    obox(m, (0, -0.04, 0.6), (1.2, 0.03, 0.08), (0, 0.6, 0), M['cartwood'])
    return m


def lamp(M, name='lamp'):
    m = Mesh(name)
    m.cyl(0, 0, 0.0, 0.5, 0.2, 0.15, M['iron'], seg=8)
    m.cyl(0, 0, 0.5, 4.2, 0.07, 0.05, M['iron'], seg=8)
    m.box(-0.04, 0.9, -0.03, 0.03, 4.1, 4.16, M['iron'])
    m.cyl(0.85, 0, 3.55, 4.1, 0.13, 0.2, M['lamp'], seg=4, square=True)
    m.cyl(0.85, 0, 4.1, 4.32, 0.24, 0.02, M['iron'], seg=4, square=True)
    return m


def well(M, name='well'):
    m = Mesh(name)
    m.cyl(0, 0, 0.0, 0.85, 0.75, 0.75, M['wallstone'], seg=12)
    m.cyl(0, 0, 0.85, 0.95, 0.82, 0.82, M['stone'], seg=12)
    m.cyl(0, 0, 0.9, 0.92, 0.55, 0.55, M['dark'], seg=12)
    for x in (-0.7, 0.7):
        m.box(x - 0.06, x + 0.06, -0.06, 0.06, 0.9, 2.2, M['rail'])
    hcyl(m, (0, 0, 1.75), 'x', 0.08, 1.5, M['log'])
    for s in (-1, 1):
        obox(m, (0, s * 0.45, 2.35), (1.8, 1.0, 0.05), (s * 0.55, 0, 0), M['plank'])
    m.cyl(0.2, 0, 1.05, 1.3, 0.14, 0.16, M['barrel'], seg=8)
    return m


def cart(M, name='cart'):
    m = Mesh(name)
    m.box(-1.1, 1.1, -0.65, 0.65, 0.85, 0.98, M['cartwood'])
    for s in (-1, 1):
        m.box(-1.1, 1.1, s * 0.65 - 0.04, s * 0.65 + 0.04, 0.98, 1.35, M['cartwood'])
        hcyl(m, (-0.15, s * 0.78, 0.6), 'y', 0.6, 0.1, M['plank'], seg=12)
        obox(m, (1.85, s * 0.35, 0.72), (1.7, 0.07, 0.07), (0, 0.12, 0), M['rail'])
    for s in (-1, 1):
        m.box(-1.1 if s < 0 else 1.06, -1.06 if s < 0 else 1.1, -0.65, 0.65, 0.98, 1.35, M['cartwood'])
    hcyl(m, (-0.15, 0, 0.6), 'y', 0.05, 1.6, M['iron'], seg=6)
    m.box(-0.9, 0.8, -0.55, 0.55, 0.98, 1.45, M['hay'])
    return m


def haystack(M, name='haystack'):
    m = Mesh(name)
    m.cyl(0, 0, 0.0, 1.6, 1.5, 1.35, M['hay'], seg=10, cap=False)
    m.cyl(0, 0, 1.6, 2.6, 1.35, 0.25, M['hay'], seg=10, cap=False)
    m.cyl(0, 0, 2.6, 3.0, 0.25, 0.03, M['hay'], seg=6)
    return m


def woodpile(M, name='woodpile'):
    m = Mesh(name)
    r = random.Random(11)
    for row in range(4):
        n = 6 - (row % 2)
        for i in range(n):
            x = -1.0 + (i + 0.5 + (row % 2) * 0.5) * (2.0 / 6)
            hcyl(m, (x, 0, 0.14 + row * 0.25), 'y', 0.13 + r.random() * 0.02, 0.9, M['log'], seg=6)
    for x in (-1.1, 1.1):
        m.box(x - 0.05, x + 0.05, -0.05, 0.05, 0.0, 1.1, M['rail'])
    obox(m, (0, 0, 1.15), (2.4, 1.1, 0.04), (0.08, 0, 0), M['plank'])
    return m


def bench(M, name='bench'):
    m = Mesh(name)
    m.box(-0.9, 0.9, -0.2, 0.2, 0.42, 0.48, M['plank'])
    obox(m, (0, 0.2, 0.75), (1.8, 0.04, 0.25), (0.15, 0, 0), M['plank'])
    for x in (-0.75, 0.75):
        m.box(x - 0.04, x + 0.04, -0.18, 0.18, 0.0, 0.42, M['iron'])
        m.box(x - 0.04, x + 0.04, 0.17, 0.21, 0.42, 0.9, M['iron'])
    return m


def laundry(M, name='laundry'):
    m = Mesh(name)
    for x in (-2.0, 2.0):
        m.box(x - 0.05, x + 0.05, -0.05, 0.05, 0.0, 1.9, M['rail'])
    m.box(-2.0, 2.0, -0.01, 0.01, 1.82, 1.84, M['iron'])
    r = random.Random(17)
    x = -1.6
    while x < 1.4:
        w = 0.4 + r.random() * 0.5
        h = 0.5 + r.random() * 0.4
        mat = M['cloth'] if r.random() < 0.7 else M['canvas']
        m.poly([(x, 0, 1.82), (x + w, 0, 1.82), (x + w, 0.03, 1.82 - h), (x, 0.03, 1.82 - h)], mat, (0, -1, 0))
        m.poly([(x, 0.03, 1.82 - h), (x + w, 0.03, 1.82 - h), (x + w, 0, 1.82), (x, 0, 1.82)], mat, (0, 1, 0))
        x += w + 0.15
    return m


def stall(M, name='stall'):
    m = Mesh(name)
    for x, y in ((-1.3, -0.8), (1.3, -0.8), (-1.3, 0.8), (1.3, 0.8)):
        m.box(x - 0.05, x + 0.05, y - 0.05, y + 0.05, 0.0, 2.3, M['rail'])
    m.box(-1.4, 1.4, -0.85, 0.85, 0.85, 0.95, M['plank'])
    m.box(-1.3, 1.3, -0.75, 0.75, 0.0, 0.85, M['cartwood'])
    for i in range(4):
        x0 = -1.45 + i * 0.725
        mat = M['canvas'] if i % 2 == 0 else M['cloth']
        m.poly([(x0, -1.0, 2.15), (x0 + 0.725, -1.0, 2.15), (x0 + 0.725, 1.0, 2.55), (x0, 1.0, 2.55)], mat, (0, -0.4, 1))
        m.poly([(x0, 1.0, 2.55), (x0 + 0.725, 1.0, 2.55), (x0 + 0.725, -1.0, 2.15), (x0, -1.0, 2.15)], mat, (0, 0.4, -1))
    m.box(-0.9, -0.4, -0.4, 0.1, 0.95, 1.3, M['crate'])
    m.cyl(0.6, 0.0, 0.95, 1.3, 0.22, 0.22, M['hay'], seg=8)
    return m


def crates(M, name='crates'):
    m = Mesh(name)
    m.box(-0.9, -0.2, -0.35, 0.35, 0.0, 0.7, M['crate'])
    m.box(-0.15, 0.5, -0.33, 0.32, 0.0, 0.65, M['crate'])
    obox(m, (-0.5, 0.0, 0.98), (0.6, 0.55, 0.55), (0, 0, 0.3), M['crate'])
    for x, y in ((0.95, -0.15), (1.0, 0.5)):
        m.cyl(x, y, 0.0, 0.9, 0.3, 0.3, M['barrel'], seg=10)
        m.cyl(x, y, 0.88, 0.9, 0.31, 0.31, M['iron'], seg=10)
    return m


def signpost(M, name='signpost'):
    m = Mesh(name)
    m.box(-0.06, 0.06, -0.06, 0.06, 0.0, 2.6, M['rail'])
    obox(m, (0.55, 0, 2.3), (1.0, 0.04, 0.22), (0, 0, 0.1), M['picket'])
    obox(m, (-0.5, 0, 2.0), (0.9, 0.04, 0.2), (0, 0, 2.6), M['picket'])
    m.poly([(-0.12, -0.12, 2.6), (0.12, -0.12, 2.6), (0.0, 0.0, 2.75)], M['rail'], (0, -1, 0.4))
    return m


def build_all(M):
    M = materials(M)
    mods = {
        'fence_picket': fence_picket(M), 'fence_rail': fence_rail(M), 'wall_low': wall_low(M), 'gate': gate(M),
        'lamp': lamp(M), 'well': well(M), 'cart': cart(M), 'haystack': haystack(M), 'woodpile': woodpile(M),
        'bench': bench(M), 'laundry': laundry(M), 'stall': stall(M), 'crates': crates(M), 'signpost': signpost(M),
    }
    tiles = [(k, 256, 256) for k in mods]
    return mods, tiles


UPPER = set()
