"""
Shared helpers for the building asset scripts (5.0 Phase 5, stage 1): a flat-shaded polygon
builder that records a material and a variant set per face, atlas packing, the module atlas bake
(albedo x AO, tangent normal, mask), the facade-card bake (modules projected onto flat cards for
the far shells) and the GLB export.

Blender axes: X along the facade (left to right seen from outside), +Y into the building, +Z up;
metres. Every wall module faces -Y; the glTF exporter turns this into three.js +X, +Y up and the
facade facing +Z (three z = -blender y).

Per-vertex attribute exported as a glTF custom attribute:
  _var  variant set: 0 always drawn, 1 set A (open shutters, balcony rail), 2 set B (closed
        shutters). The game hides the set an instance does not use (src/render/buildings/).

reset_scene, log, setup_cycles, save_image and export_glb follow assets-src/units/unitkit.py
(copied, not imported, while that file is being edited; listed in the report as a later merge).
"""
import math
import os

import bmesh
import bpy
import numpy as np
from mathutils import Vector


def log(*a):
    print('[buildings]', *a, flush=True)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    return scene


# ---------------------------------------------------------------- polygon builder

def _newell(pts):
    n = Vector((0.0, 0.0, 0.0))
    for i, a in enumerate(pts):
        b = pts[(i + 1) % len(pts)]
        n.x += (a.y - b.y) * (a.z + b.z)
        n.y += (a.z - b.z) * (a.x + b.x)
        n.z += (a.x - b.x) * (a.y + b.y)
    return n


class Mesh:
    """One module: polygons with a material and a variant set each; `out` orients a polygon so its
    normal points along that vector (callers never worry about winding)."""

    def __init__(self, name):
        self.name = name
        self.bm = bmesh.new()
        self.mats = []
        self.var = self.bm.faces.layers.int.new('var')

    def _mi(self, mat):
        if mat not in self.mats:
            self.mats.append(mat)
        return self.mats.index(mat)

    def poly(self, pts, mat, out, var=0, verts=None):
        pts = [Vector(p) for p in pts]
        if _newell(pts).dot(Vector(out)) < 0:
            pts.reverse()
            if verts:
                verts = list(reversed(verts))
        vs = verts or [self.bm.verts.new(p) for p in pts]
        f = self.bm.faces.new(vs)
        f.material_index = self._mi(mat)
        f[self.var] = var
        return f

    def quad(self, a, b, c, d, mat, out, var=0):
        return self.poly([a, b, c, d], mat, out, var)

    def box(self, x0, x1, y0, y1, z0, z1, mat, skip='', var=0):
        """Axis-aligned box; `skip` lists faces to leave out ('-x', '+y', ... concatenated)."""
        F = {
            '-x': ([(x0, y0, z0), (x0, y1, z0), (x0, y1, z1), (x0, y0, z1)], (-1, 0, 0)),
            '+x': ([(x1, y0, z0), (x1, y1, z0), (x1, y1, z1), (x1, y0, z1)], (1, 0, 0)),
            '-y': ([(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1)], (0, -1, 0)),
            '+y': ([(x0, y1, z0), (x1, y1, z0), (x1, y1, z1), (x0, y1, z1)], (0, 1, 0)),
            '-z': ([(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0)], (0, 0, -1)),
            '+z': ([(x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)], (0, 0, 1)),
        }
        for k, (pts, out) in F.items():
            if k not in skip:
                self.poly(pts, mat, out, var)

    def wall(self, x0, x1, z0, z1, holes, mat, y=0.0, var=0):
        """Facade plane at `y` facing -Y with rectangular holes (non-overlapping in x)."""
        xs = sorted({x0, x1, *[h[0] for h in holes], *[h[1] for h in holes]})
        for a, b in zip(xs, xs[1:]):
            mid = (a + b) / 2
            cuts = sorted([(h[2], h[3]) for h in holes if h[0] <= mid <= h[1]])
            z = z0
            for (c0, c1) in cuts + [(z1, z1)]:
                if c0 > z + 1e-6:
                    self.quad((a, y, z), (b, y, z), (b, y, c0), (a, y, c0), mat, (0, -1, 0), var)
                z = max(z, c1)

    def reveal(self, hx0, hx1, hz0, hz1, depth, mat, y=0.0, bottom=True, var=0):
        """Inner faces of a rectangular opening from the facade (y) to y + depth."""
        d = y + depth
        self.quad((hx0, y, hz0), (hx0, d, hz0), (hx0, d, hz1), (hx0, y, hz1), mat, (1, 0, 0), var)
        self.quad((hx1, y, hz0), (hx1, d, hz0), (hx1, d, hz1), (hx1, y, hz1), mat, (-1, 0, 0), var)
        self.quad((hx0, y, hz1), (hx1, y, hz1), (hx1, d, hz1), (hx0, d, hz1), mat, (0, 0, -1), var)
        if bottom:
            self.quad((hx0, y, hz0), (hx1, y, hz0), (hx1, d, hz0), (hx0, d, hz0), mat, (0, 0, 1), var)

    def arch_wall(self, x0, x1, z0, z1, hx0, hx1, hz0, spring, rise, mat, y=0.0, seg=6):
        """Facade with one segmental-arched opening (sill hz0, springing `spring`, arch `rise`)."""
        self.wall(x0, x1, z0, z1, [(hx0, hx1, hz0, z1)], mat, y)
        # wall() left the opening's columns open to the top: fill above the arch.
        cx, half = (hx0 + hx1) / 2, (hx1 - hx0) / 2
        pts = self.arch_points(cx, half, spring, rise, seg)
        for (ax, az), (bx, bz) in zip(pts, pts[1:]):
            self.quad((ax, y, az), (bx, y, bz), (bx, y, z1), (ax, y, z1), mat, (0, -1, 0))
        return pts

    @staticmethod
    def arch_points(cx, half, spring, rise, seg):
        """Points of a segmental arch from (cx - half, spring) to (cx + half, spring)."""
        r = (half * half + rise * rise) / (2 * rise)
        a = math.asin(min(1.0, half / r))
        out = []
        for i in range(seg + 1):
            t = -a + 2 * a * i / seg
            out.append((cx + r * math.sin(t), spring + rise - r + r * math.cos(t)))
        return out

    def cyl(self, cx, cy, z0, z1, r0, r1, mat, seg=8, var=0, cap=True, square=False):
        """Vertical (tapered) cylinder; smooth sides share their vertices; `square` = 4 sides."""
        n = 4 if square else seg
        off = math.pi / 4 if square else 0.0
        ring0 = [self.bm.verts.new((cx + r0 * math.cos(off + 2 * math.pi * i / n), cy + r0 * math.sin(off + 2 * math.pi * i / n), z0)) for i in range(n)]
        ring1 = [self.bm.verts.new((cx + r1 * math.cos(off + 2 * math.pi * i / n), cy + r1 * math.sin(off + 2 * math.pi * i / n), z1)) for i in range(n)]
        for i in range(n):
            j = (i + 1) % n
            mid = Vector(((ring0[i].co.x + ring0[j].co.x) / 2 - cx, (ring0[i].co.y + ring0[j].co.y) / 2 - cy, 0))
            f = self.poly([ring0[i].co, ring0[j].co, ring1[j].co, ring1[i].co], mat, mid, var, verts=[ring0[i], ring0[j], ring1[j], ring1[i]])
            f.smooth = not square
        if cap:
            self.poly([v.co for v in ring1], mat, (0, 0, 1), var, verts=list(ring1))

    def strip_top(self, x0, x1, tops, z0, mat, y=0.0, out=(0, -1, 0), var=0):
        """Wall face from z0 up to a polyline of tops [(x, z)...] (jagged ruin edges)."""
        for (ax, az), (bx, bz) in zip(tops, tops[1:]):
            self.quad((ax, y, z0), (bx, y, z0), (bx, y, bz), (ax, y, az), mat, out, var)

    def build(self):
        me = bpy.data.meshes.new(self.name)
        bm = self.bm
        bm.verts.index_update()
        vals = [0.0] * len(bm.verts)
        for f in bm.faces:
            for v in f.verts:
                vals[v.index] = float(f[self.var])
        bm.to_mesh(me)
        bm.free()
        attr = me.attributes.new('_var', 'FLOAT', 'POINT')
        attr.data.foreach_set('value', vals)
        for m in self.mats:
            me.materials.append(m)
        obj = bpy.data.objects.new(self.name, me)
        bpy.context.scene.collection.objects.link(obj)
        return obj


def tri_count(obj):
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)


# ---------------------------------------------------------------- atlas layout

def pack(tiles, width):
    """Shelf packing: tiles [(name, w, h)] (pixels) -> {name: (x, y, w, h)}, atlas height."""
    out, x, y, shelf = {}, 0, 0, 0
    for name, w, h in sorted(tiles, key=lambda t: (-t[2], -t[1])):
        if x + w > width:
            x, y, shelf = 0, y + shelf, 0
        out[name] = (x, y, w, h)
        x += w
        shelf = max(shelf, h)
    height = y + shelf
    return out, int(math.ceil(height / 128) * 128)


def unwrap_into(obj, rect, size, inset=6):
    """Smart-project `obj`, then squeeze its UVs into the atlas rectangle `rect` (pixels)."""
    for o in bpy.context.scene.objects:
        o.select_set(False)
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    me = obj.data
    if not me.uv_layers:
        me.uv_layers.new(name='UVMap')
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.012, area_weight=0.0, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode='OBJECT')
    W, H = size
    x, y, w, h = rect
    uv = me.uv_layers.active.data
    arr = np.zeros(len(uv) * 2, np.float32)
    uv.foreach_get('uv', arr)
    arr = arr.reshape(-1, 2)
    arr[:, 0] = (x + inset + arr[:, 0] * (w - 2 * inset)) / W
    arr[:, 1] = (y + inset + arr[:, 1] * (h - 2 * inset)) / H
    uv.foreach_set('uv', arr.ravel())


# ---------------------------------------------------------------- baking

def setup_cycles(samples):
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    sc.cycles.samples = samples
    sc.render.bake.margin = 4
    w = sc.world or bpy.data.worlds.new('World')
    sc.world = w
    w.use_nodes = True
    bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
    bg.inputs['Color'].default_value = (1, 1, 1, 1)
    bg.inputs['Strength'].default_value = 1.0


def _target(objs, img):
    for o in objs:
        for slot in o.material_slots:
            nt = slot.material.node_tree
            node = next((n for n in nt.nodes if n.name == 'bake_target'), None) or nt.nodes.new('ShaderNodeTexImage')
            node.name = 'bake_target'
            node.image = img
            nt.nodes.active = node


def _select(objs, active):
    for o in bpy.context.scene.objects:
        o.select_set(o in objs)
    bpy.context.view_layer.objects.active = active


def bake(objs, kind, W, H, samples=8, fill=None, active=None, s2a=None, **kw):
    """Bake `kind` for `objs` into a new W x H float image; returns pixels (H, W, 4), row 0 =
    bottom. `s2a` = (sources, ray distance): selected-to-active onto `active`."""
    setup_cycles(samples)
    img = bpy.data.images.new(f'bake_{kind}', W, H, alpha=True, float_buffer=True)
    img.colorspace_settings.name = 'Non-Color'
    if fill is not None:
        img.pixels.foreach_set(np.full(W * H * 4, fill, np.float32))
    targets = [active] if s2a else objs
    _target(targets, img)
    if s2a:
        _select(list(s2a[0]) + [active], active)
        bpy.ops.object.bake(type=kind, use_selected_to_active=True, cage_extrusion=0.0, max_ray_distance=s2a[1], use_clear=fill is None, margin=4, **kw)
    else:
        _select(objs, objs[0])
        bpy.ops.object.bake(type=kind, use_clear=fill is None, margin=4, **kw)
    px = np.array(img.pixels[:], dtype=np.float32).reshape(H, W, 4)
    bpy.data.images.remove(img)
    return px


def swap_to_mask(objs, on):
    """Connect each material's mask emission (R tint, B paint) to the output, or the BSDF back."""
    seen = set()
    for o in objs:
        for slot in o.material_slots:
            m = slot.material
            if m.name in seen:
                continue
            seen.add(m.name)
            nt = m.node_tree
            out = next(n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL')
            src = nt.nodes['mask_emit'] if on else next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
            nt.links.new(src.outputs[0], out.inputs[0])


def _render_only(show, hide):
    for o in hide:
        o.hide_render = True
    for o in show:
        o.hide_render = False


def bake_maps(objs, W, H, ao_dist=0.7, ao_floor=0.3, s2a=None, active=None, ao_strip=None):
    """Albedo x AO, tangent normal and mask (R tint, G roughness, B paint) for `objs` (or, with
    `s2a`, projected onto `active`: there the albedo is lit by the white sky, which is albedo x
    sky visibility at the projected surface). `ao_strip`: objects identical to `objs` but without
    the variant faces; their AO is used wherever they cover, so shutters drawn only sometimes do
    not leave their occlusion on the wall when hidden."""
    args = dict(s2a=s2a, active=active)
    setup_cycles(4)
    bpy.context.scene.world.light_settings.distance = ao_dist
    if s2a:
        rgb = np.clip(bake(objs, 'DIFFUSE', W, H, samples=64, pass_filter={'COLOR', 'DIRECT', 'INDIRECT'}, **args)[..., :3], 0, 1)
    else:
        alb = bake(objs, 'DIFFUSE', W, H, samples=4, pass_filter={'COLOR'})[..., :3]
        ao = bake(objs, 'AO', W, H, samples=48)[..., :1]
        if ao_strip:
            _render_only(ao_strip, objs)
            ao2 = bake(ao_strip, 'AO', W, H, samples=48, fill=-1.0)[..., :1]
            _render_only(objs, ao_strip)
            ao = np.where(ao2 >= 0, ao2, ao)
        rgb = np.clip(alb * (ao_floor + (1 - ao_floor) * ao), 0, 1)
    rough = bake(objs, 'ROUGHNESS', W, H, samples=4, **args)[..., :1]
    nrm = bake(objs, 'NORMAL', W, H, samples=4, normal_space='TANGENT', **args)[..., :3]
    swap_to_mask(objs if not s2a else s2a[0], True)
    mask = bake(objs, 'EMIT', W, H, samples=1, **args)[..., :3]
    swap_to_mask(objs if not s2a else s2a[0], False)
    mask[..., 1:2] = rough
    return rgb, nrm, np.clip(mask, 0, 1)


def save_image(rgb, path, srgb, quality=90):
    """Float RGB (row 0 = bottom) -> 8-bit WebP / PNG; sRGB-encoded when `srgb`."""
    h, w, _ = rgb.shape
    if srgb:
        rgb = np.where(rgb <= 0.0031308, rgb * 12.92, 1.055 * np.power(np.maximum(rgb, 0), 1 / 2.4) - 0.055)
    img = bpy.data.images.new(os.path.basename(path), w, h, alpha=False)
    img.colorspace_settings.name = 'Non-Color'
    rgba = np.concatenate([np.clip(rgb, 0, 1), np.ones((h, w, 1), np.float32)], axis=2)
    img.pixels.foreach_set(rgba.astype(np.float32).ravel())
    sc = bpy.context.scene
    ext = os.path.splitext(path)[1].lower()
    sc.render.image_settings.file_format = 'WEBP' if ext == '.webp' else 'PNG'
    sc.render.image_settings.color_mode = 'RGB'
    sc.render.image_settings.quality = quality
    img.save_render(path, scene=sc)
    bpy.data.images.remove(img)
    log('wrote', path, f'{os.path.getsize(path) / 1024:.0f} KB')


def strip_variants(obj, name, drop=(1, 2)):
    """Copy of `obj` without the faces of the variant sets in `drop`, same UVs and location."""
    o = obj.copy()
    o.data = obj.data.copy()
    o.name = name
    bpy.context.scene.collection.objects.link(o)
    bm = bmesh.new()
    bm.from_mesh(o.data)
    lay = bm.verts.layers.float.get('_var')
    dead = [f for f in bm.faces if any(int(round(v[lay])) in drop for v in f.verts)] if lay else []
    bmesh.ops.delete(bm, geom=dead, context='FACES')
    bm.to_mesh(o.data)
    bm.free()
    return o


def export_glb(objs, path):
    """One mesh per module (materials dropped: one primitive each), custom attributes kept."""
    for o in objs:
        o.data.materials.clear()
        o.location = (0, 0, 0)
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
