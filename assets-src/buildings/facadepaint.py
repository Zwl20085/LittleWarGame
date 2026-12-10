"""
Building materials for the 5.0 building bakes (Phase 5, stage 1). Every material is one node tree
that drives base colour, roughness and a bump normal, so the albedo, roughness and normal bakes
come from the same weathering; each also carries an unconnected "mask" emission node that the
mask bake switches in: R = wall-render tint weight, B = paint tint weight (shutters, doors).

Coordinates are object space (modules are baked away from the origin), metres, +Z up, the
facade in the XZ plane facing -Y. Tintable surfaces are baked in a neutral tone; the game
multiplies them by a per-building palette colour (src/render/buildings/look.ts).

Graph is a copy of assets-src/units/tankpaint.py Graph (object-space position instead of world
position); listed in the stage-1 report as a later merge.
"""
import bpy

import photos as P

# Neutral bake tones (linear). The game's palettes are expressed relative to these.
RENDER_BASE = (0.50, 0.47, 0.42)
PAINT_BASE = (0.42, 0.42, 0.40)
TILE_BASE = (0.36, 0.33, 0.31)
BRICK = (0.30, 0.13, 0.075)
MORTAR = (0.42, 0.40, 0.36)
SOOT = (0.018, 0.016, 0.015)
DAMP = (0.20, 0.20, 0.16)
MOSS = (0.10, 0.13, 0.045)


class Graph:
    """Small helper over a material node tree (object-space coordinates)."""

    def __init__(self, mat):
        mat.use_nodes = True
        self.nt = mat.node_tree
        for n in list(self.nt.nodes):
            if n.type != 'OUTPUT_MATERIAL':
                self.nt.nodes.remove(n)
        self.out = next(n for n in self.nt.nodes if n.type == 'OUTPUT_MATERIAL')
        self.bsdf = self.node('ShaderNodeBsdfPrincipled')
        self.link(self.bsdf.outputs[0], self.out.inputs[0])
        tc = self.node('ShaderNodeTexCoord')
        self.pos = tc.outputs['Object']
        geo = self.node('ShaderNodeNewGeometry')
        self.normal = geo.outputs['Normal']
        self.point = geo.outputs['Pointiness']
        sep = self.node('ShaderNodeSeparateXYZ')
        self.link(self.pos, sep.inputs[0])
        self.x, self.y, self.z = sep.outputs['X'], sep.outputs['Y'], sep.outputs['Z']
        sn = self.node('ShaderNodeSeparateXYZ')
        self.link(self.normal, sn.inputs[0])
        self.nz = sn.outputs['Z']
        # Facade plane coordinates: along the wall (x + y covers walls along X and along Y) and up.
        fac = self.node('ShaderNodeCombineXYZ')
        self.link(self.math('ADD', self.x, self.y, clamp=False), fac.inputs['X'])
        self.link(self.z, fac.inputs['Y'])
        self.facade = fac.outputs['Vector']

    def node(self, kind, **inputs):
        n = self.nt.nodes.new(kind)
        for k, v in inputs.items():
            n.inputs[k].default_value = v
        return n

    def link(self, a, b):
        self.nt.links.new(a, b)

    def noise(self, scale, detail=4.0, stretch=None, vec=None):
        n = self.node('ShaderNodeTexNoise')
        n.inputs['Scale'].default_value = scale
        n.inputs['Detail'].default_value = detail
        if stretch or vec is not None:
            m = self.node('ShaderNodeMapping')
            if stretch:
                m.inputs['Scale'].default_value = stretch
            self.link(vec if vec is not None else self.pos, m.inputs['Vector'])
            self.link(m.outputs['Vector'], n.inputs['Vector'])
        else:
            self.link(self.pos, n.inputs['Vector'])
        return n.outputs['Fac']

    def ramp(self, value, lo, hi, to_lo=0.0, to_hi=1.0):
        r = self.node('ShaderNodeMapRange')
        r.inputs['From Min'].default_value = lo
        r.inputs['From Max'].default_value = hi
        r.inputs['To Min'].default_value = to_lo
        r.inputs['To Max'].default_value = to_hi
        self.link(value, r.inputs['Value'])
        return r.outputs['Result']

    def math(self, op, a, b=None, clamp=True):
        m = self.node('ShaderNodeMath')
        m.operation = op
        m.use_clamp = clamp
        for i, v in enumerate((a, b)):
            if v is None:
                continue
            if isinstance(v, (int, float)):
                m.inputs[i].default_value = v
            else:
                self.link(v, m.inputs[i])
        return m.outputs[0]

    def mix(self, fac, a, b, kind='RGBA'):
        m = self.node('ShaderNodeMix')
        m.data_type = kind
        slot = {'RGBA': (6, 7, 2), 'FLOAT': (2, 3, 0)}[kind]
        for i, v in ((0, fac), (slot[0], a), (slot[1], b)):
            if isinstance(v, (int, float)):
                m.inputs[i].default_value = v
            elif isinstance(v, tuple):
                m.inputs[i].default_value = (*v, 1) if kind == 'RGBA' else v
            else:
                self.link(v, m.inputs[i])
        return m.outputs[slot[2]]

    def scale_rgb(self, rgb, fac):
        c = self.node('ShaderNodeCombineColor')
        for i in range(3):
            self.link(self.math('MULTIPLY', fac, rgb[i], clamp=False), c.inputs[i])
        return c.outputs['Color']

    def mul_col(self, col, fac):
        m = self.node('ShaderNodeMix')
        m.data_type = 'RGBA'
        m.blend_type = 'MULTIPLY'
        m.inputs[0].default_value = 1.0
        self.link(col, m.inputs[6])
        if isinstance(fac, (int, float)):
            m.inputs[7].default_value = (fac, fac, fac, 1)
        else:
            c = self.node('ShaderNodeCombineColor')
            for i in range(3):
                self.link(fac, c.inputs[i])
            self.link(c.outputs['Color'], m.inputs[7])
        return m.outputs[2]

    def bricks(self, w, h, c1, c2, mortar, mortar_size=0.008, bias=0.0, vec=None):
        b = self.node('ShaderNodeTexBrick')
        b.offset = 0.5
        b.inputs['Scale'].default_value = 1.0
        b.inputs['Brick Width'].default_value = w
        b.inputs['Row Height'].default_value = h
        b.inputs['Mortar Size'].default_value = mortar_size
        b.inputs['Mortar Smooth'].default_value = 0.2
        b.inputs['Bias'].default_value = bias
        b.inputs['Color1'].default_value = (*c1, 1)
        b.inputs['Color2'].default_value = (*c2, 1)
        b.inputs['Mortar'].default_value = (*mortar, 1)
        self.link(vec if vec is not None else self.facade, b.inputs['Vector'])
        return b.outputs['Color'], b.outputs['Fac']

    def finish(self, col, rough, height=None, strength=0.3, distance=0.01, tint=0.0, paint=0.0):
        """Connect colour / roughness / bump and build the mask emission (R tint, B paint)."""
        self.link(col, self.bsdf.inputs['Base Color']) if not isinstance(col, tuple) else None
        if isinstance(col, tuple):
            self.bsdf.inputs['Base Color'].default_value = (*col, 1)
        if isinstance(rough, (int, float)):
            self.bsdf.inputs['Roughness'].default_value = rough
        else:
            self.link(rough, self.bsdf.inputs['Roughness'])
        self.bsdf.inputs['Metallic'].default_value = 0.0
        if height is not None:
            bump = self.node('ShaderNodeBump', Strength=strength, Distance=distance)
            self.link(height, bump.inputs['Height'])
            self.link(bump.outputs['Normal'], self.bsdf.inputs['Normal'])
        comb = self.node('ShaderNodeCombineColor')
        for i, v in ((0, tint), (2, paint)):
            if isinstance(v, (int, float)):
                comb.inputs[i].default_value = v
            else:
                self.link(v, comb.inputs[i])
        emit = self.node('ShaderNodeEmission')
        emit.name = 'mask_emit'
        self.link(comb.outputs['Color'], emit.inputs['Color'])


def _new(name):
    mat = bpy.data.materials.get(name)
    if mat:
        return mat, None
    mat = bpy.data.materials.new(name)
    return mat, Graph(mat)


def _streaks(g, top, amount):
    """Rain streaks running down from `top` (object z): long vertical noise."""
    s = g.ramp(g.noise(9.0, 3.0, stretch=(14.0, 14.0, 0.5)), 0.5, 0.72)
    fade = g.ramp(g.z, top - 2.2, top)
    return g.math('MULTIPLY', g.math('MULTIPLY', s, fade), amount)


def render(name, sills=(), damp=1.0, patch=0.0, top=3.0, scorch=None, soot_top=0.0, tinted=True, base=RENDER_BASE):
    """Lime render over brick: mottled, patchy (brick showing through), damp at the base, rain
    streaks from the top, dirt stains below window sills (`sills`: (x0, x1, z) runs), optional
    shell scorch (`scorch`: (x, z, r)). Tint mask = render, not the brick showing through
    (none when not `tinted`: render on roof modules, whose R channel tints the tiles)."""
    mat, g = _new(name)
    if g is None:
        return mat
    photo = P.available('grey_plaster_02') and P.available('red_brick_03')
    if photo:
        # Weathered plaster photo as a luminance pattern on the neutral tone (tinted in game),
        # brick photo where the render has fallen off.
        tone = g.ramp(P.luminance(g, P.node(g, 'grey_plaster_02', 'diff', 2.4)), 0.08, 0.42, 0.72, 1.14)
        brick_c = P.node(g, 'red_brick_03', 'diff', 1.3)
        brick_m = g.math('SUBTRACT', 1.0, g.ramp(P.height(g, 'red_brick_03', 1.3), 0.25, 0.6))
    else:
        tone = g.ramp(g.noise(2.2, 6.0), 0.3, 0.7, 0.88, 1.08)
        brick_c, brick_m = g.bricks(0.24, 0.075, BRICK, (BRICK[0] * 0.8, BRICK[1] * 0.85, BRICK[2] * 0.9), MORTAR)
    col = g.scale_rgb(base, tone)
    rough = g.ramp(g.noise(12.0, 3.0), 0.3, 0.7, 0.82, 0.95)
    # Render fallen off: a few large patches, more of them low on the wall; `patch`
    # (0..1) lowers the threshold, so damaged walls lose far more than intact ones.
    t0 = 0.79 - 0.2 * patch
    pf = g.ramp(g.math('ADD', g.noise(0.8, 5.0), g.math('MULTIPLY', g.noise(3.5, 4.0), 0.06, clamp=False), clamp=False), t0, t0 + 0.04)
    low = g.ramp(g.z, 2.6, 0.5)
    pf = g.math('MULTIPLY', pf, g.math('ADD', 0.55, g.math('MULTIPLY', low, 0.45, clamp=False), clamp=False) if patch > 0 else 0.0)
    col = g.mix(pf, col, brick_c)
    # Damp: darker, greenish, up to ~0.9 m with a ragged edge.
    edge = g.math('ADD', g.z, g.math('MULTIPLY', g.noise(5.0, 5.0), 0.5, clamp=False), clamp=False)
    df = g.math('MULTIPLY', g.ramp(edge, 1.15, 0.55), 0.75 * damp)
    col = g.mix(df, col, g.mul_col(col, 0.55))
    col = g.mix(g.math('MULTIPLY', df, 0.35), col, DAMP)
    col = g.mix(_streaks(g, top, 0.35), col, g.mul_col(col, 0.7))
    dirt = None
    for (x0, x1, zs) in sills:
        inx = g.math('MULTIPLY', g.ramp(g.x, x0 - 0.05, x0 + 0.08), g.ramp(g.x, x1 + 0.05, x1 - 0.08))
        below = g.math('MULTIPLY', g.ramp(g.z, zs - 1.3, zs - 0.02), g.ramp(g.z, zs + 0.02, zs - 0.03))
        streak = g.ramp(g.noise(16.0, 2.0, stretch=(20.0, 20.0, 0.6)), 0.35, 0.7, 0.35, 1.0)
        f = g.math('MULTIPLY', g.math('MULTIPLY', inx, below), streak)
        dirt = f if dirt is None else g.math('MAXIMUM', dirt, f)
    if dirt is not None:
        col = g.mix(g.math('MULTIPLY', dirt, 0.65), col, g.mul_col(col, 0.45))
    if soot_top > 0:
        col = g.mix(g.math('MULTIPLY', g.ramp(g.z, top - 1.2, top), soot_top), col, SOOT)
    tint = g.math('SUBTRACT', 1.0, pf)
    # Scorch: one (x, z, r) or a list; smoke climbs, so each bloom is stretched upward.
    for sx, sz, r in ([scorch] if scorch and isinstance(scorch[0], (int, float)) else (scorch or [])):
        dx = g.math('SUBTRACT', g.x, sx, clamp=False)
        dz = g.math('MULTIPLY', g.math('SUBTRACT', g.z, sz, clamp=False), 0.55, clamp=False)
        d = g.math('SQRT', g.math('ADD', g.math('MULTIPLY', dx, dx, clamp=False), g.math('MULTIPLY', dz, dz, clamp=False), clamp=False))
        wob = g.math('MULTIPLY', g.noise(4.0, 6.0, stretch=(1.0, 1.0, 0.4)), 0.9 * r, clamp=False)
        sc = g.ramp(g.math('SUBTRACT', d, wob, clamp=False), r * 0.6, r * 0.05)
        col = g.mix(g.math('MULTIPLY', sc, 0.92), col, SOOT)
        tint = g.math('MULTIPLY', tint, g.math('SUBTRACT', 1.0, sc))
    fine = P.height(g, 'grey_plaster_02', 2.4) if photo else g.math('MULTIPLY', g.noise(45.0, 4.0), 0.6, clamp=False)
    height = g.math('ADD', fine, g.math('MULTIPLY', pf, g.math('MULTIPLY', brick_m, -0.8, clamp=False), clamp=False), clamp=False)
    g.finish(col, rough, height, strength=0.35, distance=0.006, tint=tint if tinted else 0.0)
    return mat


def brick(name, soot=None, base=BRICK, scale=1.0, damp=0.6, header=False, photo_slug=None):
    """Face brick in stretcher bond, per-brick colour variation, dark joints, optional soot band
    (`soot`: (z0, z1) blackening upward) and damp at the base. Untinted."""
    mat, g = _new(name)
    if g is None:
        return mat
    dark = (base[0] * 0.72, base[1] * 0.75, base[2] * 0.8)
    slug = photo_slug or 'red_brick_03'
    if P.available(slug):
        # Photo brick, shifted toward `base` (engineering brick, fired variants) by channel ratio.
        c = P.node(g, slug, 'diff', 1.25 * scale)
        ratio = g.node('ShaderNodeMix')
        ratio.data_type = 'RGBA'
        ratio.blend_type = 'MULTIPLY'
        ratio.inputs[0].default_value = 1.0
        g.link(c, ratio.inputs[6])
        ratio.inputs[7].default_value = (base[0] / BRICK[0], base[1] / BRICK[1], base[2] / BRICK[2], 1) if photo_slug is None else (1, 1, 1, 1)
        c = ratio.outputs[2]
        m = g.math('SUBTRACT', 1.0, g.ramp(P.height(g, slug, 1.25 * scale), 0.25, 0.6))
    else:
        c, m = g.bricks(0.235 * scale, (0.11 if header else 0.075) * scale, base, dark, MORTAR, mortar_size=0.011 * scale, bias=0.0)
    var = g.ramp(g.noise(3.0, 2.0), 0.3, 0.7, 0.88, 1.1)
    col = g.mul_col(c, var)
    col = g.mix(_streaks(g, 10.0, 0.25), col, g.mul_col(col, 0.75))
    edge = g.math('ADD', g.z, g.math('MULTIPLY', g.noise(5.0, 5.0), 0.4, clamp=False), clamp=False)
    col = g.mix(g.math('MULTIPLY', g.ramp(edge, 0.9, 0.4), damp), col, g.mul_col(col, 0.6))
    if soot:
        z0, z1 = soot
        sf = g.math('MULTIPLY', g.ramp(g.z, z0, z1), g.ramp(g.noise(3.0, 5.0), 0.2, 0.6, 0.6, 1.0))
        col = g.mix(sf, col, SOOT)
    rough = g.math('ADD', 0.84, g.math('MULTIPLY', m, 0.1, clamp=False))
    height = g.math('SUBTRACT', g.math('MULTIPLY', g.noise(60.0, 3.0), 0.3, clamp=False), m, clamp=False)
    g.finish(col, rough, height, strength=0.45, distance=0.012)
    return mat


def stone(name, block=(0.62, 0.31), base=(0.40, 0.38, 0.33), channel=0.012, lichen=0.4):
    """Dressed stone (plinths, sills, quoins, rusticated ground floors): large blocks, lichen and
    damp. Untinted."""
    mat, g = _new(name)
    if g is None:
        return mat
    dark = (base[0] * 0.86, base[1] * 0.86, base[2] * 0.85)
    c, m = g.bricks(block[0], block[1], base, dark, (base[0] * 0.6, base[1] * 0.6, base[2] * 0.58), mortar_size=channel)
    col = g.mul_col(c, g.ramp(g.noise(8.0, 5.0), 0.3, 0.7, 0.85, 1.1))
    lf = g.math('MULTIPLY', g.ramp(g.noise(6.0, 6.0), 0.6, 0.72), lichen)
    col = g.mix(lf, col, (0.24, 0.25, 0.17))
    edge = g.math('ADD', g.z, g.math('MULTIPLY', g.noise(5.0, 5.0), 0.4, clamp=False), clamp=False)
    col = g.mix(g.math('MULTIPLY', g.ramp(edge, 0.7, 0.2), 0.6), col, g.mul_col(col, 0.55))
    col = g.mix(_streaks(g, 4.0, 0.3), col, g.mul_col(col, 0.72))
    height = g.math('SUBTRACT', g.math('MULTIPLY', g.noise(25.0, 6.0), 0.5, clamp=False), m, clamp=False)
    g.finish(col, g.ramp(g.noise(10.0, 3.0), 0.3, 0.7, 0.78, 0.92), height, strength=0.5, distance=0.015)
    return mat


def tiles(name, moss=1.0, slate=False):
    """Roof covering in a neutral tone (tinted per building): courses of clay tiles or slates with
    per-tile variation, moss and lichen (untinted), dirt toward the eaves (object z low)."""
    mat, g = _new(name)
    if g is None:
        return mat
    w, h = (0.30, 0.16) if slate else (0.24, 0.2)
    # Courses run along X (the ridge) and step up the slope with z: (x, z), not the facade's x + y.
    xz = g.node('ShaderNodeCombineXYZ')
    g.link(g.x, xz.inputs['X'])
    g.link(g.z, xz.inputs['Y'])
    slug = 'grey_roof_tiles_02' if slate else 'ceramic_roof_01'
    photo = P.available(slug)
    if photo:
        pc = P.node(g, slug, 'diff', 1.4 if not slate else 1.6)
        col = g.scale_rgb(TILE_BASE, g.ramp(P.luminance(g, pc), 0.02, 0.3, 0.55, 1.3))
        sep = g.node('ShaderNodeSeparateColor')
        g.link(pc, sep.inputs[0])
        green = g.ramp(g.math('SUBTRACT', sep.outputs[1], sep.outputs[0], clamp=False), 0.0, 0.03)
        m = g.math('SUBTRACT', 1.0, P.height(g, slug, 1.4 if not slate else 1.6))
        row = P.height(g, slug, 1.4 if not slate else 1.6)
    else:
        c, m = g.bricks(w, h * 0.66, TILE_BASE, (TILE_BASE[0] * 0.78, TILE_BASE[1] * 0.8, TILE_BASE[2] * 0.82), (0.05, 0.05, 0.05), mortar_size=0.012, vec=xz.outputs['Vector'])
        col = g.mul_col(c, g.ramp(g.noise(7.0, 4.0), 0.25, 0.75, 0.8, 1.15))
        # Course shadow: each row's lower edge overlaps the next (saw profile up the slope).
        row = g.math('FRACT', g.math('DIVIDE', g.z, h * 0.66, clamp=False), clamp=False)
        col = g.mul_col(col, g.ramp(row, 0.0, 0.35, 0.62, 1.0))
    # Moss and lichen: small cushions along the courses and near the eaves, not big blotches.
    low = g.ramp(g.z, 1.6, 0.0, 0.35, 1.0)
    mf = g.math('MULTIPLY', g.math('MULTIPLY', g.ramp(g.noise(7.0, 6.0), 0.62, 0.7), low), moss)
    mf = g.math('MAXIMUM', mf, g.math('MULTIPLY', g.math('MULTIPLY', g.ramp(g.noise(45.0, 2.0), 0.66, 0.72), 0.55), moss))
    if photo:
        mf = g.math('MAXIMUM', g.math('MULTIPLY', mf, 0.6), g.math('MULTIPLY', green, moss))
        col = g.mix(mf, col, pc)
    else:
        col = g.mix(mf, col, MOSS)
    col = g.mix(g.math('MULTIPLY', g.ramp(g.z, 1.0, 0.0), 0.45), col, g.mul_col(col, 0.55))
    height = g.math('ADD', g.math('MULTIPLY', row, 0.9, clamp=False), g.math('MULTIPLY', m, -0.6, clamp=False), clamp=False)
    g.finish(col, g.ramp(mf, 0.0, 1.0, 0.72, 0.95), height, strength=0.55, distance=0.02, tint=g.math('SUBTRACT', 1.0, mf))
    return mat


def paint(name, tinted=True, base=PAINT_BASE, slats=0.0, planks=0.0, peel=0.5):
    """Painted timber (shutters, doors, shop fronts): neutral paint tinted per building, peeling
    to grey wood on edges and patches; `slats` louvres or `planks` boards in the bump."""
    mat, g = _new(name)
    if g is None:
        return mat
    col = g.scale_rgb(base, g.ramp(g.noise(6.0, 4.0), 0.3, 0.7, 0.88, 1.06))
    pf = g.math('MAXIMUM', g.ramp(g.noise(9.0, 6.0), 0.68, 0.74), g.ramp(g.point, 0.53, 0.6))
    pf = g.math('MULTIPLY', pf, peel)
    col = g.mix(pf, col, (0.16, 0.14, 0.11))
    col = g.mix(g.math('MULTIPLY', g.ramp(g.z, 0.5, 0.0), 0.4), col, g.mul_col(col, 0.6))
    height = g.math('MULTIPLY', g.noise(50.0, 3.0), 0.2, clamp=False)
    if slats > 0:
        sl = g.math('FRACT', g.math('DIVIDE', g.z, slats, clamp=False), clamp=False)
        height = g.math('ADD', height, sl, clamp=False)
    if planks > 0:
        pk = g.math('FRACT', g.math('DIVIDE', g.math('ADD', g.x, g.y, clamp=False), planks, clamp=False), clamp=False)
        height = g.math('ADD', height, g.ramp(pk, 0.0, 0.06), clamp=False)
    g.finish(col, g.mix(pf, 0.55, 0.9, 'FLOAT'), height, strength=0.4, distance=0.01, paint=g.math('SUBTRACT', 1.0, pf) if tinted else 0.0)
    return mat


def glass(name, dirt=0.4, panes=None):
    """Window glass: near-black, smooth (the game reads roughness < 0.2 as glass), dirt film.
    `panes` (w, h) adds a glazing-bar grid (industrial steel windows) with some whitewashed panes."""
    mat, g = _new(name)
    if g is None:
        return mat
    col = g.scale_rgb((0.025, 0.03, 0.034), g.ramp(g.noise(8.0, 3.0), 0.3, 0.7, 0.8, 1.3))
    rough = g.ramp(g.noise(14.0, 3.0), 0.4, 0.8, 0.06, 0.06 + 0.1 * dirt)
    height = None
    if panes:
        c, m = g.bricks(panes[0], panes[1], (0.03, 0.035, 0.04), (0.16, 0.17, 0.16), (0.03, 0.03, 0.028), mortar_size=0.035, bias=-0.6)
        col = c
        rough = g.mix(m, rough, 0.6, 'FLOAT')
        height = g.math('MULTIPLY', m, -1.0, clamp=False)
    g.finish(col, rough, height, strength=0.6, distance=0.02)
    return mat


def flat(name, rgb, rough=0.8, noise=0.1, bump=0.0):
    """Plain surface with mild variation (interiors, iron, zinc, frames)."""
    mat, g = _new(name)
    if g is None:
        return mat
    v = g.ramp(g.noise(9.0, 3.0), 0.3, 0.7, 1.0 - noise, 1.0 + noise)
    height = g.noise(40.0, 4.0) if bump > 0 else None
    g.finish(g.scale_rgb(rgb, v), rough, height, strength=bump, distance=0.01)
    return mat


def char(name, ember=0.0):
    """Charred timber / scorched debris: black with ash-grey blooms, cracked."""
    mat, g = _new(name)
    if g is None:
        return mat
    n = g.noise(4.0, 8.0)
    col = g.mix(g.ramp(g.noise(7.0, 4.0), 0.6, 0.75), SOOT, (0.17, 0.16, 0.15))
    col = g.mix(g.math('MULTIPLY', g.ramp(n, 0.6, 0.7), 0.6), col, (0.12, 0.07, 0.04))
    vor = g.node('ShaderNodeTexVoronoi')
    vor.feature = 'DISTANCE_TO_EDGE'
    vor.inputs['Scale'].default_value = 18.0
    g.link(g.pos, vor.inputs['Vector'])
    height = g.ramp(vor.outputs['Distance'], 0.0, 0.05)
    g.finish(col, 0.95, height, strength=0.6, distance=0.01)
    return mat


def rubble(name):
    """Rubble: broken brick, plaster lumps, tile shards and dust in a noisy mix."""
    mat, g = _new(name)
    if g is None:
        return mat
    vor = g.node('ShaderNodeTexVoronoi')
    vor.inputs['Scale'].default_value = 9.0
    g.link(g.pos, vor.inputs['Vector'])
    cell = vor.outputs['Color']
    sep = g.node('ShaderNodeSeparateColor')
    g.link(cell, sep.inputs[0])
    k = sep.outputs[0]
    if P.available('concrete_debris') and P.available('red_brick_plaster_patch_02'):
        # Debris photo for the fines, broken-brick photo for the lumps the cells pick.
        col = g.mix(g.ramp(k, 0.3, 0.32), P.node(g, 'concrete_debris', 'diff', 1.8), P.node(g, 'red_brick_plaster_patch_02', 'diff', 0.9))
    else:
        col = g.mix(g.ramp(k, 0.3, 0.32), (0.2, 0.185, 0.165), BRICK)
    col = g.mix(g.ramp(k, 0.62, 0.64), col, (0.32, 0.3, 0.27))
    col = g.mix(g.ramp(k, 0.85, 0.87), col, (0.12, 0.08, 0.055))
    dust = g.math('MULTIPLY', g.ramp(g.nz, 0.4, 0.95), g.ramp(g.noise(3.0, 5.0), 0.3, 0.7, 0.15, 0.5))
    col = g.mix(dust, col, (0.26, 0.24, 0.21))
    col = g.mix(g.math('MULTIPLY', g.ramp(g.noise(2.0, 4.0), 0.62, 0.7), 0.8), col, SOOT)
    vor2 = g.node('ShaderNodeTexVoronoi')
    vor2.feature = 'DISTANCE_TO_EDGE'
    vor2.inputs['Scale'].default_value = 9.0
    g.link(g.pos, vor2.inputs['Vector'])
    height = g.math('ADD', g.ramp(vor2.outputs['Distance'], 0.0, 0.08), g.math('MULTIPLY', g.noise(30.0, 5.0), 0.4, clamp=False), clamp=False)
    g.finish(col, 0.93, height, strength=0.8, distance=0.03)
    return mat


def sheet(name):
    """Corrugated roof sheeting (factory sheds): grey with rust runs, corrugations in the bump."""
    mat, g = _new(name)
    if g is None:
        return mat
    wave = g.node('ShaderNodeTexWave')
    wave.bands_direction = 'Y'
    # Blender's band texture runs at 20 x scale rad per unit: scale 4 = 7.9 cm corrugations.
    wave.inputs['Scale'].default_value = 4.0
    g.link(g.pos, wave.inputs['Vector'])
    tone = g.ramp(P.luminance(g, P.node(g, 'corrugated_iron', 'diff', 1.6)), 0.15, 0.6, 0.7, 1.15) if P.available('corrugated_iron') else g.ramp(g.noise(5.0, 4.0), 0.3, 0.7, 0.85, 1.12)
    col = g.scale_rgb((0.33, 0.33, 0.31), tone)
    rust = g.math('MULTIPLY', g.ramp(g.noise(6.0, 6.0, stretch=(6.0, 1.0, 1.0)), 0.6, 0.74), 0.7)
    col = g.mix(rust, col, (0.2, 0.1, 0.05))
    col = g.mix(g.math('MULTIPLY', g.ramp(g.noise(3.0, 5.0), 0.66, 0.74), 0.4), col, (0.08, 0.075, 0.07))
    g.finish(col, g.mix(rust, 0.55, 0.85, 'FLOAT'), wave.outputs['Fac'], strength=0.5, distance=0.03)
    return mat


def interior(name, soot=0.6):
    """Interior plaster seen through holes and in ruins: pale, stained, smoke-blackened upward."""
    mat, g = _new(name)
    if g is None:
        return mat
    if P.available('plastered_wall_02'):
        tone = g.ramp(P.luminance(g, P.node(g, 'plastered_wall_02', 'diff', 2.0)), 0.15, 0.6, 0.75, 1.1)
    else:
        tone = g.ramp(g.noise(3.0, 5.0), 0.3, 0.7, 0.8, 1.1)
    col = g.scale_rgb((0.42, 0.39, 0.34), tone)
    sm = g.math('MULTIPLY', g.ramp(g.math('ADD', g.z, g.math('MULTIPLY', g.noise(2.5, 5.0), 1.5, clamp=False), clamp=False), 1.0, 3.5), soot)
    col = g.mix(sm, col, SOOT)
    col = g.mix(g.math('MULTIPLY', g.ramp(g.noise(1.5, 6.0), 0.62, 0.7), 0.7), col, (0.3, 0.17, 0.1))
    g.finish(col, 0.92, g.noise(30.0, 4.0), strength=0.25, distance=0.01)
    return mat


def boards(name, char_amount=0.4):
    """Floor boards and joists: worn grey-brown wood, charred in patches."""
    mat, g = _new(name)
    if g is None:
        return mat
    pk = g.math('FRACT', g.math('DIVIDE', g.math('ADD', g.x, g.y, clamp=False), 0.16, clamp=False), clamp=False)
    col = g.scale_rgb((0.2, 0.14, 0.09), g.ramp(g.noise(12.0, 4.0, stretch=(1.0, 1.0, 8.0)), 0.3, 0.7, 0.7, 1.2))
    col = g.mul_col(col, g.ramp(pk, 0.0, 0.06, 0.5, 1.0))
    cf = g.math('MULTIPLY', g.ramp(g.noise(2.0, 6.0), 0.55, 0.68), char_amount)
    col = g.mix(cf, col, SOOT)
    g.finish(col, 0.85, g.ramp(pk, 0.0, 0.06), strength=0.4, distance=0.01)
    return mat
