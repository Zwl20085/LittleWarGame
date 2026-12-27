"""
Shared helpers for the unit asset scripts (5.0 Phase 4): primitives that carry the per-vertex
attributes the game's unit shaders read, procedural paint materials, the albedo + ambient
occlusion bake, decimated levels of detail and the GLB export.

Conventions (Blender space, metres): +X forward, +Y to the unit's left, +Z up. The glTF exporter
turns this into three.js +X forward, +Y up, +Z to the right (three z = -blender y).

Per-vertex attributes (exported as glTF custom attributes, read by src/render/units/):
  _part  articulation group (see PART); constant per island so decimation never blends it
  _ax    wheel axle position along +X (m)        } only for PART['wheel'] vertices
  _ay    wheel axle height (m)                    }
  _rad   wheel rolling radius (m)                 }
  _tint  faction tint mask 0..1 (painted patches)
"""
import math
import os

import bmesh
import bpy
import numpy as np

PART = {'hull': 0, 'turret': 1, 'gun': 2, 'track': 3, 'wheel': 4, 'gear': 5}
ATTRS = ('_part', '_ax', '_ay', '_rad', '_tint')


def log(*a):
    print('[units]', *a, flush=True)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    return scene


# ---------------------------------------------------------------- materials

def _principled(mat):
    return next(n for n in mat.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')


def paint_material(name, base, rough=0.8, metal=0.0, mud=0.55, dust=0.35, wear=0.35, scale=6.0):
    """Painted metal / cloth: base colour broken by mottling, mud on the lower parts, dust on
    upward faces and worn edges (Cycles pointiness). Everything lands in the baked albedo."""
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = _principled(mat)
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Metallic'].default_value = metal
    N = nt.nodes.new
    geo = N('ShaderNodeNewGeometry')
    sep = N('ShaderNodeSeparateXYZ')
    nt.links.new(geo.outputs['Position'], sep.inputs[0])
    noise = N('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = scale
    noise.inputs['Detail'].default_value = 6.0
    fine = N('ShaderNodeTexNoise')
    fine.inputs['Scale'].default_value = scale * 9
    fine.inputs['Detail'].default_value = 3.0
    # Mottled base: +-12 % value.
    mottle = N('ShaderNodeMix')
    mottle.data_type = 'RGBA'
    mottle.blend_type = 'MULTIPLY'
    mottle.inputs['Factor'].default_value = 1.0
    mottle.inputs[6].default_value = (*base, 1)
    ramp = N('ShaderNodeMapRange')
    ramp.inputs['From Min'].default_value = 0.3
    ramp.inputs['From Max'].default_value = 0.7
    ramp.inputs['To Min'].default_value = 0.86
    ramp.inputs['To Max'].default_value = 1.12
    nt.links.new(noise.outputs['Fac'], ramp.inputs['Value'])
    tocol = N('ShaderNodeCombineColor')
    for i in range(3):
        nt.links.new(ramp.outputs['Result'], tocol.inputs[i])
    nt.links.new(tocol.outputs['Color'], mottle.inputs[7])
    col = mottle.outputs[2]
    # Mud: below ~0.9 m, noisy edge.
    mudk = N('ShaderNodeMapRange')
    mudk.inputs['From Min'].default_value = 1.1
    mudk.inputs['From Max'].default_value = 0.2
    mudn = N('ShaderNodeMath')
    mudn.operation = 'MULTIPLY_ADD'
    nt.links.new(sep.outputs['Z'], mudn.inputs[0])
    mudn.inputs[1].default_value = 1.0
    nt.links.new(fine.outputs['Fac'], mudn.inputs[2])
    nt.links.new(mudn.outputs[0], mudk.inputs['Value'])
    mudf = N('ShaderNodeMath')
    mudf.operation = 'MULTIPLY'
    nt.links.new(mudk.outputs['Result'], mudf.inputs[0])
    mudf.inputs[1].default_value = mud
    mudmix = N('ShaderNodeMix')
    mudmix.data_type = 'RGBA'
    nt.links.new(mudf.outputs[0], mudmix.inputs['Factor'])
    nt.links.new(col, mudmix.inputs[6])
    mudmix.inputs[7].default_value = (0.20, 0.16, 0.11, 1)
    col = mudmix.outputs[2]
    # Dust on faces looking up.
    sepn = N('ShaderNodeSeparateXYZ')
    nt.links.new(geo.outputs['Normal'], sepn.inputs[0])
    dk = N('ShaderNodeMapRange')
    dk.inputs['From Min'].default_value = 0.55
    dk.inputs['From Max'].default_value = 1.0
    dk.inputs['To Max'].default_value = dust
    nt.links.new(sepn.outputs['Z'], dk.inputs['Value'])
    dmul = N('ShaderNodeMath')
    dmul.operation = 'MULTIPLY'
    nt.links.new(dk.outputs['Result'], dmul.inputs[0])
    nt.links.new(noise.outputs['Fac'], dmul.inputs[1])
    dmix = N('ShaderNodeMix')
    dmix.data_type = 'RGBA'
    nt.links.new(dmul.outputs[0], dmix.inputs['Factor'])
    nt.links.new(col, dmix.inputs[6])
    dmix.inputs[7].default_value = (0.47, 0.42, 0.33, 1)
    col = dmix.outputs[2]
    # Worn convex edges.
    wk = N('ShaderNodeMapRange')
    wk.inputs['From Min'].default_value = 0.52
    wk.inputs['From Max'].default_value = 0.62
    wk.inputs['To Max'].default_value = wear
    nt.links.new(geo.outputs['Pointiness'], wk.inputs['Value'])
    wmix = N('ShaderNodeMix')
    wmix.data_type = 'RGBA'
    nt.links.new(wk.outputs['Result'], wmix.inputs['Factor'])
    nt.links.new(col, wmix.inputs[6])
    wmix.inputs[7].default_value = (min(1, base[0] * 1.7 + 0.05), min(1, base[1] * 1.7 + 0.05), min(1, base[2] * 1.7 + 0.05), 1)
    nt.links.new(wmix.outputs[2], bsdf.inputs['Base Color'])
    return mat


def burnt_material(name):
    """Burnt-out armour: soot black, rust brown and ash grey patches, a band of scorched paint
    surviving low down."""
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = _principled(mat)
    bsdf.inputs['Roughness'].default_value = 0.95
    N = nt.nodes.new
    geo = N('ShaderNodeNewGeometry')
    noise = N('ShaderNodeTexNoise')
    noise.inputs['Scale'].default_value = 3.5
    noise.inputs['Detail'].default_value = 8.0
    ramp = N('ShaderNodeValToRGB')
    cr = ramp.color_ramp
    cr.elements[0].position = 0.42
    cr.elements[0].color = (0.018, 0.016, 0.015, 1)
    cr.elements[1].position = 0.74
    cr.elements[1].color = (0.13, 0.065, 0.03, 1)
    e = cr.elements.new(0.84)
    e.color = (0.17, 0.165, 0.155, 1)
    e = cr.elements.new(0.58)
    e.color = (0.045, 0.035, 0.03, 1)
    nt.links.new(noise.outputs['Fac'], ramp.inputs['Fac'])
    # Scorched paint remnant low on the hull.
    sep = N('ShaderNodeSeparateXYZ')
    nt.links.new(geo.outputs['Position'], sep.inputs[0])
    low = N('ShaderNodeMapRange')
    low.inputs['From Min'].default_value = 1.4
    low.inputs['From Max'].default_value = 0.9
    low.inputs['To Max'].default_value = 0.4
    nt.links.new(sep.outputs['Z'], low.inputs['Value'])
    mix = N('ShaderNodeMix')
    mix.data_type = 'RGBA'
    nt.links.new(low.outputs['Result'], mix.inputs['Factor'])
    nt.links.new(ramp.outputs['Color'], mix.inputs[6])
    mix.inputs[7].default_value = (0.075, 0.075, 0.05, 1)
    nt.links.new(mix.outputs[2], bsdf.inputs['Base Color'])
    return mat


# ---------------------------------------------------------------- geometry

def _finish(obj, mat, part, tint=0.0, axle=None, smooth_angle=35.0, bevel=0.0, segs=1):
    if bevel > 0:
        m = obj.modifiers.new('bevel', 'BEVEL')
        m.width = bevel
        m.segments = segs
        m.limit_method = 'ANGLE'
        m.angle_limit = math.radians(40)
        m.harden_normals = False
    with bpy.context.temp_override(object=obj, active_object=obj, selected_objects=[obj], selected_editable_objects=[obj]):
        for md in list(obj.modifiers):
            bpy.ops.object.modifier_apply(modifier=md.name)
    me = obj.data
    me.materials.append(mat)
    set_attrs(obj, part, tint, axle)
    for p in me.polygons:
        p.use_smooth = True
    # Sharp edges by angle, then split them, so each vertex has one normal (exporter- and
    # VAT-safe) and boxes stay crisp while cylinders stay round.
    bm = bmesh.new()
    bm.from_mesh(me)
    lim = math.radians(smooth_angle)
    sharp = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0) > lim]
    bmesh.ops.split_edges(bm, edges=sharp)
    bm.to_mesh(me)
    bm.free()
    return obj


def set_attrs(obj, part, tint=0.0, axle=None):
    me = obj.data
    vals = {'_part': float(part), '_tint': float(tint), '_ax': 0.0, '_ay': 0.0, '_rad': 0.0}
    if axle:
        vals['_ax'], vals['_ay'], vals['_rad'] = axle
    for name in ATTRS:
        a = me.attributes.get(name) or me.attributes.new(name, 'FLOAT', 'POINT')
        a.data.foreach_set('value', [vals[name]] * len(me.vertices))


def _obj_from_bm(name, bm):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def _xform(bm, loc, rot):
    m = (__import__('mathutils').Matrix.Translation(loc) @ __import__('mathutils').Euler(rot, 'XYZ').to_matrix().to_4x4())
    bmesh.ops.transform(bm, matrix=m, verts=bm.verts)


def box(name, size, loc, mat, part=0, rot=(0, 0, 0), bevel=0.0, segs=1, tint=0.0, taper=None):
    """Box of `size` (x, y, z) at `loc`; `taper` = (sx, sy) scale of the top face."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    for v in bm.verts:
        v.co.x *= size[0]
        v.co.y *= size[1]
        v.co.z *= size[2]
        if taper and v.co.z > 0:
            v.co.x *= taper[0]
            v.co.y *= taper[1]
    _xform(bm, loc, rot)
    return _finish(_obj_from_bm(name, bm), mat, part, tint, bevel=bevel, segs=segs)


def cyl(name, r, depth, loc, mat, part=0, rot=(0, 0, 0), verts=12, r2=None, bevel=0.0, tint=0.0, axle=None, cap=True, smooth=35.0):
    """Cylinder along local Z (rotate to orient); r2 = top radius (cone)."""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=cap, cap_tris=False, segments=verts, radius1=r, radius2=r if r2 is None else r2, depth=depth)
    _xform(bm, loc, rot)
    return _finish(_obj_from_bm(name, bm), mat, part, tint, axle=axle, bevel=bevel, smooth_angle=smooth)


def plate(name, size, loc, mat, part=0, rot=(0, 0, 0), tint=0.0, axle=None):
    """A single quad of `size` (x, z) facing +-Y (two triangles; decals, lugs, slats)."""
    bm = bmesh.new()
    sx, sz = size[0] / 2, size[1] / 2
    vs = [bm.verts.new(c) for c in ((-sx, 0, -sz), (sx, 0, -sz), (sx, 0, sz), (-sx, 0, sz))]
    bm.faces.new(vs)
    _xform(bm, loc, rot)
    return _finish(_obj_from_bm(name, bm), mat, part, tint, axle=axle)


def sphere(name, r, loc, mat, part=0, scale=(1, 1, 1), segs=12, rings=7, tint=0.0, cut_below=None, smooth=50.0):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=r)
    for v in bm.verts:
        v.co.x *= scale[0]
        v.co.y *= scale[1]
        v.co.z *= scale[2]
    if cut_below is not None:
        geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
        bmesh.ops.bisect_plane(bm, geom=geom, plane_co=(0, 0, cut_below), plane_no=(0, 0, 1), clear_inner=True)
        edges = [e for e in bm.edges if e.is_boundary]
        if edges:
            bmesh.ops.edgeloop_fill(bm, edges=edges)
    _xform(bm, loc, (0, 0, 0))
    return _finish(_obj_from_bm(name, bm), mat, part, tint, smooth_angle=smooth)


def prism(name, profile, width, y_center, mat, part=0, bevel=0.0, segs=1, tint=0.0):
    """Side profile (x, z) points (counter-clockwise seen from +Y) extruded `width` across Y."""
    bm = bmesh.new()
    left = [bm.verts.new((x, y_center + width / 2, z)) for x, z in profile]
    right = [bm.verts.new((x, y_center - width / 2, z)) for x, z in profile]
    bm.faces.new(list(reversed(left)))
    bm.faces.new(right)
    n = len(profile)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new([left[i], left[j], right[j], right[i]])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return _finish(_obj_from_bm(name, bm), mat, part, tint, bevel=bevel, segs=segs)


def convex_hull_2d(points):
    """Counter-clockwise convex hull (monotone chain)."""
    pts = sorted(set((round(x, 5), round(z, 5)) for x, z in points))

    def cross(o, a, b):
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    lower, upper = [], []
    for p in pts:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    for p in reversed(pts):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def subdivide_loop(pts, max_len):
    out = []
    n = len(pts)
    for i in range(n):
        a, b = pts[i], pts[(i + 1) % n]
        k = max(1, int(math.ceil(math.hypot(b[0] - a[0], b[1] - a[1]) / max_len)))
        for s in range(k):
            t = s / k
            out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    return out


def transform_objs(objs, matrix):
    for o in objs:
        o.data.transform(matrix)
        o.data.update()


def loop_strip(name, pts, width, thick, mat, part, y_center, uv_scale):
    """A closed belt through 2D points (x, z) in order, `width` across Y, `thick` outward.
    UV: u across the width (0..1), v = distance along the belt / uv_scale (track links)."""
    bm = bmesh.new()
    uv = bm.loops.layers.uv.new('UVMap')
    n = len(pts)
    # Outward normal at each point: perpendicular to the neighbours' chord, away from the centroid.
    cx = sum(p[0] for p in pts) / n
    cz = sum(p[1] for p in pts) / n
    rows = []
    dist = [0.0]
    for i in range(1, n + 1):
        a, b = pts[i - 1], pts[i % n]
        dist.append(dist[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
    for i in range(n + 1):
        x, z = pts[i % n]
        p0, p1 = pts[(i - 1) % n], pts[(i + 1) % n]
        tx, tz = p1[0] - p0[0], p1[1] - p0[1]
        nx, nz = tz, -tx
        if nx * (x - cx) + nz * (z - cz) < 0:
            nx, nz = -nx, -nz
        L = math.hypot(nx, nz) or 1
        ox, oz = x + nx / L * thick, z + nz / L * thick
        ring = []
        for (px, pz) in ((x, z), (ox, oz)):
            for y in (y_center - width / 2, y_center + width / 2):
                ring.append(bm.verts.new((px, y, pz)))
        rows.append(ring)
    bm.verts.ensure_lookup_table()

    def quad(vs, uvs):
        f = bm.faces.new(vs)
        for l, t in zip(f.loops, uvs):
            l[uv].uv = t
    for i in range(n):
        a, b = rows[i], rows[i + 1]
        v0, v1 = dist[i] / uv_scale, dist[i + 1] / uv_scale
        # ring = [in-left, in-right, out-left, out-right]
        quad([a[2], b[2], b[3], a[3]], [(0, v0), (0, v1), (1, v1), (1, v0)])          # tread (outer)
        quad([a[1], b[1], b[0], a[0]], [(0.02, v0), (0.02, v1), (0.0, v1), (0.0, v0)])  # inner face
        quad([a[0], b[0], b[2], a[2]], [(0.0, v0), (0.0, v1), (0.04, v1), (0.04, v0)])  # side
        quad([a[3], b[3], b[1], a[1]], [(0.96, v0), (0.96, v1), (1.0, v1), (1.0, v0)])  # side
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    obj = _obj_from_bm(name, bm)
    obj.data.materials.append(mat)
    set_attrs(obj, part)
    return obj


# ---------------------------------------------------------------- assembly, bake, export

def join(objs, name):
    for o in bpy.context.scene.objects:
        o.select_set(False)
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = name
    o.data.name = name
    return o


def duplicate(obj, name):
    o = obj.copy()
    o.data = obj.data.copy()
    o.name = name
    bpy.context.scene.collection.objects.link(o)
    return o


def unwrap(obj, margin=0.004):
    for o in bpy.context.scene.objects:
        o.select_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    me = obj.data
    if not me.uv_layers:
        me.uv_layers.new(name='UVMap')
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=margin, area_weight=0.0, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode='OBJECT')


def setup_cycles(samples=48):
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = samples
    sc.render.bake.margin = 6
    w = sc.world or bpy.data.worlds.new('World')
    sc.world = w
    w.use_nodes = True
    bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
    bg.inputs['Color'].default_value = (1, 1, 1, 1)
    bg.inputs['Strength'].default_value = 1.0


def _bake(obj, kind, size, **kw):
    img = bpy.data.images.new(f'{obj.name}_{kind}', size, size, alpha=False, float_buffer=True)
    for slot in obj.material_slots:
        nt = slot.material.node_tree
        node = next((n for n in nt.nodes if n.name == 'bake_target'), None) or nt.nodes.new('ShaderNodeTexImage')
        node.name = 'bake_target'
        node.image = img
        nt.nodes.active = node
    for o in bpy.context.scene.objects:
        o.select_set(o == obj)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.bake(type=kind, **kw)
    px = np.array(img.pixels[:], dtype=np.float32).reshape(size, size, 4)
    return px


def bake_albedo_ao(obj, size, ao_floor=0.32, ao_dist=0.6):
    """Albedo x ambient occlusion (linear RGB, row 0 = bottom as in Blender)."""
    setup_cycles()
    alb = _bake(obj, 'DIFFUSE', size, pass_filter={'COLOR'})
    bpy.context.scene.world.light_settings.distance = ao_dist
    ao = _bake(obj, 'AO', size)
    a = ao[..., :1]
    out = alb[..., :3] * (ao_floor + (1 - ao_floor) * a)
    return np.clip(out, 0, 1)


def save_image(rgb, path, quality=92):
    """Linear RGB float -> sRGB 8-bit image file (WebP or PNG by extension)."""
    h, w, _ = rgb.shape
    srgb = np.where(rgb <= 0.0031308, rgb * 12.92, 1.055 * np.power(np.maximum(rgb, 0), 1 / 2.4) - 0.055)
    img = bpy.data.images.new(os.path.basename(path), w, h, alpha=False)
    img.colorspace_settings.name = 'Non-Color'
    rgba = np.concatenate([srgb, np.ones((h, w, 1), np.float32)], axis=2)
    img.pixels.foreach_set(rgba.astype(np.float32).ravel())
    sc = bpy.context.scene
    ext = os.path.splitext(path)[1].lower()
    sc.render.image_settings.file_format = 'WEBP' if ext == '.webp' else 'PNG'
    sc.render.image_settings.color_mode = 'RGB'
    sc.render.image_settings.quality = quality
    img.save_render(path, scene=sc)
    log('wrote', path, f'{os.path.getsize(path) / 1024:.0f} KB')


def decimate(obj, ratio, name):
    o = duplicate(obj, name)
    if ratio < 1:
        m = o.modifiers.new('dec', 'DECIMATE')
        m.decimate_type = 'COLLAPSE'
        m.ratio = ratio
        m.use_collapse_triangulate = True
        with bpy.context.temp_override(object=o, active_object=o, selected_objects=[o], selected_editable_objects=[o]):
            bpy.ops.object.modifier_apply(modifier='dec')
        o.data.validate()
    return o


def part_of(obj, attribute, want):
    """A copy of the vertices whose float `attribute` (rounded) satisfies `want`."""
    o = duplicate(obj, obj.name + '_part')
    val = [round(d.value) for d in o.data.attributes[attribute].data]
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bmesh.ops.delete(bm, geom=[v for v, x in zip(bm.verts, val) if not want(x)], context='VERTS')
    bm.to_mesh(o.data)
    bm.free()
    return o


def tri_count(obj):
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)


def export_glb(objs, path):
    for o in bpy.context.scene.objects:
        o.select_set(o in objs)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', use_selection=True, export_apply=True,
        export_attributes=True, export_materials='NONE', export_vertex_color='NONE',
        export_texcoords=True, export_normals=True, export_yup=True,
        export_animations=False, export_skins=False, export_morph=False,
    )
    log('wrote', path, f'{os.path.getsize(path) / 1024:.0f} KB', [f'{o.name}:{tri_count(o)}' for o in objs])
