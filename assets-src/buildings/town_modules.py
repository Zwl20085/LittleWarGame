"""
Town kit modules (5.0 Phase 5, stage 1): a rendered two-storey town house and a multi-storey
apartment block, built from bays, bands, gables, roof segments and chimneys, each intact and
damaged, plus the shared ruin modules (wall stubs, rubble mound, exposed floor). Original generic
period European designs.

Every wall module faces -Y with X along the facade; the game assembles a building by scaling bays
to the footprint (src/render/buildings/layout.ts). DIMS are written to town.json and drive that
layout, so a change here moves the game's placement with it.
"""
import math
import random

import facadepaint as FP
from buildkit import Mesh

BW, SH, PL, SKIRT = 2.9, 3.0, 0.55, -0.8          # house bay width, storey, plinth, skirt depth
GH = PL + SH                                      # ground module height
D0, RH0, OH, VG = 8.0, 3.6, 0.45, 0.3             # roof: nominal depth, rise, eaves overhang, verge
BBW, BSH, BPL, BGF = 3.2, 3.2, 0.6, 4.0           # block bay, storey, plinth, ground storey
BGH = BPL + BGF
CORNICE = 1.0
DORMER_SLOPE = 1.0
DIMS = dict(bay=BW, storey=SH, plinth=PL, skirt=SKIRT, roofDepth=D0, roofRise=RH0, overhang=OH, verge=VG,
            blockBay=BBW, blockStorey=BSH, blockPlinth=BPL, blockGround=BGF, cornice=CORNICE, dormerSlope=DORMER_SLOPE,
            chimneyTop=2.2)


def materials():
    return dict(
        stone=FP.stone('stone'), rust=FP.stone('rusticated', block=(0.95, 0.42), channel=0.025, base=(0.44, 0.41, 0.36)),
        course=FP.stone('course', block=(0.7, 0.16), channel=0.006, base=(0.46, 0.44, 0.39), lichen=0.1),
        tiles=FP.tiles('tiles'), ridge=FP.tiles('ridge', moss=0.4, slate=True),
        shut=FP.paint('shutter', slats=0.055), door=FP.paint('door', planks=0.16), shop=FP.paint('shop', planks=0.0, peel=0.35),
        frame=FP.flat('frame', (0.55, 0.53, 0.48), rough=0.6, noise=0.12), glass=FP.glass('glass'),
        zinc=FP.flat('zinc', (0.22, 0.23, 0.23), rough=0.45), fascia=FP.flat('fascia', (0.09, 0.06, 0.04), rough=0.8, bump=0.2),
        soffit=FP.flat('soffit', (0.07, 0.055, 0.04), rough=0.9), iron=FP.flat('iron', (0.03, 0.033, 0.033), rough=0.55),
        brick=FP.brick('brick', soot=(1.2, 2.3)), broken=FP.brick('broken', photo_slug='red_brick_plaster_patch_02'), char=FP.char('char'), rubble=FP.rubble('rubble'),
        dark=FP.flat('dark', (0.012, 0.011, 0.01), rough=0.95), clay=FP.flat('clay', (0.32, 0.14, 0.07), rough=0.8, bump=0.2),
        wood=FP.flat('wood', (0.16, 0.11, 0.07), rough=0.85, bump=0.3),
        interior=FP.interior('interior'), boards=FP.boards('boards'),
    )


# ---------------------------------------------------------------- shared pieces

def window_kit(m, M, x0, x1, z0, z1, depth=0.2, shutters=True, frame=True, glass=True, hood=True):
    """Reveal, casement frame, glass, stone sill and head, open (set 1) / closed (set 2) shutters."""
    m.reveal(x0, x1, z0, z1, depth, M['wallmat'])
    if glass:
        m.quad((x0 + 0.06, 0.16, z0 + 0.06), (x1 - 0.06, 0.16, z0 + 0.06), (x1 - 0.06, 0.16, z1 - 0.06), (x0 + 0.06, 0.16, z1 - 0.06), M['glass'], (0, -1, 0))
    if frame:
        f = M['frame']
        m.box(x0, x0 + 0.06, 0.11, 0.16, z0, z1, f, skip='+y-x-z+z')
        m.box(x1 - 0.06, x1, 0.11, 0.16, z0, z1, f, skip='+y+x-z+z')
        m.box(x0, x1, 0.11, 0.16, z1 - 0.07, z1, f, skip='+y+z-x+x')
        m.box(x0, x1, 0.11, 0.16, z0, z0 + 0.07, f, skip='+y-z-x+x')
        cx = (x0 + x1) / 2
        m.quad((cx - 0.03, 0.105, z0), (cx + 0.03, 0.105, z0), (cx + 0.03, 0.105, z1), (cx - 0.03, 0.105, z1), f, (0, -1, 0))
        tz = z0 + (z1 - z0) * 0.72
        m.quad((x0, 0.104, tz - 0.03), (x1, 0.104, tz - 0.03), (x1, 0.104, tz + 0.03), (x0, 0.104, tz + 0.03), f, (0, -1, 0))
    m.box(x0 - 0.1, x1 + 0.1, -0.07, 0.2, z0 - 0.07, z0, M['stone'], skip='+y')
    if hood:
        m.box(x0 - 0.12, x1 + 0.12, -0.025, 0.0, z1, z1 + 0.12, M['stone'], skip='+y-x+x')
    if shutters:
        w = (x1 - x0) / 2
        s = M['shut']
        m.box(x0 - w - 0.02, x0 - 0.02, -0.06, -0.03, z0 + 0.03, z1 - 0.02, s, skip='+y-z+x', var=1)
        m.box(x1 + 0.02, x1 + w + 0.02, -0.06, -0.03, z0 + 0.03, z1 - 0.02, s, skip='+y-z-x', var=1)
        m.box(x0, x0 + w, 0.01, 0.04, z0, z1, s, skip='+y-z+x-x', var=2)
        m.box(x0 + w, x1, 0.01, 0.04, z0, z1, s, skip='+y-z+x-x', var=2)


def ragged(cx, cz, rx, rz, n, seed):
    """Star-shaped shell-hole outline around (cx, cz)."""
    r = random.Random(seed)
    out = []
    for i in range(n):
        a = 2 * math.pi * i / n
        k = 0.65 + 0.45 * r.random()
        out.append((cx + math.cos(a) * rx * k, cz + math.sin(a) * rz * k))
    return out


def ring_wall(m, x0, x1, z0, z1, hole, mat, edge, depth=0.3, inside=None):
    """Facade (-Y) around a star-shaped hole: quads between the hole outline and the rectangle
    border along rays from the hole centre; broken masonry faces (`edge`) through the wall
    thickness; a dark interior plane behind."""
    cx = sum(p[0] for p in hole) / len(hole)
    cz = sum(p[1] for p in hole) / len(hole)

    def border(px, pz):
        dx, dz = px - cx, pz - cz
        ts = []
        if dx > 1e-6:
            ts.append((x1 - cx) / dx)
        if dx < -1e-6:
            ts.append((x0 - cx) / dx)
        if dz > 1e-6:
            ts.append((z1 - cz) / dz)
        if dz < -1e-6:
            ts.append((z0 - cz) / dz)
        t = min(ts)
        return (cx + dx * t, cz + dz * t)
    outer = [border(*p) for p in hole]
    n = len(hole)
    for i in range(n):
        j = (i + 1) % n
        a, b, c, d = hole[i], hole[j], outer[j], outer[i]
        m.poly([(a[0], 0, a[1]), (b[0], 0, b[1]), (c[0], 0, c[1]), (d[0], 0, d[1])], mat, (0, -1, 0))
        # Corner wedges where consecutive rays cross a rectangle corner.
        for (kx, kz) in ((x0, z0), (x1, z0), (x1, z1), (x0, z1)):
            ca = math.atan2(c[1] - cz, c[0] - cx)
            da = math.atan2(d[1] - cz, d[0] - cx)
            ka = math.atan2(kz - cz, kx - cx)
            if _between(da, ca, ka):
                m.poly([(c[0], 0, c[1]), (kx, 0, kz), (d[0], 0, d[1])], mat, (0, -1, 0))
        m.quad((a[0], 0, a[1]), (b[0], 0, b[1]), (b[0], depth, b[1]), (a[0], depth, a[1]), edge, (cx - (a[0] + b[0]) / 2, 0, cz - (a[1] + b[1]) / 2))
    xs = [p[0] for p in hole]
    zs = [p[1] for p in hole]
    if isinstance(inside, dict):
        # A lit room behind the hole: plaster back and side walls, floor boards, ceiling joists.
        room(m, inside, min(xs) - 0.6, max(xs) + 0.6, inside['floor'], inside['ceil'], depth)
    else:
        m.quad((min(xs) - 0.4, 1.2, min(zs) - 0.4), (max(xs) + 0.4, 1.2, min(zs) - 0.4), (max(xs) + 0.4, 1.2, max(zs) + 0.4), (min(xs) - 0.4, 1.2, max(zs) + 0.4), inside or edge, (0, -1, 0))


def room(m, M, x0, x1, z0, z1, y0=0.3, depth=2.6):
    """Interior seen through a hole or a blown window: back and side walls in sooted plaster,
    board floor with a charred patch, joists under the ceiling."""
    d = y0 + depth
    m.quad((x0, d, z0), (x1, d, z0), (x1, d, z1), (x0, d, z1), M['interior'], (0, -1, 0))
    m.quad((x0, y0, z0), (x1, y0, z0), (x1, d, z0), (x0, d, z0), M['boards'], (0, 0, 1))
    m.quad((x0, y0, z1), (x1, y0, z1), (x1, d, z1), (x0, d, z1), M['interior'], (0, 0, -1))
    m.quad((x0, y0, z0), (x0, d, z0), (x0, d, z1), (x0, y0, z1), M['interior'], (1, 0, 0))
    m.quad((x1, y0, z0), (x1, d, z0), (x1, d, z1), (x1, y0, z1), M['interior'], (-1, 0, 0))
    for k in range(3):
        x = x0 + (x1 - x0) * (k + 0.5) / 3
        m.box(x - 0.06, x + 0.06, y0, d, z1 - 0.2, z1, M['char'], skip='+z-y+y')


def _between(a, b, k):
    """Angle k strictly inside the ccw sweep a -> b (sweep < pi)."""
    span = (b - a) % (2 * math.pi)
    off = (k - a) % (2 * math.pi)
    return 1e-6 < off < span - 1e-6 and span < math.pi


def plinth(m, M, x0, x1, top=PL):
    m.box(x0, x1, -0.05, 0.0, SKIRT, top, M['stone'], skip='+y-x+x-z')


def string_course(m, M, x0, x1, z0, h=0.14):
    m.box(x0, x1, -0.03, 0.0, z0, z0 + h, M['course'], skip='+y-x+x-z')


# ---------------------------------------------------------------- house modules

def bay_upper(M, name='bay_upper'):
    m = Mesh(name)
    M = dict(M, wallmat=FP.render(f'r_{name}', sills=[(-0.6, 0.6, 0.68)], top=SH))
    string_course(m, M, -BW / 2, BW / 2, 0.0)
    m.wall(-BW / 2, BW / 2, 0.14, SH, [(-0.5, 0.5, 0.75, 2.3)], M['wallmat'])
    window_kit(m, M, -0.5, 0.5, 0.75, 2.3)
    return m


def bay_ground(M, name='bay_ground'):
    m = Mesh(name)
    M = dict(M, wallmat=FP.render(f'r_{name}', sills=[(-0.6, 0.6, PL + 0.83)], top=GH))
    plinth(m, M, -BW / 2, BW / 2)
    m.wall(-BW / 2, BW / 2, PL, GH, [(-0.5, 0.5, PL + 0.9, PL + 2.45)], M['wallmat'])
    window_kit(m, M, -0.5, 0.5, PL + 0.9, PL + 2.45)
    return m


def bay_door(M, name='bay_door'):
    m = Mesh(name)
    wm = FP.render(f'r_{name}', top=GH)
    x0, x1, z0, z1 = -0.55, 0.55, 0.36, 2.95
    plinth(m, M, -BW / 2, -0.75)
    plinth(m, M, 0.75, BW / 2)
    m.wall(-BW / 2, BW / 2, PL, GH, [(-0.75, 0.75, PL - 0.5, 3.2)], wm)
    m.box(x0, x1, -0.04, 0.0, z1, 3.2, M['stone'], skip='+y-x+x')
    m.quad((x0, -0.04, z0), (x1, -0.04, z0), (x1, 0.25, z0), (x0, 0.25, z0), M['stone'], (0, 0, 1))
    m.reveal(x0, x1, z0, z1, 0.29, wm, y=-0.04, bottom=False)
    m.quad((x0, 0.25, z0), (x1, 0.25, z0), (x1, 0.25, 2.56), (x0, 0.25, 2.56), M['door'], (0, -1, 0))
    m.quad((x0, 0.22, 2.62), (x1, 0.22, 2.62), (x1, 0.22, z1), (x0, 0.22, z1), M['glass'], (0, -1, 0))
    m.box(x0, x1, 0.18, 0.25, 2.56, 2.62, M['frame'], skip='+y-x+x')
    for xa, xb in ((-0.75, x0), (x1, 0.75)):
        m.box(xa, xb, -0.04, 0.0, z0, 3.2, M['stone'], skip='+y-z')
    m.box(-0.82, 0.82, -0.1, 0.0, 3.2, 3.36, M['stone'], skip='+y')
    m.box(-0.8, 0.8, -0.45, -0.04, SKIRT, 0.18, M['stone'], skip='+y-z')
    m.box(-0.7, 0.7, -0.26, -0.04, 0.18, z0, M['stone'], skip='+y-z')
    return m


def side_ground(M, name='side_ground'):
    m = Mesh(name)
    plinth(m, M, -BW / 2, BW / 2)
    m.wall(-BW / 2, BW / 2, PL, GH, [], FP.render(f'r_{name}', top=GH))
    return m


def side_upper(M, name='side_upper'):
    m = Mesh(name)
    M = dict(M, wallmat=FP.render(f'r_{name}', sills=[(-0.45, 0.45, 0.83)], top=SH))
    string_course(m, M, -BW / 2, BW / 2, 0.0)
    m.wall(-BW / 2, BW / 2, 0.14, SH, [(-0.35, 0.35, 0.9, 1.95)], M['wallmat'])
    window_kit(m, M, -0.35, 0.35, 0.9, 1.95, shutters=False, hood=False)
    return m


def band(M, name='band'):
    m = Mesh(name)
    m.wall(-BW / 2, BW / 2, 0.0, 1.0, [], FP.render(f'r_{name}', top=1.0, damp=0.0))
    return m




def roof_profile(y):
    """Roof surface height above the eaves line at depth y (nominal roof)."""
    return RH0 * (1 - abs(y) / (D0 / 2))


def roof_slopes(m, M, x0, x1, holes=()):
    """Both slopes (tiles) of a nominal roof between x0 and x1, fascia, soffit, gutter, ridge.
    `holes`: cells (i, j) of a 4 x 4 grid on the front slope to leave open."""
    t = 0.12
    edge = D0 / 2 + OH
    ze = -OH * RH0 / (D0 / 2)
    for s in (-1, 1):
        if s == -1 and holes:
            for i in range(4):
                for j in range(4):
                    if (i, j) in holes:
                        continue
                    xa, xb = x0 + (x1 - x0) * i / 4, x0 + (x1 - x0) * (i + 1) / 4
                    ya, yb = -edge + edge * j / 4, -edge + edge * (j + 1) / 4
                    za, zb = ze + (RH0 - ze) * j / 4 + t, ze + (RH0 - ze) * (j + 1) / 4 + t
                    m.quad((xa, ya, za), (xb, ya, za), (xb, yb, zb), (xa, yb, zb), M['tiles'], (0, -1, 1))
        else:
            m.quad((x0, s * edge, ze + t), (x1, s * edge, ze + t), (x1, 0, RH0 + t), (x0, 0, RH0 + t), M['tiles'], (0, s, 1))
        m.quad((x0, s * edge, ze - 0.1), (x1, s * edge, ze - 0.1), (x1, s * edge, ze + t), (x0, s * edge, ze + t), M['fascia'], (0, s, 0))
        m.quad((x0, s * edge, ze - 0.1), (x1, s * edge, ze - 0.1), (x1, s * D0 / 2, -0.1), (x0, s * D0 / 2, -0.1), M['soffit'], (0, 0, -1))
        gy = s * (edge + 0.12)
        m.box(x0, x1, min(gy, s * edge), max(gy, s * edge), ze - 0.2, ze - 0.06, M['zinc'], skip=('-y' if s > 0 else '+y') + '-x+x')
    m.quad((x0, -0.16, RH0 + t - 0.12), (x1, -0.16, RH0 + t - 0.12), (x1, 0, RH0 + t + 0.1), (x0, 0, RH0 + t + 0.1), M['ridge'], (0, -1, 1))
    m.quad((x0, 0.16, RH0 + t - 0.12), (x1, 0.16, RH0 + t - 0.12), (x1, 0, RH0 + t + 0.1), (x0, 0, RH0 + t + 0.1), M['ridge'], (0, 1, 1))


def roof_seg(M, name='roof_seg'):
    m = Mesh(name)
    roof_slopes(m, M, -BW / 2, BW / 2)
    return m




def chimney(M, name='chimney'):
    """Brick stack (base deep in the roof), corbelled cap, two clay pots; top at DIMS chimneyTop."""
    m = Mesh(name)
    m.box(-0.4, 0.4, -0.3, 0.3, -2.6, 2.0, M['brick'], skip='-z')
    m.box(-0.48, 0.48, -0.38, 0.38, 2.0, 2.2, M['brick'], skip='')
    for x in (-0.18, 0.18):
        m.cyl(x, 0, 2.2, 2.62, 0.13, 0.1, M['clay'], seg=7)
        m.poly([(x + 0.07 * math.cos(a), 0.07 * math.sin(a), 2.625) for a in [2 * math.pi * i / 6 for i in range(6)]], M['dark'], (0, 0, 1))
    return m


# ---------------------------------------------------------------- damaged house modules

def blown_window(m, M, x0, x1, z0, z1, seed):
    """Glass gone, frame partly left, one shutter hanging askew, the room behind lit."""
    m.reveal(x0, x1, z0, z1, 0.3, M['wallmat'])
    room(m, M, x0 - 0.5, x1 + 0.5, z0 - 0.85, z1 + 0.5)
    m.box(x0, x0 + 0.06, 0.11, 0.16, z0, z1 - 0.4, M['frame'], skip='+y-x')
    m.box(x0 - 0.1, x1 + 0.1, -0.07, 0.2, z0 - 0.07, z0, M['stone'], skip='+y')
    w = (x1 - x0) / 2
    r = random.Random(seed)
    tilt = 0.35 + 0.2 * r.random()
    hx, hz = x1 + 0.02, z1 - 0.02
    pts = [(hx, hz), (hx + w * math.cos(tilt), hz - w * math.sin(tilt)), (hx + w * math.cos(tilt) + (z1 - z0) * math.sin(tilt) * 0.9, hz - w * math.sin(tilt) - (z1 - z0) * math.cos(tilt) * 0.9),
           (hx + (z1 - z0) * math.sin(tilt) * 0.9, hz - (z1 - z0) * math.cos(tilt) * 0.9)]
    m.poly([(p[0], -0.08, p[1]) for p in pts], M['shut'], (0, -1, 0))


def bay_holed(M, name, ground, seed):
    """Damaged bay: window blown, a shell hole beside it through the masonry, scorch above."""
    m = Mesh(name)
    top = GH if ground else SH
    base = PL if ground else 0.14
    wz0, wz1 = (PL + 0.9, PL + 2.45) if ground else (0.75, 2.3)
    wm = FP.render(f'r_{name}', top=top, patch=0.65, scorch=(-0.2, wz1 + 0.2, 1.5))
    M = dict(M, wallmat=wm)
    if ground:
        plinth(m, M, -BW / 2, BW / 2)
    else:
        string_course(m, M, -BW / 2, BW / 2, 0.0)
    # Facade right of the hole strip, with the window; the strip left of x = -0.62 is holed.
    m.wall(-0.62, BW / 2, base, top, [(-0.5, 0.5, wz0, wz1)], wm)
    blown_window(m, M, -0.5, 0.5, wz0, wz1, seed)
    cz = (wz0 + wz1) / 2 + 0.2
    hole = ragged(-1.05, cz, 0.34, 0.55, 9, seed)
    ring_wall(m, -BW / 2, -0.62, base, top, hole, wm, M['broken'], inside=dict(M, floor=base + 0.05, ceil=top - 0.1))
    return m


# ---------------------------------------------------------------- house roof, damaged

def roof_seg_d(M, name='roof_seg_d'):
    """Front slope holed (tiles stripped to battens and charred rafters), attic dark below."""
    m = Mesh(name)
    holes = {(1, 1), (2, 1), (1, 2), (2, 2), (2, 3), (0, 2), (3, 1), (1, 3)}
    roof_slopes(m, M, -BW / 2, BW / 2, holes=holes)
    edge = D0 / 2 + OH
    ze = -OH * RH0 / (D0 / 2)
    for i in (0.0, 0.5):
        x = -BW / 2 + BW * (0.3 + i * 0.8)
        y0, y1 = -edge * 0.75, -0.05
        z0, z1 = ze + (RH0 - ze) * 0.25, RH0
        m.quad((x - 0.05, y0, z0), (x + 0.05, y0, z0), (x + 0.05, y1, z1), (x - 0.05, y1, z1), M['char'], (0, -1, 1))
    for j in (1.4, 2.0, 2.6):
        y = -edge * (1 - (j - ze) / (RH0 - ze))
        m.quad((-BW / 4, y - 0.03, j + 0.05), (BW / 4, y - 0.03, j + 0.05), (BW / 4, y + 0.03, j + 0.08), (-BW / 4, y + 0.03, j + 0.08), M['wood'], (0, -1, 1))
    m.quad((-BW / 2, -D0 / 2, 0.0), (BW / 2, -D0 / 2, 0.0), (BW / 2, 0.5, 0.0), (-BW / 2, 0.5, 0.0), M['boards'], (0, 0, 1))
    m.quad((-BW / 2, 0.0, RH0), (BW / 2, 0.0, RH0), (BW / 2, D0 / 2, 0.0), (-BW / 2, D0 / 2, 0.0), M['char'], (0, -1, -1))
    return m


# ---------------------------------------------------------------- ruins







# ---------------------------------------------------------------- apartment block

def blk_ground(M, name='blk_ground', damaged=False, seed=13):
    """Shop front in a rusticated ground floor: stall riser, glazing with bars, fascia and cap."""
    m = Mesh(name)
    x0, x1, z0, z1 = -1.25, 1.25, 0.15, 3.35
    m.box(-BBW / 2, BBW / 2, -0.06, 0.0, SKIRT, 0.15, M['stone'], skip='+y-x+x-z')
    m.wall(-BBW / 2, BBW / 2, 0.15, BGH, [(x0, x1, z0, z1)], M['rust'])
    m.reveal(x0, x1, z0, z1, 0.25, M['shop'])
    m.quad((x0, 0.2, z0), (x1, 0.2, z0), (x1, 0.2, 0.85), (x0, 0.2, 0.85), M['shop'], (0, -1, 0))
    if damaged:
        m.quad((x0, 1.2, 0.85), (x1, 1.2, 0.85), (x1, 1.2, z1), (x0, 1.2, z1), M['dark'], (0, -1, 0))
        m.quad((x0, 0.25, 0.85), (x1, 0.25, 0.85), (x1, 1.2, 0.85), (x0, 1.2, 0.85), M['rubble'], (0, 0, 1))
        r = random.Random(seed)
        a = 0.25 + 0.15 * r.random()
        m.poly([(-1.4, -0.14, 4.05), (-1.4 + 2.8 * math.cos(a), -0.14, 4.05 - 2.8 * math.sin(a)), (-1.4 + 2.8 * math.cos(a), -0.14, 3.45 - 2.8 * math.sin(a)), (-1.4, -0.14, 3.45)], M['shop'], (0, -1, 0))
    else:
        m.quad((x0, 0.2, 0.85), (x1, 0.2, 0.85), (x1, 0.2, z1), (x0, 0.2, z1), M['glass'], (0, -1, 0))
        for x in (-0.42, 0.42):
            m.box(x - 0.03, x + 0.03, 0.15, 0.2, 0.85, z1, M['shop'], skip='+y-z+z')
        m.box(x0, x1, 0.15, 0.2, 2.75, 2.81, M['shop'], skip='+y-x+x')
        m.box(-1.4, 1.4, -0.12, 0.0, 3.45, 4.05, M['shop'], skip='+y')
    m.box(-1.48, 1.48, -0.2, 0.0, 4.05, 4.18, M['stone'], skip='+y')
    for xa, xb in ((-1.45, x0), (x1, 1.45)):
        m.box(xa, xb, -0.06, 0.0, z0, 3.45, M['shop'], skip='+y-z+z')
    return m


def blk_door(M, name='blk_door'):
    """Arched entrance in the rusticated ground floor: recessed double door, fanlight, keystone."""
    m = Mesh(name)
    m.box(-BBW / 2, BBW / 2, -0.06, 0.0, SKIRT, 0.3, M['stone'], skip='+y-x+x-z')
    pts = m.arch_wall(-BBW / 2, BBW / 2, 0.3, BGH, -0.75, 0.75, 0.3, 2.65, 0.74, M['rust'], seg=8)
    d = 0.45
    m.reveal(-0.75, 0.75, 0.3, 2.65, d, M['rust'], bottom=False)
    for (ax, az), (bx, bz) in zip(pts, pts[1:]):
        m.quad((ax, 0, az), (bx, 0, bz), (bx, d, bz), (ax, d, az), M['rust'], (0, 0, -1))
    m.quad((-0.75, d, 0.3), (0.75, d, 0.3), (0.75, d, 2.6), (-0.75, d, 2.6), M['door'], (0, -1, 0))
    m.poly([(x, d, z) for x, z in pts], M['glass'], (0, -1, 0))
    m.box(-0.75, 0.75, d - 0.06, d, 2.6, 2.68, M['frame'], skip='+y-x+x')
    m.box(-0.16, 0.16, -0.08, 0.0, 3.25, 3.6, M['stone'], skip='+y')
    m.box(-0.95, 0.95, -0.4, 0.0, SKIRT, 0.15, M['stone'], skip='+y-z')
    m.box(-0.85, 0.85, -0.2, 0.0, 0.15, 0.3, M['stone'], skip='+y-z')
    return m


def blk_upper(M, name='blk_upper'):
    """Tall sash window with a stone architrave and hood, sill on brackets; a balconette with
    railings as set 1."""
    m = Mesh(name)
    wm = FP.render(f'r_{name}', sills=[(-0.7, 0.7, 0.58)], top=BSH)
    M = dict(M, wallmat=wm)
    x0, x1, z0, z1 = -0.6, 0.6, 0.65, 2.65
    m.wall(-BBW / 2, BBW / 2, 0.0, BSH, [(-0.75, 0.75, z0, z1 + 0.15)], wm)
    window_kit(m, M, x0, x1, z0, z1, depth=0.22, shutters=False, hood=False)
    for xa, xb in ((-0.75, x0), (x1, 0.75)):
        m.box(xa, xb, -0.05, 0.0, z0, z1 + 0.15, M['stone'], skip='+y-z')
    m.box(-0.75, 0.75, -0.05, 0.0, z1, z1 + 0.15, M['stone'], skip='+y-x+x')
    m.box(-0.88, 0.88, -0.16, 0.0, z1 + 0.15, z1 + 0.32, M['stone'], skip='+y')
    for x in (-0.6, 0.6):
        m.box(x - 0.06, x + 0.06, -0.1, 0.0, z0 - 0.3, z0 - 0.08, M['stone'], skip='+y')
    rail = M['iron']
    m.box(-0.85, 0.85, -0.42, 0.0, z0 - 0.12, z0 - 0.02, M['stone'], skip='+y', var=1)
    m.box(-0.8, 0.8, -0.4, -0.36, z0 + 0.85, z0 + 0.9, rail, skip='+y', var=1)
    for k in range(7):
        x = -0.78 + k * 0.26
        m.box(x - 0.012, x + 0.012, -0.39, -0.37, z0 - 0.02, z0 + 0.85, rail, skip='+y-z+z', var=1)
    return m


def blk_upper_d(M, name='blk_upper_d', seed=17):
    m = Mesh(name)
    wm = FP.render(f'r_{name}', top=BSH, patch=0.6, scorch=(0.0, 2.9, 1.6))
    M = dict(M, wallmat=wm)
    x0, x1, z0, z1 = -0.6, 0.6, 0.65, 2.65
    m.wall(-0.75, BBW / 2, 0.0, BSH, [(-0.75, 0.75, z0, z1 + 0.15)], wm)
    blown_window(m, M, x0, x1, z0, z1, seed)
    for xa, xb in ((x1, 0.75),):
        m.box(xa, xb, -0.05, 0.0, z0, z1 + 0.15, M['stone'], skip='+y-z')
    hole = ragged(-1.15, 1.9, 0.3, 0.6, 9, seed)
    ring_wall(m, -BBW / 2, -0.75, 0.0, BSH, hole, wm, M['broken'], inside=dict(M, floor=0.05, ceil=BSH - 0.1))
    return m


def blk_cornice(M, name='blk_cornice'):
    m = Mesh(name)
    m.wall(-BBW / 2, BBW / 2, 0.0, 0.55, [], FP.render(f'r_{name}', top=0.55, damp=0.0))
    for k, (dy, z0, z1) in enumerate(((-0.12, 0.55, 0.7), (-0.28, 0.7, 0.85), (-0.45, 0.85, CORNICE))):
        m.box(-BBW / 2, BBW / 2, dy, 0.0, z0, z1, M['course'], skip='+y-x+x' + ('' if k == 0 else ''))
    return m


def dormer(M, name='dormer'):
    """Gabled dormer: front wall at Y = 0 (base on the roof surface), cheeks running back into a
    roof of slope DORMER_SLOPE, window, small tiled roof."""
    m = Mesh(name)
    # Untinted (roof modules tint their R channel with the roof colour): a pale grey render.
    wm = FP.render(f'r_{name}', top=1.6, damp=0.0, tinted=False, base=(0.42, 0.41, 0.39))
    M = dict(M, wallmat=wm)
    hw, h, back = 0.75, 1.6, 1.75
    m.wall(-hw, hw, 0.0, h, [(-0.42, 0.42, 0.3, 1.35)], wm)
    window_kit(m, M, -0.42, 0.42, 0.3, 1.35, depth=0.15, shutters=False, hood=False)
    for s in (-1, 1):
        x = s * hw
        m.poly([(x, 0, 0), (x, 0, h), (x, back, h), (x, back, back * DORMER_SLOPE - 0.2)], wm, (s, 0, 0))
    m.poly([(-hw, 0, h), (hw, 0, h), (0, 0, h + 0.65)], wm, (0, -1, 0))
    for s in (-1, 1):
        m.quad((s * (hw + 0.15), -0.15, h - 0.08), (0, -0.15, h + 0.72), (0, back, h + 0.72), (s * (hw + 0.15), back, h - 0.08), M['tiles'], (s, 0, 1.2))
    return m


def build_all(M):
    """All town modules (with the roof and ruin modules): {name: Mesh}, atlas tile sizes."""
    import roof_modules as R
    import ruin_modules as U
    mods = {
        'bay_ground': bay_ground(M), 'bay_door': bay_door(M), 'bay_upper': bay_upper(M),
        'side_ground': side_ground(M), 'side_upper': side_upper(M), 'band': band(M),
        'roof_seg': roof_seg(M), 'chimney': chimney(M),
        'bay_ground_d': bay_holed(M, 'bay_ground_d', True, 21), 'bay_upper_d': bay_holed(M, 'bay_upper_d', False, 23), 'roof_seg_d': roof_seg_d(M),
        'blk_ground': blk_ground(M), 'blk_ground_d': blk_ground(M, 'blk_ground_d', damaged=True), 'blk_door': blk_door(M),
        'blk_upper': blk_upper(M), 'blk_upper_d': blk_upper_d(M), 'blk_cornice': blk_cornice(M), 'dormer': dormer(M),
    }
    big = {'bay_ground', 'bay_door', 'bay_upper', 'bay_ground_d', 'bay_upper_d', 'roof_seg', 'roof_seg_d',
           'blk_ground', 'blk_ground_d', 'blk_door', 'blk_upper', 'blk_upper_d'}
    tiles = [(k, 512, 512) if k in big else (k, 256, 256) for k in mods]
    for sub in (R, U):
        m2, t2 = sub.build_all(M)
        mods.update(m2)
        tiles += t2
    return mods, tiles


# Modules raised during the bake so the ground plane's occlusion only reaches ground-floor modules.
UPPER = {'bay_upper', 'bay_upper_d', 'side_upper', 'band', 'roof_seg', 'roof_seg_d', 'chimney',
         'blk_upper', 'blk_upper_d', 'blk_cornice', 'dormer', 'roof_end', 'hip_end', 'mansard_seg', 'mansard_end',
         'flat_roof', 'blk_parapet', 'cross_gable', 'ruin_floor'}
