"""
Works and economic zones (5.0 trains and fortifications, stages 1c and 3) for the structure renderer
(src/render/fortArt/), each with its construction site and ruin. Same model as make_forts.py /
make_econ.py (it reuses make_forts.build()). Three maps, each its own atlas: works, zones, zone3.
Run headless from the repo root, holding `.perf.lock.d` by the queue rule (a Blender bake counts):

    blender -b -P assets-src/structures/make_works.py -- <repo root> [works] [zones] [zone3]

Footprints and heights follow the old procedural models in src/render/worksModels.ts (Blender
y = -three z; +X toward the structure's facing). Everything stays inside the footprint plus 1 m.
The strongpoint and fortress moved to make_strong.py in stage 3.

  at_emplacement 7 x 7    horseshoe of sandbags (4 courses) open to the rear, timber-revetted gun pit
                          floor; dress: camouflage net on four poles, ammunition boxes; site: a
                          half-built ring, loose sacks, shovels, planks.
  minefield      18 x 48  (authored; the game stretches it) 1.35 m stakes every 4 m, three wire
                          strands, pale cloth strips on the top strand; dress: warning signs on all
                          four sides, red row-end flags, five staggered rows of disturbed earth;
                          site: a few stakes and a wire coil.
  ezone1         16 x 14  workshop yard: two timber sheds and a corrugated one, crates, drums, cart ruts.
  ezone2         22 x 20  brick workshop 12 x 8 + corrugated shed 6 x 5, two chimneys (11 and 9 m), yard.
  ezone3         30 x 26  brick hall 18 x 11 with sawtooth roof, brick block, concrete block, three
                          chimneys (16 / 14 / 15 m), steel water tower, low wall on three sides, yard.
"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from works_kit import *  # noqa: E402,F401,F403  (helpers, materials, part ids S / D / X, F, K, ME)
from works_kit import F, K, ME, S, D, X  # noqa: E402,F401


# ---------------------------------------------------------------- anti-tank emplacement

AT_R = 3.15
AT_WALL = 1.2
AT_TOP = 2.0
AT_BAG = (0.7, 0.44, 0.3)
AT_A0, AT_A1 = -PI * 0.75, PI * 0.75
AT_POLES = ((2.0, 2.0), (2.0, -2.0), (-2.0, 2.0), (-2.0, -2.0))


def at_emplacement(M):
    ext(M)
    out = [K.box('atfloor', (6.0, 6.0, 0.3), (0, 0, 0.0), M['plank'], S)]
    for i in range(5):
        out.append(K.box(f'atpl{i}', (0.02, 5.9, 0.02), (-2.4 + i * 1.2, 0, 0.16), M['timber'], S))
    out.append(K.cyl('atgun', 1.2, 0.05, (0.3, 0, 0.175), M['concrete_dark'], S, verts=10))
    # Timber revetment inside the sandbag ring: boards and stakes.
    r = AT_R - 0.5
    n = 14
    for i in range(n):
        a = AT_A0 + 0.05 + (AT_A1 - AT_A0 - 0.1) * (i + 0.5) / n
        out.append(K.box(f'atrv{i}', (0.05, r * (AT_A1 - AT_A0 - 0.1) / n * 0.97, 0.9), (math.cos(a) * r, math.sin(a) * r, 0.6), M['plank'], S, rot=(0, 0, a + PI / 2 - PI / 2)))
    for i in range(0, n + 1, 2):
        a = AT_A0 + 0.05 + (AT_A1 - AT_A0 - 0.1) * i / n
        out.append(K.box(f'atrs{i}', (0.1, 0.1, 1.1), (math.cos(a) * (r - 0.06), math.sin(a) * (r - 0.06), 0.65), M['timber'], S))
    out += bag_arc('atbag', AT_R, AT_A0, AT_A1, 4, M, S, seed=3, size=AT_BAG)
    return out


def at_emplacement_dress(M):
    ext(M)
    rnd = random.Random(4)
    out = []
    for i, (x, y) in enumerate(AT_POLES):
        out.append(K.cyl(f'atpole{i}', 0.045, AT_TOP, (x, y, AT_TOP / 2), M['timber'], D, verts=6))

    def zfn(x, y):
        m = max(abs(x), abs(y))
        return AT_TOP - 0.05 - 0.28 * max(0.0, 1 - m / 2.0) - 0.45 * max(0.0, m - 2.0)
    out.append(net_grid('atnet', -2.7, 2.7, -2.7, 2.7, 8, zfn, 0.03, M['netolive'], D))
    for i in range(5):
        x, y = rnd.uniform(-1.6, 1.6), rnd.uniform(-1.6, 1.6)
        out.append(K.box(f'atgar{i}', (rnd.uniform(0.7, 1.2), rnd.uniform(0.5, 0.9), 0.03), (x, y, zfn(x, y) + 0.04), M['netbrown'], D, rot=(0, 0, rnd.uniform(0, PI))))
    for i, (x, y) in enumerate(((-3.5, -0.9), (-3.5, 0.05), (-3.5, 1.0), (-3.5, -0.4), (-3.45, 0.55), (-3.0, -2.2))):
        z0 = 0.15 + (0.26 if i in (3, 4) else 0.0)
        out.append(K.box(f'atam{i}', (0.5, 0.3, 0.26), (x, y, z0 + 0.13), M['ammo'], D, rot=(0, 0, rnd.uniform(-0.1, 0.1))))
    return out


def at_emplacement_site(M):
    ext(M)
    rnd = random.Random(14)
    out = bag_arc('atsb', AT_R, -PI * 0.6, PI * 0.15, 2, M, X, seed=5, size=AT_BAG)
    for i in range(7):
        out.append(bag(f'atsp{i}', 2.1 + (i % 3) * 0.55 + rnd.uniform(-0.05, 0.05), -2.6 + (i // 3) * 0.2 - 0.5 * (i % 3) * 0.0 + 0.3 * (i % 2), (i // 3) * 0.26, rnd.uniform(0, 3), M, X, size=AT_BAG))
    for i, (x, y, a) in enumerate(((-1.5, 2.4, 0.5), (-2.0, 2.1, -0.4))):
        out.append(K.box(f'atsh{i}', (1.1, 0.04, 0.04), (x, y, 0.35), M['timber'], X, rot=(0, -0.6, a)))
        out.append(K.box(f'atsb{i}', (0.22, 0.24, 0.02), (x + math.cos(a) * 0.45, y + math.sin(a) * 0.45, 0.06), M['steel_m'], X, rot=(0, 0, a)))
    for i in range(3):
        out.append(F.plank(f'atspl{i}', (2.0, 0.26, 0.05), (-0.5, 3.3, 0.03 + i * 0.05), M, X, rot=(0, 0, 0.08 * i)))
    return out


def at_emplacement_ruin(M):
    ext(M)
    rnd = random.Random(24)
    out = [K.box('ratfloor', (6.0, 6.0, 0.3), (0, 0, 0.0), M['plank'], S, rot=(0.02, 0.03, 0))]
    for i in range(14):
        a = rnd.uniform(AT_A0, AT_A1)
        out.append(bag(f'ratb{i}', math.cos(a) * rnd.uniform(2.9, 3.4), math.sin(a) * rnd.uniform(2.9, 3.4), rnd.choice((0.0, 0.0, 0.28)), rnd.uniform(0, 3), M, S, alt=i % 2 == 0, size=AT_BAG))
    out.append(rubble_heap('ratm', M, 0, 0, 5.0, 5.0, 2.0, amp=0.35, res=1.0, mat='bare'))
    for i in range(4):
        out.append(K.box(f'ratpl{i}', (rnd.uniform(1.0, 2.2), 0.2, 0.05), (rnd.uniform(-2, 2), rnd.uniform(-2, 2), 0.3 + 0.1 * i), M['char'], S, rot=(rnd.uniform(-0.3, 0.3), rnd.uniform(-0.3, 0.3), rnd.uniform(0, PI))))
    for i, (x, y) in enumerate(AT_POLES[:2]):
        out.append(K.cyl(f'ratpole{i}', 0.045, 1.2, (x + 0.5, y, 0.1), M['char'], S, rot=(PI / 2 * 0.95, 0.1, rnd.uniform(0, 3)), verts=5))
    out += scatter('rat', M, 0, 0, 6.0, 6.0, 8, rnd, smax=0.5, mats=('rubble',))
    return out


# ---------------------------------------------------------------- minefield

MF_X, MF_Y = 18.0, 48.0
MF_HX, MF_HY = MF_X / 2, MF_Y / 2


# Thin parts, held to a minimum screen width when far (fortMaterial.ts THIN): structure, dressing.
THIN_S, THIN_D = 5, 6
MF_ROWS = (-17.0, -8.5, 0.0, 8.5, 17.0)   # mine rows across the field (y), staggered patches along x


def mf_tapes(M):
    M.setdefault('tape', F.flat('tape', (0.78, 0.74, 0.6), 0.8))
    M.setdefault('loam', F.flat('loam', (0.3, 0.245, 0.165), 0.95))
    return M


def minefield(M):
    """Perimeter fence read at mid zoom: tall stakes every 4 m, three wire strands, pale tape strips."""
    ext(M)
    mf_tapes(M)
    rnd = random.Random(2)
    out = []
    ys = [-MF_HY + 4.0 * i for i in range(13)]
    xs = [-MF_HX + 4.5 * i for i in range(1, 4)]
    posts = [(x, y) for x in (-MF_HX, MF_HX) for y in ys] + [(x, y) for x in xs for y in (-MF_HY, MF_HY)]
    for i, (x, y) in enumerate(posts):
        out.append(K.cyl(f'mfs{i}', 0.075, 1.35, (x, y, 0.62), M['timber'], THIN_S, verts=4, rot=(rnd.uniform(-0.05, 0.05), rnd.uniform(-0.05, 0.05), 0)))
    for j, z in enumerate((0.35, 0.75, 1.15)):
        for sx in (-1, 1):
            out.append(K.box(f'mfwy{sx}{j}', (0.03, MF_Y, 0.03), (sx * MF_HX, 0, z), M['wirem'], THIN_S))
        for sy in (-1, 1):
            out.append(K.box(f'mfwx{sy}{j}', (MF_X, 0.03, 0.03), (0, sy * MF_HY, z), M['wirem'], THIN_S))
    # Pale cloth strips tied on the top strand midway between stakes: the line reads from far off.
    for sx in (-1, 1):
        for i in range(0, 12, 2):
            out.append(K.box(f'mfty{sx}{i}', (0.02, 0.5, 0.22), (sx * MF_HX, -MF_HY + 2.0 + 4.0 * i, 1.04), M['tape'], THIN_S))
    for sy in (-1, 1):
        for i, x in enumerate((-6.75, -2.25, 2.25, 6.75)):
            out.append(K.box(f'mftx{sy}{i}', (0.5, 0.02, 0.22), (x, sy * MF_HY, 1.04), M['tape'], THIN_S))
    return out


def tri_sign(name, x, y, z, w, thick, mat, p, up=False):
    """Triangular plate facing -X (point down unless `up`), base z..z+0.78*w/0.9."""
    h = 0.78 * w / 0.9
    prof = [(-w / 2, 0.0), (w / 2, 0.0), (0.0, h)] if up else [(w / 2, h), (-w / 2, h), (0.0, 0.0)]
    o = K.prism(name, prof, thick, 0.0, mat, p)
    return place(o, (x, y, z), (0, 0, PI / 2))


def mine_strip(name, x0, x1, centre, half, mat, p, step=0.6):
    """A low ribbon of dug earth along X: smooth ragged edges (no grid stairs), crowned 5 cm."""
    import bmesh
    bm = bmesh.new()
    across = ((-1.0, 0.01), (-0.5, 0.038), (0.0, 0.05), (0.5, 0.038), (1.0, 0.01))
    n = max(2, int((x1 - x0) / step))
    cols = []
    for i in range(n + 1):
        x = x0 + (x1 - x0) * i / n
        taper = min(1.0, (x - x0) / 0.8, (x1 - x) / 0.8)
        c, h = centre(x), half(x) * max(0.15, taper)
        cols.append([bm.verts.new((x, c + u * h, z)) for u, z in across])
    for i in range(n):
        for k in range(len(across) - 1):
            bm.faces.new((cols[i][k], cols[i + 1][k], cols[i + 1][k + 1], cols[i][k + 1]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces:
        if f.normal.z < 0:
            f.normal_flip()
    return K._finish(K._obj_from_bm(name, bm), mat, p, smooth_angle=70.0)


def minefield_dress(M):
    """Signs on all four sides, row-end flags, and rows of disturbed earth (not a carpet)."""
    ext(M)
    mf_tapes(M)
    rnd = random.Random(12)
    out = []
    signs = [(-MF_HX - 0.5, y, 0.0) for y in (-18.0, -6.0, 6.0, 18.0)] + [(MF_HX + 0.5, y, PI) for y in (-12.0, 12.0)]
    signs += [(x, -MF_HY - 0.5, PI / 2) for x in (-4.5, 4.5)] + [(x, MF_HY + 0.5, -PI / 2) for x in (-4.5, 4.5)]
    for i, (x, y, yaw) in enumerate(signs):
        c, s_ = math.cos(yaw), math.sin(yaw)
        out.append(K.cyl(f'mfpost{i}', 0.05, 1.6, (x + 0.08 * c, y + 0.08 * s_, 0.8), M['timber'], THIN_D, verts=5))
        out.append(place(tri_sign(f'mfsr{i}', 0, 0, 0.72, 1.25, 0.03, M['redsign'], THIN_D), (x, y, 0), (0, 0, yaw)))
        out.append(place(tri_sign(f'mfsw{i}', -0.03, 0, 0.9, 0.8, 0.02, M['sign'], THIN_D), (x, y, 0), (0, 0, yaw)))
    for r, y in enumerate(MF_ROWS):
        # Row-end marker stakes with a red flag at both fences.
        for sx in (-1, 1):
            x = sx * (MF_HX - 0.8)
            out.append(K.cyl(f'mfrs{r}{sx}', 0.04, 1.1, (x, y, 0.55), M['timber'], THIN_D, verts=4))
            out.append(K.box(f'mfrf{r}{sx}', (0.02, 0.42, 0.28), (x, y + 0.22, 0.96), M['redsign'], THIN_D))
        # Disturbed earth: the row's dug strip, ragged and low (lighter loam, not dark holes), with the
        # mines' low humps along it; the strips stop short of the fences.
        ph = rnd.uniform(0, 6.3)
        wob = rnd.uniform(0.25, 0.5)

        out.append(mine_strip(f'mfp{r}', -MF_HX + 1.6, MF_HX - 1.6, lambda x, y=y, ph=ph, wob=wob: y + wob * math.sin(x * 0.45 + ph),
                              lambda x, ph=ph: 0.75 + 0.35 * math.sin(x * 1.3 + ph * 2.0) + 0.2 * math.sin(x * 3.1 + ph), M['loam'], D))
        off = 0.9 if r % 2 else 0.0
        x = -MF_HX + 2.0 + off
        while x < MF_HX - 2.0:
            hr = rnd.uniform(0.2, 0.28)
            yy = y + wob * math.sin(x * 0.45 + ph) + rnd.uniform(-0.25, 0.25)
            out.append(K.cyl(f'mfm{r}_{int(x * 10)}', hr, 0.08, (x, yy, 0.07), M['loam'], D, verts=6, r2=hr * 0.45))
            x += rnd.uniform(1.4, 2.2)
    return out


def minefield_site(M):
    ext(M)
    rnd = random.Random(22)
    out = []
    for i in range(3):
        out.append(K.cyl(f'mfss{i}', 0.06, 1.1, (-MF_HX + 0.5, -MF_HY + 3.0 + i * 4.0, 0.55), M['timber'], X, verts=5))
    for i in range(6):
        out.append(K.cyl(f'mfsl{i}', 0.055, 1.1, (-MF_HX + 2.0 + (i % 3) * 0.2, -MF_HY + 1.2 + (i // 3) * 0.2, 0.06 + 0.11 * (i % 3 == 2) + 0.0), M['timber'], X,
                         verts=5, rot=(PI / 2, 0, 0.2 + 0.05 * i)))
    out.append(K.cyl('mfspool', 0.3, 0.5, (-MF_HX + 3.5, -MF_HY + 2.0, 0.25), M['steel_m'], X, verts=8))
    for k in range(3):
        out.append(torus(f'mfcoil{k}', 0.42, 0.04, M['wirem'], X, (-MF_HX + 3.5, -MF_HY + 2.0, 0.1 + 0.15 * k), segs=10, rsegs=4))
    return out


def minefield_ruin(M):
    ext(M)
    rnd = random.Random(32)
    out = []
    for i in range(18):
        if rnd.random() < 0.5:
            x, y = rnd.choice((-MF_HX, MF_HX)) + rnd.uniform(-0.3, 0.3), rnd.uniform(-MF_HY, MF_HY)
        else:
            x, y = rnd.uniform(-MF_HX, MF_HX), rnd.choice((-MF_HY, MF_HY)) + rnd.uniform(-0.3, 0.3)
        out.append(K.cyl(f'rmfs{i}', 0.06, 1.0, (x, y, 0.07), M['char'], S, verts=5, rot=(PI / 2 + rnd.uniform(-0.15, 0.15), rnd.uniform(-0.15, 0.15), rnd.uniform(0, PI))))
    for i in range(5):
        x, y = rnd.uniform(-6.5, 6.5), -20.0 + i * 9.0 + rnd.uniform(-2, 2)
        out.append(torus(f'rmfc{i}', 0.85, 0.26, M['bare'], S, (x, y, 0.05), segs=8, rsegs=4))
        out.append(K.cyl(f'rmfd{i}', 0.85, 0.03, (x, y, 0.02), M['char'], S, verts=8))
    for i in range(10):
        r = rnd.uniform(0.4, 0.9)
        out.append(K.cyl(f'rmfm{i}', r, 0.12, (rnd.uniform(-7.5, 7.5), rnd.uniform(-22, 22), 0.05), M['bare'], S, verts=6, r2=r * 0.5))
    return out


# ---------------------------------------------------------------- economic zone 1: workshop yard (16 x 14, wall 3.2)

Z1X, Z1Y, Z1H = 16.0, 14.0, 3.2
Z1_SHEDS = (  # cx, cy, w, d, wall material, roof material, roof, door y offset
    (-2.0, 3.0, 7.0, 5.0, 'dboards', 'dsheet', 'gable', 0.5),
    (3.0, -3.5, 5.0, 4.0, 'dsheet', 'dsheet', 'mono', 0.0),
    (-4.0, -4.0, 4.0, 3.5, 'dboards', 'dsheet', 'gable', 0.0),
)
Z1_TOP = 4.9


def ezone1(M):
    ext(M)
    out = []
    for i, (cx, cy, w, d, wm, rm, rf, dy) in enumerate(Z1_SHEDS):
        out += shed(f'z1s{i}', cx, cy, w, d, Z1H, wm, rm, M, S, roof=rf, rise=1.1 if rf == 'gable' else 0.9, boards=wm == 'dboards', doory=dy)
    # Stove pipe on the big shed.
    out.append(K.cyl('z1pipe', 0.11, 1.4, (-3.6, 3.6, Z1_TOP - 0.7), M['steel_m'], S, verts=6))
    out.append(K.cyl('z1pipec', 0.2, 0.06, (-3.6, 3.6, Z1_TOP - 0.03), M['steel_m'], S, verts=6))
    return out


def ezone1_dress(M):
    ext(M)
    rnd = random.Random(31)
    out = crates('z1c', 5.6, 4.0, 6, M, D, rnd)
    out += crates('z1d', 5.6, 1.6, 3, M, D, rnd, s=0.8)
    for i in range(5):
        out.append(ME.drum(f'z1dr{i}', 6.4 + (i % 3) * 0.78, -5.0 - (i // 3) * 0.8, 0, M, D, red=i == 3))
    out.append(ME.drum('z1drl', 7.3, -3.2, 0, M, D, lying=0.3))
    out += ruts('z1rt', -8.0, 8.0, (-0.9, -0.1), M)
    out += cart('z1ct', -0.6, -0.5, M)
    for i in range(5):
        out.append(F.plank(f'z1pl{i}', (2.6, 0.28, 0.05), (-7.0, 1.4, 0.03 + i * 0.05), M, D, rot=(0, 0, 0.05 * i)))
    out += ME.ladder('z1lad', -0.9, -1.2, 5.55, 2.9, M, D)
    return out


def ezone1_site(M):
    ext(M)
    out = frame_posts('z1fa', -2.0, 3.0, 7.0, 5.0, 2.6, M, n=3)
    out += frame_posts('z1fb', 3.0, -3.5, 5.0, 4.0, 2.4, M, n=2)
    out += frame_posts('z1fc', -4.0, -4.0, 4.0, 3.5, 2.2, M, n=2)
    out += stock('z1m', M, 6.2, 3.0)
    for i in range(2):
        out.append(K.box(f'z1th{i}', (0.9, 0.1, 0.1), (-0.6 + i * 1.1, -0.7, 0.75), M['timber'], X))
        for q in (-1, 1):
            out.append(K.box(f'z1tl{i}{q}', (0.08, 0.08, 0.75), (-0.6 + i * 1.1 + q * 0.38, -0.7, 0.38), M['timber'], X))
    return out


def ezone1_ruin(M):
    ext(M)
    rnd = random.Random(101)
    out = []
    for i, (cx, cy, w, d, wm, rm, rf, dy) in enumerate(Z1_SHEDS):
        out += ruin_block(f'rz1{i}', M, cx, cy, w, d, 0.2, 2.2, wm, rnd, seed=3 + i, nrub=5, nchar=3, roofmat=rm, nroof=2, res=1.4)
    out.append(K.cyl('rz1pipe', 0.11, 1.4, (-3.4, 3.4, 0.5), M['steel_m'], S, rot=(PI / 2, 0.1, 0.5), verts=6))
    return out


# ---------------------------------------------------------------- economic zone 2: brick workshop and shed (22 x 20, wall 4.2)

Z2X, Z2Y, Z2H = 22.0, 20.0, 4.2
Z2_MAIN = (-1.0, 4.0, 12.0, 8.0)
Z2_SHED = (5.0, -5.0, 6.0, 5.0)
Z2_CH = ((-5.0, 11.0, 0.62, 0.48), (2.0, 9.0, 0.55, 0.42))


def ezone2(M):
    ext(M)
    cx, cy, w, d = Z2_MAIN
    out = brick_block('z2m', cx, cy, w, d, Z2H, M)
    out += windows('z2w', cx, cy, w, d, 2.5, 1.5, 1.9, (-4.2, -1.4, 1.4, 4.2), (-1.8, 1.8), M, xfaces=(-1,), arch=0.4)
    # Front (+x): big door with a steel frame and two windows beside it.
    xf = cx + w / 2
    out.append(K.box('z2dr', (0.14, 2.6, 3.0), (xf + 0.07, cy, 1.6), M['dark'], S))
    out.append(K.box('z2dh', (0.2, 3.2, 0.3), (xf + 0.1, cy, 3.3), M['steel_m'], S))
    for q in (-1, 1):
        out.append(K.box(f'z2dp{q}', (0.2, 0.3, 3.2), (xf + 0.1, cy + q * 1.5, 1.7), M['steel_m'], S))
    for q in (-1, 1):
        out += shift(ME.window(f'z2fw{q}', 'x', w / 2, 1, q * 3.0, 2.5, 1.2, 1.9, M, S, glass='fglass', archrise=0.4), cx, cy)
    out.append(gable('z2rf', cx, cy, Z2H + 0.1, d, w, 1.6, 0.35, M['fslate'], S, ridge='x'))
    out.append(K.box('z2rg', (w + 0.8, 0.2, 0.1), (cx, cy, Z2H + 0.1 + 1.6 + 0.03), M['steel_m'], S))
    # Shed: corrugated walls, monopitch roof, wide door.
    scx, scy, sw, sd = Z2_SHED
    out += shed('z2sh', scx, scy, sw, sd, Z2H, 'dsheet', 'dsheet', M, S, roof='mono', rise=1.0, boards=False)
    # Two stacks, standing against the rear (+y) wall of the workshop.
    for i, (x, h, r1, r2) in enumerate(Z2_CH):
        out += chimney(f'z2ch{i}', x, cy + d / 2 + 0.55, h, r1, r2, M)
    return out


def ezone2_dress(M):
    ext(M)
    rnd = random.Random(32)
    out = crates('z2c', 8.0, 2.2, 8, M, D, rnd)
    out += crates('z2e', 8.4, 6.6, 4, M, D, rnd, s=0.85)
    for i in range(8):
        out.append(ME.drum(f'z2dr{i}', -9.6 - (i % 2) * 0.78, 1.0 + (i // 2) * 0.8, 0, M, D, red=i == 5))
    out.append(heap('z2coal', -9.2, -4.5, 1.8, 1.3, M, 'coal', D, seed=5))
    out += ruts('z2rt', -10.5, 10.5, (-1.6, -0.8), M)
    out += cart('z2ct', -4.0, -1.2, M)
    for i in range(6):
        out.append(F.plank(f'z2pl{i}', (3.0, 0.28, 0.05), (8.0, 9.2, 0.03 + i * 0.05), M, D, rot=(0, 0, 0.05 * i)))
    for i in range(3):
        out.append(ME.drum(f'z2dl{i}', 9.2 + (i % 2) * 0.8, -5.1 + (i // 2) * 0.8, 0, M, D, red=i == 1))
    return out


def ezone2_site(M):
    ext(M)
    cx, cy, w, d = Z2_MAIN
    out = scaffold_x('z2sc', cx, cy, w, d, Z2H, M)
    scx, scy, sw, sd = Z2_SHED
    out += frame_posts('z2fr', scx, scy, sw, sd, 2.8, M, n=3)
    out += stock('z2m', M, -9.5, -6.5)
    out += stock('z2n', M, 9.0, 7.0)
    return out


def ezone2_ruin(M):
    ext(M)
    rnd = random.Random(111)
    cx, cy, w, d = Z2_MAIN
    scx, scy, sw, sd = Z2_SHED
    out = ruin_block('rz2m', M, cx, cy, w, d, 0.5, 3.4, 'brick', rnd, seed=4, nrub=10, nchar=4, roofmat='fslate', nroof=2, res=1.3)
    out += ruin_block('rz2s', M, scx, scy, sw, sd, 0.2, 2.2, 'dsheet', rnd, seed=7, nrub=4, nchar=2, roofmat='dsheet', nroof=2, res=1.4)
    # One chimney snapped at 4.5 m (ragged top and a fallen piece), the other standing to 3 m.
    x, h, r1, r2 = Z2_CH[0]
    yb = cy + d / 2 + 0.55
    out.append(K.cyl('rz2c0', r1, 4.5, (x, yb, 2.25), M['chimney'], S, r2=r1 * 0.9, verts=10))
    for i in range(3):
        a = i * 2.1
        out.append(K.box(f'rz2j{i}', (0.4, 0.35, 0.5), (x + math.cos(a) * 0.45, yb + math.sin(a) * 0.45, 4.6 + 0.1 * i), M['chimney'], S, rot=(0.1, 0.1, a)))
    out.append(K.cyl('rz2cf', 0.55, 3.2, (x + 1.5, yb + 1.6, 0.6), M['chimney'], S, rot=(PI / 2, 0, 0.5), verts=10))
    x, h, r1, r2 = Z2_CH[1]
    out.append(K.cyl('rz2c1', r1, 3.0, (x, yb, 1.5), M['chimney'], S, r2=r1 * 0.9, verts=10))
    return out


# ---------------------------------------------------------------- economic zone 3: plant (30 x 26, wall 5.4)

Z3X, Z3Y, Z3H = 30.0, 26.0, 5.4
Z3_HALL = (-2.0, 5.0, 18.0, 11.0)
Z3_BLK = (8.0, -6.0, 8.0, 7.0)
Z3_CON = (-8.0, -7.0, 7.0, 6.0)
Z3_CH = ((-9.0, 16.0), (-4.0, 14.0), (1.0, 15.0))
Z3_TOWER = (12.0, 10.0)
Z3_TOP = 16.0


def water_tower(pfx, cx, cy, M, p=S):
    """Steel water tower on four legs: braced frame to 8 m, platform, banded tank, conical roof, ladder, down pipe."""
    out = []
    for sx in (-1, 1):
        for sy in (-1, 1):
            out.append(K.box(f'{pfx}lg{sx}{sy}', (0.22, 0.22, 8.0), (cx + sx, cy + sy, 4.0), M['steel_m'], p))
    for z in (3.0, 6.0, 8.0):
        for sx in (-1, 1):
            out.append(K.box(f'{pfx}lx{z}{sx}', (0.1, 2.0, 0.1), (cx + sx, cy, z), M['steel_m'], p))
            out.append(K.box(f'{pfx}ly{z}{sx}', (2.0, 0.1, 0.1), (cx, cy + sx, z), M['steel_m'], p))
    for (z0, z1) in ((0.0, 3.0), (3.0, 6.0)):
        dz = z1 - z0
        Lb = math.hypot(2.0, dz)
        ang = math.atan2(2.0, dz)
        for s in (-1, 1):
            out.append(K.box(f'{pfx}bx{z0}{s}', (0.06, 0.06, Lb), (cx, cy + s, (z0 + z1) / 2), M['steel_m'], p, rot=(-ang if s > 0 else ang, 0, 0)))
            out.append(K.box(f'{pfx}by{z0}{s}', (0.06, 0.06, Lb), (cx + s, cy, (z0 + z1) / 2), M['steel_m'], p, rot=(0, ang if s > 0 else -ang, 0)))
    out.append(K.box(f'{pfx}pf', (3.4, 3.4, 0.14), (cx, cy, 8.1), M['steel_m'], p))
    out.append(K.cyl(f'{pfx}tk', 1.6, 2.4, (cx, cy, 9.35), M['steel_m'], p, verts=12))
    for z in (8.8, 9.9):
        out.append(K.cyl(f'{pfx}bd{z}', 1.65, 0.08, (cx, cy, z), M['rust'], p, verts=12))
    out.append(K.cyl(f'{pfx}rf', 1.7, 0.7, (cx, cy, 10.9), M['dsheet'], p, r2=0.12, verts=12))
    out.append(K.cyl(f'{pfx}pp', 0.1, 8.0, (cx - 1.3, cy - 1.3, 4.0), M['steel_m'], p, verts=6))
    for q in (-1, 1):
        out.append(K.box(f'{pfx}ld{q}', (0.05, 0.05, 8.2), (cx + 1.15, cy + q * 0.25 - 1.15 * 0 + 1.2, 4.1), M['steel_m'], p))
    for i in range(12):
        out.append(K.box(f'{pfx}lr{i}', (0.04, 0.5, 0.04), (cx + 1.15, cy + 1.2, 0.5 + i * 0.65), M['steel_m'], p))
    return out


def low_wall(pfx, M, p=S):
    """Brick perimeter wall, 1.8 m, on three sides (+y, -y, rear -x): coping and pilasters inside."""
    hy, hx = Z3Y / 2 - 0.2, Z3X / 2 - 0.2
    out = []
    for sg in (-1, 1):
        out.append(K.box(f'{pfx}y{sg}', (Z3X - 0.2, 0.4, 1.8), (0, sg * hy, 0.9), M['brick_dk'], p))
        out.append(K.box(f'{pfx}yc{sg}', (Z3X - 0.2, 0.55, 0.14), (0, sg * hy, 1.87), M['ostone'], p))
        for i in range(7):
            out.append(K.box(f'{pfx}yp{sg}{i}', (0.5, 0.25, 2.0), (-12.5 + i * 4.2, sg * (hy - 0.3), 1.0), M['brick_dk'], p))
    out.append(K.box(f'{pfx}x', (0.4, Z3Y - 0.2, 1.8), (-hx, 0, 0.9), M['brick_dk'], p))
    out.append(K.box(f'{pfx}xc', (0.55, Z3Y - 0.2, 0.14), (-hx, 0, 1.87), M['ostone'], p))
    for i in range(5):
        out.append(K.box(f'{pfx}xp{i}', (0.25, 0.5, 2.0), (-hx + 0.3, -10.0 + i * 5.0, 1.0), M['brick_dk'], p))
    return out


def ezone3(M):
    ext(M)
    cx, cy, w, d = Z3_HALL
    out = brick_block('z3h', cx, cy, w, d, Z3H, M, pil_step=3.6)
    out += windows('z3hw', cx, cy, w, d, 3.2, 1.7, 2.3, (-6.3, -3.8, -1.3, 1.3, 3.8, 6.3), (-2.8, 0.0, 2.8), M, xfaces=(-1,), arch=0.4)
    xf = cx + w / 2
    out.append(K.box('z3dr', (0.14, 3.0, 3.6), (xf + 0.07, cy, 2.0), M['dark'], S))
    out.append(K.box('z3dh', (0.2, 3.6, 0.3), (xf + 0.1, cy, 3.95), M['steel_m'], S))
    for q in (-1, 1):
        out.append(K.box(f'z3dp{q}', (0.2, 0.3, 3.9), (xf + 0.1, cy + q * 1.7, 2.0), M['steel_m'], S))
        out += shift(ME.window(f'z3fw{q}', 'x', w / 2, 1, q * 4.0, 3.2, 1.7, 2.3, M, S, glass='fglass', archrise=0.4), cx, cy)
    # Sawtooth roof (glazed faces toward +x here: slope rises toward the vertical glazing).
    tw = w / 4
    for i in range(4):
        x0 = cx - w / 2 + tw * i
        o = K.prism(f'z3t{i}', [(0.0, 0.0), (tw, 0.0), (tw, 1.9), (0.0, 0.2)], d - 0.4, 0.0, M['fslate'], S)
        out.append(place(o, (x0, cy, Z3H + 0.05)))
        xg = x0 + tw
        out.append(K.box(f'z3g{i}', (0.1, d - 0.8, 1.7), (xg - 0.02, cy, Z3H + 1.05), M['fglass'], S))
        out.append(K.box(f'z3gt{i}', (0.14, d - 0.4, 0.14), (xg - 0.02, cy, Z3H + 1.95), M['steel_m'], S))
        for j in range(3):
            out.append(K.box(f'z3gm{i}{j}', (0.12, 0.1, 1.7), (xg - 0.02, cy - 3.5 + 3.5 * j, Z3H + 1.05), M['steel_m'], S))
    # Second brick block (darker brick) with a gable roof, concrete block with a flat roof.
    bx, by, bw, bd = Z3_BLK
    out += brick_block('z3b', bx, by, bw, bd, Z3H, M, brick='brick_dk', trim='brick', pil_y=False)
    out += windows('z3bw', bx, by, bw, bd, 3.0, 1.3, 1.8, (-2.0, 2.0), (), M, glass='oglass', arch=0.0, xfaces=())
    out.append(K.box('z3bd', (0.12, 1.8, 2.8), (bx + bw / 2 + 0.06, by, 1.5), M['dark'], S))
    out.append(gable('z3brf', bx, by, Z3H + 0.1, bw, bd, 1.4, 0.3, M['dsheet'], S, ridge='y'))
    kx, ky, kw, kd = Z3_CON
    out += [K.box('z3kft', (kw + 0.5, kd + 0.5, 0.4), (kx, ky, -0.05), M['concrete_dark'], S),
            K.box('z3kwl', (kw, kd, Z3H - 0.1), (kx, ky, 0.1 + (Z3H - 0.1) / 2), M['concrete'], S),
            K.box('z3kcp', (kw + 0.4, kd + 0.4, 0.3), (kx, ky, Z3H + 0.05), M['concrete_dark'], S),
            K.box('z3kpar', (kw + 0.1, kd + 0.1, 0.4), (kx, ky, Z3H + 0.35), M['concrete'], S),
            K.box('z3kdr', (0.12, 1.6, 2.6), (kx + kw / 2 + 0.06, ky, 1.4), M['dark'], S)]
    for i, t in enumerate((-1.8, 1.8)):
        for sy in (-1, 1):
            out += shift(ME.window(f'z3kw{sy}{i}', 'y', kd / 2, sy, t, 3.0, 1.2, 1.0, M, S, glass='fglass', sill=False), kx, ky)
    # Three stacks against the hall's rear (+y) wall, water tower, low perimeter wall.
    for i, (x, h) in enumerate(Z3_CH):
        out += chimney(f'z3ch{i}', x, cy + d / 2 + 0.7, h, 0.82, 0.62, M)
    out += water_tower('z3wt', Z3_TOWER[0], Z3_TOWER[1], M)
    out += low_wall('z3lw', M)
    return out


def ezone3_dress(M):
    ext(M)
    rnd = random.Random(33)
    out = crates('z3c', 10.2, 2.4, 8, M, D, rnd)
    out += crates('z3e', 12.8, 4.6, 4, M, D, rnd, s=0.85)
    for i in range(7):
        out.append(ME.drum(f'z3dr{i}', 13.4 - (i % 2) * 0.78, -1.5 - (i // 2) * 0.8, 0, M, D, red=i == 4))
    out.append(heap('z3coal', -12.8, 3.5, 1.6, 1.4, M, 'coal', D, seed=5))
    out += ruts('z3rt', -14.0, 15.0, (-1.9, -1.1), M)
    out += cart('z3ct', 2.0, -1.5, M)
    for i in range(6):
        out.append(F.plank(f'z3pl{i}', (3.2, 0.28, 0.05), (-5.6 + 0.0, -12.0, 0.03 + i * 0.05), M, D, rot=(0, 0, 0.05 * i)))
    # Roof-edge steel ladder and a few more drums at the second block.
    for i in range(4):
        out.append(ME.drum(f'z3db{i}', 4.2 + (i % 2) * 0.78, -10.4 + (i // 2) * 0.0 + 0.0, 0, M, D))
    return out


def ezone3_site(M):
    ext(M)
    cx, cy, w, d = Z3_HALL
    out = scaffold_x('z3sc', cx, cy, w, d, Z3H, M)
    bx, by, bw, bd = Z3_BLK
    out += frame_posts('z3fb', bx, by, bw, bd, 3.0, M, n=2)
    kx, ky, kw, kd = Z3_CON
    out += frame_posts('z3fk', kx, ky, kw, kd, 2.6, M, n=2)
    out += stock('z3m', M, 11.0, 0.5)
    out += stock('z3n', M, -13.0, -2.0)
    return out


def ezone3_ruin(M):
    ext(M)
    rnd = random.Random(121)
    cx, cy, w, d = Z3_HALL
    out = ruin_block('rz3h', M, cx, cy, w, d, 0.5, 3.6, 'brick', rnd, seed=2, nrub=8, nchar=3, roofmat='fslate', nroof=2, res=1.6, seg=4.0)
    bx, by, bw, bd = Z3_BLK
    out += ruin_block('rz3b', M, bx, by, bw, bd, 0.5, 2.8, 'brick_dk', rnd, seed=5, nrub=5, nchar=2, roofmat='dsheet', nroof=1, res=1.6, seg=4.0)
    kx, ky, kw, kd = Z3_CON
    out += ruin_block('rz3k', M, kx, ky, kw, kd, 0.5, 2.4, 'concrete', rnd, seed=8, nrub=5, nchar=0, res=1.6, seg=4.0)
    for i, (x, h) in enumerate(Z3_CH):
        yb = cy + d / 2 + 0.7
        hh = (5.0, 3.0, 4.0)[i]
        out.append(K.cyl(f'rz3c{i}', 0.82, hh, (x, yb, hh / 2), M['chimney'], S, r2=0.76, verts=10))
    out.append(K.cyl('rz3cf', 0.7, 3.4, (-5.5, cy + d / 2 + 3.4, 0.7), M['chimney'], S, rot=(PI / 2, 0, 0.3), verts=10))
    tx, ty = Z3_TOWER
    out.append(K.box('rz3lg', (0.22, 0.22, 3.0), (tx + 1, ty + 1, 1.5), M['steel_m'], S))
    out.append(K.cyl('rz3tk', 1.6, 2.4, (tx - 2.2, ty - 1.2, 1.5), M['steel_m'], S, rot=(PI / 2, 0, 0.5), verts=10))
    out.append(K.cyl('rz3tr', 1.7, 0.7, (tx + 1.2, ty - 2.6, 0.3), M['dsheet'], S, r2=0.12, verts=10, rot=(0.5, 0.2, 0)))
    for i in range(3):
        out.append(K.box(f'rz3lb{i}', (0.2, 0.2, 3.5), (tx + rnd.uniform(-2, 2), ty + rnd.uniform(-3, 0), 0.4), M['steel_m'], S, rot=(0.2, 1.3, rnd.uniform(0, 3))))
    # Perimeter wall: low stubs only along the rear.
    for i in range(6):
        out.append(K.box(f'rz3w{i}', (0.4, 3.6, rnd.uniform(0.3, 1.1)), (-14.8, -10.5 + i * 4.2, 0.4), M['brick_dk'], S, rot=(0, 0, rnd.uniform(-0.05, 0.05))))
    return out


# ---------------------------------------------------------------- build

# Three maps (stage 3): the works, the two smaller zones, the large zone; each its own atlas.
WORKS = {
    'at_emplacement': dict(build=at_emplacement, dress=at_emplacement_dress, site=at_emplacement_site, ruin=at_emplacement_ruin, wall=AT_WALL, top=AT_TOP, slab=SLAB),
    'minefield': dict(build=minefield, dress=minefield_dress, site=minefield_site, ruin=minefield_ruin, wall=1.1, top=1.6, slab=0.1, foot=(MF_X, MF_Y), keep_thin=True),
}
ZONES = {
    'ezone1': dict(build=ezone1, dress=ezone1_dress, site=ezone1_site, ruin=ezone1_ruin, wall=Z1H, top=Z1_TOP, slab=SLAB),
    'ezone2': dict(build=ezone2, dress=ezone2_dress, site=ezone2_site, ruin=ezone2_ruin, wall=Z2H, top=11.0, slab=SLAB),
}
ZONE3 = {
    'ezone3': dict(build=ezone3, dress=ezone3_dress, site=ezone3_site, ruin=ezone3_ruin, wall=Z3H, top=Z3_TOP, slab=SLAB),
}
MAPS = {'works': WORKS, 'zones': ZONES, 'zone3': ZONE3}


if __name__ == '__main__':
    import make_forts as MF
    pick = sys.argv[sys.argv.index('--') + 2:] if '--' in sys.argv else []
    for name, kinds in MAPS.items():
        if not pick or name in pick:
            MF.build(name, kinds)
