"""
Level 1 derived from level 0 (5.0 vegetation, stage 9): the low mesh of a tree is built from its
own level-0 crown, so the two levels share the crown envelope seen from the game camera, not just
a similar idea of it. Pure numpy (no Blender):

- raster_area: the crown's projected area from the game camera (mean over azimuths), used to size
  level 1 so its screen area matches level 0's (`coverage` turns the alpha-cut card area of level 0
  into the area it really covers on screen, measured in the game at the swap);
- lobes: k-means of level-0 foliage points -> one lumpy opaque mass per cluster (broadleaf, pine);
- tier_rings: per height band, the reach and droop of level-0 conifer cards (spruce, fir).
"""
import math

import numpy as np

UP = np.array([0.0, 0.0, 1.0])
# The game camera's usual elevation at the level-0 / level-1 swap (the clips and close zoom use 34-45 deg).
SWAP_ELEVATION = math.radians(40.0)


def _basis(elev, az):
    d = np.array([math.cos(elev) * math.cos(az), math.cos(elev) * math.sin(az), math.sin(elev)])
    u = np.cross(UP, d)
    u /= np.linalg.norm(u)
    return u, np.cross(d, u)


def raster_area(P, tris, elev=SWAP_ELEVATION, azimuths=8, cell=0.06):
    """Mean projected area (m^2) of the union of `tris` (index triples into P) seen from `elev`."""
    P = np.asarray(P, float)
    T = np.asarray(tris, int)
    if len(T) == 0:
        return 0.0
    total = 0.0
    for k in range(azimuths):
        u, v = _basis(elev, 2 * math.pi * k / azimuths)
        X, Y = P @ u, P @ v
        x0, y0 = X.min(), Y.min()
        nx, ny = int((X.max() - x0) / cell) + 2, int((Y.max() - y0) / cell) + 2
        grid = np.zeros((ny, nx), bool)
        for a, b, c in T:
            ax, ay, bx, by, cx, cy = X[a], Y[a], X[b], Y[b], X[c], Y[c]
            det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
            if abs(det) < 1e-12:
                continue
            i0, i1 = int((min(ax, bx, cx) - x0) / cell), int((max(ax, bx, cx) - x0) / cell) + 1
            j0, j1 = int((min(ay, by, cy) - y0) / cell), int((max(ay, by, cy) - y0) / cell) + 1
            gx = x0 + (np.arange(i0, i1 + 1) + 0.5) * cell
            gy = y0 + (np.arange(j0, j1 + 1) + 0.5) * cell
            GX, GY = np.meshgrid(gx, gy)
            l1 = ((by - cy) * (GX - cx) + (cx - bx) * (GY - cy)) / det
            l2 = ((cy - ay) * (GX - cx) + (ax - cx) * (GY - cy)) / det
            inside = (l1 >= 0) & (l2 >= 0) & (l1 + l2 <= 1)
            grid[j0:j1 + 1, i0:i1 + 1] |= inside
        total += grid.sum() * cell * cell
    return total / azimuths


def part_tris(g, parts):
    """Triangles of `g` whose vertices are all of one of `parts` (part codes, +-0.05)."""
    part = np.asarray(g.part)
    keep = np.zeros(len(part), bool)
    for p in parts:
        keep |= np.abs(part - p) < 0.05
    return [t for t in g.tris if keep[t[0]] and keep[t[1]] and keep[t[2]]]


def kmeans(X, k, iters=25):
    """Deterministic k-means (farthest-point init)."""
    X = np.asarray(X, float)
    C = [X[np.argmax(X[:, 2])]]
    for _ in range(1, k):
        d = np.min([np.sum((X - c) ** 2, 1) for c in C], axis=0)
        C.append(X[np.argmax(d)])
    C = np.array(C)
    for _ in range(iters):
        lab = np.argmin(((X[:, None, :] - C[None, :, :]) ** 2).sum(-1), 1)
        for j in range(k):
            if np.any(lab == j):
                C[j] = X[lab == j].mean(0)
    return C, lab


def lobes(points, k, q=80):
    """Per cluster: centre, horizontal and vertical radius (q-th percentile of the spread)."""
    C, lab = kmeans(points, k)
    out = []
    for j in range(k):
        Q = points[lab == j]
        if len(Q) < 4:
            continue
        d = Q - C[j]
        out.append((C[j], float(np.percentile(np.hypot(d[:, 0], d[:, 1]), q)), float(np.percentile(np.abs(d[:, 2]), q))))
    return out


def core(points, q=55):
    """A central mass under the lobes (fills the gaps between them, as level 0's dense crown does)."""
    c = points.mean(0)
    d = points - c
    return (c, float(np.percentile(np.hypot(d[:, 0], d[:, 1]), q)), float(np.percentile(np.abs(d[:, 2]), q)))


def tier_rings(points, z0, z1, tiers):
    """Per height band of level-0 conifer foliage: (band bottom z, band top z, reach, tip droop)."""
    out = []
    for k in range(tiers):
        a = z0 + (z1 - z0) * k / tiers
        b = z0 + (z1 - z0) * (k + 1) / tiers
        Q = points[(points[:, 2] >= a - 0.2) & (points[:, 2] < b + 0.2)]
        r = np.hypot(Q[:, 0], Q[:, 1]) if len(Q) else np.array([0.5])
        reach = float(np.percentile(r, 90))
        tips = Q[r >= np.percentile(r, 75)] if len(Q) else Q
        droop = float(max(0.0, a - (tips[:, 2].min() if len(tips) else a)))
        out.append((a, b, reach, droop))
    return out


def solve_scale(build, target, lo=0.5, hi=1.8, steps=14):
    """Scale s with area(build(s)) ~= target (bisection; area grows with s)."""
    for _ in range(steps):
        mid = 0.5 * (lo + hi)
        if build(mid) < target:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)
