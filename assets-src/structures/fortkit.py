"""
Kit for the 5.0 fortification and economy-structure bakes (trains and fortifications, stage 1).
Builds on the unit and train kits by import (unitkit, tankpaint, trainkit), which it does not
change.

Model frame (Blender): +X toward the structure's facing, +Y left, +Z up, metres, ground at z = 0,
origin at the footprint centre. Per-vertex attributes (read by src/render/fortArt/):
  _part  0 structure (clipped by build progress), 1 dressing (shown once complete: sandbags,
         earth cover, yard), 2 site (shown only while building: formwork, rebar, scaffold)
  _tint  faction mask 0..1 (painted signs, doors)
Build-only: _car (which asset in the shared bake), _grp (unused here).
"""
import math
import os
import random
import sys

import bmesh
import bpy

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'trains'))
sys.path.insert(0, os.path.join(HERE, '..', 'units'))
import trainkit as T  # noqa: E402
import unitkit as K  # noqa: E402
from tankpaint import Graph  # noqa: E402

STRUCT, DRESS, SITE = 0, 1, 2


def part(objs, p):
    for o in objs:
        K.set_attrs(o, p, 0.0)
    return objs


# ---------------------------------------------------------------- materials

def _mat(name):
    mat = bpy.data.materials.get(name)
    if mat:
        return mat, None
    mat = bpy.data.materials.new(name)
    return mat, Graph(mat)


def concrete(name, base=(0.34, 0.33, 0.3), boards=1.0, damp=1.0):
    """Board-marked cast concrete: mottled, horizontal shutter-board lines, rain streaks below the
    roof edge, damp and moss at the foot, dust on top."""
    mat, g = _mat(name)
    if g is None:
        return mat
    tone = g.ramp(g.noise(1.6, 6.0), 0.3, 0.7, 0.82, 1.12)
    col = g.scale_rgb(base, tone)
    # Shutter boards: 15 cm courses, each a slightly different tone; seams darker.
    wave = g.node('ShaderNodeTexWave')
    wave.wave_type = 'BANDS'
    wave.bands_direction = 'Z'
    wave.inputs['Scale'].default_value = 1.0 / 0.15 / 2.0
    wave.inputs['Distortion'].default_value = 0.6
    wave.inputs['Detail'].default_value = 1.0
    g.link(g.pos, wave.inputs['Vector'])
    seam = g.ramp(wave.outputs['Fac'], 0.0, 0.08)
    col = g.mix(g.math('MULTIPLY', g.math('SUBTRACT', 1.0, seam), 0.35 * boards), col, g.scale_rgb(base, 0.6))
    streak = g.math('MULTIPLY', g.ramp(g.noise(12.0, 2.0, stretch=(16.0, 16.0, 0.4)), 0.55, 0.75), 0.4)
    col = g.mix(streak, col, g.scale_rgb(base, 0.62))
    edge = g.math('ADD', g.z, g.math('MULTIPLY', g.noise(4.0, 5.0), 0.5, clamp=False), clamp=False)
    df = g.math('MULTIPLY', g.ramp(edge, 0.9, 0.2), 0.7 * damp)
    col = g.mix(df, col, (0.11, 0.115, 0.08))
    up = g.math('MULTIPLY', g.ramp(g.nz, 0.5, 0.95), g.ramp(g.noise(3.0, 5.0), 0.3, 0.7, 0.3, 0.9))
    col = g.mix(up, col, (0.36, 0.32, 0.25))
    chip = g.math('MULTIPLY', g.ramp(g.point, 0.53, 0.62), g.ramp(g.noise(25.0, 2.0), 0.4, 0.65))
    col = g.mix(g.math('MULTIPLY', chip, 0.6), col, (0.5, 0.49, 0.45))
    g.link(col, g.bsdf.inputs['Base Color'])
    g.link(g.ramp(g.noise(9.0, 3.0), 0.3, 0.7, 0.84, 0.96), g.bsdf.inputs['Roughness'])
    bump = g.node('ShaderNodeBump', Strength=0.3, Distance=0.01)
    g.link(g.math('ADD', g.math('MULTIPLY', g.noise(40.0, 4.0), 0.5, clamp=False), g.math('MULTIPLY', seam, 0.6, clamp=False), clamp=False), bump.inputs['Height'])
    g.link(bump.outputs['Normal'], g.bsdf.inputs['Normal'])
    return mat


def earth(name, grass=0.6):
    """Banked earth: brown loam with clods, turf patches on the upward faces, trodden darker low."""
    mat, g = _mat(name)
    if g is None:
        return mat
    col = g.scale_rgb((0.16, 0.12, 0.075), g.ramp(g.noise(3.0, 6.0), 0.3, 0.7, 0.75, 1.2))
    clod = g.ramp(g.noise(18.0, 4.0), 0.55, 0.7)
    col = g.mix(g.math('MULTIPLY', clod, 0.5), col, (0.1, 0.075, 0.05))
    turf = g.math('MULTIPLY', g.math('MULTIPLY', g.ramp(g.nz, 0.35, 0.8), g.ramp(g.noise(2.5, 6.0), 0.42, 0.58)), grass)
    col = g.mix(turf, col, g.scale_rgb((0.11, 0.13, 0.05), g.ramp(g.noise(30.0, 3.0), 0.2, 0.8, 0.6, 1.3)))
    g.link(col, g.bsdf.inputs['Base Color'])
    g.bsdf.inputs['Roughness'].default_value = 0.97
    bump = g.node('ShaderNodeBump', Strength=0.6, Distance=0.03)
    g.link(g.noise(14.0, 6.0), bump.inputs['Height'])
    g.link(bump.outputs['Normal'], g.bsdf.inputs['Normal'])
    return mat


def hessian(name, base=(0.3, 0.25, 0.15)):
    """Sandbag hessian: woven, mottled, mud low down, faded on top."""
    mat, g = _mat(name)
    if g is None:
        return mat
    col = g.scale_rgb(base, g.ramp(g.noise(6.0, 4.0), 0.3, 0.7, 0.75, 1.15))
    mud = g.math('MULTIPLY', g.ramp(g.z, 0.6, 0.0), 0.7)
    col = g.mix(mud, col, (0.12, 0.09, 0.06))
    col = g.mix(g.math('MULTIPLY', g.ramp(g.nz, 0.6, 1.0), 0.35), col, (0.42, 0.38, 0.3))
    g.link(col, g.bsdf.inputs['Base Color'])
    g.bsdf.inputs['Roughness'].default_value = 0.95
    bump = g.node('ShaderNodeBump', Strength=0.35, Distance=0.006)
    weave = g.node('ShaderNodeTexMagic')
    weave.inputs['Scale'].default_value = 120.0
    g.link(g.pos, weave.inputs['Vector'])
    g.link(weave.outputs['Fac'], bump.inputs['Height'])
    g.link(bump.outputs['Normal'], g.bsdf.inputs['Normal'])
    return mat


def timber(name, base=(0.22, 0.15, 0.09), grey=0.0):
    """Sawn timber: grain along the board's long axis (object x / y), weathering grey."""
    mat, g = _mat(name)
    if g is None:
        return mat
    grain = g.noise(3.0, 8.0, stretch=(1.0, 1.0, 22.0))
    col = g.scale_rgb(base, g.ramp(grain, 0.3, 0.7, 0.7, 1.25))
    col = g.mix(grey, col, (0.24, 0.23, 0.21))
    g.link(col, g.bsdf.inputs['Base Color'])
    g.bsdf.inputs['Roughness'].default_value = 0.85
    bump = g.node('ShaderNodeBump', Strength=0.25, Distance=0.004)
    g.link(grain, bump.inputs['Height'])
    g.link(bump.outputs['Normal'], g.bsdf.inputs['Normal'])
    return mat


def flat(name, rgb, rough=0.6):
    mat, g = _mat(name)
    if g is None:
        return mat
    g.link(g.scale_rgb(rgb, g.ramp(g.noise(8.0, 3.0), 0.3, 0.7, 0.85, 1.1)), g.bsdf.inputs['Base Color'])
    g.bsdf.inputs['Roughness'].default_value = rough
    return mat


def materials():
    return dict(
        concrete=concrete('concrete'), concrete_dark=concrete('concrete_dark', base=(0.24, 0.235, 0.22)),
        fresh=concrete('fresh', base=(0.46, 0.45, 0.42), boards=0.4, damp=0.0),
        earth=earth('earth'), bare=earth('bare', grass=0.0), bag=hessian('bag'), bag2=hessian('bag2', base=(0.26, 0.23, 0.15)),
        timber=timber('timber'), plank=timber('plank', base=(0.3, 0.22, 0.13), grey=0.35),
        steel=flat('steel', (0.06, 0.055, 0.05), 0.5), rust=flat('rust', (0.16, 0.07, 0.035), 0.8),
        slit=flat('slit', (0.012, 0.012, 0.012), 0.9), dark=flat('darkpaint', (0.03, 0.035, 0.03), 0.6),
        sign=flat('sign', (0.5, 0.5, 0.48), 0.7), steel_m=K.paint_material('steel_m', (0.07, 0.07, 0.065), rough=0.45, mud=0.3, dust=0.4, wear=0.8),
    )


# ---------------------------------------------------------------- shapes

def ngon_prism(name, n, r0, r1, z0, z1, mat, p=STRUCT, rot=0.0, cap_top=True, cap_bottom=False):
    """Regular n-gon prism (batter: bottom radius r0, top r1), flat sides."""
    bm = bmesh.new()
    lo = [bm.verts.new((math.cos(rot + k * 2 * math.pi / n) * r0, math.sin(rot + k * 2 * math.pi / n) * r0, z0)) for k in range(n)]
    hi = [bm.verts.new((math.cos(rot + k * 2 * math.pi / n) * r1, math.sin(rot + k * 2 * math.pi / n) * r1, z1)) for k in range(n)]
    for k in range(n):
        j = (k + 1) % n
        bm.faces.new((lo[k], lo[j], hi[j], hi[k]))
    if cap_top:
        bm.faces.new(hi)
    if cap_bottom:
        bm.faces.new(list(reversed(lo)))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return K._finish(K._obj_from_bm(name, bm), mat, p)


def mound(name, x0, x1, y0, y1, height_fn, mat, p=DRESS, res=0.6, seed=1):
    """Earth surface z = height_fn(x, y) over a rectangle (heights <= 0 are dropped), lumpy."""
    rnd = random.Random(seed)
    nx = max(2, int((x1 - x0) / res))
    ny = max(2, int((y1 - y0) / res))
    bm = bmesh.new()
    grid = {}
    for i in range(nx + 1):
        for j in range(ny + 1):
            x = x0 + (x1 - x0) * i / nx
            y = y0 + (y1 - y0) * j / ny
            h = height_fn(x, y)
            if h > -0.05:
                grid[(i, j)] = bm.verts.new((x, y, max(-0.1, h) + (rnd.uniform(-0.05, 0.05) if h > 0.1 else 0.0)))
    for i in range(nx):
        for j in range(ny):
            q = [grid.get(k) for k in ((i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1))]
            if all(q):
                bm.faces.new(q)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces:
        if f.normal.z < 0:
            f.normal_flip()
    return K._finish(K._obj_from_bm(name, bm), mat, p, smooth_angle=70.0)


def sandbag(name, x, y, z, ang, M, p=DRESS, size=(0.62, 0.34, 0.17), alt=False):
    """One filled sandbag: a pillowy box (tapered top, bevelled)."""
    o = K.box(name, size, (x, y, z + size[2] / 2), M['bag2' if alt else 'bag'], p, rot=(0, 0, ang), bevel=0.05, taper=(0.86, 0.8))
    return o


def sandbag_wall(prefix, pts, courses, M, p=DRESS, seed=3, lod=0):
    """Sandbags laid in stretcher courses along a polyline of (x, y) points."""
    rnd = random.Random(seed)
    out = []
    for c in range(courses):
        off = 0.31 if c % 2 else 0.0
        for k in range(len(pts) - 1):
            (ax, ay), (bx, by) = pts[k], pts[k + 1]
            L = math.hypot(bx - ax, by - ay)
            ang = math.atan2(by - ay, bx - ax)
            n = max(1, int((L - off) / 0.62))
            for i in range(n):
                t = (off + 0.31 + i * 0.62) / L
                if t > 1:
                    break
                x = ax + (bx - ax) * t + rnd.uniform(-0.03, 0.03)
                y = ay + (by - ay) * t + rnd.uniform(-0.03, 0.03)
                out.append(sandbag(f'{prefix}{c}_{k}_{i}', x, y, c * 0.16, ang + rnd.uniform(-0.08, 0.08), M, p, alt=rnd.random() < 0.4))
    return out


def rebar(prefix, pts, z0, z1, M):
    """Vertical reinforcing bars standing out of a pour (site part)."""
    return [K.cyl(f'{prefix}{i}', 0.014, z1 - z0, (x, y, (z0 + z1) / 2), M['rust'], SITE, verts=4) for i, (x, y) in enumerate(pts)]


def plank(name, size, loc, M, p, rot=(0, 0, 0), mat='plank'):
    return K.box(name, size, loc, M[mat], p, rot=rot)


__all__ = ['T', 'K']
