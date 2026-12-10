"""
Field positions and the owner pennant (5.0 trains and fortifications, stage 2): the squad's
sandbagged foxhole (`field_cover`), the MG nest (`mg_bunker`) and the faction pennant flown over
finished structures, for the structure renderer (src/render/fortArt/). Run headless from the repo
root (counts as a render: hold `.perf.lock.d` by the queue rule):

    blender -b -P assets-src/structures/make_posts.py -- <repo root>

  field_cover  a scraped pit with a spoil rim, a horseshoe of sandbags two courses high open to the
               rear, loose bags and a spoil heap behind; site: a pile of filled bags and a shovel
  mg_bunker    a ring of sandbags three courses high with a firing gap, a log-and-earth roof on
               four posts over the front half, an ammunition box; site: posts up, bags piled
  pennant      a pole with a swallow-tailed pennant (faction tint on the cloth), origin at its foot
Footprints follow the 4.x models (bag arc at 3.5 m): within 4 m of the centre.
"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fortkit as F  # noqa: E402
from fortkit import K  # noqa: E402

S, D, X = F.STRUCT, F.DRESS, F.SITE


def arc(r, a0, a1, n):
    return [(math.cos(a0 + (a1 - a0) * i / (n - 1)) * r, math.sin(a0 + (a1 - a0) * i / (n - 1)) * r) for i in range(n)]


def rim(r0, r1, h, M, name, mat='bare', p=S):
    """An earth ring from r0 to r1 rising to h at its middle (a scraped pit's spoil rim)."""
    def f(x, y):
        r = math.hypot(x, y)
        if r < r0 - 0.05 or r > r1 + 0.05:
            return -1
        return h * math.sin(math.pi * max(0.0, min(1.0, (r - r0) / (r1 - r0))))
    return F.mound(name, -r1 - 0.1, r1 + 0.1, -r1 - 0.1, r1 + 0.1, f, M[mat], p, res=0.35, seed=5)


# ---------------------------------------------------------------- field cover (foxhole)

def field_cover(M):
    out = [rim(1.2, 3.1, 0.35, M, 'fcrim')]
    # Dark trodden floor of the scrape.
    out.append(F.ngon_prism('fcfloor', 10, 1.35, 1.35, -0.05, 0.02, M['bare'], S))
    out += F.sandbag_wall('fcbag', arc(2.35, -1.25, 1.25, 7), 2, M, S, seed=11)
    return out


def field_cover_dress(M):
    rnd = random.Random(3)
    out = []
    for i in range(4):
        a = rnd.uniform(1.8, 4.4)
        out.append(F.sandbag(f'fcl{i}', math.cos(a) * 2.6, math.sin(a) * 2.6, 0.05, rnd.uniform(0, 3), M, D, alt=i % 2 == 0))

    def spoil(x, y):
        r = ((x + 2.9) / 0.9) ** 2 + (y / 1.6) ** 2
        return 0.45 * (1 - r) if r < 1 else -1
    out.append(F.mound('fcspoil', -3.9, -1.9, -1.7, 1.7, spoil, M['bare'], D, res=0.3, seed=7))
    return out


def field_cover_site(M):
    out = []
    for i in range(5):
        out.append(F.sandbag(f'fcs{i}', -2.2 + (i % 3) * 0.5, -2.2, 0.17 * (i // 3), 0.1 * i, M, X))
    out.append(F.plank('fcshaft', (1.1, 0.05, 0.05), (-1.4, -2.9, 0.35), M, X, rot=(0, -0.5, 0.4), mat='timber'))
    out.append(K.box('fcblade', (0.25, 0.03, 0.3), (-0.95, -2.75, 0.08), M['steel_m'], X, rot=(0, -0.5, 0.4)))
    return out


def field_cover_ruin(M):
    rnd = random.Random(13)
    out = [rim(1.2, 3.1, 0.25, M, 'fcrr')]
    for i in range(9):
        a = rnd.uniform(-1.6, 1.6)
        r = rnd.uniform(1.8, 3.3)
        out.append(F.sandbag(f'fcrb{i}', math.cos(a) * r, math.sin(a) * r, 0.02, rnd.uniform(0, 3), M, S, alt=i % 3 == 0))
    return out


# ---------------------------------------------------------------- MG nest

MG_WALL = 0.5
MG_TOP = 1.45


def mg_bunker(M):
    out = [rim(1.6, 3.4, 0.4, M, 'mgrim', mat='earth')]
    out.append(F.ngon_prism('mgfloor', 12, 1.75, 1.75, -0.05, 0.03, M['bare'], S))
    # Three courses, a firing gap toward the front (+X).
    out += F.sandbag_wall('mgbagl', arc(2.2, 0.22, math.pi * 1.05, 8), 3, M, S, seed=21)
    out += F.sandbag_wall('mgbagr', arc(2.2, -math.pi * 1.05, -0.22, 8), 3, M, S, seed=22)
    for s in (-1, 1):
        for x in (0.2, 1.9):
            out.append(K.cyl(f'mgpost{s}{x}', 0.09, 1.25, (x, s * 1.35, 0.62), M['timber'], S, verts=6))
    for i in range(7):
        out.append(K.cyl(f'mglog{i}', 0.12, 3.2, (0.1 + i * 0.32, 0, 1.3), M['timber'], S, rot=(math.pi / 2, 0, 0), verts=6))
    return out


def mg_bunker_dress(M):
    def cap(x, y):
        if not (-0.1 < x < 2.25 and abs(y) < 1.55):
            return -1
        return MG_TOP - 0.02 + 0.12 * math.cos((y / 1.55) * math.pi / 2)
    out = [F.mound('mgcap', -0.15, 2.3, -1.6, 1.6, cap, M['earth'], D, res=0.3, seed=9)]
    out.append(K.box('mgammo', (0.45, 0.25, 0.22), (-1.2, 0.6, 0.11), M['dark'], D))
    out.append(K.box('mgammo2', (0.45, 0.25, 0.22), (-1.2, 0.95, 0.11), M['dark'], D, rot=(0, 0, 0.2)))
    return out


def mg_bunker_site(M):
    out = []
    for i in range(6):
        out.append(F.sandbag(f'mgs{i}', -2.6 + (i % 3) * 0.55, 2.6, 0.17 * (i // 3), 0.1 * i, M, X))
    for i in range(4):
        out.append(K.cyl(f'mgsl{i}', 0.11, 2.8, (-2.9, -2.2 + i * 0.25, 0.11 + (i % 2) * 0.2), M['timber'], X, rot=(0, math.pi / 2, 0), verts=6))
    return out


def mg_bunker_ruin(M):
    rnd = random.Random(23)
    out = [rim(1.6, 3.4, 0.3, M, 'mgrr', mat='bare')]
    for i in range(12):
        a = rnd.uniform(0, 2 * math.pi)
        r = rnd.uniform(1.6, 3.2)
        out.append(F.sandbag(f'mgrb{i}', math.cos(a) * r, math.sin(a) * r, 0.02, rnd.uniform(0, 3), M, S, alt=i % 2 == 0))
    for i in range(4):
        out.append(K.cyl(f'mgrl{i}', 0.12, rnd.uniform(1.8, 3.0), (rnd.uniform(-1.5, 1.8), rnd.uniform(-1.5, 1.5), 0.13), M['char'] if 'char' in M else M['timber'], S,
                         rot=(math.pi / 2, 0, rnd.uniform(0, 3)), verts=6))
    return out


# ---------------------------------------------------------------- pennant

def pennant(M):
    out = [K.cyl('ppole', 0.05, 3.4, (0, 0, 1.7), M['timber'], S, verts=6, r2=0.035)]
    out.append(K.sphere('pknob', 0.06, (0, 0, 3.42), M['steel_m'], S, segs=6, rings=4))
    # Swallow-tailed cloth toward the rear, faction-tinted (tint 1), with a slight wave.
    cloth = K.prism('pcloth', [(0, 2.65), (0, 3.3), (-1.35, 3.25), (-0.95, 2.97), (-1.35, 2.7)], 0.02, 0, M['sign'], S, tint=1.0)
    for v in cloth.data.vertices:
        v.co.y += 0.08 * math.sin(-v.co.x * 3.0)
    out.append(cloth)
    return out


def nothing(M):
    return []


KINDS = {
    'field_cover': dict(build=field_cover, dress=field_cover_dress, site=field_cover_site, ruin=field_cover_ruin, wall=0.35, top=0.6, slab=0.03),
    'mg_bunker': dict(build=mg_bunker, dress=mg_bunker_dress, site=mg_bunker_site, ruin=mg_bunker_ruin, wall=MG_WALL, top=MG_TOP + 0.2, slab=0.04),
    'pennant': dict(build=pennant, dress=nothing, site=nothing, ruin=lambda M: [K.box('pstub', (0.1, 0.1, 0.4), (0, 0, 0.2), M['timber'], S)], wall=3.3, top=3.5, slab=0.0),
}

if __name__ == '__main__':
    import make_forts as MF
    MF.build('posts', KINDS)
