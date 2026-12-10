"""
Helpers shared by make_works.py (5.0 trains and fortifications, stage 2): materials on top of
fortkit, sandbag lines and arcs, props and formwork, wire rings, rubble, ruins, sheds, brick
blocks, windows, scaffolds and yard dressing. Split out of make_works.py to keep files short.
"""
import math
import os
import random
import sys

import bmesh
from mathutils import Matrix

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', 'buildings'))
import fortkit as F  # noqa: E402
from fortkit import K  # noqa: E402
import make_econ as ME  # noqa: E402

S, D, X = F.STRUCT, F.DRESS, F.SITE
PI = math.pi
SLAB = 0.15
place = ME.place
wbox = ME.wbox


# ---------------------------------------------------------------- materials and helpers

def ext(M):
    """Economy materials (make_econ) plus the few the works need."""
    ME.ext(M)
    M.setdefault('netolive', F.flat('netolive', (0.13, 0.15, 0.07), 0.95))
    M.setdefault('netbrown', F.flat('netbrown', (0.21, 0.145, 0.075), 0.95))
    M.setdefault('ammo', F.flat('ammo', (0.14, 0.16, 0.09), 0.6))
    M.setdefault('redsign', F.flat('redsign', (0.45, 0.07, 0.05), 0.6))
    M.setdefault('wirem', F.flat('wirem', (0.12, 0.11, 0.1), 0.5))
    return M


def shift(objs, dx, dy, dz=0.0):
    """Move objects' mesh data (they sit at the origin)."""
    for o in objs:
        place(o, (dx, dy, dz))
    return objs


BAG = (0.7, 0.44, 0.3)


def bag(name, x, y, z0, ang, M, p, alt=False, size=BAG):
    """Sandbag: a plain tapered box (no bevel, 12 triangles)."""
    return K.box(name, size, (x, y, z0 + size[2] / 2), M['bag2' if alt else 'bag'], p, rot=(0, 0, ang), taper=(0.86, 0.8))


def bag_line(pfx, pts, courses, M, p, seed=3, size=BAG):
    rnd = random.Random(seed)
    out = []
    sp = size[0] * 0.97
    for c in range(courses):
        off = sp / 2 if c % 2 else 0.0
        for k in range(len(pts) - 1):
            (ax, ay), (bx, by) = pts[k], pts[k + 1]
            L = math.hypot(bx - ax, by - ay)
            ang = math.atan2(by - ay, bx - ax)
            n = max(1, int((L - off) / sp))
            for i in range(n):
                t = (off + sp / 2 + i * sp) / L
                if t > 1:
                    break
                out.append(bag(f'{pfx}{c}_{k}_{i}', ax + (bx - ax) * t + rnd.uniform(-0.03, 0.03), ay + (by - ay) * t + rnd.uniform(-0.03, 0.03),
                               c * size[2] * 0.95, ang + rnd.uniform(-0.06, 0.06), M, p, alt=rnd.random() < 0.4, size=size))
    return out


def bag_arc(pfx, r, a0, a1, courses, M, p, seed=3, size=BAG):
    rnd = random.Random(seed)
    out = []
    sp = size[0] * 0.97
    for c in range(courses):
        off = sp / 2 if c % 2 else 0.0
        n = int((r * (a1 - a0) - off) / sp)
        for i in range(n):
            a = a0 + (off + sp / 2 + i * sp) / r
            out.append(bag(f'{pfx}{c}_{i}', math.cos(a) * r, math.sin(a) * r, c * size[2] * 0.95, a + PI / 2 + rnd.uniform(-0.04, 0.04), M, p,
                           alt=rnd.random() < 0.4, size=size))
    return out


def props(pfx, ax, s, n, ts, M, p=X, L=1.1, th=0.7):
    """Raking props: foot out on the ground, head against the face at coordinate s*|n| (kept short so they
    stay within the 1 m margin)."""
    h, v = L * math.sin(th), L * math.cos(th)
    nc = s * (abs(n) + 0.05 + h / 2)
    out = []
    for i, t in enumerate(ts):
        if ax == 'x':
            out.append(K.box(f'{pfx}{i}', (0.09, 0.09, L), (nc, t, v / 2), M['timber'], p, rot=(0, -s * th, 0)))
        else:
            out.append(K.box(f'{pfx}{i}', (0.09, 0.09, L), (t, nc, v / 2), M['timber'], p, rot=(s * th, 0, 0)))
    return out


def formwork(pfx, ax, s, n, t0, t1, h, M, p=X):
    """Shutter boards over the tangent range t0..t1 on the face at s*|n|, with vertical wales."""
    k = max(1, round((t1 - t0) / 2.4))
    seg = (t1 - t0) / k
    out = []
    for i in range(k):
        out.append(wbox(f'{pfx}f{i}', ax, s * (abs(n) + 0.03), t0 + seg * (i + 0.5), 0.1 + h / 2, 0.05, seg * 0.96, h, M['plank'], p))
    for i in range(k + 1):
        out.append(wbox(f'{pfx}w{i}', ax, s * (abs(n) + 0.09), t0 + seg * i, 0.1 + h / 2, 0.08, 0.08, h + 0.1, M['timber'], p))
    return out


def stock(pfx, M, x, y):
    """Compact site stock: two brick pallets, a plank stack, cement sacks."""
    out = []
    for i in range(2):
        out.append(K.box(f'{pfx}pal{i}', (1.2, 1.0, 0.12), (x, y + i * 1.2, 0.06), M['timber'], X))
        out.append(K.box(f'{pfx}brk{i}', (1.0, 0.85, 0.8), (x, y + i * 1.2, 0.52), M['brick'], X))
    for i in range(4):
        out.append(F.plank(f'{pfx}stk{i}', (2.4, 0.28, 0.05), (x, y - 1.2, 0.03 + i * 0.05), M, X, rot=(0, 0, 0.04 * i)))
    for i in range(4):
        out.append(K.box(f'{pfx}sck{i}', (0.5, 0.36, 0.16), (x + 1.3 + (i % 2) * 0.52, y + 0.2, 0.08 + (i // 2) * 0.16), M['sign'], X, taper=(0.86, 0.8)))
    return out


def ring_wire(pfx, r, n, M, p=D, zs=(0.55, 1.0), h=1.35, a0=0.0):
    """Barbed-wire picket ring: n posts at radius r, strands as thin boxes between them."""
    out = []
    pts = [(math.cos(a0 + 2 * PI * k / n) * r, math.sin(a0 + 2 * PI * k / n) * r) for k in range(n)]
    for k, (x, y) in enumerate(pts):
        out.append(K.cyl(f'{pfx}p{k}', 0.04, h, (x, y, h / 2), M['timber'], p, verts=5))
    for k in range(n):
        (ax, ay), (bx, by) = pts[k], pts[(k + 1) % n]
        L = math.hypot(bx - ax, by - ay)
        ang = math.atan2(by - ay, bx - ax)
        for j, z in enumerate(zs):
            out.append(K.box(f'{pfx}s{k}_{j}', (L, 0.016, 0.016), ((ax + bx) / 2, (ay + by) / 2, z), M['wirem'], p, rot=(0, 0, ang)))
    return out


def torus(name, R, r, mat, p, loc, segs=12, rsegs=5, rot=(0, 0, 0)):
    bm = bmesh.new()
    rows = []
    for i in range(segs):
        a = 2 * PI * i / segs
        rows.append([bm.verts.new(((R + r * math.cos(b)) * math.cos(a), (R + r * math.cos(b)) * math.sin(a), r * math.sin(b)))
                     for b in (2 * PI * j / rsegs for j in range(rsegs))])
    for i in range(segs):
        for j in range(rsegs):
            i1, j1 = (i + 1) % segs, (j + 1) % rsegs
            bm.faces.new((rows[i][j], rows[i1][j], rows[i1][j1], rows[i][j1]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    K._xform(bm, loc, rot)
    return K._finish(K._obj_from_bm(name, bm), mat, p, smooth_angle=60.0)


def net_grid(name, x0, x1, y0, y1, n, zfn, thick, mat, p):
    """Thin sagging slab over a rectangle: top grid facing up, bottom grid (thick lower) facing down."""
    bm = bmesh.new()
    top = [[bm.verts.new((x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * j / n, zfn(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * j / n))) for j in range(n + 1)] for i in range(n + 1)]
    bot = [[bm.verts.new((v.co.x, v.co.y, v.co.z - thick)) for v in row] for row in top]
    for i in range(n):
        for j in range(n):
            bm.faces.new((top[i][j], top[i + 1][j], top[i + 1][j + 1], top[i][j + 1]))
            bm.faces.new((bot[i][j + 1], bot[i + 1][j + 1], bot[i + 1][j], bot[i][j]))
    return K._finish(K._obj_from_bm(name, bm), mat, p, smooth_angle=70.0)


def stubs(pfx, M, w, d, t, hmax, mat, rnd, seg=3.2, p=S):
    """Broken wall stubs of uneven height round a w x d footprint (centred on the origin)."""
    out = []
    walls = (('x', w / 2 - t / 2, d), ('x', -w / 2 + t / 2, d), ('y', d / 2 - t / 2, w - 2 * t), ('y', -d / 2 + t / 2, w - 2 * t))
    for k, (ax, pos, L) in enumerate(walls):
        n = max(2, int(L / seg))
        sg = L / n
        for i in range(n):
            if rnd.random() < 0.15 and not (k == 1 and i == 0):
                continue
            h = hmax if (k == 1 and i == 0) else hmax * rnd.uniform(0.2, 1.0)
            ln = sg * rnd.uniform(0.8, 0.97)
            c = -L / 2 + sg * (i + 0.5)
            o = wbox(f'{pfx}st{k}_{i}', ax, pos, c, 0.1 + h / 2, t, ln, h, mat, p)
            place(o, (0, 0, 0), (rnd.uniform(-0.03, 0.03), rnd.uniform(-0.03, 0.03), 0))
            out.append(o)
            if h > hmax * 0.7 and rnd.random() < 0.6:
                out.append(wbox(f'{pfx}jg{k}_{i}', ax, pos, c + rnd.uniform(-0.3, 0.3), 0.1 + h + 0.2, t * 0.85, ln * 0.45, rnd.uniform(0.3, 0.6), mat, p))
    return out


def scatter(pfx, M, cx, cy, w, d, n, rnd, smax=0.8, mats=('rubble',), p=S):
    """Rubble blocks strewn inside the w x d box at (cx, cy)."""
    out = []
    for i in range(n):
        s = rnd.uniform(0.3, smax)
        mx, my = max(0.0, w / 2 - s * 0.8), max(0.0, d / 2 - s * 0.8)
        out.append(K.box(f'{pfx}rb{i}', (s, s * rnd.uniform(0.6, 1.2), s * 0.6), (cx + rnd.uniform(-mx, mx), cy + rnd.uniform(-my, my), s * 0.22),
                         M[mats[i % len(mats)]], p, rot=(rnd.uniform(-0.5, 0.5), rnd.uniform(-0.5, 0.5), rnd.uniform(0, 3))))
    return out


def charred(pfx, M, cx, cy, w, d, n, rnd, lmax=3.5, p=S):
    """Charred timbers lying inside the box (yaw only, so they cannot poke out)."""
    out = []
    for i in range(n):
        L = min(rnd.uniform(1.6, lmax), min(w, d) * 0.9)
        yaw = rnd.uniform(0, PI)
        ex = abs(math.cos(yaw)) * L / 2 + 0.15
        ey = abs(math.sin(yaw)) * L / 2 + 0.15
        mx, my = max(0.0, w / 2 - ex), max(0.0, d / 2 - ey)
        out.append(K.box(f'{pfx}tb{i}', (L, rnd.uniform(0.12, 0.22), rnd.uniform(0.12, 0.22)), (cx + rnd.uniform(-mx, mx), cy + rnd.uniform(-my, my), rnd.uniform(0.3, 0.9)),
                         M['char'], p, rot=(rnd.uniform(-0.1, 0.1), rnd.uniform(-0.15, 0.15), yaw)))
    return out


def rubble_heap(name, M, cx, cy, w, d, seed, amp=0.7, res=1.2, mat='rubble', p=S):
    """Coarse rubble layer over a w x d building, tapering off 1 m beyond its edge."""
    def hf(x, y):
        dd = max(abs(x - cx) - w / 2, abs(y - cy) - d / 2, 0.0)
        if dd > 1.0:
            return -1
        return (0.25 + amp * 0.5 * (1 + math.sin(x * 0.9 + seed) * math.cos(y * 0.7 + seed * 1.3))) * (1 - dd)
    return F.mound(name, cx - w / 2 - 1.0, cx + w / 2 + 1.0, cy - d / 2 - 1.0, cy + d / 2 + 1.0, hf, M[mat], p, res=res, seed=seed)


def ruin_block(pfx, M, cx, cy, w, d, t, hmax, wallmat, rnd, seed, nrub=8, nchar=3, roofmat=None, nroof=2, res=1.2, seg=3.2, nstump=True):
    """One ruined building: broken floor slab, wall stubs, rubble heap and blocks, charred timbers, fallen roof pieces."""
    out = [K.box(f'{pfx}fl', (w + 0.4, d + 0.4, 0.25), (cx, cy, 0.0), M['concrete_dark'], S)]
    if nstump:
        out += shift(stubs(pfx, M, w, d, t, hmax, M[wallmat], rnd, seg=seg), cx, cy)
    out.append(rubble_heap(f'{pfx}hp', M, cx, cy, w, d, seed, res=res))
    out += scatter(f'{pfx}s', M, cx, cy, w, d, nrub, rnd)
    out += charred(f'{pfx}c', M, cx, cy, w, d, nchar, rnd)
    for i in range(nroof if roofmat else 0):
        sw, sd = w * 0.5, d * 0.4
        out.append(K.box(f'{pfx}rs{i}', (sw, sd, 0.07), (cx + rnd.uniform(-w, w) * 0.15, cy + rnd.uniform(-d, d) * 0.15, 0.7 + 0.3 * i), M[roofmat], S,
                         rot=(rnd.uniform(-0.3, 0.3), rnd.uniform(-0.3, 0.3), rnd.uniform(0, PI))))
    return out


def chimney(pfx, x, y, h, r1, r2, M, p=S):
    """Tapered brick stack on a square base with a collar and a soot-black cap; top at exactly h."""
    return [K.box(f'{pfx}b', (r1 * 2.5, r1 * 2.5, 1.0), (x, y, 0.5), M['brick_dk'], p),
            K.cyl(f'{pfx}s', r1, h - 0.5, (x, y, 1.0 + (h - 1.5) / 2 - 0.0), M['chimney'], p, r2=r2, verts=10),
            K.cyl(f'{pfx}c', r2 * 1.12, 0.3, (x, y, h - 1.6), M['brick_dk'], p, verts=10),
            K.cyl(f'{pfx}t', r2 * 1.2, 0.45, (x, y, h - 0.225), M['chimney'], p, verts=10)]


def gable(name, cx, cy, z, span, length, rise, over, mat, p, ridge='y'):
    """Solid gable roof: ridge along y (span across x) or along x (span across y)."""
    a = span / 2 + over
    o = K.prism(name, [(-a, 0.0), (a, 0.0), (0.0, rise)], length + 2 * over, 0.0, mat, p)
    return place(o, (cx, cy, z), (0, 0, 0 if ridge == 'y' else PI / 2))


def shed(pfx, cx, cy, w, d, h, wallmat, roofmat, M, p=S, roof='gable', rise=1.1, boards=True, doory=0.0):
    """Small shed: footing, walls to h, plate, gable (ridge along y) or monopitch (high side -x) roof, door on +x,
    corner trims, optional vertical battens, two side windows."""
    out = [K.box(f'{pfx}ft', (w + 0.4, d + 0.4, 0.4), (cx, cy, -0.05), M['concrete_dark'], p),
           K.box(f'{pfx}wl', (w, d, h - 0.1), (cx, cy, 0.1 + (h - 0.1) / 2), M[wallmat], p),
           K.box(f'{pfx}pl', (w + 0.12, d + 0.12, 0.16), (cx, cy, h - 0.05), M['timber'], p)]
    a = w / 2 + 0.25
    if roof == 'gable':
        out.append(gable(f'{pfx}rf', cx, cy, h + 0.03, w, d, rise, 0.25, M[roofmat], p))
        out.append(K.box(f'{pfx}rg', (0.3, d + 0.6, 0.08), (cx, cy, h + 0.03 + rise + 0.03), M['steel_m'], p))
    else:
        o = K.prism(f'{pfx}rf', [(-a, 0.0), (a, 0.0), (a, 0.3), (-a, rise)], d + 0.5, 0.0, M[roofmat], p)
        out.append(place(o, (cx, cy, h + 0.03)))
    for sx in (-1, 1):
        for sy in (-1, 1):
            out.append(K.box(f'{pfx}ct{sx}{sy}', (0.14, 0.14, h), (cx + sx * (w / 2), cy + sy * (d / 2), h / 2), M['timber'], p))
    if boards:
        for sy in (-1, 1):
            for i in range(max(2, int(w / 1.5))):
                out.append(K.box(f'{pfx}bx{sy}{i}', (0.1, 0.04, h - 0.3), (cx - w / 2 + 0.6 + i * (w - 1.2) / max(1, int(w / 1.5) - 1), cy + sy * (d / 2 + 0.02), 0.15 + (h - 0.3) / 2), M['timber'], p))
    # door on the +x face
    xf = cx + w / 2
    out.append(K.box(f'{pfx}dr', (0.1, 1.5, 2.3), (xf + 0.05, cy + doory, 1.25), M['dark'], p))
    out.append(K.box(f'{pfx}dh', (0.14, 1.9, 0.18), (xf + 0.07, cy + doory, 2.5), M['timber'], p))
    for q in (-1, 1):
        out.append(K.box(f'{pfx}dp{q}', (0.14, 0.16, 2.4), (xf + 0.07, cy + doory + q * 0.9, 1.3), M['timber'], p))
    for q in (-1, 1):
        out += shift(ME.window(f'{pfx}wn{q}', 'y', d / 2, q, 0.0, 2.0, 1.0, 0.7, M, p, glass='fglass', sill=False, frame='timber'), cx - w / 5, cy)
    return out


def brick_block(pfx, cx, cy, w, d, h, M, p=S, brick='brick', trim='brick_dk', pil_step=3.4, pil_y=True, pil_x=False):
    """Brick building body: footing, plinth, walls to h, cornice and pilasters on the long faces (y faces)."""
    out = [K.box(f'{pfx}ft', (w + 0.5, d + 0.5, 0.4), (cx, cy, -0.05), M['concrete_dark'], p),
           K.box(f'{pfx}pn', (w + 0.14, d + 0.14, 0.8), (cx, cy, 0.4), M[trim], p),
           K.box(f'{pfx}wl', (w, d, h - 0.1), (cx, cy, 0.1 + (h - 0.1) / 2), M[brick], p),
           K.box(f'{pfx}cn', (w + 0.4, d + 0.4, 0.3), (cx, cy, h - 0.05), M[trim], p)]
    if pil_y:
        n = max(2, round(w / pil_step))
        for k in range(n + 1):
            x = cx - w / 2 + 0.3 + (w - 0.6) * k / n
            for sy in (-1, 1):
                out.append(K.box(f'{pfx}pl{sy}_{k}', (0.5, 0.2, h - 1.1), (x, cy + sy * (d / 2 + 0.1), 0.8 + (h - 1.1) / 2), M[trim], p))
    if pil_x:
        n = max(2, round(d / pil_step))
        for k in range(n + 1):
            y = cy - d / 2 + 0.3 + (d - 0.6) * k / n
            for sx in (-1, 1):
                out.append(K.box(f'{pfx}px{sx}_{k}', (0.2, 0.5, h - 1.1), (cx + sx * (w / 2 + 0.1), y, 0.8 + (h - 1.1) / 2), M[trim], p))
    return out


def windows(pfx, cx, cy, w, d, zc, ww, wh, ys, xs, M, p=S, glass='fglass', arch=0.35, xfaces=(-1, 1), sill=True):
    """Windows on the long (+-y) faces at x offsets `ys`, and on the +-x faces at y offsets `xs`."""
    out = []
    for sy in (-1, 1):
        for i, t in enumerate(ys):
            out += shift(ME.window(f'{pfx}y{sy}{i}', 'y', d / 2, sy, t, zc, ww, wh, M, p, glass=glass, archrise=arch, sill=sill), cx, cy)
    for sx in xfaces:
        for i, t in enumerate(xs):
            out += shift(ME.window(f'{pfx}x{sx}{i}', 'x', w / 2, sx, t, zc, ww, wh, M, p, glass=glass, archrise=arch, sill=sill), cx, cy)
    return out


def scaffold_x(pfx, cx, cy, w, d, h, M, p=X, gap=0.8):
    """Timber pole scaffold along the +x face only (poles gap m out, platforms inside): stays 0.9 m outside the wall."""
    xw = cx + w / 2
    xp = xw + gap
    n = max(2, round(d / 2.6))
    step = d / n
    top = h + 1.0
    out = [K.cyl(f'{pfx}p{i}', 0.06, top, (xp, cy - d / 2 + step * i, top / 2), M['timber'], p, verts=6) for i in range(n + 1)]
    levels = max(1, int((h - 0.2) // 2.0))
    for lv in range(1, levels + 1):
        z = lv * 2.0
        out.append(K.box(f'{pfx}pl{lv}', (0.7, d + 0.2, 0.06), (xw + 0.42, cy, z), M['plank'], p))
        out.append(K.box(f'{pfx}lg{lv}', (0.08, d + 0.2, 0.08), (xp, cy, z - 0.1), M['timber'], p))
        out.append(K.box(f'{pfx}rl{lv}', (0.06, d + 0.2, 0.06), (xp, cy, z + 1.0), M['timber'], p))
    zb = levels * 2.0
    out.append(K.box(f'{pfx}br', (0.06, 0.06, math.hypot(step, zb)), (xp + 0.06, cy - d / 2 + step * 1.5, zb / 2), M['timber'], p, rot=(-math.atan2(step, zb), 0, 0)))
    out += ME.ladder(f'{pfx}ld', xw + 0.8, xw + 0.3, cy + d * 0.25, zb + 0.1, M, p)
    return out


def frame_posts(pfx, cx, cy, w, d, h, M, p=X, n=2):
    """Half-raised timber frame for a shed: posts, a top plate and rafters."""
    out = []
    for i in range(n + 1):
        for sy in (-1, 1):
            out.append(K.box(f'{pfx}po{i}{sy}', (0.14, 0.14, h), (cx - w / 2 + w * i / n, cy + sy * d / 2, h / 2), M['timber'], p))
    for sy in (-1, 1):
        out.append(K.box(f'{pfx}pt{sy}', (w + 0.2, 0.12, 0.12), (cx, cy + sy * d / 2, h), M['timber'], p))
    for i in range(n + 1):
        out.append(K.box(f'{pfx}tie{i}', (0.1, d, 0.1), (cx - w / 2 + w * i / n, cy, h + 0.05), M['plank'], p))
    return out


def crates(pfx, cx, cy, n, M, p, rnd, s=0.95):
    out = []
    for i in range(n):
        out.append(ME.crate(f'{pfx}{i}', cx + (i % 2) * (s + 0.1), cy + (i // 2 % 2) * (s + 0.1), (i // 4) * s * 0.95, s, rnd.uniform(-0.1, 0.1), M, p, dark=i % 3 == 0))
    return out


def ruts(pfx, x0, x1, ys, M, p=D):
    return [K.box(f'{pfx}{i}', (x1 - x0, 0.28, 0.04), ((x0 + x1) / 2, y, 0.02), M['bare'], p) for i, y in enumerate(ys)]


def cart(pfx, x, y, M, p=D):
    out = [K.box(f'{pfx}bd', (1.4, 0.7, 0.1), (x, y, 0.55), M['plank'], p)]
    for q in (-1, 1):
        out.append(K.cyl(f'{pfx}w{q}', 0.3, 0.06, (x, y + q * 0.4, 0.3), M['steel_m'], p, rot=(PI / 2, 0, 0), verts=8))
    out.append(K.box(f'{pfx}hd', (1.0, 0.06, 0.06), (x - 1.1, y, 0.8), M['timber'], p, rot=(0, 0.3, 0)))
    out.append(ME.crate(f'{pfx}cr', x + 0.1, y, 0.6, 0.55, 0.1, M, p, dark=True))
    return out


def heap(name, x, y, r, hgt, M, mat, p=D, seed=1):
    def f(px, py):
        q = ((px - x) ** 2 + (py - y) ** 2) / r ** 2
        return hgt * (1 - q) ** 0.8 if q < 1 else -1
    return F.mound(name, x - r, x + r, y - r, y + r, f, M[mat], p, res=0.5, seed=seed)
