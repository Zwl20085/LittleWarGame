"""
Helpers shared by make_works.py (5.0 trains and fortifications, stage 2): materials on top of
fortkit, sandbag lines and arcs, props and formwork, wire rings, nets and rubble. Split out of
make_works.py to keep files short.
"""
import math
import os
import random
import sys

import bmesh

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


def scatter(pfx, M, cx, cy, w, d, n, rnd, smax=0.8, mats=('rubble',), p=S):
    """Rubble blocks strewn inside the w x d box at (cx, cy)."""
    out = []
    for i in range(n):
        s = rnd.uniform(0.3, smax)
        mx, my = max(0.0, w / 2 - s * 0.8), max(0.0, d / 2 - s * 0.8)
        out.append(K.box(f'{pfx}rb{i}', (s, s * rnd.uniform(0.6, 1.2), s * 0.6), (cx + rnd.uniform(-mx, mx), cy + rnd.uniform(-my, my), s * 0.22),
                         M[mats[i % len(mats)]], p, rot=(rnd.uniform(-0.5, 0.5), rnd.uniform(-0.5, 0.5), rnd.uniform(0, 3))))
    return out


def rubble_heap(name, M, cx, cy, w, d, seed, amp=0.7, res=1.2, mat='rubble', p=S):
    """Coarse rubble layer over a w x d building, tapering off 1 m beyond its edge."""
    def hf(x, y):
        dd = max(abs(x - cx) - w / 2, abs(y - cy) - d / 2, 0.0)
        if dd > 1.0:
            return -1
        return (0.25 + amp * 0.5 * (1 + math.sin(x * 0.9 + seed) * math.cos(y * 0.7 + seed * 1.3))) * (1 - dd)
    return F.mound(name, cx - w / 2 - 1.0, cx + w / 2 + 1.0, cy - d / 2 - 1.0, cy + d / 2 + 1.0, hf, M[mat], p, res=res, seed=seed)
