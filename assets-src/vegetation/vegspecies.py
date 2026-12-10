"""
Species (5.0 vegetation, stage 1): broadleaf (oak, beech, birch, fruit), conifer (spruce, fir,
pine), hedge bushes (hawthorn, hazel) and a fern, each at level 0 (full) and level 1 (low: thin
skeleton and a few large cards, or an opaque hull for bushes). Original generic designs, scaled to
the 4.x trees (broadleaf about 10-11 m, conifers 11-12 m) so forest density and sight lines read as
before. Every builder is deterministic for its seed.
"""
import math
from dataclasses import dataclass

import numpy as np

from vegderive import core, lobes, part_tris, raster_area, solve_scale, tier_rings
from vegmesh import BRANCH, DRIFT, EVERGREEN_MASS, LEAF, MASS, NEEDLE, PINE_MASS, ROCK, TRUNK, UP, Crown, Geo, _perp, _unit, bent_line, card_frame


@dataclass(frozen=True)
class Broad:
    height: float
    trunk_h: float       # first branches
    crown_y: float       # crown centre height
    rx: float
    rz: float
    r0: float            # trunk radius at the base
    primaries: int
    elev: tuple          # primary branch elevation range (rad above horizontal)
    leaves: str          # atlas tile of the twig cluster
    bark: str
    card: tuple          # level-0 card length range (m)
    cards: int           # level-0 card count
    lean: float
    droop: float = 0.0   # birch: hanging twigs


SPECIES_BROAD = {
    # Stage 6 silhouettes: oak broad and low-domed, birch narrow and drooping, poplar a tall column.
    'oak': Broad(10.5, 2.6, 6.3, 5.0, 3.1, 0.36, 7, (0.2, 0.65), 'oak', 'bark_oak', (1.8, 2.5), 115, 0.25),
    'beech': Broad(11.5, 3.2, 7.3, 3.5, 4.0, 0.3, 8, (0.55, 1.05), 'beech', 'bark_beech', (1.7, 2.3), 110, 0.12),
    'birch': Broad(11.0, 3.8, 7.8, 2.0, 3.8, 0.17, 10, (0.8, 1.25), 'birch', 'bark_birch', (1.4, 1.9), 95, 0.45, 0.6),
    'fruit': Broad(4.8, 1.1, 3.1, 2.5, 1.7, 0.14, 5, (0.25, 0.6), 'fruit', 'bark_fruit', (1.2, 1.6), 70, 0.2),
    'poplar': Broad(15.0, 1.8, 8.4, 1.7, 6.6, 0.3, 12, (1.15, 1.4), 'beech', 'bark_beech', (1.3, 1.8), 120, 0.08),
}


def drift_skirt(g, r0, lod):
    """Winter snow drift around a trunk base: a low ring from the bark (0.2 m up) to 1.1 m out,
    sunk slightly at the rim. Invisible outside winter (vegMaterial.ts collapses part DRIFT)."""
    from vegtex import REGIONS
    u0, v0, u1, v1 = REGIONS['rock']
    segs = 8 if lod == 0 else 6
    rings = ((r0 * 1.02, 0.16, 0.0, 0.8), (r0 + 0.32, 0.05, 0.5, 1.0), (r0 + 0.8, -0.03, 1.0, 1.0))
    rows = []
    for rad, z, t, ao in rings:
        row = []
        for j in range(segs + 1):
            a = 2 * math.pi * j / segs
            wob = 1.0 + 0.18 * math.sin(a * 3 + r0 * 17) * t
            p = np.array([math.cos(a) * rad * wob, math.sin(a) * rad * wob, z])
            n = _unit(np.array([math.cos(a) * 0.35, math.sin(a) * 0.35, 1.0]))
            row.append(g.vert(p, n, (u0 + (u1 - u0) * j / segs, v0 + (v1 - v0) * t), 0.0, t, DRIFT, ao))
        rows.append(row)
    for i in range(len(rows) - 1):
        for j in range(segs):
            a, b = rows[i][j], rows[i][j + 1]
            c, d = rows[i + 1][j], rows[i + 1][j + 1]
            g.tri(a, b, d)
            g.tri(a, d, c)


def _trunk_line(sp, rng, steps):
    lean = rng.normal(0, 1, 2)
    lean = lean / (np.linalg.norm(lean) + 1e-9) * sp.lean
    pts = []
    top = sp.crown_y + sp.rz * 0.55
    for k in range(steps + 1):
        t = k / steps
        bow = math.sin(t * math.pi) * 0.25 * sp.lean
        pts.append(np.array([lean[0] * t * t + bow * rng.normal(0, 0.3), lean[1] * t * t, top * t]))
    return pts


def broadleaf(name, seed, lod):
    sp = SPECIES_BROAD[name]
    rng = np.random.default_rng(seed)
    g = Geo()
    crown = Crown(np.array([0.0, 0.0, sp.crown_y]), sp.rx, sp.rz)
    # Opaque core first (index order = raster order within an instance): cards behind it are culled early.
    # Stage 8b: level 1 draws the same random sequence as level 0 for the trunk and limbs (its own
    # lobed crown comes from a second stream), so the two levels share lean, limbs and outline.
    if lod == 0:
        _clumps(g, crown, rng, 0)
    else:
        _clumps(Geo(), crown, rng, 0)
        _derived_crown(g, name, seed, crown)
    trunk = _trunk_line(sp, rng, 7)
    tops = [float(p[2]) / trunk[-1][2] for p in trunk]
    radii = [sp.r0 * (1.35 - 0.35 * min(1, t * 6)) * (1 - 0.72 * t) for t in tops]
    flex = [0.35 * t * t for t in tops]
    ao = [0.8 - 0.25 * min(1, p[2] / sp.trunk_h) for p in trunk]
    ks = list(range(len(trunk))) if lod == 0 else [0, 2, 4, 7]
    g.tube([trunk[i] for i in ks], [radii[i] for i in ks], 8 if lod == 0 else 5, sp.bark, TRUNK, [flex[i] for i in ks], rng.random(),
           [ao[i] for i in ks], v_per_m=1 / max(6.0, sp.height * 0.7))
    drift_skirt(g, radii[0], lod)
    tips = []
    extra = []  # level 1 (stage 10): candidate secondary limbs (length, points, radius, flex, phase)
    for k in range(sp.primaries):
        h = sp.trunk_h + (trunk[-1][2] * 0.92 - sp.trunk_h) * (k + rng.uniform(0.1, 0.9)) / sp.primaries
        az = k * 2.39996 + rng.normal(0, 0.3)
        el = rng.uniform(*sp.elev)
        d = np.array([math.cos(az) * math.cos(el), math.sin(az) * math.cos(el), math.sin(el)])
        base = _on_trunk(trunk, h)
        reach = _reach(crown, base, d) * rng.uniform(0.72, 0.92)
        pts = bent_line(base, d, reach, 4, rng, 0.12, 0.05 - sp.droop * 0.15)
        f0 = 0.35 * (h / trunk[-1][2]) ** 2
        phase = rng.random()
        r = sp.r0 * 0.42 * (1 - 0.4 * h / trunk[-1][2])
        if lod == 1 and k in _level1_limbs(sp.primaries):
            # Stage 8: five primaries on the low mesh too (ending inside the crown masses), so a bare
            # winter crown keeps its skeleton; their angles follow the species (birch and poplar
            # stay narrow and upright).
            inner = [base + (q - base) * 0.82 for q in pts[::2]]
            g.tube(inner, [r * 1.15, r * 0.6, r * 0.25], 3, 'bark_twig', BRANCH, [f0, f0 + 0.3, f0 + 0.6], phase,
                   [crown.ao(q) * 0.9 for q in inner], v_per_m=0.25)
        elif lod == 1:
            extra.append((float(np.linalg.norm(pts[-1] - base)), [base, base + (pts[-1] - base) * 0.9], r, f0, phase))
        if lod == 0:
            g.tube(pts, [r * (1 - 0.8 * i / (len(pts) - 1)) + 0.012 for i in range(len(pts))], 5 if lod == 0 else 3, 'bark_twig', BRANCH,
                   [f0 + 0.6 * i / (len(pts) - 1) for i in range(len(pts))], phase, [crown.ao(p) * 0.9 for p in pts], v_per_m=0.25)
        tips.append((pts, phase, f0))
        # Sub-branches: drawn on level 0; level 1 takes the same random draws (keeps the streams aligned).
        for j in range(2 + int(rng.integers(2))):
            t = rng.uniform(0.35, 0.8)
            i = int(t * (len(pts) - 1))
            b = pts[i] + (pts[i + 1] - pts[i]) * (t * (len(pts) - 1) - i)
            d2 = _unit(_unit(pts[-1] - pts[0]) + rng.normal(0, 0.7, 3) + UP * (0.3 - sp.droop))
            pts2 = bent_line(b, d2, reach * rng.uniform(0.3, 0.5), 2, rng, 0.15, -sp.droop * 0.3)
            if lod == 0:
                g.tube(pts2, [r * 0.35, r * 0.2, 0.01], 3, 'bark_twig', BRANCH, [f0 + 0.4, f0 + 0.7, f0 + 0.9], phase + 0.3, [crown.ao(p) for p in pts2], v_per_m=0.3)
                tips.append((pts2, phase + 0.3, f0 + 0.4))
            else:
                extra.append((float(np.linalg.norm(pts2[-1] - pts2[0])), [pts2[0], pts2[-1]], r * 0.35, f0 + 0.4, phase + 0.3))
    if lod == 1:
        # Stage 10 (Lead): a bare winter level 1 read as a pole with a blur against level 0's 6-10 limbs.
        # The largest remaining limbs of level 0 (primaries the low mesh skips, then sub-branches), as
        # 3-sided single-segment prisms (6 triangles each); hidden in the summer crown shell.
        for _, q, rr, fl, ph in sorted(extra, key=lambda e: -e[0])[:LEVEL1_EXTRA_LIMBS]:
            g.tube(q, [rr, rr * 0.3], 3, 'bark_twig', BRANCH, [fl, fl + 0.5], ph, [crown.ao(x) * 0.9 for x in q], v_per_m=0.25)
    _broad_cards(g, sp, crown, tips, rng, lod)
    return g, _meta(sp.height, max(sp.rx, 1.0), sp.crown_y, sp.rx, sp.rz)


# Stage 10: secondary limbs on the level-1 broadleaf mesh (6 triangles each, +48 at most: Lead budget).
LEVEL1_EXTRA_LIMBS = 8


def _level1_limbs(n):
    """Indices of the primaries the level-1 mesh keeps: three spread over the trunk (stage 9)."""
    return {round(i * (n - 1) / 2) for i in range(3)} if n > 3 else set(range(n))


# Stage 9: share of level 0's card area that really covers the screen at the swap (alpha-cut cards),
# measured in the game (stage 8d clips: oak 0.68, spruce 0.70); birch's sparse cards cover less.
# Stage 10: the level-1 crown is dressed from the impostor atlas, whose alpha cuts it to level 0's
# real silhouette (crownAtlas.ts); the hull is therefore sized to cover the whole level-0 card
# envelope (1.1 x its card area) instead of the covered share.
LEVEL1_COVER = {k: 1.1 for k in ('oak', 'beech', 'fruit', 'poplar', 'birch', 'spruce', 'fir', 'pine')}
LEVEL1_LOBES = {'oak': 3, 'beech': 3, 'fruit': 2, 'poplar': 3, 'birch': 4}
# Stage 9: per-species tone of the derived crown, through its AO (the shader match is shared by all
# broadleaf): at the confirmed-centre swap the oak level 1 read ~20 % brighter than level 0, the
# birch matched (stage9 clips r2).
LEVEL1_AO = {'oak': 0.65, 'beech': 0.65, 'fruit': 0.65, 'poplar': 0.65, 'birch': 1.0}


def _fit_scale(build, target):
    """Scale of a derived level-1 crown whose screen area from the game camera matches `target`."""
    def area(sc):
        h = build(sc, Geo())
        return raster_area(np.array(h.P), h.tris)
    return solve_scale(area, target)


def _derived_crown(g, name, seed, crown):
    """Level-1 broadleaf crown (stage 9) derived from the species' own level-0 crown: one lumpy
    opaque mass per cluster of level-0 foliage (same envelope and lobes), sized so its screen area
    from the game camera matches level 0's covered area."""
    g0, _ = broadleaf(name, seed, 0)
    P0, part0 = np.array(g0.P), np.array(g0.part)
    fol = P0[(np.abs(part0 - LEAF) < 0.05) | (np.abs(part0 - MASS) < 0.05)]
    target = LEVEL1_COVER[name] * raster_area(P0, part_tris(g0, (LEAF, MASS)))
    lob = [core(fol)] + lobes(fol, LEVEL1_LOBES[name])
    segs = 5 if len(lob) <= 4 else 4

    def build(sc, into):
        r = np.random.default_rng(seed + 7)
        for i, (c, rx, rz) in enumerate(lob):
            # The core a little rounder (6 segments); the lobes give the outline its lumps.
            into.hull(c, max(0.5, rx * sc), max(0.45, rz * sc), 'dense', 0.8, r.random(), MASS, rings=3, segs=6 if i == 0 else segs, rng=r,
                      el_min=-0.7, lump=0.22 if i == 0 else 0.32, ao=lambda p: LEVEL1_AO[name] * 0.9 * crown.ao(p))
        return into
    build(_fit_scale(build, target), g)


def _clumps(g, crown, rng, lod):
    """Opaque crown core as overlapping sub-crowns (clumped, irregular outline), drawn first so the
    cards behind them fail the depth test early. Level 0: 6 clumps; level 1: 3 larger ones and no
    cards at all (the level-1 crown is fully opaque: no alpha-tested overdraw)."""
    n = 6 if lod == 0 else 3
    for k in range(n):
        if k == 0:
            c = crown.centre + np.array([0.0, 0.0, crown.rz * 0.1])
            r = 0.62 if lod == 0 else 0.72
        else:
            d = rng.normal(0, 1, 3)
            d[2] = abs(d[2]) * 0.6 - 0.1
            d = d / np.linalg.norm(d)
            c = crown.centre + d * np.array([crown.rx, crown.rx, crown.rz]) * 0.42
            r = rng.uniform(0.42, 0.55) * (1.0 if lod == 0 else 1.15)
        g.hull(c, crown.rx * r, crown.rz * r * 0.9, 'dense', 0.8, rng.random(), MASS, rings=4 if lod == 0 else 3,
               segs=8 if lod == 0 else 6, rng=rng, el_min=-0.7, lump=0.2, ao=lambda p: 0.9 * crown.ao(p))


def _clumps_low(g, crown, rng):
    """Level-1 crown (stage 8b): three lumpy masses, so the outline is irregular like level 0's
    leaf-card fringe (the fringe lobes were dropped for their forest-close cost)."""
    for k in range(3):
        if k == 0:
            c, r = crown.centre + np.array([0.0, 0.0, crown.rz * 0.1]), 0.72
        else:
            d = rng.normal(0, 1, 3)
            d[2] = abs(d[2]) * 0.6 - 0.1
            c, r = crown.centre + _unit(d) * np.array([crown.rx, crown.rx, crown.rz]) * 0.42, rng.uniform(0.48, 0.62)
        g.hull(c, crown.rx * r, crown.rz * r * 0.9, 'dense', 0.8, rng.random(), MASS, rings=3, segs=6, rng=rng, el_min=-0.7,
               lump=0.34, ao=lambda p: 0.9 * crown.ao(p))


def _broad_cards(g, sp, crown, tips, rng, lod):
    """Foliage: level 0 cards along the outer branch parts and over the shell; level 1 a few big
    cards on the shell. Cards face out of the crown (the camera looks down on it)."""
    n = sp.cards if lod == 0 else 0
    size = sp.card if lod == 0 else (sp.card[0] * 1.6, sp.card[1] * 1.7)
    for k in range(n):
        if lod == 0 and k < n * 0.3:
            pts, phase, f0 = tips[int(rng.integers(len(tips)))]
            t = rng.uniform(0.45, 1.0)
            i = min(len(pts) - 2, int(t * (len(pts) - 1)))
            p = pts[i] + (pts[i + 1] - pts[i]) * rng.random()
            p = p + rng.normal(0, 0.25, 3)
            flex0 = f0 + 0.5
        else:
            p = crown.shell_point(rng, 0.8, 0.35)
            phase, flex0 = rng.random(), 0.7 + 0.3 * crown.depth(p)
        normal = _unit(crown.radial(p) + rng.normal(0, 0.35, 3))
        grow, side = card_frame(normal, rng, 0.7)
        if sp.droop > 0 and normal[2] < 0.3:
            grow = _unit(grow - UP * sp.droop * 1.6)
            side = _unit(np.cross(normal, grow))
        L = rng.uniform(*size)
        base = p - grow * L * 0.45
        g.card(base, grow, side, L, L * 0.95, sp.leaves, 'v', flex0, flex0 + 0.35, phase, LEAF,
               crown.radial, crown.ao, droop=L * 0.08, segs=1, flip=bool(rng.random() < 0.5))


def _on_trunk(trunk, h):
    for k in range(len(trunk) - 1):
        if trunk[k + 1][2] >= h:
            t = (h - trunk[k][2]) / max(1e-6, trunk[k + 1][2] - trunk[k][2])
            return trunk[k] + (trunk[k + 1] - trunk[k]) * t
    return trunk[-1]


def _reach(crown, base, d):
    """Distance from base along d to the crown ellipsoid shell."""
    s = np.array([crown.rx, crown.rx, crown.rz])
    o = (base - crown.centre) / s
    v = d / s
    a, b, c = v @ v, 2 * (o @ v), o @ o - 1
    disc = max(0.0, b * b - 4 * a * c)
    return max(0.8, (-b + math.sqrt(disc)) / (2 * a))


def _meta(height, radius, crown_y, rx, rz):
    return {'height': round(float(height), 2), 'radius': round(float(radius), 2), 'crownY': round(float(crown_y), 2), 'crownR': round(float(max(rx, rz)), 2)}


# ---------------------------------------------------------------- conifers
@dataclass(frozen=True)
class Con:
    height: float
    base: float          # lowest whorl
    rmax: float          # longest branch
    whorl: float         # whorl spacing (level 0)
    per: int             # branches per whorl
    droop: float         # tip droop per metre of branch
    tile: str
    bark: str
    r0: float


SPECIES_CON = {
    'spruce': Con(12.0, 1.3, 2.7, 0.5, 5, 0.22, 'spruce', 'bark_spruce', 0.24),
    'fir': Con(11.0, 1.6, 2.4, 0.55, 5, 0.08, 'fir', 'bark_spruce', 0.22),
}


def conifer(name, seed, lod):
    sp = SPECIES_CON[name]
    rng = np.random.default_rng(seed)
    g = Geo()
    axis = np.array([0.0, 0.0, 1.0])
    trunk = [np.array([rng.normal(0, 0.03), rng.normal(0, 0.03), sp.height * k / 6]) for k in range(7)]
    g.tube(trunk, [sp.r0 * (1 - 0.85 * k / 6) + 0.01 for k in range(7)], 7 if lod == 0 else 4, sp.bark, TRUNK,
           [0.3 * (k / 6) ** 2 for k in range(7)], rng.random(), [0.55 + 0.3 * k / 6 for k in range(7)], v_per_m=1 / 8)
    drift_skirt(g, sp.r0 + 0.01, lod)
    span = sp.height - sp.base
    if lod == 1:
        _derived_tiers(g, sp, name, seed)
        return g, _meta(sp.height, sp.rmax + 0.35, sp.height * 0.45, sp.rmax, span / 2)

    def normal_of(p):
        r = np.array([p[0], p[1], 0.0])
        return _unit(_unit(r) * 1.0 + UP * 0.75) if np.linalg.norm(r) > 1e-3 else UP

    def ao_of(p):
        rr = math.hypot(p[0], p[1])
        lim = sp.rmax * max(0.0, 1 - (p[2] - sp.base) / span) ** 0.85 + 0.25
        return 0.35 + 0.65 * min(1.0, rr / max(0.3, lim)) ** 1.2 * (0.85 + 0.15 * min(1, p[2] / sp.height))

    step = sp.whorl if lod == 0 else sp.whorl * 3.2
    h = sp.base
    k = 0
    while h < sp.height - 0.6:
        t = (h - sp.base) / span
        L = (sp.rmax * (1 - t) ** 0.85 + 0.35) * (1.0 if lod == 0 else 1.25)
        per = sp.per if lod == 0 else 5
        for j in range(per):
            az = k * 2.39996 + j * 2 * math.pi / per + rng.normal(0, 0.25)
            out = np.array([math.cos(az), math.sin(az), 0.0])
            dip = -0.25 - rng.uniform(0, 0.2) if name == 'spruce' else rng.uniform(-0.1, 0.1)
            grow = _unit(out + UP * dip * (0.6 + t))
            roll = rng.normal(0, 0.18)
            side = _unit(np.cross(UP, grow))
            side = _unit(side * math.cos(roll) + UP * math.sin(roll))
            base = np.array([0.0, 0.0, h]) - grow * 0.1
            Lj = L * rng.uniform(0.8, 1.08)
            W = Lj * 0.7 + 0.3
            phase = rng.random()
            f0 = 0.3 * (h / sp.height) ** 2
            g.card(base, grow, side, Lj, W, sp.tile, 'u', f0, f0 + 0.45 * Lj / sp.rmax + 0.2, phase, NEEDLE, normal_of, ao_of,
                   droop=sp.droop * Lj, segs=2 if lod == 0 else 1, flip=bool(rng.random() < 0.5))
            if lod == 0 and rng.random() < 0.2:
                up_side = _unit(np.cross(grow, side))
                g.card(base, grow, _unit(side * 0.35 + up_side), Lj * 0.85, W * 0.7, sp.tile, 'u', f0, f0 + 0.4, phase, NEEDLE,
                       normal_of, ao_of, droop=sp.droop * Lj * 0.8, segs=2, flip=bool(rng.random() < 0.5))
        h += step * rng.uniform(0.85, 1.15)
        k += 1
    # Leader: two crossed upright cards at the top.
    for a in (0.0, math.pi / 2):
        side = np.array([math.cos(a), math.sin(a), 0.0])
        top = sp.height - 1.6
        g.card(np.array([0.0, 0.0, top]), axis, side, 1.9, 0.9, sp.tile, 'u', 0.3, 0.45, 0.5, NEEDLE, normal_of, ao_of)
    return g, _meta(sp.height, sp.rmax + 0.35, sp.height * 0.45, sp.rmax, span / 2)


def _conifer_tiers(g, sp, rng, tiers=5, rim=10):
    """Level-1 conifer (stage 8): stacked opaque bough tiers, each a cone skirt from the trunk out
    to a jagged, drooping rim (the level-0 whorl outline without alpha cards)."""
    from vegtex import REGIONS
    u0, v0, u1, v1 = REGIONS['dense']
    span = sp.height - sp.base
    for k in range(tiers):
        t_lo = k / tiers - 0.04
        t_hi = min(1.0, (k + 1) / tiers + 0.12)
        z_rim = sp.base + span * max(0.0, t_lo)
        # Stage 8d: 0.92 of the whorl reach (the tiers read ~20 % fatter than the level-0 card spruce).
        R = (sp.rmax * (1 - max(0.0, t_lo)) ** 0.85 + 0.35) * 0.92
        z_top = sp.base + span * t_hi if k < tiers - 1 else sp.height
        apex = g.vert(np.array([0.0, 0.0, z_top]), UP, (u0 + (u1 - u0) * 0.5, v1), 0.3 * (z_top / sp.height) ** 2, rng.random(), EVERGREEN_MASS, 0.85)
        ph = rng.random()
        rot = rng.uniform(0, 2 * math.pi)
        rows = []
        for j in range(rim + 1):
            a = rot + 2 * math.pi * j / rim
            tip = j % 2 == 0
            rr = R * (1.0 if tip else 0.78) * rng.uniform(0.94, 1.06) if j < rim else None
            rows.append((a, rr))
        rows[-1] = (rows[-1][0], rows[0][1])
        rim_ids, under_ids = [], []
        for a, rr in rows:
            tipness = (rr - R * 0.78) / max(1e-6, R * 0.22)
            drop = sp.droop * rr * (0.6 + 0.4 * tipness)
            p = np.array([math.cos(a) * rr, math.sin(a) * rr, z_rim - drop])
            radial = np.array([math.cos(a), math.sin(a), 0.0])
            n_top = _unit(radial * (z_top - p[2]) + UP * rr)
            uv = (u0 + (u1 - u0) * (0.02 + 0.96 * ((a - rot) / (2 * math.pi))), v0)
            f = 0.3 * (p[2] / sp.height) ** 2 + 0.25
            rim_ids.append(g.vert(p, n_top, uv, f, ph, EVERGREEN_MASS, 0.62 + 0.25 * tipness))
            under_ids.append(g.vert(p, _unit(radial * 0.3 - UP), uv, f, ph, EVERGREEN_MASS, 0.4))
        hub = g.vert(np.array([0.0, 0.0, z_rim + 0.25]), -UP, (u0, v0), 0.3 * (z_rim / sp.height) ** 2, ph, EVERGREEN_MASS, 0.35)
        for j in range(rim):
            g.tri(apex, rim_ids[j], rim_ids[j + 1])
            g.tri(hub, under_ids[j + 1], under_ids[j])


def _derived_tiers(g, sp, name, seed, tiers=5, rim=10):
    """Level-1 spruce / fir (stage 9): bough tiers whose reach and tip droop are read per height
    band from the level-0 needle cards, sized to level 0's covered screen area."""
    from vegtex import REGIONS
    u0, v0, u1, v1 = REGIONS['dense']
    g0, _ = conifer(name, seed, 0)
    P0, part0 = np.array(g0.P), np.array(g0.part)
    rings = tier_rings(P0[np.abs(part0 - NEEDLE) < 0.05], sp.base, sp.height, tiers)
    target = LEVEL1_COVER[name] * raster_area(P0, part_tris(g0, (NEEDLE,)))
    span = sp.height - sp.base

    def build(sc, into):
        r = np.random.default_rng(seed + 13)
        for k, (a, b, reach, droop) in enumerate(rings):
            R = reach * sc
            z_top = min(sp.height, b + 0.12 * span) if k < tiers - 1 else sp.height
            apex = into.vert(np.array([0.0, 0.0, z_top]), UP, (u0 + (u1 - u0) * 0.5, v1), 0.3 * (z_top / sp.height) ** 2, r.random(), EVERGREEN_MASS, 0.85)
            ph, rot = r.random(), r.uniform(0, 2 * math.pi)
            radii = [R * (1.0 if j % 2 == 0 else 0.74) * r.uniform(0.92, 1.08) for j in range(rim)]
            radii.append(radii[0])
            rim_ids, under_ids = [], []
            for j, rr in enumerate(radii):
                ang = rot + 2 * math.pi * j / rim
                tipness = (rr / R - 0.74) / 0.26
                p = np.array([math.cos(ang) * rr, math.sin(ang) * rr, a - droop * (0.5 + 0.5 * tipness)])
                radial = np.array([math.cos(ang), math.sin(ang), 0.0])
                uv = (u0 + (u1 - u0) * (0.02 + 0.96 * j / rim), v0)
                f = 0.3 * (p[2] / sp.height) ** 2 + 0.25
                rim_ids.append(into.vert(p, _unit(radial * (z_top - p[2]) + UP * rr), uv, f, ph, EVERGREEN_MASS, 0.62 + 0.25 * tipness))
                under_ids.append(into.vert(p, _unit(radial * 0.3 - UP), uv, f, ph, EVERGREEN_MASS, 0.4))
            hub = into.vert(np.array([0.0, 0.0, a + 0.25]), -UP, (u0, v0), 0.3 * (a / sp.height) ** 2, ph, EVERGREEN_MASS, 0.35)
            for j in range(rim):
                into.tri(apex, rim_ids[j], rim_ids[j + 1])
                into.tri(hub, under_ids[j + 1], under_ids[j])
        return into
    build(_fit_scale(build, target), g)


def _conifer_masses(g, sp, rng):
    """Level-1 conifer: three stacked, narrowing opaque needle masses (no cards)."""
    span = sp.height - sp.base
    for k, (t0, t1) in enumerate(((0.0, 0.45), (0.3, 0.75), (0.6, 1.0))):
        z0, z1 = sp.base + span * t0, sp.base + span * t1
        r = (sp.rmax * (1 - (t0 + t1) / 2) ** 0.85 + 0.35) * 1.05
        centre = np.array([0.0, 0.0, (z0 + z1) / 2])
        g.hull(centre, r, (z1 - z0) / 2 * 1.1, 'dense', 0.5 + 0.3 * k, rng.random(), EVERGREEN_MASS, rings=3, segs=7, rng=rng,
               el_min=-0.6, lump=0.18, ao=lambda p, k=k: 0.55 + 0.15 * k + 0.3 * min(1.0, math.hypot(p[0], p[1]) / max(0.3, sp.rmax)))


def _derived_pads(g, trunk, seed, pads=5):
    """Level-1 pine (stage 9): one flat foliage pad per cluster of the level-0 needle tufts, on a
    limb from the trunk, sized to level 0's covered screen area."""
    g0, _ = pine(seed, 0)
    P0, part0 = np.array(g0.P), np.array(g0.part)
    needles = P0[np.abs(part0 - NEEDLE) < 0.05]
    lob = [core(needles)] + lobes(needles, pads - 1)
    target = LEVEL1_COVER['pine'] * raster_area(P0, part_tris(g0, (NEEDLE,)))

    def build(sc, into):
        r = np.random.default_rng(seed + 11)
        for c, rx, rz in lob:
            base = _on_trunk(trunk, max(5.0, c[2] - 0.8))
            into.tube([base, c], [0.1, 0.05], 3, 'bark_pine', BRANCH, [0.35, 0.6], r.random(), [0.6, 0.65], v_per_m=0.2)
            into.hull(c, max(0.6, rx * sc), max(0.3, rz * sc * 0.8), 'dense', 0.8, r.random(), PINE_MASS, rings=2, segs=5, rng=r,
                      el_min=-0.55, lump=0.28, ao=lambda p: 0.62 + 0.3 * min(1.0, max(0.0, (p[2] - 6.0) / 5.0)))
        return into
    build(_fit_scale(build, target), g)


def _pine_pads(g, trunk, rng, pads=5):
    """Level-1 pine (stage 8b): an irregular crown of flat foliage pads at different heights on
    visible limbs over the top half of the trunk, plus a top pad; no radial symmetry from above."""
    top = trunk[-1]
    az = rng.uniform(0, 2 * math.pi)
    for j in range(pads):
        h = 6.4 + 4.0 * (j + rng.uniform(0.15, 0.85)) / pads
        az += rng.uniform(1.6, 3.4)
        out = rng.uniform(1.0, 2.1) * (1.0 - 0.3 * (h - 6.4) / 4.0)
        base = _on_trunk(trunk, h - 0.5)
        c = base + np.array([math.cos(az) * out, math.sin(az) * out, rng.uniform(0.45, 0.9)])
        g.tube([base, c], [0.1, 0.05], 3, 'bark_pine', BRANCH, [0.35, 0.6], rng.random(), [0.6, 0.65], v_per_m=0.2)
        g.hull(c + np.array([0.0, 0.0, 0.12]), rng.uniform(0.85, 1.35), rng.uniform(0.3, 0.42), 'dense', 0.8, rng.random(), EVERGREEN_MASS,
               rings=2, segs=5, rng=rng, el_min=-0.55, lump=0.28, ao=lambda p: 0.62 + 0.3 * min(1.0, max(0.0, (p[2] - 6.0) / 5.0)))
    g.hull(top + np.array([rng.normal(0, 0.2), rng.normal(0, 0.2), 0.2]), 1.05, 0.38, 'dense', 0.8, rng.random(), EVERGREEN_MASS,
           rings=2, segs=5, rng=rng, el_min=-0.55, lump=0.28, ao=lambda p: 0.9)


def pine(seed, lod):
    rng = np.random.default_rng(seed)
    g = Geo()
    H = 12.0
    crown = Crown(np.array([0.0, 0.0, 9.6]), 2.8, 1.9)
    lean = rng.normal(0, 0.35, 2)
    trunk = [np.array([lean[0] * (k / 7) ** 2, lean[1] * (k / 7) ** 2, (H - 1.2) * k / 7]) for k in range(8)]
    # Stage 8b: a thicker, tapering trunk on both levels.
    ks = list(range(8)) if lod == 0 else [0, 2, 4, 7]
    g.tube([trunk[k] for k in ks], [0.34 * (1 - 0.75 * k / 7) + 0.03 for k in ks], 7 if lod == 0 else 4, 'bark_pine', TRUNK,
           [0.35 * (k / 7) ** 2 for k in ks], rng.random(), [0.8 - 0.2 * k / 7 for k in ks], v_per_m=1 / 11)
    drift_skirt(g, 0.36, lod)
    if lod == 1:
        _derived_pads(g, trunk, seed)
        return g, _meta(H, crown.rx, crown.centre[2], crown.rx, crown.rz)
    n_br = 7 if lod == 0 else 5
    for k in range(n_br):
        h = 7.4 + 3.2 * (k + rng.random()) / n_br
        az = k * 2.39996 + rng.normal(0, 0.3)
        el = rng.uniform(0.2, 0.7)
        d = np.array([math.cos(az) * math.cos(el), math.sin(az) * math.cos(el), math.sin(el)])
        base = _on_trunk(trunk, h)
        pts = bent_line(base, d, _reach(crown, base, d) * rng.uniform(0.75, 0.95), 3 if lod == 0 else 1, rng, 0.15, 0.06)
        phase = rng.random()
        if lod == 0:
            g.tube(pts, [0.08, 0.05, 0.035, 0.02][:len(pts)], 4, 'bark_pine', BRANCH, [0.3, 0.5, 0.7, 0.85][:len(pts)], phase,
                   [0.6] * len(pts), v_per_m=0.2)
        tufts = 7 if lod == 0 else 3
        for j in range(tufts):
            p = pts[-1 - (j % 2)] + rng.normal(0, 0.5, 3) * np.array([1, 1, 0.45])
            normal = _unit(crown.radial(p) + UP * 0.8 + rng.normal(0, 0.3, 3))
            grow, side = card_frame(normal, rng, 0.9)
            L = rng.uniform(1.4, 1.9) * (1 if lod == 0 else 1.7)
            g.card(p - grow * L * 0.5, grow, side, L, L, 'pine', 'v', 0.8, 1.0, phase, NEEDLE, crown.radial, crown.ao,
                   flip=bool(rng.random() < 0.5))
    for j in range(5 if lod == 0 else 3):
        p = crown.centre + np.array([rng.normal(0, 0.8), rng.normal(0, 0.8), crown.rz * rng.uniform(0.1, 0.6)])
        normal = _unit(UP * 2 + rng.normal(0, 0.4, 3))
        grow, side = card_frame(normal, rng, 1.5)
        L = rng.uniform(2.6, 3.4)
        g.card(p - grow * L * 0.5 - side * 0.0, grow, side, L, L, 'pine_top', 'v', 0.8, 1.0, rng.random(), NEEDLE, crown.radial, crown.ao)
    return g, _meta(H, crown.rx, crown.centre[2], crown.rx, crown.rz)


# ---------------------------------------------------------------- bushes and fern
BUSHES = {'hedge_a': ('hedge', 1.0, 0.85), 'hedge_b': ('hazel', 0.9, 1.15)}


def bush(name, seed, lod):
    """Hedge / edge bush, about 1.6 m wide and 1.3 m tall at scale 1 (the placement scales it)."""
    tile, wscale, hscale = BUSHES[name]
    rng = np.random.default_rng(seed)
    g = Geo()
    rx, rz = 0.85 * wscale, 0.7 * hscale
    crown = Crown(np.array([0.0, 0.0, rz * 0.95]), rx, rz)
    ao = lambda p: 0.5 + 0.5 * crown.ao(p)  # noqa: E731 - small bushes are lit through
    if lod == 1:
        g.hull(crown.centre, rx * 0.86, rz * 0.9, 'dense', 0.5, rng.random(), MASS, rings=3, segs=7, rng=rng, bottom=0.05)
        for k in range(4):
            p = crown.shell_point(rng, 0.85, 0.6)
            normal = crown.radial(p)
            grow, side = card_frame(normal, rng, 0.6)
            g.card(p - grow * 0.5, grow, side, 1.0, 1.0, tile, 'v', 0.4, 0.7, rng.random(), LEAF, crown.radial, ao)
        return g, _meta(2 * rz, rx, crown.centre[2], rx, rz)
    # Opaque core (inside the cards in leaf; the bare twig mass in winter, as level 1's hull).
    g.hull(crown.centre, rx * 0.7, rz * 0.75, 'dense', 0.4, rng.random(), MASS, rings=3, segs=7, rng=rng, bottom=0.05)
    for k in range(5):
        az = k * 2.39996
        d = np.array([math.cos(az) * 0.45, math.sin(az) * 0.45, 1.0])
        pts = bent_line(np.zeros(3), d, rz * 1.6, 2, rng, 0.2, 0.0)
        g.tube(pts, [0.035, 0.022, 0.01], 3, 'bark_twig', BRANCH, [0.0, 0.3, 0.6], rng.random(), [0.4, 0.5, 0.7], v_per_m=0.4)
    for k in range(46):
        p = crown.shell_point(rng, 0.55, 0.3)
        normal = _unit(crown.radial(p) + rng.normal(0, 0.3, 3))
        grow, side = card_frame(normal, rng, 0.8)
        L = rng.uniform(0.75, 1.05)
        g.card(p - grow * L * 0.45, grow, side, L, L, tile, 'v', 0.3, 0.7, rng.random(), LEAF, crown.radial, ao, flip=bool(rng.random() < 0.5))
    return g, _meta(2 * rz, rx, crown.centre[2], rx, rz)


def fern(seed, lod):
    rng = np.random.default_rng(seed)
    g = Geo()
    n = 9
    for k in range(n):
        az = k * 2 * math.pi / n + rng.normal(0, 0.2)
        out = np.array([math.cos(az), math.sin(az), 0.0])
        rise = rng.uniform(0.9, 1.5)
        grow = _unit(out + UP * rise)
        side = _unit(np.cross(UP, out))
        L = rng.uniform(0.7, 1.05)
        g.card(np.array([0, 0, 0.02]), grow, side, L, L * 0.55, 'fern', 'u', 0.0, 0.6, rng.random(), LEAF,
               lambda p: _unit(np.array([p[0], p[1], 0.0]) + UP * 1.2), lambda p: 0.45 + 0.55 * min(1.0, math.hypot(p[0], p[1]) / 0.8),
               droop=L * 0.38, segs=3, flip=bool(k % 2))
    return g, _meta(0.8, 1.0, 0.4, 1.0, 0.4)


# ---------------------------------------------------------------- forest floor debris
def _cap(g, centre, radius, sides, bark, jag, rng):
    """Ragged end disc (cut or broken wood) facing +z."""
    from vegtex import REGIONS
    u0, v0, u1, v1 = REGIONS[bark]
    mid = g.vert(centre + np.array([0, 0, jag * 0.5]), UP, ((u0 + u1) / 2, v0 + 0.02), 0, 0, TRUNK, 0.7)
    ring = []
    for s in range(sides):
        a = 2 * math.pi * s / sides
        p = centre + np.array([math.cos(a) * radius, math.sin(a) * radius, rng.uniform(0, jag)])
        ring.append(g.vert(p, UP, (u0 + (u1 - u0) * (0.5 + 0.4 * math.cos(a)), v0 + 0.05), 0, 0, TRUNK, 0.75))
    for s in range(sides):
        g.tri(mid, ring[s], ring[(s + 1) % sides])


def log_mesh(seed, lod):
    """A fallen trunk: bent tube lying on the floor, broken ends, two snapped limbs."""
    rng = np.random.default_rng(seed)
    g = Geo()
    L, r = 5.0, 0.26
    pts = [np.array([-L / 2 + L * k / 4, rng.normal(0, 0.12), r * 0.8 + rng.normal(0, 0.03)]) for k in range(5)]
    g.tube(pts, [r * (1.1 - 0.35 * k / 4) for k in range(5)], 7, 'bark_oak', TRUNK, [0] * 5, 0, [0.6] * 5, v_per_m=0.12)
    for k in (1, 3):
        b = pts[k] + np.array([0, 0, r * 0.6])
        d = _unit(np.array([rng.normal(0, 0.3), rng.choice([-1, 1]) * 0.8, 0.6]))
        g.tube([b, b + d * rng.uniform(0.5, 0.9)], [0.07, 0.04], 4, 'bark_twig', TRUNK, [0, 0], 0, [0.6, 0.7], v_per_m=0.4)
    return g, _meta(0.6, L / 2, 0.3, L / 2, 0.3)


def stump_mesh(seed, lod):
    """An old felled or broken stump with a ragged top."""
    rng = np.random.default_rng(seed)
    g = Geo()
    h, r = 0.6, 0.34
    pts = [np.array([0.0, 0.0, -0.1]), np.array([0.0, 0.0, h * 0.5]), np.array([0.0, 0.0, h])]
    g.tube(pts, [r * 1.35, r * 1.05, r], 8, 'bark_oak', TRUNK, [0, 0, 0], 0, [0.6, 0.7, 0.8], v_per_m=0.3)
    _cap(g, np.array([0.0, 0.0, h]), r, 8, 'bark_twig', 0.25, rng)
    return g, _meta(h + 0.25, r * 1.35, h / 2, r * 1.35, h / 2)


# ---------------------------------------------------------------- boulders
def _icosphere(sub):
    t = (1 + 5 ** 0.5) / 2
    v = [(-1, t, 0), (1, t, 0), (-1, -t, 0), (1, -t, 0), (0, -1, t), (0, 1, t), (0, -1, -t), (0, 1, -t),
         (t, 0, -1), (t, 0, 1), (-t, 0, -1), (-t, 0, 1)]
    v = [np.array(p, float) / np.linalg.norm(p) for p in v]
    f = [(0, 11, 5), (0, 5, 1), (0, 1, 7), (0, 7, 10), (0, 10, 11), (1, 5, 9), (5, 11, 4), (11, 10, 2), (10, 7, 6), (7, 1, 8),
         (3, 9, 4), (3, 4, 2), (3, 2, 6), (3, 6, 8), (3, 8, 9), (4, 9, 5), (2, 4, 11), (6, 2, 10), (8, 6, 7), (9, 8, 1)]
    for _ in range(sub):
        cache, nf = {}, []

        def mid(a, b):
            k = (min(a, b), max(a, b))
            if k not in cache:
                m = v[a] + v[b]
                v.append(m / np.linalg.norm(m))
                cache[k] = len(v) - 1
            return cache[k]
        for a, b, c in f:
            ab, bc, ca = mid(a, b), mid(b, c), mid(c, a)
            nf += [(a, ab, ca), (b, bc, ab), (c, ca, bc), (ab, bc, ca)]
        f = nf
    return v, f


# Rock styles: (squash x, y, z ranges, fracture planes, plane offset range, lump amplitude).
ROCK_STYLES = {
    'boulder': ((1.0, 1.35), (0.85, 1.1), (0.6, 0.78), 5, (0.6, 0.85), 0.16),
    'standing': ((0.75, 0.95), (0.6, 0.8), (1.05, 1.35), 6, (0.55, 0.8), 0.1),
    'block': ((1.05, 1.3), (0.8, 1.0), (0.7, 0.9), 9, (0.45, 0.7), 0.06),
}


def rock_mesh(seed, lod, style='boulder'):
    """A field stone: an icosphere with a few lumps, cut by fracture planes (flat broken faces),
    squashed to its style and sunk into the ground. Flat shaded; AO darkens the soil contact."""
    rng = np.random.default_rng(seed)
    (sx0, sx1), (sy0, sy1), (sz0, sz1), n_planes, (o0, o1), lump = ROCK_STYLES[style]
    v, f = _icosphere(2 if lod == 0 else 1)
    lumps = [(_unit(rng.normal(0, 1, 3)), rng.uniform(0.4, 1.0) * lump) for _ in range(6)]
    planes = [(_unit(rng.normal(0, 1, 3) * np.array([1.0, 1.0, 0.45])), rng.uniform(o0, o1)) for _ in range(n_planes)]
    sx, sy, sz = rng.uniform(sx0, sx1), rng.uniform(sy0, sy1), rng.uniform(sz0, sz1)
    pts = []
    for d in v:
        p = d * (1.0 + sum(a * max(0.0, float(d @ c)) ** 3 for c, a in lumps))
        for nrm, off in planes:
            k = float(p @ nrm)
            if k > off:
                p = p - nrm * (k - off)
        pts.append(np.array([p[0] * sx, p[1] * sy, p[2] * sz]))
    lo, hi = min(q[2] for q in pts), max(q[2] for q in pts)
    sink = lo + 0.22 * (hi - lo)  # about a fifth of the stone is buried
    pts = [q - np.array([0.0, 0.0, sink]) for q in pts]
    top = hi - sink
    centre = np.mean(pts, axis=0)
    g = Geo()
    from vegtex import REGIONS
    u0, v0, u1, v1 = REGIONS['rock']
    for a, b, c in f:
        n = np.cross(pts[b] - pts[a], pts[c] - pts[a])
        if np.linalg.norm(n) < 1e-9:
            continue
        tri = (a, b, c)
        if n @ ((pts[a] + pts[b] + pts[c]) / 3 - centre) < 0:
            tri, n = (a, c, b), -n
        ids = []
        for i in tri:
            d, q = v[i], pts[i]
            u = u0 + (u1 - u0) * (0.02 + 0.96 * (math.atan2(d[1], d[0]) / (2 * math.pi) + 0.5))
            vv = v0 + (v1 - v0) * (0.02 + 0.96 * (d[2] * 0.5 + 0.5))
            ao = 0.62 + 0.38 * min(1.0, max(0.0, q[2] / max(0.05, 0.45 * top)))
            ids.append(g.vert(q, n, (u, vv), 0.0, 0.0, ROCK, ao))
        g.tri(*ids)
    return g, _meta(top, 1.3 * max(sx, sy), 0.3, 1.3 * sx, 1.3 * sy)


# ---------------------------------------------------------------- registry
# name -> (family, evergreen, builder(seed, lod), seed, levels)
REGISTRY = {
    'oak': ('broadleaf', False, lambda s, l: broadleaf('oak', s, l), 11, 2),
    'beech': ('broadleaf', False, lambda s, l: broadleaf('beech', s, l), 23, 2),
    'birch': ('broadleaf', False, lambda s, l: broadleaf('birch', s, l), 37, 2),
    'spruce': ('conifer', True, lambda s, l: conifer('spruce', s, l), 41, 2),
    'fir': ('conifer', True, lambda s, l: conifer('fir', s, l), 53, 2),
    'pine': ('conifer', True, pine, 67, 2),
    'fruit': ('fruit', False, lambda s, l: broadleaf('fruit', s, l), 71, 2),
    'poplar': ('broadleaf', False, lambda s, l: broadleaf('poplar', s, l), 79, 2),
    'hedge_a': ('bush', False, lambda s, l: bush('hedge_a', s, l), 83, 2),
    'hedge_b': ('bush', False, lambda s, l: bush('hedge_b', s, l), 97, 2),
    'fern': ('fern', False, fern, 101, 1),
    'log': ('debris', False, log_mesh, 113, 1),
    'stump': ('debris', False, stump_mesh, 127, 1),
    'rock_a': ('rock', False, lambda s, l: rock_mesh(s, l, 'boulder'), 131, 2),
    'rock_b': ('rock', False, lambda s, l: rock_mesh(s, l, 'standing'), 137, 2),
    'rock_c': ('rock', False, lambda s, l: rock_mesh(s, l, 'block'), 149, 2),
}
