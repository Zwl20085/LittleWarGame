"""
Vegetation geometry (5.0 vegetation, stage 1): branch skeletons as tapered tubes and foliage as
alpha-cut cards placed on the crown shell, with the per-vertex data the game's wind and damage
shader reads. Pure numpy; make_vegetation.py turns a Geo into a Blender mesh and exports it.

Blender axes: +Z up, metres, the trunk base at the origin.

Per-vertex attributes (exported as glTF custom attributes, repacked by the loader into `aVeg`):
  _flex   0 at the trunk base, growing with height and along branches: wind bend weight
  _phase  0..1, per branch (leaves inherit theirs): wind phase
  _part   0 trunk, 1 branch, 2 deciduous foliage, 2.25 opaque leaf mass, 3 evergreen foliage,
          3.25 opaque evergreen mass
  _ao     0..1 ambient occlusion (inner crown dark)
Foliage normals are "spherized" (pointing out of the crown), so a cloud of flat cards shades like
a volume; the shader does not flip them on back faces.
"""
import math
from dataclasses import dataclass

import numpy as np

from vegtex import REGIONS

UP = np.array([0.0, 0.0, 1.0])
TRUNK, BRANCH, LEAF, NEEDLE = 0, 1, 2, 3
# Opaque deciduous leaf mass (crown cores, bush hulls): foliage for colour and season, but a solid
# shadow caster (the game's opaque shadow pass keeps it and drops the alpha cards).
MASS = 2.25
# Opaque evergreen needle mass (level-1 conifer crowns): evergreen for season, tinted blue-green.
EVERGREEN_MASS = 3.25
# Stage 9: pine foliage pads (level 1): evergreen, but not tinted as spruce / fir (vegMaterial.ts).
PINE_MASS = 3.4
# Field stone: lit as bark (no wind, no foliage tint) with its own per-instance value variation.
ROCK = 0.25
# Winter snow drift skirt at a trunk base: drawn only in winter (vegMaterial.ts), phase = 0 at the
# trunk to 1 at the rim (the rim fades out).
DRIFT = 0.6


def _unit(v):
    n = np.linalg.norm(v)
    return v / n if n > 1e-9 else np.array([0.0, 0.0, 1.0])


def _perp(d):
    """A unit vector perpendicular to d (horizontal where possible)."""
    side = np.cross(d, UP)
    if np.linalg.norm(side) < 1e-4:
        side = np.array([1.0, 0.0, 0.0])
    return _unit(side)


class Geo:
    """Vertex and triangle lists with the vegetation attributes."""

    def __init__(self):
        self.P, self.N, self.UV = [], [], []
        self.flex, self.phase, self.part, self.ao = [], [], [], []
        self.tris = []

    def vert(self, p, n, uv, flex, phase, part, ao):
        self.P.append(np.asarray(p, float))
        self.N.append(_unit(np.asarray(n, float)))
        self.UV.append((float(uv[0]), float(uv[1])))
        self.flex.append(float(flex))
        self.phase.append(float(phase) % 1.0)
        self.part.append(float(part))
        self.ao.append(float(min(1.0, max(0.0, ao))))
        return len(self.P) - 1

    def tri(self, a, b, c):
        self.tris.append((a, b, c))

    @property
    def triangles(self):
        return len(self.tris)

    # ------------------------------------------------------------ tubes
    def tube(self, pts, radii, sides, bark, part, flex, phase, ao, v_per_m=0.1):
        """Tapered tube through `pts` (open at both ends); `flex` / `ao` per point."""
        u0, v0, u1, v1 = REGIONS[bark]
        rows = []
        along = 0.0
        for k, p in enumerate(pts):
            if k > 0:
                along += float(np.linalg.norm(pts[k] - pts[k - 1]))
            d = _unit((pts[min(k + 1, len(pts) - 1)] - pts[max(k - 1, 0)]))
            a = _perp(d)
            b = np.cross(d, a)
            row = []
            for s in range(sides + 1):
                t = s / sides
                ang = t * 2 * math.pi
                n = a * math.cos(ang) + b * math.sin(ang)
                v = v0 + (v1 - v0) * (0.01 + 0.98 * min(1.0, along * v_per_m))
                u = u0 + (u1 - u0) * (0.02 + 0.96 * t)
                row.append(self.vert(p + n * radii[k], n, (u, v), flex[k], phase, part, ao[k]))
            rows.append(row)
        for k in range(len(rows) - 1):
            for s in range(sides):
                a, b = rows[k][s], rows[k][s + 1]
                c, d = rows[k + 1][s], rows[k + 1][s + 1]
                self.tri(a, b, d)
                self.tri(a, d, c)

    # ------------------------------------------------------------ cards
    def card(self, base, grow, side, length, width, region, grow_axis, flex0, flex1, phase, part, normal_of, ao_of, droop=0.0, segs=1, flip=False):
        """A foliage card from `base` along `grow` (length) and across `side` (width).
        grow_axis 'v': the texture grows from its bottom centre upward (twig clusters);
        'u': from its left edge rightward (sprays, fronds). `droop` (m) bends the tip down."""
        u0, v0, u1, v1 = REGIONS[region]
        rows = []
        for i in range(segs + 1):
            t = i / segs
            spine = base + grow * length * t - UP * droop * t * t
            row = []
            for j in (0, 1):
                s = (j - 0.5) * width
                p = spine + side * s
                if grow_axis == 'v':
                    uv = (u0 + (u1 - u0) * (1 - j if flip else j), v0 + (v1 - v0) * t)
                else:
                    uv = (u0 + (u1 - u0) * t, v0 + (v1 - v0) * (1 - j if flip else j))
                row.append(self.vert(p, normal_of(p), uv, flex0 + (flex1 - flex0) * t, phase, part, ao_of(p)))
            rows.append(row)
        for i in range(segs):
            a, b = rows[i]
            c, d = rows[i + 1]
            self.tri(a, b, d)
            self.tri(a, d, c)

    def hull(self, centre, rx, rz, region, flex, phase, part, rings=4, segs=8, rng=None, bottom=0.0, el_min=-0.15, lump=0.12, ao=None):
        """Lumpy closed-top ellipsoid (opaque leaf mass): bush hulls and the solid core of tree
        crowns, drawn before the cards so the cards behind it fail the depth test early.
        Spherical normals; `el_min` (rad) is the lowest ring's elevation."""
        u0, v0, u1, v1 = REGIONS[region]
        rows = []
        for i in range(rings + 1):
            el = el_min + (math.pi / 2 - el_min) * i / rings
            row = []
            for j in range(segs + 1):
                az = 2 * math.pi * j / segs
                wob = 1.0 + (rng.uniform(-lump, lump) if rng is not None and 0 < i < rings and j < segs else 0.0)
                d = np.array([math.cos(el) * math.cos(az), math.cos(el) * math.sin(az), math.sin(el)])
                p = centre + np.array([d[0] * rx * wob, d[1] * rx * wob, max(bottom - centre[2], d[2] * rz * wob)])
                uv = (u0 + (u1 - u0) * (0.02 + 0.96 * j / segs), v0 + (v1 - v0) * (0.05 + 0.9 * i / rings))
                a = ao(p) if ao is not None else 0.45 + 0.55 * i / rings
                row.append(self.vert(p, d, uv, flex * (0.3 + 0.7 * i / rings), phase, part, a))
            rows.append(row)
        # Close the seam column (j = segs repeats j = 0's position with the wrapped uv).
        for i in range(1, rings):
            self.P[rows[i][segs]] = self.P[rows[i][0]].copy()
        for i in range(rings):
            for j in range(segs):
                a, b = rows[i][j], rows[i][j + 1]
                c, d = rows[i + 1][j], rows[i + 1][j + 1]
                self.tri(a, b, d)
                self.tri(a, d, c)


# ---------------------------------------------------------------- crown helpers
@dataclass(frozen=True)
class Crown:
    centre: np.ndarray
    rx: float
    rz: float

    def radial(self, p):
        """Outward unit normal of the crown ellipsoid through p (the spherized foliage normal)."""
        d = (p - self.centre) / np.array([self.rx, self.rx, self.rz])
        return _unit(d / np.array([self.rx, self.rx, self.rz]) + UP * 0.25)

    def depth(self, p):
        """0 at the centre, 1 on the shell."""
        d = (p - self.centre) / np.array([self.rx, self.rx, self.rz])
        return float(np.linalg.norm(d))

    def ao(self, p):
        r = self.depth(p)
        up = (p[2] - self.centre[2]) / self.rz
        return 0.5 + 0.5 * min(1.0, r ** 1.6) * (0.82 + 0.18 * max(-1.0, min(1.0, up)))

    def shell_point(self, rng, rmin=0.75, top_bias=0.25):
        while True:
            d = rng.normal(0, 1, 3)
            d[2] += top_bias
            d = _unit(d)
            if d[2] > -0.75:
                break
        r = rng.uniform(rmin, 1.0)
        return self.centre + d * np.array([self.rx, self.rx, self.rz]) * r


def bent_line(base, direction, length, steps, rng, curl=0.08, rise=0.0):
    """Polyline from base along a slowly wandering direction (`rise` bends it upward)."""
    pts = [np.asarray(base, float)]
    d = _unit(np.asarray(direction, float))
    seg = length / steps
    for _ in range(steps):
        d = _unit(d + rng.normal(0, curl, 3) + UP * rise)
        pts.append(pts[-1] + d * seg)
    return pts


def card_frame(normal, rng, roll=0.6):
    """Grow and side axes of a card facing `normal`: grow is 'up' projected into the card
    plane (twigs below, leaves above), rolled by a random angle."""
    n = _unit(normal)
    g = UP - n * float(UP @ n)
    if np.linalg.norm(g) < 0.15:
        g = _perp(n) if abs(n[2]) < 0.99 else np.array([math.cos(rng.uniform(0, 6.3)), math.sin(rng.uniform(0, 6.3)), 0.0])
    g = _unit(g)
    s = _unit(np.cross(n, g))
    a = rng.normal(0, roll)
    g2 = g * math.cos(a) + s * math.sin(a)
    s2 = _unit(np.cross(n, g2))
    return g2, s2
