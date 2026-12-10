"""
Strongpoint and fortress as earth-and-concrete works (5.0 trains and fortifications, stage 3),
replacing the stage-2 boxes. Run headless from the repo root, holding `.perf.lock.d` by the queue
rule (a Blender bake counts):

    blender -b -P assets-src/structures/make_strong.py -- <repo root>

Generic period designs (no particular fortification line):
  strongpoint  a perimeter blockhouse sunk in an earth mound: only the board-marked front and the
               embrasures show (deep, splayed, dark inside), the roof slab under turf, a steel
               observation cupola with a sandbag collar, a revetted entrance trench with steps at
               the rear, a belt of wire on pickets round it; site: excavation, formwork, rebar;
               ruin: slab cracked and tipped, cupola thrown, earth slumped, wire flattened.
  fortress     a larger work of two casemates under one earth cover joined by a revetted trench:
               the front casemate with two embrasures and a steel cupola, an observation cupola on
               the rear block, entrance trench with steps, wire belt along the front and flanks,
               sandbag collars, and camouflage netting on poles over the rear block.
The earth reaches the ground in a ragged, grass-grown skirt (no box edge on the terrain).
Footprints as the 4.x kinds (8 x 8, 12 x 14) plus at most 1 m.
"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fortkit as F  # noqa: E402
from fortkit import K  # noqa: E402

S, D, X = F.STRUCT, F.DRESS, F.SITE
HP = math.pi / 2


def turf(name):
    """Grass-grown earth cover: meadow green close to the terrain's, worn to loam on the steep faces
    and in sparse patches (the cover must sit in the field, not read as a dark lump)."""
    mat, g = F._mat(name)
    if g is None:
        return mat
    # Within a small step of the meadow in the game (sampled: the cover baked 2.5x too dark).
    grass = g.scale_rgb((0.36, 0.35, 0.13), g.ramp(g.noise(3.5, 5.0), 0.3, 0.7, 0.88, 1.1))
    grass = g.mix(g.ramp(g.noise(22.0, 3.0), 0.35, 0.75), grass, (0.4, 0.37, 0.16))
    dirt = g.scale_rgb((0.3, 0.24, 0.15), g.ramp(g.noise(9.0, 4.0), 0.3, 0.7, 0.85, 1.15))
    worn = g.math('MAXIMUM', g.ramp(g.noise(1.7, 4.0), 0.7, 0.8), g.math('MULTIPLY', g.ramp(g.nz, 0.7, 0.4), 0.3))
    g.link(g.mix(worn, grass, dirt), g.bsdf.inputs['Base Color'])
    g.bsdf.inputs['Roughness'].default_value = 0.96
    bump = g.node('ShaderNodeBump', Strength=0.3, Distance=0.03)
    g.link(g.noise(16.0, 6.0), bump.inputs['Height'])
    g.link(bump.outputs['Normal'], g.bsdf.inputs['Normal'])
    return mat


def loam(name, base, var=0.25):
    """Fresh-dug earth (spoil, torn cover, crater floors): mottled, no grass."""
    mat, g = F._mat(name)
    if g is None:
        return mat
    col = g.scale_rgb(base, g.ramp(g.noise(5.0, 5.0), 0.3, 0.7, 1 - var, 1 + var))
    col = g.mix(g.ramp(g.noise(24.0, 3.0), 0.55, 0.75), col, tuple(c * 0.75 for c in base))
    g.link(col, g.bsdf.inputs['Base Color'])
    g.bsdf.inputs['Roughness'].default_value = 0.97
    bump = g.node('ShaderNodeBump', Strength=0.6, Distance=0.04)
    g.link(g.noise(12.0, 6.0), bump.inputs['Height'])
    g.link(bump.outputs['Normal'], g.bsdf.inputs['Normal'])
    return mat


def mats(M):
    if 'turf' not in M:
        M['turf'] = turf('turf')
        M['spoil'] = loam('spoil', (0.3, 0.235, 0.15))
        M['crater'] = loam('crater', (0.13, 0.1, 0.07), var=0.15)
        M['formply'] = F.timber('formply', base=(0.5, 0.4, 0.26), grey=0.1)
        M['net'] = F.flat('camonet', (0.11, 0.12, 0.07), 0.95)
        M['net2'] = F.flat('camonet2', (0.16, 0.13, 0.08), 0.95)
    return M


def embrasure(pfx, x, y, z, ang, w, h, depth, M, p=S):
    """A firing embrasure in a wall facing `ang` (around Z): stepped splays narrowing inward to a
    dark slit set `depth` back, a projecting lintel, so the opening reads as a deep shadow."""
    c, s = math.cos(ang), math.sin(ang)
    out = []
    for k, f in enumerate((1.0, 0.72, 0.48)):
        d = depth * k / 3
        px, py = x - c * d, y - s * d
        for side in (-1, 1):
            out.append(K.box(f'{pfx}j{k}{side}', (depth / 3 + 0.02, 0.12, h * f + 0.1), (px - s * side * (w * f / 2 + 0.06), py + c * side * (w * f / 2 + 0.06), z), M['concrete'], p, rot=(0, 0, ang)))
        out.append(K.box(f'{pfx}t{k}', (depth / 3 + 0.02, w * f + 0.24, 0.1), (px, py, z + h * f / 2 + 0.05), M['concrete'], p, rot=(0, 0, ang)))
        out.append(K.box(f'{pfx}b{k}', (depth / 3 + 0.02, w * f + 0.24, 0.1), (px, py, z - h * f / 2 - 0.05), M['concrete'], p, rot=(0, 0, ang)))
    out.append(K.box(f'{pfx}slit', (0.06, w * 0.5, h * 0.45), (x - c * depth, y - s * depth, z), M['slit'], p, rot=(0, 0, ang)))
    out.append(K.box(f'{pfx}lint', (0.35, w + 0.8, 0.18), (x + c * 0.12, y + s * 0.12, z + h / 2 + 0.2), M['concrete_dark'], p, rot=(0, 0, ang)))
    return out


def cupola(pfx, x, y, z, r, M, p=S):
    """Steel observation cupola: a low drum with vision slits and a flattened dome."""
    out = [K.cyl(f'{pfx}drum', r, 0.55, (x, y, z + 0.27), M['steel_m'], p, verts=14)]
    out.append(K.sphere(f'{pfx}dome', r * 1.02, (x, y, z + 0.55), M['steel_m'], p, scale=(1, 1, 0.55), segs=14, rings=6, cut_below=0))
    for k in range(5):
        a = -1.0 + k * 0.5
        out.append(K.box(f'{pfx}vs{k}', (0.05, r * 0.42, 0.07), (x + math.cos(a) * r * 1.0, y + math.sin(a) * r * 1.0, z + 0.36), M['slit'], p, rot=(0, 0, a)))
    return out


def collar(pfx, x, y, r, M, z=0.0, n=10, p=D):
    """A ring of sandbags round a cupola or post."""
    out = []
    for k in range(n):
        a = k * 2 * math.pi / n
        out.append(F.sandbag(f'{pfx}{k}', x + math.cos(a) * r, y + math.sin(a) * r, z, a + HP, M, p, alt=k % 3 == 0))
    return out


def wire_belt(pfx, pts, M, seed=5, p=D, step=2.2):
    """Wire on pickets along a polyline: pickets every `step` m, three strands and a criss-cross."""
    rnd = random.Random(seed)
    out = []
    posts = []
    for k in range(len(pts) - 1):
        (ax, ay), (bx, by) = pts[k], pts[k + 1]
        L = math.hypot(bx - ax, by - ay)
        n = max(1, int(L / step))
        for i in range(n + (1 if k == len(pts) - 2 else 0)):
            t = i / n
            posts.append((ax + (bx - ax) * t, ay + (by - ay) * t))
    for i, (x, y) in enumerate(posts):
        out.append(K.box(f'{pfx}pk{i}', (0.06, 0.06, 1.2), (x, y, 0.55), M['rust'], p, rot=(rnd.uniform(-0.08, 0.08), rnd.uniform(-0.08, 0.08), 0)))
    for i in range(len(posts) - 1):
        (ax, ay), (bx, by) = posts[i], posts[i + 1]
        L = math.hypot(bx - ax, by - ay)
        ang = math.atan2(by - ay, bx - ax)
        mx, my = (ax + bx) / 2, (ay + by) / 2
        for z in (0.35, 0.7, 1.05):
            out.append(K.box(f'{pfx}w{i}{z}', (L, 0.02, 0.02), (mx, my, z + rnd.uniform(-0.04, 0.04)), M['rust'], p, rot=(0, 0, ang)))
        for sgn in (-1, 1):
            out.append(K.box(f'{pfx}x{i}{sgn}', (math.hypot(L, 0.8), 0.02, 0.02), (mx, my, 0.65), M['rust'], p, rot=(0, sgn * math.atan2(0.8, L), ang)))
    return out


def trench(pfx, x0, x1, y, w, z_top, M, p=D, steps=True):
    """A revetted trench along X from x0 to x1 (x0 at the door): plank walls with posts, a duckboard
    floor and, at the far end, steps up to the ground."""
    out = []
    L = abs(x1 - x0)
    mx = (x0 + x1) / 2
    for s in (-1, 1):
        out.append(F.plank(f'{pfx}rv{s}', (L, 0.06, z_top), (mx, y + s * w / 2, z_top / 2), M, p))
        for i in range(int(L / 1.2) + 1):
            out.append(F.plank(f'{pfx}po{s}{i}', (0.1, 0.1, z_top + 0.15), (min(x0, x1) + i * 1.2, y + s * (w / 2 + 0.05), (z_top + 0.15) / 2), M, p, mat='timber'))
    for i in range(int(L / 0.5)):
        out.append(F.plank(f'{pfx}db{i}', (0.12, w - 0.15, 0.04), (min(x0, x1) + 0.25 + i * 0.5, y, 0.03), M, p, mat='timber'))
    if steps:
        d = 1 if x1 > x0 else -1
        for i in range(3):
            out.append(F.plank(f'{pfx}st{i}', (0.35, w - 0.1, 0.14), (x1 - d * (0.2 + i * 0.35), y, 0.07 + i * 0.14), M, p, mat='timber'))
    return out


def smooth_mound(name, x0, x1, y0, y1, fn, mat, p, res=0.35):
    """Surface z = fn(x, y) over a rectangle (cells with a height <= -0.05 dropped), no jitter and
    smooth-shaded: reads soft at mid zoom instead of faceted."""
    import bmesh
    nx = max(2, int((x1 - x0) / res))
    ny = max(2, int((y1 - y0) / res))
    bm = bmesh.new()
    grid = {}
    for i in range(nx + 1):
        for j in range(ny + 1):
            x = x0 + (x1 - x0) * i / nx
            y = y0 + (y1 - y0) * j / ny
            h = fn(x, y)
            if h > -0.05:
                grid[(i, j)] = bm.verts.new((x, y, max(-0.1, h)))
    for i in range(nx):
        for j in range(ny):
            q = [grid.get(k) for k in ((i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1))]
            if all(q):
                bm.faces.new(q)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces:
        if f.normal.z < 0:
            f.normal_flip()
    return K._finish(K._obj_from_bm(name, bm), mat, p, smooth_angle=89.0)


def lumped(fn, seed):
    """The cover's surface: fn with a gentle undulation on top (craters and slabs follow it)."""
    ph = seed * 1.7

    def lumpy(x, y):
        h = fn(x, y)
        return h + 0.05 * math.sin(x * 1.3 + ph) * math.sin(y * 1.1 - ph) if h > 0.15 else h
    return lumpy


def cover(name, x0, x1, y0, y1, fn, M, seed=3, res=0.35):
    """Turf-grown earth over a work, gently undulating, running out flat into the ground."""
    return smooth_mound(name, x0, x1, y0, y1, lumped(fn, seed), M['turf'], D, res=res)


DMG, HEAVY = 3, 4   # authored damage parts: shown once damaged / heavily damaged (fortMaterial.ts)


def craters(pfx, fn, spots, M, p):
    """Shell craters on an earth cover following its surface fn: a dark torn floor and a raised
    rim of thrown loam, each spot (x, y, radius)."""
    out = []
    for k, (cx, cy, R) in enumerate(spots):
        def floor(x, y, cx=cx, cy=cy, R=R):
            r = math.hypot(x - cx, y - cy) / R
            h = fn(x, y)
            return h + 0.03 if r < 0.62 and h > -0.05 else -1

        def rim(x, y, cx=cx, cy=cy, R=R):
            r = math.hypot(x - cx, y - cy) / R
            h = fn(x, y)
            if r < 0.5 or r > 1.0 or h <= -0.05:
                return -1
            return h + 0.03 + 0.14 * math.sin(math.pi * (r - 0.5) / 0.5) * (1 + 0.3 * math.sin(7 * math.atan2(y - cy, x - cx)))
        out.append(smooth_mound(f'{pfx}f{k}', cx - R, cx + R, cy - R, cy + R, floor, M['crater'], p, res=0.22))
        out.append(smooth_mound(f'{pfx}r{k}', cx - R, cx + R, cy - R, cy + R, rim, M['spoil'], p, res=0.22))
    return out


def exposed(pfx, fn, chunks, M, p=HEAVY):
    """Concrete laid bare where the cover is blown off: chipped slab pieces tilted out of the
    crater floor (fn = the cover's surface), each (x, y, w, d, tilt x, tilt y, yaw)."""
    return [K.box(f'{pfx}{k}', (w, d, 0.3), (x, y, fn(x, y) - 0.02), M['concrete_dark'], p, rot=(rx, ry, rz)) for k, (x, y, w, d, rx, ry, rz) in enumerate(chunks)]


def skirt_h(d, h0, run):
    """Height of an earth slope `d` m out from its crest at height h0, reaching the ground over `run` m
    with a rounded crest and a foot that runs out flat (no edge on the grass)."""
    if d <= 0:
        return h0
    if d >= run:
        return -0.08
    t = d / run
    # Cosine fall: zero slope at the crest and at the foot, at most pi/2 * h0 / run between.
    return h0 * 0.5 * (1 + math.cos(math.pi * t))


# ---------------------------------------------------------------- strongpoint (8 x 8)

SB = 1.9          # blockhouse half size
SP_WALL = 1.3
SP_ROOF = 1.6
SP_TOP = 2.5


def strongpoint(M):
    mats(M)
    out = [K.box('spfoot', (SB * 2 + 0.4, SB * 2 + 0.4, 0.4), (0, 0, -0.1), M['concrete_dark'], S)]
    # Walls as panels so the front embrasure is a real opening.
    out.append(K.box('spback', (0.5, SB * 2, SP_WALL), (-SB + 0.25, 0, SP_WALL / 2), M['concrete'], S))
    for s in (-1, 1):
        out.append(K.box(f'spside{s}', (SB * 2, 0.5, SP_WALL), (0, s * (SB - 0.25), SP_WALL / 2), M['concrete'], S))
        out.append(K.box(f'spfront{s}', (0.5, SB - 0.75, SP_WALL), (SB - 0.25, s * (SB / 2 + 0.38), SP_WALL / 2), M['concrete'], S))
    out.append(K.box('spfrontlo', (0.5, 1.5, 0.75), (SB - 0.25, 0, 0.37), M['concrete'], S))
    out.append(K.box('spfronthi', (0.5, 1.5, 0.35), (SB - 0.25, 0, SP_WALL - 0.17), M['concrete'], S))
    # One embrasure in the bare front; the flanks and rear are under the earth.
    out += embrasure('spe0', SB, 0, 0.94, 0.0, 1.2, 0.36, 0.6, M)
    out.append(K.box('sproof', (SB * 2 + 0.5, SB * 2 + 0.5, SP_ROOF - SP_WALL), (0.15, 0, (SP_WALL + SP_ROOF) / 2), M['concrete_dark'], S))
    out += cupola('spc', -0.6, 0.5, SP_ROOF + 0.25, 0.75, M)
    out.append(K.box('spdoor', (0.12, 1.0, 1.4), (-SB - 0.01, 0, 0.7), M['dark'], S))
    return out


def sp_cover(x, y):
    # Earth over the roof and banked against the flanks and rear; the front face stays bare.
    E = SB + 0.4      # the cover's crest: over the roof slab's overhang
    if x > SB - 0.05 and abs(y) < SB - 0.4:
        # In front: the face stays bare, a low glacis below the embrasure only.
        return skirt_h(x - SB + 0.05, 0.5, 1.9)
    if -E < x < SB - 0.05 and abs(y) < E:
        return SP_ROOF + 0.35 - 0.1 * (x * x + y * y) / (E * E)
    if x < -SB and abs(y) < 0.85:
        return -1          # entrance trench
    d = math.hypot(max(0.0, x - SB + 0.05, -E - x), max(0.0, abs(y) - E))
    return skirt_h(d, SP_ROOF + 0.25, 4.95 - E)


def strongpoint_dress(M):
    mats(M)
    out = [cover('spcover', -5.0, 5.0, -5.0, 5.0, sp_cover, M, seed=7)]
    out += collar('spcol', -0.6, 0.5, 1.05, M, z=SP_ROOF + 0.3, n=11)
    out += trench('sptr', -SB - 0.05, -4.9, 0, 1.5, 1.2, M)
    for s in (-1, 1):
        out += F.sandbag_wall(f'spfb{s}', [(SB + 0.3, s * 1.1), (SB + 0.9, s * 2.4)], 2, M, D, seed=11 + s)
    r = 4.75
    pts = [(math.cos(a) * r, math.sin(a) * r) for a in [0.35 + i * (2 * math.pi - 0.7) / 14 for i in range(15)]]
    out += wire_belt('spwb', pts, M)
    surf = lumped(sp_cover, 7)
    out += craters('spdc', surf, ((0.7, -1.1, 0.8), (-1.3, 1.4, 0.7), (-3.0, -2.6, 0.9)), M, DMG)
    out += craters('sphc', surf, ((0.5, 1.1, 1.0), (-0.6, -1.5, 0.9), (2.8, -3.2, 0.8), (-3.4, 2.4, 0.8)), M, HEAVY)
    out += exposed('spx', surf, ((0.5, 1.1, 1.1, 0.8, 0.22, -0.15, 0.4), (-0.6, -1.5, 0.9, 0.7, -0.2, 0.18, 1.1)), M)
    return out


def strongpoint_site(M):
    mats(M)
    out = []

    def pit(x, y):
        d = max(abs(x), abs(y)) - SB - 0.6
        return 0.45 * max(0.0, 1 - abs(d) / 0.7) - 0.05 if abs(d) < 0.7 else -1
    out.append(F.mound('spspoil', -4.6, 4.6, -4.6, 4.6, pit, M['spoil'], X, res=0.4, seed=3))
    for s in (-1, 1):
        out.append(F.plank(f'spfm{s}', (SB * 2 + 0.2, 0.05, SP_WALL), (0, s * (SB + 0.08), SP_WALL / 2), M, X, mat='formply'))
        for i in range(3):
            out.append(F.plank(f'spfp{s}{i}', (1.5, 0.08, 0.08), (-SB + 0.6 + i * 1.3, s * (SB + 0.6), 0.6), M, X, rot=(0, -0.8, s * HP), mat='timber'))
    out.append(F.plank('spfmb', (0.05, SB * 2, SP_WALL), (-SB - 0.08, 0, SP_WALL / 2), M, X, mat='formply'))
    out += F.rebar('sprb', [(x, y) for x in (-1.5, -0.5, 0.5, 1.5) for y in (-1.5, -0.5, 0.5, 1.5)], SP_WALL - 0.2, SP_ROOF + 0.4, M)
    return out


def strongpoint_ruin(M):
    mats(M)
    rnd = random.Random(17)
    out = [K.box('sprfoot', (SB * 2, SB * 2, 0.4), (0, 0, -0.1), M['concrete_dark'], S)]
    for i, (x, y, sx, sy, h) in enumerate(((-SB + 0.25, 0, 0.5, SB * 2, 1.2), (0, -SB + 0.25, SB * 2, 0.5, 0.9), (0.4, SB - 0.25, SB * 1.6, 0.5, 1.1), (SB - 0.25, -1.1, 0.5, 1.6, 0.6))):
        out.append(K.box(f'sprw{i}', (sx, sy, h), (x, y, h / 2), M['concrete'], S, rot=(rnd.uniform(-0.05, 0.05), rnd.uniform(-0.05, 0.05), 0)))
    out.append(K.box('sprs1', (3.0, 3.8, 0.4), (-0.8, -0.3, 0.9), M['concrete_dark'], S, rot=(0.2, -0.25, 0.1)))
    out.append(K.box('sprs2', (2.0, 2.8, 0.4), (1.3, 0.9, 0.45), M['concrete_dark'], S, rot=(-0.25, 0.35, -0.2)))
    # The cupola blown off and lying on its side beside the work.
    thrown = cupola('sprc', 3.4, -2.8, 0.0, 0.75, M)
    pivot = __import__('mathutils').Vector((3.4, -2.8, 0.5))
    tilt = __import__('mathutils').Matrix.Translation(pivot) @ __import__('mathutils').Matrix.Rotation(1.25, 4, 'Y') @ __import__('mathutils').Matrix.Translation(-pivot)
    for o in thrown:
        o.data.transform(tilt)
    out += thrown

    def slump(x, y):
        d = math.hypot(max(0.0, abs(x) - SB), max(0.0, abs(y) - SB))   # rounded: no square pad
        return skirt_h(d, 1.0, 4.9 - SB) if d > 0 else -1
    # The cover slumped round the wreck: still turf, running out flat into the field.
    out.append(F.mound('sprm', -5, 5, -5, 5, slump, M['turf'], S, res=0.5, seed=21))
    for i in range(9):
        a = rnd.uniform(0, 2 * math.pi)
        out.append(K.box(f'sprpk{i}', (0.06, 0.06, 1.1), (math.cos(a) * 4.6, math.sin(a) * 4.6, 0.25), M['rust'], S, rot=(rnd.uniform(0.9, 1.4), 0, a)))
    for i in range(10):
        s = rnd.uniform(0.3, 0.8)
        a = rnd.uniform(0, 2 * math.pi)
        r = rnd.uniform(1.5, 4.5)
        out.append(K.box(f'sprr{i}', (s, s, s * 0.5), (math.cos(a) * r, math.sin(a) * r, s * 0.2), M['concrete_dark'], S, rot=(rnd.uniform(-0.5, 0.5), rnd.uniform(-0.5, 0.5), rnd.uniform(0, 3))))
    return out


# ---------------------------------------------------------------- fortress (12 x 14)

FA = (2.4, 0.0, 2.2, 3.4)      # front casemate: centre x, y, half x, half y
FB = (-2.6, -1.8, 1.5, 1.9)    # rear block
F_WALL = 2.2
F_ROOF = 2.6
F_TOP = 3.9


def block(pfx, cx, cy, hx, hy, h, roof, M):
    out = [K.box(f'{pfx}foot', (hx * 2 + 0.4, hy * 2 + 0.4, 0.4), (cx, cy, -0.1), M['concrete_dark'], S)]
    out.append(K.box(f'{pfx}body', (hx * 2, hy * 2, h), (cx, cy, h / 2), M['concrete'], S))
    out.append(K.box(f'{pfx}roof', (hx * 2 + 0.6, hy * 2 + 0.6, roof - h), (cx, cy, (h + roof) / 2), M['concrete_dark'], S))
    out.append(K.box(f'{pfx}step', (hx * 2 - 0.8, hy * 2 - 0.8, 0.25), (cx - 0.2, cy, roof + 0.12), M['concrete_dark'], S))
    return out


def fortress(M):
    mats(M)
    ax, ay, ahx, ahy = FA
    bx, by, bhx, bhy = FB
    out = block('fa', ax, ay, ahx, ahy, F_WALL, F_ROOF, M) + block('fb', bx, by, bhx, bhy, F_WALL - 0.4, F_ROOF - 0.4, M)
    for y in (-1.9, 1.9):
        out += embrasure(f'fe{y}', ax + ahx + 0.01, y, 1.4, 0.0, 1.4, 0.5, 0.7, M)
    out += cupola('fac', ax + 0.4, 1.2, F_ROOF + 0.37, 0.95, M)
    out += cupola('fbc', bx, by + 0.5, F_ROOF - 0.03, 0.7, M)
    out.append(K.box('fadoor', (0.12, 1.1, 1.6), (ax - ahx - 0.01, -2.4, 0.8), M['dark'], S))
    out.append(K.box('fbdoor', (0.12, 1.0, 1.5), (bx - bhx - 0.01, by, 0.75), M['dark'], S))
    return out


def fort_cover(x, y):
    ax, ay, ahx, ahy = FA
    bx, by, bhx, bhy = FB
    in_a = abs(x - ax) < ahx + 0.1 and abs(y - ay) < ahy + 0.1
    in_b = abs(x - bx) < bhx + 0.1 and abs(y - by) < bhy + 0.1
    if x > ax + ahx - 0.05 and abs(y) < ahy - 0.3:
        # The casemate's front stays bare above a low glacis.
        return skirt_h(x - ax - ahx, 0.6, 1.7)
    if in_a:
        return F_ROOF + 0.4 - 0.1 * ((x - ax) ** 2 + (y - ay) ** 2) / (ahx * ahx + ahy * ahy)
    if in_b:
        return F_ROOF + 0.05 - 0.1 * ((x - bx) ** 2 + (y - by) ** 2) / (bhx * bhx + bhy * bhy)
    # Connecting trench and entrance trench stay open.
    if bx + bhx - 0.05 < x < ax - ahx + 0.05 and -2.85 < y < -1.55:
        return -1
    if x < bx - bhx and abs(y - by) < 0.85:
        return -1
    # Earth banked over the roof overhangs (0.3) then down to the field in a cosine fall.
    da = math.hypot(max(0.0, ax - ahx - 0.3 - x, x - ax - ahx - 0.3), max(0.0, abs(y - ay) - ahy - 0.3))
    db = math.hypot(max(0.0, abs(x - bx) - bhx - 0.3), max(0.0, abs(y - by) - bhy - 0.3))
    return max(skirt_h(da, F_ROOF + 0.3, 3.4), skirt_h(db, F_ROOF - 0.1, 2.4))


def fortress_dress(M):
    mats(M)
    ax, ay, ahx, ahy = FA
    bx, by, bhx, bhy = FB
    out = [cover('fcover', -6.9, 6.9, -7.9, 7.9, fort_cover, M, seed=9, res=0.45)]
    out += collar('facol', ax + 0.4, 1.2, 1.25, M, z=F_ROOF + 0.45, n=12)
    out += collar('fbcol', bx, by + 0.5, 0.95, M, z=F_ROOF - 0.05, n=9)
    # Connecting trench from the rear block to the casemate's door, then the entrance trench.
    out += trench('fct', bx + bhx + 0.05, ax - ahx - 0.05, -2.2, 1.2, 1.3, M, steps=False)
    out += trench('fet', bx - bhx - 0.05, -6.8, by, 1.5, 1.2, M)
    pts = [(-1.0, -7.6), (5.6, -7.6), (6.6, -4.0), (6.6, 4.0), (5.6, 7.6), (-1.0, 7.6)]
    out += wire_belt('fwb', pts, M, seed=13)
    for s in (-1, 1):
        out += F.sandbag_wall(f'ffb{s}', [(ax + ahx + 0.4, s * 0.6), (ax + ahx + 0.9, s * 3.2)], 2, M, D, seed=31 + s)
    # Camouflage netting on four poles over the rear block.
    for i, (px, py) in enumerate(((bx - 1.9, by - 2.3), (bx + 1.9, by - 2.3), (bx - 1.9, by + 2.3), (bx + 1.9, by + 2.3))):
        out.append(K.cyl(f'fnp{i}', 0.06, F_ROOF + 1.35, (px, py, (F_ROOF + 1.35) / 2), M['timber'], D, verts=6))

    def sag(u, v):
        # Sags between the poles but clears the rear block's cupola.
        return F_ROOF + 1.3 - 0.25 * (1 - (u / 2.0) ** 2) * (1 - (v / 2.4) ** 2)
    net = F.mound('fnet', -2.0, 2.0, -2.4, 2.4, lambda u, v: sag(u, v), M['net'], D, res=0.5, seed=5)
    net.data.transform(__import__('mathutils').Matrix.Translation((bx, by, 0)))
    out.append(net)
    surf = lumped(fort_cover, 9)
    out += craters('fdc', surf, ((ax - 0.5, 1.8, 0.9), (bx + 0.3, by - 0.9, 0.8), (ax + 0.5, -4.6, 0.9)), M, DMG)
    out += craters('fhc', surf, ((ax + 0.2, -1.2, 1.1), (-1.0, 4.6, 0.9), (ax - 1.2, 5.6, 0.8), (bx - 0.6, by - 3.0, 0.8)), M, HEAVY)
    out += exposed('fx', surf, ((ax + 0.2, -1.2, 1.3, 0.9, 0.2, -0.18, 0.3), (ax - 1.0, 1.0, 0.9, 1.0, -0.22, 0.15, 1.2)), M)
    rnd = random.Random(8)
    for i in range(14):
        u, v = rnd.uniform(-1.8, 1.8), rnd.uniform(-2.2, 2.2)
        out.append(K.box(f'fns{i}', (rnd.uniform(0.4, 0.9), rnd.uniform(0.3, 0.7), 0.03), (bx + u, by + v, sag(u, v) + 0.02), M['net2'], D, rot=(0, 0, rnd.uniform(0, 3))))
    return out


def fortress_site(M):
    mats(M)
    ax, ay, ahx, ahy = FA
    out = []
    for s in (-1, 1):
        out.append(F.plank(f'ffm{s}', (ahx * 2 + 0.2, 0.05, F_WALL), (ax, s * (ahy + 0.1), F_WALL / 2), M, X, mat='formply'))
        for i in range(3):
            out.append(F.plank(f'ffp{s}{i}', (1.6, 0.09, 0.09), (ax - ahx + 0.7 + i * 1.4, s * (ahy + 0.7), 0.7), M, X, rot=(0, -0.8, s * HP), mat='timber'))
    out += F.rebar('frb', [(ax + x, y) for x in (-1.6, -0.5, 0.6, 1.7) for y in (-2.8, -0.9, 0.9, 2.8)], F_WALL - 0.2, F_ROOF + 0.4, M)

    def heap(x, y):
        r = ((x + 4.5) / 1.8) ** 2 + ((y - 4.6) / 2.2) ** 2
        return 1.0 * (1 - r) if r < 1 else -1
    out.append(F.mound('fspoil', -6.5, -2.5, 2.3, 6.9, heap, M['spoil'], X, res=0.4, seed=4))
    return out


def fortress_ruin(M):
    mats(M)
    rnd = random.Random(29)
    ax, ay, ahx, ahy = FA
    bx, by, bhx, bhy = FB
    out = [K.box('frfa', (ahx * 2, ahy * 2, 0.4), (ax, ay, -0.1), M['concrete_dark'], S), K.box('frfb', (bhx * 2, bhy * 2, 0.4), (bx, by, -0.1), M['concrete_dark'], S)]
    for i in range(7):
        x = ax + rnd.uniform(-ahx, ahx)
        y = rnd.choice((-ahy + 0.3, ahy - 0.3))
        h = rnd.uniform(0.6, 1.8)
        out.append(K.box(f'frw{i}', (rnd.uniform(1.2, 2.2), 0.6, h), (x, y, h / 2), M['concrete'], S, rot=(0, 0, rnd.uniform(-0.1, 0.1))))
    out.append(K.box('frs1', (4.0, 6.0, 0.5), (ax - 0.5, -1.0, 1.2), M['concrete_dark'], S, rot=(0.22, -0.2, 0.08)))
    out.append(K.box('frs2', (3.0, 3.6, 0.5), (bx, by, 0.8), M['concrete_dark'], S, rot=(-0.18, 0.25, 0.1)))

    def slump(x, y):
        da = math.hypot(max(0.0, abs(x - ax) - ahx), max(0.0, abs(y - ay) - ahy))
        db = math.hypot(max(0.0, abs(x - bx) - bhx), max(0.0, abs(y - by) - bhy))
        d = min(da, db)
        return skirt_h(d, 1.2, 2.6) if d > 0 else -1
    out.append(F.mound('frm', -6.9, 6.9, -7.9, 7.9, slump, M['turf'], S, res=0.6, seed=22))
    for i in range(14):
        s = rnd.uniform(0.3, 0.9)
        out.append(K.box(f'frr{i}', (s, s, s * 0.5), (rnd.uniform(-6, 6), rnd.uniform(-7, 7), s * 0.2), M['concrete_dark'], S, rot=(rnd.uniform(-0.5, 0.5), rnd.uniform(-0.5, 0.5), rnd.uniform(0, 3))))
    return out


KINDS = {
    'strongpoint': dict(build=strongpoint, dress=strongpoint_dress, site=strongpoint_site, ruin=strongpoint_ruin, wall=SP_WALL, top=SP_TOP, slab=0.1),
    'fortress': dict(build=fortress, dress=fortress_dress, site=fortress_site, ruin=fortress_ruin, wall=F_WALL, top=F_TOP, slab=0.1),
}

if __name__ == '__main__':
    import make_forts as MF
    MF.build('strong', KINDS)
