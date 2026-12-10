"""
Wrecks for destroyed and repaired bridges (5.0 water stage 4), built like bridge_modules.py
(X along the bridge, Y across, Z up, the deck top at z = 0) and bent into shape afterwards:
`warp` moves the vertices a builder added and records where each one was (`Mesh.rest`), so the
bake keeps the rivet rows, courses and grain of the piece in place (bridgepaint.py reads the
`rest` attribute that make_bridges.py writes).

  rail.span_x    collapsed through girder span: one end still on its bearings over the pier (-X),
                 buckled near mid-span, twisted, the far end torn and down in the river, its own
                 sleepers and rails hanging off both ends
  debris.steel   floor beams, plates and sleepers from the fallen rail span in the water
  debris.slab    broken concrete deck slabs of a steel bridge with the rebar out of the edges
  debris.stone   the fallen arch: ring stones, spandrel blocks, deck slabs with their setts
  repair.yard    the engineers' timber stack, piles and sheerlegs on the bank (+Y side)
"""
import math
import random

import bridge_modules as B
import buildkit as K


def rest_of(m):
    if not hasattr(m, 'rest'):
        m.rest = {}
    return m.rest


def warp(m, start, fn):
    """Move every vertex added since `start` (index into m.bm.verts) by fn(x, y, z) -> (x, y, z),
    keeping its first position in m.rest for the bake."""
    bm = m.bm
    bm.verts.ensure_lookup_table()
    rest = rest_of(m)
    for i in range(start, len(bm.verts)):
        v = bm.verts[i]
        rest.setdefault(i, tuple(v.co))
        v.co = fn(*v.co)


def mark(m):
    m.bm.verts.ensure_lookup_table()
    return len(m.bm.verts)


def _rot(p, yaw=0.0, pitch=0.0, roll=0.0):
    x, y, z = p
    # roll about X, pitch about Y (+ tips +X down), yaw about Z.
    y, z = y * math.cos(roll) - z * math.sin(roll), y * math.sin(roll) + z * math.cos(roll)
    x, z = x * math.cos(pitch) + z * math.sin(pitch), -x * math.sin(pitch) + z * math.cos(pitch)
    x, y = x * math.cos(yaw) - y * math.sin(yaw), x * math.sin(yaw) + y * math.cos(yaw)
    return x, y, z


def chunk(m, c, half, mat, yaw=0.0, pitch=0.0, roll=0.0, jitter=0.0, rnd=None, top=None):
    """A rotated box (half sizes), its corners jittered by up to `jitter` of each half size: broken
    blocks and slabs. `top`: another material for the +z face (setts on a deck slab)."""
    rnd = rnd or random.Random(0)
    hx, hy, hz = half
    corners = {}
    for sx in (-1, 1):
        for sy in (-1, 1):
            for sz in (-1, 1):
                j = [1 + (rnd.random() - 0.5) * 2 * jitter for _ in range(3)]
                p = _rot((sx * hx * j[0], sy * hy * j[1], sz * hz * j[2]), yaw, pitch, roll)
                corners[(sx, sy, sz)] = (c[0] + p[0], c[1] + p[1], c[2] + p[2])
    faces = (
        ((-1, -1, -1), (-1, 1, -1), (-1, 1, 1), (-1, -1, 1)), ((1, -1, -1), (1, 1, -1), (1, 1, 1), (1, -1, 1)),
        ((-1, -1, -1), (1, -1, -1), (1, -1, 1), (-1, -1, 1)), ((-1, 1, -1), (1, 1, -1), (1, 1, 1), (-1, 1, 1)),
        ((-1, -1, -1), (1, -1, -1), (1, 1, -1), (-1, 1, -1)), ((-1, -1, 1), (1, -1, 1), (1, 1, 1), (-1, 1, 1)),
    )
    for k, f in enumerate(faces):
        pts = [corners[i] for i in f]
        ctr = tuple(sum(p[a] for p in pts) / 4 - c[a] for a in range(3))
        m.quad(*pts, top if (top and k == 5) else mat, ctr)


# ---------------------------------------------------------------- collapsed rail span

R_HINGE = -B.LEN['rail.span'] / 2 + 1.1   # bent over the pier bearing here
R_KINK = 1.6                                # buckled here
R_FALL = 0.27                               # rad, from the bearing
R_BUCKLE = 0.15                             # rad, more past the buckle
R_TWIST = 0.14                              # rad of roll at the far end


def _fallen(x, y, z):
    """Where a point of the intact span lies in the wreck."""
    L = B.LEN['rail.span'] / 2
    if x > R_KINK:
        # Buckle: the far part folds down about the crushed top flange.
        dx, dz = x - R_KINK, z - B.R_TOP
        a = R_BUCKLE
        x, z = R_KINK + dx * math.cos(a) + dz * math.sin(a), B.R_TOP - dx * math.sin(a) + dz * math.cos(a)
    if x > R_HINGE:
        t = min(1.0, (x - R_HINGE) / (L - R_HINGE))
        r = R_TWIST * t
        y, z = y * math.cos(r) - z * math.sin(r), y * math.sin(r) + z * math.cos(r)
        y += 0.35 * math.sin(math.pi * t)
        dx, dz = x - R_HINGE, z - B.R_BOT
        a = R_FALL
        x, z = R_HINGE + dx * math.cos(a) + dz * math.sin(a), B.R_BOT - dx * math.sin(a) + dz * math.cos(a)
    return x, y, z


def _torn_web(m, x0, x1, y, mat, side, rnd):
    """The last metre of a girder web torn off ragged (a jagged edge, flanges cut short)."""
    tops = [(x0, B.R_TOP - 0.7)]
    n = 5
    for k in range(1, n + 1):
        x = x0 + (x1 - x0) * k / n
        tops.append((x, max(B.R_BOT + 0.1, B.R_TOP - 0.7 - (x - x0) / (x1 - x0) * (1.2 + rnd.random() * 0.6) - rnd.random() * 0.25)))
    for s in (-1, 1):
        m.strip_top(x0, x1, tops, B.R_BOT, mat, y=y + s * 0.03, out=(0, s, 0))


def rail_span_x(mats):
    """Collapsed through-girder span: the intact span's parts bent by `_fallen` (bearing end on the
    pier at -X, buckle near mid-span, the far end in the river), one girder holed and torn short,
    sleepers askew and missing, rails bent over the pier and drooping off the torn end."""
    m = K.Mesh('rail.span_x')
    L = B.LEN['rail.span'] / 2
    rnd = random.Random(21)
    start = mark(m)
    for side in (-1, 1):
        y = side * B.R_G
        bad = side > 0
        x1 = L - (1.4 if bad else 0.3)
        B._girder(m, -L, x1, y, mats, mats['girder_s'] if bad else mats['girder'], side, holed=bad, ends=False)
        _torn_web(m, x1, x1 + 1.0, y, mats['girder_s'], side, rnd)
    m.box(-L, L - 0.6, -B.R_G, B.R_G, B.R_DECK - 0.05, B.R_DECK, mats['steel_s'], skip='-x+x')
    x = -L + 1.25
    while x < L - 0.5:
        m.box(x - 0.15, x + 0.15, -B.R_G, B.R_G, -0.55, B.R_DECK - 0.05, mats['steel'])
        x += 2.5
    # Sleepers (some gone, some knocked askew) and the rails, in short lengths so they bend. The
    # game stretches rail modules across by bed width / 4.4 m (about 1.32): gauge and sleeper
    # length are authored narrower so they land on railField's (TRACK_SPEC gauge 2.52, 4.55).
    gauge = 2.52 / 2 / 1.32
    x = -L + 0.35
    while x < L - 0.6:
        if rnd.random() > 0.14:
            chunk(m, (x, (rnd.random() - 0.5) * 0.15, 0.08), (0.12, 4.55 / 2 / 1.32, 0.08), mats['timber'] if rnd.random() > 0.3 else mats['char'],
                  yaw=(rnd.random() - 0.5) * (0.5 if x > R_KINK else 0.12), rnd=rnd)
        x += 0.65
    for gy in (-gauge, gauge):
        xs = [-L + 0.1 + 0.9 * k for k in range(20)]
        for a, b in zip(xs, xs[1:]):
            if a > L + 1.0:
                break
            m.box(a, b + 0.02, gy - 0.04, gy + 0.04, 0.16, 0.31, mats['steel'])
    warp(m, start, _fallen)
    # Past the torn end the rails droop on into the water, one kicked sideways.
    i0 = mark(m)
    for gy, side in ((-gauge, -0.6), (gauge, 0.25)):
        B.beam(m, (L + 1.0, gy, 0.24), (L + 2.6, gy + side, -0.9), 0.08, 0.15, mats['steel'])
    warp(m, i0, _fallen)
    return m


def debris_steel(mats):
    """What came off the fallen rail span: floor beams, a girder plate, sleepers, half in the water."""
    m = K.Mesh('debris.steel')
    rnd = random.Random(23)
    w = B.ROAD_WATER
    for k in range(4):
        chunk(m, ((rnd.random() - 0.5) * 6, (rnd.random() - 0.5) * 5, w - 0.1), (2.2, 0.15, 0.25), mats['steel_s'],
              yaw=rnd.random() * math.pi, pitch=(rnd.random() - 0.5) * 0.6, roll=rnd.random() * 0.5, rnd=rnd)
    # A torn web plate lying almost flat, awash.
    chunk(m, (1.0, -1.5, w - 0.05), (1.8, 0.9, 0.03), mats['girder_s'], yaw=0.4, pitch=0.06, roll=0.1, rnd=rnd)
    for k in range(7):
        chunk(m, ((rnd.random() - 0.5) * 7, (rnd.random() - 0.5) * 6, w + 0.02), (0.12, 1.3 + rnd.random(), 0.08), mats['char'],
              yaw=rnd.random() * math.pi, pitch=(rnd.random() - 0.5) * 0.3, rnd=rnd)
    return m


def _rebar(m, p, d, n, mats, rnd):
    """`n` bent bars out of a torn slab edge at p, roughly along d."""
    for _ in range(n):
        q = (p[0] + (rnd.random() - 0.5) * 1.6, p[1] + (rnd.random() - 0.5) * 1.6, p[2] + (rnd.random() - 0.5) * 0.15)
        ln = 0.5 + rnd.random() * 0.9
        e = (q[0] + d[0] * ln + (rnd.random() - 0.5) * 0.4, q[1] + d[1] * ln + (rnd.random() - 0.5) * 0.4, q[2] + d[2] * ln - rnd.random() * 0.4)
        B.beam(m, q, e, 0.03, 0.03, mats['steel_s'])


def debris_slab(mats):
    """Broken concrete deck of a steel bridge in the river: tilted slabs, tarmac on top, rebar out of
    the torn edges, cross girders sticking up."""
    m = K.Mesh('debris.slab')
    rnd = random.Random(29)
    w = B.ROAD_WATER
    for k, (x, y) in enumerate(((-2.5, -1.2), (1.8, 1.0), (0.2, -2.6), (3.6, -1.8))):
        yaw = (rnd.random() - 0.5) * 0.8
        pitch = (rnd.random() - 0.5) * 0.5
        roll = (rnd.random() - 0.3) * 0.6
        chunk(m, (x, y, w - 0.05 + rnd.random() * 0.3), (1.6 + rnd.random(), 1.2 + rnd.random() * 0.6, 0.15), mats['concrete'],
              yaw=yaw, pitch=pitch, roll=roll, jitter=0.12, rnd=rnd, top=mats['tarmac'])
        _rebar(m, (x + 1.6 * math.cos(yaw), y + 1.6 * math.sin(yaw), w + 0.1), (math.cos(yaw), math.sin(yaw), 0.3), 5, mats, rnd)
    for k in range(2):
        chunk(m, ((rnd.random() - 0.5) * 5, (rnd.random() - 0.5) * 4, w + 0.2), (0.12, 3.2, 0.25), mats['steel_s'],
              yaw=rnd.random() * 0.6, pitch=0.5 + rnd.random() * 0.3, roll=0.2, rnd=rnd)
    return m


def debris_stone(mats):
    """The fallen arch in the river: ring stones, broken spandrel blocks, deck slabs still carrying
    their setts, a low heap of rubble breaking the surface."""
    m = K.Mesh('debris.stone')
    rnd = random.Random(9)
    w = B.ROAD_WATER
    for _ in range(14):
        x = (rnd.random() - 0.5) * 9
        y = (rnd.random() - 0.5) * 8
        s = 0.35 + rnd.random() * 0.6
        chunk(m, (x, y, w - 0.3 + rnd.random() * 0.5), (s * 1.3, s, s * 0.7), mats['mas'] if rnd.random() < 0.6 else mats['mas_s'],
              yaw=rnd.random() * math.pi, pitch=(rnd.random() - 0.5) * 0.7, roll=(rnd.random() - 0.5) * 0.7, jitter=0.3, rnd=rnd)
    for _ in range(6):
        chunk(m, ((rnd.random() - 0.5) * 7, (rnd.random() - 0.5) * 6, w - 0.1), (0.35, 0.3, 0.6), mats['vouss'],
              yaw=rnd.random() * math.pi, pitch=0.4 + rnd.random() * 0.9, roll=(rnd.random() - 0.5), jitter=0.15, rnd=rnd)
    for x, y in ((-1.5, 1.0), (2.2, -1.4)):
        chunk(m, (x, y, w + 0.05), (1.4, 1.1, 0.3), mats['mas_s'], yaw=rnd.random(), pitch=0.25, roll=-0.2, jitter=0.15, rnd=rnd, top=mats['setts'])
    B.rubble(m, 0.0, 0.0, 4.0, 22, mats['rubble'], seed=12, z=w - 0.1, size=(0.12, 0.3))
    return m


def repair_yard(mats):
    """Engineers' yard on the bank beside the bridge end (+Y): squared timbers stacked on bearers,
    a pile of round piles, sheerlegs with a hanging block, cribbing down into the ground."""
    m = K.Mesh('repair.yard')
    y0 = 6.5
    rnd = random.Random(31)
    for x in (-1.6, 0.0, 1.6):
        m.box(x - 0.15, x + 0.15, y0 - 0.2, y0 + 2.6, -2.5, 0.05, mats['timber'], skip='-z')
    for layer in range(4):
        z = 0.05 + layer * 0.3
        n = 5 - layer // 2
        for k in range(n):
            y = y0 + 0.2 + k * 0.42 + (0.2 if layer % 2 else 0)
            x0 = -2.2 + rnd.random() * 0.3
            m.box(x0, x0 + 4.2, y - 0.14, y + 0.14, z, z + 0.28, mats['timber'] if rnd.random() > 0.25 else mats['planks'])
    for k in range(5):
        y = y0 + 3.4 + (k % 3) * 0.36
        z = 0.2 + (k // 3) * 0.34
        B.beam(m, (-2.5, y, z), (2.6, y + 0.1, z), 0.34, 0.34, mats['timber'])
    # Sheerlegs over the bank edge, a block hanging from the head.
    head = (2.9, y0 - 0.6, 4.2)
    for foot in ((2.0, y0 - 1.6, -0.6), (3.8, y0 - 1.4, -0.6), (3.0, y0 + 1.2, -0.4)):
        B.beam(m, foot, head, 0.16, 0.16, mats['timber'])
    B.beam(m, head, (2.9, y0 - 0.65, 1.8), 0.03, 0.03, mats['steel'])
    m.box(2.75, 3.05, y0 - 0.8, y0 - 0.5, 1.4, 1.8, mats['steel'])
    for x, y in ((-2.8, y0 + 0.3), (-2.8, y0 + 0.95)):
        m.cyl(x, y, -0.2, 0.75, 0.3, 0.3, mats['timber'], seg=8)
    return m


BUILDERS = {
    'rail.span_x': rail_span_x,
    'debris.steel': debris_steel,
    'debris.slab': debris_slab,
    'debris.stone': debris_stone,
    'repair.yard': repair_yard,
}

LEN = {'rail.span_x': B.LEN['rail.span'], 'debris.steel': 0.0, 'debris.slab': 0.0, 'debris.stone': 0.0, 'repair.yard': 0.0}
