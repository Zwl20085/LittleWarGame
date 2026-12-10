"""
Bridge materials for the 5.0 water stage 1 bake (assets-src/water/make_bridges.py). Each is one
node tree built with the building kit's Graph helper (assets-src/buildings/facadepaint.py,
imported, not edited) so the albedo, roughness and normal bakes share the same weathering, and
each carries the "mask_emit" node the kit's mask bake switches in (only its roughness channel is
used by the game).

Object space, metres, +Z up, the deck top at z = 0, X along the bridge. `water_z` is the usual
water level below the deck (road bridges about -2.9 m, rail bridges about -1.0 m): below it the
stone is dark and green with weed, just above it a lighter tide line.
"""
import os

import bpy
import facadepaint as P

HERE = os.path.dirname(os.path.abspath(__file__))
# Poly Haven CC0 sets already in the repo (read as pixel data into the bakes; only the bakes ship).
TEX = {
    'stone': os.path.join(HERE, '..', 'buildings', 'textures', 'plastered_stone_wall', 'plastered_stone_wall_{}_1k.jpg'),
    'cobble': os.path.join(HERE, '..', 'buildings', 'textures', 'cobblestone_floor_04', 'cobblestone_floor_04_{}_1k.jpg'),
    'concrete': os.path.join(HERE, '..', 'buildings', 'textures', 'concrete_wall_008', 'concrete_wall_008_{}_1k.jpg'),
}


def _img(g, key, kind, size_m, top=False):
    """Image tap of a CC0 set (`kind` diff / rough / disp) box-projected in object space, one tile
    per `size_m` metres (or planar on (x, y) for decks); returns (colour, value)."""
    path = os.path.abspath(TEX[key].format(kind))
    n = g.node('ShaderNodeTexImage')
    n.image = bpy.data.images.load(path, check_existing=True)
    n.image.colorspace_settings.name = 'sRGB' if kind == 'diff' else 'Non-Color'
    m = g.node('ShaderNodeMapping')
    m.inputs['Scale'].default_value = (1 / size_m, 1 / size_m, 1 / size_m)
    if top:
        g.link(_top_coords(g), m.inputs['Vector'])
    else:
        n.projection = 'BOX'
        n.projection_blend = 0.3
        g.link(g.pos, m.inputs['Vector'])
    g.link(m.outputs['Vector'], n.inputs['Vector'])
    bw = g.node('ShaderNodeRGBToBW')
    g.link(n.outputs['Color'], bw.inputs[0])
    return n.outputs['Color'], bw.outputs[0]


def _new(name):
    """A material graph whose pattern space is the vertex attribute `rest` (make_bridges.py writes
    each vertex's position before any wreck warp; wreck_modules.py): a bent or fallen piece keeps
    the courses, rivet rows and grain it had in place. `g.zw` stays the real height (waterline)."""
    mat, g = P._new(name)
    if g is None:
        return mat, g
    g.zw = g.z
    a = g.node('ShaderNodeAttribute')
    a.attribute_type = 'GEOMETRY'
    a.attribute_name = 'rest'
    g.pos = a.outputs['Vector']
    sep = g.node('ShaderNodeSeparateXYZ')
    g.link(g.pos, sep.inputs[0])
    g.x, g.y, g.z = sep.outputs['X'], sep.outputs['Y'], sep.outputs['Z']
    fac = g.node('ShaderNodeCombineXYZ')
    g.link(g.math('ADD', g.x, g.y, clamp=False), fac.inputs['X'])
    g.link(g.z, fac.inputs['Y'])
    g.facade = fac.outputs['Vector']
    return mat, g


def _fold(g, v, pitch, off=0.0):
    """Distance from `v` to the nearest off + k * pitch."""
    t = g.math('DIVIDE', g.math('SUBTRACT', v, off, clamp=False), pitch, clamp=False)
    f = g.math('SUBTRACT', g.math('FRACT', g.math('ADD', t, 0.5, clamp=False), clamp=False), 0.5, clamp=False)
    return g.math('MULTIPLY', g.math('ABSOLUTE', f, clamp=False), pitch, clamp=False)


def _near(g, v, values):
    """Distance from `v` to the nearest of `values`."""
    d = None
    for c in values:
        e = g.math('ABSOLUTE', g.math('SUBTRACT', v, c, clamp=False), clamp=False)
        d = e if d is None else g.math('MINIMUM', d, e, clamp=False)
    return d


def _dots(g, du, dv, r):
    """1 inside a rivet head of radius r at (du, dv) from its centre, soft edge."""
    d = g.math('SQRT', g.math('ADD', g.math('MULTIPLY', du, du, clamp=False), g.math('MULTIPLY', dv, dv, clamp=False), clamp=False), clamp=False)
    return g.ramp(d, r, r * 0.45)


def _top_coords(g, sx=1.0, sy=1.0):
    """(x, y) of the object position as a vector: pattern coordinates on horizontal surfaces."""
    c = g.node('ShaderNodeCombineXYZ')
    g.link(g.math('MULTIPLY', g.x, sx, clamp=False), c.inputs['X'])
    g.link(g.math('MULTIPLY', g.y, sy, clamp=False), c.inputs['Y'])
    return c.outputs['Vector']


def _waterline(g, col, water_z):
    """Dark, green-black stone below the water, a pale scum line just above it."""
    wob = g.math('MULTIPLY', g.noise(1.4, 3.0), 0.5, clamp=False)
    zz = g.math('ADD', getattr(g, 'zw', g.z), wob, clamp=False)
    wet = g.ramp(zz, water_z + 0.9, water_z + 0.1)
    col = g.mix(wet, col, g.mul_col(g.mix(0.5, col, (0.07, 0.09, 0.05)), 0.55))
    scum = g.math('MULTIPLY', g.ramp(zz, water_z + 1.3, water_z + 1.0), g.ramp(zz, water_z + 0.85, water_z + 1.0))
    return g.mix(g.math('MULTIPLY', scum, 0.35), col, (0.42, 0.40, 0.33))


def _streaks(g, top, amount):
    s = g.ramp(g.noise(9.0, 3.0, stretch=(14.0, 14.0, 0.5)), 0.5, 0.72)
    fade = g.ramp(g.z, top - 3.0, top)
    return g.math('MULTIPLY', g.math('MULTIPLY', s, fade), amount)


def masonry(name, water_z, base=(0.42, 0.35, 0.26), block=(0.78, 0.34), soot=0.0, drain=0.0, contrast=1.0):
    """Coursed rubble stone for spandrels, piers and abutments: warm blocks of varied tone, some
    cooler grey, deep joints, surface detail from the CC0 stone wall, lichen up high, rain streaks
    from the parapet, the waterline below."""
    mat, g = _new(name)
    if g is None:
        return mat
    k = 1 - 0.2 * contrast
    alt = (base[0] * k, base[1] * (k + 0.02), base[2] * (k + 0.06))
    c, m = g.bricks(block[0], block[1], base, alt, (0.26 * k, 0.24 * k, 0.2 * k), mortar_size=0.022, bias=0.15 * contrast)
    cool = g.ramp(g.noise(1.7, 2.0), 0.56, 0.72)
    col = g.mix(cool, c, (0.34, 0.33, 0.31))
    warm = g.ramp(g.noise(0.9, 2.0), 0.6, 0.75)
    col = g.mix(g.math('MULTIPLY', warm, 0.6), col, (0.47, 0.36, 0.24))
    _, lum = _img(g, 'stone', 'diff', 1.6)
    col = g.mul_col(col, g.ramp(lum, 0.06, 0.32, 0.7, 1.3))
    lf = g.math('MULTIPLY', g.ramp(g.noise(5.0, 6.0), 0.58, 0.7), g.ramp(g.z, -1.5, 0.5))
    col = g.mix(g.math('MULTIPLY', lf, 0.55), col, (0.22, 0.24, 0.12))
    col = g.mix(_streaks(g, 1.0, 0.35), col, g.mul_col(col, 0.68))
    if drain > 0:
        col = drains(g, col, drain, -0.3)
    if soot > 0:
        # Shell soot: broad black blooms rising from below, chipped pale stone in the hits.
        bl = g.ramp(g.noise(0.8, 4.0), 0.4, 0.62)
        col = g.mix(g.math('MULTIPLY', bl, soot), col, (0.03, 0.028, 0.025))
        chip = g.ramp(g.noise(3.5, 5.0), 0.7, 0.74)
        col = g.mix(g.math('MULTIPLY', chip, soot), col, (0.55, 0.5, 0.42))
    col = _waterline(g, col, water_z)
    _, disp = _img(g, 'stone', 'disp', 1.6)
    height = g.math('SUBTRACT', g.math('MULTIPLY', disp, 0.8, clamp=False), m, clamp=False)
    g.finish(col, g.ramp(g.noise(10.0, 3.0), 0.3, 0.7, 0.8, 0.95), height, strength=0.8, distance=0.03)
    return mat


def dressed(name, water_z, base=(0.52, 0.45, 0.35), block=(0.42, 0.62)):
    """Dressed sandstone for voussoirs, quoins, coping and caps: tighter joints, warmer and
    lighter than the rubble, soot and lichen in the hollows."""
    mat, g = _new(name)
    if g is None:
        return mat
    dark = (base[0] * 0.86, base[1] * 0.85, base[2] * 0.84)
    c, m = g.bricks(block[0], block[1], base, dark, (base[0] * 0.6, base[1] * 0.6, base[2] * 0.58), mortar_size=0.012)
    col = g.mul_col(c, g.ramp(g.noise(6.0, 5.0), 0.3, 0.7, 0.84, 1.12))
    _, lum = _img(g, 'stone', 'diff', 2.3)
    col = g.mul_col(col, g.ramp(lum, 0.06, 0.32, 0.85, 1.15))
    col = g.mix(_streaks(g, 1.4, 0.35), col, g.mul_col(col, 0.7))
    col = _waterline(g, col, water_z)
    height = g.math('SUBTRACT', g.math('MULTIPLY', g.noise(30.0, 5.0), 0.3, clamp=False), m, clamp=False)
    g.finish(col, g.ramp(g.noise(10.0, 3.0), 0.3, 0.7, 0.72, 0.88), height, strength=0.5, distance=0.02)
    return mat


def setts(name):
    """Cobbled setts on the deck (the CC0 cobblestone set, planar on the deck), a darker worn track
    in each lane and dirt along the kerbs."""
    mat, g = _new(name)
    if g is None:
        return mat
    c, _ = _img(g, 'cobble', 'diff', 2.0, top=True)
    col = g.mul_col(c, 1.15)
    lane = g.math('ABSOLUTE', g.math('SUBTRACT', g.math('ABSOLUTE', g.y, clamp=False), 1.7, clamp=False), clamp=False)
    worn = g.ramp(lane, 1.0, 0.3)
    col = g.mix(g.math('MULTIPLY', worn, 0.3), col, g.mul_col(col, 0.72))
    kerb = g.ramp(g.math('ABSOLUTE', g.y, clamp=False), 3.2, 3.7)
    col = g.mix(g.math('MULTIPLY', kerb, 0.6), col, (0.12, 0.1, 0.075))
    _, rough = _img(g, 'cobble', 'rough', 2.0, top=True)
    _, disp = _img(g, 'cobble', 'disp', 2.0, top=True)
    g.finish(col, rough, disp, strength=0.9, distance=0.03)
    return mat


def tarmac(name):
    """Tarred macadam on the steel bridge deck: dark, patched, gritty."""
    mat, g = _new(name)
    if g is None:
        return mat
    tone = g.ramp(g.noise(1.5, 4.0), 0.3, 0.7, 0.75, 1.15)
    col = g.scale_rgb((0.11, 0.105, 0.1), tone)
    patch = g.ramp(g.noise(0.6, 2.0), 0.55, 0.6)
    col = g.mix(g.math('MULTIPLY', patch, 0.6), col, (0.075, 0.072, 0.07))
    g.finish(col, g.ramp(g.noise(20.0, 3.0), 0.3, 0.7, 0.78, 0.95), g.noise(60.0, 4.0), strength=0.25, distance=0.01)
    return mat


def steel(name, base=(0.075, 0.08, 0.07)):
    """Riveted steel in old dark grey-green paint: chipped to rust on the edges, rust runs and
    blooms downward, rivet rows."""
    mat, g = _new(name)
    if g is None:
        return mat
    col = g.scale_rgb(base, g.ramp(g.noise(4.0, 4.0), 0.3, 0.7, 0.8, 1.2))
    chip = g.ramp(g.noise(12.0, 6.0), 0.6, 0.68)
    col = g.mix(chip, col, (0.16, 0.065, 0.028))
    bloom = g.ramp(g.noise(2.5, 5.0), 0.62, 0.78)
    col = g.mix(g.math('MULTIPLY', bloom, 0.7), col, (0.13, 0.06, 0.03))
    run = g.ramp(g.noise(7.0, 3.0, stretch=(10.0, 10.0, 0.4)), 0.55, 0.75)
    col = g.mix(g.math('MULTIPLY', run, 0.6), col, (0.15, 0.07, 0.035))
    riv = g.ramp(g.noise(120.0, 1.0), 0.62, 0.66)
    height = g.math('ADD', g.math('MULTIPLY', riv, 0.5, clamp=False), g.math('MULTIPLY', chip, 0.3, clamp=False), clamp=False)
    g.finish(col, g.mix(g.math('MAXIMUM', chip, bloom), 0.6, 0.9, kind='FLOAT'), height, strength=0.35, distance=0.01)
    return mat


def concrete(name, water_z, base=(0.44, 0.42, 0.38), drain=0.0):
    """Board-marked concrete (the CC0 concrete wall set for its surface), pour lines every 0.6 m,
    rust stains under the bearings, the waterline."""
    mat, g = _new(name)
    if g is None:
        return mat
    c, lum = _img(g, 'concrete', 'diff', 2.5)
    col = g.mul_col(g.scale_rgb(base, g.ramp(g.noise(2.0, 5.0), 0.3, 0.7, 0.85, 1.08)), g.ramp(lum, 0.25, 0.65, 0.8, 1.2))
    lines = g.node('ShaderNodeTexWave')
    lines.wave_type = 'BANDS'
    lines.bands_direction = 'Z'
    lines.inputs['Scale'].default_value = 1.67
    lines.inputs['Distortion'].default_value = 0.6
    g.link(g.pos, lines.inputs['Vector'])
    pour = g.ramp(lines.outputs['Fac'], 0.9, 1.0)
    col = g.mix(g.math('MULTIPLY', pour, 0.55), col, g.mul_col(col, 0.62))
    # Board marks: the formwork planks, 0.15 m boards, horizontal.
    boards = g.ramp(_fold(g, g.z, 0.15), 0.012, 0.0)
    col = g.mix(g.math('MULTIPLY', boards, 0.3), col, g.mul_col(col, 0.78))
    col = g.mix(_streaks(g, 0.0, 0.45), col, g.mul_col(col, 0.68))
    if drain > 0:
        col = drains(g, col, drain, -0.3)
    col = _waterline(g, col, water_z)
    _, rough = _img(g, 'concrete', 'rough', 2.5)
    _, disp = _img(g, 'concrete', 'disp', 2.5)
    g.finish(col, rough, g.math('ADD', disp, pour, clamp=False), strength=0.35, distance=0.012)
    return mat


def planks(name, base=(0.27, 0.22, 0.16)):
    """Deck planks laid across the bridge: weathered grey-brown, gaps, worn wheel tracks."""
    mat, g = _new(name)
    if g is None:
        return mat
    vec = _top_coords(g, 1.0, 1.0)
    c, m = g.bricks(0.26, 2.9, base, (base[0] * 0.75, base[1] * 0.75, base[2] * 0.72), (0.04, 0.035, 0.03), mortar_size=0.03, vec=vec)
    grain = g.ramp(g.noise(3.0, 6.0, stretch=(40.0, 2.0, 2.0)), 0.3, 0.7, 0.8, 1.15)
    col = g.mul_col(c, grain)
    col = g.mix(g.ramp(g.noise(1.2, 3.0), 0.45, 0.7), col, g.mul_col(col, 1.35))
    height = g.math('SUBTRACT', g.math('MULTIPLY', g.noise(30.0, 5.0, stretch=(30.0, 2.0, 2.0)), 0.4, clamp=False), m, clamp=False)
    g.finish(col, 0.92, height, strength=0.5, distance=0.02)
    return mat


def timber(name, water_z, base=(0.20, 0.15, 0.10)):
    """Creosoted piles, caps and bracing: dark brown, long grain, silted and green below water."""
    mat, g = _new(name)
    if g is None:
        return mat
    grain = g.ramp(g.noise(4.0, 6.0, stretch=(3.0, 3.0, 40.0)), 0.3, 0.7, 0.75, 1.2)
    col = g.scale_rgb(base, grain)
    col = g.mix(g.ramp(g.noise(2.0, 4.0), 0.55, 0.75), col, g.mul_col(col, 1.4))
    col = _waterline(g, col, water_z)
    g.finish(col, 0.9, g.noise(25.0, 6.0, stretch=(3.0, 3.0, 30.0)), strength=0.45, distance=0.02)
    return mat


def girder(name, rows, stiff=1.5, stiff0=0.75, base=(0.075, 0.08, 0.07), soot=0.0):
    """Riveted plate girder in old dark paint: rivet rows along the flange angles (`rows`, object
    z) and in pairs up every stiffener (every `stiff` m from `stiff0` in x), rust rings round the
    heads and rust runs below them, chipped edges, scorch blooms (`soot`)."""
    mat, g = _new(name)
    if g is None:
        return mat
    col = g.scale_rgb(base, g.ramp(g.noise(4.0, 4.0), 0.3, 0.7, 0.8, 1.2))
    chip = g.ramp(g.noise(12.0, 6.0), 0.62, 0.69)
    col = g.mix(chip, col, (0.16, 0.065, 0.028))
    pitch, r = 0.13, 0.03
    rowd = _near(g, g.z, rows)
    heads = _dots(g, _fold(g, g.x, pitch), rowd, r)
    col_d = g.math('ABSOLUTE', g.math('SUBTRACT', _fold(g, g.x, stiff, stiff0), 0.07, clamp=False), clamp=False)
    heads = g.math('MAXIMUM', heads, _dots(g, col_d, _fold(g, g.z, pitch), r))
    ring = g.math('SUBTRACT', _dots(g, _fold(g, g.x, pitch), rowd, r * 2.2), heads)
    col = g.mix(g.math('MULTIPLY', ring, 0.55), col, (0.17, 0.075, 0.035))
    # Rust runs down from the rivet rows and the bottom flange, broken up along x.
    under = g.math('MAXIMUM', g.ramp(rowd, 0.9, 0.05), g.ramp(g.z, -2.4, -1.2))
    run = g.ramp(g.noise(9.0, 3.0, stretch=(16.0, 16.0, 0.35)), 0.52, 0.72)
    col = g.mix(g.math('MULTIPLY', g.math('MULTIPLY', run, under), 0.75), col, (0.14, 0.065, 0.03))
    bloom = g.ramp(g.noise(2.5, 5.0), 0.62, 0.78)
    col = g.mix(g.math('MULTIPLY', bloom, 0.6), col, (0.13, 0.06, 0.03))
    if soot > 0:
        bl = g.ramp(g.noise(0.9, 4.0), 0.42, 0.62)
        col = g.mix(g.math('MULTIPLY', bl, soot), col, (0.02, 0.019, 0.018))
    col = _waterline(g, col, -1.0)
    height = g.math('ADD', g.math('MULTIPLY', heads, 0.9, clamp=False), g.math('MULTIPLY', chip, 0.25, clamp=False), clamp=False)
    g.finish(col, g.mix(g.math('MAXIMUM', chip, bloom), 0.62, 0.9, kind='FLOAT'), height, strength=0.6, distance=0.012)
    return mat


def drains(g, col, pitch, top):
    """Dark drain stains below the deck every `pitch` m along x, from `top` down."""
    near = g.ramp(_fold(g, g.x, pitch, pitch / 2), 0.35, 0.08)
    wob = g.ramp(g.noise(6.0, 3.0, stretch=(8.0, 8.0, 0.5)), 0.3, 0.7)
    fade = g.math('MULTIPLY', g.ramp(g.z, top - 3.5, top - 0.2), g.ramp(g.z, top + 0.1, top - 0.2))
    m = g.math('MULTIPLY', g.math('MULTIPLY', near, wob), fade)
    return g.mix(g.math('MULTIPLY', m, 0.65), col, g.mul_col(col, 0.45))
