"""
5.0 Phase 5, stage 1: the building vertical slice (town house, apartment block, factory). Run
headless from anywhere:

    blender -b -P assets-src/buildings/make_buildings.py -- <repo root>

Writes to public/assets/buildings/:
  town.glb / town.webp / town_n.webp / town_m.webp / town.json        house + block + ruin modules
  factory.glb / factory.webp / factory_n.webp / factory_m.webp / factory.json
  facade.webp / facade_n.webp / facade_m.webp / facade.json           cards for the far shells
  card_sources.json   card -> source module (then run normalise_cards.py <out> to match the
                      cards' tone to their modules; the file is not shipped)
  manifest.json
Maps: albedo x AO (sRGB), tangent normal (Blender / OpenGL convention against Blender UVs; the
glTF export flips V), mask (linear: R wall-render tint, G roughness, B paint tint).
"""
import json
import os
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import buildkit as K  # noqa: E402
import factory_modules as F  # noqa: E402
import landmark_modules as L  # noqa: E402
import prop_modules as PR  # noqa: E402
import roof_modules as RM  # noqa: E402
import ruin_modules as RU  # noqa: E402
import town_modules as T  # noqa: E402

REPO = next((a for a in sys.argv[sys.argv.index('--') + 1:] if os.path.isdir(a)), None) if '--' in sys.argv else None
REPO = REPO or os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
_ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
# `--out <dir>` bakes into a scratch directory (swapped into public/assets/buildings afterwards).
OUT = _ARGS[_ARGS.index('--out') + 1] if '--out' in _ARGS else os.path.join(REPO, 'public', 'assets', 'buildings')
# `geo`: build, unwrap and export the meshes only (no bakes) to check geometry quickly.
GEO_ONLY = 'geo' in (sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
ATLAS_W = 2048
CARD_W = 1024
MANIFEST_VERSION = 1

# Cards for the far shells: module, centre (module space), outward normal, up, half width, half
# height, atlas cell (w, h). Rays run from the card into the module along -normal.
EDGE = T.D0 / 2 + T.OH
ZE = -T.OH * T.RH0 / (T.D0 / 2)
_slope_n = Vector((0, -(T.RH0 - ZE), EDGE)).normalized()
_slope_up = Vector((0, EDGE, T.RH0 - ZE + 0.0)).normalized()
_slope_mid = Vector((0, -EDGE / 2, (ZE + T.RH0) / 2 + 0.12))
_saw_n = Vector((-F.TH, 0, F.TW)).normalized()
_saw_up = Vector((F.TW, 0, F.TH)).normalized()
WALL_N, UP = (0, -1, 0), (0, 0, 1)


def wall_card(mod, x0, x1, z0, z1, cell, y=-0.9):
    return (mod, ((x0 + x1) / 2, y, (z0 + z1) / 2), WALL_N, UP, (x1 - x0) / 2, (z1 - z0) / 2, cell)


def slope_card(mod, a, b, half_x, cell, lift=0.6):
    """Card over the front (-Y) slope from a = (y, z) up to b = (y, z)."""
    up = Vector((0, b[0] - a[0], b[1] - a[1]))
    length = up.length
    up.normalize()
    n = Vector((0, -up.z, up.y))
    mid = Vector((0, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2)) + n * lift
    return (mod, tuple(mid), tuple(n), tuple(up), half_x, length / 2, cell)


_mr = RM.mansard_rings()
_my = [-(T.D0 / 2 - r) for r, _ in _mr]


CARDS = {
    'h_ground': wall_card('bay_ground', -T.BW / 2, T.BW / 2, -0.5, T.GH, (128, 128)),
    'h_door': wall_card('bay_door', -T.BW / 2, T.BW / 2, -0.5, T.GH, (128, 128)),
    'h_upper': wall_card('bay_upper', -T.BW / 2, T.BW / 2, 0.0, T.SH, (128, 128)),
    'h_side_g': wall_card('side_ground', -T.BW / 2, T.BW / 2, -0.5, T.GH, (128, 128)),
    'h_side_u': wall_card('side_upper', -T.BW / 2, T.BW / 2, 0.0, T.SH, (128, 128)),
    'h_band': wall_card('band', -T.BW / 2, T.BW / 2, 0.0, 1.0, (128, 64)),
    'h_gable': ('roof_end', (1.0, 0.0, T.RH0 / 2), (1, 0, 0), UP, T.D0 / 2, T.RH0 / 2, (256, 128)),
    'h_roof': ('roof_seg', tuple(_slope_mid + _slope_n * 0.6), tuple(_slope_n), tuple(_slope_up), T.BW / 2,
               ((EDGE ** 2 + (T.RH0 - ZE) ** 2) ** 0.5) / 2, (128, 128)),
    'chimney': wall_card('chimney', -0.48, 0.48, -0.5, 2.65, (64, 128)),
    'b_ground': wall_card('blk_ground', -T.BBW / 2, T.BBW / 2, -0.5, T.BGH, (128, 128)),
    'b_door': wall_card('blk_door', -T.BBW / 2, T.BBW / 2, -0.5, T.BGH, (128, 128)),
    'b_upper': wall_card('blk_upper', -T.BBW / 2, T.BBW / 2, 0.0, T.BSH, (128, 128)),
    'b_cornice': wall_card('blk_cornice', -T.BBW / 2, T.BBW / 2, 0.0, T.CORNICE, (128, 64)),
    'r_wall': wall_card('ruin_full', -T.BW / 2, T.BW / 2, -0.5, 6.0, (128, 192)),
    'r_rubble': ('rubble', (0, 0, 3.9), (0, 0, 1), (0, 1, 0), 5.75, 5.75, (128, 128)),
    'm_lower': slope_card('mansard_seg', (_my[0], _mr[0][1]), (_my[1], _mr[1][1]), T.BW / 2, (128, 96)),
    'm_upper': slope_card('mansard_seg', (_my[1], _mr[1][1]), (_my[2], _mr[2][1]), T.BW / 2, (128, 96)),
    'flat': ('flat_roof', (0, 0, 2.5), (0, 0, 1), (0, 1, 0), 0.5, 0.5, (128, 128)),
    'b_parapet': wall_card('blk_parapet', -T.BBW / 2, T.BBW / 2, 0.0, RM.PARAPET, (128, 64)),
    'c_bay': wall_card('church_bay', -L.CBW / 2, L.CBW / 2, -0.5, L.CWALL, (128, 256)),
    'c_tower': wall_card('tower_base', -L.TS / 2, L.TS / 2, -0.5, L.TB, (128, 192), y=-L.TS / 2 - 0.9),
    'c_belfry': wall_card('tower_belfry', -L.TS / 2, L.TS / 2, 0.0, L.TBF, (128, 128), y=-L.TS / 2 - 0.9),
    'c_spire': wall_card('tower_spire', -L.TS / 2, L.TS / 2, 0.0, L.TSP, (64, 256), y=-L.TS / 2 - 0.9),
    'barn_bay': wall_card('barn_bay', -L.BARN_BAY / 2, L.BARN_BAY / 2, -0.5, L.BARN_WALL, (128, 128)),
    'barn_door': wall_card('barn_door', -L.BARN_BAY / 2, L.BARN_BAY / 2, -0.5, L.BARN_WALL, (128, 128)),
    'barn_gable': ('barn_end', (1.0, 0.0, T.RH0 / 2), (1, 0, 0), UP, T.D0 / 2, T.RH0 / 2, (256, 128)),
    'f_bay': wall_card('fac_bay', -F.FW / 2, F.FW / 2, -0.5, F.FH, (128, 256)),
    'f_door': wall_card('fac_door', -F.FW / 2, F.FW / 2, -0.5, F.FH, (128, 256)),
    'f_saw_glass': ('fac_saw', (F.TW + 0.9, 0, F.TH / 2), (1, 0, 0), UP, F.TD / 2, F.TH / 2, (256, 64)),
    'f_saw_roof': ('fac_saw', tuple(Vector((F.TW / 2, 0, F.TH / 2)) + _saw_n * 0.8), tuple(_saw_n), tuple(_saw_up), F.TD / 2,
                   ((F.TW ** 2 + F.TH ** 2) ** 0.5) / 2, (256, 128)),
    'f_saw_end': wall_card('fac_saw', 0.0, F.TW, 0.0, F.TH, (128, 64), y=-F.TD / 2 - 0.9),
    'f_chimney': wall_card('fac_chimney', -1.6, 1.6, -0.5, F.CHIMNEY, (64, 512), y=-2.5),
    # Level 0 shows dormers per roof segment and slope (layoutRoofs.ts dormerMask): a roof segment
    # with a block dormer standing on it, and the mansard lower slope without its dormer.
    # Lifted clear of the dormer (2.3 m above the slope): rays start on the card, and a card plane
    # cutting through the dormer saw its inside (the front baked black).
    'h_roof_d': ('roof_seg_dormer', tuple(_slope_mid + _slope_n * 2.6), tuple(_slope_n), tuple(_slope_up), T.BW / 2,
                 ((EDGE ** 2 + (T.RH0 - ZE) ** 2) ** 0.5) / 2, (128, 128)),
    'm_lower_p': slope_card('mansard_seg_plain', (_my[0], _mr[0][1]), (_my[1], _mr[1][1]), T.BW / 2, (128, 96)),
}
# Card sources that are not modules: built for the card bake only, away from the kit grid.
CARD_ONLY = {'roof_seg_dormer': (-48.0, -48.0), 'mansard_seg_plain': (-72.0, -48.0)}
# After the bake, normalise_cards.py scales each card to its source module's tone (card_sources.json).
# Variant sets left out of a card source (set 2 = closed shutters; blocks also drop the balconies).
CARD_DROP = {'blk_upper': (1, 2)}


def place(objs, upper, origin=(0, 0)):
    """Bake positions on a 16 m grid; upper modules raised clear of the ground plane's occlusion."""
    for i, (name, o) in enumerate(objs.items()):
        o.location = (origin[0] + 16 * (i % 6), origin[1] + 16 * (i // 6), 40.0 if name in upper else 0.0)


def build_kit(mods, tiles):
    objs = {k: m.build() for k, m in mods.items()}
    rects, H = K.pack(tiles, ATLAS_W)
    for k, o in objs.items():
        K.unwrap_into(o, rects[k], (ATLAS_W, H))
    return objs, H


def bake_kit(name, objs, H):
    strips = [K.strip_variants(o, f'{o.name}__strip') for o in objs.values()]
    for s in strips:
        s.hide_render = True
    rgb, nrm, mask = K.bake_maps(list(objs.values()), ATLAS_W, H, ao_strip=strips)
    for s in strips:
        bpy.data.objects.remove(s)
    K.save_image(rgb, os.path.join(OUT, f'{name}.webp'), True, quality=88)
    K.save_image(nrm, os.path.join(OUT, f'{name}_n.webp'), False, quality=92)
    K.save_image(mask, os.path.join(OUT, f'{name}_m.webp'), False, quality=90)
    return rgb, mask


def build_cards(objs):
    """One object holding every card, UVs in its atlas cell; returns (object, regions, height)."""
    rects, H = K.pack([(k, *c[6]) for k, c in CARDS.items()], CARD_W)
    bm_verts, faces, uvs, regions = [], [], [], {}
    for k, (mod, c, n, up, hu, hv, cell) in CARDS.items():
        o = objs[mod]
        n, up = Vector(n).normalized(), Vector(up).normalized()
        t = up.cross(n)
        c = Vector(c) + o.location
        x, y, w, h = rects[k]
        i = len(bm_verts)
        for su, sv in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
            bm_verts.append(c + t * su * hu + up * sv * hv)
            uvs.append(((x + (su + 1) / 2 * w) / CARD_W, (y + (sv + 1) / 2 * h) / H))
        faces.append((i, i + 1, i + 2, i + 3))
        regions[k] = [x / CARD_W, y / H, (x + w) / CARD_W, (y + h) / H]
    me = bpy.data.meshes.new('cards')
    me.from_pydata([tuple(v) for v in bm_verts], [], faces)
    uv = me.uv_layers.new(name='UVMap')
    for poly in me.polygons:
        for li in poly.loop_indices:
            uv.data[li].uv = uvs[me.loops[li].vertex_index]
    mat = bpy.data.materials.new('card')
    mat.use_nodes = True
    me.materials.append(mat)
    obj = bpy.data.objects.new('cards', me)
    bpy.context.scene.collection.objects.link(obj)
    return obj, regions, H


def card_only_sources(all_objs):
    """Sources of the dormer cards: roof_seg with a block dormer placed as layoutRoofs.ts places it on
    the +z (Blender -y) slope of a nominal roof, and mansard_seg without its dormer (variant set 1)."""
    out = {}
    roof = K.strip_variants(all_objs['roof_seg'], 'roof_seg_dormer', drop=())
    roof.location = (*CARD_ONLY['roof_seg_dormer'], 0.0)
    slope = T.RH0 / (T.D0 / 2)
    dorm = K.strip_variants(all_objs['dormer'], 'roof_seg_dormer__dormer', drop=())
    dorm.location = (roof.location.x, roof.location.y - (T.D0 / 2 - 0.9), slope * 0.9 + 0.12)
    dorm.scale = (1.0, T.DORMER_SLOPE / slope, 1.0)
    plain = K.strip_variants(all_objs['mansard_seg'], 'mansard_seg_plain', drop=(1, 2))
    plain.location = (*CARD_ONLY['mansard_seg_plain'], 0.0)
    out['roof_seg_dormer'], out['roof_seg_dormer__dormer'], out['mansard_seg_plain'] = roof, dorm, plain
    return out


def write_card_sources(path):
    """Card -> source module, outward normal (Blender axes) and the variant sets left out: the input
    of normalise_cards.py, which scales each card to its module's tone after the bake."""
    out = {}
    for k, (mod, c, n, up, hu, hv, cell) in CARDS.items():
        src = 'roof_seg' if mod == 'roof_seg_dormer' else 'mansard_seg' if mod == 'mansard_seg_plain' else mod
        drop = [1, 2] if mod == 'mansard_seg_plain' else list(CARD_DROP.get(src, (2,)))
        out[k] = {'module': src, 'normal': [round(float(v), 5) for v in Vector(n).normalized()], 'drop': drop,
                  'sameAs': 'h_roof' if mod == 'roof_seg_dormer' else None}
    with open(path, 'w', encoding='utf8') as f:
        json.dump(out, f, indent=1)


def bake_cards(all_objs):
    extra = card_only_sources(all_objs)
    cards, regions, H = build_cards({**all_objs, **extra})
    sources = []
    for name, o in all_objs.items():
        s = K.strip_variants(o, f'{name}__card', drop=CARD_DROP.get(name, (2,)))
        sources.append(s)
        o.hide_render = True
    sources += list(extra.values())
    rgb, nrm, mask = K.bake_maps([cards], CARD_W, H, s2a=(sources, 4.0), active=cards, ao_dist=1.5)
    for s in sources:
        bpy.data.objects.remove(s)
    for o in all_objs.values():
        o.hide_render = False
    bpy.data.objects.remove(cards)
    K.save_image(rgb, os.path.join(OUT, 'facade.webp'), True, quality=90)
    K.save_image(nrm, os.path.join(OUT, 'facade_n.webp'), False, quality=92)
    K.save_image(mask, os.path.join(OUT, 'facade_m.webp'), False, quality=92)
    return regions, (CARD_W, H)


def describe(name, objs, dims):
    desc = {
        'kind': 'kit', 'id': name, 'glb': f'{name}.glb', 'albedo': f'{name}.webp', 'normal': f'{name}_n.webp', 'mask': f'{name}_m.webp',
        'modules': {k: {'triangles': K.tri_count(o)} for k, o in objs.items()}, 'dims': dims,
    }
    with open(os.path.join(OUT, f'{name}.json'), 'w', encoding='utf8') as f:
        json.dump(desc, f, indent=1)
    K.log('wrote', f'{name}.json')


def main():
    os.makedirs(OUT, exist_ok=True)
    if 'cardspec' in _ARGS:
        write_card_sources(os.path.join(OUT, 'card_sources.json'))
        return
    K.reset_scene()
    tm = T.materials()
    town, town_tiles = T.build_all(tm)
    landmark, land_tiles = L.build_all(tm)
    factory, fac_tiles = F.build_all(F.materials())
    props, prop_tiles = PR.build_all(tm)
    kits = [('town', town, town_tiles, T.UPPER | RM.UPPER | RU.UPPER, (0, 0), {**T.DIMS, **RM.DIMS, **RU.DIMS}),
            ('landmark', landmark, land_tiles, L.UPPER, (0, 240), L.DIMS),
            ('factory', factory, fac_tiles, F.UPPER, (0, 320), F.DIMS),
            ('props', props, prop_tiles, PR.UPPER, (0, 400), PR.DIMS)]
    built = {}
    for name, mods, tiles, upper, origin, dims in kits:
        objs, h = build_kit(mods, tiles)
        place(objs, upper, origin=origin)
        built[name] = (objs, h, dims)
    bpy.ops.mesh.primitive_plane_add(size=800, location=(40, 160, 0.0))
    ground = bpy.context.active_object
    if GEO_ONLY:
        bpy.data.objects.remove(ground)
        for name, (objs, _, _) in built.items():
            K.export_glb(list(objs.values()), os.path.join(OUT, f'{name}.glb'))
        return
    if 'cardsonly' in _ARGS:
        # Facade cards only (the kits as shipped stay): cards, facade.json, card_sources.json.
        bpy.data.objects.remove(ground)
        regions, size = bake_cards({k: o for objs, _, _ in built.values() for k, o in objs.items()})
        write_card_sources(os.path.join(OUT, 'card_sources.json'))
        with open(os.path.join(OUT, 'facade.json'), 'w', encoding='utf8') as f:
            json.dump({'kind': 'cards', 'id': 'facade', 'albedo': 'facade.webp', 'normal': 'facade_n.webp', 'mask': 'facade_m.webp',
                       'size': list(size), 'cards': regions}, f, indent=1)
        return
    for name, (objs, h, _) in built.items():
        bake_kit(name, objs, h)
    bpy.data.objects.remove(ground)
    regions, size = bake_cards({k: o for objs, _, _ in built.values() for k, o in objs.items()})
    write_card_sources(os.path.join(OUT, 'card_sources.json'))
    with open(os.path.join(OUT, 'facade.json'), 'w', encoding='utf8') as f:
        json.dump({'kind': 'cards', 'id': 'facade', 'albedo': 'facade.webp', 'normal': 'facade_n.webp', 'mask': 'facade_m.webp',
                   'size': list(size), 'cards': regions}, f, indent=1)
    for name, (objs, _, dims) in built.items():
        describe(name, objs, dims)
        K.export_glb(list(objs.values()), os.path.join(OUT, f'{name}.glb'))
    with open(os.path.join(OUT, 'manifest.json'), 'w', encoding='utf8') as f:
        json.dump({'version': MANIFEST_VERSION, 'assets': ['facade', 'town', 'landmark', 'factory', 'props']}, f, indent=1)
    K.log('done')


main()
