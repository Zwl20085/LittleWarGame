"""
Landmark kit (5.0 Phase 5, stage 2): a parish church (nave bays with tall round-arched windows
between buttresses; a west tower of base, belfry and spire) and a barn (boarded bays on a stone
plinth, a big plank door, a boarded gable with a loft door). Generic central-European designs.
Frames as town_modules (walls face -Y, X along the wall); tower pieces are square, centred on the
origin, the front (-Y) is the west face with the door.
"""
import math

import facadepaint as FP
from buildkit import Mesh
from town_modules import D0, OH, RH0, SKIRT, VG, roof_slopes

CBW, CWALL = 3.6, 9.0               # nave bay width, nave wall height
TS, TB, TBF, TSP = 5.0, 8.0, 5.0, 14.0   # tower side, base, belfry, spire heights
BARN_BAY, BARN_WALL = 3.0, 4.5
DIMS = dict(churchBay=CBW, churchWall=CWALL, towerSide=TS, towerBase=TB, belfry=TBF, spire=TSP, barnBay=BARN_BAY, barnWall=BARN_WALL)


def materials(M):
    return dict(
        M,
        crender=FP.render('r_church', sills=[(-0.8, 0.8, 2.15)], top=CWALL),
        cglass=FP.glass('c_glass', dirt=0.6, panes=(0.18, 0.24)),
        spire=FP.tiles('spire', moss=0.3, slate=True),
        gold=FP.flat('gold', (0.45, 0.33, 0.1), rough=0.35),
        clock=FP.flat('clock', (0.6, 0.58, 0.52), rough=0.5),
        louvre=FP.paint('louvre', tinted=False, base=(0.12, 0.1, 0.08), slats=0.12, peel=0.3),
        barnwood=FP.paint('barnwood', tinted=False, base=(0.17, 0.14, 0.11), planks=0.2, peel=0.0),
        barndoor=FP.paint('barndoor', planks=0.16, peel=0.6),
    )


def arch_ring(m, cx, half, spring, rise, width, mat, y=-0.04, seg=8):
    inner = Mesh.arch_points(cx, half, spring, rise, seg)
    outer = Mesh.arch_points(cx, half + width, spring, rise + width, seg)
    for (ia, ib), (oa, ob) in zip(zip(inner, inner[1:]), zip(outer, outer[1:])):
        m.quad((ia[0], y, ia[1]), (ib[0], y, ib[1]), (ob[0], y, ob[1]), (oa[0], y, oa[1]), mat, (0, -1, 0))
    return inner


def church_bay(M, name='church_bay'):
    """Nave bay: render wall on a stone plinth, a tall round-arched window with leaded glazing
    and a stone surround, a stepped buttress at the left edge, eaves course."""
    m = Mesh(name)
    w = M['crender']
    hw = CBW / 2
    x0, x1, sill, spring = -0.7, 0.7, 2.2, 6.5
    m.box(-hw, hw, -0.08, 0.0, SKIRT, 0.7, M['stone'], skip='+y-x+x-z')
    pts = m.arch_wall(-hw, hw, 0.7, CWALL, x0, x1, sill, spring, 0.7, w, seg=8)
    m.reveal(x0, x1, sill, spring, 0.45, w, bottom=True)
    for (ax, az), (bx, bz) in zip(pts, pts[1:]):
        m.quad((ax, 0, az), (bx, 0, bz), (bx, 0.45, bz), (ax, 0.45, az), w, (0, 0, -1))
    m.poly([(x0, 0.4, sill)] + [(x, 0.4, z) for x, z in pts] + [(x1, 0.4, sill)], M['cglass'], (0, -1, 0))
    arch_ring(m, 0.0, 0.7, spring, 0.7, 0.18, M['stone'])
    for xa, xb in ((x0 - 0.18, x0), (x1, x1 + 0.18)):
        m.box(xa, xb, -0.04, 0.0, sill, spring, M['stone'], skip='+y-z+z')
    m.box(x0 - 0.25, x1 + 0.25, -0.12, 0.0, sill - 0.15, sill, M['stone'], skip='+y')
    # Buttress: two stepped tiers with weathered set-offs.
    m.box(-hw - 0.3, -hw + 0.3, -0.9, 0.0, SKIRT, 3.2, M['stone'], skip='+y-z')
    m.box(-hw - 0.25, -hw + 0.25, -0.55, 0.0, 3.2, 6.8, M['stone'], skip='+y-z')
    m.quad((-hw - 0.25, -0.55, 6.8), (-hw + 0.25, -0.55, 6.8), (-hw + 0.25, 0.0, 7.4), (-hw - 0.25, 0.0, 7.4), M['stone'], (0, -1, 1))
    m.box(-hw, hw, -0.18, 0.0, CWALL - 0.35, CWALL, M['course'], skip='+y-x+x')
    return m


def _tower_faces(m, M, h, holes_by_face, mat):
    """Four walls of a square tower (side TS) from z 0 to h with holes per face (-Y, +X, +Y, -X)."""
    hs = TS / 2
    for k, (yaw, holes) in enumerate(zip((0, math.pi / 2, math.pi, -math.pi / 2), holes_by_face)):
        c, s = math.cos(yaw), math.sin(yaw)
        sub = Mesh('_tmp')
        sub.wall(-hs, hs, 0.0, h, holes, mat, y=-hs)
        for f in sub.bm.faces:
            pts = [Vector3(v.co).rot(c, s) for v in f.verts]
            m.poly([p.t() for p in pts], mat, Vector3((0, -1, 0)).rot(c, s).t())
        sub.bm.free()


class Vector3:
    def __init__(self, v):
        self.x, self.y, self.z = v[0], v[1], v[2]

    def rot(self, c, s):
        return Vector3((self.x * c - self.y * s, self.x * s + self.y * c, self.z))

    def t(self):
        return (self.x, self.y, self.z)


def quoins(m, M, hs, z0, z1):
    """Alternating long and short stones up the four corners, 4 cm proud of both faces."""
    for sx in (-1, 1):
        for sy in (-1, 1):
            for k in range(int((z1 - z0) / 0.6)):
                z = z0 + k * 0.6
                la, lb = (0.45, 0.3) if k % 2 else (0.3, 0.45)
                xa, xb = sorted((sx * hs, sx * (hs - la)))
                ya, yb = sorted((sy * hs, sy * (hs + 0.04)))
                m.box(xa, xb, ya, yb, z, z + 0.3, M['stone'], skip='-z')
                xa, xb = sorted((sx * hs, sx * (hs + 0.04)))
                ya, yb = sorted((sy * hs, sy * (hs - lb)))
                m.box(xa, xb, ya, yb, z, z + 0.3, M['stone'], skip='-z')


def tower_base(M, name='tower_base'):
    """Tower shaft: render walls, stone quoins, a round-arched west door with steps, slit
    windows on the other faces, a string course at the top."""
    m = Mesh(name)
    hs = TS / 2
    door = [(-0.8, 0.8, 0.0, 3.1)]
    slit = [(-0.15, 0.15, 4.2, 5.6)]
    _tower_faces(m, M, TB, [door, slit, slit, slit], M['crender'])
    m.box(-hs - 0.05, hs + 0.05, -hs - 0.05, hs + 0.05, SKIRT, 0.6, M['stone'], skip='-z+z')
    quoins(m, M, hs, 0.6, TB - 0.3)
    m.reveal(-0.8, 0.8, 0.0, 3.1, 0.5, M['crender'], y=-hs, bottom=False)
    m.quad((-0.8, -hs + 0.5, 0.0), (0.8, -hs + 0.5, 0.0), (0.8, -hs + 0.5, 3.1), (-0.8, -hs + 0.5, 3.1), M['door'], (0, -1, 0))
    m.box(-1.2, 1.2, -hs - 0.6, -hs, SKIRT, 0.15, M['stone'], skip='+y-z')
    m.box(-hs - 0.12, hs + 0.12, -hs - 0.12, hs + 0.12, TB - 0.3, TB, M['course'], skip='-z')
    return m


def tower_belfry(M, name='tower_belfry'):
    """Belfry stage: paired round-arched louvred openings on every face, a clock face above, a
    cornice."""
    m = Mesh(name)
    hs = TS / 2
    holes = [(-1.2, -0.25, 0.6, 3.0), (0.25, 1.2, 0.6, 3.0)]
    _tower_faces(m, M, TBF, [holes] * 4, M['crender'])
    for yaw in (0, math.pi / 2, math.pi, -math.pi / 2):
        c, s = math.cos(yaw), math.sin(yaw)
        for (a, b, z0, z1) in holes:
            for k in range(8):
                z = z0 + 0.15 + k * 0.3
                p = [Vector3(v).rot(c, s).t() for v in ((a, -hs + 0.25, z), (b, -hs + 0.25, z), (b, -hs + 0.12, z + 0.22), (a, -hs + 0.12, z + 0.22))]
                m.poly(p, M['louvre'], Vector3((0, -1, 1)).rot(c, s).t())
            for (x0, x1) in ((a, a), (b, b)):
                p = [Vector3(v).rot(c, s).t() for v in ((x0, -hs, z0), (x0, -hs + 0.3, z0), (x0, -hs + 0.3, z1), (x0, -hs, z1))]
                m.poly(p, M['crender'], Vector3((1 if x0 == a else -1, 0, 0)).rot(c, s).t())
            back = [Vector3(v).rot(c, s).t() for v in ((a, -hs + 0.3, z0), (b, -hs + 0.3, z0), (b, -hs + 0.3, z1), (a, -hs + 0.3, z1))]
            m.poly(back, M['dark'], Vector3((0, -1, 0)).rot(c, s).t())
        disc = [Vector3((0.55 * math.cos(t), -hs - 0.06, 3.85 + 0.55 * math.sin(t))).rot(c, s).t() for t in [2 * math.pi * i / 12 for i in range(12)]]
        m.poly(disc, M['clock'], Vector3((0, -1, 0)).rot(c, s).t())
        for ang, ln in ((1.2, 0.4), (-0.3, 0.3)):
            hand = [Vector3(v).rot(c, s).t() for v in ((-0.02, -hs - 0.07, 3.85), (0.02, -hs - 0.07, 3.85), (0.02 + ln * math.cos(ang), -hs - 0.07, 3.85 + ln * math.sin(ang)), (-0.02 + ln * math.cos(ang), -hs - 0.07, 3.85 + ln * math.sin(ang)))]
            m.poly(hand, M['iron'], Vector3((0, -1, 0)).rot(c, s).t())
    m.box(-hs - 0.25, hs + 0.25, -hs - 0.25, hs + 0.25, TBF - 0.35, TBF, M['course'], skip='')
    return m


def tower_spire(M, name='tower_spire'):
    """Octagonal broach spire in slate (roof-tinted), a ball and an iron cross at the top."""
    m = Mesh(name)
    hs = TS / 2
    m.box(-hs - 0.1, hs + 0.1, -hs - 0.1, hs + 0.1, 0.0, 0.3, M['course'], skip='-z')
    r0 = hs * 1.02
    n = 8
    ring = [(r0 * math.cos(2 * math.pi * (i + 0.5) / n), r0 * math.sin(2 * math.pi * (i + 0.5) / n)) for i in range(n)]
    apex = (0.0, 0.0, TSP)
    for (ax, ay), (bx, by) in zip(ring, ring[1:] + ring[:1]):
        mx, my = (ax + bx) / 2, (ay + by) / 2
        m.poly([(ax, ay, 0.3), (bx, by, 0.3), apex], M['spire'], (mx, my, 0.4))
    m.cyl(0, 0, TSP - 0.2, TSP + 0.35, 0.22, 0.22, M['gold'], seg=8)
    m.box(-0.04, 0.04, -0.04, 0.04, TSP + 0.3, TSP + 2.0, M['iron'], skip='-z')
    m.box(-0.45, 0.45, -0.04, 0.04, TSP + 1.35, TSP + 1.45, M['iron'], skip='')
    return m


def barn_bay(M, name='barn_bay'):
    """Boarded barn bay on a rubble-stone plinth; a small hatch (set A) under the eaves."""
    m = Mesh(name)
    hw = BARN_BAY / 2
    m.box(-hw, hw, -0.08, 0.0, SKIRT, 0.7, M['stone'], skip='+y-x+x-z')
    m.wall(-hw, hw, 0.7, BARN_WALL, [], M['barnwood'], y=-0.02)
    for x in (-hw + 0.05, 0.0):
        m.box(x, x + 0.08, -0.07, -0.02, 0.7, BARN_WALL, M['barnwood'], skip='+y-z+z')
    m.box(-0.45, 0.45, -0.06, -0.02, 3.0, 3.8, M['barndoor'], skip='+y', var=1)
    return m


def barn_door(M, name='barn_door'):
    """A big double plank door with Z-braces in a timber frame."""
    m = Mesh(name)
    hw = BARN_BAY / 2
    m.box(-hw, -1.3, -0.08, 0.0, SKIRT, 0.7, M['stone'], skip='+y-x-z')
    m.box(1.3, hw, -0.08, 0.0, SKIRT, 0.7, M['stone'], skip='+y+x-z')
    m.wall(-hw, hw, 0.0, BARN_WALL, [(-1.3, 1.3, 0.0, 3.6)], M['barnwood'], y=-0.02)
    m.quad((-1.3, 0.1, 0.0), (1.3, 0.1, 0.0), (1.3, 0.1, 3.6), (-1.3, 0.1, 3.6), M['barndoor'], (0, -1, 0))
    for s in (-1, 1):
        m.quad((s * 1.25, 0.08, 0.3), (s * 0.08, 0.08, 3.2), (s * 0.08, 0.08, 3.4), (s * 1.25, 0.08, 0.5), M['barnwood'], (0, -1, 0))
    m.box(-1.45, 1.45, -0.1, 0.0, 3.6, 3.85, M['barnwood'], skip='+y')
    m.quad((-1.3, -0.02, 0.0), (1.3, -0.02, 0.0), (1.3, 0.1, 0.0), (-1.3, 0.1, 0.0), M['stone'], (0, 0, 1))
    return m


def barn_end(M, name='barn_end'):
    """Verge of a barn roof with the boarded gable and a loft door."""
    m = Mesh(name)
    roof_slopes(m, M, 0.0, VG)
    edge = D0 / 2 + OH
    ze = -OH * RH0 / (D0 / 2)
    for s in (-1, 1):
        m.quad((VG, s * edge, ze - 0.22), (VG, 0, RH0 - 0.22), (VG, 0, RH0 + 0.12), (VG, s * edge, ze + 0.12), M['fascia'], (1, 0, 0))
        m.quad((0, s * edge, ze - 0.22), (VG, s * edge, ze - 0.22), (VG, 0, RH0 - 0.22), (0, 0, RH0 - 0.22), M['soffit'], (0, 0, -1))
    m.poly([(0, -D0 / 2, 0), (0, D0 / 2, 0), (0, 0, RH0)], M['barnwood'], (1, 0, 0))
    m.box(0.0, 0.05, -0.55, 0.55, 0.4, 1.7, M['barndoor'], skip='-x')
    return m


def build_all(M):
    M = materials(M)
    mods = {
        'church_bay': church_bay(M), 'tower_base': tower_base(M), 'tower_belfry': tower_belfry(M), 'tower_spire': tower_spire(M),
        'barn_bay': barn_bay(M), 'barn_door': barn_door(M), 'barn_end': barn_end(M),
    }
    tiles = [('church_bay', 512, 1024), ('tower_base', 512, 1024), ('tower_belfry', 512, 512), ('tower_spire', 256, 512),
             ('barn_bay', 512, 512), ('barn_door', 512, 512), ('barn_end', 256, 256)]
    return mods, tiles


UPPER = {'tower_belfry', 'tower_spire', 'barn_end'}
