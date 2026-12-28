"""
Lofted figure parts for the soldier (6.2 model): closed tubes through elliptical rings, built separately for every
level of detail (fewer sides, fewer rings) on one fixed UV layout, so the levels share the atlas and no level is a
decimated copy of another. Each part is skinned by its own rule (two rig segments and a weight per vertex) and painted
straight into its rectangle of the atlas with numpy (soldier_paint.py).

A ring is (centre, axis u, axis v, radius u, radius v, coarsest level, squareness, tilt): the ring's angle runs from
+u towards +v, `tilt` lifts its front (+u) along the part's axis, squareness 2 is an ellipse, more is boxier.
"""
import math

import bpy
import numpy as np
from mathutils import Vector

X, Y = Vector((1, 0, 0)), Vector((0, 1, 0))


class Ring:
    def __init__(self, c, ru, rv, lod=2, u=X, v=Y, sq=2.0, tilt=0.0, push=None):
        self.c, self.ru, self.rv, self.lod, self.u, self.v, self.sq, self.tilt = Vector(c), ru, rv, lod, u, v, sq, tilt
        self.push = push  # angle -> extra radius (nose, toe cap, heel)

    def point(self, a, grow=1.0):
        c, s = math.cos(a), math.sin(a)
        k = (abs(c) ** self.sq + abs(s) ** self.sq) ** (-1.0 / self.sq)
        e = self.push(a) if self.push else 0.0
        return self.c + self.u * (c * (k * self.ru * grow + e)) + self.v * (s * (k * self.rv * grow + e)) + self.u.cross(self.v) * (self.tilt * c)


class Loft:
    """`sides` per level; `rect` = (x, y, w, h) in atlas pixels; `weigh(point) -> (segment, segment, weight)`."""

    def __init__(self, name, rings, sides, rect, weigh, paint=None, cap=(True, True), var=None, lod=3, fill=True, far_cap=False):
        self.name, self.rings, self.sides, self.rect, self.weigh, self.paint = name, rings, sides, rect, weigh, paint
        self.far_cap = far_cap
        self.start = math.pi  # the seam: at the back (under the boot)
        self.cap, self.var, self.lod, self.fill = cap, var, lod, fill  # (lod: the coarsest level that has the part)
        d = [0.0]
        for a, b in zip(rings, rings[1:]):
            d.append(d[-1] + max(0.004, (b.c - a.c).length + 0.5 * abs(b.ru - a.ru) + 0.5 * abs(b.rv - a.rv)))
        self.t = [x / d[-1] for x in d]

    def build(self, level, atlas, inset=3.0, shift=0.0, mirror=False):
        """`mirror`: read the rectangle from right to left (a right limb wears the left one's paint, inside to inside)."""
        n = self.sides[level]
        rows = [(r, t) for r, t in zip(self.rings, self.t) if r.lod >= level]
        # An n-gon inside the ring would be thinner than the round part: make up part of the lost area.
        grow = (math.pi / (n * math.sin(math.pi / n) * math.cos(math.pi / n))) ** 0.35 if self.fill and n < 12 else 1.0
        pts, uvs, faces = [], [], []
        x, y, w, h = self.rect
        side = (lambda u: 1 - u) if mirror else (lambda u: u)
        uv = lambda u, t: ((x + inset + side(u) * (w - 2 * inset)) / atlas + shift, 1.0 - (y + h - inset - t * (h - 2 * inset)) / atlas)
        for r, _ in rows:
            pts += [r.point(self.start + 2 * math.pi * k / n, grow) for k in range(n)]
        for i in range(len(rows) - 1):
            for k in range(n):
                k1 = (k + 1) % n
                a, b = i * n, (i + 1) * n
                faces.append((a + k, a + k1, b + k1, b + k))
                t0, t1 = rows[i][1], rows[i + 1][1]
                uvs.append([uv(k / n, t0), uv((k + 1) / n, t0), uv((k + 1) / n, t1), uv(k / n, t1)])
        for end, on in zip((0, len(rows) - 1), self.cap):
            # (the far figure closes only what is seen from above: the other ends are inside a neighbour)
            if not on or (level == 3 and not (end and self.far_cap)):
                continue
            c = len(pts)
            pts.append(rows[end][0].c.copy())
            o, t = end * n, rows[end][1]
            for k in range(n):
                k1 = (k + 1) % n
                f, q = (o + k, o + k1), [uv(k / n, t), uv((k + 1) / n, t)]
                if end == 0:
                    f, q = f[::-1], q[::-1]
                faces.append((*f, c))
                uvs.append([*q, uv((k + 0.5) / n, t)])
        me = bpy.data.meshes.new(self.name)
        me.from_pydata(pts, [], faces)
        layer = me.uv_layers.new(name='UVMap')
        for p, q in zip(me.polygons, uvs):
            p.use_smooth = True
            for li, c in zip(p.loop_indices, q):
                layer.data[li].uv = c
        obj = bpy.data.objects.new(self.name, me)
        bpy.context.scene.collection.objects.link(obj)
        w = [self.weigh(p) for p in pts]
        for name, col in (('_seg', 0), ('_segb', 1), ('_w', 2)):
            me.attributes.new(name, 'FLOAT', 'POINT').data.foreach_set('value', [float(v[col]) for v in w])
        return obj

    def texels(self, inset=3.0):
        """(angle, t, point (h, w, 3), up-facing -1..1) of every texel of the rectangle, first row at t = 0."""
        x, y, w, h = self.rect
        u = np.clip((np.arange(w) + 0.5 - inset) / (w - 2 * inset), 0, 1)
        t = np.clip((np.arange(h) + 0.5 - inset) / (h - 2 * inset), 0, 1)
        ang = self.start + 2 * math.pi * u
        ringp = np.array([[self.rings[i].point(a) for a in ang] for i in range(len(self.rings))], np.float32)
        P = np.empty((h, w, 3), np.float32)
        for j, tj in enumerate(t):
            i = min(len(self.t) - 2, max(0, int(np.searchsorted(self.t, tj) - 1)))
            k = (tj - self.t[i]) / (self.t[i + 1] - self.t[i])
            P[j] = ringp[i] * (1 - k) + ringp[i + 1] * k
        du = np.gradient(P, axis=1)
        dv = np.gradient(P, axis=0)
        n = np.cross(du, dv)
        n /= np.maximum(1e-9, np.linalg.norm(n, axis=2, keepdims=True))
        a = (np.broadcast_to(ang, (h, w)) + math.pi) % (2 * math.pi) - math.pi
        return a, np.broadcast_to(t[:, None], (h, w)), P, n[..., 2]

    def painted(self):
        """(linear albedo, mask) of the rectangle. Paints are written for a part that runs upwards."""
        a, t, P, up = self.texels()
        if P[-1, :, 2].mean() < P[0, :, 2].mean() - 0.05:
            rgb, mask = self.paint(a[::-1], t[::-1], P[::-1], up[::-1])
            return rgb[::-1], mask[::-1]
        return self.paint(a, t, P, up)
