"""
Damaged and destroyed bridge modules (5.0 water stage 2), for the sim's per-crossing bridge state.
Damaged spans are the intact builders with `dmg=True` (bridge_modules.py); this file adds what a
destroyed bridge needs: the broken-off stubs of a dropped arch bay and of a timber bay, and the
timber debris in the river (the other wrecks and debris: wreck_modules.py). Frame and conventions as bridge_modules.py; the debris
sits about the usual road-bridge water level (ROAD_WATER), the game lowers or raises it per type.
"""
import math
import random

import bridge_modules as B
import buildkit as K


def arch_bay_x(mats):
    """A dropped arch bay: the arch ring and spandrels broken off a few metres out from each pier,
    ragged tops, the deck ending in a torn edge, the parapets in stubs."""
    m = K.Mesh('arch.bay_x')
    L = B.LEN['arch.bay'] / 2
    pts = B._arch_pts()
    r = (B.A_HALF ** 2 + B.A_RISE ** 2) / (2 * B.A_RISE)
    cz = B.A_SPRING + B.A_RISE - r
    keep = 3
    rnd = random.Random(4)
    for side in (-1, 1):
        y = side * B.A_FACE
        out = (0, side, 0)
        m.quad((-L, y, B.BOTTOM), (-B.A_HALF, y, B.BOTTOM), (-B.A_HALF, y, -0.3), (-L, y, -0.1), mats['mas_s'], out)
        m.quad((B.A_HALF, y, B.BOTTOM), (L, y, B.BOTTOM), (L, y, -0.1), (B.A_HALF, y, -0.3), mats['mas_s'], out)
        for seg in (pts[:keep + 1], pts[-keep - 1:]):
            for (ax, az), (bx, bz) in zip(seg, seg[1:]):
                top_a = -0.2 - rnd.random() * 1.2
                top_b = -0.2 - rnd.random() * 1.2
                m.quad((ax, y, az), (bx, y, bz), (bx, y, max(bz + 0.3, top_b)), (ax, y, max(az + 0.3, top_a)), mats['mas_s'], out)
    for seg in (pts[:keep + 1], pts[-keep - 1:]):
        for (ax, az), (bx, bz) in zip(seg, seg[1:]):
            mx, mz = (ax + bx) / 2, (az + bz) / 2
            m.quad((ax, -B.A_FACE, az), (bx, -B.A_FACE, bz), (bx, B.A_FACE, bz), (ax, B.A_FACE, az), mats['vouss'], (-mx, 0, cz - mz))
        # The broken face of the ring.
        (ex, ez) = seg[-1] if seg[0][0] < 0 else seg[0]
        m.quad((ex, -B.A_FACE, ez), (ex, B.A_FACE, ez), (ex, B.A_FACE, ez + 0.65), (ex, -B.A_FACE, ez + 0.65), mats['rubble'], (-ex, 0, 0))
    for sx in (-1, 1):
        x = sx * B.A_HALF
        m.quad((x, -B.A_FACE, B.BOTTOM), (x, B.A_FACE, B.BOTTOM), (x, B.A_FACE, B.A_SPRING), (x, -B.A_FACE, B.A_SPRING), mats['mas'], (-sx, 0, 0))
        # Deck stubs with a torn edge over each pier.
        x0, x1 = sorted((sx * L, sx * (B.A_HALF - 1.4)))
        m.box(x0, x1, -B.A_PAR + 0.3, B.A_PAR - 0.3, -0.5, 0.0, mats['setts'], skip='-z')
        for side in (-1, 1):
            y0, y1 = sorted((side * B.A_FACE, side * B.A_PAR))
            m.box(x0, x1, y0, y1, 0.0, 0.3 + rnd.random() * 0.5, mats['mas_s'], skip='-z')
    return m


def timber_bay_x(mats):
    """A blown-out trestle bay: stringer stubs from each bent, charred and splintered, planks hanging
    down into the gap."""
    m = K.Mesh('timber.bay_x')
    L = B.LEN['timber.bay'] / 2
    rnd = random.Random(6)
    for sx in (-1, 1):
        x_end = sx * (L - 0.9 - rnd.random() * 0.4)
        for y in (-2.4, -1.2, 0.0, 1.2, 2.4):
            x0, x1 = sorted((sx * L, x_end + sx * (rnd.random() - 0.5) * 0.5))
            m.box(x0, x1, y - 0.16, y + 0.16, -0.62, -0.18, mats['char'])
        x0, x1 = sorted((sx * L, x_end))
        m.box(x0, x1, -B.W_DECK, B.W_DECK, -0.18, 0.0, mats['char'])
        for k in range(4):
            y = -2.2 + 1.4 * k + (rnd.random() - 0.5) * 0.4
            ang = 0.9 + rnd.random() * 0.5
            hx = x_end
            dz = -2.2 * math.sin(ang)
            dx = -sx * 2.2 * math.cos(ang) * 0.4
            B.beam(m, (hx, y, -0.1), (hx + dx, y + 0.1, -0.1 + dz), 0.05, 0.26, mats['planks'], up=(0, 1, 0))
    return m


def debris_timber(mats):
    """Broken trestle in the river: snapped piles, planks and stringers lying across the current."""
    m = K.Mesh('debris.timber')
    rnd = random.Random(13)
    w = B.ROAD_WATER
    for _ in range(9):
        x = (rnd.random() - 0.5) * 6
        y = (rnd.random() - 0.5) * 6
        a = rnd.random() * math.pi
        ln = 2 + rnd.random() * 3
        dz = (rnd.random() - 0.3) * 1.2
        B.beam(m, (x - math.cos(a) * ln / 2, y - math.sin(a) * ln / 2, w - 0.15), (x + math.cos(a) * ln / 2, y + math.sin(a) * ln / 2, w - 0.15 + dz),
               0.3, 0.22, mats['char' if rnd.random() < 0.5 else 'timber'])
    for _ in range(3):
        x = (rnd.random() - 0.5) * 5
        y = (rnd.random() - 0.5) * 5
        m.cyl(x, y, w - 1.5, w + 0.4 + rnd.random() * 0.6, 0.18, 0.15, mats['char'], seg=6)
    return m


BUILDERS = {
    'arch.bay_d': lambda mats: B.arch_bay(mats, 'arch.bay_d', dmg=True),
    'arch.bay_x': arch_bay_x,
    'arch.end_d': lambda mats: B.arch_end(mats, 'arch.end_d', dmg=True),
    'truss.panel_d': lambda mats: B.truss_panel(mats, 'truss.panel_d', dmg=True),
    'timber.bay_d': lambda mats: B.timber_bay(mats, 'timber.bay_d', dmg=True),
    'timber.bay_x': timber_bay_x,
    'rail.span_d': lambda mats: B.rail_span(mats, 'rail.span_d', dmg=True),
    'debris.timber': debris_timber,
}

LEN = {
    'arch.bay_d': B.LEN['arch.bay'], 'arch.bay_x': B.LEN['arch.bay'], 'arch.end_d': B.LEN['arch.end'],
    'truss.panel_d': B.LEN['truss.panel'], 'timber.bay_d': B.LEN['timber.bay'], 'timber.bay_x': B.LEN['timber.bay'],
    'rail.span_d': B.LEN['rail.span'], 'debris.timber': 0.0,
}
