"""
The soldier's geometry (6.2 model). The figure is a set of overlapping lofted parts (soldier_loft.py): jacket with a
skirt, sleeves, trousers bloused into gaiters, boots, hands, head, helmet; each level of detail is lofted anew with
fewer sides and rings, so a distant man keeps his bulk. Kit (pouches, pack, tools, weapon) is made of primitives
parented to rig segments. Everything is built in the rig's rest pose (soldier_rig.rest_frames: standing, arms hanging).
Proportions are a tabletop figure's: broad cloth, big boots, hands and head on the rig's natural skeleton.
Per vertex:

  _seg, _segb, _w   rig segments and the second one's weight (kit: one segment, weight 0)
  _var   kit bits (1 rifleman, 2 light-MG gunner, 4 squad leader, 8 gun crew, 16 loader (crew
         carrying a round), 32 engineer, 64 recon, 128 staff officer (no rifle: holster,
         binoculars, map in hand), 256 radio headset (worn with the crew kit), 512 rocket-launcher
         man (the rifleman's kit, a tube instead of the rifle))

Lofted parts are painted by soldier_paint.py into fixed rectangles of the atlas; the kit is unwrapped into the rest of
it and carries the plain paints below. Cloth is light neutral grey: the game multiplies it by the faction colour
through the atlas mask.
"""
import math

import bpy
from mathutils import Matrix, Vector

import soldier_paint as P
import soldier_rig as R
import tankpaint as TP
import unitkit as K
from soldier_loft import Loft, Ring, X

RIFLE, GUNNER, LEADER = 1, 2, 4
CREW, LOADER, ENGINEER, RECON = 8, 16, 32, 64
OFFICER, RADIO, LAUNCHER = 128, 256, 512
ALL = 1023
HELMET = RIFLE | LAUNCHER | GUNNER | CREW | LOADER | ENGINEER
RIFLED = RIFLE | LEADER | ENGINEER | RECON
CREWS = CREW | LOADER
SEG_INDEX = {s: i for i, s in enumerate(R.SEGMENTS)}
ATLAS = 1024
# Where the unwrapped kit goes (x, y, w, h; the lofts have the rest).
KIT_RECT = (386, 384, 638, 640)

# Linear paint (base colour, faction mask 0..1).
PAINT = {
    'cap': ((0.52, 0.52, 0.5), 1.0),
    'knit': ((0.10, 0.095, 0.075), 0.0),
    'webbing': (P.WEBBING, 0.0),
    'pack': ((0.215, 0.195, 0.115), 0.0),
    'blanket': ((0.30, 0.27, 0.21), 0.0),
    'leather': ((0.085, 0.05, 0.028), 0.0),
    'wood': ((0.20, 0.10, 0.04), 0.0),
    'steel': ((0.03, 0.03, 0.032), 0.0),
    'tin': ((0.12, 0.125, 0.09), 0.0),
    'brass': ((0.45, 0.32, 0.1), 0.0),
    'glass': ((0.02, 0.02, 0.03), 0.0),
    'skin': (P.SKIN, 0.0),
    'paper': ((0.62, 0.58, 0.46), 0.0),
}


# ---------------------------------------------------------------- materials

def plain_material(name):
    """A plain paint: gentle mottling, worn lighter edges, lighter tops."""
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    rgb, mask = PAINT[name]
    mat = bpy.data.materials.new(name)
    g = TP.Graph(mat)
    v = g.ramp(g.noise(40.0, 3.0), 0.3, 0.7, 0.82, 1.14)
    bevel = g.nt.nodes.new('ShaderNodeBevel')
    bevel.inputs['Radius'].default_value = 0.012
    geo = g.nt.nodes.new('ShaderNodeNewGeometry')
    dot = g.nt.nodes.new('ShaderNodeVectorMath')
    dot.operation = 'DOT_PRODUCT'
    g.link(bevel.outputs[0], dot.inputs[0])
    g.link(geo.outputs['True Normal'], dot.inputs[1])
    edge = g.ramp(dot.outputs['Value'], 0.97, 0.8, 1.0, 1.55)
    sep = g.nt.nodes.new('ShaderNodeSeparateXYZ')
    g.link(geo.outputs['True Normal'], sep.inputs[0])
    top = g.ramp(sep.outputs['Z'], -0.6, 0.9, 0.78, 1.14)
    g.link(g.scale_rgb(rgb, g.math('MULTIPLY', g.math('MULTIPLY', v, edge, False), top, False)), g.bsdf.inputs['Base Color'])
    mat['mask'] = mask
    return mat


def mask_material(name):
    """A plain paint's faction mask (for the mask bake)."""
    key = f'{name}_mask'
    mat = bpy.data.materials.get(key)
    if mat:
        return mat
    mat = bpy.data.materials.new(key)
    g = TP.Graph(mat)
    v = PAINT[name][1]
    g.bsdf.inputs['Base Color'].default_value = (v, v, v, 1)
    return mat


# ---------------------------------------------------------------- the lofted figure

HIP = R.HIP_H
KNEE = HIP - R.THIGH
NECK = HIP + R.SPINE + R.TORSO
# The head is modelled at natural size about its origin (the neck base), then drawn this much larger.
HEAD_SCALE = 1.14
HEAD_DROP = 0.02  # and sits this much lower in the collar
# Cloth, boots and hands: this much broader than a real man's.
BULK = 1.08


def smooth(x, lo, hi):
    return R.smooth((x - lo) / (hi - lo))


def _pair(a, b, w):
    """Weight w of segment b on a, with the heavier one first."""
    return (SEG_INDEX[a], SEG_INDEX[b], w) if w <= 0.5 else (SEG_INDEX[b], SEG_INDEX[a], 1 - w)


def _weigh_jacket(p):
    side = 'L' if p.y > 0 else 'R'
    if p.z < 0.955:
        return _pair('pelvis', 'thigh' + side, 0.85 * smooth(p.z, 0.985, 0.85) * min(1.0, abs(p.y) / 0.09))
    if p.z < 1.12:
        return _pair('pelvis', 'torso', smooth(p.z, 0.97, 1.11))
    return _pair('torso', 'upper' + side, 0.35 * smooth(abs(p.y), 0.13, 0.21) * smooth(p.z, 1.26, 1.36))


def _weigh_leg(side):
    def f(p):
        if p.z > 0.7:
            return _pair('thigh' + side, 'pelvis', 0.55 * smooth(p.z, 0.82, 0.97))
        return _pair('thigh' + side, 'shin' + side, smooth(p.z, KNEE + 0.075, KNEE - 0.075))
    return f


def _weigh_gaiter(side):
    return lambda p: _pair('shin' + side, 'foot' + side, 0.5 * smooth(p.z, 0.13, 0.08))


def _weigh_sleeve(side, sgn):
    o, d = R.arm_point(sgn, 0.0), (R.arm_point(sgn, 1.0) - R.arm_point(sgn, 0.0))

    def f(p):
        s = (p - o).dot(d)
        if s < 0.14:
            return _pair('upper' + side, 'torso', 0.6 * smooth(s, 0.1, -0.05))
        return _pair('upper' + side, 'fore' + side, smooth(s, R.UPPER - 0.07, R.UPPER + 0.07))
    return f


def _weigh_head(p):
    return _pair('head', 'torso', 0.8 * smooth(p.z, NECK + 0.07, NECK - HEAD_DROP))


def _rigid(seg):
    return lambda p: (SEG_INDEX[seg], SEG_INDEX[seg], 0.0)


def _bump(at, width, h):
    return lambda a: h * math.exp(-(((a - at + math.pi) % (2 * math.pi) - math.pi) / width) ** 2)


def jacket_rings():
    # (z, x centre, half depth, half width, coarsest level, squareness)
    rows = [(0.955, 0.0, 0.10, 0.13, 0, 2.2), (0.80, 0.0, 0.14, 0.18, 0, 2.3), (0.805, 0.0, 0.156, 0.196, 3, 2.3), (0.90, 0.0, 0.146, 0.182, 0, 2.3), (0.985, 0.002, 0.131, 0.16, 2, 2.3),
            (1.04, 0.003, 0.131, 0.16, 0, 2.3), (1.10, 0.006, 0.147, 0.186, 1, 2.4), (1.20, 0.012, 0.158, 0.203, 0, 2.5), (1.30, 0.008, 0.156, 0.214, 3, 2.5), (1.375, -0.002, 0.135, 0.208, 0, 2.4),
            (1.425, -0.008, 0.112, 0.16, 1, 2.2), (1.45, -0.004, 0.086, 0.098, 3, 2.0), (1.495, 0.004, 0.078, 0.084, 0, 2.0), (1.49, 0.004, 0.062, 0.066, 0, 2.0)]
    return [Ring((x, 0, z), rx * BULK, ry * (BULK if z < 1.25 else 1.0), lod, sq=sq) for z, x, rx, ry, lod, sq in rows]


def on_jacket(angle, z, out=0.0):
    """Point `out` m off the jacket at `angle` (0 front, + left) and height z: where kit sits."""
    rows = [r for r in jacket_rings()[2:12]]
    for a, b in zip(rows, rows[1:]):
        if z <= b.c.z:
            k = (z - a.c.z) / (b.c.z - a.c.z)
            p = a.point(angle).lerp(b.point(angle), k)
            n = Vector((math.cos(angle), math.sin(angle), 0))
            return p + n * out
    raise ValueError(z)


def _limb(pts, rows, u, v):
    """Rings along a straight limb: (distance s, radius u, radius v, level, squareness)."""
    o, d = pts
    return [Ring(o + d * s, ru * BULK, rv * BULK, lod, u=u, v=v, sq=sq) for s, ru, rv, lod, sq in rows]


def lofts():
    """[(Loft, mirrored)]: a mirrored part shares its twin's rectangle and is not baked."""
    out = [(Loft('jacket', jacket_rings(), (16, 8, 5, 4), (0, 0, 420, 340), _weigh_jacket, P.jacket), False)]
    for side, sgn in (('L', 1), ('R', -1)):
        y = sgn * R.HIP_W
        leg = [(0.955, 0.0, 0.088, 0.076, 0, 2.2), (0.86, 0.0, 0.108, 0.095, 3, 2.2), (0.70, 0.004, 0.103, 0.095, 0, 2.1), (0.575, 0.008, 0.09, 0.086, 0, 2.1), (KNEE, 0.012, 0.086, 0.082, 3, 2.1),
               (0.43, 0.004, 0.086, 0.083, 0, 2.1), (0.355, -0.006, 0.092, 0.088, 1, 2.1), (0.315, -0.004, 0.077, 0.073, 3, 2.0)]
        # From the bottom up, like every part: the paint's light comes from above.
        rings = [Ring((x, y * (1.03 if z > 0.6 else 1.0), z), rx * BULK, ry * BULK, lod, sq=sq) for z, x, rx, ry, lod, sq in reversed(leg)]
        out.append((Loft('trousers' + side, rings, (10, 6, 4, 3), (420, 0, 200, 340), _weigh_leg(side), P.trousers((0.09, R.HIP_W, KNEE), (0.05, R.HIP_W, 0.88)), cap=(False, False)), sgn < 0))
        shaft = [(0.07, 0.004, 0.056, 0.05, 3), (0.12, 0.002, 0.06, 0.054, 0), (0.2, -0.002, 0.064, 0.06, 0), (0.28, -0.006, 0.072, 0.067, 0), (0.335, -0.004, 0.07, 0.066, 3)]
        out.append((Loft('gaiter' + side, [Ring((x, y, z), rx * BULK, ry * BULK, lod) for z, x, rx, ry, lod in shaft], (8, 5, 3, 3), (780, 0, 130, 110), _weigh_gaiter(side), P.gaiter, cap=(False, False)), sgn < 0))
        # The boot runs from heel to toe: (x, half width, half height, level); flat soles.
        foot = [(-0.085, 0.03, 0.036, 0), (-0.07, 0.044, 0.054, 3), (0.0, 0.05, 0.062, 0), (0.055, 0.053, 0.05, 0), (0.12, 0.059, 0.04, 2), (0.175, 0.052, 0.034, 0), (0.205, 0.03, 0.024, 3)]
        turn = Matrix.Rotation(sgn * 0.12, 3, 'Z')
        rings = [Ring(Vector((0, y, h)) + turn @ Vector((x, 0, 0)), h, w * BULK, lod, u=Vector((0, 0, 1)), v=turn @ Vector((0, -1, 0)), sq=2.9) for x, w, h, lod in foot]
        out.append((Loft('boot' + side, rings, (8, 4, 3, 3), (780, 110, 190, 120), _rigid('foot' + side), P.boot, far_cap=True), sgn < 0))
        o = R.arm_point(sgn, 0.0)
        d = R.arm_point(sgn, 1.0) - o
        side_v = d.cross(X)
        arm = [(-0.075, 0.056, 0.045, 0), (-0.03, 0.074, 0.066, 3), (0.05, 0.079, 0.073, 1), (0.15, 0.072, 0.068, 0), (0.245, 0.066, 0.065, 0), (R.UPPER, 0.066, 0.065, 3), (0.34, 0.066, 0.064, 0),
               (0.44, 0.06, 0.057, 0), (0.475, 0.054, 0.05, 0), (0.478, 0.061, 0.057, 0), (0.525, 0.054, 0.049, 3), (0.525, 0.04, 0.035, 0)]
        elbow = tuple(R.arm_point(1, R.UPPER))
        out.append((Loft('sleeve' + side, _limb((o, d), [(*r, 2.0) for r in arm], X, side_v), (10, 5, 3, 3), (620, 0, 160, 300), _weigh_sleeve(side, sgn), P.sleeve(elbow, tuple(R.arm_point(1, 0.03)))), sgn < 0))
        palm = [(0.5, 0.034, 0.03, 2, 2.2), (0.545, 0.041, 0.031, 0, 2.4), (0.59, 0.052, 0.036, 0, 2.6), (0.635, 0.05, 0.037, 0, 2.6), (0.668, 0.034, 0.025, 2, 2.4)]
        out.append((Loft('hand' + side, _limb((o, d), palm, X, side_v), (7, 4, 3), (780, 230, 110, 100), _rigid('fore' + side), P.hand, cap=(False, True), lod=1), sgn < 0))
    s, h0 = HEAD_SCALE, Vector((0, 0, NECK - HEAD_DROP))
    nose = _bump(0.0, 0.2, 0.021)
    skull = [(-0.03, 0.002, 0.056, 0.056, 3), (0.05, 0.004, 0.053, 0.053, 0), (0.088, 0.012, 0.062, 0.056, 0), (0.106, 0.022, 0.08, 0.06, 0), (0.135, 0.018, 0.085, 0.068, 3), (0.158, 0.012, 0.089, 0.074, 0),
             (0.185, 0.008, 0.091, 0.077, 1), (0.215, 0.006, 0.094, 0.079, 0), (0.262, 0.0, 0.092, 0.077, 3), (0.29, -0.004, 0.066, 0.056, 0), (0.304, -0.004, 0.03, 0.026, 0)]
    rings = [Ring(h0 + Vector((x, 0, z)) * s, rx * s, ry * s, lod, sq=2.15, push=nose if 0.15 < z < 0.17 else _bump(0.0, 0.22, 0.01) if 0.17 < z < 0.2 else None) for z, x, rx, ry, lod in skull]
    out.append((Loft('head', rings, (12, 6, 5, 4), (0, 340, 250, 250), _weigh_head, P.head(s, h0), cap=(False, True)), False))
    # Helmet: a deep steel shell, lower at the back and sides, with a flared worn rim.
    shell = [(0.225, 0.092, 0.080, 0, 0.022), (0.192, 0.112, 0.097, 0, 0.03), (0.186, 0.142, 0.126, 3, 0.032), (0.198, 0.143, 0.127, 0, 0.032), (0.222, 0.122, 0.108, 1, 0.02), (0.258, 0.117, 0.104, 1, 0.008), (0.29, 0.097, 0.087, 3, 0.0),
             (0.313, 0.064, 0.058, 0, 0.0), (0.325, 0.027, 0.025, 2, 0.0)]
    rings = [Ring(h0 + Vector((-0.002, 0, z)) * s, rx * s, ry * s, lod, sq=2.05, tilt=tl * s) for z, rx, ry, lod, tl in shell]
    out.append((Loft('helmet', rings, (14, 8, 6, 5), (0, 590, 380, 200), _rigid('head'), P.helmet, var=HELMET, far_cap=True), False))
    # The launcher man's tube, on the weapon frame.
    gun = R.rest_frames()['gun']
    x, y, z = (gun.to_3x3().col[i].copy() for i in range(3))
    tube = [(-0.33, 0.07, 1), (-0.23, 0.05, 0), (0.56, 0.05, 1), (0.58, 0.068, 0), (0.68, 0.068, 1), (0.82, 0.012, 1)]
    rings = [Ring(gun @ Vector((at, 0, 0.05)), rad, rad, lod, u=y, v=z) for at, rad, lod in tube]
    rings[0].lod = rings[-1].lod = 2
    out.append((Loft('launcher', rings, (8, 4, 3), (254, 344, 126, 120), _rigid('gun'), P.steel, var=LAUNCHER, lod=2, fill=False), False))
    return out


def build_lofts(level, baking=False):
    """The figure at one level: a list of objects (while baking, a twin's UVs sit off the image)."""
    out = []
    for loft, twin in lofts():
        if loft.lod < level:
            continue
        o = loft.build(level, ATLAS, shift=2.0 if twin and baking else 0.0, mirror=twin)
        o.data.attributes.new('_var', 'FLOAT', 'POINT').data.foreach_set('value', [float(loft.var or ALL)] * len(o.data.vertices))
        o.data.materials.append(plain_material('skin'))
        o['twin'] = twin
        out.append(o)
    return out


# ---------------------------------------------------------------- kit

REST = None


def _tag(obj, seg, var):
    me = obj.data
    for name, val in (('_seg', float(seg)), ('_segb', float(seg)), ('_w', 0.0), ('_var', float(var))):
        a = me.attributes.get(name) or me.attributes.new(name, 'FLOAT', 'POINT')
        a.data.foreach_set('value', [val] * len(me.vertices))
    for name in ('_part', '_ax', '_ay', '_rad', '_tint'):
        a = me.attributes.get(name)
        if a:
            me.attributes.remove(a)


def _place(obj, seg, paint, var, lod):
    """Move a part from its segment's local frame into the rest pose and tag it (`lod`: the
    coarsest level that still carries it)."""
    obj.data.transform(Matrix(REST[seg]))
    obj.data.update()
    obj.data.materials.clear()
    obj.data.materials.append(plain_material(paint))
    _tag(obj, SEG_INDEX[seg], var)
    a = obj.data.attributes.new('_lod', 'FLOAT', 'POINT')
    a.data.foreach_set('value', [float(lod)] * len(obj.data.vertices))
    return obj


def bx(seg, paint, size, loc, var=ALL, rot=(0, 0, 0), taper=None, bevel=0.0, lod=2):
    return _place(K.box('k', size, loc, plain_material('steel'), rot=rot, taper=taper, bevel=bevel), seg, paint, var, lod)


def cy(seg, paint, r, depth, loc, var=ALL, rot=(0, 0, 0), verts=8, r2=None, cap=True, lod=2):
    return _place(K.cyl('k', r, depth, loc, plain_material('steel'), rot=rot, verts=verts, r2=r2, cap=cap, smooth=60.0), seg, paint, var, lod)


def sp(seg, paint, r, loc, var=ALL, scale=(1, 1, 1), segs=10, rings=6, cut=None, lod=2):
    return _place(K.sphere('k', r, loc, plain_material('steel'), scale=scale, segs=segs, rings=rings, cut_below=cut, smooth=70.0), seg, paint, var, lod)


def on(seg, paint, size, angle, z, var=ALL, tilt=0.0, sink=0.3, bevel=0.0, taper=None, lod=2):
    """A box on the jacket at `angle`, height z (rest pose), its depth `size[0]` outwards."""
    p = on_jacket(angle, z, size[0] * (0.5 - sink))
    local = Matrix(REST[seg]).inverted() @ p
    return bx(seg, paint, size, tuple(local), var=var, rot=(tilt, 0, angle), taper=taper, bevel=bevel, lod=lod)


def head_parts():
    s = HEAD_SCALE
    out = []
    for k in (1, -1):
        out.append(sp('head', 'skin', 0.022 * s, (0.0, k * 0.08 * s, 0.172 * s), var=LEADER | OFFICER | RECON | RADIO, scale=(0.7, 0.4, 1.1), segs=6, rings=4, lod=0))
    # Leader and officer: a peaked cap, crown flared over a dark band. Recon: a rolled knit cap.
    peaked = LEADER | OFFICER
    out.append(cy('head', 'leather', 0.1 * s, 0.034 * s, (-0.002, 0, 0.237 * s), var=peaked, verts=10, r2=0.102 * s, lod=0))
    out.append(cy('head', 'cap', 0.102 * s, 0.045 * s, (-0.002, 0, 0.274 * s), var=peaked, verts=10, r2=0.13 * s))
    out.append(cy('head', 'cap', 0.13 * s, 0.022 * s, (-0.006, 0, 0.304 * s), var=peaked, verts=10, r2=0.085 * s, lod=1))
    out.append(bx('head', 'leather', (0.05 * s, 0.13 * s, 0.008), (0.112 * s, 0, 0.22 * s), var=peaked, rot=(0, 0.35, 0), taper=(1.0, 0.85), lod=0))
    out.append(sp('head', 'brass', 0.014, (0.118 * s, 0, 0.272 * s), var=peaked, segs=5, rings=3, lod=0))
    out.append(cy('head', 'knit', 0.103 * s, 0.045 * s, (-0.004, 0, 0.245 * s), var=RECON, verts=10, r2=0.105 * s, lod=0))
    out.append(sp('head', 'knit', 0.099 * s, (-0.006, 0, 0.255 * s), var=RECON, scale=(1.0, 0.92, 0.86), segs=10, rings=6, cut=0.0))
    # Radio operator's headset: a band over the crown, two ear cups.
    out.append(bx('head', 'leather', (0.024, 0.3, 0.02), (0.0, 0, 0.33 * s), var=RADIO, lod=1))
    for k in (1, -1):
        out.append(cy('head', 'leather', 0.042, 0.034, (0.0, k * 0.105 * s, 0.17 * s), var=RADIO, rot=(1.5708, 0, 0), verts=8))
        out.append(bx('head', 'leather', (0.016, 0.014, 0.16), (0.0, k * 0.147, 0.265 * s), var=RADIO, rot=(k * 0.05, 0, 0), lod=0))
    for o in out:
        o.data.transform(Matrix.Translation((0, 0, -HEAD_DROP)))
    return out


def webbing_parts():
    armed = RIFLE | LAUNCHER | LEADER | ENGINEER | RECON
    out = []
    for k in (1, -1):
        out.append(on('pelvis', 'webbing', (0.06, 0.082, 0.095), k * 0.52, 1.0, var=armed, bevel=0.01, lod=0))
        out.append(on('pelvis', 'webbing', (0.06, 0.082, 0.095), k * 1.05, 1.0, var=RIFLE | LAUNCHER | ENGINEER, lod=0))
        for a in (0.52, 1.05):
            out.append(on('pelvis', 'pack', (0.066, 0.086, 0.034), k * a, 1.036, var=armed if a < 1 else RIFLE | LAUNCHER | ENGINEER, lod=0))
    out.append(on('torso', 'webbing', (0.075, 0.27, 0.12), 0.0, 1.13, var=GUNNER, bevel=0.012, lod=0))
    for y in (-0.085, 0.0, 0.085):
        out.append(bx('torso', 'pack', (0.03, 0.075, 0.05), (0.205, y, 1.17 - HIP - R.SPINE), var=GUNNER, lod=0))
    # Water bottle on the left hip, entrenching tool behind it, a tin on the right.
    out.append(sp('pelvis', 'tin', 0.07, tuple(on_jacket(2.0, 0.93, 0.03) - Vector((0, 0, HIP))), scale=(0.75, 0.72, 1.15), segs=8, rings=5, lod=0))
    out.append(cy('pelvis', 'leather', 0.02, 0.035, tuple(on_jacket(2.0, 0.93, 0.03) - Vector((0, 0, HIP - 0.09))), verts=6, lod=0))
    out.append(on('pelvis', 'wood', (0.03, 0.034, 0.22), -2.5, 0.87, var=ALL & ~OFFICER, tilt=0.15, lod=0))
    out.append(on('pelvis', 'webbing', (0.04, 0.15, 0.15), -2.5, 0.935, var=ALL & ~OFFICER, tilt=0.15, lod=0))
    # Pack with its flap, side pocket and rolled blanket.
    packed = RIFLE | LAUNCHER | GUNNER | ENGINEER
    out.append(bx('torso', 'pack', (0.14, 0.31, 0.29), (-0.215, 0, 0.255), var=packed, taper=(0.86, 0.93), bevel=0.022))
    out.append(bx('torso', 'webbing', (0.155, 0.325, 0.1), (-0.217, 0, 0.36), var=packed, taper=(0.85, 0.93), lod=0))
    for y in (-0.085, 0.085):
        out.append(bx('torso', 'leather', (0.165, 0.022, 0.27), (-0.217, y, 0.265), var=packed, taper=(0.86, 1.0), lod=0))
    out.append(cy('torso', 'blanket', 0.062, 0.4, (-0.2, 0, 0.46), var=RIFLE | LAUNCHER | GUNNER, rot=(1.5708, 0, 0), verts=8, lod=2))
    for y in (-0.13, 0.13):
        out.append(cy('torso', 'leather', 0.066, 0.022, (-0.2, y, 0.46), var=RIFLE | LAUNCHER | GUNNER, rot=(1.5708, 0, 0), verts=8, lod=0))
    for k in (1, -1):
        out.append(cy('torso', 'glass', 0.03, 0.1, (0.185, k * 0.036, 0.27), var=LEADER | RECON | OFFICER, verts=8, r2=0.022, lod=0))
    out.append(bx('torso', 'glass', (0.035, 0.05, 0.05), (0.18, 0, 0.275), var=LEADER | RECON | OFFICER, lod=0))
    out.append(on('pelvis', 'leather', (0.05, 0.15, 0.19), -1.75, 0.875, var=LEADER | OFFICER, bevel=0.012, lod=0))
    out += role_parts()
    return out


def role_parts():
    """Engineer: shovel strapped to the pack, a demolition satchel on the left hip. Recon: a
    bread bag, no pack. Gun crew: no rifle, a holster and a bread bag; the loader's round."""
    out = [
        bx('torso', 'wood', (0.034, 0.034, 0.5), (-0.315, -0.07, 0.3), var=ENGINEER, rot=(0.15, 0, 0), lod=1),
        bx('torso', 'steel', (0.022, 0.18, 0.22), (-0.32, -0.112, 0.03), var=ENGINEER, rot=(0.15, 0, 0)),
        on('pelvis', 'pack', (0.09, 0.17, 0.18), 1.55, 0.88, var=ENGINEER, bevel=0.018, lod=1),
        on('pelvis', 'webbing', (0.1, 0.175, 0.07), 1.55, 0.94, var=ENGINEER, lod=0),
        on('pelvis', 'pack', (0.08, 0.17, 0.16), 2.35, 0.9, var=RECON | CREWS, bevel=0.02, lod=1),
        on('pelvis', 'leather', (0.055, 0.08, 0.14), -1.45, 0.91, var=CREWS | OFFICER, bevel=0.01, lod=0),
        # Officer: a folded map held in his hands (on the weapon frame, which the staff clips
        # place at the chest or under the arm).
        bx('gun', 'paper', (0.3, 0.012, 0.22), (0.18, 0, 0.0), var=OFFICER, rot=(0.25, 0, 0)),
    ]
    # The loader's round lies along his gun frame, held by both hands at its ends.
    out.append(cy('gun', 'brass', 0.055, 0.34, (0.12, 0, 0), var=LOADER, rot=(0, 1.5708, 0), verts=8))
    out.append(cy('gun', 'steel', 0.05, 0.14, (0.36, 0, 0), var=LOADER, rot=(0, 1.5708, 0), verts=8, r2=0.012))
    return out


def gun_parts():
    rifle = RIFLED
    out = [
        bx('gun', 'wood', (0.34, 0.042, 0.095), (-0.17, 0, -0.028), var=rifle, taper=(1.0, 0.85)),
        bx('gun', 'steel', (0.27, 0.036, 0.052), (0.12, 0, 0.02), var=rifle),
        bx('gun', 'wood', (0.38, 0.042, 0.046), (0.44, 0, 0.012), var=rifle),
        cy('gun', 'steel', 0.011, 0.34, (0.78, 0, 0.026), var=rifle, rot=(0, 1.5708, 0), verts=5, lod=1),
        bx('gun', 'steel', (0.02, 0.05, 0.015), (0.07, -0.035, 0.04), var=rifle, lod=0),
        bx('gun', 'leather', (0.7, 0.008, 0.02), (0.22, 0.026, -0.04), var=rifle, rot=(0, -0.05, 0), lod=0),
        bx('gun', 'wood', (0.3, 0.046, 0.085), (-0.17, 0, -0.022), var=GUNNER, lod=1),
        bx('gun', 'steel', (0.42, 0.056, 0.085), (0.16, 0, 0.02), var=GUNNER),
        cy('gun', 'steel', 0.018, 0.55, (0.62, 0, 0.03), var=GUNNER, rot=(0, 1.5708, 0), verts=6),
        cy('gun', 'steel', 0.026, 0.07, (0.92, 0, 0.03), var=GUNNER, rot=(0, 1.5708, 0), verts=6, lod=0),
        bx('gun', 'steel', (0.17, 0.032, 0.14), (0.14, 0, 0.12), var=GUNNER, rot=(0, -0.25, 0), lod=1),
        bx('gun', 'steel', (0.13, 0.012, 0.03), (0.28, 0, 0.085), var=GUNNER, lod=0),
        bx('gun', 'steel', (0.04, 0.032, 0.1), (0.0, 0, -0.05), var=LAUNCHER, lod=0),
        bx('gun', 'steel', (0.04, 0.032, 0.1), (0.26, 0, -0.05), var=LAUNCHER, lod=0),
    ]
    for s in (1, -1):
        out.append(bx('gun', 'steel', (0.36, 0.012, 0.012), (0.6, s * 0.022, -0.005), var=GUNNER, lod=0))
    return out


def far_parts():
    """The far figure's kit (level 3): a box for the pack, one for the weapon, one for a cap, painted in one tone."""
    s = HEAD_SCALE
    return [
        bx('torso', 'pack', (0.17, 0.33, 0.36), (-0.215, 0, 0.29), var=RIFLE | LAUNCHER | GUNNER | ENGINEER),
        bx('gun', 'wood', (0.94, 0.045, 0.06), (0.14, 0, 0.0), var=RIFLED | GUNNER | LAUNCHER),
        bx('head', 'cap', (0.22 * s, 0.215 * s, 0.085 * s), (0, 0, 0.268 * s - HEAD_DROP), var=LEADER | OFFICER | RECON, taper=(1.08, 1.12)),
    ]


def build_kit():
    global REST
    REST = R.rest_frames()
    return head_parts() + webbing_parts() + gun_parts()
