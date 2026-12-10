"""
Vehicle paint for the 5.0 unit bakes (stage 2): one node tree per paint that drives base colour,
roughness and a bump normal, so the albedo, roughness and normal bakes all come from the same
weathering. Layers, bottom to top: base paint with mottling and cast-steel pitting, rain streaks
down vertical faces, exhaust soot on the rear plate, mud (lower hull, splashed upward in
streaks), dust on upward faces, worn edges (Cycles pointiness) showing primer and bare steel.
Model space: +X forward, +Z up, the ground at z = 0, hull from x -3 to +2.6.
"""
import bpy


class Graph:
    """Small helper over a material node tree."""

    def __init__(self, mat):
        mat.use_nodes = True
        self.nt = mat.node_tree
        for n in list(self.nt.nodes):
            if n.type != 'OUTPUT_MATERIAL':
                self.nt.nodes.remove(n)
        self.out = next(n for n in self.nt.nodes if n.type == 'OUTPUT_MATERIAL')
        self.bsdf = self.node('ShaderNodeBsdfPrincipled')
        self.link(self.bsdf.outputs[0], self.out.inputs[0])
        geo = self.node('ShaderNodeNewGeometry')
        self.pos = geo.outputs['Position']
        self.normal = geo.outputs['Normal']
        self.point = geo.outputs['Pointiness']
        sep = self.node('ShaderNodeSeparateXYZ')
        self.link(self.pos, sep.inputs[0])
        self.x, self.y, self.z = sep.outputs['X'], sep.outputs['Y'], sep.outputs['Z']
        sn = self.node('ShaderNodeSeparateXYZ')
        self.link(self.normal, sn.inputs[0])
        self.nz = sn.outputs['Z']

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


MUD = (0.16, 0.12, 0.075)
DUST = (0.42, 0.37, 0.28)
SOOT = (0.025, 0.022, 0.02)


def vehicle_paint(name, base, rough=0.62, mud=1.0, dust=1.0, wear=1.0, cast=0.0, streaks=1.0, exhaust=False):
    """Weathered vehicle paint (see module doc). `cast` adds the pitted texture of cast armour."""
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name)
    g = Graph(mat)
    mottle = g.ramp(g.noise(5.0, 6.0), 0.3, 0.7, 0.86, 1.1)
    col = g.scale_rgb(base, mottle)
    rough_v = g.ramp(g.noise(11.0, 3.0), 0.3, 0.7, rough - 0.1, rough + 0.1)
    # Rain streaks on vertical faces: long vertical noise, darker and a little glossier.
    vert = g.ramp(g.math('ABSOLUTE', g.nz), 0.5, 0.15)
    streak = g.math('MULTIPLY', g.ramp(g.noise(14.0, 2.0, stretch=(9.0, 9.0, 0.35)), 0.55, 0.75), vert)
    streak = g.math('MULTIPLY', streak, 0.45 * streaks)
    col = g.mix(streak, col, g.scale_rgb(base, 0.55))
    if exhaust:
        rear = g.ramp(g.x, -2.55, -3.0)
        band = g.math('MULTIPLY', g.ramp(g.z, 0.85, 1.25), g.ramp(g.z, 2.2, 1.6))
        soot = g.math('MULTIPLY', g.math('MULTIPLY', rear, band), g.ramp(g.noise(6.0, 5.0), 0.3, 0.65, 0.5, 1.0))
        col = g.mix(soot, col, SOOT)
        rough_v = g.mix(soot, rough_v, 0.95, 'FLOAT')
    # Mud: up to ~1.2 m, ragged top edge, splashes thrown up in streaks.
    splash = g.noise(8.0, 6.0, stretch=(3.0, 3.0, 1.0))
    height = g.math('ADD', g.z, g.math('MULTIPLY', splash, 0.6, clamp=False), clamp=False)
    mudf = g.math('MULTIPLY', g.ramp(height, 1.55, 0.85), g.ramp(g.noise(20.0, 3.0), 0.25, 0.55, 0.55, 1.0))
    mudf = g.math('MULTIPLY', mudf, 0.92 * mud)
    col = g.mix(mudf, col, MUD)
    rough_v = g.mix(mudf, rough_v, 0.97, 'FLOAT')
    # Dust on everything facing up.
    up = g.ramp(g.nz, 0.45, 0.95)
    dustf = g.math('MULTIPLY', g.math('MULTIPLY', up, g.ramp(g.noise(4.0, 5.0), 0.2, 0.7, 0.35, 1.0)), 0.7 * dust)
    col = g.mix(dustf, col, DUST)
    rough_v = g.mix(dustf, rough_v, 0.92, 'FLOAT')
    # Worn edges: primer showing, bare steel on the sharpest.
    edge = g.ramp(g.point, 0.515, 0.6)
    edge = g.math('MULTIPLY', g.math('MULTIPLY', edge, g.ramp(g.noise(30.0, 2.0), 0.35, 0.6)), wear)
    col = g.mix(g.math('MULTIPLY', edge, 0.75), col, (min(1, base[0] * 1.8 + 0.06), min(1, base[1] * 1.8 + 0.06), min(1, base[2] * 1.8 + 0.05)))
    col = g.mix(g.math('MULTIPLY', g.ramp(g.point, 0.56, 0.66), 0.6 * wear), col, (0.22, 0.21, 0.2))
    rough_v = g.mix(g.math('MULTIPLY', edge, 0.8), rough_v, 0.4, 'FLOAT')
    g.link(col, g.bsdf.inputs['Base Color'])
    g.link(rough_v, g.bsdf.inputs['Roughness'])
    g.bsdf.inputs['Metallic'].default_value = 0.0
    if cast > 0:
        bump = g.node('ShaderNodeBump', Strength=0.35 * cast, Distance=0.004)
        g.link(g.noise(55.0, 4.0), bump.inputs['Height'])
        g.link(bump.outputs['Normal'], g.bsdf.inputs['Normal'])
    mat['rough'] = rough
    return mat


def burnt_paint(name, cast=0.0):
    """Burnt-out armour: soot black with ash-grey and rust-brown blooms; low paint survives in
    patches; matt everywhere."""
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name)
    g = Graph(mat)
    n = g.noise(3.2, 8.0)
    rust = g.ramp(n, 0.55, 0.72)
    ash = g.ramp(g.noise(7.0, 4.0), 0.62, 0.75)
    col = g.mix(rust, (0.022, 0.019, 0.017), (0.13, 0.062, 0.028))
    col = g.mix(g.math('MULTIPLY', ash, 0.7), col, (0.2, 0.195, 0.185))
    low = g.math('MULTIPLY', g.ramp(g.z, 1.25, 0.75), g.ramp(g.noise(9.0, 4.0), 0.35, 0.6))
    col = g.mix(g.math('MULTIPLY', low, 0.6), col, (0.07, 0.07, 0.045))
    mudf = g.math('MULTIPLY', g.ramp(g.z, 0.9, 0.2), 0.7)
    col = g.mix(mudf, col, MUD)
    g.link(col, g.bsdf.inputs['Base Color'])
    g.link(g.ramp(n, 0.3, 0.8, 0.8, 0.97), g.bsdf.inputs['Roughness'])
    bump = g.node('ShaderNodeBump', Strength=0.25 + 0.3 * cast, Distance=0.006)
    g.link(g.noise(40.0, 5.0), bump.inputs['Height'])
    g.link(bump.outputs['Normal'], g.bsdf.inputs['Normal'])
    mat['rough'] = 0.9
    return mat


def flat_paint(name, rgb, rough=0.7, mask=0.0):
    """Plain colour (faction patches, glass, rubber) with mild variation."""
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    mat = bpy.data.materials.new(name)
    g = Graph(mat)
    v = g.ramp(g.noise(9.0, 3.0), 0.3, 0.7, 0.9, 1.08)
    g.link(g.scale_rgb(rgb, v), g.bsdf.inputs['Base Color'])
    g.bsdf.inputs['Roughness'].default_value = rough
    mat['rough'] = rough
    return mat
