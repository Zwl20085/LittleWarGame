"""
Factory kit modules (5.0 Phase 5, stage 1): a brick workshop with pilastered bays and tall
segmental-arched steel windows, a loading-door bay, a north-light sawtooth roof tooth and a tall
brick chimney, each intact and damaged, plus factory ruins (wall stubs, a fallen roof truss).
Original generic period industrial design. Same axes as town_modules: walls face -Y.
"""
import math
import random

import facadepaint as FP
from buildkit import Mesh
from town_modules import ragged, ring_wall, room

FW, FH, FPL, SKIRT = 3.84, 10.5, 0.6, -0.8         # bay width, wall height, plinth, skirt
TW, TD, TH = 6.4, 15.0, 3.0                       # sawtooth: tooth width, depth, height
CHIMNEY = 27.4                                    # nominal chimney height (base to cap)
DIMS = dict(bay=FW, height=FH, plinth=FPL, skirt=SKIRT, tooth=TW, toothDepth=TD, toothRise=TH, chimney=CHIMNEY)
WIN = (-1.25, 1.25, 1.8, 7.8, 0.7)                # opening x0, x1, sill, springing, arch rise


def materials():
    return dict(
        brick=FP.brick('f_brick', scale=1.0, damp=0.8, photo_slug='factory_brick'), blue=FP.brick('f_blue', base=(0.07, 0.065, 0.07), damp=0.3),
        cbrick=FP.brick('f_chimney', soot=(20.0, 27.4), photo_slug='factory_brick'), broken=FP.brick('f_broken', base=(0.26, 0.12, 0.07), photo_slug='red_brick_plaster_patch_02'),
        stone=FP.stone('f_stone', block=(0.8, 0.25), base=(0.38, 0.36, 0.32)),
        glass=FP.glass('f_glass', dirt=1.0, panes=(0.42, 0.5)), sheet=FP.sheet('f_sheet'),
        steel=FP.flat('f_steel', (0.035, 0.035, 0.034), rough=0.6, bump=0.2), rust=FP.flat('f_rust', (0.1, 0.045, 0.02), rough=0.85, bump=0.4),
        door=FP.paint('f_door', planks=0.2, peel=0.7), zinc=FP.flat('f_zinc', (0.2, 0.2, 0.2), rough=0.5),
        dark=FP.flat('f_dark', (0.012, 0.011, 0.01), rough=0.95), char=FP.char('f_char'), rubble=FP.rubble('f_rubble'),
        interior=FP.interior('f_interior', soot=0.8), boards=FP.boards('f_boards', char_amount=0.6),
    )


def piers_and_bands(m, M, top=FH, gap=None):
    """Half-piers at both bay edges, blue-brick plinth (open over `gap` (x0, x1)), corbelled band
    and coping at the top."""
    for xa, xb, side in ((-FW / 2, -FW / 2 + 0.3, '-x'), (FW / 2 - 0.3, FW / 2, '+x')):
        m.box(xa, xb, -0.15, 0.0, FPL, top - 0.6, M['brick'], skip='+y-z+z' + side)
    # Each run skips its faces against a neighbouring bay; ends facing a door gap stay.
    runs = [(-FW / 2, gap[0], '-x'), (gap[1], FW / 2, '+x')] if gap else [(-FW / 2, FW / 2, '-x+x')]
    for xa, xb, hidden in runs:
        m.box(xa, xb, -0.2, 0.0, SKIRT, FPL, M['blue'], skip='+y-z' + hidden)
    m.box(-FW / 2, FW / 2, -0.15, 0.0, top - 0.6, top - 0.42, M['brick'], skip='+y-x+x')
    m.box(-FW / 2, FW / 2, -0.26, 0.0, top - 0.42, top - 0.26, M['brick'], skip='+y-x+x')
    m.box(-FW / 2, FW / 2, -0.08, 0.35, top - 0.1, top, M['stone'], skip='+y-x+x-z')


def arch_window(m, M, glass=True):
    """Segmental-arched opening with brick reveal and soffit, header ring, sloped sill and steel
    glazing (a transom bar, a mullion)."""
    x0, x1, sill, spring, rise = WIN
    d = 0.35
    pts = m.arch_wall(-FW / 2, FW / 2, FPL, FH, x0, x1, sill, spring, rise, M['brick'], seg=8)
    m.reveal(x0, x1, sill, spring, d, M['brick'], bottom=False)
    for (ax, az), (bx, bz) in zip(pts, pts[1:]):
        m.quad((ax, 0, az), (bx, 0, bz), (bx, d, bz), (ax, d, az), M['brick'], (0, 0, -1))
    cx, half = (x0 + x1) / 2, (x1 - x0) / 2
    outer = Mesh.arch_points(cx, half + 0.24, spring, rise + 0.24, 8)
    for (ia, ib), (oa, ob) in zip(zip(pts, pts[1:]), zip(outer, outer[1:])):
        m.quad((ia[0], -0.04, ia[1]), (ib[0], -0.04, ib[1]), (ob[0], -0.04, ob[1]), (oa[0], -0.04, oa[1]), M['brick'], (0, -1, 0))
        m.quad((oa[0], -0.04, oa[1]), (ob[0], -0.04, ob[1]), (ob[0], 0.0, ob[1]), (oa[0], 0.0, oa[1]), M['brick'], (0, 0, 1))
    m.quad((x0 - 0.1, -0.12, sill), (x1 + 0.1, -0.12, sill), (x1 + 0.1, 0.1, sill + 0.12), (x0 - 0.1, 0.1, sill + 0.12), M['stone'], (0, -1, 1))
    if glass:
        m.poly([(x0, 0.3, sill)] + [(x, 0.3, z) for x, z in pts] + [(x1, 0.3, sill)], M['glass'], (0, -1, 0))
        m.box(x0, x1, 0.22, 0.3, 5.0, 5.12, M['steel'], skip='+y-x+x')
        m.box(cx - 0.04, cx + 0.04, 0.24, 0.3, sill, spring + rise, M['steel'], skip='+y-z+z')


def fac_bay(M, name='fac_bay'):
    m = Mesh(name)
    piers_and_bands(m, M)
    arch_window(m, M)
    return m


def fac_bay_d(M, name='fac_bay_d', seed=31):
    """Glazing blown out, a mullion bent, a shell hole through the wall under the sill, soot
    streaming up from the arch."""
    m = Mesh(name)
    Md = dict(M, brick=FP.brick('f_brick_d', soot=(6.5, 9.5), damp=0.8, photo_slug='factory_brick'))
    piers_and_bands(m, Md)
    x0, x1, sill, spring, rise = WIN
    pts = Mesh.arch_points((x0 + x1) / 2, (x1 - x0) / 2, spring, rise, 8)
    # The opening's column is open top to bottom: the arch fill above, the holed apron below.
    m.wall(-FW / 2, FW / 2, FPL, FH, [(x0, x1, FPL, FH)], Md['brick'])
    for (ax, az), (bx, bz) in zip(pts, pts[1:]):
        m.quad((ax, 0, az), (bx, 0, bz), (bx, 0, FH), (ax, 0, FH), Md['brick'], (0, -1, 0))
        m.quad((ax, 0, az), (bx, 0, bz), (bx, 0.35, bz), (ax, 0.35, az), Md['brick'], (0, 0, -1))
    m.reveal(x0, x1, sill, spring, 0.35, Md['brick'], bottom=False)
    hole = ragged(-0.3, 1.2, 0.55, 0.4, 9, seed)
    ring_wall(m, x0, x1, FPL, sill, hole, Md['brick'], Md['broken'], inside=dict(Md, floor=0.05, ceil=sill + 2.5))
    m.quad((x0 - 0.1, -0.12, sill), (x1 + 0.1, -0.12, sill), (x1 + 0.1, 0.1, sill + 0.12), (x0 - 0.1, 0.1, sill + 0.12), Md['stone'], (0, -1, 1))
    _blown(m, Md, WIN, pts, seed)
    return m


def _blown(m, M, win, pts, seed):
    x0, x1, sill, spring, rise = win
    room(m, M, x0 - 0.6, x1 + 0.6, 0.05, spring + rise + 0.6, y0=0.35, depth=4.0)
    r = random.Random(seed)
    a = 0.3 + 0.3 * r.random()
    bx, bz = x0 + 0.2, 5.0
    m.quad((bx, 0.24, bz), (bx + 1.6 * math.cos(a), 0.24, bz - 1.6 * math.sin(a)), (bx + 1.6 * math.cos(a), 0.24, bz - 1.6 * math.sin(a) + 0.1), (bx, 0.24, bz + 0.1), M['steel'], (0, -1, 0))
    for k in range(5):
        px, pz = x0 + 0.15 + r.random() * (x1 - x0 - 0.5), sill + 0.3 + r.random() * 5.0
        s = 0.15 + 0.25 * r.random()
        m.poly([(px, 0.3, pz), (px + s, 0.3, pz + s * 0.3), (px + s * 0.4, 0.3, pz + s * 1.2)], M['glass'], (0, -1, 0))


def fac_door(M, name='fac_door'):
    """Loading bay: a timber sliding door under a steel lintel, a small window above."""
    m = Mesh(name)
    dx0, dx1, dz1 = -1.45, 1.45, 5.0
    wx0, wx1, wz0, wz1 = -0.9, 0.9, 6.4, 8.4
    piers_and_bands(m, M, gap=(dx0, dx1))
    m.wall(-FW / 2, FW / 2, FPL, FH, [(dx0, dx1, FPL - 1, dz1)], M['brick'])
    m.reveal(dx0, dx1, 0.0, dz1, 0.3, M['brick'], bottom=False)
    m.quad((dx0, 0.25, 0.0), (dx1, 0.25, 0.0), (dx1, 0.25, dz1), (dx0, 0.25, dz1), M['door'], (0, -1, 0))
    m.box(dx0 - 0.2, dx1 + 0.2, -0.1, 0.0, dz1, dz1 + 0.35, M['steel'], skip='+y')
    m.box(dx0 - 0.4, dx1 + 0.4, -0.18, -0.1, dz1 + 0.05, dz1 + 0.15, M['rust'], skip='+y')
    m.quad((dx0 - 0.3, -0.25, 0.0), (dx1 + 0.3, -0.25, 0.0), (dx1 + 0.3, 0.25, 0.0), (dx0 - 0.3, 0.25, 0.0), M['stone'], (0, 0, 1))
    m.quad((wx0, -0.005, wz0), (wx1, -0.005, wz0), (wx1, -0.005, wz1), (wx0, -0.005, wz1), M['glass'], (0, -1, 0))
    m.box(wx0 - 0.12, wx1 + 0.12, -0.1, 0.0, wz0 - 0.12, wz0, M['stone'], skip='+y')
    m.box(wx0 - 0.15, wx1 + 0.15, -0.06, 0.0, wz1, wz1 + 0.3, M['brick'], skip='+y')
    return m


def saw(m, M, holes=(), glazing=True):
    """One north-light tooth: corrugated slope rising along +X, vertical glazing at X = TW facing
    +X, valley gutter at X = 0, brick end infills with coping at Y = -+TD/2."""
    for i in range(3):
        for j in range(4):
            if (i, j) in holes:
                continue
            xa, xb = TW * i / 3 * 0.98, TW * (i + 1) / 3 * 0.98
            ya, yb = -TD / 2 + TD * j / 4, -TD / 2 + TD * (j + 1) / 4
            za, zb = TH * xa / (TW * 0.98), TH * xb / (TW * 0.98)
            m.quad((xa, ya, za), (xb, ya, zb), (xb, yb, zb), (xa, yb, za), M['sheet'], (-TH, 0, TW))
    if glazing:
        m.quad((TW * 0.98, -TD / 2, 0.25), (TW * 0.98, TD / 2, 0.25), (TW * 0.98, TD / 2, TH - 0.1), (TW * 0.98, -TD / 2, TH - 0.1), M['glass'], (1, 0, 0))
    else:
        m.quad((TW * 0.9, -TD / 2, 0.0), (TW * 0.9, TD / 2, 0.0), (TW * 0.9, TD / 2, TH), (TW * 0.9, -TD / 2, TH), M['dark'], (1, 0, 0))
    m.box(TW * 0.98 - 0.08, TW, -TD / 2, TD / 2, TH - 0.12, TH + 0.05, M['zinc'], skip='-y+y')
    m.box(TW * 0.98 - 0.05, TW, -TD / 2, TD / 2, 0.1, 0.25, M['steel'], skip='-y+y-z')
    m.box(0.0, 0.4, -TD / 2, TD / 2, -0.15, 0.08, M['zinc'], skip='-y+y-z')
    for s in (-1, 1):
        y = s * TD / 2
        m.poly([(0, y, -0.1), (TW, y, -0.1), (TW, y, TH)], M['brick'], (0, s, 0))
        m.quad((0, y, 0.0), (TW, y, TH), (TW, y + s * 0.25, TH + 0.12), (0, y + s * 0.25, 0.12), M['stone'], (-TH, 0, TW))


def fac_saw(M, name='fac_saw'):
    m = Mesh(name)
    saw(m, M)
    return m


def fac_saw_d(M, name='fac_saw_d'):
    """Glazing shattered and sheets blown off one bay, purlins and a truss showing, dark below."""
    m = Mesh(name)
    holes = {(1, 1), (1, 2), (2, 2), (0, 2)}
    saw(m, M, holes=holes, glazing=False)
    for k in range(4):
        x = TW * (0.15 + 0.22 * k)
        z = TH * x / TW
        m.quad((x - 0.06, -TD / 4, z - 0.05), (x + 0.06, -TD / 4, z - 0.05), (x + 0.06, TD / 4, z - 0.05), (x - 0.06, TD / 4, z - 0.05), M['rust'], (0, 0, 1))
    m.quad((0.2, -0.1, 0.0), (TW * 0.95, -0.1, TH - 0.2), (TW * 0.95, 0.1, TH - 0.2), (0.2, 0.1, 0.0), M['steel'], (-TH, 0, TW))
    m.quad((0.0, -TD / 2, -0.4), (TW, -TD / 2, -0.4), (TW, TD / 2, -0.4), (0.0, TD / 2, -0.4), M['dark'], (0, 0, 1))
    return m


def fac_chimney(M, name='fac_chimney'):
    """Square brick base with a stone cap, tapered octagonal shaft with oversailing bands, a
    corbelled head with an iron band; soot toward the top. Base at z = 0, cap at CHIMNEY."""
    m = Mesh(name)
    m.box(-1.6, 1.6, -1.6, 1.6, SKIRT, 4.0, M['cbrick'], skip='-z+z')
    m.box(-1.75, 1.75, -1.75, 1.75, 4.0, 4.3, M['stone'], skip='-z')
    m.cyl(0, 0, 4.3, 26.3, 1.25, 0.82, M['cbrick'], seg=8, cap=False)
    for z, r in ((12.0, 1.13), (20.0, 0.98)):
        m.cyl(0, 0, z, z + 0.35, r, r - 0.01, M['cbrick'], seg=8)
    m.cyl(0, 0, 26.3, 26.9, 0.95, 1.0, M['cbrick'], seg=8, cap=False)
    m.cyl(0, 0, 26.9, 27.15, 1.0, 1.0, M['rust'], seg=8, cap=False)
    m.cyl(0, 0, 27.15, CHIMNEY, 0.92, 0.92, M['cbrick'], seg=8, cap=False)
    m.poly([(0.92 * math.cos(a), 0.92 * math.sin(a), CHIMNEY) for a in [2 * math.pi * i / 8 for i in range(8)]], M['dark'], (0, 0, 1))
    return m


def fac_ruin(M, name='fac_ruin', seed=41):
    """Brick wall stub of a factory bay: jagged top, the window breach, sooted inside; nominal
    7 m (the layout scales it per bay)."""
    m = Mesh(name)
    r = random.Random(seed)
    th = 0.45
    xs = [-FW / 2 + FW * i / 8 for i in range(9)]
    tops = [(x, 5.0 + 2.2 * r.random() if abs(x) > 1.3 else 1.9 + 0.4 * r.random()) for x in xs]
    tops[0], tops[-1] = (xs[0], 7.0), (xs[-1], 6.2)
    m.box(-FW / 2, FW / 2, -0.2, 0.0, SKIRT, FPL, M['blue'], skip='+y-x+x-z')
    Mr = FP.brick('f_brick_r', soot=(3.0, 7.0), damp=0.8)
    for (ax, az), (bx, bz) in zip(tops, tops[1:]):
        m.quad((ax, 0, FPL), (bx, 0, FPL), (bx, 0, bz), (ax, 0, az), Mr, (0, -1, 0))
        m.quad((ax, th, FPL), (bx, th, FPL), (bx, th, bz), (ax, th, az), M['char'], (0, 1, 0))
        m.quad((ax, 0, az), (bx, 0, bz), (bx, th, bz), (ax, th, az), M['broken'], (0, 0, 1))
    for x, z in (tops[0], tops[-1]):
        s = -1 if x < 0 else 1
        m.quad((x, 0, SKIRT), (x, th, SKIRT), (x, th, z), (x, 0, z), M['broken'], (s, 0, 0))
    return m


def fac_truss(M, name='fac_truss', seed=43):
    """A fallen roof truss: top chords, bottom chord and diagonals of rusted angle, one end on the
    wall head, the other in the rubble (X along the building depth, nominal TD)."""
    m = Mesh(name)
    r = random.Random(seed)
    L = TD
    drop = 4.0 + r.random()

    def bar(a, b, w=0.12):
        ax, az = a
        bx, bz = b
        dx, dz = bx - ax, bz - az
        n = math.hypot(dx, dz) or 1
        nx, nz = -dz / n * w, dx / n * w
        m.quad((ax, -w, az), (bx, -w, bz), (bx + nx, -w, bz + nz), (ax + nx, -w, az + nz), M['rust'], (0, -1, 0))
        m.quad((ax + nx, -w, az + nz), (bx + nx, -w, bz + nz), (bx + nx, w, bz + nz), (ax + nx, w, az + nz), M['rust'], (nx, 0, nz))

    def at(x, z):
        return (x, z - drop * x / L)
    bar(at(0, 0), at(L, 0))
    bar(at(0, 0), at(L / 2, 2.6))
    bar(at(L / 2, 2.6), at(L, 0))
    for k in range(1, 6):
        x = L * k / 6
        top = 2.6 * (1 - abs(x - L / 2) / (L / 2))
        bar(at(x, 0), at(x, top), 0.06)
    return m


def build_all(M):
    mods = {
        'fac_bay': fac_bay(M), 'fac_bay_d': fac_bay_d(M), 'fac_door': fac_door(M), 'fac_saw': fac_saw(M),
        'fac_saw_d': fac_saw_d(M), 'fac_chimney': fac_chimney(M), 'fac_ruin': fac_ruin(M), 'fac_truss': fac_truss(M),
    }
    tiles = [('fac_bay', 512, 1024), ('fac_bay_d', 512, 1024), ('fac_chimney', 256, 1024), ('fac_door', 512, 512),
             ('fac_saw', 512, 512), ('fac_saw_d', 512, 512), ('fac_ruin', 512, 512), ('fac_truss', 256, 256)]
    return mods, tiles


UPPER = {'fac_saw', 'fac_saw_d', 'fac_truss'}
