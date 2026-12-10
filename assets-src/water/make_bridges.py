"""
5.0 water, stage 1: the bridge modules (stone arch, steel truss, timber trestle, rail plate
girder). Run headless from anywhere:

    blender -b -P assets-src/water/make_bridges.py -- <repo root> [geo]

Writes to public/assets/water/:
  bridges.glb     one mesh per module (bridge_modules.py; node arch_bay = module arch.bay), _var all 0
  bridges.webp    albedo x AO (sRGB)
  bridges_n.webp  tangent normal (OpenGL convention against Blender UVs; glTF flips V)
  bridges_m.webp  mask (G = roughness; R, B unused)
  bridges.json    files, and per module its length along the bridge and triangle count
`geo`: build, unwrap and export the meshes only (no bakes), to check geometry quickly.

Shared code is imported from assets-src/buildings/ (buildkit.py: mesh builder, atlas packing,
bakes, export; facadepaint.py: material graph helper), not copied or edited. Bake inputs: the
Poly Haven CC0 sets plastered_stone_wall, cobblestone_floor_04 and concrete_wall_008 under
assets-src/buildings/textures/ (read as pixel data; only the bakes ship).
"""
import json
import math
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'buildings'))
sys.path.insert(0, HERE)
import buildkit as K  # noqa: E402
import bridge_modules as B  # noqa: E402
import bridgepaint as BP  # noqa: E402
import damage_modules as D  # noqa: E402
import wreck_modules as W  # noqa: E402
import facadepaint as FP  # noqa: E402

ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
REPO = next((a for a in ARGS if os.path.isdir(a)), None) or os.path.abspath(os.path.join(HERE, '..', '..'))
OUT = os.path.join(REPO, 'public', 'assets', 'water')
GEO_ONLY = 'geo' in ARGS
ATLAS_W = 2560
# Atlas share per m2: the rail girders carry rivet rows that need about 1.4x the texel density.
WEIGHT = {'rail.span': 2.0, 'rail.span_d': 2.0, 'rail.span_x': 2.0, 'rail.end': 2.5, 'rail.pier': 2.0}
VERSION = 3


def materials():
    return {
        'mas': BP.masonry('br_masonry', B.ROAD_WATER, drain=4.0),
        'dress': BP.dressed('br_dressed', B.ROAD_WATER),
        'vouss': BP.dressed('br_voussoir', B.ROAD_WATER, base=(0.5, 0.42, 0.32), block=(0.3, 0.7)),
        'mas_r': BP.masonry('br_masonry_rail', B.RAIL_WATER, base=(0.36, 0.32, 0.27), block=(0.55, 0.3), contrast=1.6),
        'ashlar_r': BP.dressed('br_ashlar_rail', B.RAIL_WATER, base=(0.42, 0.38, 0.32), block=(0.9, 0.45)),
        'dress_r': BP.dressed('br_dressed_rail', B.RAIL_WATER),
        'girder': BP.girder('br_girder', (B.R_TOP - 0.13, B.R_BOT + 0.13)),
        'girder_s': BP.girder('br_girder_scorched', (B.R_TOP - 0.13, B.R_BOT + 0.13), base=(0.05, 0.047, 0.042), soot=0.8),
        'setts': BP.setts('br_setts'),
        'tarmac': BP.tarmac('br_tarmac'),
        'steel': BP.steel('br_steel'),
        'concrete': BP.concrete('br_concrete', B.ROAD_WATER, base=(0.36, 0.345, 0.31), drain=3.0),
        'planks': BP.planks('br_planks'),
        'timber': BP.timber('br_timber', B.ROAD_WATER),
        # Damage: soot-blackened stone and steel, charred timber, broken rubble.
        'mas_s': BP.masonry('br_masonry_soot', B.ROAD_WATER, soot=0.75),
        'steel_s': BP.steel('br_steel_scorched', base=(0.045, 0.042, 0.038)),
        'char': FP.char('br_char', ember=0.0),
        'rubble': FP.rubble('br_rubble'),
    }


def set_rest(obj, rest):
    """Point attribute `rest`: each vertex's position before any wreck warp (bridgepaint.py
    patterns read it), its own position otherwise."""
    me = obj.data
    co = [0.0] * (3 * len(me.vertices))
    me.vertices.foreach_get('co', co)
    for i, p in rest.items():
        co[3 * i:3 * i + 3] = p
    attr = me.attributes.new('rest', 'FLOAT_VECTOR', 'POINT')
    attr.data.foreach_set('vector', co)


def area(obj):
    return sum(p.area for p in obj.data.polygons)


def main():
    os.makedirs(OUT, exist_ok=True)
    K.reset_scene()
    mats = materials()
    builders = {**B.BUILDERS, **D.BUILDERS, **W.BUILDERS}
    meshes = {name: build(mats) for name, build in builders.items()}
    objs = {name: m.build() for name, m in meshes.items()}
    for name, o in objs.items():
        set_rest(o, getattr(meshes[name], 'rest', {}))
    # glTF node names: three.js strips '.' from node names, so the GLB uses '_' (arch_bay).
    for name, o in objs.items():
        o.name = o.data.name = name.replace('.', '_')
    # Atlas cells by surface area: one texel density for every module (the parts under water and
    # in the bank get the same as the rest; simple and the atlas is small).
    total = sum(area(o) * WEIGHT.get(name, 1.0) for name, o in objs.items())
    density = math.sqrt(ATLAS_W * ATLAS_W * 0.62 / total)
    tiles = []
    for name, o in objs.items():
        side = max(64, int(math.ceil(math.sqrt(area(o) * WEIGHT.get(name, 1.0)) * density / 16) * 16))
        tiles.append((name, min(ATLAS_W, side), min(ATLAS_W, side)))
    rects, H = K.pack(tiles, ATLAS_W)
    K.log(f'atlas {ATLAS_W}x{H}, {density:.1f} px/m over {total:.0f} m2')
    for i, (name, o) in enumerate(objs.items()):
        K.unwrap_into(o, rects[name], (ATLAS_W, H))
        o.location = (40.0 * (i % 5), 40.0 * (i // 5), 0.0)
    if not GEO_ONLY:
        rgb, nrm, mask = K.bake_maps(list(objs.values()), ATLAS_W, H, ao_dist=1.2, ao_floor=0.35)
        K.save_image(rgb, os.path.join(OUT, 'bridges.webp'), True, quality=88)
        K.save_image(nrm, os.path.join(OUT, 'bridges_n.webp'), False, quality=92)
        K.save_image(mask, os.path.join(OUT, 'bridges_m.webp'), False, quality=90)
    tris = {name: K.tri_count(o) for name, o in objs.items()}
    for o in objs.values():
        o.data.attributes.remove(o.data.attributes['rest'])
    K.export_glb(list(objs.values()), os.path.join(OUT, 'bridges.glb'))
    desc = {
        'version': VERSION, 'glb': 'bridges.glb', 'albedo': 'bridges.webp', 'normal': 'bridges_n.webp', 'mask': 'bridges_m.webp',
        'modules': {name: {'len': {**B.LEN, **D.LEN, **W.LEN}[name], 'tris': tris[name]} for name in objs},
    }
    with open(os.path.join(OUT, 'bridges.json'), 'w', encoding='utf8') as f:
        json.dump(desc, f, indent=1)
    K.log('wrote bridges.json', tris)


main()
