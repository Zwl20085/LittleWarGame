"""
Shared vehicle kit for the 5.0 unit roster (stage 4): paints, wheels, tracked running gear,
belts, a generic normal-detail pass, and the bake / decimate / export / describe pipeline that
make_medium_tank.py established (albedo x AO WebP, tangent normal PNG, ORM PNG, 3-level GLB plus
an authored wreck). Per-type scripts (make_vehicles.py, make_guns.py) are mostly data on top.

Blender axes: +X forward, +Y left, +Z up; metres in model space. Part ids as unitkit.PART, plus
PART_TRAIL_L / PART_TRAIL_R for gun trails that spread with the gun's setup.
"""
import json
import math
import os

import bpy
import numpy as np
from mathutils import Matrix, Vector

import tankpaint as TP
import unitkit as K

P = K.PART
PART_TRAIL_L = 6
PART_TRAIL_R = 7
OD = (0.098, 0.11, 0.058)


def mats(wreck, base=OD, tag=''):
    """Paints of one vehicle (tag keeps different base colours apart in one scene)."""
    if wreck:
        b = TP.burnt_paint('burnt' + tag)
        c = TP.burnt_paint('burnt_cast' + tag, cast=1.0)
        return dict(paint=b, cast=c, steel=b, rubber=TP.flat_paint('burnt_rubber', (0.02, 0.018, 0.017), rough=0.95), wood=b, canvas=b, band=b,
                    dark=b, glass=TP.flat_paint('burnt_glass', (0.03, 0.03, 0.03), rough=0.3))
    return dict(
        paint=TP.vehicle_paint('paint' + tag, base, exhaust=True),
        cast=TP.vehicle_paint('cast' + tag, base, cast=1.0),
        steel=TP.vehicle_paint('steel', (0.055, 0.055, 0.053), rough=0.45, mud=0.7, dust=0.5, wear=1.6, streaks=0.3),
        rubber=TP.vehicle_paint('rubber', (0.028, 0.028, 0.028), rough=0.9, mud=1.0, dust=0.7, wear=0.0, streaks=0.0),
        wood=TP.vehicle_paint('wood', (0.24, 0.14, 0.065), rough=0.8, mud=0.3, dust=0.6, wear=0.4, streaks=0.0),
        canvas=TP.vehicle_paint('canvas', (0.2, 0.18, 0.11), rough=0.92, mud=0.4, dust=0.9, wear=0.0, streaks=0.6),
        band=TP.vehicle_paint('band', (0.6, 0.6, 0.58), rough=0.6, mud=0.6, dust=0.6, wear=0.8, streaks=0.5),
        dark=TP.flat_paint('dark', (0.02, 0.022, 0.02), rough=0.6),
        glass=TP.flat_paint('glass', (0.05, 0.06, 0.065), rough=0.15),
    )


# ---------------------------------------------------------------- wheels and tracks

def wheel(name, x, z, r, width, y, side, M, lugs=5, verts=12, tyre='rubber', hub=0.3):
    """A wheel turning about its axle (x, z): tyre, disc, hub and dark lugs on the outer face."""
    ax = (x, z, r)
    rot = (math.pi / 2, 0, 0)
    out = [K.cyl(f'{name}_tyre', r, width, (x, y, z), M[tyre], P['wheel'], rot, verts=verts, axle=ax)]
    face = y + side * (width / 2 + 0.01)
    out.append(K.cyl(f'{name}_disc', r * 0.72, 0.03, (x, face, z), M['steel'], P['wheel'], rot, verts=verts, axle=ax))
    out.append(K.cyl(f'{name}_hub', r * hub, 0.08, (x, face + side * 0.035, z), M['steel'], P['wheel'], rot, verts=6, axle=ax))
    for k in range(lugs):
        a = k * 2 * math.pi / lugs
        out.append(K.plate(f'{name}_lug{k}', (r * 0.16, r * 0.16), (x + math.cos(a) * r * 0.5, face + side * 0.017, z + math.sin(a) * r * 0.5),
                           M['dark'], P['wheel'], rot=(0, a, 0), axle=ax))
    return out


class Tracks:
    """Tracked running gear: sprocket, idler, road wheels at `wheels_x`, return rollers."""

    def __init__(self, belt_y, belt_w, wheel_r, wheels_x, sprocket, idler, rollers_x=(), roller_z=None, belt_t=0.06, link=0.16, sag=0.05):
        self.belt_y, self.belt_w, self.wheel_r, self.wheels_x = belt_y, belt_w, wheel_r, wheels_x
        self.sprocket, self.idler, self.rollers_x = sprocket, idler, rollers_x
        self.belt_t, self.link, self.sag_m = belt_t, link, sag
        self.axle_z = wheel_r + belt_t
        self.roller_z = roller_z if roller_z is not None else self.axle_z + wheel_r + 0.1

    def gear(self, M, lod, missing=()):
        out = []
        for side in (1, -1):
            y = side * self.belt_y
            x, z, r = self.sprocket
            out += wheel(f'spr{side}', x, z, r * 0.95, self.belt_w * 0.7, y, side, M, lugs=6 if lod == 0 else 0, tyre='steel')
            if lod == 0:
                for k in range(10):
                    a = k * 2 * math.pi / 10
                    t = K.box(f'tooth{side}{k}', (0.06, 0.05, 0.08), (x + math.cos(a) * r, y, z + math.sin(a) * r), M['steel'], P['wheel'], rot=(0, -a + math.pi / 2, 0))
                    K.set_attrs(t, P['wheel'], 0, (x, z, r))
                    out.append(t)
            ix, iz, ir = self.idler
            out += wheel(f'idl{side}', ix, iz, ir, self.belt_w * 0.6, y, side, M, lugs=5 if lod == 0 else 0)
            for i, wx in enumerate(self.wheels_x):
                if (side, i) in missing:
                    continue
                out += wheel(f'rw{side}{i}', wx, self.axle_z, self.wheel_r, self.belt_w * 0.55, y, side, M, lugs=5 if lod == 0 else 0, verts=12 if lod == 0 else 8)
                out.append(K.box(f'arm{side}{i}', (0.36, 0.08, 0.1), (wx + 0.15, y - side * (self.belt_w * 0.45), self.axle_z + 0.08), M['paint'], P['gear'], rot=(0, -0.35, 0)))
            for i, rx in enumerate(self.rollers_x):
                out.append(K.cyl(f'rr{side}{i}', 0.08, self.belt_w * 0.5, (rx, y, self.roller_z), M['rubber'], P['wheel'], (math.pi / 2, 0, 0), verts=8,
                                 axle=(rx, self.roller_z, 0.08)))
        return out

    def points(self, dense):
        pts = []
        n = 22 if dense else 10

        def ring(cx, cz, r):
            for k in range(n):
                a = k * 2 * math.pi / n
                pts.append((cx + math.cos(a) * r, cz + math.sin(a) * r))
        x, z, r = self.sprocket
        ring(x, z, r + 0.01)
        ix, iz, ir = self.idler
        ring(ix, iz, ir)
        for wx in (self.wheels_x[0], self.wheels_x[-1]):
            ring(wx, self.axle_z, self.wheel_r)
        for rx in self.rollers_x:
            ring(rx, self.roller_z, 0.08)
        loop = K.subdivide_loop(K.convex_hull_2d(pts), 0.35 if dense else 1.2)
        if not dense:
            return loop
        top = max(z for _, z in loop) - 0.05
        out = []
        for px, pz in loop:
            if pz > top and ix + 0.2 < px < x - 0.2:
                pz -= self.sag_m * math.sin(math.pi * ((px - ix) / (x - ix)) * max(1, len(self.rollers_x) + 1)) ** 2
            out.append((px, pz))
        return out

    def belts(self, lod, sides=(1, -1)):
        mat = K.paint_material('trackmat', (0.05, 0.05, 0.05))
        pts = self.points(lod == 0)
        return [K.loop_strip(f'belt{s}', pts, self.belt_w, self.belt_t, mat, P['track'], s * self.belt_y, self.link) for s in sides]


def throw(objs, dx=-0.9, dy=0.85):
    """A belt run off its wheels: flattened and lying beside the hull."""
    m = Matrix.Translation((dx, dy, 0.02)) @ Matrix.Rotation(0.12, 4, 'Z') @ Matrix.Diagonal((0.9, 1, 0.12, 1))
    K.transform_objs(objs, m)


def riders(objs, level):
    """Mark parts as people on the vehicle; `level` = the coarsest level that still has the part."""
    for o in objs:
        o.data.attributes.new('_rider', 'FLOAT', 'POINT').data.foreach_set('value', [level + 1.0] * len(o.data.vertices))
    return objs


def displace(objs, matrix):
    K.transform_objs(objs, matrix)


def about(pivot, euler):
    """Rotation matrix about a pivot point."""
    from mathutils import Euler
    p = Vector(pivot)
    return Matrix.Translation(p) @ Euler(euler).to_matrix().to_4x4() @ Matrix.Translation(-p)


# ---------------------------------------------------------------- normal detail

def bolts(M, pts, r=0.02):
    return [K.sphere(f'bolt{i}', r, p, M['steel'], 0, segs=6, rings=3) for i, p in enumerate(pts)]


def weld(M, a, b, r=0.02):
    a, b = Vector(a), Vector(b)
    d = b - a
    o = K.cyl('weld', r, d.length, tuple((a + b) / 2), M['paint'], 0, verts=6)
    c = (a + b) / 2
    o.data.transform(Matrix.Translation(c) @ d.normalized().to_track_quat('Z', 'Y').to_matrix().to_4x4() @ Matrix.Translation(-c))
    return o


def box_welds(M, x0, x1, half_w, z0, z1):
    """Welds along the edges of a box hull and a bolt row across its front."""
    out = []
    for s in (1, -1):
        out.append(weld(M, (x0, s * half_w, z1), (x1, s * half_w, z1)))
        out.append(weld(M, (x0, s * half_w, z0), (x1, s * half_w, z0)))
        out.append(weld(M, (x1, s * half_w, z0), (x1, s * half_w, z1)))
    out.append(weld(M, (x1, -half_w, z1), (x1, half_w, z1)))
    out += bolts(M, [(x1 + 0.01, -half_w * 0.8 + i * half_w * 1.6 / 11, (z0 + z1) / 2) for i in range(12)])
    return out


# ---------------------------------------------------------------- bake and export

class Baker:
    def __init__(self, out_dir, tex):
        self.out, self.tex = out_dir, tex

    def save_linear(self, rgb, path):
        h, w, _ = rgb.shape
        img = bpy.data.images.new(os.path.basename(path), w, h, alpha=False)
        img.colorspace_settings.name = 'Non-Color'
        img.pixels.foreach_set(np.concatenate([np.clip(rgb, 0, 1), np.ones((h, w, 1), np.float32)], axis=2).astype(np.float32).ravel())
        img.filepath_raw = path
        img.file_format = 'PNG'
        img.save()
        K.log('wrote', path, f'{os.path.getsize(path) / 1024:.0f} KB')

    def normals(self, body, details):
        high = K.join([K.duplicate(body, 'high')] + details, 'high') if details else K.duplicate(body, 'high')
        img = bpy.data.images.new('normal', self.tex, self.tex, alpha=False, float_buffer=True)
        img.colorspace_settings.name = 'Non-Color'
        img.pixels.foreach_set(np.tile(np.array([0.5, 0.5, 1, 1], np.float32), self.tex * self.tex))
        for slot in body.material_slots:
            nt = slot.material.node_tree
            node = next((n for n in nt.nodes if n.name == 'bake_target'), None) or nt.nodes.new('ShaderNodeTexImage')
            node.name = 'bake_target'
            node.image = img
            nt.nodes.active = node
        for o in bpy.context.scene.objects:
            o.select_set(o in (body, high))
        bpy.context.view_layer.objects.active = body
        bpy.ops.object.bake(type='NORMAL', normal_space='TANGENT', use_selected_to_active=True, cage_extrusion=0.03, max_ray_distance=0.08, use_clear=False)
        px = np.array(img.pixels[:], dtype=np.float32).reshape(self.tex, self.tex, 4)
        bpy.data.objects.remove(high)
        return px[..., :3]

    def level(self, body, i, ratio, rider_ratio, name):
        """Level i of the body. People are decimated apart from the vehicle: one collapse over both would spend the
        budget on their small round parts and tear the vehicle's flat panels."""
        if not body.data.attributes.get('_rider'):
            return K.decimate(body, ratio, name)
        hull, men = K.part_of(body, '_rider', lambda v: v == 0), K.part_of(body, '_rider', lambda v: v > i)
        o = K.join([K.decimate(hull, ratio, name), K.decimate(men, rider_ratio, name + '_men')], name)
        for part in (hull, men):
            bpy.data.objects.remove(part)
        o.data.attributes.remove(o.data.attributes['_rider'])
        return o

    def bake(self, body_objs, name, ratios, details, wreck, ground=14, ao_dist=0.6, rider_ratios=(1.0, 1.0, 1.0)):
        """Join, unwrap, bake the three maps, return the decimated levels of the body."""
        body = K.join(body_objs, f'{name}_body')
        K.unwrap(body)
        bpy.ops.mesh.primitive_plane_add(size=ground, location=(0, 0, -0.01))
        g = bpy.context.active_object
        rgb = K.bake_albedo_ao(body, self.tex, ao_floor=0.22, ao_dist=ao_dist)
        bpy.data.objects.remove(g)
        rough = K._bake(body, 'ROUGHNESS', self.tex)[..., :1]
        if body.data.attributes.get('_rider'):
            # The detail rays reach a few centimetres: from a man's lap they would hit his own arms. People stay flat.
            hull = K.part_of(body, '_rider', lambda v: v == 0)
            nrm = self.normals(hull, details)
            bpy.data.objects.remove(hull)
        else:
            nrm = self.normals(body, details)
        K.save_image(rgb, os.path.join(self.out, f'{name}.webp'))
        self.save_linear(nrm, os.path.join(self.out, f'{name}_n.png'))
        metal = np.full_like(rough, 0.15 if not wreck else 0.02)
        self.save_linear(np.concatenate([np.ones_like(rough), rough, metal], axis=2), os.path.join(self.out, f'{name}_orm.png'))
        lods = [self.level(body, i, r, rider_ratios[i], f'{name}_b{i}') for i, r in enumerate(ratios)]
        bpy.data.objects.remove(body)
        return lods


def export_levels(baker, name, lods, extras, upgrades=None):
    """Join each decimated body level with its extras (belts) and, for a live tank, its upgrade
    parts (`upgrades(i)` -> (parts, hull side y)); export; triangle counts."""
    meshes = [K.join([lb] + extras(i), f'lod{i}') for i, lb in enumerate(lods)]
    if upgrades:
        for i, m in enumerate(meshes):
            parts, side_y = upgrades(i)
            meshes[i] = add_upgrades(m, parts, side_uv(m, side_y))
    K.export_glb(meshes, os.path.join(baker.out, f'{name}.glb'))
    return [K.tri_count(m) for m in meshes]


def describe(out_dir, asset_id, units, rig, lod_ppm, triangles, kind='tank', extra=None):
    desc = {
        'kind': kind, 'id': asset_id, 'units': units,
        'glb': f'{asset_id}.glb', 'albedo': f'{asset_id}.webp', 'normal': f'{asset_id}_n.png', 'orm': f'{asset_id}_orm.png', 'track': 'track.png',
        'lods': ['lod0', 'lod1', 'lod2'], 'lodPpm': lod_ppm, 'rig': rig,
        'wreck': {'glb': f'{asset_id}_wreck.glb', 'albedo': f'{asset_id}_wreck.webp', 'normal': f'{asset_id}_wreck_n.png',
                  'orm': f'{asset_id}_wreck_orm.png', 'lods': ['lod0', 'lod1', 'lod2']},
        'triangles': triangles,
    }
    desc.update(extra or {})
    with open(os.path.join(out_dir, f'{asset_id}.json'), 'w', encoding='utf8') as f:
        json.dump(desc, f, indent=1)
    K.log('wrote', f'{asset_id}.json', triangles)


# ---------------------------------------------------------------- upgrade parts (stage 5)

# Bits of the per-vertex `_upg` attribute; the game sends the tank's mask in iArt0.w and the
# shader hides every part whose bit is not set (render/units/kits.ts upgradeMask).
UPG = dict(skirt1=1, skirt2=2, turret3=4, gun1=8, gun2=16, gun3=32, brake1=64, brake2=128, brake3=256)


def tag_upg(objs, bit):
    for o in objs:
        a = o.data.attributes.get('_upg') or o.data.attributes.new('_upg', 'FLOAT', 'POINT')
        a.data.foreach_set('value', [float(bit)] * len(o.data.vertices))


def _tagged(o, bit):
    tag_upg([o], bit)
    return o


def upgrade_parts(M, hull_x, side_y, skirt_top, skirt_h, turret, tip, seg, lod=0):
    """Armour skirts (front half at level 1, rear half at 2, turret side plates at 3) and a gun
    extension (one sleeve segment per level, a muzzle brake at the end of the last one).
    `turret` = (centre x, base z, half width, height), `tip` = (muzzle x, z, barrel radius).
    Coarser levels get one plate per half side, no rails or brackets, fewer barrel sides."""
    x0, x1 = hull_x
    L = x1 - x0
    out = []
    fine = lod == 0
    bev = 0.006 if fine else 0.0
    for s in (1, -1):
        for front, bit in ((True, UPG['skirt1']), (False, UPG['skirt2'])):
            xs = x0 + L * (0.75 if front else 0.25)
            plates = [(xs - L / 4 + L / 12 + k * L / 6, L / 6 - 0.05) for k in range(3)] if fine else [(xs, L / 2 - 0.05)]
            for k, (px, w) in enumerate(plates):
                out.append(_tagged(K.box(f'skirt{s}{bit}{k}', (w, 0.04, skirt_h), (px, s * side_y, skirt_top - skirt_h / 2), M['paint'], P['hull'], bevel=bev), bit))
            if fine:
                out.append(_tagged(K.box(f'skrail{s}{bit}', (L / 2, 0.07, 0.06), (xs, s * (side_y - 0.03), skirt_top), M['steel'], P['hull']), bit))
                for k in range(2):
                    out.append(_tagged(K.box(f'skbr{s}{bit}{k}', (0.05, 0.16, 0.05), (xs - L / 8 + k * L / 4, s * (side_y - 0.1), skirt_top + 0.02), M['steel'], P['hull']), bit))
    tx, tz, tw, th = turret
    for s in (1, -1):
        out.append(_tagged(K.box(f'tplate{s}', (tw * 1.5, 0.04, th * 0.7), (tx - 0.1, s * (tw + 0.07), tz + th * 0.45), M['paint'], P['turret'], bevel=bev), UPG['turret3']))
        if fine:
            for k in (-1, 1):
                out.append(_tagged(K.box(f'tbr{s}{k}', (0.05, 0.1, 0.05), (tx - 0.1 + k * tw * 0.55, s * (tw + 0.02), tz + th * 0.6), M['steel'], P['turret']), UPG['turret3']))
    gx, gz, r = tip
    sides = 10 if fine else 6
    for lvl in (1, 2, 3):
        a = gx + (lvl - 1) * seg - 0.02
        out.append(_tagged(K.cyl(f'gext{lvl}', r * 0.98, seg + 0.02, (a + seg / 2 + 0.01, 0, gz), M['steel'], P['gun'], (0, math.pi / 2, 0), verts=sides, cap=False), UPG[f'gun{lvl}']))
        b = gx + lvl * seg
        brake = [K.cyl(f'gbrk{lvl}', r * 1.7, 0.26, (b + 0.12, 0, gz), M['steel'], P['gun'], (0, math.pi / 2, 0), verts=sides)]
        if fine:
            brake.append(K.box(f'gbrks{lvl}', (0.16, r * 3.6, r * 0.9), (b + 0.12, 0, gz), M['dark'], P['gun']))
        tag_upg(brake, UPG[f'brake{lvl}'])
        out += brake
    return out


def side_uv(obj, side_y):
    """A UV point on the plain painted hull deck, clear of the edges (the upgrade parts take their
    colour there: a sunlit, unoccluded paint texel; a side texel came out dark)."""
    me = obj.data
    uv = me.uv_layers.active.data
    part = me.attributes.get('_part')
    tint = me.attributes.get('_tint')
    best, bd = (0.5, 0.5), 1e9
    for p in me.polygons:
        if p.normal.z < 0.95 or (part and part.data[p.vertices[0]].value != 0) or (tint and tint.data[p.vertices[0]].value > 0.1):
            continue
        c = p.center
        d = abs(abs(c.y) - side_y * 0.6) * 2 + abs(c.x + 0.8) * 0.5 - c.z * 0.5
        if d < bd:
            bd, best = d, tuple(uv[p.loop_indices[0]].uv)
    return best


def add_upgrades(mesh, parts, uv):
    """Join the upgrade parts into an exported level, every upgrade vertex on the one UV point;
    the base mesh gets `_upg` = 0."""
    tag_upg([mesh], 0)
    for o in parts:
        o.data.uv_layers.new(name=mesh.data.uv_layers.active.name)
        for l in o.data.uv_layers.active.data:
            l.uv = uv
    return K.join([mesh] + parts, mesh.name)
