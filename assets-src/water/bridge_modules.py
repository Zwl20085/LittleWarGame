"""
Bridge modules for the 5.0 water stage 1 (assets-src/water/make_bridges.py): original generic
designs of the period, built from code with the building kit's polygon builder
(assets-src/buildings/buildkit.py Mesh, imported, not edited).

Frame: X along the bridge, Y across, Z up, metres; the deck top (the road the units drive on) at
z = 0. Span modules run from -len/2 to +len/2 in X and are stretched along X by the game
(src/render/water/bridgeLayout.ts, whose MODULE_LEN must match LEN here); piers sit on a joint
(x = 0); end modules have the land at -X (the game turns the far one round).

  arch    stone segmental arches: bay (12 m) / pier (cutwaters) / end (abutment, wing walls)
  truss   steel Pratt through truss: panel (6 m) / portal (end panel) / pier / end
  timber  timber trestle for local roads: bay (5 m) / bent / end (log crib)
  rail    single-track through plate girder: span (15 m) / pier / end
"""
import math

import buildkit as K

LEN = {
    'arch.bay': 12.0, 'arch.pier': 0.0, 'arch.end': 4.0,
    'truss.panel': 6.0, 'truss.portal': 6.0, 'truss.pier': 0.0, 'truss.end': 3.0,
    'timber.bay': 5.0, 'timber.bent': 0.0, 'timber.end': 2.5,
    'rail.span': 15.0, 'rail.pier': 0.0, 'rail.end': 3.0,
}

ROAD_WATER = -2.9
RAIL_WATER = -1.0
BOTTOM = -9.0


def beam(m, a, b, w, h, mat, up=(0.0, 0.0, 1.0)):
    """Square-section member from point a to point b (w across, h along `up`), open ends."""
    ax, ay, az = a
    bx, by, bz = b
    d = (bx - ax, by - ay, bz - az)
    n = math.sqrt(sum(c * c for c in d))
    d = tuple(c / n for c in d)
    s = (d[1] * up[2] - d[2] * up[1], d[2] * up[0] - d[0] * up[2], d[0] * up[1] - d[1] * up[0])
    sl = math.sqrt(sum(c * c for c in s)) or 1.0
    s = tuple(c / sl for c in s)
    u = (s[1] * d[2] - s[2] * d[1], s[2] * d[0] - s[0] * d[2], s[0] * d[1] - s[1] * d[0])

    def at(p, i, j):
        return tuple(p[k] + s[k] * i * w / 2 + u[k] * j * h / 2 for k in range(3))
    for (i0, j0), (i1, j1), out in (((-1, -1), (1, -1), tuple(-c for c in u)), ((1, -1), (1, 1), s), ((1, 1), (-1, 1), u), ((-1, 1), (-1, -1), tuple(-c for c in s))):
        m.quad(at(a, i0, j0), at(b, i0, j0), at(b, i1, j1), at(a, i1, j1), mat, out)


def mirror_y(fn):
    for side in (-1, 1):
        fn(side)


# ---------------------------------------------------------------- stone arch

A_HALF = 4.8      # half opening between pier faces
A_SPRING = -3.6   # springing (just under the usual water level)
A_RISE = 2.5
A_FACE = 4.5      # face walls at y = +-A_FACE
A_PAR = 4.0       # parapet inner face
A_SEG = 12


def _arch_pts():
    return K.Mesh.arch_points(0.0, A_HALF, A_SPRING, A_RISE, A_SEG)


def cambered_deck(m, x0, x1, half, crown, mat):
    """Road surface from y = -half to +half with a crown of `crown` m on the centreline."""
    m.quad((x0, -half, 0.0), (x1, -half, 0.0), (x1, 0.0, crown), (x0, 0.0, crown), mat, (0, -crown, 1))
    m.quad((x0, 0.0, crown), (x1, 0.0, crown), (x1, half, 0.0), (x0, half, 0.0), mat, (0, crown, 1))


def prism(m, outline, z0, z1, mat, cap_mat=None, out_sign=1.0):
    """Vertical prism over a closed outline [(x, y)...] (counter-clockwise seen from above)."""
    n = len(outline)
    for i in range(n):
        (ax, ay), (bx, by) = outline[i], outline[(i + 1) % n]
        nx, ny = (by - ay) * out_sign, -(bx - ax) * out_sign
        m.quad((ax, ay, z0), (bx, by, z0), (bx, by, z1), (ax, ay, z1), mat, (nx, ny, 0))
    if cap_mat:
        m.poly([(x, y, z1) for x, y in outline], cap_mat, (0, 0, 1))


def _parapet(m, x0, x1, half, mats, par_in, gap=None):
    """`gap` = (side, g0, g1): a shell-broken stretch of that side's parapet, down to a ragged stub."""
    for side in (-1, 1):
        runs = [(x0, x1)]
        if gap and gap[0] == side:
            runs = [(x0, gap[1]), (gap[2], x1)]
            y0, y1 = sorted((side * half, side * par_in))
            g = gap[1]
            k = 0
            while g < gap[2] - 1e-6:
                g1 = min(gap[2], g + 0.45)
                m.box(g, g1, y0, y1, 0.0, 0.12 + 0.35 * ((k * 7) % 5) / 4, mats['mas'], skip='-z')
                g, k = g1, k + 1
        for a, b in runs:
            y0, y1 = sorted((side * half, side * par_in))
            m.box(a, b, y0, y1, 0.0, 0.95, mats['mas'], skip='-z' if gap and gap[0] == side else '-x+x-z')
            y0, y1 = sorted((side * (half + 0.08), side * (par_in - 0.08)))
            m.box(a, b, y0, y1, 0.95, 1.12, mats['dress'], skip='' if gap and gap[0] == side else '-x+x')
    for side in (-1, 1):
        # String course under the parapet, and the kerb along the road.
        y0, y1 = sorted((side * half, side * (half + 0.16)))
        m.box(x0, x1, y0, y1, -0.6, -0.28, mats['dress'], skip='-x+x')
        y0, y1 = sorted((side * par_in, side * (par_in - 0.3)))
        m.box(x0, x1, y0, y1, 0.0, 0.14, mats['dress'], skip='-x+x-z')


def arch_bay(mats, name='arch.bay', dmg=False):
    """`dmg`: a shell hole in the deck, a broken parapet stretch, soot on one face, rubble."""
    m = K.Mesh(name)
    L = LEN['arch.bay'] / 2
    pts = _arch_pts()
    r = (A_HALF ** 2 + A_RISE ** 2) / (2 * A_RISE)
    cz = A_SPRING + A_RISE - r
    for side in (-1, 1):
        y = side * A_FACE
        out = (0, side, 0)
        face = mats['mas_s'] if dmg and side < 0 else mats['mas']
        # Pier columns either side of the opening, then the spandrel above the arch.
        m.quad((-L, y, BOTTOM), (-A_HALF, y, BOTTOM), (-A_HALF, y, 0), (-L, y, 0), face, out)
        m.quad((A_HALF, y, BOTTOM), (L, y, BOTTOM), (L, y, 0), (A_HALF, y, 0), face, out)
        for (ax, az), (bx, bz) in zip(pts, pts[1:]):
            m.quad((ax, y, az), (bx, y, bz), (bx, y, 0), (ax, y, 0), face, out)
        # Voussoir ring standing 8 cm proud of the face, with its outer edge, and a keystone.
        yr = y + side * 0.08
        ring = []
        for (px, pz) in pts:
            dx, dz = px, pz - cz
            dl = math.hypot(dx, dz)
            ring.append((px + dx / dl * 0.65, pz + dz / dl * 0.65))
        for (ax, az), (bx, bz), (cx, czz), (dx2, dz2) in zip(pts, pts[1:], ring, ring[1:]):
            m.quad((ax, yr, az), (bx, yr, bz), (dx2, yr, dz2), (cx, yr, czz), mats['vouss'], out)
            m.quad((cx, y, czz), (dx2, y, dz2), (dx2, yr, dz2), (cx, yr, czz), mats['vouss'], (cx, 0, czz - cz))
        y0, y1 = sorted((y, y + side * 0.16))
        crown = pts[len(pts) // 2][1]
        m.box(-0.32, 0.32, y0, y1, crown - 0.05, crown + 0.85, mats['vouss'], skip='-z')
    # Barrel (intrados) and the pier faces under the springing.
    for (ax, az), (bx, bz) in zip(pts, pts[1:]):
        mx, mz = (ax + bx) / 2, (az + bz) / 2
        m.quad((ax, -A_FACE, az), (bx, -A_FACE, bz), (bx, A_FACE, bz), (ax, A_FACE, az), mats['vouss'], (-mx, 0, cz - mz))
    for sx in (-1, 1):
        x = sx * A_HALF
        m.quad((x, -A_FACE, BOTTOM), (x, A_FACE, BOTTOM), (x, A_FACE, A_SPRING), (x, -A_FACE, A_SPRING), mats['mas'], (-sx, 0, 0))
    if dmg:
        deck_with_hole(m, -L, L, A_PAR - 0.3, (1.2, -0.8, 1.1), mats['setts'], mats['rubble'])
        rubble(m, 1.2, -0.8, 2.2, 14, mats['rubble'], seed=3)
        _parapet(m, -L, L, A_FACE, mats, A_PAR, gap=(1, -1.8, 1.6))
    else:
        cambered_deck(m, -L, L, A_PAR - 0.3, 0.07, mats['setts'])
        _parapet(m, -L, L, A_FACE, mats, A_PAR)
    return m


def deck_with_hole(m, x0, x1, half, hole, mat, crater_mat):
    """Flat deck from x0 to x1 (y within +-half) with a square shell hole (cx, cy, r) and a crater
    bowl under it."""
    cx, cy, r = hole
    a, b = cx - r, cx + r
    m.quad((x0, -half, 0), (a, -half, 0), (a, half, 0), (x0, half, 0), mat, (0, 0, 1))
    m.quad((b, -half, 0), (x1, -half, 0), (x1, half, 0), (b, half, 0), mat, (0, 0, 1))
    m.quad((a, -half, 0), (b, -half, 0), (b, cy - r, 0), (a, cy - r, 0), mat, (0, 0, 1))
    m.quad((a, cy + r, 0), (b, cy + r, 0), (b, half, 0), (a, half, 0), mat, (0, 0, 1))
    ring = [(a, cy - r), (b, cy - r), (b, cy + r), (a, cy + r)]
    bottom = (cx, cy, -0.7)
    for (px, py), (qx, qy) in zip(ring, ring[1:] + ring[:1]):
        m.poly([(px, py, 0), (qx, qy, 0), bottom], crater_mat, (cx - (px + qx) / 2, cy - (py + qy) / 2, 0.8))


def rubble(m, cx, cy, spread, n, mat, seed=1, z=0.0, size=(0.12, 0.35)):
    """A scatter of small broken blocks around (cx, cy) on a surface at height z."""
    import random
    r = random.Random(seed)
    for _ in range(n):
        x = cx + (r.random() - 0.5) * spread * 2
        y = cy + (r.random() - 0.5) * spread * 2
        s = size[0] + r.random() * (size[1] - size[0])
        m.box(x - s, x + s * 1.3, y - s * 0.8, y + s, z, z + s * (0.6 + r.random()), mat, skip='-z')


def _ogive(y0, side, half, nose, seg=6):
    """Plan of a pointed cutwater: two convex flanks from (+-half, y0) to the tip (0, y0 + side * nose)."""
    left, right = [], []
    for i in range(seg + 1):
        t = i / seg
        yy = y0 + side * nose * math.sin(t * math.pi / 2) ** 0.9
        xx = half * (1 - t) ** 1.25
        left.append((-xx, yy))
        right.append((xx, yy))
    return left, right


def arch_pier(mats):
    """Pointed cutwaters with stepped, half-coned caps on both faces of the joint between two bays,
    carried up as a pilaster to the string course, and a parapet pier over each."""
    m = K.Mesh('arch.pier')
    top = -1.6
    for side in (-1, 1):
        y0 = side * A_FACE
        left, right = _ogive(y0, side, 1.3, 1.9)
        # Outline from the left corner round the nose to the right corner (wall side open).
        outline = left + list(reversed(right))[1:]
        for (ax, ay), (bx, by) in zip(outline, outline[1:]):
            nx, ny = (by - ay), -(bx - ax)
            mx, my = (ax + bx) / 2, (ay + by) / 2
            if nx * mx + ny * (my - y0) < 0:
                nx, ny = -nx, -ny
            m.quad((ax, ay, BOTTOM), (bx, by, BOTTOM), (bx, by, top), (ax, ay, top), mats['mas'], (nx, ny, 0))
        # Stepped course, then a half cone up to the face.
        ring = [(x * 0.86, y0 + (y - y0) * 0.86) for x, y in outline]
        for (ax, ay), (bx, by), (cx, cy), (dx, dy) in zip(outline, outline[1:], ring, ring[1:]):
            m.quad((ax, ay, top), (bx, by, top), (dx, dy, top + 0.12), (cx, cy, top + 0.12), mats['dress'], ((ax + bx) / 2, (ay + by) / 2 - y0, 0.6))
        apex = (0.0, y0, top + 1.5)
        for (cx, cy), (dx, dy) in zip(ring, ring[1:]):
            m.poly([(cx, cy, top + 0.12), (dx, dy, top + 0.12), apex], mats['dress'], ((cx + dx) / 2, (cy + dy) / 2 - y0, 0.8))
        # Pilaster on the spandrel over the cutwater, and the parapet pier.
        y1 = y0 + side * 0.22
        ya, yb = sorted((y0, y1))
        m.box(-0.75, 0.75, ya, yb, top + 1.2, -0.6, mats['dress'], skip='-z')
        ya, yb = sorted((y0 + side * 0.25, side * (A_PAR - 0.05)))
        m.box(-0.75, 0.75, ya, yb, 0.0, 1.32, mats['mas'], skip='-z')
        ya, yb = sorted((y0 + side * 0.33, side * (A_PAR - 0.13)))
        m.box(-0.85, 0.85, ya, yb, 1.32, 1.48, mats['dress'])
    return m


def wing_wall(m, x0, y0, side, length, angle, z_top0, z_top1, thick, mat, cap):
    """Wing wall from the abutment corner (x0, y0) back into the bank (-x), splayed by `angle`
    (radians) away from the bridge, its coped top falling from z_top0 to z_top1."""
    dx, dy = -math.cos(angle), side * math.sin(angle)
    # Outward normal (away from the road).
    ox, oy = -dy, dx
    if oy * side < 0:
        ox, oy = -ox, -oy
    a0 = (x0, y0)
    a1 = (x0 + dx * length, y0 + dy * length)
    b0 = (a0[0] - ox * thick, a0[1] - oy * thick)
    b1 = (a1[0] - ox * thick, a1[1] - oy * thick)
    m.quad((a0[0], a0[1], BOTTOM), (a1[0], a1[1], BOTTOM), (a1[0], a1[1], z_top1), (a0[0], a0[1], z_top0), mat, (ox, oy, 0))
    m.quad((b0[0], b0[1], BOTTOM), (b1[0], b1[1], BOTTOM), (b1[0], b1[1], z_top1), (b0[0], b0[1], z_top0), mat, (-ox, -oy, 0))
    m.quad((a1[0], a1[1], BOTTOM), (b1[0], b1[1], BOTTOM), (b1[0], b1[1], z_top1), (a1[0], a1[1], z_top1), mat, (dx, dy, 0))
    # Coping, a little proud on the outside.
    c0 = (a0[0] + ox * 0.08, a0[1] + oy * 0.08)
    c1 = (a1[0] + ox * 0.08, a1[1] + oy * 0.08)
    for (p, q, z) in ((c0, c1, 0.14),):
        m.quad((p[0], p[1], z_top0 + z), (q[0], q[1], z_top1 + z), (b1[0], b1[1], z_top1 + z), (b0[0], b0[1], z_top0 + z), cap, (0, 0, 1))
        m.quad((p[0], p[1], z_top0), (q[0], q[1], z_top1), (q[0], q[1], z_top1 + z), (p[0], p[1], z_top0 + z), cap, (ox, oy, 0))
    return a1


def arch_end(mats, name='arch.end', dmg=False):
    """Abutment: solid face walls, coped wing walls splayed back into the embankment ending in a
    terminal pier, the parapet ending in a capped pier at the bridge end (`dmg`: a broken
    parapet stretch and rubble)."""
    m = K.Mesh(name)
    L = LEN['arch.end'] / 2
    for side in (-1, 1):
        y = side * A_FACE
        m.quad((-L, y, BOTTOM), (L, y, BOTTOM), (L, y, 0), (-L, y, 0), mats['mas'], (0, side, 0))
        tip = wing_wall(m, -L, y, side, 5.5, math.radians(28), 0.95, -0.9, 0.6, mats['mas'], mats['dress'])
        m.box(tip[0] - 0.45, tip[0] + 0.45, tip[1] - 0.45, tip[1] + 0.45, BOTTOM, -0.2, mats['dress'])
        # End pier of the parapet.
        y0, y1 = sorted((side * (A_PAR - 0.1), side * (A_FACE + 0.25)))
        m.box(-L, -L + 1.0, y0, y1, 0.0, 1.4, mats['mas'], skip='-z')
        y0, y1 = sorted((side * (A_PAR - 0.2), side * (A_FACE + 0.35)))
        m.box(-L - 0.1, -L + 1.1, y0, y1, 1.4, 1.58, mats['dress'])
    cambered_deck(m, -L, L, A_PAR - 0.3, 0.07, mats['setts'])
    _parapet(m, -L + 1.0, L, A_FACE, mats, A_PAR, gap=(-1, -L + 1.6, L - 0.4) if dmg else None)
    if dmg:
        rubble(m, 0.2, -A_PAR + 0.8, 1.0, 8, mats['rubble'], seed=5)
    return m


# ---------------------------------------------------------------- steel truss

T_Y = 4.3     # truss planes
T_H = 6.0     # top chord height
T_DECK = 3.6  # deck half width


def _deck(m, x0, x1, mats, half=T_DECK):
    m.box(x0, x1, -half, half, -0.3, 0.0, mats['concrete'], skip='-x+x+z')
    cambered_deck(m, x0, x1, half - 0.3, 0.06, mats['tarmac'])
    for side in (-1, 1):
        y0, y1 = sorted((side * half, side * (half - 0.3)))
        m.box(x0, x1, y0, y1, 0.0, 0.22, mats['concrete'], skip='-x+x')
    for y in (-2.6, -0.9, 0.9, 2.6):
        m.box(x0, x1, y - 0.12, y + 0.12, -0.75, -0.3, mats['steel'], skip='-x+x')


def _chords(m, x0, x1, mats, top=True):
    for side in (-1, 1):
        y0, y1 = sorted((side * (T_Y - 0.22), side * (T_Y + 0.22)))
        m.box(x0, x1, y0, y1, -0.75, 0.15, mats['steel'], skip='-x+x')
        if top:
            m.box(x0, x1, y0 - 0.04, y1 + 0.04, T_H - 0.5, T_H, mats['steel'], skip='-x+x')


def _half_posts(m, xs, mats):
    """Half of a vertical and of a floor beam at each joint (the neighbour has the other half)."""
    for x0, x1 in xs:
        for side in (-1, 1):
            y0, y1 = sorted((side * (T_Y - 0.17), side * (T_Y + 0.17)))
            m.box(x0, x1, y0, y1, 0.15, T_H - 0.5, mats['steel'], skip='-z+z')
        m.box(x0, x1, -T_Y, T_Y, -1.2, -0.75, mats['steel'])
        m.box(x0, x1, -T_Y + 0.2, T_Y - 0.2, T_H - 0.45, T_H - 0.1, mats['steel'])


def truss_panel(mats, name='truss.panel', dmg=False):
    """`dmg`: one diagonal buckled outward, its counter and a top brace shot away, scorched
    plates and debris on the deck."""
    m = K.Mesh(name)
    L = LEN['truss.panel'] / 2
    _deck(m, -L, L, mats)
    _chords(m, -L, L, mats)
    _half_posts(m, ((-L, -L + 0.17), (L - 0.17, L)), mats)
    for side in (-1, 1):
        y = side * T_Y
        top = (-L + 0.1, y, T_H - 0.45)
        bot = (L - 0.1, y, 0.2)
        if dmg and side > 0:
            # Pratt diagonal buckled: kinked outward at mid-length.
            mid = (0.2, y + 0.45, T_H / 2 - 0.4)
            beam(m, top, mid, 0.26, 0.3, mats['steel_s'], up=(0, 1, 0))
            beam(m, mid, bot, 0.26, 0.3, mats['steel_s'], up=(0, 1, 0))
        else:
            beam(m, top, bot, 0.26, 0.3, mats['steel'], up=(0, 1, 0))
            # Counter (thin rod) the other way.
            beam(m, (-L + 0.1, y, 0.2), (L - 0.1, y, T_H - 0.45), 0.08, 0.08, mats['steel'], up=(0, 1, 0))
    beam(m, (-L, -T_Y + 0.2, T_H - 0.2), (L, T_Y - 0.2, T_H - 0.2), 0.1, 0.1, mats['steel'])
    if not dmg:
        beam(m, (-L, T_Y - 0.2, T_H - 0.2), (L, -T_Y + 0.2, T_H - 0.2), 0.1, 0.1, mats['steel'])
    else:
        rubble(m, 0.5, 0.8, 1.6, 10, mats['steel_s'], seed=8, size=(0.08, 0.3))
    return m


def truss_portal(mats):
    """End panel: inclined end posts, the portal frame across between them."""
    m = K.Mesh('truss.portal')
    L = LEN['truss.portal'] / 2
    _deck(m, -L, L, mats)
    _chords(m, -L, L, mats, top=False)
    _half_posts(m, ((L - 0.17, L),), mats)
    for side in (-1, 1):
        y = side * T_Y
        beam(m, (-L + 0.05, y, 0.0), (L, y, T_H - 0.25), 0.48, 0.5, mats['steel'], up=(0, 1, 0))
        beam(m, (L - 2.4, y, T_H - 1.4), (L - 0.4, y, T_H - 0.4), 0.2, 0.2, mats['steel'], up=(0, 1, 0))
    # Portal frame: a deep lattice beam and knee braces at the top of the end posts.
    m.box(L - 1.4, L - 1.0, -T_Y, T_Y, T_H - 1.6, T_H - 0.6, mats['steel'])
    for side in (-1, 1):
        beam(m, (L - 1.2, side * (T_Y - 0.2), T_H - 3.2), (L - 1.2, side * (T_Y - 1.8), T_H - 1.6), 0.16, 0.16, mats['steel'], up=(1, 0, 0))
    return m


def truss_pier(mats):
    m = K.Mesh('truss.pier')
    y0 = T_Y + 0.6
    m.box(-1.0, 1.0, -y0, y0, BOTTOM, -1.4, mats['concrete'], skip='-z-y+y')
    for side in (-1, 1):
        m.cyl(0.0, side * y0, BOTTOM, -1.4, 1.0, 1.0, mats['concrete'], seg=10, cap=False)
    m.box(-1.25, 1.25, -y0 - 1.1, y0 + 1.1, -1.4, -1.2, mats['concrete'])
    for side in (-1, 1):
        m.box(-0.5, 0.5, side * T_Y - 0.4, side * T_Y + 0.4, -1.2, -0.75, mats['steel'], skip='-z')
    return m


def truss_end(mats):
    """Concrete abutment under the approach: the ramped approach road (terrain at deck level) runs
    on over it up to the truss, so its own deck sits 0.3 m down as a fallback under the road
    where the terrain dips, with no kerbs; wing walls step down to terminal piers."""
    m = K.Mesh('truss.end')
    L = LEN['truss.end'] / 2
    y0 = T_Y + 0.8
    sunk = -0.3
    m.box(-L, L, -y0, y0, BOTTOM, -1.2, mats['concrete'], skip='-z')
    m.box(-L, -L + 0.8, -y0, y0, -1.2, sunk, mats['concrete'], skip='-z')
    for side in (-1, 1):
        y = side * y0
        wing(m, -L, y, side, 5.5, math.radians(30), sunk - 0.1, -2.4, 0.5, mats['concrete'], mats['concrete'], mats['concrete'])
        m.box(L - 0.9, L, side * T_Y - 0.45, side * T_Y + 0.45, -1.2, -0.75, mats['steel'], skip='-z')
    m.quad((-L, -T_DECK, sunk), (L - 0.9, -T_DECK, sunk), (L - 0.9, T_DECK, sunk), (-L, T_DECK, sunk), mats['tarmac'], (0, 0, 1))
    return m


# ---------------------------------------------------------------- timber trestle

W_DECK = 2.9


def _rail_side(m, x0, x1, mats, side):
    y = side * (W_DECK - 0.05)
    m.box(x0, x1, y - 0.07, y + 0.07, 0.95, 1.08, mats['planks'], skip='-x+x')
    m.box(x0, x1, y - 0.05, y + 0.05, 0.5, 0.6, mats['planks'], skip='-x+x')
    for x in ((x0 + x1) / 2 - 1.25, (x0 + x1) / 2 + 1.25):
        m.box(x - 0.09, x + 0.09, y - 0.09, y + 0.09, -0.45, 1.08, mats['timber'], skip='-z')


def _rail(m, x0, x1, mats):
    for side in (-1, 1):
        y = side * (W_DECK - 0.05)
        m.box(x0, x1, y - 0.07, y + 0.07, 0.95, 1.08, mats['planks'], skip='-x+x')
        m.box(x0, x1, y - 0.05, y + 0.05, 0.5, 0.6, mats['planks'], skip='-x+x')
        y0, y1 = sorted((side * (W_DECK - 0.45), side * (W_DECK - 0.2)))
        m.box(x0, x1, y0, y1, 0.0, 0.25, mats['timber'], skip='-x+x')


def timber_bay(mats, name='timber.bay', dmg=False):
    """`dmg`: planks blown out and charred round a hole, a railing shot away on one side."""
    m = K.Mesh(name)
    L = LEN['timber.bay'] / 2
    for y in (-2.4, -1.2, 0.0, 1.2, 2.4):
        m.box(-L, L, y - 0.16, y + 0.16, -0.62, -0.18, mats['timber'], skip='-x+x')
    if dmg:
        # Planks across the bridge, a run of them missing and the edges charred.
        for x0, x1, mat in ((-L, -0.9, mats['planks']), (-0.9, -0.5, mats['char']), (0.6, 1.0, mats['char']), (1.0, L, mats['planks'])):
            m.box(x0, x1, -W_DECK, W_DECK, -0.18, 0.0, mat, skip='-x+x')
        m.box(-0.5, 0.6, -W_DECK, -1.9, -0.18, 0.0, mats['char'])
        m.box(-0.5, 0.6, 1.4, W_DECK, -0.18, 0.0, mats['char'])
        _rail_side(m, -L, L, mats, 1)
        for y in (-1.3, 1.3):
            m.box(-L, -0.9, y - 0.35, y + 0.35, 0.0, 0.05, mats['timber'], skip='-x-z')
            m.box(1.0, L, y - 0.35, y + 0.35, 0.0, 0.05, mats['timber'], skip='+x-z')
        return m
    m.box(-L, L, -W_DECK, W_DECK, -0.18, 0.0, mats['planks'], skip='-x+x')
    # Wheel strakes: running planks laid along the bridge over the cross planks.
    for y in (-1.3, 1.3):
        m.box(-L, L, y - 0.35, y + 0.35, 0.0, 0.05, mats['timber'], skip='-x+x-z')
    _rail(m, -L, L, mats)
    for x in (-L / 2, L / 2):
        for side in (-1, 1):
            y = side * (W_DECK - 0.05)
            m.box(x - 0.09, x + 0.09, y - 0.09, y + 0.09, -0.45, 1.08, mats['timber'], skip='-z')
    return m


def timber_bent(mats):
    m = K.Mesh('timber.bent')
    for y in (-2.5, -0.85, 0.85, 2.5):
        m.cyl(0.0, y, BOTTOM, -0.95, 0.19, 0.17, mats['timber'], seg=7, cap=False)
    m.box(-0.2, 0.2, -3.1, 3.1, -0.97, -0.62, mats['timber'])
    for x in (-0.24, 0.24):
        beam(m, (x, -2.6, -0.95), (x, 2.6, -3.7), 0.06, 0.28, mats['planks'], up=(1, 0, 0))
        beam(m, (x, 2.6, -0.95), (x, -2.6, -3.7), 0.06, 0.28, mats['planks'], up=(1, 0, 0))
        m.box(x - 0.03, x + 0.03, -2.8, 2.8, -3.55, -3.3, mats['planks'])
    return m


def timber_end(mats):
    """Log crib abutment under the first span, the deck running on to the bank."""
    m = K.Mesh('timber.end')
    L = LEN['timber.end'] / 2
    z = -0.62
    k = 0
    while z > -4.2:
        r = 0.17
        if k % 2 == 0:
            for y in (-3.0, 3.0):
                beam(m, (-L, y, z - r), (L, y, z - r), 2 * r, 2 * r, mats['timber'])
        else:
            for x in (-L + 0.2, L - 0.2):
                beam(m, (x, -3.2, z - r), (x, 3.2, z - r), 2 * r, 2 * r, mats['timber'], up=(0, 0, 1))
        z -= 2 * r
        k += 1
    for y in (-2.4, -1.2, 0.0, 1.2, 2.4):
        m.box(-L, L, y - 0.16, y + 0.16, -0.62, -0.18, mats['timber'], skip='-x+x')
    m.box(-L, L, -W_DECK, W_DECK, -0.18, 0.0, mats['planks'], skip='-x+x')
    _rail(m, -L + 0.3, L, mats)
    for side in (-1, 1):
        y = side * (W_DECK - 0.05)
        m.box(-L, -L + 0.3, y - 0.15, y + 0.15, -0.6, 1.25, mats['timber'], skip='-z')
    return m


# ---------------------------------------------------------------- rail plate girder

R_G = 2.45  # through girders beside the track bed (authored for a 4.4 m bed; the game stretches)
R_TOP = 1.3  # girder top above the deck
R_BOT = -1.4
R_DECK = -0.05


R_SEAT = R_BOT - 0.45  # pier and abutment seat under the bearings


def _girder(m, x0, x1, y, mats, mat, side, holed=False, ends=True):
    """Riveted plate girder at y: web, flange angles and top / bottom flanges with a cover plate,
    angle stiffeners every 1.5 m outside and inside (doubled over the bearings at the ends); the
    rivet rows are in the `girder` material (rows at the flange angles)."""
    if holed:
        m.box(x0, -1.3, y - 0.03, y + 0.03, R_BOT, R_TOP, mat, skip='-x')
        m.box(1.0, x1, y - 0.03, y + 0.03, R_BOT, R_TOP, mat, skip='+x')
        m.box(-1.3, 1.0, y - 0.03, y + 0.03, R_BOT, -0.6, mat)
        m.box(-1.3, 1.0, y - 0.03, y + 0.03, 0.7, R_TOP, mat)
        # Torn plate curling out of the hole.
        beam(m, (-1.3, y + side * 0.03, 0.1), (-0.7, y + side * 0.45, 0.35), 0.5, 0.03, mat, up=(0, side, 0))
        beam(m, (1.0, y + side * 0.03, -0.3), (0.6, y + side * 0.35, -0.55), 0.45, 0.03, mat, up=(0, side, 0))
    else:
        m.box(x0, x1, y - 0.03, y + 0.03, R_BOT, R_TOP, mat, skip='-x+x')
    for z0, z1, w in ((R_TOP - 0.06, R_TOP, 0.24), (R_TOP, R_TOP + 0.025, 0.18), (R_BOT, R_BOT + 0.06, 0.24), (R_BOT - 0.025, R_BOT, 0.18)):
        m.box(x0, x1, y - w, y + w, z0, z1, mat, skip='-x+x')
    for z0, z1 in ((R_TOP - 0.2, R_TOP - 0.06), (R_BOT + 0.06, R_BOT + 0.2)):
        m.box(x0, x1, y - 0.075, y + 0.075, z0, z1, mat, skip='-x+x')
    x = x0 + 0.75
    while x < x1 - 0.1:
        for s in (side, -side):
            y0, y1 = sorted((y + s * 0.03, y + s * 0.19))
            m.box(x - 0.035, x + 0.035, y0, y1, R_BOT + 0.06, R_TOP - 0.06, mat, skip='-z+z')
            yy = y + s * 0.19
            m.box(x - 0.1, x + 0.1, min(yy, yy + s * 0.02), max(yy, yy + s * 0.02), R_BOT + 0.2, R_TOP - 0.2, mat, skip='-z+z')
        x += 1.5
    if ends:
        for xe in (x0 + 0.3, x1 - 0.3):
            for s in (side, -side):
                y0, y1 = sorted((y + s * 0.03, y + s * 0.22))
                m.box(xe - 0.14, xe + 0.14, y0, y1, R_BOT + 0.06, R_TOP - 0.06, mat, skip='-z+z')


def _walkway(m, x0, x1, y, side, mats):
    """Inspection walkway outside one girder: brackets, plank floor, posts and two rails."""
    yo = y + side * 0.24
    yw = y + side * 1.15
    x = x0 + 1.0
    while x < x1:
        beam(m, (x, yo, R_BOT + 0.35), (x, yw, -0.12), 0.08, 0.12, mats['girder'], up=(1, 0, 0))
        x += 2.5
    a, b = sorted((yo, yw))
    m.box(x0, x1, a, b, -0.12, -0.06, mats['planks'], skip='-x+x')
    x = x0 + 0.25
    while x < x1:
        m.box(x - 0.03, x + 0.03, yw - 0.03, yw + 0.03, -0.06, 1.0, mats['steel'], skip='-z')
        x += 1.5
    for z in (0.5, 0.97):
        m.box(x0, x1, yw - 0.025, yw + 0.025, z, z + 0.04, mats['steel'], skip='-x+x')


def rail_span(mats, name='rail.span', dmg=False):
    """Through plate-girder span: two deep riveted girders standing beside the track bed (seen from
    the game camera), floor beams and a deck plate under the ballast, knee braces inside, a
    walkway outside one girder. `dmg`: one girder holed with the plate torn out and its top flange
    buckled outward, scorched."""
    m = K.Mesh(name)
    L = LEN['rail.span'] / 2
    for side in (-1, 1):
        y = side * R_G
        bad = dmg and side > 0
        _girder(m, -L, L, y, mats, mats['girder_s'] if bad else mats['girder'], side, holed=bad)
        if bad:
            beam(m, (-2.5, y, R_TOP + 0.1), (0.0, y + 0.55, R_TOP + 0.45), 0.45, 0.07, mats['girder_s'])
            beam(m, (0.0, y + 0.55, R_TOP + 0.45), (2.2, y, R_TOP + 0.1), 0.45, 0.07, mats['girder_s'])
    _walkway(m, -L, L, -R_G, -1, mats)
    # Deck plate and floor beams under the ballast; knee braces from the beams up the girders.
    m.box(-L, L, -R_G, R_G, R_DECK - 0.05, R_DECK, mats['steel'], skip='-x+x')
    x = -L + 1.25
    while x < L:
        m.box(x - 0.15, x + 0.15, -R_G, R_G, -0.55, R_DECK - 0.05, mats['steel'])
        for side in (-1, 1):
            beam(m, (x, side * (R_G - 0.05), 0.55), (x, side * (R_G - 0.6), R_DECK), 0.1, 0.1, mats['girder'], up=(1, 0, 0))
        x += 2.5
    return m


def bearing(m, x, y, mats, seat=None):
    """Girder bearing on a seat: dressed bed stone, sole plate, rocker shoe up to the girder."""
    seat = R_SEAT if seat is None else seat
    m.box(x - 0.5, x + 0.5, y - 0.45, y + 0.45, seat, seat + 0.2, mats['dress_r'], skip='-z')
    m.box(x - 0.38, x + 0.38, y - 0.3, y + 0.3, seat + 0.2, seat + 0.27, mats['steel'], skip='-z')
    m.box(x - 0.22, x + 0.22, y - 0.25, y + 0.25, seat + 0.27, R_BOT, mats['steel'], skip='-z')


def _quoins(m, x, y, sx, sy, z_top, z_bot, mats, h=0.45):
    """Dressed quoins up a corner at (x, y): alternating long and short blocks on both faces;
    (sx, sy) point out of the two faces."""
    k = 0
    z = z_top
    while z > z_bot:
        a = 0.85 if k % 2 == 0 else 0.45
        b = 0.45 if k % 2 == 0 else 0.85
        x0, x1 = sorted((x, x - sx * a))
        y0, y1 = sorted((y, y - sy * b))
        m.box(x0 - (0.04 if sx < 0 else 0), x1 + (0.04 if sx > 0 else 0), y0 - (0.04 if sy < 0 else 0), y1 + (0.04 if sy > 0 else 0), max(z_bot, z - h), z - 0.02, mats['dress_r'], skip='-z+z')
        z -= h
        k += 1


def _stone_pier(m, half_x, half_y, top, mats, nose=1.3):
    m.box(-half_x, half_x, -half_y, half_y, BOTTOM, top, mats['ashlar_r'], skip='-z-y+y')
    for side in (-1, 1):
        y0 = side * half_y
        a, b, c = (-half_x, y0), (half_x, y0), (0.0, side * (half_y + nose))
        for p, q in ((a, c), (c, b)):
            nx, ny = (q[1] - p[1]), -(q[0] - p[0])
            if ny * side < 0:
                nx, ny = -nx, -ny
            m.quad((p[0], p[1], BOTTOM), (q[0], q[1], BOTTOM), (q[0], q[1], top - 0.9), (p[0], p[1], top - 0.9), mats['ashlar_r'], (nx, ny, 0))
        # Cutwater capped by a sloped dressed course below the pier cap.
        apex = (0.0, y0, top)
        m.poly([(a[0], a[1], top - 0.9), (c[0], c[1], top - 0.9), apex], mats['dress_r'], ((a[0] + c[0]) / 2, (a[1] + c[1]) / 2 - y0, 0.6))
        m.poly([(c[0], c[1], top - 0.9), (b[0], b[1], top - 0.9), apex], mats['dress_r'], ((b[0] + c[0]) / 2, (b[1] + c[1]) / 2 - y0, 0.6))
        m.box(-half_x, half_x, min(y0, y0 + side * 0.05), max(y0, y0 + side * 0.05), top - 0.9, top, mats['ashlar_r'], skip='-z')
    m.box(-half_x - 0.12, half_x + 0.12, -half_y - 0.12, half_y + 0.12, top, top + 0.18, mats['dress_r'])


def rail_pier(mats):
    m = K.Mesh('rail.pier')
    _stone_pier(m, 1.0, 2.9, R_SEAT - 0.18, mats)
    for side in (-1, 1):
        for x in (-0.55, 0.55):
            bearing(m, x, side * R_G, mats)
    return m


def wing(m, x0, y0, side, length, angle, z_top0, z_top1, thick, mat, cap, pier_mat):
    """Wing wall (wing_wall) ending in a capped terminal pier sunk into the embankment, so the wall
    does not end in a knife edge on the bank."""
    tip = wing_wall(m, x0, y0, side, length, angle, z_top0, z_top1, thick, mat, cap)
    m.box(tip[0] - 0.55, tip[0] + 0.55, tip[1] - 0.55, tip[1] + 0.55, BOTTOM, z_top1 + 0.45, pier_mat, skip='-z')
    m.box(tip[0] - 0.65, tip[0] + 0.65, tip[1] - 0.65, tip[1] + 0.65, z_top1 + 0.45, z_top1 + 0.62, cap)
    return tip


def rail_end(mats):
    """Abutment in coursed ashlar: the face down to the river bed with dressed quoins and a seat
    coping, bearings on bed stones, the ballast wall behind, rubble wing walls stepping down into
    the embankment to capped terminal piers."""
    m = K.Mesh('rail.end')
    L = LEN['rail.end'] / 2
    W = 3.1
    m.box(-L, L, -W, W, BOTTOM, R_SEAT - 0.2, mats['ashlar_r'], skip='-z')
    m.box(-L + 0.9, L + 0.1, -W - 0.1, W + 0.1, R_SEAT - 0.2, R_SEAT, mats['dress_r'], skip='-z')
    m.box(-L, -L + 0.9, -W, W, R_SEAT - 0.2, -0.25, mats['ashlar_r'], skip='-z')
    m.box(-L - 0.1, -L + 1.0, -W - 0.15, W + 0.15, -0.25, -0.05, mats['dress_r'])
    for side in (-1, 1):
        _quoins(m, L, side * W, 1, side, R_SEAT - 0.2, R_SEAT - 4.2, mats)
        bearing(m, L - 0.1, side * R_G, mats)
        # Wing walls fall 1:1.5 with the embankment fill (drawn at run time, src/render/water/fillCones.ts).
        wing(m, -L, side * W, side, 5.5, math.radians(30), -0.25, -0.25 - 5.5 / 1.5, 0.6, mats['mas_r'], mats['dress_r'], mats['ashlar_r'])
    return m


BUILDERS = {
    'arch.bay': arch_bay, 'arch.pier': arch_pier, 'arch.end': arch_end,
    'truss.panel': truss_panel, 'truss.portal': truss_portal, 'truss.pier': truss_pier, 'truss.end': truss_end,
    'timber.bay': timber_bay, 'timber.bent': timber_bent, 'timber.end': timber_end,
    'rail.span': rail_span, 'rail.pier': rail_pier, 'rail.end': rail_end,
}
