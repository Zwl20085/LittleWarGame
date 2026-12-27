"""
Works (5.0 trains and fortifications, stages 1c and 3) for the structure renderer
(src/render/fortArt/), each with its construction site and ruin. Same model as make_forts.py /
make_econ.py (it reuses make_forts.build()). One map with its atlas: works.
Run headless from the repo root, holding `.perf.lock.d` by the queue rule (a Blender bake counts):

    blender -b -P assets-src/structures/make_works.py -- <repo root>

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


# ---------------------------------------------------------------- build

WORKS = {
    'at_emplacement': dict(build=at_emplacement, dress=at_emplacement_dress, site=at_emplacement_site, ruin=at_emplacement_ruin, wall=AT_WALL, top=AT_TOP, slab=SLAB),
    'minefield': dict(build=minefield, dress=minefield_dress, site=minefield_site, ruin=minefield_ruin, wall=1.1, top=1.6, slab=0.1, foot=(MF_X, MF_Y), keep_thin=True),
}


if __name__ == '__main__':
    import make_forts as MF
    MF.build('works', WORKS)
