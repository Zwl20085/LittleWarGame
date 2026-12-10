"""
Ruin modules of the town kit (5.0 Phase 5, stage 2). Walls break along the brick courses: a
profile of stepped runs and the odd diagonal tear, generated from a seed (no periodic spikes);
window openings stay where they were (and lose their tops when the wall is lower); the inner face
is sooted plaster, lit like the outside; joist pockets and stub joists show where the floors
were. Variants by height (full two storeys, mid, low stub) and an L-shaped corner pier; a floor
remnant; a rubble field of mounds, masonry lumps, beams and tile shards; a smaller spill that
the layout throws out onto the street.

Frames as town_modules: a wall faces -Y with X along it; the corner and floor pieces have the
building inside along +X and +Y (Blender), the corner at the origin.
"""
import math
import random

from mathutils import Euler, Vector

import facadepaint as FP
from buildkit import Mesh
from town_modules import BW, GH, PL, SKIRT

TH = 0.38                     # wall thickness
COURSE = 0.15                 # two brick courses: the steps of a broken top
DIMS = dict(ruinHeight=6.0)   # nominal height of ruin_full (layout scales from it)


def stepped_profile(seed, u0, u1, h0, h1, dip=0.0, rough=0.5, diag=0.25):
    """Broken-top columns [(a, b, ta, tb)]: runs of 0.2-0.6 m on brick-course steps round a
    smooth curve from h0 to h1 with an optional dip in the middle; some runs torn diagonally."""
    r = random.Random(seed)
    cols, u = [], u0
    while u < u1 - 1e-6:
        w = min(u1 - u, 0.2 + 0.4 * r.random())
        t = (u + w / 2 - u0) / (u1 - u0)
        base = h0 + (h1 - h0) * t - dip * math.sin(math.pi * t) ** 2
        h = max(0.3, round((base + (r.random() - 0.5) * rough) / COURSE) * COURSE)
        if r.random() < diag:
            h2 = max(0.3, h + (r.random() - 0.5) * 0.8)
            cols.append((u, u + w, h, h2))
        else:
            cols.append((u, u + w, h, h))
        u += w
    return cols


def slab(m, cols, holes, frame, out, mats, base=SKIRT, th=TH):
    """A broken wall along u: front (n = 0) and back (n = th) faces cut by rectangular holes
    [(u0, u1, z0, z1)], top faces along the break, risers between steps, holes' reveals, end faces.
    `frame(u, n, z)` -> (x, y, z); `out` the outward normal; mats: front, back, edge."""
    front, back, edge = mats
    ins = tuple(-c for c in out)
    for (a, b, ta, tb) in cols:
        mid = (a + b) / 2
        cut = sorted((h[2], h[3]) for h in holes if h[0] <= mid <= h[1])
        z = base
        for (c0, c1) in cut + [(None, None)]:
            if c0 is None:
                if max(ta, tb) > z + 1e-6:
                    for n, mat, hint in ((0.0, front, out), (th, back, ins)):
                        m.poly([frame(a, n, z), frame(b, n, z), frame(b, n, max(tb, z)), frame(a, n, max(ta, z))], mat, hint)
                    m.poly([frame(a, 0, ta), frame(b, 0, tb), frame(b, th, tb), frame(a, th, ta)], edge, (0, 0, 1))
                break
            top_here = min(ta, tb)
            c0 = min(c0, top_here)
            if c0 > z + 1e-6:
                for n, mat, hint in ((0.0, front, out), (th, back, ins)):
                    m.poly([frame(a, n, z), frame(b, n, z), frame(b, n, c0), frame(a, n, c0)], mat, hint)
            if c0 < top_here - 1e-6:
                m.poly([frame(a, 0, c0), frame(b, 0, c0), frame(b, th, c0), frame(a, th, c0)], edge, (0, 0, 1))
            if c1 >= top_here:
                break
            m.poly([frame(a, 0, c1), frame(b, 0, c1), frame(b, th, c1), frame(a, th, c1)], edge, (0, 0, -1))
            z = c1
    # Risers between neighbouring columns and the two ends.
    for (a0, b0, _, t0), (a1, _, s1, _) in zip(cols, cols[1:]):
        lo, hi = sorted((t0, s1))
        if hi - lo > 1e-6:
            hint_u = 1 if t0 < s1 else -1
            m.poly([frame(b0, 0, lo), frame(b0, th, lo), frame(b0, th, hi), frame(b0, 0, hi)], edge, _dir(frame, b0, hint_u))
    (u0, _, t0, _), (_, u1, _, t1) = cols[0], cols[-1]
    m.poly([frame(u0, 0, base), frame(u0, th, base), frame(u0, th, t0), frame(u0, 0, t0)], edge, _dir(frame, u0, -1))
    m.poly([frame(u1, 0, base), frame(u1, th, base), frame(u1, th, t1), frame(u1, 0, t1)], edge, _dir(frame, u1, 1))
    for (h0, h1, z0, z1) in holes:
        for u, s in ((h0, 1), (h1, -1)):
            top = min(z1, _top_at(cols, u))
            if top > z0:
                m.poly([frame(u, 0, z0), frame(u, th, z0), frame(u, th, top), frame(u, 0, top)], edge, _dir(frame, u, s))


def _top_at(cols, u):
    for (a, b, ta, tb) in cols:
        if a - 1e-6 <= u <= b + 1e-6:
            return ta + (tb - ta) * ((u - a) / max(1e-6, b - a))
    return 0.0


def _dir(frame, u, s):
    p, q = Vector(frame(u, 0, 0)), Vector(frame(u + 0.1 * s, 0, 0))
    return tuple(q - p)


def _mats(M, name, scorch):
    front = FP.render(f'r_{name}', top=6.0, patch=0.75, scorch=scorch)
    return front, M['interior'], M['broken']


def wall_frame(u, n, z):
    return (u, n, z)


def ruin_section(M, name, seed, h0, h1, dip, holes, scorch, pockets=None):
    m = Mesh(name)
    cols = stepped_profile(seed, -BW / 2, BW / 2, h0, h1, dip=dip)
    m.box(-BW / 2, BW / 2, -0.05, 0.0, SKIRT, PL, M['stone'], skip='+y-x+x-z')
    slab(m, cols, holes, wall_frame, (0, -1, 0), _mats(M, name, scorch), base=PL)
    m.quad((-BW / 2, 0, SKIRT), (BW / 2, 0, SKIRT), (BW / 2, 0, PL), (-BW / 2, 0, PL), M['interior'], (0, 1, 0))
    if pockets is not None:
        r = random.Random(seed + 7)
        for k in range(3):
            x = -BW / 2 + BW * (k + 0.5) / 3
            if _top_at(cols, x) < pockets + 0.3:
                continue
            m.box(x - 0.09, x + 0.09, TH - 0.01, TH + 0.002, pockets - 0.12, pockets + 0.12, M['dark'], skip='-y')
            if r.random() < 0.5:
                m.box(x - 0.07, x + 0.07, TH, TH + 0.5 + r.random() * 0.8, pockets - 0.1, pockets + 0.1, M['char'], skip='-y')
    return m


WIN_G = (-0.5, 0.5, PL + 0.9, PL + 2.45)
WIN_U = (-0.5, 0.5, GH + 0.75, GH + 2.3)


def ruin_full(M):
    return ruin_section(M, 'ruin_full', 31, 5.6, 4.6, 1.2, [WIN_G, WIN_U], [(0.0, PL + 2.6, 0.8), (0.1, GH + 2.4, 0.9)], pockets=GH)


def ruin_mid(M):
    return ruin_section(M, 'ruin_mid', 37, 3.3, 2.2, 0.5, [WIN_G], [(0.0, PL + 2.6, 0.9)])


def ruin_low(M):
    return ruin_section(M, 'ruin_low', 41, 1.4, 0.8, 0.2, [], [(0.4, 1.2, 0.8)])


def ruin_corner(M, name='ruin_corner', seed=43):
    """L-shaped corner pier: two arms 2.4 m long along +X and +Y from the corner, tallest at the
    corner (7 m) breaking down along the arms; stone quoins on the arris."""
    m = Mesh(name)
    mats = _mats(M, name, [(1.3, 4.5, 0.8)])
    arm = 2.4
    a = stepped_profile(seed, 0.0, arm, 7.0, 3.4, dip=0.0, rough=0.4, diag=0.35)
    b = stepped_profile(seed + 1, TH, arm, 6.8, 2.8, dip=0.0, rough=0.4, diag=0.35)
    slab(m, a, [(1.1, 1.9, PL + 0.9, PL + 2.45)], lambda u, n, z: (u, n, z), (0, -1, 0), mats, base=SKIRT)
    slab(m, b, [(1.1, 1.9, PL + 0.9, PL + 2.45)], lambda u, n, z: (n, u, z), (-1, 0, 0), mats, base=SKIRT)
    for k in range(int(6.2 / 0.55)):
        z = PL + k * 0.55
        w = 0.42 if k % 2 else 0.28
        m.box(-0.03, w, -0.03, 0.0, z, z + 0.27, M['stone'], skip='+y-z')
        m.box(-0.03, 0.0, -0.03, 0.28 if k % 2 else 0.42, z, z + 0.27, M['stone'], skip='+x-z')
    return m


def ruin_corner_lo(M, name='ruin_corner_lo', seed=43):
    """ruin_corner for the view below 9 px/m: the same stepped pier, without the quoin stones."""
    m = Mesh(name)
    mats = _mats(M, name, [(1.3, 4.5, 0.8)])
    arm = 2.4
    a = stepped_profile(seed, 0.0, arm, 7.0, 3.4, dip=0.0, rough=0.4, diag=0.35)
    b = stepped_profile(seed + 1, TH, arm, 6.8, 2.8, dip=0.0, rough=0.4, diag=0.35)
    slab(m, a, [(1.1, 1.9, PL + 0.9, PL + 2.45)], lambda u, n, z: (u, n, z), (0, -1, 0), mats, base=SKIRT)
    slab(m, b, [(1.1, 1.9, PL + 0.9, PL + 2.45)], lambda u, n, z: (n, u, z), (-1, 0, 0), mats, base=SKIRT)
    return m


def obox(m, c, size, rot, mat):
    """Oriented box at centre c (size x, y, z, Euler rot), all six faces."""
    R = Euler(rot).to_matrix()
    hx, hy, hz = (s / 2 for s in size)
    pts = [Vector(c) + R @ Vector((sx * hx, sy * hy, sz * hz)) for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)]
    faces = [((0, 1, 3, 2), (-1, 0, 0)), ((4, 5, 7, 6), (1, 0, 0)), ((0, 1, 5, 4), (0, -1, 0)), ((2, 3, 7, 6), (0, 1, 0)), ((0, 2, 6, 4), (0, 0, -1)), ((1, 3, 7, 5), (0, 0, 1))]
    for idx, n in faces:
        m.poly([tuple(pts[i]) for i in idx], mat, tuple(R @ Vector(n)))


def ruin_floor(M, name='ruin_floor', seed=47):
    """First-floor remnant at a corner (origin; building along +X, +Y): boards on joists, a
    ragged edge, joists running out of the break, one board hanging."""
    m = Mesh(name)
    r = random.Random(seed)
    edge = [(0.0, 3.0), (1.0, 2.5 + 0.3 * r.random()), (1.8, 1.6 + 0.4 * r.random()), (2.6, 0.7), (3.0, 0.0)]
    pts = [(0.0, 0.0)] + edge
    m.poly([(x, y, 0.0) for x, y in pts], M['boards'], (0, 0, 1))
    m.poly([(x, y, -0.25) for x, y in pts], M['interior'], (0, 0, -1))
    for (ax, ay), (bx, by) in zip(edge, edge[1:]):
        m.quad((ax, ay, -0.25), (bx, by, -0.25), (bx, by, 0.0), (ax, ay, 0.0), M['char'], (bx + ax, by + ay, 0))
    for k in range(6):
        x = 0.25 + k * 0.48
        reach = 3.0 - x * 0.85 + 0.4 + 0.6 * r.random()
        sag = -0.5 * r.random() if k % 2 else 0.0
        obox(m, (x, reach / 2, -0.15 + sag / 2), (0.12, reach, 0.2), (math.atan2(sag, reach), 0, 0), M['char'])
    obox(m, (2.2, 1.4, -0.9), (0.18, 0.04, 1.6), (0.3, 0.2, 0.4), M['boards'])
    return m


RUB = 5.0       # half the footprint the rubble field is authored for (10 m; layout scales it)
RUB_H = 3.0     # nominal rubble height (m)
APRON = 1.5     # debris apron past the walls (m)


def _lattice(r, step, span):
    """Value noise: random values on a lattice `step` m apart over +-span, bilinear between."""
    n = int(2 * span / step) + 2
    vals = [[r.random() for _ in range(n)] for _ in range(n)]

    def at(x, y):
        fx, fy = (x + span) / step, (y + span) / step
        i, j = min(n - 2, max(0, int(fx))), min(n - 2, max(0, int(fy)))
        tx, ty = fx - i, fy - j
        a = vals[i][j] + (vals[i + 1][j] - vals[i][j]) * tx
        b = vals[i][j + 1] + (vals[i + 1][j + 1] - vals[i][j + 1]) * tx
        return a + (b - a) * ty
    return at


def _field(r):
    """Rubble height (m) at (x, y): a flat-topped, lumpy spread (not a dome) that keeps to the
    footprint, slumps to one side, and thins to a debris apron past the walls."""
    big, small = _lattice(r, 3.0, RUB + APRON + 3), _lattice(r, 1.1, RUB + APRON + 3)
    slump = r.random() * 6.283
    sx, sy = math.cos(slump), math.sin(slump)

    def h(x, y):
        e = max(abs(x), abs(y)) - RUB          # outside the walls when > 0
        body = 0.55 + 0.35 * big(x, y) + 0.18 * (small(x, y) - 0.5) + 0.12 * (x * sx + y * sy) / RUB
        body = round(body / 0.12) * 0.12 * 0.6 + body * 0.4    # terraced: slabs lying flat
        inner = min(1.0, max(0.0, -e / 1.4))                    # falls off over the last 1.4 m
        core = RUB_H * body * (0.35 + 0.65 * inner)
        if e <= 0:
            return core
        return max(0.0, RUB_H * body * 0.35 * (1 - e / 0.8)) + 0.12 * max(0.0, 1 - e / APRON) * (0.5 + small(x, y))
    return h


def rubble(M, name='rubble', seed=53):
    """Rubble field for a 10 m footprint (X, Y +-5 m, 3 m high; the layout scales it to the
    building): a flat, lumpy spread of broken masonry with tilted floor slabs, wall chunks,
    charred beams and brick scatter on top, thinning to a debris apron 1.5 m past the walls."""
    m = Mesh(name)
    r = random.Random(seed)
    h = _field(r)
    lim = RUB + APRON
    n = 16
    pts = {}
    for i in range(n + 1):
        for j in range(n + 1):
            x, y = -lim + 2 * lim * i / n, -lim + 2 * lim * j / n
            if 0 < i < n and 0 < j < n:
                x += (r.random() - 0.5) * 0.35
                y += (r.random() - 0.5) * 0.35
                pts[(i, j)] = (x, y, h(x, y))
            else:
                pts[(i, j)] = (x * (0.86 + 0.14 * r.random()), y * (0.86 + 0.14 * r.random()), -0.15)
    for i in range(n):
        for j in range(n):
            a, b, c, d = pts[(i, j)], pts[(i + 1, j)], pts[(i + 1, j + 1)], pts[(i, j + 1)]
            m.poly([a, b, c], M['rubble'], (0, 0, 1))
            m.poly([a, c, d], M['rubble'], (0, 0, 1))
    _debris(m, M, r, h)
    return m


def rubble_lo(M, name='rubble_lo', seed=53):
    """The rubble field for the view below 9 px/m (about 250 triangles): the same heap on an 8 x 8
    grid (same seed: same heights), with the largest pieces only (slabs, wall chunks, two beams);
    the loose bricks and shards are sub-pixel there."""
    m = Mesh(name)
    r = random.Random(seed)
    h = _field(r)
    lim = RUB + APRON
    n = 8
    pts = {}
    for i in range(n + 1):
        for j in range(n + 1):
            x, y = -lim + 2 * lim * i / n, -lim + 2 * lim * j / n
            pts[(i, j)] = (x, y, h(x, y)) if 0 < i < n and 0 < j < n else (x * 0.93, y * 0.93, -0.15)
    for i in range(n):
        for j in range(n):
            a, b, c, d = pts[(i, j)], pts[(i + 1, j)], pts[(i + 1, j + 1)], pts[(i, j + 1)]
            m.poly([a, b, c], M['rubble'], (0, 0, 1))
            m.poly([a, c, d], M['rubble'], (0, 0, 1))
    rnd = lambda k: (r.random() - 0.5) * 2 * k  # noqa: E731
    for k in range(3):
        x, y = rnd(3.2), rnd(3.2)
        obox(m, (x, y, h(x, y) + 0.05), (2.2 + 1.6 * r.random(), 1.6 + 1.2 * r.random(), 0.22), (rnd(0.45), rnd(0.45), r.random() * 3.14), M['boards'] if k % 2 else M['interior'])
    for _ in range(4):
        x, y = rnd(4.2), rnd(4.2)
        sz = (0.9 + 0.8 * r.random(), 0.4, 0.6 + 0.6 * r.random())
        obox(m, (x, y, h(x, y) + sz[2] * 0.25), sz, (rnd(0.6), rnd(0.6), r.random() * 3.14), M['broken'])
    for _ in range(2):
        x, y = rnd(3.5), rnd(3.5)
        obox(m, (x, y, h(x, y) + 0.4), (3.0 + 2.0 * r.random(), 0.18, 0.24), (rnd(0.25), 0.2 + 0.5 * r.random(), r.random() * 3.14), M['char'])
    return m


def _debris(m, M, r, h):
    rnd = lambda k: (r.random() - 0.5) * 2 * k  # noqa: E731
    # Floor slabs that came down whole, lying tilted on the heap.
    for k in range(5):
        x, y = rnd(3.2), rnd(3.2)
        mat = M['boards'] if k % 2 else M['interior']
        obox(m, (x, y, h(x, y) + 0.05), (2.2 + 1.6 * r.random(), 1.6 + 1.2 * r.random(), 0.22), (rnd(0.45), rnd(0.45), r.random() * 3.14), mat)
    # Wall chunks: bonded brick lumps, some with render still on.
    for _ in range(9):
        x, y = rnd(4.2), rnd(4.2)
        sz = (0.7 + 0.9 * r.random(), 0.38, 0.5 + 0.7 * r.random())
        obox(m, (x, y, h(x, y) + sz[2] * 0.25), sz, (rnd(0.6), rnd(0.6), r.random() * 3.14), M['broken'] if r.random() < 0.7 else M['stone'])
    # Charred beams and joists sticking out at angles.
    for _ in range(6):
        x, y = rnd(3.5), rnd(3.5)
        L = 3.0 + 2.0 * r.random()
        obox(m, (x, y, h(x, y) + 0.4), (L, 0.18, 0.24), (rnd(0.25), 0.2 + 0.5 * r.random(), r.random() * 3.14), M['char'])
    # Loose bricks, stones and tile shards over the top and on the apron.
    for _ in range(34):
        x, y = rnd(RUB + 1.0), rnd(RUB + 1.0)
        k = r.random()
        mat, sz = (M['broken'], (0.25, 0.12, 0.08)) if k < 0.55 else (M['stone'], (0.3, 0.22, 0.15)) if k < 0.75 else (M['tiles'], (0.4, 0.25, 0.03))
        s = 0.9 + 0.8 * r.random()
        obox(m, (x, y, h(x, y) + 0.04), tuple(c * s for c in sz), (rnd(0.5), rnd(0.5), r.random() * 3.14), mat)


def rubble_spill(M, name='rubble_spill', seed=59):
    """A spill of masonry onto the street: a low, flat-topped fan (X -1..1, Y -0.8..0.8, 1 m)
    with brick lumps and a beam."""
    m = Mesh(name)
    r = random.Random(seed)
    nx, ny = 8, 6
    pts = {}
    for i in range(nx + 1):
        for j in range(ny + 1):
            x, y = -1.0 + 2.0 * i / nx, -0.8 + 1.6 * j / ny
            d = (x / 1.0) ** 2 + (y / 0.8) ** 2
            h = min(1.0, max(0.0, 1 - d) * 1.8) * (0.55 + 0.25 * r.random()) if 0 < i < nx and 0 < j < ny else -0.15
            pts[(i, j)] = (x, y, h)
    for i in range(nx):
        for j in range(ny):
            a, b, c, d = pts[(i, j)], pts[(i + 1, j)], pts[(i + 1, j + 1)], pts[(i, j + 1)]
            m.poly([a, b, c], M['rubble'], (0, 0, 1))
            m.poly([a, c, d], M['rubble'], (0, 0, 1))
    for _ in range(9):
        c = ((r.random() - 0.5) * 1.6, (r.random() - 0.5) * 1.2, 0.35 + 0.25 * r.random())
        s = 0.08 + 0.12 * r.random()
        obox(m, c, (s * 1.8, s, s), (r.random() * 0.6, r.random() * 0.6, r.random() * 3.14), M['broken'])
    obox(m, (0.2, 0.0, 0.5), (1.4, 0.06, 0.08), (0.1, 0.35, 0.6), M['char'])
    return m


def build_all(M):
    mods = {
        'ruin_full': ruin_full(M), 'ruin_mid': ruin_mid(M), 'ruin_low': ruin_low(M), 'ruin_corner': ruin_corner(M),
        'ruin_floor': ruin_floor(M), 'rubble': rubble(M), 'rubble_spill': rubble_spill(M),
        'rubble_lo': rubble_lo(M), 'ruin_corner_lo': ruin_corner_lo(M),
    }
    tiles = [('ruin_full', 512, 512), ('ruin_mid', 512, 256), ('ruin_low', 256, 128), ('ruin_corner', 512, 512),
             ('ruin_floor', 256, 256), ('rubble', 1024, 1024), ('rubble_spill', 256, 256),
             ('rubble_lo', 512, 512), ('ruin_corner_lo', 256, 256)]
    return mods, tiles


UPPER = {'ruin_floor'}
