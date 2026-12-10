"""
Vegetation assets (5.0 vegetation, stage 1). Headless:

  blender -b --factory-startup -P assets-src/vegetation/make_vegetation.py -- <repo root> [--meshes]

Writes public/assets/vegetation/:
  veg_albedo.webp, veg_normal.webp   shared 2048 atlas (vegtex.py)
  trees.glb  + trees.json            oak, beech, birch, spruce, fir, pine, fruit; levels 0 and 1
  shrubs.glb + shrubs.json           hedge_a, hedge_b (levels 0, 1), fern (level 0)
  manifest.json                      {"version": 1, "assets": ["trees", "shrubs"]}

The overview level (impostor) is rendered from level 0 by the game at load (no file). Format and
attribute meaning: src/render/vegetation/manifest.ts and vegmesh.py. All geometry and textures are
script-made (no external sources); licence: assets-src/LICENSES.md.
"""
import json
import os
import sys

import bpy
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import vegspecies  # noqa: E402
import vegtex  # noqa: E402

ATTRS = ('_flex', '_phase', '_part', '_ao')
ASSETS = {
    'trees': ('oak', 'beech', 'birch', 'spruce', 'fir', 'pine', 'fruit', 'poplar'),
    'shrubs': ('hedge_a', 'hedge_b', 'fern', 'log', 'stump', 'rock_a', 'rock_b', 'rock_c'),
}
FILES = {'albedo': 'veg_albedo.webp', 'normal': 'veg_normal.webp'}


def log(*a):
    print('[vegetation]', *a, flush=True)


def save_rgba(arr, path, quality, alpha=True):
    """Float array (row 0 = bottom), values stored as painted (no colour conversion)."""
    h, w, c = arr.shape
    rgba = np.ones((h, w, 4), np.float32)
    rgba[..., :c] = np.clip(arr, 0, 1)
    img = bpy.data.images.new(os.path.basename(path), w, h, alpha=True)
    img.colorspace_settings.name = 'Non-Color'
    img.pixels.foreach_set(rgba.ravel())
    sc = bpy.context.scene
    sc.render.image_settings.file_format = 'WEBP'
    sc.render.image_settings.color_mode = 'RGBA' if alpha else 'RGB'
    sc.render.image_settings.quality = quality
    img.save_render(path, scene=sc)
    bpy.data.images.remove(img)
    log('wrote', path, f'{os.path.getsize(path) / 1024:.0f} KB')


def to_object(geo, name):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(p) for p in geo.P], [], [tuple(t) for t in geo.tris])
    me.update()
    loops_v = np.zeros(len(me.loops), np.int32)
    me.loops.foreach_get('vertex_index', loops_v)
    uv = np.asarray(geo.UV, np.float32)[loops_v]
    me.uv_layers.new(name='UVMap').data.foreach_set('uv', uv.ravel())
    for key, vals in zip(ATTRS, (geo.flex, geo.phase, geo.part, geo.ao)):
        me.attributes.new(key, 'FLOAT', 'POINT').data.foreach_set('value', np.asarray(vals, np.float32))
    me.polygons.foreach_set('use_smooth', np.ones(len(me.polygons), bool))
    me.normals_split_custom_set_from_vertices([tuple(n) for n in geo.N])
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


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
    log('wrote', path, f'{os.path.getsize(path) / 1024:.0f} KB')


def build_asset(asset, names, out):
    objs, species = [], {}
    for name in names:
        family, evergreen, builder, seed, levels = vegspecies.REGISTRY[name]
        lv = []
        meta = None
        for lod in range(levels):
            geo, meta = builder(seed, lod)
            mesh = f'{name}_{lod}'
            objs.append(to_object(geo, mesh))
            lv.append({'mesh': mesh, 'triangles': geo.triangles})
            log(asset, mesh, geo.triangles, 'triangles')
        species[name] = {'family': family, 'evergreen': evergreen, 'levels': lv, **meta}
    export_glb(objs, os.path.join(out, f'{asset}.glb'))
    desc = {'id': asset, 'kind': 'species', 'glb': f'{asset}.glb', **FILES, 'species': species}
    with open(os.path.join(out, f'{asset}.json'), 'w') as f:
        json.dump(desc, f, indent=1)


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    root = argv[0] if argv and not argv[0].startswith('--') else os.path.dirname(os.path.dirname(HERE))
    out = os.path.join(root, 'public', 'assets', 'vegetation')
    os.makedirs(out, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    # `--meshes`: keep the painted atlas (geometry iterations; the atlas takes about a minute).
    if '--meshes' not in argv:
        alb, nrm = vegtex.build_atlas(seed=7, log=log)
        save_rgba(alb, os.path.join(out, FILES['albedo']), 88, alpha=True)
        save_rgba(nrm, os.path.join(out, FILES['normal']), 92, alpha=False)
    for asset, names in ASSETS.items():
        build_asset(asset, names, out)
    with open(os.path.join(out, 'manifest.json'), 'w') as f:
        json.dump({'version': 1, 'assets': list(ASSETS)}, f, indent=1)
    log('done')


main()
