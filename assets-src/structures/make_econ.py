"""
Economy buildings (5.0 trains and fortifications, stage 1b): the factory, the recruiting office
and the depot, each with its construction site and ruin, for the structure renderer
(src/render/fortArt/). Same model as make_forts.py (it reuses its build()); run headless from the
repo root:

    blender -b -P assets-src/structures/make_econ.py -- <repo root>

Footprints, heights, doors, chimney and flag pole match the old procedural models in
src/render/econModels.ts (Blender y = -three z; +X toward the town street):
  factory  12 x 18 m brick hall, 6.5 m walls, pilasters between 5 bays, segmental-arched steel
           windows, big loading door on the front, four-tooth sawtooth north-light roof (glazed
           faces toward -Y, as the old model), round brick chimney 13 m with a soot band; dress:
           loading dock with crates and a handcart, coal heap and drums at the back.
  recruit  8 x 11 m rendered two-storey office, 6 m walls, string course, shuttered windows, hipped
           tile roof 3 m high, chimney; dress: portico (steps, two columns, pediment), signboard,
           notice boards, sandbag walls, bench, flag pole at x = 7.4 (pennant flies at 8.1 m).
  depot    11 x 16 m timber shed, 4.6 m boarded walls with battens, two big doors on the front,
           shallow gabled corrugated roof (2.2 m rise) with a ridge vent; dress: crate stacks, fuel
           drums, loading ramps, tarpaulined dump.
Site: timber scaffold, ladder, brick pallets, plank stack, cement sacks, sand. Ruin: uneven wall
stubs, fallen roof pieces, rubble, charred timbers (factory chimney broken at 5 m).

Writes public/assets/structures/econ.glb/.webp/_n.png/_orm.png/.json (not the manifest).
"""
import math
import os
import random
import sys

import bmesh
from mathutils import Euler, Matrix

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', 'buildings'))
import fortkit as F  # noqa: E402
from fortkit import K  # noqa: E402
import facadepaint as FP  # noqa: E402

S, D, X = F.STRUCT, F.DRESS, F.SITE
PI = math.pi
SLAB = 0.15


# ---------------------------------------------------------------- materials and helpers

def ext(M):
    """Add the economy materials to the fortkit set (created once, looked up by name after)."""
    M.setdefault('brick', FP.brick('fbrick'))
    M.setdefault('brick_dk', FP.brick('fbrick_dk', base=(0.2, 0.085, 0.05)))
    M.setdefault('chimney', FP.brick('fchimney', soot=(10.5, 13.0)))
    M.setdefault('fglass', FP.glass('fglass', panes=(0.35, 0.4)))
    M.setdefault('oglass', FP.glass('oglass', panes=(0.4, 0.35)))
    # Warm lime render and terracotta tiles (the town kit bakes these neutral and tints them in game;
    # here they are baked in their own colour).
    M.setdefault('render', FP.render('orender', tinted=False, base=(0.62, 0.56, 0.44)))
    if 'otile' not in M:
        neutral = FP.TILE_BASE
        FP.TILE_BASE = (0.38, 0.16, 0.09)
        M['otile'] = FP.tiles('otile')
        FP.TILE_BASE = neutral
    M.setdefault('fslate', FP.tiles('fslate', slate=True))
    M.setdefault('ostone', FP.stone('ostone', block=(0.6, 0.3)))
    M.setdefault('shutter', FP.paint('oshutter', tinted=False, base=(0.18, 0.26, 0.2)))
    M.setdefault('dsheet', FP.sheet('dsheet'))
    M.setdefault('dboards', FP.boards('dboards', char_amount=0.1))
    M.setdefault('rubble', FP.rubble('rubble'))
    M.setdefault('char', FP.char('char'))
    M.setdefault('coal', F.flat('coal', (0.03, 0.03, 0.03), 0.9))
    M.setdefault('drum', F.flat('drum', (0.17, 0.2, 0.11), 0.5))
    M.setdefault('drumred', F.flat('drumred', (0.3, 0.1, 0.07), 0.5))
    M.setdefault('tarp', F.flat('tarp', (0.17, 0.19, 0.1), 0.85))
    M.setdefault('boardg', F.flat('boardg', (0.04, 0.06, 0.04), 0.8))
    M.setdefault('paper', F.flat('paper', (0.65, 0.6, 0.5), 0.8))
    M.setdefault('paper2', F.flat('paper2', (0.5, 0.2, 0.15), 0.8))
    return M


def place(o, loc=(0, 0, 0), rot=(0, 0, 0)):
    """Rotate (Euler XYZ) then move an object's mesh data (objects sit at the origin)."""
    o.data.transform(Matrix.Translation(loc) @ Euler(rot, 'XYZ').to_matrix().to_4x4())
    o.data.update()
    return o


def wbox(name, ax, n, t, z, sn, st, sz, mat, p, **kw):
    """Box on a wall whose outward normal is along `ax` ('x' or 'y'): n = coordinate along the
    normal, t = along the wall, z = height; sizes (normal, tangent, vertical)."""
    if ax == 'x':
        return K.box(name, (sn, st, sz), (n, t, z), mat, p, **kw)
    return K.box(name, (st, sn, sz), (t, n, z), mat, p, **kw)


def arch(name, ax, n, t, zbase, half, rise, depth, mat, p):
    """Segmental arch head (flat-bottomed lens) over an opening, `depth` proud of the wall at n."""
    prof = [(-half, 0.0), (-half / 2, rise * 0.75), (0.0, rise), (half / 2, rise * 0.75), (half, 0.0)]
    o = K.prism(name, prof, depth, 0.0, mat, p)
    if ax == 'x':
        return place(o, (n, t, zbase), (0, 0, PI / 2))
    return place(o, (t, n, zbase), (0, 0, 0))


def window(pfx, ax, wall, s, t, zc, w, h, M, p=S, glass='fglass', archrise=0.0, sill=True, shutters=False, frame='steel', sillmat='concrete'):
    """Inset-looking window on the face at s*wall: frame, glass, mullion + transom, sill, optional
    arch head and shutters. Three/four plain boxes, no bevel."""
    n0 = s * wall
    out = [wbox(f'{pfx}fr', ax, n0 + s * 0.03, t, zc, 0.06, w + 0.2, h + 0.2, M[frame], p),
           wbox(f'{pfx}gl', ax, n0 + s * 0.05, t, zc, 0.06, w, h, M[glass], p),
           wbox(f'{pfx}mu', ax, n0 + s * 0.09, t, zc, 0.04, 0.06, h, M[frame], p),
           wbox(f'{pfx}tr', ax, n0 + s * 0.09, t, zc + h * 0.12, 0.04, w, 0.06, M[frame], p)]
    if sill:
        out.append(wbox(f'{pfx}sl', ax, n0 + s * 0.08, t, zc - h / 2 - 0.12, 0.2, w + 0.5, 0.12, M[sillmat], p))
    if archrise > 0:
        out.append(arch(f'{pfx}ar', ax, n0 + s * 0.025, t, zc + h / 2 + 0.1, w / 2 + 0.1, archrise, 0.05, M['brick_dk'], p))
    if shutters:
        for q in (-1, 1):
            out.append(wbox(f'{pfx}sh{q}', ax, n0 + s * 0.035, t + q * (w / 2 + 0.38), zc, 0.07, 0.5, h + 0.1, M['shutter'], p))
    return out


def hip_roof(name, w, d, z0, h, mat, p):
    """Hipped roof over a w x d rectangle (w < d): two trapezoid slopes, two hip triangles."""
    bm = bmesh.new()
    a, b = w / 2, d / 2
    r = b - a
    c = [bm.verts.new(v) for v in ((-a, -b, z0), (a, -b, z0), (a, b, z0), (-a, b, z0))]
    t0 = bm.verts.new((0, -r, z0 + h))
    t1 = bm.verts.new((0, r, z0 + h))
    for f in ((c[0], c[1], t0), (c[1], c[2], t1, t0), (c[2], c[3], t1), (c[3], c[0], t0, t1), (c[3], c[2], c[1], c[0])):
        bm.faces.new(f)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    return K._finish(K._obj_from_bm(name, bm), mat, p)


def crate(name, x, y, z0, s, ang, M, p, dark=False):
    return K.box(name, (s, s, s * 0.95), (x, y, z0 + s * 0.475), M['timber' if dark else 'plank'], p, rot=(0, 0, ang))


def drum(name, x, y, z0, M, p, red=False, lying=0.0):
    if lying:
        return K.cyl(name, 0.33, 0.95, (x, y, z0 + 0.33), M['drumred' if red else 'drum'], p, rot=(PI / 2, 0, lying), verts=10)
    return K.cyl(name, 0.33, 0.95, (x, y, z0 + 0.475), M['drumred' if red else 'drum'], p, verts=10)


def ladder(pfx, x0, x1, y, ztop, M, p=X):
    """Ladder from ground at x0 to height ztop at x1 (leaning in the XZ plane)."""
    dx = x1 - x0
    L = math.hypot(dx, ztop)
    th = math.atan2(dx, ztop)
    mx, mz = (x0 + x1) / 2, ztop / 2
    out = [K.box(f'{pfx}r{q}', (0.06, 0.06, L), (mx, y + q * 0.22, mz), M['timber'], p, rot=(0, th, 0)) for q in (-1, 1)]
    n = int(L / 0.38)
    for i in range(n):
        f = (i + 0.5) / n
        out.append(K.box(f'{pfx}g{i}', (0.05, 0.44, 0.05), (x0 + dx * f, y, ztop * f), M['plank'], p, rot=(0, th, 0)))
    return out


def scaffold(pfx, fx, fy, h, M, gap=0.8):
    """Timber pole scaffold round the walls to height h: poles, platforms, ledgers, guard rails,
    two bay braces and a ladder."""
    ox, oy = fx / 2 + gap, fy / 2 + gap
    ny, nx = max(2, round(fy / 3)), max(2, round(fx / 3))
    top = h + 1.0
    out = []
    for s in (-1, 1):
        for i in range(ny + 1):
            out.append(K.cyl(f'{pfx}py{s}{i}', 0.07, top, (s * ox, -oy + 2 * oy * i / ny, top / 2), M['timber'], X, verts=6))
        for i in range(1, nx):
            out.append(K.cyl(f'{pfx}px{s}{i}', 0.07, top, (-ox + 2 * ox * i / nx, s * oy, top / 2), M['timber'], X, verts=6))
    levels = max(1, int(h // 2.2))
    for lv in range(1, levels + 1):
        z = lv * 2.2
        for s in (-1, 1):
            out.append(K.box(f'{pfx}pl{lv}x{s}', (0.9, 2 * oy, 0.06), (s * ox, 0, z), M['plank'], X))
            out.append(K.box(f'{pfx}pl{lv}y{s}', (2 * ox, 0.9, 0.06), (0, s * oy, z), M['plank'], X))
            out.append(K.box(f'{pfx}lg{lv}x{s}', (0.08, 2 * oy, 0.08), (s * (ox + 0.45), 0, z - 0.1), M['timber'], X))
            out.append(K.box(f'{pfx}lg{lv}y{s}', (2 * ox, 0.08, 0.08), (0, s * (oy + 0.45), z - 0.1), M['timber'], X))
            out.append(K.box(f'{pfx}rl{lv}x{s}', (0.06, 2 * oy, 0.06), (s * (ox + 0.45), 0, z + 1.0), M['timber'], X))
            out.append(K.box(f'{pfx}rl{lv}y{s}', (2 * ox, 0.06, 0.06), (0, s * (oy + 0.45), z + 1.0), M['timber'], X))
    bay = 2 * oy / ny
    zb = levels * 2.2
    Lb = math.hypot(bay, zb)
    for s, k in ((1, 1), (-1, ny - 2)):
        out.append(K.box(f'{pfx}br{s}', (0.06, 0.06, Lb), (s * (ox + 0.12), -oy + bay * (k + 0.5), zb / 2), M['timber'], X, rot=(-math.atan2(bay, zb), 0, 0)))
    out += ladder(f'{pfx}lad', ox + 1.3, ox + 0.2, oy * 0.3, levels * 2.2 + 0.1, M)
    return out


def site_materials(pfx, M, x, y):
    """Stacks at the foot of a site: two brick pallets, a plank stack, cement sacks, a sand heap."""
    out = []
    for i in range(2):
        out.append(K.box(f'{pfx}pal{i}', (1.3, 1.1, 0.12), (x, y + i * 1.4, 0.06), M['timber'], X))
        for j in range(2):
            out.append(K.box(f'{pfx}brk{i}{j}', (0.6, 0.95, 0.9), (x - 0.31 + j * 0.62, y + i * 1.4, 0.57), M['brick'], X))
    for i in range(5):
        out.append(F.plank(f'{pfx}stk{i}', (3.0, 0.3, 0.05), (x, y - 2.0, 0.03 + i * 0.05), M, X, rot=(0, 0, 0.04 * i)))
    for i in range(6):
        out.append(K.box(f'{pfx}sck{i}', (0.5, 0.36, 0.16), (x + (i % 3) * 0.52, y + 3.6, 0.08 + (i // 3) * 0.16), M['sign'], X, taper=(0.86, 0.8)))

    def heap(px, py):
        r = ((px - (x + 1.8)) / 1.1) ** 2 + ((py - (y + 3.6)) / 1.1) ** 2
        return 0.7 * (1 - r) if r < 1 else -1
    out.append(F.mound(f'{pfx}sand', x + 0.6, x + 3.0, y + 2.4, y + 4.8, heap, M['bare'], X, res=0.4, seed=3))
    return out


def stubs(pfx, M, fx, fy, t, hmax, mat, rnd, p=S):
    """Broken wall stubs of uneven height round a fx x fy footprint, some with a jagged chunk on top."""
    out = []
    walls = (('x', fx / 2 - t / 2, fy), ('x', -fx / 2 + t / 2, fy), ('y', fy / 2 - t / 2, fx - 2 * t), ('y', -fy / 2 + t / 2, fx - 2 * t))
    for k, (ax, pos, L) in enumerate(walls):
        n = max(3, int(L / 2.6))
        seg = L / n
        for i in range(n):
            if rnd.random() < 0.12 and not (k == 1 and i == 0):
                continue
            c = -L / 2 + seg * (i + 0.5)
            h = hmax if (k == 1 and i == 0) else (rnd.uniform(0.5, hmax) if rnd.random() < 0.5 else rnd.uniform(0.2, hmax * 0.4))
            ln = seg * rnd.uniform(0.8, 0.98)
            o = wbox(f'{pfx}st{k}_{i}', ax, pos, c, 0.1 + h / 2, t, ln, h, mat, p)
            place(o, (0, 0, 0), (rnd.uniform(-0.03, 0.03), rnd.uniform(-0.03, 0.03), 0))
            out.append(o)
            if h > 1.0:
                out.append(wbox(f'{pfx}jg{k}_{i}', ax, pos, c + rnd.uniform(-0.3, 0.3), 0.1 + h + 0.2, t * 0.85, ln * 0.45, rnd.uniform(0.3, 0.7), mat, p))
    return out


def debris(pfx, M, fx, fy, n, rnd, smax=0.9, p=S):
    out = []
    for i in range(n):
        s = rnd.uniform(0.3, smax)
        out.append(K.box(f'{pfx}rb{i}', (s, s * rnd.uniform(0.6, 1.2), s * 0.6), (rnd.uniform(-fx / 2 - 1, fx / 2 + 1), rnd.uniform(-fy / 2 - 1, fy / 2 + 1), s * 0.22),
                         M['rubble'], p, rot=(rnd.uniform(-0.5, 0.5), rnd.uniform(-0.5, 0.5), rnd.uniform(0, 3))))
    return out


def burnt(pfx, M, fx, fy, n, rnd, p=S):
    """Charred timbers lying across the footprint."""
    out = []
    for i in range(n):
        L = rnd.uniform(2.0, 4.5)
        out.append(K.box(f'{pfx}tb{i}', (L, rnd.uniform(0.12, 0.25), rnd.uniform(0.12, 0.25)),
                         (rnd.uniform(-fx / 2, fx / 2), rnd.uniform(-fy / 2, fy / 2), rnd.uniform(0.3, 1.0)), M['char'], p,
                         rot=(rnd.uniform(-0.25, 0.25), rnd.uniform(-0.35, 0.35), rnd.uniform(0, PI))))
    return out


def rubble_mound(name, M, fx, fy, seed, amp=0.9, res=1.2, p=S):
    """Coarse rubble layer over the footprint, tapering off beyond its edge."""
    def hf(x, y):
        d = max(0.0, abs(x) - fx / 2, abs(y) - fy / 2)
        if d > 1.6:
            return -1
        return (0.3 + amp * 0.5 * (1 + math.sin(x * 0.9 + seed) * math.cos(y * 0.7 + seed * 1.3))) * (1 - d / 1.6)
    return F.mound(name, -fx / 2 - 1.7, fx / 2 + 1.7, -fy / 2 - 1.7, fy / 2 + 1.7, hf, M['rubble'], p, res=res, seed=seed)


# ---------------------------------------------------------------- factory

FX, FY, FH = 12.0, 18.0, 6.5
F_TW = FY / 4
F_ZR = FH + 0.15          # sawtooth roof sits on the cornice
F_CHIM = (-3.6, -5.76)
F_BAYS = 5
F_YP = [-FY / 2 + 0.3 + (FY - 0.6) * k / F_BAYS for k in range(F_BAYS + 1)]
F_YB = [-FY / 2 + 0.3 + (FY - 0.6) * (k + 0.5) / F_BAYS for k in range(F_BAYS)]


def factory(M):
    ext(M)
    out = [K.box('ffoot', (FX + 0.6, FY + 0.6, 0.4), (0, 0, -0.05), M['concrete_dark'], S),
           K.box('fplinth', (FX + 0.15, FY + 0.15, 0.9), (0, 0, 0.45), M['brick_dk'], S),
           K.box('fwalls', (FX, FY, FH - 0.1), (0, 0, 0.1 + (FH - 0.1) / 2), M['brick'], S),
           K.box('fcornice', (FX + 0.5, FY + 0.5, 0.35), (0, 0, FH), M['brick_dk'], S)]
    for s in (-1, 1):
        for k, y in enumerate(F_YP):
            out.append(K.box(f'fpil{s}{k}', (0.25, 0.6, FH - 0.9), (s * (FX / 2 + 0.125), y, 0.9 + (FH - 0.9) / 2), M['brick_dk'], S))
            out.append(K.box(f'fpcap{s}{k}', (0.34, 0.7, 0.18), (s * (FX / 2 + 0.17), y, FH - 0.2), M['brick_dk'], S))
    # Windows: five bays on the back, four on the front (the middle bay is the loading door).
    for i, y in enumerate(F_YB):
        out += window(f'fwb{i}', 'x', FX / 2, -1, y, 3.5, 2.3, 2.8, M, S, glass='fglass', archrise=0.5)
        if i != 2:
            out += window(f'fwf{i}', 'x', FX / 2, 1, y, 3.5, 2.3, 2.8, M, S, glass='fglass', archrise=0.5)
    # Big loading door on the front: leaf, ribs, steel frame, track.
    x0 = FX / 2
    out.append(K.box('fdoor', (0.14, 3.2, 3.6), (x0 + 0.07, 0, 2.9), M['dark'], S))
    for i, z in enumerate((2.3, 3.6)):
        out.append(K.box(f'fdrib{i}', (0.06, 3.2, 0.14), (x0 + 0.17, 0, z), M['steel_m'], S))
    for q in (-1, 1):
        out.append(K.box(f'fdpost{q}', (0.2, 0.25, 3.9), (x0 + 0.1, q * 1.72, 2.95), M['steel_m'], S))
    out.append(K.box('fdhead', (0.22, 3.7, 0.3), (x0 + 0.11, 0, 4.85), M['steel_m'], S))
    out.append(K.box('fdtrack', (0.14, 8.0, 0.12), (x0 + 0.2, 0, 5.15), M['steel_m'], S))
    # Sawtooth roof: slate slope rising toward -Y, glazed vertical face with bars.
    for i in range(4):
        y0 = FY / 2 - F_TW * i
        o = K.prism(f'ftooth{i}', [(0, 0), (F_TW, 0), (F_TW, 2.2), (0, 0.25)], FX - 0.4, 0.0, M['fslate'], S)
        out.append(place(o, (0, y0, F_ZR), (0, 0, -PI / 2)))
        yg = y0 - F_TW
        out.append(K.box(f'fglz{i}', (FX - 0.8, 0.1, 2.0), (0, yg - 0.04, F_ZR + 1.1), M['fglass'], S))
        out.append(K.box(f'fgtop{i}', (FX - 0.4, 0.14, 0.14), (0, yg - 0.05, F_ZR + 2.15), M['steel_m'], S))
        out.append(K.box(f'fgbot{i}', (FX - 0.4, 0.14, 0.2), (0, yg - 0.05, F_ZR + 0.1), M['steel_m'], S))
        for j in range(6):
            out.append(K.box(f'fgm{i}{j}', (0.1, 0.12, 2.0), (-5.0 + 2.0 * j, yg - 0.06, F_ZR + 1.1), M['steel_m'], S))
    out.append(K.box('fvent', (1.2, 1.2, 1.0), (2.4, 5.4, F_ZR + 1.9), M['dsheet'], S))
    out.append(K.box('fventcap', (1.5, 1.5, 0.1), (2.4, 5.4, F_ZR + 2.45), M['steel_m'], S))
    # Chimney: tapered brick shaft, collar, soot-black cap, brick base on the roof.
    cx, cy = F_CHIM
    out.append(K.box('fchbase', (2.0, 2.0, 0.7), (cx, cy, F_ZR + 0.5), M['brick_dk'], S))
    out.append(K.cyl('fchim', 0.95, 13.0, (cx, cy, 6.5), M['chimney'], S, r2=0.68, verts=10))
    out.append(K.cyl('fchcol', 0.86, 0.3, (cx, cy, 8.0), M['brick_dk'], S, verts=10))
    out.append(K.cyl('fchcap', 0.9, 0.5, (cx, cy, 12.75), M['chimney'], S, verts=10))
    return out


def factory_dress(M):
    ext(M)
    rnd = random.Random(21)
    x0 = FX / 2
    out = [K.box('fdock', (2.4, 7.0, 1.1), (x0 + 1.2, 0, 0.55), M['concrete'], D),
           K.box('fbump', (0.15, 7.2, 0.2), (x0 + 2.45, 0, 0.95), M['dark'], D),
           K.box('fsign', (0.1, 3.0, 0.5), (x0 + 0.1, 0, 5.55), M['boardg'], D)]
    for i, (y, s) in enumerate(((2.2, 1.0), (1.0, 0.8), (-1.6, 1.1))):
        out.append(crate(f'fcr{i}', x0 + 1.2, y, 1.1, s, rnd.uniform(-0.1, 0.1), M, D, dark=i == 1))
    out.append(crate('fcr3', x0 + 1.2, 2.2, 2.1, 0.8, 0.2, M, D, dark=True))
    out.append(crate('fcr4', x0 + 1.2, -1.6, 2.2, 0.7, -0.15, M, D))
    # Handcart: bed, two wheels, handle.
    cxh, cyh = x0 + 3.6, 2.6
    out.append(K.box('fcart', (1.4, 0.7, 0.1), (cxh, cyh, 0.55), M['plank'], D))
    for q in (-1, 1):
        out.append(K.cyl(f'fcw{q}', 0.3, 0.06, (cxh, cyh + q * 0.4, 0.3), M['steel_m'], D, rot=(PI / 2, 0, 0), verts=8))
    out.append(K.box('fchandle', (1.0, 0.06, 0.06), (cxh - 1.1, cyh, 0.8), M['timber'], D, rot=(0, 0.3, 0)))
    out.append(crate('fcartcr', cxh + 0.1, cyh, 0.6, 0.55, 0.1, M, D, dark=True))

    # Coal heap and drums behind the building (back = -X).
    def coal(x, y):
        r = ((x + 8.5) / 2.2) ** 2 + ((y - 4.5) / 1.8) ** 2
        return 1.5 * (1 - r) ** 0.8 if r < 1 else -1
    out.append(F.mound('fcoal', -10.8, -6.2, 2.6, 6.4, coal, M['coal'], D, res=0.45, seed=5))
    for i in range(6):
        out.append(drum(f'fdr{i}', -7.4 - (i // 3) * 0.75, -4.6 - (i % 3) * 0.8, 0, M, D, red=i == 4))
    out.append(drum('fdrl', -7.8, -7.4, 0, M, D, lying=0.3))
    return out


def factory_site(M):
    ext(M)
    return scaffold('fs', FX, FY, FH, M) + site_materials('fm', M, -FX / 2 - 2.4, -FY / 2 * 0.55)


def factory_ruin(M):
    ext(M)
    rnd = random.Random(41)
    out = [K.box('rffoot', (FX + 0.6, FY + 0.6, 0.4), (0, 0, -0.05), M['concrete_dark'], S),
           K.box('rffloor', (FX, FY, 0.25), (0, 0, 0.0), M['concrete_dark'], S)]
    out += stubs('rf', M, FX, FY, 0.5, 4.5, M['brick'], rnd)
    out.append(rubble_mound('rfmound', M, FX, FY, 3.0))
    out += debris('rf', M, FX, FY, 26, rnd)
    out += burnt('rf', M, FX, FY, 10, rnd)
    # Fallen sawtooth pieces and bent steel.
    for i, (loc, rot) in enumerate((((-1.0, 1.5, 1.0), (0.22, 0.12, -1.0)), ((1.5, -4.5, 0.7), (-0.18, 0.2, 0.5)))):
        o = K.prism(f'rftooth{i}', [(0, 0), (F_TW, 0), (F_TW, 2.2), (0, 0.25)], 5.5, 0.0, M['fslate'], S)
        out.append(place(o, loc, rot))
    for i in range(4):
        out.append(K.box(f'rfbeam{i}', (rnd.uniform(3.0, 5.5), 0.14, 0.3), (rnd.uniform(-3, 3), rnd.uniform(-6, 6), rnd.uniform(0.5, 1.4)), M['steel_m'], S,
                         rot=(rnd.uniform(-0.3, 0.3), rnd.uniform(-0.3, 0.3), rnd.uniform(0, PI))))
    # Chimney snapped at about 5 m: stump with a ragged top, fallen drum sections on the ground.
    cx, cy = F_CHIM
    out.append(K.cyl('rfchim', 0.95, 5.0, (cx, cy, 2.5), M['chimney'], S, r2=0.85, verts=10))
    for i in range(3):
        a = i * 2.1
        out.append(K.box(f'rfchj{i}', (0.5, 0.4, 0.55), (cx + math.cos(a) * 0.55, cy + math.sin(a) * 0.55, 5.15 + 0.1 * i), M['chimney'], S, rot=(0.1, 0.1, a)))
    for i, (dx, dy, a) in enumerate(((2.0, -2.5, 0.5), (-1.0, -3.8, 2.2))):
        out.append(K.cyl(f'rfchf{i}', 0.78, 2.4, (cx + dx, cy + dy, 0.75), M['chimney'], S, rot=(PI / 2 + rnd.uniform(-0.1, 0.1), 0, a), verts=10))
    return out


# ---------------------------------------------------------------- recruiting office

RX, RY, RH = 8.0, 11.0, 6.0
R_ZR = RH + 0.2
R_HIP = 3.0
R_POLE_X = RX / 2 + 3.4


def recruit(M):
    ext(M)
    x0 = RX / 2
    out = [K.box('rfoot', (RX + 0.5, RY + 0.5, 0.4), (0, 0, -0.05), M['concrete_dark'], S),
           K.box('rplinth', (RX + 0.2, RY + 0.2, 0.9), (0, 0, 0.45), M['ostone'], S),
           K.box('rwalls', (RX, RY, RH - 0.1), (0, 0, 0.1 + (RH - 0.1) / 2), M['render'], S),
           K.box('rcornice', (RX + 0.6, RY + 0.6, 0.35), (0, 0, RH + 0.05), M['ostone'], S)]
    # String course between the storeys.
    for s in (-1, 1):
        out.append(K.box(f'rsx{s}', (0.18, RY + 0.2, 0.22), (s * (x0 + 0.05), 0, 3.0), M['ostone'], S))
        out.append(K.box(f'rsy{s}', (RX + 0.2, 0.18, 0.22), (0, s * (RY / 2 + 0.05), 3.0), M['ostone'], S))
    # Windows. Front: upper storey only (portico, notice boards below); back and flanks: both storeys.
    for i, t in enumerate((-4.6, -2.9, 2.9, 4.6)):
        out += window(f'rwf{i}', 'x', x0, 1, t, 4.6, 1.1, 1.4, M, S, glass='oglass', shutters=True, frame='sign', sillmat='ostone')
    for zi, zc in enumerate((1.9, 4.6)):
        for i, t in enumerate((-4.125, -1.375, 1.375, 4.125)):
            out += window(f'rwb{zi}{i}', 'x', x0, -1, t, zc, 1.1, 1.4, M, S, glass='oglass', shutters=True, frame='sign', sillmat='ostone')
        for s in (-1, 1):
            for i, t in enumerate((-2.0, 2.0)):
                out += window(f'rws{zi}{s}{i}', 'y', RY / 2, s, t, zc, 1.1, 1.4, M, S, glass='oglass', shutters=True, frame='sign', sillmat='ostone')
    # Front door: leaf, fanlight, stone surround.
    out.append(K.box('rdoor', (0.14, 1.4, 2.4), (x0 + 0.07, 0, 1.5), M['dark'], S))
    out.append(K.box('rfan', (0.1, 1.2, 0.5), (x0 + 0.06, 0, 2.95), M['oglass'], S))
    for q in (-1, 1):
        out.append(K.box(f'rdpost{q}', (0.2, 0.22, 3.0), (x0 + 0.1, q * 0.81, 1.55), M['ostone'], S))
    out.append(K.box('rdhead', (0.22, 1.9, 0.25), (x0 + 0.11, 0, 3.15), M['ostone'], S))
    # Hipped tile roof and chimney.
    out.append(hip_roof('rroof', RX + 0.8, RY + 0.8, R_ZR, R_HIP, M['otile'], S))
    out.append(K.box('rchim', (0.9, 0.7, 2.0), (-1.6, -2.75, R_ZR + 2.25), M['brick'], S))
    out.append(K.box('rchcap', (1.1, 0.9, 0.2), (-1.6, -2.75, R_ZR + 3.35), M['ostone'], S))
    return out


def recruit_dress(M):
    ext(M)
    x0 = RX / 2
    out = [K.box('rstep1', (1.6, 3.4, 0.3), (x0 + 0.8, 0, 0.15), M['ostone'], D),
           K.box('rstep2', (0.5, 3.8, 0.15), (x0 + 1.85, 0, 0.075), M['ostone'], D)]
    for q in (-1, 1):
        out.append(K.cyl(f'rcol{q}', 0.2, 3.0, (x0 + 1.3, q * 1.2, 1.8), M['ostone'], D, verts=10))
        out.append(K.box(f'rcolb{q}', (0.55, 0.55, 0.15), (x0 + 1.3, q * 1.2, 0.375), M['ostone'], D))
        out.append(K.box(f'rcolc{q}', (0.55, 0.55, 0.15), (x0 + 1.3, q * 1.2, 3.225), M['ostone'], D))
    out.append(K.box('rentab', (1.4, 3.2, 0.35), (x0 + 1.0, 0, 3.45), M['ostone'], D))
    out.append(place(K.prism('rpedim', [(-1.7, 0.0), (1.7, 0.0), (0.0, 0.75)], 1.2, 0.0, M['ostone'], D), (x0 + 1.0, 0, 3.625), (0, 0, PI / 2)))
    # Blank signboard above the portico, notice boards with posters.
    out.append(K.box('rsignb', (0.12, 3.2, 0.6), (x0 + 0.1, 0, 5.0), M['boardg'], D))
    out.append(K.box('rsignp', (0.14, 2.6, 0.3), (x0 + 0.12, 0, 5.0), M['paper'], D))
    for q in (-1, 1):
        out.append(K.box(f'rnb{q}', (0.1, 1.6, 1.2), (x0 + 0.05, q * 3.6, 1.5), M['boardg'], D))
        out.append(K.box(f'rnp{q}a', (0.12, 0.7, 0.8), (x0 + 0.1, q * 3.6 - 0.35, 1.55), M['paper'], D))
        out.append(K.box(f'rnp{q}b', (0.12, 0.5, 0.6), (x0 + 0.1, q * 3.6 + 0.4, 1.65), M['paper2'], D))
    for q in (-1, 1):
        out += F.sandbag_wall(f'rbag{q}', [(x0 + 2.6, q * 2.2), (x0 + 2.6, q * 5.0)], 2, M, D, seed=5 + q)
    out.append(K.box('rbench', (0.4, 2.2, 0.08), (x0 + 3.2, 4.5, 0.45), M['timber'], D))
    for q in (-1, 1):
        out.append(K.box(f'rbleg{q}', (0.36, 0.08, 0.45), (x0 + 3.2, 4.5 + q * 0.9, 0.225), M['timber'], D))
    # Flag pole: base, shaft, finial. The game hangs the owner pennant at 8.1 m.
    out.append(K.box('rpbase', (0.5, 0.5, 0.3), (R_POLE_X, 0, 0.15), M['concrete'], D))
    out.append(K.cyl('rpole', 0.08, 8.5, (R_POLE_X, 0, 4.25), M['steel_m'], D, verts=6))
    out.append(K.sphere('rpball', 0.14, (R_POLE_X, 0, 8.6), M['steel_m'], D, segs=6, rings=4))
    return out


def recruit_site(M):
    ext(M)
    return scaffold('rs', RX, RY, RH, M) + site_materials('rm', M, -RX / 2 - 2.4, -RY / 2 * 0.6)


def recruit_ruin(M):
    ext(M)
    rnd = random.Random(51)
    out = [K.box('rrfoot', (RX + 0.5, RY + 0.5, 0.4), (0, 0, -0.05), M['concrete_dark'], S),
           K.box('rrfloor', (RX, RY, 0.25), (0, 0, 0.0), M['concrete_dark'], S)]
    out += stubs('rr', M, RX, RY, 0.45, 3.6, M['render'], rnd)
    out.append(rubble_mound('rrmound', M, RX, RY, 5.0, amp=0.7))
    out += debris('rr', M, RX, RY, 22, rnd, smax=0.8)
    out += burnt('rr', M, RX, RY, 9, rnd)
    # Roof section slid down on the rubble, bare rafters, toppled chimney, a standing column and a fallen one.
    out.append(K.box('rrroof', (5.0, 3.4, 0.2), (0.5, 1.2, 1.0), M['otile'], S, rot=(0.3, -0.2, 0.2)))
    out.append(K.box('rrroof2', (3.4, 2.6, 0.2), (-1.2, -2.6, 0.7), M['otile'], S, rot=(-0.25, 0.3, -0.3)))
    out.append(K.box('rrchim', (0.9, 0.7, 2.0), (2.2, -3.8, 0.45), M['brick'], S, rot=(0.2, 1.4, 0.4)))
    x0 = RX / 2
    out.append(K.cyl('rrcol', 0.2, 1.6, (x0 + 1.3, 1.2, 1.1), M['ostone'], S, verts=10))
    out.append(K.cyl('rrcolf', 0.2, 2.6, (x0 + 2.4, -1.5, 0.22), M['ostone'], S, rot=(PI / 2, 0, 0.6), verts=10))
    out.append(K.box('rrstep', (1.6, 3.4, 0.3), (x0 + 0.8, 0, 0.15), M['ostone'], S))
    return out


# ---------------------------------------------------------------- depot

DX, DY, DH = 11.0, 16.0, 4.6
D_RISE = 2.2
D_DOORS = (-3.6, 3.6)


def depot(M):
    ext(M)
    x0, y0 = DX / 2, DY / 2
    out = [K.box('dfoot', (DX + 0.4, DY + 0.4, 0.4), (0, 0, -0.05), M['concrete_dark'], S),
           K.box('dwalls', (DX, DY, DH - 0.1), (0, 0, 0.1 + (DH - 0.1) / 2), M['dboards'], S),
           K.box('dplate', (DX + 0.2, DY + 0.2, 0.2), (0, 0, DH - 0.05), M['timber'], S)]
    # Vertical battens: back, front (skipping the doors) and both gable ends.
    for i in range(9):
        t = -y0 + DY * i / 8
        out.append(K.box(f'dbk{i}', (0.08, 0.12, DH - 0.3), (-x0 - 0.04, t, 0.15 + (DH - 0.3) / 2), M['timber'], S))
        if not any(abs(t - d) < 2.0 for d in D_DOORS):
            out.append(K.box(f'dbf{i}', (0.08, 0.12, DH - 0.3), (x0 + 0.04, t, 0.15 + (DH - 0.3) / 2), M['timber'], S))
    for s in (-1, 1):
        for i in range(7):
            out.append(K.box(f'dbg{s}{i}', (0.12, 0.08, DH - 0.3), (-x0 + 0.5 + (DX - 1.0) * i / 6, s * (y0 + 0.04), 0.15 + (DH - 0.3) / 2), M['timber'], S))
    # Two big doors: leaf, frame, ledges, diagonal brace; one sliding rail above both.
    for k, y in enumerate(D_DOORS):
        out.append(K.box(f'ddoor{k}', (0.12, 3.4, 3.7), (x0 + 0.06, y, 2.0), M['plank'], S))
        for q in (-1, 1):
            out.append(K.box(f'ddp{k}{q}', (0.2, 0.22, 3.9), (x0 + 0.1, y + q * 1.8, 2.05), M['timber'], S))
        out.append(K.box(f'ddh{k}', (0.2, 3.8, 0.22), (x0 + 0.1, y, 4.0), M['timber'], S))
        for j, z in enumerate((0.6, 3.4)):
            out.append(K.box(f'ddl{k}{j}', (0.06, 3.2, 0.14), (x0 + 0.15, y, z), M['timber'], S))
        out.append(K.box(f'ddb{k}', (0.06, 0.14, 4.2), (x0 + 0.15, y, 2.0), M['timber'], S, rot=(-PI / 4, 0, 0)))
    out.append(K.box('drail', (0.12, 12.4, 0.1), (x0 + 0.22, 0, 4.25), M['steel_m'], S))
    # Gabled corrugated roof, ridge vent, gable infill boards and louvres.
    half = x0 + 0.6
    roof = K.prism('droof', [(-half, 0.0), (half, 0.0), (0.0, D_RISE)], DY - 0.2, 0.0, M['dsheet'], S)
    out.append(place(roof, (0, 0, DH + 0.1)))
    out.append(K.box('dridge', (1.2, DY * 0.8, 0.5), (0, 0, DH + 0.1 + D_RISE + 0.2), M['dsheet'], S))
    out.append(K.box('dridgecap', (1.7, DY * 0.8, 0.08), (0, 0, DH + 0.1 + D_RISE + 0.5), M['steel_m'], S))
    rise_at_wall = D_RISE * (1 - x0 / half)
    for s in (-1, 1):
        fill = K.prism(f'dgab{s}', [(-x0, 0.0), (x0, 0.0), (x0, rise_at_wall), (0.0, D_RISE - 0.05), (-x0, rise_at_wall)], 0.4, 0.0, M['dboards'], S)
        out.append(place(fill, (0, 0, DH + 0.1), (0, 0, 0)))
        # prism extrudes across Y: shift it to the gable end
        fill.data.transform(Matrix.Translation((0, s * (y0 - 0.1), 0)))
        out.append(K.box(f'dlouv{s}', (1.0, 0.1, 0.7), (0, s * (y0 + 0.1), DH + 0.9), M['slit'], S))
    return out


def depot_dress(M):
    ext(M)
    rnd = random.Random(61)
    x0, y0 = DX / 2, DY / 2
    out = []

    def stack(pfx, x, y, n):
        for i in range(n):
            out.append(crate(f'{pfx}{i}', x + (i % 2) * 1.15, y - (i // 2 % 2) * 1.15, (i // 4) * 1.0, 1.05, (i % 2) * 0.08, M, D, dark=i % 3 == 0))
    stack('dcs1', x0 - 3.2, y0 + 2.6, 7)
    stack('dcs2', -x0 + 0.6, -y0 - 1.4, 5)
    for i in range(9):
        out.append(drum(f'ddr{i}', -x0 - 1.4 - (i % 3) * 0.72, 4.8 - (i // 3) * 0.72, 0, M, D, red=i == 4))
    for i in range(3):
        out.append(drum(f'ddl{i}', x0 - 1.5 - i * 1.0, -y0 - 1.2, 0, M, D, lying=PI / 2 + 0.1 * i))
    # Loading ramps before the doors.
    for k, y in enumerate(D_DOORS):
        out.append(K.prism(f'dramp{k}', [(x0, 0.0), (x0 + 2.6, 0.0), (x0, 0.55)], 3.4, y, M['plank'], D))

    # Tarpaulined dump on a pallet base.
    def dump(x, y):
        d = max(abs(x + 8.3) / 2.1, abs(y + 3.52) / 1.7)
        return 1.8 * (1 - d) ** 0.9 if d < 1 else -1
    out.append(K.box('dpallet', (4.4, 3.6, 0.25), (-x0 - 2.8, -3.52, 0.125), M['timber'], D))
    out.append(F.mound('dtarp', -10.5, -6.1, -5.3, -1.7, dump, M['tarp'], D, res=0.45, seed=9))
    out.append(K.box('dsign', (0.1, 4.0, 0.5), (x0 + 0.12, 0, 5.1), M['boardg'], D))
    return out


def depot_site(M):
    ext(M)
    return scaffold('ds', DX, DY, DH, M) + site_materials('dm', M, -DX / 2 - 2.4, -DY / 2 * 0.5)


def depot_ruin(M):
    ext(M)
    rnd = random.Random(71)
    x0, y0 = DX / 2, DY / 2
    out = [K.box('rdfoot', (DX + 0.4, DY + 0.4, 0.4), (0, 0, -0.05), M['concrete_dark'], S),
           K.box('rdfloor', (DX, DY, 0.2), (0, 0, 0.0), M['dboards'], S)]
    out += stubs('rd', M, DX, DY, 0.3, 2.8, M['dboards'], rnd)
    out.append(rubble_mound('rdmound', M, DX, DY, 7.0, amp=0.5))
    out += debris('rd', M, DX, DY, 16, rnd, smax=0.7)
    out += burnt('rd', M, DX, DY, 14, rnd)
    # Fallen roof: warped corrugated sheets and rafters.
    for i, (loc, rot) in enumerate((((-1.5, 2.5, 1.2), (0.4, 0.15, 0.1)), ((1.8, -3.0, 0.9), (-0.35, 0.2, -0.2)), ((0.0, 6.0, 0.6), (0.2, -0.3, 0.4)),
                                    ((-2.0, -6.2, 0.5), (-0.1, 0.35, 0.8)), ((2.5, 3.5, 0.4), (0.15, 0.1, -0.6)))):
        out.append(K.box(f'rdsh{i}', (4.2, 2.6, 0.06), loc, M['dsheet'], S, rot=rot))
    for i in range(5):
        out.append(K.box(f'rdraf{i}', (0.12, 0.16, rnd.uniform(4.0, 6.0)), (rnd.uniform(-3, 3), rnd.uniform(-6, 6), rnd.uniform(0.6, 1.4)), M['char'], S,
                         rot=(rnd.uniform(-0.3, 0.3), rnd.uniform(1.0, 1.4), rnd.uniform(0, PI))))
    # Door frame standing at the front.
    for q in (-1, 1):
        out.append(K.box(f'rddp{q}', (0.2, 0.22, 3.4), (x0 + 0.1, D_DOORS[1] + q * 1.8, 1.7), M['timber'], S))
    return out


# ---------------------------------------------------------------- build

KINDS = {
    'factory': dict(build=factory, dress=factory_dress, site=factory_site, ruin=factory_ruin, wall=FH, top=13.0, slab=SLAB),
    'recruit': dict(build=recruit, dress=recruit_dress, site=recruit_site, ruin=recruit_ruin, wall=RH, top=9.6, slab=SLAB),
    'depot': dict(build=depot, dress=depot_dress, site=depot_site, ruin=depot_ruin, wall=DH, top=DH + D_RISE + 0.8, slab=SLAB),
}


if __name__ == '__main__':
    import make_forts as MF
    MF.build('econ', KINDS)
