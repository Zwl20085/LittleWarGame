"""
Train kit for the 5.0 rail art (structures / trains stage 1): rail-wheel primitives, rod tagging,
and the consist bake (every car in one atlas, split per car afterwards). Builds on the unit
pipeline by import (assets-src/units/unitkit.py, vehiclekit.py, tankpaint.py), which it does
not change.

Blender axes as the units: +X forward, +Y left, +Z up, metres; rail top at z = 0, each car's
origin at its centre. Per-vertex attributes (read by src/render/trains/):
  _part  0 body, 4 wheel (turns about _ax/_ay by distance / _rad), 8 coupling rod, 9 main rod,
         10 crosshead and piston rod, 12 cargo (shown by the instance's cargo flag)
  _ax    wheel: axle x; rods: x of the driving axle the main rod works
  _ay    axle height (m)
  _rad   wheel: rolling radius; rods: crank phase of that side (rad)
  _tint  faction mask 0..1
Build-only attributes (stripped before export): _car (which car), _grp (1: burns away in the wreck).
"""
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'units'))
import unitkit as K  # noqa: E402
import vehiclekit as V  # noqa: E402

PART_BODY = 0
PART_WHEEL = 4
PART_ROD = 8
PART_MAINROD = 9
PART_CROSSHEAD = 10
PART_CARGO = 12
HALF_PI = math.pi / 2


def tag(objs, **vals):
    """Set float point attributes (e.g. _car=2, _grp=1) on every object."""
    for o in objs:
        for name, v in vals.items():
            a = o.data.attributes.get(name) or o.data.attributes.new(name, 'FLOAT', 'POINT')
            a.data.foreach_set('value', [float(v)] * len(o.data.vertices))
    return objs


def rod_attrs(objs, part, axle_x, axle_z, phase):
    for o in objs:
        K.set_attrs(o, part, 0.0, (axle_x, axle_z, phase))
    return objs


def _revolve(name, profile, x, y, z, verts, mat, part, axle, start=0.0):
    """Surface of revolution about the axle (along Y) through (x, z): profile = [(radius, dy)]
    open polyline; quads between consecutive profile points, no caps."""
    bm = bmesh.new()
    rows = []
    for k in range(verts):
        a = start + k * 2 * math.pi / verts
        c, s = math.cos(a), math.sin(a)
        rows.append([bm.verts.new((x + c * r, y + dy, z + s * r)) for r, dy in profile])
    for k in range(verts):
        a, b = rows[k], rows[(k + 1) % verts]
        for i in range(len(profile) - 1):
            bm.faces.new((a[i], b[i], b[i + 1], a[i + 1]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return K._finish(K._obj_from_bm(name, bm), mat, part, axle=axle, smooth_angle=50.0)


def rail_wheel(name, x, z, r, y, side, M, spokes=10, verts=18, counter=None, crank=None, mat='steel', lite=False):
    """Flanged rail wheel turning about (x, z): tyre with a flange on the inside, spokes (or a
    disc when spokes = 0), hub; `counter` = angle of a counterweight, `crank` = (phase, radius)
    for a crank boss and pin on the outer face. Wheel centre plane at y; side = +1 left, -1 right."""
    ax = (x, z, r)
    w = 0.14
    yi, yo = -side * w / 2, side * w / 2      # inner (flange) face, outer face
    prof = [(r * 0.86, yo), (r, yo), (r + 0.045, yi)] if lite else [(r * 0.86, yo), (r, yo), (r, yi + side * 0.03), (r + 0.05, yi), (r * 0.86, yi)]
    out = [_revolve(f'{name}_tyre', prof, x, y, z, verts, M[mat], PART_WHEEL, ax)]
    rot = (HALF_PI, 0, 0)
    if spokes:
        for k in range(spokes):
            a = (k + 0.5) * 2 * math.pi / spokes
            rm = r * 0.52
            out.append(K.box(f'{name}_sp{k}', (r * 0.66, 0.05, 0.055), (x + math.cos(a) * rm, y, z + math.sin(a) * rm), M[mat], PART_WHEEL, rot=(0, -a, 0)))
    else:
        out.append(K.cyl(f'{name}_disc', r * 0.87, 0.04, (x, y + side * 0.02, z), M[mat], PART_WHEEL, rot, verts=verts, axle=ax))
    out.append(K.cyl(f'{name}_hub', r * 0.22, w + 0.04, (x, y, z), M[mat], PART_WHEEL, rot, verts=6 if lite else 10, axle=ax))
    if counter is not None:
        a = counter
        out.append(K.box(f'{name}_cw', (r * 0.38, w * 0.8, r * 0.55), (x + math.cos(a) * r * 0.6, y, z + math.sin(a) * r * 0.6), M[mat], PART_WHEEL, rot=(0, -a + HALF_PI, 0)))
    if crank is not None:
        ph, rc = crank
        cx, cz = x + math.cos(ph) * rc, z + math.sin(ph) * rc
        out.append(K.cyl(f'{name}_boss', 0.11, 0.08, (cx, y + side * (w / 2 + 0.03), cz), M[mat], PART_WHEEL, rot, verts=8))
        out.append(K.cyl(f'{name}_pin', 0.05, 0.26, (cx, y + side * (w / 2 + 0.13), cz), M[mat], PART_WHEEL, rot, verts=6))
    for o in out:
        K.set_attrs(o, PART_WHEEL, 0.0, ax)
    return out


def axle_box(name, x, z, y, M):
    """Axle box with its guide (W-iron, one tapered plate) and a leaf spring above, static on the frame."""
    out = [K.box(f'{name}_box', (0.28, 0.16, 0.3), (x, y, z + 0.02), M['steel'], PART_BODY)]
    out.append(K.box(f'{name}_w', (0.75, 0.04, 0.55), (x, y + 0.04 * (1 if y > 0 else -1), z + 0.25), M['steel'], PART_BODY, taper=(0.45, 1.0)))
    out.append(K.box(f'{name}_lf', (1.1, 0.09, 0.1), (x, y, z + 0.3), M['steel'], PART_BODY, taper=(1.25, 1.0)))
    return out


def buffers(x_face, z, M, front=True):
    """Two sprung buffers on a buffer beam face at x_face, pointing outward."""
    s = 1 if front else -1
    out = []
    for y in (0.88, -0.88):
        out.append(K.cyl(f'buf{x_face}{y}', 0.09, 0.38, (x_face + s * 0.19, y, z), M['steel'], PART_BODY, (0, HALF_PI, 0), verts=6, cap=False))
        out.append(K.cyl(f'bufh{x_face}{y}', 0.2, 0.05, (x_face + s * 0.4, y, z), M['steel'], PART_BODY, (0, HALF_PI, 0), verts=10))
        out.append(K.box(f'bufb{x_face}{y}', (0.08, 0.34, 0.34), (x_face + s * 0.03, y, z), M['steel'], PART_BODY))
    out.append(K.box(f'hook{x_face}', (0.32, 0.06, 0.08), (x_face + s * 0.16, 0, z - 0.05), M['steel'], PART_BODY))
    return out


def rivets(M, pts, r=0.018):
    return [K.sphere(f'rv{i}', r, p, M['steel'], 0, segs=6, rings=3) for i, p in enumerate(pts)]


# ---------------------------------------------------------------- bake and split

def _bm_attr(bm, name):
    return bm.verts.layers.float.get(name)


def split_where(obj, name, keep, attr):
    """Copy of obj keeping only the vertices whose `attr` satisfies keep(value)."""
    o = K.duplicate(obj, name)
    bm = bmesh.new()
    bm.from_mesh(o.data)
    lay = _bm_attr(bm, attr)
    drop = [v for v in bm.verts if not keep(v[lay] if lay else 0.0)]
    bmesh.ops.delete(bm, geom=drop, context='VERTS')
    bm.to_mesh(o.data)
    bm.free()
    o.data.update()
    return o


def set_all(obj, name, value):
    a = obj.data.attributes.get(name) or obj.data.attributes.new(name, 'FLOAT', 'POINT')
    a.data.foreach_set('value', [float(value)] * len(obj.data.vertices))


def strip_build_attrs(obj):
    for n in ('_car', '_grp'):
        a = obj.data.attributes.get(n)
        if a:
            obj.data.attributes.remove(a)


def bake_consist(baker, cars, details, name, tex_ground=40.0, ao_dist=0.55, gap=5.0):
    """`cars` = list of (car id, parts at the car's origin). Lays the cars out side by side,
    joins, unwraps and bakes one atlas (albedo x AO, normals from `details`, roughness), then
    returns {car id: joined body at its own origin} (full detail, still tagged _car / _grp)."""

    for i, (cid, parts) in enumerate(cars):
        tag(parts, _car=cid)
        K.transform_objs(parts, Matrix.Translation((0, i * gap, 0)))
    for i, (cid, parts) in enumerate(details):
        K.transform_objs(parts, Matrix.Translation((0, i * gap, 0)))
    body = K.join([o for _, ps in cars for o in ps], f'{name}_body')
    K.unwrap(body, margin=0.007)
    bpy.ops.mesh.primitive_plane_add(size=tex_ground, location=(0, gap * (len(cars) - 1) / 2, -0.01))
    ground = bpy.context.active_object
    rgb = K.bake_albedo_ao(body, baker.tex, ao_floor=0.25, ao_dist=ao_dist)
    bpy.data.objects.remove(ground)
    rough = K._bake(body, 'ROUGHNESS', baker.tex)[..., :1]
    nrm = baker.normals(body, [o for _, ps in details for o in ps])
    K.save_image(rgb, os.path.join(baker.out, f'{name}.webp'))
    baker.save_linear(nrm, os.path.join(baker.out, f'{name}_n.png'))
    metal = np.full_like(rough, 0.2)
    baker.save_linear(np.concatenate([np.ones_like(rough), rough, metal], axis=2), os.path.join(baker.out, f'{name}_orm.png'))
    out = {}
    for i, (cid, _) in enumerate(cars):
        o = split_where(body, f'car{cid}', lambda v, c=cid: abs(v - c) < 0.5, '_car')
        K.transform_objs([o], Matrix.Translation((0, -i * gap, 0)))
        out[cid] = o
    bpy.data.objects.remove(body)
    return out


def levels(obj, name, ratios):
    return [K.decimate(obj, r, f'{name}{i}') for i, r in enumerate(ratios)]


def wreck_of(level, name, matrix, drop_grp=True):
    """A wreck level: the live level without the parts that burn away, posed by `matrix`, every
    part static (wheels and rods do not turn on a wreck)."""
    o = split_where(level, name, (lambda v: v < 0.5) if drop_grp else (lambda v: True), '_grp')
    cargo = o.data.attributes.get('_part')
    if cargo:
        o2 = split_where(o, name + '_nc', lambda v: abs(v - PART_CARGO) > 0.5, '_part')
        bpy.data.objects.remove(o)
        o = o2
        o.name = name
        o.data.name = name
    o.data.transform(matrix)
    o.data.update()
    for n in ('_part', '_ax', '_ay', '_rad'):
        set_all(o, n, 0.0)
    return o


def tris(o):
    return K.tri_count(o)


__all__ = ['K', 'V']
