"""
Rifleman geometry (5.0 Phase 4, stage 2): one connected, smooth-skinned body (Blender's skin
modifier on a stick skeleton, one subdivision) plus rigid kit (helmet or cap, webbing, pouches,
pack, boots, weapon) parented to rig segments. Everything is built in the rig's rest pose
(soldier_rig.rest_frames: standing, arms hanging). Per vertex:

  _seg   rig segment index of a rigid kit part; -1 for the skinned body (weights computed later)
  _var   kit bits (1 rifleman, 2 light-MG gunner, 4 squad leader, 8 gun crew, 16 loader (crew
         carrying a round), 32 engineer, 64 recon, 128 staff officer (no rifle: holster,
         binoculars, map in hand), 256 radio headset (worn with the crew kit))

Materials carry the paint used by the atlas bake (make_rifleman.py): `body` paints by region
(skin, cloth, gaiters, boots, face), the rest are plain paints. Cloth is painted light neutral
grey: the game multiplies it by the faction colour through the atlas mask.
"""
import bmesh
import bpy
from mathutils import Matrix, Vector

import soldier_rig as R
import unitkit as K

RIFLE, GUNNER, LEADER = 1, 2, 4
CREW, LOADER, ENGINEER, RECON = 8, 16, 32, 64
OFFICER, RADIO = 128, 256
ALL = 511
HELMET = RIFLE | GUNNER | CREW | LOADER | ENGINEER
RIFLED = RIFLE | LEADER | ENGINEER | RECON
CREWS = CREW | LOADER
SEG_INDEX = {s: i for i, s in enumerate(R.SEGMENTS)}
# Cuff height of the rest-pose arm: below it, out at the sides, the hands are skin.
HAND_Z = float(R.arm_point(1, R.UPPER + 0.24).z)

# Linear paint (base colour, faction mask 0..1).
PAINT = {
    'helmet': ((0.085, 0.09, 0.055), 0.25),
    'cap': ((0.5, 0.5, 0.48), 1.0),
    'webbing': ((0.30, 0.27, 0.17), 0.0),
    'pack': ((0.22, 0.20, 0.12), 0.0),
    'blanket': ((0.28, 0.25, 0.2), 0.0),
    'leather': ((0.07, 0.045, 0.025), 0.0),
    'wood': ((0.20, 0.10, 0.04), 0.0),
    'steel': ((0.03, 0.03, 0.032), 0.0),
    'brass': ((0.45, 0.32, 0.1), 0.0),
    'glass': ((0.02, 0.02, 0.03), 0.0),
    'skin': ((0.47, 0.30, 0.21), 0.0),
    'paper': ((0.62, 0.58, 0.46), 0.0),
    'cloth': ((0.52, 0.52, 0.50), 1.0),
}


# ---------------------------------------------------------------- materials

def _nodes(mat):
    mat.use_nodes = True
    nt = mat.node_tree
    for n in list(nt.nodes):
        if n.type != 'OUTPUT_MATERIAL':
            nt.nodes.remove(n)
    out = next(n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL')
    bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
    nt.links.new(bsdf.outputs[0], out.inputs[0])
    return nt, bsdf


def plain_material(name):
    """A plain paint with gentle mottling (cloth weave / wear)."""
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    rgb, mask = PAINT[name]
    mat = bpy.data.materials.new(name)
    nt, bsdf = _nodes(mat)
    noise = nt.nodes.new('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 40.0
    mul = nt.nodes.new('ShaderNodeMapRange')
    mul.inputs['To Min'].default_value = 0.85
    mul.inputs['To Max'].default_value = 1.12
    nt.links.new(noise.outputs['Fac'], mul.inputs['Value'])
    mix = nt.nodes.new('ShaderNodeMix')
    mix.data_type = 'RGBA'
    mix.blend_type = 'MULTIPLY'
    mix.inputs['Factor'].default_value = 1.0
    mix.inputs[6].default_value = (*rgb, 1)
    comb = nt.nodes.new('ShaderNodeCombineColor')
    for i in range(3):
        nt.links.new(mul.outputs['Result'], comb.inputs[i])
    nt.links.new(comb.outputs['Color'], mix.inputs[7])
    nt.links.new(mix.outputs[2], bsdf.inputs['Base Color'])
    mat['mask'] = mask
    return mat


def _region(nt, sep, axis, lo, hi):
    """1 where lo < position.axis < hi (soft by 5 mm)."""
    a = nt.nodes.new('ShaderNodeMapRange')
    a.inputs['From Min'].default_value = lo - 0.005
    a.inputs['From Max'].default_value = lo + 0.005
    nt.links.new(sep.outputs[axis], a.inputs['Value'])
    b = nt.nodes.new('ShaderNodeMapRange')
    b.inputs['From Min'].default_value = hi + 0.005
    b.inputs['From Max'].default_value = hi - 0.005
    nt.links.new(sep.outputs[axis], b.inputs['Value'])
    m = nt.nodes.new('ShaderNodeMath')
    m.operation = 'MULTIPLY'
    nt.links.new(a.outputs['Result'], m.inputs[0])
    nt.links.new(b.outputs['Result'], m.inputs[1])
    return m.outputs[0]


def body_material(mask_mode=False):
    """Skin above the collar and below the cuffs, boots and wrapped gaiters low on the legs, the
    rest cloth with folds (noise streaks) and seams; eyes, brows and mouth on the face. In
    mask mode it emits the faction mask (cloth 1) instead."""
    name = 'body_mask' if mask_mode else 'body'
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name)
    nt, bsdf = _nodes(mat)
    geo = nt.nodes.new('ShaderNodeNewGeometry')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(geo.outputs['Position'], sep.inputs[0])
    absy = nt.nodes.new('ShaderNodeMath')
    absy.operation = 'ABSOLUTE'
    nt.links.new(sep.outputs['Y'], absy.inputs[0])
    head = _region(nt, sep, 'Z', 1.465, 3.0)
    boots = _region(nt, sep, 'Z', -1.0, 0.13)
    gaiter = _region(nt, sep, 'Z', 0.13, 0.40)
    hand_z = _region(nt, sep, 'Z', -1.0, HAND_Z)
    hand_y = nt.nodes.new('ShaderNodeMapRange')
    hand_y.inputs['From Min'].default_value = 0.30
    hand_y.inputs['From Max'].default_value = 0.31
    nt.links.new(absy.outputs[0], hand_y.inputs['Value'])
    hands = nt.nodes.new('ShaderNodeMath')
    hands.operation = 'MULTIPLY'
    nt.links.new(hand_z, hands.inputs[0])
    nt.links.new(hand_y.outputs['Result'], hands.inputs[1])
    skin = nt.nodes.new('ShaderNodeMath')
    skin.operation = 'MAXIMUM'
    nt.links.new(head, skin.inputs[0])
    nt.links.new(hands.outputs[0], skin.inputs[1])
    if mask_mode:
        # Cloth = 1 - skin - boots - gaiters.
        acc = nt.nodes.new('ShaderNodeMath')
        acc.operation = 'ADD'
        nt.links.new(skin.outputs[0], acc.inputs[0])
        nt.links.new(boots, acc.inputs[1])
        acc2 = nt.nodes.new('ShaderNodeMath')
        acc2.operation = 'ADD'
        nt.links.new(acc.outputs[0], acc2.inputs[0])
        nt.links.new(gaiter, acc2.inputs[1])
        inv = nt.nodes.new('ShaderNodeMath')
        inv.operation = 'SUBTRACT'
        inv.use_clamp = True
        inv.inputs[0].default_value = 1.0
        nt.links.new(acc2.outputs[0], inv.inputs[1])
        comb = nt.nodes.new('ShaderNodeCombineColor')
        for i in range(3):
            nt.links.new(inv.outputs[0], comb.inputs[i])
        nt.links.new(comb.outputs['Color'], bsdf.inputs['Base Color'])
        return mat
    # Cloth: folds as stretched noise streaks plus fine weave.
    folds = nt.nodes.new('ShaderNodeTexNoise')
    folds.inputs['Scale'].default_value = 9.0
    folds.inputs['Detail'].default_value = 4.0
    mapping = nt.nodes.new('ShaderNodeMapping')
    mapping.inputs['Scale'].default_value = (3.0, 3.0, 0.6)
    nt.links.new(geo.outputs['Position'], mapping.inputs['Vector'])
    nt.links.new(mapping.outputs['Vector'], folds.inputs['Vector'])
    fr = nt.nodes.new('ShaderNodeMapRange')
    fr.inputs['From Min'].default_value = 0.35
    fr.inputs['From Max'].default_value = 0.65
    fr.inputs['To Min'].default_value = 0.72
    fr.inputs['To Max'].default_value = 1.08
    nt.links.new(folds.outputs['Fac'], fr.inputs['Value'])
    cloth = nt.nodes.new('ShaderNodeCombineColor')
    for i, c in enumerate(PAINT['cloth'][0]):
        m = nt.nodes.new('ShaderNodeMath')
        m.operation = 'MULTIPLY'
        m.inputs[1].default_value = c
        nt.links.new(fr.outputs['Result'], m.inputs[0])
        nt.links.new(m.outputs[0], cloth.inputs[i])
    col = cloth.outputs['Color']

    def layer(col, fac, rgb):
        mix = nt.nodes.new('ShaderNodeMix')
        mix.data_type = 'RGBA'
        nt.links.new(fac, mix.inputs['Factor'])
        nt.links.new(col, mix.inputs[6])
        mix.inputs[7].default_value = (*rgb, 1)
        return mix.outputs[2]
    # Gaiters: wrapped bands.
    wave = nt.nodes.new('ShaderNodeTexWave')
    wave.bands_direction = 'Z'
    wave.inputs['Scale'].default_value = 9.0
    gw = nt.nodes.new('ShaderNodeMapRange')
    gw.inputs['To Min'].default_value = 0.75
    gw.inputs['To Max'].default_value = 1.0
    nt.links.new(wave.outputs['Fac'], gw.inputs['Value'])
    gcol = nt.nodes.new('ShaderNodeCombineColor')
    for i, c in enumerate(PAINT['webbing'][0]):
        m = nt.nodes.new('ShaderNodeMath')
        m.operation = 'MULTIPLY'
        m.inputs[1].default_value = c
        nt.links.new(gw.outputs['Result'], m.inputs[0])
        nt.links.new(m.outputs[0], gcol.inputs[i])
    gmix = nt.nodes.new('ShaderNodeMix')
    gmix.data_type = 'RGBA'
    nt.links.new(gaiter, gmix.inputs['Factor'])
    nt.links.new(col, gmix.inputs[6])
    nt.links.new(gcol.outputs['Color'], gmix.inputs[7])
    col = gmix.outputs[2]
    col = layer(col, boots, PAINT['leather'][0])
    col = layer(col, skin.outputs[0], PAINT['skin'][0])
    # Face: eye sockets, brows, mouth (front of the head only).
    for (cx, cy, cz, rad, rgb) in ((0.095, 0.034, 1.655, 0.016, (0.05, 0.035, 0.03)), (0.095, -0.034, 1.655, 0.016, (0.05, 0.035, 0.03)),
                                   (0.1, 0.0, 1.595, 0.02, (0.22, 0.11, 0.09))):
        d = nt.nodes.new('ShaderNodeVectorMath')
        d.operation = 'DISTANCE'
        d.inputs[1].default_value = (cx, cy, cz)
        nt.links.new(geo.outputs['Position'], d.inputs[0])
        f = nt.nodes.new('ShaderNodeMapRange')
        f.inputs['From Min'].default_value = rad
        f.inputs['From Max'].default_value = rad * 0.6
        nt.links.new(d.outputs['Value'], f.inputs['Value'])
        col = layer(col, f.outputs['Result'], rgb)
    nt.links.new(col, bsdf.inputs['Base Color'])
    return mat


def mask_material(name):
    """Emits a plain paint's faction mask (for the mask bake)."""
    key = f'{name}_mask'
    mat = bpy.data.materials.get(key)
    if mat:
        return mat
    mat = bpy.data.materials.new(key)
    nt, bsdf = _nodes(mat)
    v = PAINT[name][1]
    bsdf.inputs['Base Color'].default_value = (v, v, v, 1)
    return mat


# ---------------------------------------------------------------- body

# Skeleton nodes in the rest pose: name -> ((x, y, z), (radius across, radius depth)).
def _skeleton():
    h = R.HIP_H
    sb = h + R.SPINE
    nk = sb + R.TORSO
    sh = sb + R.SHOULDER[2]
    nodes = {
        'pelvis': ((0.0, 0.0, h + 0.02), (0.175, 0.13)),
        'belly': ((0.005, 0.0, sb + 0.14), (0.165, 0.12)),
        'chest': ((0.01, 0.0, sb + 0.33), (0.185, 0.135)),
        'neck': ((0.01, 0.0, nk + 0.02), (0.065, 0.065)),
        'chin': ((0.015, 0.0, nk + 0.09), (0.055, 0.06)),
    }
    for side, k in ((1, 'L'), (-1, 'R')):
        y = side * R.HIP_W
        nodes['hip' + k] = ((0.0, y, h - 0.03), (0.1, 0.105))
        nodes['thigh' + k] = ((0.005, y * 1.04, h - 0.22), (0.088, 0.095))
        nodes['knee' + k] = ((0.01, y, h - R.THIGH), (0.07, 0.075))
        nodes['calf' + k] = ((-0.005, y, h - R.THIGH - 0.14), (0.068, 0.074))
        nodes['ankle' + k] = ((0.0, y, R.ANKLE_H + 0.01), (0.052, 0.056))
        nodes['toe' + k] = ((0.16, y, 0.035), (0.045, 0.035))
        ys = side * R.SHOULDER[1]
        nodes['clav' + k] = ((0.0, ys * 0.55, sh), (0.09, 0.085))
        nodes['shoulder' + k] = (tuple(R.arm_point(side, 0.0) + Vector((0, 0, -0.01))), (0.072, 0.072))
        nodes['elbow' + k] = (tuple(R.arm_point(side, R.UPPER)), (0.054, 0.056))
        nodes['wrist' + k] = (tuple(R.arm_point(side, R.UPPER + 0.25)), (0.044, 0.04))
        nodes['hand' + k] = (tuple(R.arm_point(side, R.UPPER + R.FORE + 0.02) + Vector((0.01, 0, 0))), (0.042, 0.03))
    edges = [('pelvis', 'belly'), ('belly', 'chest'), ('chest', 'neck'), ('neck', 'chin')]
    for k in 'LR':
        edges += [('pelvis', 'hip' + k), ('hip' + k, 'thigh' + k), ('thigh' + k, 'knee' + k), ('knee' + k, 'calf' + k),
                  ('calf' + k, 'ankle' + k), ('ankle' + k, 'toe' + k), ('chest', 'clav' + k), ('clav' + k, 'shoulder' + k),
                  ('shoulder' + k, 'elbow' + k), ('elbow' + k, 'wrist' + k), ('wrist' + k, 'hand' + k)]
    return nodes, edges


def build_body(subdiv):
    nodes, edges = _skeleton()
    names = list(nodes)
    me = bpy.data.meshes.new('body')
    me.from_pydata([nodes[n][0] for n in names], [(names.index(a), names.index(b)) for a, b in edges], [])
    obj = bpy.data.objects.new('body', me)
    bpy.context.scene.collection.objects.link(obj)
    skin = obj.modifiers.new('skin', 'SKIN')
    skin.use_smooth_shade = True
    for i, n in enumerate(names):
        sv = me.skin_vertices[0].data[i]
        sv.radius = nodes[n][1]
        sv.use_root = n == 'pelvis'
    if subdiv:
        sub = obj.modifiers.new('sub', 'SUBSURF')
        sub.levels = subdiv
        sub.render_levels = subdiv
    with bpy.context.temp_override(object=obj, active_object=obj, selected_objects=[obj], selected_editable_objects=[obj]):
        for md in list(obj.modifiers):
            bpy.ops.object.modifier_apply(modifier=md.name)
    for p in obj.data.polygons:
        p.use_smooth = True
    obj.data.materials.append(body_material())
    _tag(obj, -1, ALL)
    return obj


def _tag(obj, seg, var):
    me = obj.data
    for name, val in (('_seg', float(seg)), ('_var', float(var))):
        a = me.attributes.get(name) or me.attributes.new(name, 'FLOAT', 'POINT')
        a.data.foreach_set('value', [val] * len(me.vertices))
    for name in ('_part', '_ax', '_ay', '_rad', '_tint'):
        a = me.attributes.get(name)
        if a:
            me.attributes.remove(a)


# ---------------------------------------------------------------- kit

REST = None


def _place(obj, seg, paint, var, lod):
    """Move a part from its segment's local frame into the rest pose and tag it (`lod`: the
    coarsest level that still carries it)."""
    obj.data.transform(Matrix(REST[seg]))
    obj.data.update()
    obj.data.materials.clear()
    obj.data.materials.append(body_material() if paint == 'body' else plain_material(paint))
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


def head_parts():
    out = [sp('head', 'body', 0.098, (0.012, 0, 0.17), scale=(1.0, 0.86, 1.12), segs=10, rings=6)]
    out.append(bx('head', 'body', (0.035, 0.028, 0.045), (0.108, 0, 0.165), rot=(0, -0.25, 0), lod=0))
    for s in (1, -1):
        out.append(sp('head', 'body', 0.022, (0.0, s * 0.086, 0.17), scale=(0.6, 0.4, 1.0), segs=5, rings=3, lod=0))
    # Helmet: shell, brim, chin strap; leader: soft field cap with a peak.
    out.append(sp('head', 'helmet', 0.132, (0.0, 0, 0.205), var=HELMET, scale=(1.06, 1.0, 0.8), segs=12, rings=4, cut=0.0))
    out.append(cy('head', 'helmet', 0.172, 0.014, (0.0, 0, 0.205), var=HELMET, verts=12, r2=0.165, lod=1))
    out.append(bx('head', 'webbing', (0.012, 0.2, 0.012), (0.03, 0, 0.09), var=HELMET, rot=(0, 0.3, 0), lod=0))
    out.append(cy('head', 'cap', 0.108, 0.085, (0.0, 0, 0.265), var=LEADER | OFFICER, verts=10, r2=0.118))
    out.append(bx('head', 'leather', (0.075, 0.15, 0.01), (0.1, 0, 0.235), var=LEADER | OFFICER, rot=(0, -0.22, 0), lod=1))
    # Radio operator's headset: a band over the crown, two ear cups.
    out.append(bx('head', 'leather', (0.02, 0.24, 0.02), (0.0, 0, 0.27), var=RADIO, lod=1))
    for s in (1, -1):
        out.append(cy('head', 'leather', 0.04, 0.03, (0.0, s * 0.105, 0.17), var=RADIO, rot=(1.5708, 0, 0), verts=8))
        out.append(bx('head', 'leather', (0.015, 0.012, 0.1), (0.0, s * 0.118, 0.22), var=RADIO, lod=0))
    # Recon: a soft side cap, worn tilted.
    out.append(bx('head', 'cap', (0.22, 0.1, 0.075), (0.0, 0.01, 0.262), var=RECON, rot=(0.12, 0, 0), taper=(0.7, 0.55), bevel=0.02))
    return out


def webbing_parts():
    out = [bx('pelvis', 'webbing', (0.25, 0.36, 0.055), (0.0, 0, 0.09), lod=1)]
    for s in (1, -1):
        out.append(bx('pelvis', 'webbing', (0.065, 0.085, 0.085), (0.125, s * 0.085, 0.07), var=RIFLE | LEADER | ENGINEER | RECON, lod=0))
        out.append(bx('pelvis', 'webbing', (0.065, 0.085, 0.085), (0.105, s * 0.165, 0.07), var=RIFLE | ENGINEER, rot=(0, 0, s * 0.5), lod=0))
        out.append(bx('torso', 'webbing', (0.014, 0.045, 0.36), (0.112, s * 0.095, 0.26), rot=(s * 0.08, 0, 0), lod=0))
        out.append(bx('torso', 'webbing', (0.014, 0.045, 0.34), (-0.112, s * 0.08, 0.26), rot=(-s * 0.15, 0, 0), lod=0))
    out.append(bx('torso', 'webbing', (0.075, 0.24, 0.11), (0.125, 0, 0.17), var=GUNNER, lod=1))
    out.append(cy('pelvis', 'webbing', 0.05, 0.13, (-0.03, 0.19, -0.02), verts=6, lod=0))
    out.append(bx('pelvis', 'wood', (0.03, 0.06, 0.25), (-0.135, -0.1, -0.04), rot=(0.25, 0, 0), lod=0))
    out.append(bx('pelvis', 'steel', (0.02, 0.13, 0.1), (-0.14, -0.1, -0.2), rot=(0.25, 0, 0), lod=0))
    out.append(bx('torso', 'pack', (0.11, 0.27, 0.25), (-0.17, 0, 0.3), var=RIFLE | GUNNER | ENGINEER, bevel=0.02))
    out.append(cy('torso', 'blanket', 0.05, 0.32, (-0.19, 0, 0.46), var=RIFLE | GUNNER, rot=(1.5708, 0, 0), verts=6, lod=1))
    for s in (1, -1):
        out.append(cy('torso', 'glass', 0.026, 0.09, (0.145, s * 0.036, 0.32), var=LEADER | RECON | OFFICER, verts=6, lod=0))
    out.append(bx('pelvis', 'leather', (0.035, 0.13, 0.17), (0.03, -0.2, -0.04), var=LEADER | OFFICER, lod=1))
    out += role_parts()
    return out


def role_parts():
    """Engineer: shovel strapped to the pack, a demolition satchel on the left hip. Recon: a
    bread bag, no pack. Gun crew: no rifle, a holster and a bread bag; the loader's round."""
    out = [
        bx('torso', 'wood', (0.03, 0.03, 0.42), (-0.24, -0.07, 0.3), var=ENGINEER, rot=(0.15, 0, 0), lod=1),
        bx('torso', 'steel', (0.02, 0.16, 0.2), (-0.245, -0.09, 0.08), var=ENGINEER, rot=(0.15, 0, 0), bevel=0.01),
        bx('pelvis', 'pack', (0.13, 0.08, 0.15), (0.02, 0.2, -0.05), var=ENGINEER, bevel=0.015),
        bx('pelvis', 'leather', (0.015, 0.03, 0.34), (0.02, 0.16, 0.1), var=ENGINEER, rot=(0.5, 0, 0), lod=0),
        cy('pelvis', 'pack', 0.065, 0.15, (-0.1, 0.17, -0.06), var=RECON | CREWS, rot=(1.5708, 0, 0), verts=8, lod=1),
        bx('pelvis', 'leather', (0.09, 0.04, 0.13), (0.0, -0.2, -0.07), var=CREWS | OFFICER, lod=1),
        # Officer: a folded map held in his hands (on the weapon frame, which the staff clips
        # place at the chest or under the arm), its case's strap across the chest.
        bx('gun', 'paper', (0.3, 0.012, 0.22), (0.18, 0, 0.0), var=OFFICER, rot=(0.25, 0, 0)),
        bx('torso', 'leather', (0.012, 0.03, 0.5), (0.11, 0.0, 0.25), var=OFFICER, rot=(0.6, 0, 0), lod=0),
    ]
    # The loader's round lies along his gun frame, held by both hands at its ends.
    out.append(cy('gun', 'brass', 0.055, 0.34, (0.12, 0, 0), var=LOADER, rot=(0, 1.5708, 0), verts=8))
    out.append(cy('gun', 'steel', 0.05, 0.14, (0.36, 0, 0), var=LOADER, rot=(0, 1.5708, 0), verts=8, r2=0.012))
    return out


def boot_parts():
    return [bx('foot' + k, 'leather', (0.27, 0.105, 0.085), (0.055, 0, -0.055), taper=(0.92, 0.9), lod=1) for k in 'LR']


def gun_parts():
    rifle = RIFLED
    out = [
        bx('gun', 'wood', (0.34, 0.042, 0.095), (-0.17, 0, -0.028), var=rifle, taper=(1.0, 0.85)),
        bx('gun', 'steel', (0.27, 0.036, 0.052), (0.12, 0, 0.02), var=rifle, lod=1),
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
    ]
    for s in (1, -1):
        out.append(bx('gun', 'steel', (0.36, 0.012, 0.012), (0.6, s * 0.022, -0.005), var=GUNNER, lod=0))
    return out


def build_kit():
    global REST
    REST = R.rest_frames()
    return head_parts() + webbing_parts() + boot_parts() + gun_parts()


# ---------------------------------------------------------------- skin weights

BONES = {
    # segment: (start node, end node, parent segment, child segment)
    'pelvis': ('pelvis', 'belly', None, 'torso'),
    'torso': ('belly', 'neck', 'pelvis', 'head'),
    'head': ('neck', 'chin', 'torso', None),
    'thighL': ('hipL', 'kneeL', 'pelvis', 'shinL'), 'thighR': ('hipR', 'kneeR', 'pelvis', 'shinR'),
    'shinL': ('kneeL', 'ankleL', 'thighL', 'footL'), 'shinR': ('kneeR', 'ankleR', 'thighR', 'footR'),
    'footL': ('ankleL', 'toeL', 'shinL', None), 'footR': ('ankleR', 'toeR', 'shinR', None),
    'upperL': ('shoulderL', 'elbowL', 'torso', 'foreL'), 'upperR': ('shoulderR', 'elbowR', 'torso', 'foreR'),
    'foreL': ('elbowL', 'handL', 'upperL', None), 'foreR': ('elbowR', 'handR', 'upperR', None),
}
# Neighbour bones share a vertex while within this many bone radii of the nearest one.
BLEND_R = 0.9


def _bone_dist(v, bone):
    pa, pb, ra, rb = bone[:4]
    ab = pb - pa
    L = ab.length
    t = max(0.0, min(1.0, (v - pa).dot(ab) / (L * L)))
    return (pa + ab * t - v).length / (ra + (rb - ra) * t)


def skin_weights(points):
    """(segA, segB, weight of B) per rest-pose point. A is the nearest bone measured in bone
    radii (a point on the chest wall belongs to the chest, not to the arm hanging beside it); B
    the nearest of A's neighbours in the skeleton, weighted by how close it runs to A (up to an
    even split where they are equally near), so every joint bends smoothly."""
    nodes, _ = _skeleton()
    bones = {}
    for seg, (a, b, parent, _) in BONES.items():
        bones[seg] = (Vector(nodes[a][0]), Vector(nodes[b][0]), sum(nodes[a][1]) / 2, sum(nodes[b][1]) / 2, parent)
    near = {seg: [x for x in (bones[seg][4],) if x] + [c for c, bb in bones.items() if bb[4] == seg] for seg in bones}
    out = []
    for p in points:
        v = Vector(p)
        d = {seg: _bone_dist(v, bone) for seg, bone in bones.items()}
        a = min(d, key=d.get)
        b = min(near[a], key=lambda s: d[s]) if near[a] else a
        w = max(0.0, min(0.5, 0.5 * (1 - (d[b] - d[a]) / BLEND_R))) if b != a else 0.0
        out.append((SEG_INDEX[a], SEG_INDEX[b], w))
    return out


def merge_by_distance(obj, dist=0.0005):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=dist)
    bm.to_mesh(obj.data)
    bm.free()

