"""
Rifle-squad soldier (5.0 Phase 4, stage 2): smooth-skinned body and rigid kit (soldier_body.py),
three levels of detail, a baked texture atlas, every clip of soldier_rig.py sampled into
quantized vertex-animation textures. Run headless from the repo root:

    blender -b -P assets-src/units/make_rifleman.py -- <repo root>

Writes under public/assets/units/:
  rifleman.glb      meshes lod0 / lod1 / lod2 in the rest pose; UVs into the atlas; custom
                    attributes _vid (VAT column) and _var (kit bits)
  rifleman.png      512 atlas: sRGB albedo x baked AO in RGB, faction mask in A (cloth = 1)
  rifleman_vat.bin  per level: positions as RGB uint16 quantized into `bounds`, then normals as
                    octahedral RG8; one row per frame, all clips back to back
  rifleman.json     the asset description (clips, rows, byte offsets, bounds, LOD thresholds)

Skinning: body vertices blend two rig segments (linear blend skinning, weights from the nearest
bone and its neighbour across the joint); kit vertices follow one segment rigidly. Kit variants
share one mesh: bit 1 rifleman, 2 light-MG gunner, 4 squad leader.
"""
import json
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import unitkit as K  # noqa: E402
import soldier_rig as R  # noqa: E402
import soldier_body as B  # noqa: E402
import crew_clips  # noqa: E402,F401  (adds the gun-crew clips to R.CLIPS)
import tankpaint as TP  # noqa: E402

REPO = sys.argv[sys.argv.index('--') + 1] if '--' in sys.argv else os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.environ.get('UNIT_OUT') or os.path.join(REPO, 'public', 'assets', 'units')
ATLAS = int(os.environ.get('UNIT_ATLAS', 512))
LOD_PPM = [9.0, 3.0]
# Decimation ratios per level for the body and the kit.
LOD_RATIOS = ((1.0, 1.0), (0.3, 0.45), (0.11, 0.3))
BODY_LOD0 = 0.46
# Stage 12 (triangle budget): candidate sets of target triangles for levels 1 and 2, e.g.
# UNIT_LOD_SETS="a:224,64;b:128,40" (0: the stage-6 ratio of that level). Each set is written to OUT/<name>/ from one run (same body,
# kit, atlas and clips; only the decimation of levels 1 and 2 differs; level 0 untouched).
LOD_SETS = [
    (name, [int(t) for t in tris.split(',')])
    for name, tris in (part.split(':') for part in os.environ.get('UNIT_LOD_SETS', '').split(';') if part)
]


def select_only(objs):
    for o in bpy.context.scene.objects:
        o.select_set(o in objs)
    bpy.context.view_layer.objects.active = objs[0]


def unwrap(objs):
    select_only(objs)
    for o in objs:
        if not o.data.uv_layers:
            o.data.uv_layers.new(name='UVMap')
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=1.15, island_margin=0.006, area_weight=0.0, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode='OBJECT')


def bake(objs, kind, img, **kw):
    for o in objs:
        for slot in o.material_slots:
            nt = slot.material.node_tree
            node = next((n for n in nt.nodes if n.name == 'bake_target'), None) or nt.nodes.new('ShaderNodeTexImage')
            node.name = 'bake_target'
            node.image = img
            nt.nodes.active = node
    select_only(objs)
    bpy.ops.object.bake(type=kind, **kw)
    return np.array(img.pixels[:], dtype=np.float32).reshape(img.size[1], img.size[0], 4)


def swap_materials(objs, to_mask):
    for o in objs:
        for slot in o.material_slots:
            name = slot.material.name
            if to_mask:
                slot.material = B.body_material(True) if name == 'body' else B.mask_material(name)
            else:
                slot.material = B.body_material() if name == 'body_mask' else B.plain_material(name[:-5])


def bake_atlas(objs):
    K.setup_cycles(32)
    bpy.context.scene.render.bake.margin = 4
    img = bpy.data.images.new('atlas', ATLAS, ATLAS, alpha=True, float_buffer=True)
    bpy.ops.mesh.primitive_plane_add(size=6, location=(0, 0, 0))
    ground = bpy.context.active_object
    alb = bake(objs, 'DIFFUSE', img, pass_filter={'COLOR'})
    bpy.context.scene.world.light_settings.distance = 0.3
    ao = bake(objs, 'AO', img)
    swap_materials(objs, True)
    mask = bake(objs, 'DIFFUSE', img, pass_filter={'COLOR'})
    swap_materials(objs, False)
    dirt = bake_dirt(objs, img)
    bpy.data.objects.remove(ground)
    rgb = alb[..., :3] * (0.35 + 0.65 * ao[..., :1])
    srgb = np.where(rgb <= 0.0031308, rgb * 12.92, 1.055 * np.power(np.maximum(rgb, 0), 1 / 2.4) - 0.055)
    rgba = np.concatenate([srgb, np.clip(mask[..., :1], 0, 1)], axis=2)
    out = bpy.data.images.new('rifleman.png', ATLAS, ATLAS, alpha=True)
    out.colorspace_settings.name = 'Non-Color'
    out.pixels.foreach_set(rgba.astype(np.float32).ravel())
    sc = bpy.context.scene
    sc.render.image_settings.file_format = 'PNG'
    sc.render.image_settings.color_mode = 'RGBA'
    path = os.path.join(OUT, 'rifleman.png')
    out.save_render(path, scene=sc)
    K.log('wrote', path, f'{os.path.getsize(path) / 1024:.0f} KB')
    d = np.repeat(np.clip(dirt[..., :1], 0, 1), 3, axis=2)
    dimg = bpy.data.images.new('rifleman_dirt.png', ATLAS, ATLAS, alpha=False)
    dimg.colorspace_settings.name = 'Non-Color'
    dimg.pixels.foreach_set(np.concatenate([d, np.ones_like(d[..., :1])], axis=2).astype(np.float32).ravel())
    sc.render.image_settings.color_mode = 'BW'
    dpath = os.path.join(OUT, 'rifleman_dirt.png')
    dimg.save_render(dpath, scene=sc)
    K.log('wrote', dpath, f'{os.path.getsize(dpath) / 1024:.0f} KB')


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


def bake_dirt(objs, img):
    saved = [[slot.material for slot in o.material_slots] for o in objs]
    for o in objs:
        for slot in o.material_slots:
            slot.material = dirt_material()
    out = bake(objs, 'DIFFUSE', img, pass_filter={'COLOR'})
    for o, mats in zip(objs, saved):
        for slot, m in zip(o.material_slots, mats):
            slot.material = m
    return out


def mesh_arrays(o):
    me = o.data
    n = len(me.vertices)
    pts = np.zeros((n, 3), np.float32)
    nrm = np.zeros((n, 3), np.float32)
    me.vertices.foreach_get('co', pts.ravel())
    me.vertex_normals.foreach_get('vector', nrm.ravel())
    seg = np.zeros(n, np.float32)
    me.attributes['_seg'].data.foreach_get('value', seg)
    return pts, nrm, seg.astype(np.int32)


def weights(pts, seg):
    """(segA, segB, wB) per vertex: rigid kit keeps its segment, the body is skinned."""
    a = seg.copy()
    b = seg.copy()
    w = np.zeros(len(seg), np.float32)
    body = np.where(seg < 0)[0]
    sw = B.skin_weights([tuple(pts[i]) for i in body])
    for j, i in enumerate(body):
        a[i], b[i], w[i] = sw[j]
    return a, b, w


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
    """The kit for level d: parts finer than d dropped; coarser levels welded and smooth (fewer
    vertices: one per corner instead of one per face corner), then decimated."""
    o = K.duplicate(kit0, f'k{d}')
    me = o.data
    lod = np.zeros(len(me.vertices), np.float32)
    me.attributes['_lod'].data.foreach_get('value', lod)
    bm = bmesh.new()
    bm.from_mesh(me)
    bm.verts.ensure_lookup_table()
    seg = np.zeros(len(me.vertices), np.float32)
    me.attributes['_seg'].data.foreach_get('value', seg)
    gun = B.SEG_INDEX['gun']
    hard = {v.index for v in bm.verts if d == 0 and int(seg[v.index]) == gun}
    drop = [v for v in bm.verts if lod[v.index] < d]
    bmesh.ops.delete(bm, geom=drop, context='VERTS')
    # Weld split edges (one vertex per corner, smooth): the weapon keeps crisp edges at level 0.
    bmesh.ops.remove_doubles(bm, verts=[v for v in bm.verts if v.index not in hard], dist=0.0005)
    bm.to_mesh(me)
    bm.free()
    seg2 = np.zeros(len(me.vertices), np.float32)
    me.attributes['_seg'].data.foreach_get('value', seg2)
    for p in me.polygons:
        p.use_smooth = d > 0 or int(seg2[p.vertices[0]]) != gun
    if ratio < 1:
        out = K.decimate(o, ratio, f'kd{d}')
        bpy.data.objects.remove(o)
        o = out
    return o


def level_at(body0, kit0, d, target):
    """Level d decimated to about `target` triangles: body and kit scaled by one common factor of
    their stage-6 ratios (the kit keeps its share), found by bisection on the factor."""
    rb0, rk0 = LOD_RATIOS[d]
    lo, hi, best = 0.02, 1.6, None
    for _ in range(9):
        f = (lo + hi) / 2
        lb = K.decimate(body0, min(1.0, rb0 * f), f'b{d}')
        lk = kit_level(kit0, d, min(1.0, rk0 * f))
        o = K.join([lb, lk], f'lod{d}')
        n = K.tri_count(o)
        if best is not None:
            me = best[0].data
            bpy.data.objects.remove(best[0])
            bpy.data.meshes.remove(me)
        best = (o, n)
        if abs(n - target) <= max(2, target * 0.04):
            break
        if n > target:
            hi = f
        else:
            lo = f
    K.log(f'level {d}: target {target}, got {best[1]} triangles')
    # The bisection made it next to its predecessor ('lod1.001'); three's GLTFLoader drops dots
    # from names, so the level must be called exactly lod<d>, object and mesh.
    best[0].name = f'lod{d}'
    best[0].data.name = f'lod{d}'
    return best[0]


def build_base():
    body = B.build_body(subdiv=1)
    K.log('body raw triangles', K.tri_count(body))
    body0 = K.decimate(body, BODY_LOD0, 'body0')
    bpy.data.objects.remove(body)
    kit0 = K.join(B.build_kit(), 'kit0')
    unwrap([body0, kit0])
    bake_atlas([body0, kit0])
    return body0, kit0


def build_levels(body0, kit0, targets=None):
    levels = []
    for d, (rb, rk) in enumerate(LOD_RATIOS):
        if targets and d > 0 and targets[d - 1] > 0:
            levels.append(level_at(body0, kit0, d, targets[d - 1]))
            continue
        lb = K.decimate(body0, rb, f'b{d}')
        lk = kit_level(kit0, d, rk)
        o = K.join([lb, lk], f'lod{d}')
        levels.append(o)
    return levels


def main():
    global OUT
    K.reset_scene()
    os.makedirs(OUT, exist_ok=True)
    body0, kit0 = build_base()
    root = OUT
    for name, targets in LOD_SETS or [(None, None)]:
        OUT = os.path.join(root, name) if name else root
        os.makedirs(OUT, exist_ok=True)
        if name:
            for f in ('rifleman.png', 'rifleman_dirt.png'):
                with open(os.path.join(root, f), 'rb') as src, open(os.path.join(OUT, f), 'wb') as dst:
                    dst.write(src.read())
        write_asset(build_levels(body0, kit0, targets))


def write_asset(levels):
    rest = B.REST
    rest_inv = {s: Matrix(rest[s]).inverted() for s in R.SEGMENTS}
    mats, clips, frames = frame_matrices(rest_inv)
    data = []
    for o in levels:
        pts, nrm, seg = mesh_arrays(o)
        a, b, w = weights(pts, seg)
        P, N = skin_frames(mats, pts, nrm, a, b, w)
        if os.environ.get('UNIT_DEBUG'):
            ed = np.array([e.vertices[:] for e in o.data.edges])
            rest_len = np.linalg.norm(pts[ed[:, 0]] - pts[ed[:, 1]], axis=1)
            mx = np.max(np.linalg.norm(P[:, ed[:, 0]] - P[:, ed[:, 1]], axis=2), axis=0)
            bad = np.where(mx > rest_len * 2 + 0.05)[0]
            K.log(o.name, 'stretched edges', len(bad))
            for i in bad[:12]:
                v0, v1 = ed[i]
                K.log('  ', [round(float(x), 2) for x in pts[v0]], [round(float(x), 2) for x in pts[v1]], 'seg', seg[v0], seg[v1], 'w', (a[v0], b[v0], round(float(w[v0]), 2)), (a[v1], b[v1], round(float(w[v1]), 2)))
        data.append((o, to_gltf(P), to_gltf(N)))
        vid = o.data.attributes.new('_vid', 'FLOAT', 'POINT')
        vid.data.foreach_set('value', np.arange(len(pts), dtype=np.float32))
        for n in ('_seg', '_lod'):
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
        'variants': {'rifle': B.RIFLE, 'gunner': B.GUNNER, 'leader': B.LEADER, 'crew': B.CREW, 'loader': B.LOADER, 'engineer': B.ENGINEER, 'recon': B.RECON, 'officer': B.OFFICER, 'radio': B.RADIO},
        'triangles': [K.tri_count(o) for o in levels],
        'precisionMm': [round(float(x) * 1000, 3) for x in step],
    }
    with open(os.path.join(OUT, 'rifleman.json'), 'w', encoding='utf8') as f:
        json.dump(desc, f, indent=1)
    K.log('wrote rifleman.glb / rifleman_vat.bin', f'{offset / 1e6:.2f} MB', desc['triangles'], 'precision mm', desc['precisionMm'])
    # The next candidate set builds fresh levels with the same names.
    # Remove the meshes too: an orphan 'lod1' mesh would make the next set's mesh 'lod1.001', and
    # the glb names meshes after their data while rifleman.json names them after the object.
    for o in levels:
        me = o.data
        bpy.data.objects.remove(o)
        bpy.data.meshes.remove(me)


main()
