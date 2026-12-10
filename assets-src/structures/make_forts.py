"""
Fortifications (5.0 trains and fortifications, stage 1): a concrete pillbox and an earth-covered
bunker, each with its construction site and ruin, for the structure renderer
(src/render/fortArt/). Run headless from the repo root:

    blender -b -P assets-src/structures/make_forts.py -- <repo root>

Generic period designs (no particular fortification line):
  pillbox  octagonal board-marked concrete drum on a footing, battered walls, five embrasures
           with stepped splays toward the front, overhanging roof slab with a vent and a
           periscope, rear door behind a blast wall; dressed with a sandbag apron in front and an
           earth bank round the foot; site: shutter-board formwork, rebar, props, stacked boards
           and cement sacks; ruin: wall stubs, the roof slab broken and slumped, rubble, bars.
  bunker   low concrete casemate with two embrasures and splayed wing walls in front, everything
           else under an earth mound with turf, logs on top, vent and periscope, a revetted
           entrance trench at the rear; site: formwork, rebar, props; ruin: the front blown in,
           the slab cracked and sagging, earth slumped, logs thrown.

Writes public/assets/structures/forts.glb (meshes <kind><level>, <kind>_ruin<level>), forts.webp,
forts_n.png, forts_orm.png and the kinds' entries in forts.json.
"""
import json
import math
import os
import random
import sys

import bpy
from mathutils import Matrix

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fortkit as F  # noqa: E402
from fortkit import K, T  # noqa: E402

ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
REPO = next((a for a in ARGS if os.path.isdir(a)), None) or os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(REPO, 'public', 'assets', 'structures')
TEX = int(os.environ.get('FORT_TEX', 1024))
os.makedirs(OUT, exist_ok=True)

ROT8 = math.pi / 8
LOD_RATIOS = (1.0, 0.35, 0.1)
LOD_PPM = [5.0, 1.8]
S, D, X = F.STRUCT, F.DRESS, F.SITE


# ---------------------------------------------------------------- pillbox

PB_R = 3.0
PB_WALL = 2.25
PB_TOP = 2.85


def pillbox(M):
    out = [F.ngon_prism('pbfoot', 8, 3.55, 3.5, -0.25, 0.12, M['concrete_dark'], S, ROT8)]
    out.append(F.ngon_prism('pbwall', 8, PB_R + 0.05, PB_R - 0.08, 0.12, PB_WALL, M['concrete'], S, ROT8))
    ap = (PB_R - 0.02) * math.cos(ROT8)
    for k in (-2, -1, 0, 1, 2):
        a = k * math.pi / 4
        c, s = math.cos(a), math.sin(a)
        w = 1.15 if k == 0 else 0.95
        out.append(K.box(f'slit{k}', (0.2, w, 0.26), (c * ap, s * ap, 1.4), M['slit'], S, rot=(0, 0, a)))
        for dz, h in ((0.25, 0.12), (-0.24, 0.1)):
            out.append(K.box(f'splay{k}{dz}', (0.18, w + 0.5, h), (c * (ap + 0.06), s * (ap + 0.06), 1.4 + dz), M['concrete'], S, rot=(0, 0, a)))
        for side in (-1, 1):
            px, py = c * (ap + 0.05) - s * side * (w / 2 + 0.16), s * (ap + 0.05) + c * side * (w / 2 + 0.16)
            out.append(K.box(f'jamb{k}{side}', (0.16, 0.2, 0.62), (px, py, 1.4), M['concrete'], S, rot=(0, 0, a + side * 0.35)))
    # Rear door with a steel frame, blast wall with a return.
    out.append(K.box('door', (0.12, 0.95, 1.65), (-ap - 0.02, 0, 0.95), M['dark'], S))
    out.append(K.box('doorframe', (0.1, 1.15, 0.12), (-ap - 0.05, 0, 1.83), M['steel_m'], S))
    out.append(K.box('blast', (0.45, 3.0, 1.85), (-4.25, 0, 0.92), M['concrete'], S, bevel=0.03))
    out.append(K.box('blastret', (1.1, 0.4, 1.85), (-3.8, 1.3, 0.92), M['concrete'], S, bevel=0.03))
    # Roof slab with a chamfered top, vent, periscope.
    out.append(F.ngon_prism('pbroof', 8, PB_R + 0.4, PB_R + 0.4, PB_WALL, PB_WALL + 0.42, M['concrete_dark'], S, ROT8))
    out.append(F.ngon_prism('pbroof2', 8, PB_R + 0.4, PB_R + 0.05, PB_WALL + 0.42, PB_TOP - 0.05, M['concrete_dark'], S, ROT8))
    out.append(K.cyl('vent', 0.11, 0.6, (-1.1, 0.9, PB_TOP + 0.2), M['steel_m'], S, verts=8))
    out.append(K.cyl('ventcap', 0.2, 0.06, (-1.1, 0.9, PB_TOP + 0.52), M['steel_m'], S, verts=8))
    out.append(K.cyl('peri', 0.08, 0.5, (0.9, -0.5, PB_TOP + 0.2), M['steel_m'], S, verts=6))
    out.append(K.box('perihead', (0.22, 0.14, 0.14), (0.95, -0.5, PB_TOP + 0.48), M['steel_m'], S))
    return out


def pillbox_dress(M):
    rnd = random.Random(5)
    pts = [(math.cos(a) * 3.75, math.sin(a) * 3.75) for a in [-1.35 + i * 0.3 for i in range(10)]]
    out = F.sandbag_wall('pbag', pts, 3, M)

    def bank(x, y):
        r = math.hypot(x, y)
        if r < PB_R - 0.05:
            return -1
        return 0.75 * max(0.0, 1 - (max(0.0, r - PB_R) / 1.3) ** 1.4) - (0.02 if r > PB_R + 1.3 else 0)
    out.append(F.mound('pbbank', -4.5, 4.5, -4.5, 4.5, bank, M['earth'], D, res=0.45, seed=rnd.randint(0, 99)))
    return out


def pillbox_site(M):
    out = []
    ap = PB_R * math.cos(ROT8) + 0.12
    for k in range(8):
        if k in (4,):
            continue
        a = k * math.pi / 4
        c, s = math.cos(a), math.sin(a)
        out.append(F.plank(f'form{k}', (0.05, 2.25, PB_WALL - 0.05), (c * ap, s * ap, PB_WALL / 2 + 0.1), M, X, rot=(0, 0, a)))
        for side in (-1, 1):
            px, py = c * (ap + 0.05) - s * side * 0.8, s * (ap + 0.05) + c * side * 0.8
            out.append(F.plank(f'wale{k}{side}', (0.08, 0.08, PB_WALL), (px, py, PB_WALL / 2 + 0.1), M, X, rot=(0, 0, a), mat='timber'))
        out.append(F.plank(f'prop{k}', (1.9, 0.09, 0.09), (c * (ap + 0.85), s * (ap + 0.85), 0.95), M, X, rot=(0, -0.85, a), mat='timber'))
    out += F.rebar('pbrb', [(math.cos(a) * 2.75, math.sin(a) * 2.75) for a in [i * math.pi / 8 for i in range(16)]], PB_WALL - 0.2, PB_TOP + 0.35, M)
    for i in range(5):
        out.append(F.plank(f'stack{i}', (3.2, 0.3, 0.05), (-2.2, -4.6 + i * 0.02, 0.03 + i * 0.05), M, X, rot=(0, 0, 0.05 * i)))
    for i in range(6):
        out.append(K.box(f'sack{i}', (0.5, 0.36, 0.14), (1.6 + (i % 3) * 0.52, -4.4, 0.07 + (i // 3) * 0.14), M['sign'], X, bevel=0.04))
    return out


def pillbox_ruin(M):
    rnd = random.Random(11)
    out = [F.ngon_prism('rfoot', 8, 3.55, 3.5, -0.25, 0.12, M['concrete_dark'], S, ROT8)]
    ap = PB_R * math.cos(ROT8)
    side = 2 * PB_R * math.sin(ROT8)
    for k in range(8):
        a = k * math.pi / 4
        h = rnd.uniform(0.5, 1.9) if k not in (0, 1) else rnd.uniform(0.25, 0.7)
        o = K.box(f'stub{k}', (0.55, side * rnd.uniform(0.6, 1.0), h), (math.cos(a) * (ap - 0.25), math.sin(a) * (ap - 0.25), 0.12 + h / 2), M['concrete'], S,
                  rot=(rnd.uniform(-0.12, 0.12), rnd.uniform(-0.1, 0.1), a))
        out.append(o)
    # The roof slab broken in two: one half tipped onto the stubs, one fallen in.
    out.append(K.box('slab1', (3.6, 5.6, 0.42), (-1.1, 0.3, 1.3), M['concrete_dark'], S, rot=(0.18, -0.32, 0.15)))
    out.append(K.box('slab2', (2.6, 4.8, 0.42), (1.6, -0.4, 0.55), M['concrete_dark'], S, rot=(-0.12, 0.42, -0.2)))
    for i in range(22):
        s = rnd.uniform(0.25, 0.8)
        r = rnd.uniform(0.5, 4.8)
        a = rnd.uniform(0, 2 * math.pi)
        out.append(K.box(f'rub{i}', (s, s * rnd.uniform(0.6, 1.2), s * 0.6), (math.cos(a) * r, math.sin(a) * r, s * 0.25), M['concrete_dark' if i % 3 else 'concrete'], S,
                         rot=(rnd.uniform(-0.5, 0.5), rnd.uniform(-0.5, 0.5), rnd.uniform(0, 3))))
    for i in range(10):
        a = rnd.uniform(0, 2 * math.pi)
        out.append(K.cyl(f'bar{i}', 0.016, rnd.uniform(0.8, 1.6), (math.cos(a) * 2.6, math.sin(a) * 2.6, 1.3), M['rust'], S, rot=(rnd.uniform(-0.8, 0.8), rnd.uniform(-0.8, 0.8), 0), verts=4))
    for i in range(12):
        a = rnd.uniform(-1.4, 1.4)
        out.append(F.sandbag(f'rbag{i}', math.cos(a) * rnd.uniform(3.6, 4.8), math.sin(a) * rnd.uniform(3.6, 4.8), 0, rnd.uniform(0, 3), M, S, alt=i % 2 == 0))
    return out


# ---------------------------------------------------------------- bunker

BK_X, BK_Y = 3.0, 4.5
BK_WALL = 1.9
BK_TOP = 2.3
# Earth slopes this far beyond the casemate: the whole bunker stays inside the 4.x drawing's
# envelope (berm to x +5.8, flanks to |z| 6.3), so it fits where the sim sites it.
BK_SLOPE = 1.7


def bunker(M):
    out = [K.box('bkbody', (BK_X * 2, BK_Y * 2, BK_WALL + 0.25), (0, 0, (BK_WALL - 0.25) / 2), M['concrete'], S)]
    for y in (-2.2, 2.2):
        out.append(K.box(f'bslit{y}', (0.2, 1.7, 0.3), (BK_X + 0.01, y, 1.15), M['slit'], S))
        out.append(K.box(f'bsplt{y}', (0.3, 2.3, 0.14), (BK_X + 0.1, y, 1.42), M['concrete'], S))
        out.append(K.box(f'bspll{y}', (0.3, 2.3, 0.12), (BK_X + 0.1, y, 0.9), M['concrete'], S))
    for s in (-1, 1):
        wing = K.prism(f'wing{s}', [(0, 0.0), (2.1, 0.0), (2.1, 0.35), (0, BK_TOP)], 0.4, 0, M['concrete'], S)
        wing.data.transform(Matrix.Translation((BK_X - 0.1, s * (BK_Y - 0.2), 0)) @ Matrix.Rotation(s * 0.6, 4, 'Z'))
        out.append(wing)
    out.append(K.box('bkroof', (BK_X * 2 + 0.6, BK_Y * 2 + 0.6, BK_TOP - BK_WALL), (0.0, 0, (BK_WALL + BK_TOP) / 2), M['concrete_dark'], S))
    out.append(K.box('bkdoor', (0.12, 1.0, 1.5), (-BK_X - 0.01, 0, 0.75), M['dark'], S))
    return out


def bunker_cover(x, y):
    """Earth over the casemate: crown on the roof, slopes to the ground on the flanks and rear,
    open in front (the concrete face shows) and over the entrance trench."""
    if x > BK_X + 0.05 and abs(y) < BK_Y + 0.6:
        return -1
    if x < -BK_X - 0.2 and abs(y) < 1.0:
        return -1
    d = max(0.0, -BK_X - 0.3 - x, abs(y) - BK_Y - 0.3, x - BK_X - 0.05)
    if d == 0:
        return BK_TOP + 0.45 - 0.05 * (x / BK_X) ** 2 - 0.04 * (y / BK_Y) ** 2
    return (BK_TOP + 0.4) * max(0.0, 1 - (d / BK_SLOPE) ** 1.2)


def bunker_dress(M):
    rnd = random.Random(9)
    out = [F.mound('bkmound', -BK_X - 0.3 - BK_SLOPE, BK_X + 0.05 + BK_SLOPE, -BK_Y - 0.3 - BK_SLOPE, BK_Y + 0.3 + BK_SLOPE, bunker_cover, M['earth'], D, res=0.45, seed=4)]
    for i in range(6):
        out.append(K.cyl(f'log{i}', rnd.uniform(0.13, 0.18), rnd.uniform(3.2, 4.6), (-2.2 + i * 0.85, rnd.uniform(-0.6, 0.6), BK_TOP + 0.48), M['timber'], D, rot=(math.pi / 2, 0, rnd.uniform(-0.15, 0.15)), verts=7))
    out.append(K.cyl('bvent', 0.12, 0.9, (-1.5, -2.6, BK_TOP + 0.7), M['steel_m'], D, verts=8))
    out.append(K.cyl('bperi', 0.08, 0.7, (1.8, 1.6, BK_TOP + 0.75), M['steel_m'], D, verts=6))
    out.append(K.box('bperih', (0.24, 0.14, 0.14), (1.86, 1.6, BK_TOP + 1.12), M['steel_m'], D))
    # Entrance trench: revetted walls of planks and posts, steps down, sandbags on the lip.
    for s in (-1, 1):
        out.append(F.plank(f'rev{s}', (1.9, 0.06, 1.25), (-BK_X - 1.2, s * 0.95, 0.6), M, D))
        for i in range(2):
            out.append(F.plank(f'post{s}{i}', (0.12, 0.12, 1.4), (-BK_X - 0.5 - i * 1.0, s * 1.0, 0.6), M, D, mat='timber'))
        out += F.sandbag_wall(f'tbag{s}', [(-BK_X - 0.4, s * 1.35), (-BK_X - 2.1, s * 1.35)], 2, M, D, seed=7 + s)
    for i in range(3):
        out.append(F.plank(f'step{i}', (0.35, 1.8, 0.12), (-BK_X - 1.9 + i * 0.4, 0, 0.1 + i * 0.12), M, D, mat='timber'))
    # Turf-faced sandbags edging the front face.
    out += F.sandbag_wall('fbag', [(BK_X + 0.5, -BK_Y - 0.8), (BK_X + 1.6, -BK_Y + 0.3)], 2, M, D, seed=21)
    out += F.sandbag_wall('fbag2', [(BK_X + 1.6, BK_Y - 0.3), (BK_X + 0.5, BK_Y + 0.8)], 2, M, D, seed=22)
    return out


def bunker_site(M):
    out = []
    for s in (-1, 1):
        out.append(F.plank(f'bform{s}', (BK_X * 2 + 0.2, 0.05, BK_WALL), (0, s * (BK_Y + 0.12), BK_WALL / 2), M, X))
        for i in range(5):
            out.append(F.plank(f'bwale{s}{i}', (0.09, 0.09, BK_WALL + 0.1), (-BK_X + i * 1.5, s * (BK_Y + 0.2), BK_WALL / 2), M, X, mat='timber'))
            out.append(F.plank(f'bprop{s}{i}', (1.9, 0.09, 0.09), (-BK_X + i * 1.5, s * (BK_Y + 0.95), 0.9), M, X, rot=(0, -0.85, s * math.pi / 2), mat='timber'))
    out.append(F.plank('bformb', (0.05, BK_Y * 2, BK_WALL), (-BK_X - 0.12, 0, BK_WALL / 2), M, X))
    out += F.rebar('bkrb', [(x, y) for x in (-2.4, -1.2, 0, 1.2, 2.4) for y in (-3.6, -1.8, 0, 1.8, 3.6)], BK_WALL - 0.3, BK_TOP + 0.4, M)
    for i in range(5):
        out.append(F.plank(f'bstack{i}', (0.3, 3.2, 0.05), (-4.3 + i * 0.02, 2.4, 0.03 + i * 0.05), M, X))
    for i in range(6):
        out.append(K.box(f'bsack{i}', (0.5, 0.36, 0.14), (-4.7 + (i % 3) * 0.52, -2.4, 0.07 + (i // 3) * 0.14), M['sign'], X, bevel=0.04))
    return out


def bunker_ruin(M):
    rnd = random.Random(31)
    out = [K.box('rbk_floor', (BK_X * 2, BK_Y * 2, 0.4), (0, 0, -0.05), M['concrete_dark'], S)]
    for i, (x, y, sx, sy, h) in enumerate(((-BK_X + 0.2, 0, 0.4, BK_Y * 2, 1.6), (0, -BK_Y + 0.2, BK_X * 2, 0.4, 1.3), (0.6, BK_Y - 0.2, BK_X * 1.6, 0.4, 1.0), (BK_X - 0.2, -2.8, 0.4, 2.6, 0.7))):
        out.append(K.box(f'rbkw{i}', (sx, sy, h), (x, y, h / 2), M['concrete'], S, rot=(rnd.uniform(-0.06, 0.06), rnd.uniform(-0.06, 0.06), 0)))
    out.append(K.box('rbks1', (4.2, 5.6, 0.4), (-1.0, -1.6, 1.25), M['concrete_dark'], S, rot=(0.22, -0.18, 0.1)))
    out.append(K.box('rbks2', (3.6, 4.4, 0.4), (1.2, 2.3, 0.7), M['concrete_dark'], S, rot=(-0.3, 0.36, -0.1)))

    def slump(x, y):
        d = max(0.0, abs(x) - BK_X - 0.2, abs(y) - BK_Y - 0.2)
        if d == 0:
            return -1
        return 1.3 * max(0.0, 1 - (d / BK_SLOPE) ** 1.1)
    out.append(F.mound('rbkm', -BK_X - 0.2 - BK_SLOPE, BK_X + 0.2 + BK_SLOPE, -BK_Y - 0.2 - BK_SLOPE, BK_Y + 0.2 + BK_SLOPE, slump, M['bare'], S, res=0.6, seed=12))
    for i in range(18):
        s = rnd.uniform(0.25, 0.9)
        a = rnd.uniform(0, 2 * math.pi)
        r = rnd.uniform(0.5, 4.6)
        out.append(K.box(f'rbr{i}', (s, s, s * 0.55), (math.cos(a) * r, math.sin(a) * r, s * 0.2), M['concrete_dark'], S, rot=(rnd.uniform(-0.5, 0.5), rnd.uniform(-0.5, 0.5), rnd.uniform(0, 3))))
    for i in range(5):
        out.append(K.cyl(f'rlog{i}', 0.15, rnd.uniform(2.5, 4.2), (rnd.uniform(-3.8, 3.8), rnd.uniform(-4.8, 4.8), 0.15), M['timber'], S, rot=(math.pi / 2, 0, rnd.uniform(0, 3)), verts=7))
    return out


# ---------------------------------------------------------------- build

KINDS = {
    'pillbox': dict(build=pillbox, dress=pillbox_dress, site=pillbox_site, ruin=pillbox_ruin, wall=PB_WALL, top=PB_TOP + 0.6, slab=0.12),
    'bunker': dict(build=bunker, dress=bunker_dress, site=bunker_site, ruin=bunker_ruin, wall=BK_WALL, top=BK_TOP, slab=0.15),
}


def build(name='forts', kinds=KINDS):
    K.reset_scene()
    M = F.materials()
    baker = T.V.Baker(OUT, TEX)
    cars, details = [], []
    ids = {}
    for i, (kind, spec) in enumerate(kinds.items()):
        li, di, ri = 3 * i, 3 * i + 1, 3 * i + 2
        ruin = spec['ruin'](M)
        if spec.get('split_dress'):
            # Dressing baked apart from the structure: an earth cover that encloses the walls would
            # otherwise bake them black (AO), and they show in the construction stages.
            kc = [(li, spec['build'](M) + spec['site'](M)), (di, spec['dress'](M)), (ri, ruin)]
        else:
            kc = [(li, spec['build'](M) + spec['dress'](M) + spec['site'](M)), (ri, ruin)]
        ids[kind] = (li, di if spec.get('split_dress') else None, ri)
        cars += kc
        details += [(c, []) for c, _ in kc]
    full = T.bake_consist(baker, cars, details, name, tex_ground=40.0 + 26.0 * len(cars), ao_dist=0.9, gap=26.0)
    meshes, tri, desc = [], {}, {}
    for kind, (li, di, ri) in ids.items():
        if di is not None:
            full[li] = K.join([full[li], full[di]], f'{kind}_live')
        if kinds[kind].get('keep_thin'):
            # Thin parts (_part 5 / 6: the minefield's fence, flags, signs) kept whole at every
            # level; decimated they collapse to nothing, and the shader holds them to a pixel width.
            thin = T.split_where(full[li], f'{kind}_thin', lambda v: v > 4.5, '_part')
            rest = T.split_where(full[li], f'{kind}_rest', lambda v: v <= 4.5, '_part')
            lv = []
            for n, r in enumerate(LOD_RATIOS):
                lv.append(K.join([K.decimate(rest, r, f'{kind}{n}_r'), K.duplicate(thin, f'{kind}{n}_t')], f'{kind}{n}'))
            bpy.data.objects.remove(thin)
            bpy.data.objects.remove(rest)
        else:
            lv = T.levels(full[li], kind, LOD_RATIOS)
        rv = [K.decimate(full[ri], 0.6, f'{kind}_ruin0'), K.decimate(full[ri], 0.15, f'{kind}_ruin1')]
        bpy.data.objects.remove(full[li])
        bpy.data.objects.remove(full[ri])
        for o in lv + rv:
            T.strip_build_attrs(o)
            # Structures have no running gear: drop the train kit's axle data (stage 3, -21 % GLB).
            for n in ('_ax', '_ay', '_rad'):
                at = o.data.attributes.get(n)
                if at:
                    o.data.attributes.remove(at)
        meshes += lv + rv
        tri[kind] = [T.tris(o) for o in lv]
        tri[f'{kind}_ruin'] = [T.tris(o) for o in rv]
        sp = kinds[kind]
        desc[kind] = {'lods': [o.name for o in lv], 'ruin': [o.name for o in rv], 'slab': sp['slab'], 'wall': sp['wall'], 'top': sp['top']}
        if 'foot' in sp:
            # Authored footprint [along facing, across] (m): the game stretches the model to the
            # record's footprint (minefields are sized by the rules).
            desc[kind]['footprint'] = list(sp['foot'])
    K.export_glb(meshes, os.path.join(OUT, f'{name}.glb'))
    out = {
        'kind': 'structures', 'id': name, 'glb': f'{name}.glb', 'albedo': f'{name}.webp', 'normal': f'{name}_n.png', 'orm': f'{name}_orm.png',
        'lodPpm': LOD_PPM, 'kinds': desc, 'triangles': tri,
    }
    with open(os.path.join(OUT, f'{name}.json'), 'w', encoding='utf8') as f:
        json.dump(out, f, indent=1)
    K.log('triangles', tri)


if __name__ == '__main__':
    build()
