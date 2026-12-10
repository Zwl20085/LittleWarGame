"""
Command post prop (5.0 Phase 4, stage 5): the commander's staff group gathers round it. A folding
map table with a map and a map case, two stools, a field radio on an ammunition crate with its
whip antenna, a field telephone, a pennant pole in faction colour, a few crates. Generic period
kit. Built in soldier model units (the game draws it at SOLDIER_SCALE, like the figures). The
wreck is the post overrun: table and pole down, radio smashed. Run headless:

    blender -b -P assets-src/units/make_props.py -- <repo root>
"""
import math
import os
import sys

from mathutils import Matrix

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import unitkit as K  # noqa: E402
import vehiclekit as V  # noqa: E402

ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
REPO = next((a for a in ARGS if os.path.isdir(a)), None) or os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(REPO, 'public', 'assets', 'units')
P = K.PART
HALF_PI = math.pi / 2


def table(M):
    out = [K.box('top', (1.2, 0.8, 0.04), (0, 0, 0.74), M['wood'], P['hull'], bevel=0.005)]
    for sx in (1, -1):
        for sy in (1, -1):
            out.append(K.box(f'leg{sx}{sy}', (0.04, 0.04, 0.72), (sx * 0.54, sy * 0.34, 0.36), M['wood'], P['hull'], rot=(sy * 0.06, -sx * 0.06, 0)))
    out.append(K.box('map', (0.9, 0.6, 0.006), (0.02, 0.02, 0.763), M['paper'], P['hull'], rot=(0, 0, 0.05)))
    for i, (x, y) in enumerate(((0.3, 0.15), (-0.2, -0.1), (0.1, -0.2))):
        out.append(K.box(f'pin{i}', (0.03, 0.03, 0.03), (x, y, 0.78), M['band'], P['hull'], tint=1.0))
    out.append(K.box('mapcase', (0.3, 0.22, 0.05), (-0.42, 0.25, 0.79), M['leather'], P['hull'], bevel=0.008))
    out.append(K.cyl('lamp', 0.05, 0.14, (0.48, -0.28, 0.83), M['steel'], P['hull'], verts=8))
    return out


def stools(M):
    out = []
    for i, (x, y) in enumerate(((-0.95, 0.55), (0.9, -0.6))):
        out.append(K.cyl(f'seat{i}', 0.17, 0.04, (x, y, 0.45), M['canvas'], P['hull'], verts=10))
        for k in range(3):
            a = k * 2 * math.pi / 3
            out.append(K.box(f'sleg{i}{k}', (0.03, 0.03, 0.46), (x + math.cos(a) * 0.1, y + math.sin(a) * 0.1, 0.22), M['wood'], P['hull'], rot=(math.sin(a) * 0.2, -math.cos(a) * 0.2, 0)))
    return out


def radio(M, wreck):
    out = [K.box('crate', (0.6, 0.4, 0.36), (-1.35, -1.0, 0.18), M['wood'], P['hull'], bevel=0.01)]
    set_ = [K.box('radio', (0.46, 0.3, 0.34), (-1.35, -1.0, 0.53), M['paint'], P['hull'], bevel=0.015)]
    set_.append(K.box('panel', (0.02, 0.24, 0.24), (-1.11, -1.0, 0.54), M['dark'], P['hull']))
    for i in range(3):
        set_.append(K.cyl(f'knob{i}', 0.022, 0.03, (-1.09, -1.08 + i * 0.08, 0.5), M['steel'], P['hull'], (0, HALF_PI, 0), verts=6))
    set_.append(K.cyl('whip', 0.008, 1.7, (-1.5, -0.9, 1.55), M['steel'], P['hull'], verts=4))
    set_.append(K.box('handset', (0.06, 0.18, 0.05), (-1.2, -0.8, 0.73), M['dark'], P['hull'], rot=(0.3, 0, 0)))
    set_.append(K.box('phone', (0.2, 0.14, 0.12), (-0.9, -1.25, 0.06), M['leather'], P['hull'], bevel=0.01))
    set_.append(K.cyl('reel', 0.12, 0.12, (-0.55, -1.35, 0.12), M['steel'], P['hull'], (HALF_PI, 0, 0), verts=10))
    if wreck:
        V.displace(set_, Matrix.Translation((0.2, -0.25, -0.35)) @ V.about((-1.35, -1.0, 0.53), (1.2, 0.3, 0.6)))
    return out + set_


def pole(M, wreck):
    out = [K.cyl('pole', 0.025, 2.2, (0.9, 0.85, 1.1), M['wood'], P['hull'], verts=6)]
    out.append(K.box('pennant', (0.5, 0.01, 0.3), (1.16, 0.85, 2.02), M['band'], P['hull'], tint=1.0))
    if wreck:
        V.displace(out, V.about((0.9, 0.85, 0.0), (1.45, 0, 0.4)))
    return out


def props(M):
    out = []
    for i, (x, y, r) in enumerate(((1.3, -0.2, 0.2), (1.45, 0.25, -0.15))):
        out.append(K.box(f'box{i}', (0.5, 0.32, 0.28), (x, y, 0.14), M['wood'], P['hull'], rot=(0, 0, r), bevel=0.01))
    out.append(K.box('boxtop', (0.45, 0.3, 0.22), (1.35, 0.0, 0.39), M['paint'], P['hull'], rot=(0, 0, 0.1), bevel=0.01))
    out.append(K.cyl('jerry', 0.12, 0.42, (-1.0, 1.1, 0.21), M['paint'], P['hull'], verts=8))
    return out


def build(M, wreck):
    t = table(M)
    if wreck:
        V.displace(t, Matrix.Translation((0.1, 0.2, 0.0)) @ V.about((0.0, 0.4, 0.0), (1.4, 0.0, 0.3)))
    return t + stools(M) + radio(M, wreck) + pole(M, wreck) + props(M)


def mats(wreck):
    M = dict(V.mats(wreck))
    if wreck:
        M['paper'] = M['leather'] = M['paint']
        return M
    M['paper'] = K.paint_material('paper', (0.62, 0.58, 0.46), mud=0.1, dust=0.3, wear=0.0)
    M['leather'] = K.paint_material('leather', (0.12, 0.07, 0.035), mud=0.2, dust=0.3, wear=0.3)
    return M


def make():
    baker = V.Baker(OUT, 512)
    tris = {}
    for wreck in (False, True):
        K.reset_scene()
        name = 'staff_post_wreck' if wreck else 'staff_post'
        lods = baker.bake(build(mats(wreck), wreck), name, (1.0, 0.35, 0.12), [], wreck, ground=5, ao_dist=0.3)
        tris[name] = V.export_levels(baker, name, lods, lambda i: [])
    rig = {'turretPivot': [0.0, 0.0], 'gunPivot': [0.0, 0.0], 'link': 0.16, 'trackDir': 1, 'bobY': 0.4}
    V.describe(OUT, 'staff_post', ['commander'], rig, [14.0, 4.5], tris)


make()
