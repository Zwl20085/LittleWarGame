"""
Rifle-squad soldier (6.2 model): lofted, skinned figure and rigid kit (soldier_body.py), four levels of
detail, one painted and baked texture atlas, every clip of soldier_rig.py sampled into quantized
vertex-animation textures. Run from the repo root with Blender's Python (`pip install bpy`), then
make the compressed textures:

    python assets-src/units/make_rifleman.py -- <repo root>
    python assets-src/textures/make_ktx2.py --only units/rifleman

Writes under public/assets/units/ (or $UNIT_OUT):
  rifleman.glb      meshes lod0 .. lod3 in the rest pose; UVs into the atlas; custom
                    attributes _vid (VAT column) and _var (kit bits)
  rifleman.png      1024 atlas: sRGB albedo x baked AO in RGB, faction mask in A (cloth = 1)
  rifleman_dirt.png 512: where mud gathers
  rifleman_vat.bin  per level: positions as RGB uint16 quantized into `bounds`, then normals as
                    octahedral RG8; one row per frame, all clips back to back
  rifleman.json     the asset description (clips, rows, byte offsets, bounds, LOD thresholds)

Skinning: lofted parts blend two rig segments (linear blend skinning, their own weights); kit follows
one segment rigidly. Kit variants share one mesh, a bit per kit.
"""
import json
import os
import sys

import bpy
import bmesh
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import unitkit as K  # noqa: E402
import soldier_rig as R  # noqa: E402
import soldier_body as B  # noqa: E402
import crew_clips  # noqa: E402,F401  (adds the gun-crew clips to R.CLIPS)
import tankpaint as TP  # noqa: E402

REPO = sys.argv[sys.argv.index('--') + 1] if '--' in sys.argv else os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.environ.get('UNIT_OUT') or os.path.join(REPO, 'public', 'assets', 'units')
ATLAS = B.ATLAS
LOD_PPM = [9.0, 3.0, 1.5]
# The kit is decimated per level (the figure is not: it is lofted anew).
KIT_RATIO = (1.0, 0.45, 0.22)
# Ambient occlusion: how dark a fully covered texel gets.
AO_FLOOR = 0.15


def select_only(objs):
    for o in bpy.context.scene.objects:
        o.select_set(o in objs)
    bpy.context.view_layer.objects.active = objs[0]


def unwrap_kit(kit):
    select_only([kit])
    if not kit.data.uv_layers:
        kit.data.uv_layers.new(name='UVMap')
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=1.15, island_margin=0.005, area_weight=0.0, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode='OBJECT')
    x, y, w, h = B.KIT_RECT
    uv = np.zeros(len(kit.data.loops) * 2, np.float32)
    kit.data.uv_layers[0].data.foreach_get('uv', uv)
    uv = uv.reshape(-1, 2)
    uv = (uv - uv.min(0)) / (uv.max(0) - uv.min(0))
    uv = np.stack([(x + 2 + uv[:, 0] * (w - 4)) / ATLAS, 1 - (y + 2 + uv[:, 1] * (h - 4)) / ATLAS], 1)
    kit.data.uv_layers[0].data.foreach_set('uv', uv.astype(np.float32).ravel())


def bake(objs, kind, img, **kw):
    for o in objs:
        for slot in o.material_slots:
            nt = slot.material.node_tree
            node = next((n for n in nt.nodes if n.name == 'bake_target'), None) or nt.nodes.new('ShaderNodeTexImage')
            node.name = 'bake_target'
            node.image = img
            nt.nodes.active = node
    select_only(objs)
    bpy.ops.object.bake(type=kind, margin=0, use_clear=False, **kw)


def image(name, value):
    img = bpy.data.images.new(name, ATLAS, ATLAS, alpha=True, float_buffer=True)
    img.pixels.foreach_set(np.full(ATLAS * ATLAS * 4, value, np.float32))
    return img


def pixels(img):
    px = np.empty(ATLAS * ATLAS * 4, np.float32)
    img.pixels.foreach_get(px)
    return px.reshape(ATLAS, ATLAS, 4)


def spread(px, known):
    """Fill the texels nothing was baked to from their nearest baked neighbours (mip-safe gutters)."""
    px, known = px.copy(), known.copy()
    while not known.all():
        acc, n = np.zeros_like(px), np.zeros(known.shape, np.float32)
        for ax, d in ((0, 1), (0, -1), (1, 1), (1, -1)):
            k = np.roll(known, d, ax)
            acc += np.roll(px, d, ax) * k[..., None]
            n += k
        new = ~known & (n > 0)
        px[new] = acc[new] / n[new][:, None]
        known |= new
    return px


def split_kit(kit):
    """The kit as one object per variant set and weapon / worn, so that a bake sees only what one man carries."""
    var, seg = np.zeros(len(kit.data.vertices), np.float32), np.zeros(len(kit.data.vertices), np.float32)
    kit.data.attributes['_var'].data.foreach_get('value', var)
    kit.data.attributes['_seg'].data.foreach_get('value', seg)
    gun = seg == B.SEG_INDEX['gun']
    out = []
    for v, g in sorted(set(zip(var.astype(int).tolist(), gun.tolist()))):
        o = K.duplicate(kit, f'kit{v}{g}')
        bm = bmesh.new()
        bm.from_mesh(o.data)
        bm.verts.ensure_lookup_table()
        bmesh.ops.delete(bm, geom=[x for x in bm.verts if int(var[x.index]) != v or bool(gun[x.index]) != g], context='VERTS')
        bm.to_mesh(o.data)
        bm.free()
        out.append((o, v, g))
    return out


def bake_atlas(kit):
    K.setup_cycles(24)
    figure = B.build_lofts(0, baking=True)
    parts = [(o, int(o.data.attributes['_var'].data[0].value), o.name.startswith('launcher')) for o in figure] + split_kit(kit)
    kit.hide_render = True
    bpy.ops.mesh.primitive_plane_add(size=6, location=(0, 0, 0))
    ground = bpy.context.active_object
    kits = [o for o, _, _ in parts if not o.get('twin') and o not in figure]
    alb, ao = image('albedo', -1.0), image('ao', -1.0)
    bake(kits, 'DIFFUSE', alb, pass_filter={'COLOR'})
    bpy.context.scene.world.light_settings.distance = 0.22
    # Who is seen together: the figure under its helmet and nothing else (not every man has a pack), the kit on the
    # man who wears it, a weapon alone.
    for v, g in sorted({(v, g) for _, v, g in parts}):
        man = v & B.RIFLE or v
        for o, w, gun in parts:
            o.hide_render = (w, gun) != (v, g) if g else gun or (w not in (B.ALL, B.HELMET) if v == B.ALL else not (w & man))
        bake([o for o, w, gun in parts if (w, gun) == (v, g) and not o.get('twin')], 'AO', ao)
    for o, _, _ in parts:
        o.hide_render = False
    worn = [slot.material for o in kits for slot in o.material_slots]
    for o in kits:
        for slot in o.material_slots:
            slot.material = B.mask_material(slot.material.name)
    msk = image('mask', 0.0)
    bake(kits, 'DIFFUSE', msk, pass_filter={'COLOR'})
    for m, slot in zip(worn, [slot for o in kits for slot in o.material_slots]):
        slot.material = m
    dirt = image('dirt', -1.0)
    baked = [o for o, _, _ in parts if not o.get('twin')]
    for o in baked:
        for slot in o.material_slots:
            slot.material = dirt_material()
    bake(baked, 'DIFFUSE', dirt, pass_filter={'COLOR'})
    # Lofted parts: painted straight into their rectangles (row 0 of an image is its bottom).
    rgb, mask, light = pixels(alb)[..., :3], pixels(msk)[..., 0], pixels(ao)[..., 0]
    known = light >= 0
    for loft, twin in B.lofts():
        if twin:
            continue
        x, y, w, h = loft.rect
        c, m = loft.painted()
        rgb[ATLAS - y - h:ATLAS - y, x:x + w] = c
        mask[ATLAS - y - h:ATLAS - y, x:x + w] = m
    px = np.concatenate([np.clip(rgb, 0, 1) * (AO_FLOOR + (1 - AO_FLOOR) * np.clip(light, 0, 1))[..., None], np.clip(mask, 0, 1)[..., None]], 2)
    px = spread(px, known)
    lin = px[..., :3]
    px[..., :3] = np.where(lin <= 0.0031308, lin * 12.92, 1.055 * np.power(np.maximum(lin, 0), 1 / 2.4) - 0.055)
    save('rifleman.png', px, 'RGBA')
    d = spread(pixels(dirt)[..., :3], known)[..., :1]
    d = d.reshape(ATLAS // 2, 2, ATLAS // 2, 2).mean((1, 3))[..., None]
    save('rifleman_dirt.png', np.concatenate([d, d, d, np.ones_like(d)], 2), 'BW')
    for o in [ground] + [o for o, _, _ in parts]:
        bpy.data.objects.remove(o)
    kit.hide_render = False


def save(name, px, mode):
    h, w, _ = px.shape
    img = bpy.data.images.new(name, w, h, alpha=mode == 'RGBA')
    img.colorspace_settings.name = 'Non-Color'
    img.alpha_mode = 'CHANNEL_PACKED'
    img.pixels.foreach_set(np.clip(px, 0, 1).astype(np.float32).ravel())
    sc = bpy.context.scene
    sc.render.image_settings.file_format = 'PNG'
    sc.render.image_settings.color_mode = mode
    path = os.path.join(OUT, name)
    img.save_render(path, scene=sc)
    K.log('wrote', path, f'{os.path.getsize(path) / 1024:.0f} KB')


def dirt_material():
    """Where mud and grime gather (rest pose): boots and trouser hems most, knees and shins,
    seat and elbows a little, broken up by noise. Baked to the dirt map's red."""
    mat = bpy.data.materials.get('dirt_mask')
    if mat:
        return mat
    mat = bpy.data.materials.new('dirt_mask')
    g = TP.Graph(mat)
    low = g.ramp(g.z, 0.75, 0.08)
    knees = g.math('MULTIPLY', g.ramp(g.z, 0.38, 0.5), g.ramp(g.z, 0.62, 0.5))
    elbows = g.math('MULTIPLY', g.ramp(g.z, 1.0, 1.1), g.ramp(g.z, 1.22, 1.12))
    lump = g.math('MAXIMUM', g.math('MULTIPLY', knees, 0.7), g.math('MULTIPLY', elbows, 0.35))
    f = g.math('MAXIMUM', low, lump)
    f = g.math('MULTIPLY', f, g.ramp(g.noise(18.0, 4.0), 0.3, 0.7, 0.35, 1.0))
    g.link(g.scale_rgb((1.0, 1.0, 1.0), f), g.bsdf.inputs['Base Color'])
    return mat


def mesh_arrays(o):
    """Points, normals and skinning (segment, segment, weight of the second) per vertex."""
    me = o.data
    n = len(me.vertices)
    pts = np.zeros((n, 3), np.float32)
    nrm = np.zeros((n, 3), np.float32)
    me.vertices.foreach_get('co', pts.ravel())
    me.vertex_normals.foreach_get('vector', nrm.ravel())
    skin = []
    for name in ('_seg', '_segb', '_w'):
        v = np.zeros(n, np.float32)
        me.attributes[name].data.foreach_get('value', v)
        skin.append(v)
    return pts, nrm, skin[0].round().astype(np.int32), skin[1].round().astype(np.int32), skin[2]


def frame_matrices(rest_inv):
    """Per frame, per segment: pose @ rest^-1 as a (S, 4, 4) array, all clips back to back."""
    out, clips, row = [], {}, 0
    for name, (fn, frames, loop, stride, fps) in R.CLIPS.items():
        clips[name] = {'start': row, 'frames': frames, 'loop': loop, 'stride': stride}
        if fps != R.FPS:
            clips[name]['fps'] = fps
        for f in range(frames):
            pose = R.solve(fn(f / fps))
            out.append(np.stack([np.array(pose[s] @ rest_inv[s], np.float32) for s in R.SEGMENTS]))
        row += frames
    return np.stack(out), clips, row


def skin_frames(mats, pts, nrm, a, b, w):
    """Positions and normals of every vertex in every frame (Blender axes)."""
    F = mats.shape[0]
    p4 = np.concatenate([pts, np.ones((len(pts), 1), np.float32)], axis=1)
    P = np.empty((F, len(pts), 3), np.float32)
    N = np.empty((F, len(pts), 3), np.float32)
    for f in range(F):
        ma = mats[f, a]
        mb = mats[f, b]
        pa = np.einsum('vij,vj->vi', ma, p4)[:, :3]
        pb = np.einsum('vij,vj->vi', mb, p4)[:, :3]
        na = np.einsum('vij,vj->vi', ma[:, :3, :3], nrm)
        nb = np.einsum('vij,vj->vi', mb[:, :3, :3], nrm)
        P[f] = pa * (1 - w)[:, None] + pb * w[:, None]
        n = na * (1 - w)[:, None] + nb * w[:, None]
        N[f] = n / np.maximum(1e-6, np.linalg.norm(n, axis=1, keepdims=True))
    return P, N


def to_gltf(v):
    return np.stack([v[..., 0], v[..., 2], -v[..., 1]], axis=-1)


def oct_encode(n):
    n = n / np.maximum(1e-6, np.sum(np.abs(n), axis=-1, keepdims=True))
    x, y, z = n[..., 0], n[..., 1], n[..., 2]
    ox = np.where(z < 0, (1 - np.abs(y)) * np.sign(x + 1e-9), x)
    oy = np.where(z < 0, (1 - np.abs(x)) * np.sign(y + 1e-9), y)
    e = np.stack([ox, oy], axis=-1) * 0.5 + 0.5
    return np.clip(np.round(e * 255), 0, 255).astype(np.uint8)


def kit_level(kit0, d, ratio):
    """The kit for level d: parts finer than d dropped; welded and smooth (one vertex per
    corner instead of one per face corner; the weapon keeps its crisp edges at level 0), then decimated, except
    what is held: those are a few boxes already, and a collapse would leave a stump of the rifle."""
    o = K.duplicate(kit0, f'k{d}')
    me = o.data
    lod = np.zeros(len(me.vertices), np.float32)
    me.attributes['_lod'].data.foreach_get('value', lod)
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    seg = np.zeros(len(me.vertices), np.float32)
    me.attributes['_seg'].data.foreach_get('value', seg)
    soft = [v for v in bm.verts if lod[v.index] >= d and (d > 0 or int(seg[v.index]) != B.SEG_INDEX['gun'])]
    drop = [v for v in bm.verts if lod[v.index] < d]
    bmesh.ops.delete(bm, geom=drop, context='VERTS')
    bmesh.ops.remove_doubles(bm, verts=soft, dist=0.0005)
    bm.to_mesh(me)
    bm.free()
    if ratio < 1:
        held = lambda v: v == B.SEG_INDEX['gun']
        worn, gun = K.part_of(o, '_seg', lambda v: not held(v)), K.part_of(o, '_seg', held)
        o = K.join([K.decimate(worn, ratio, f'kd{d}'), gun], f'kd{d}')
    return o


def far_kit(kit):
    """Level 3's kit: boxes that take their colour from one well lit texel of the same paint in the baked atlas."""
    me = kit.data
    uv = me.uv_layers[0].data
    best = {}
    for p in me.polygons:
        name = me.materials[p.material_index].name
        score = p.area * (1.5 + p.normal.z)
        if score > best.get(name, (0, None))[0]:
            best[name] = (score, sum((uv[i].uv for i in p.loop_indices), Vector((0, 0))) / len(p.loop_indices))
    out = B.far_parts()
    for o in out:
        layer = o.data.uv_layers.active or o.data.uv_layers.new(name='UVMap')
        layer.name = 'UVMap'
        for d in layer.data:
            d.uv = best[o.data.materials[0].name][1]
    far = K.join(out, 'far')
    bm = bmesh.new()
    bm.from_mesh(far.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0005)
    bm.to_mesh(far.data)
    bm.free()
    return far


def build_levels(kit):
    near = [K.join([*B.build_lofts(d), kit_level(kit, d, ratio)], f'lod{d}') for d, ratio in enumerate(KIT_RATIO)]
    return near + [K.join([*B.build_lofts(3), far_kit(kit)], 'lod3')]


def main():
    K.reset_scene()
    os.makedirs(OUT, exist_ok=True)
    kit = K.join(B.build_kit(), 'kit')
    unwrap_kit(kit)
    bake_atlas(kit)
    write_asset(build_levels(kit))


def write_asset(levels):
    rest = B.REST
    rest_inv = {s: Matrix(rest[s]).inverted() for s in R.SEGMENTS}
    mats, clips, frames = frame_matrices(rest_inv)
    data = []
    for o in levels:
        P, N = skin_frames(mats, *mesh_arrays(o))
        data.append((o, to_gltf(P), to_gltf(N)))
        vid = o.data.attributes.new('_vid', 'FLOAT', 'POINT')
        vid.data.foreach_set('value', np.arange(P.shape[1], dtype=np.float32))
        for n in ('_seg', '_segb', '_w', '_lod'):
            if o.data.attributes.get(n):
                o.data.attributes.remove(o.data.attributes[n])
    lo = np.min([d[1].reshape(-1, 3).min(axis=0) for d in data], axis=0) - 0.01
    hi = np.max([d[1].reshape(-1, 3).max(axis=0) for d in data], axis=0) + 0.01
    blocks, lods, offset = [], [], 0
    for o, P, N in data:
        q = np.clip(np.round((P - lo) / (hi - lo) * 65535), 0, 65535).astype('<u2')
        pb = q.tobytes()
        nb = oct_encode(N).tobytes()
        lods.append({'mesh': o.name, 'vertices': int(P.shape[1]), 'posOffset': offset, 'nrmOffset': offset + len(pb)})
        blocks += [pb, nb]
        offset += len(pb) + len(nb)
        pad = (-offset) % 4
        blocks.append(b'\0' * pad)
        offset += pad
        K.log(f'{o.name}: {P.shape[1]} vertices, {K.tri_count(o)} triangles')
    with open(os.path.join(OUT, 'rifleman_vat.bin'), 'wb') as f:
        for blk in blocks:
            f.write(blk)
    select_only(levels)
    bpy.ops.export_scene.gltf(
        filepath=os.path.join(OUT, 'rifleman.glb'), export_format='GLB', use_selection=True, export_apply=False,
        export_attributes=True, export_materials='NONE', export_vertex_color='NONE', export_texcoords=True,
        export_normals=True, export_yup=True, export_animations=False, export_skins=False, export_morph=False,
    )
    step = (hi - lo) / 65535
    desc = {
        'kind': 'soldier', 'id': 'rifleman', 'units': ['infantry', 'motor_inf', 'engineer', 'recon', 'commander'],
        'glb': 'rifleman.glb', 'vat': 'rifleman_vat.bin', 'atlas': 'rifleman.png', 'dirt': 'rifleman_dirt.png', 'fps': R.FPS, 'frames': frames,
        'bounds': {'min': [float(x) for x in lo], 'max': [float(x) for x in hi]},
        'lods': lods, 'lodPpm': LOD_PPM, 'clips': clips,
        'variants': {'rifle': B.RIFLE, 'gunner': B.GUNNER, 'leader': B.LEADER, 'crew': B.CREW, 'loader': B.LOADER, 'engineer': B.ENGINEER, 'recon': B.RECON, 'officer': B.OFFICER, 'radio': B.RADIO, 'launcher': B.LAUNCHER},
        'triangles': [K.tri_count(o) for o in levels],
        'precisionMm': [round(float(x) * 1000, 3) for x in step],
    }
    with open(os.path.join(OUT, 'rifleman.json'), 'w', encoding='utf8') as f:
        json.dump(desc, f, indent=1)
    K.log('wrote rifleman.glb / rifleman_vat.bin', f'{offset / 1e6:.2f} MB', desc['triangles'], 'precision mm', desc['precisionMm'])


main()
