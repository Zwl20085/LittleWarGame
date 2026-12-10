"""
Roof modules of the town kit (5.0 Phase 5, stage 2): the gabled verge with its gable wall, hip
ends, mansard segments and ends, the flat roof behind a parapet, and the cross gable. Same frame
as town_modules: ridge along X, eaves line at z = 0 on the wall planes y = -+D0/2; end modules
have the end wall plane at X = 0 with the building on the -X side (the layout turns the module
round for the other end).

Hipped forms are built from "rings": a ring is an inset r from the eaves on every side at a
height z (overhang rings have a negative inset). The end piece runs each ring round the end and
back to X = -D0/2, where the straight segments take over.
"""
import math
import facadepaint as FP
from buildkit import Mesh
from town_modules import BBW, BW, D0, OH, RH0, VG, roof_slopes, window_kit

T = 0.12                                # tile thickness over the rafters
PARAPET = 1.1
M_BREAK, M_INSET = 0.62, 0.12           # mansard: break height (of the rise), inset (of the depth)
CG_W, CG_WALL, CG_TOP = 3.2, 1.0, 2.8   # cross gable: width, wall above the eaves, apex
DIMS = dict(parapet=PARAPET, mansardBreak=M_BREAK, mansardInset=M_INSET)


def _ze(over):
    """Height of the roof plane at an overhang `over` beyond the eaves (nominal pitch)."""
    return -over * RH0 / (D0 / 2)


def hip_rings():
    return [(-OH, _ze(OH) + T), (D0 / 2, RH0 + T)]


def mansard_rings():
    return [(-0.2, _ze(0.2) * 3.0 + T), (M_INSET * D0, M_BREAK * RH0 + T), (D0 / 2, RH0 + T)]


def straight(m, M, rings, x0, x1):
    """Both slopes of a straight roof between x0 and x1 from the ring profile."""
    for s in (-1, 1):
        for (ra, za), (rb, zb) in zip(rings, rings[1:]):
            ya, yb = s * (D0 / 2 - ra), s * (D0 / 2 - rb)
            m.quad((x0, ya, za), (x1, ya, za), (x1, yb, zb), (x0, yb, zb), M['tiles'], (0, s * (zb - za), abs(yb - ya)))


def hipped_end(m, M, rings):
    """End piece: each ring band round the end (X = 0 side) and the two sides back to X = -D0/2."""
    for (ra, za), (rb, zb) in zip(rings, rings[1:]):
        hb = max(0.0, D0 / 2 - rb)
        ha = D0 / 2 - ra
        end = [(-ra, -ha, za), (-ra, ha, za), (-rb, hb, zb), (-rb, -hb, zb)]
        if hb < 1e-6:
            end = end[:3]
        m.poly(end, M['tiles'], (zb - za, 0, rb - ra))
        for s in (-1, 1):
            side = [(-ra, s * ha, za), (-D0 / 2, s * ha, za), (-D0 / 2, s * hb, zb), (-rb, s * hb, zb)]
            if hb < 1e-6:
                side = [side[0], side[1], side[3]]
            m.poly(side, M['tiles'], (0, s * (zb - za), rb - ra))
    # Hip ridges (from the eaves corners to the apex), fascia, gutter and soffit round the end.
    (r0, z0), (r1, z1) = rings[0], rings[-1]
    h0 = D0 / 2 - r0
    for s in (-1, 1):
        # A low V-shaped cap lying on the two slopes along the hip (the old upright strip caught
        # the light edge-on and read as a thin pale line across the view).
        a, b = (-r0, s * h0, z0 + 0.02), (-r1, 0.0, z1 + 0.02)
        dx, dy = b[0] - a[0], b[1] - a[1]
        L = math.hypot(dx, dy) or 1.0
        px, py = -dy / L * 0.11, dx / L * 0.11
        at, bt = (a[0], a[1], a[2] + 0.07), (b[0], b[1], b[2] + 0.07)
        for sg in (1, -1):
            ae = (a[0] + sg * px, a[1] + sg * py, a[2])
            be = (b[0] + sg * px, b[1] + sg * py, b[2])
            m.quad(ae, be, bt, at, M['ridge'], (sg * px, sg * py, 0.12))
    m.quad((-r0, -h0, z0 - 0.2), (-r0, h0, z0 - 0.2), (-r0, h0, z0), (-r0, -h0, z0), M['fascia'], (1, 0, 0))
    m.quad((-r0, -h0, z0 - 0.2), (-r0, h0, z0 - 0.2), (0, D0 / 2, -0.1), (0, -D0 / 2, -0.1), M['soffit'], (0, 0, -1))
    m.box(-r0, -r0 + 0.12, -h0, h0, z0 - 0.32, z0 - 0.18, M['zinc'], skip='-x-y+y')
    for s in (-1, 1):
        m.quad((-r0, s * h0, z0 - 0.2), (-D0 / 2, s * h0, z0 - 0.2), (-D0 / 2, s * h0, z0), (-r0, s * h0, z0), M['fascia'], (0, s, 0))


def roof_end(M, name='roof_end'):
    """Verge beyond a gable (X 0 .. VG) with the barge boards, and the gable wall itself."""
    m = Mesh(name)
    roof_slopes(m, M, 0.0, VG)
    edge = D0 / 2 + OH
    ze = _ze(OH)
    for s in (-1, 1):
        m.quad((VG, s * edge, ze - 0.22), (VG, 0, RH0 - 0.22), (VG, 0, RH0 + T), (VG, s * edge, ze + T), M['fascia'], (1, 0, 0))
        m.quad((0, s * edge, ze - 0.22), (VG, s * edge, ze - 0.22), (VG, 0, RH0 - 0.22), (0, 0, RH0 - 0.22), M['soffit'], (0, 0, -1))
    wm = FP.render('r_gable2', top=RH0, damp=0.0)
    m.poly([(0, -D0 / 2, 0), (0, D0 / 2, 0), (0, 0, RH0)], wm, (1, 0, 0))
    m.box(0.0, 0.04, -0.28, 0.28, 1.0, 1.6, M['fascia'], skip='-x')
    return m


def hip_end(M, name='hip_end'):
    m = Mesh(name)
    hipped_end(m, M, hip_rings())
    return m


def mansard_seg(M, name='mansard_seg'):
    """A bay of mansard: steep lower slope with a dormer window (set A), shallow upper slope."""
    m = Mesh(name)
    rings = mansard_rings()
    straight(m, M, rings, -BW / 2, BW / 2)
    (r0, z0), (r1, z1) = rings[0], rings[1]
    wm = FP.render('r_mansard_dormer', top=2.0, damp=0.0, tinted=False, base=(0.42, 0.41, 0.39))
    Mw = dict(M, wallmat=wm)
    for s in (-1, 1):
        y = s * (D0 / 2 - r0) - s * 0.05
        m.quad((-BW / 2, y, z0 - 0.2), (BW / 2, y, z0 - 0.2), (BW / 2, y, z0), (-BW / 2, y, z0), M['fascia'], (0, s, 0))
        # Dormer: a front with a window standing out of the steep slope, a lead-covered top.
        yf = s * (D0 / 2 - r0 - 0.15)
        dz0, dz1 = z0 + 0.4, z0 + 0.4 + 1.5
        if s < 0:
            m.wall(-0.6, 0.6, dz0, dz1, [(-0.38, 0.38, dz0 + 0.25, dz1 - 0.2)], wm, y=yf, var=1)
            window_kit_var(m, Mw, -0.38, 0.38, dz0 + 0.25, dz1 - 0.2, yf)
            m.quad((-0.7, yf - 0.15, dz1), (0.7, yf - 0.15, dz1), (0.7, yf + 1.0, dz1 + 0.3), (-0.7, yf + 1.0, dz1 + 0.3), M['zinc'], (0, -0.3, 1), var=1)
            for x in (-0.6, 0.6):
                m.quad((x, yf, dz0), (x, yf + 1.0, dz0 + 1.0), (x, yf + 1.0, dz1 + 0.3), (x, yf, dz1), wm, (x, 0, 0), var=1)
    return m


def window_kit_var(m, M, x0, x1, z0, z1, y):
    """Glass and a frame for the mansard dormer (variant set A, offset to the dormer face)."""
    m.quad((x0 + 0.05, y + 0.12, z0 + 0.05), (x1 - 0.05, y + 0.12, z0 + 0.05), (x1 - 0.05, y + 0.12, z1 - 0.05), (x0 + 0.05, y + 0.12, z1 - 0.05), M['glass'], (0, -1, 0), var=1)
    m.reveal(x0, x1, z0, z1, 0.12, M['wallmat'], y=y, var=1)
    cx = (x0 + x1) / 2
    m.quad((cx - 0.03, y + 0.1, z0), (cx + 0.03, y + 0.1, z0), (cx + 0.03, y + 0.1, z1), (cx - 0.03, y + 0.1, z1), M['frame'], (0, -1, 0), var=1)


def mansard_end(M, name='mansard_end'):
    m = Mesh(name)
    hipped_end(m, M, mansard_rings())
    return m


def flat_roof(M, name='flat_roof'):
    """Flat roof on a unit footprint (X, Y in -0.5..0.5), the layout scales it to w x d: tarred
    gravel, a roof hatch, vent pipes and two chimney stacks."""
    m = Mesh(name)
    gm = FP.stone('f_gravel', block=(0.5, 0.5), base=(0.2, 0.19, 0.18), channel=0.002, lichen=0.6)
    m.quad((-0.5, -0.5, 0.05), (0.5, -0.5, 0.05), (0.5, 0.5, 0.05), (-0.5, 0.5, 0.05), gm, (0, 0, 1))
    m.box(-0.12, -0.04, 0.1, 0.2, 0.05, 0.7, M['zinc'], skip='-z')
    for (x, y) in ((0.3, -0.25), (-0.3, 0.28)):
        m.box(x - 0.05, x + 0.05, y - 0.04, y + 0.04, 0.0, 1.6, M['brick'], skip='-z')
    for (x, y) in ((0.1, -0.3), (0.2, 0.3)):
        m.cyl(x, y, 0.0, 0.9, 0.012, 0.012, M['iron'], seg=6)
    return m


def blk_parapet(M, name='blk_parapet'):
    """Parapet over a flat roof: render front, coping stone, inner face; a drain spout."""
    m = Mesh(name)
    wm = FP.render('r_parapet', top=PARAPET, damp=0.0)
    m.wall(-BBW / 2, BBW / 2, 0.0, PARAPET - 0.12, [], wm)
    m.box(-BBW / 2, BBW / 2, -0.06, 0.34, PARAPET - 0.12, PARAPET, M['course'], skip='-x+x-z')
    m.quad((-BBW / 2, 0.28, 0.0), (BBW / 2, 0.28, 0.0), (BBW / 2, 0.28, PARAPET - 0.12), (-BBW / 2, 0.28, PARAPET - 0.12), wm, (0, 1, 0))
    m.box(-0.05, 0.05, -0.3, 0.0, 0.05, 0.12, M['zinc'], skip='+y')
    return m


def cross_gable(M, name='cross_gable'):
    """Wall gable rising from the front eaves with a window, its own small roof running back into
    the main roof (y 0 .. 3)."""
    m = Mesh(name)
    wm = FP.render('r_cross_gable', sills=[(-0.55, 0.55, 0.2)], top=CG_TOP, damp=0.0)
    Mw = dict(M, wallmat=wm)
    hw = CG_W / 2
    m.wall(-hw, hw, 0.0, CG_WALL, [(-0.45, 0.45, 0.25, 0.95)], wm)
    m.poly([(-hw, 0, CG_WALL), (hw, 0, CG_WALL), (0, 0, CG_TOP)], wm, (0, -1, 0))
    window_kit(m, Mw, -0.45, 0.45, 0.25, 0.95, depth=0.18, shutters=False, hood=False)
    for s in (-1, 1):
        x = s * (hw + 0.25)
        m.quad((x, -0.25, CG_WALL - 0.15), (0, -0.25, CG_TOP + 0.15), (0, 3.0, CG_TOP + 0.15), (x, 3.0, CG_WALL - 0.15), M['tiles'], (s, 0, 1.2))
        m.quad((x, -0.25, CG_WALL - 0.3), (0, -0.25, CG_TOP), (0, -0.25, CG_TOP + 0.15), (x, -0.25, CG_WALL - 0.15), M['fascia'], (0, -1, 0))
    return m


def build_all(M):
    mods = {
        'roof_end': roof_end(M), 'hip_end': hip_end(M), 'mansard_seg': mansard_seg(M), 'mansard_end': mansard_end(M),
        'flat_roof': flat_roof(M), 'blk_parapet': blk_parapet(M), 'cross_gable': cross_gable(M),
    }
    tiles = [('roof_end', 256, 256), ('hip_end', 512, 512), ('mansard_seg', 512, 512), ('mansard_end', 512, 512),
             ('flat_roof', 256, 256), ('blk_parapet', 256, 256), ('cross_gable', 256, 256)]
    return mods, tiles


UPPER = {'roof_end', 'hip_end', 'mansard_seg', 'mansard_end', 'flat_roof', 'blk_parapet', 'cross_gable'}
