"""Stage 9: level 1 derived from level 0 (run: python -m pytest assets-src/vegetation -q)."""
import numpy as np

import vegderive as D
import vegspecies as V
from vegmesh import EVERGREEN_MASS, LEAF, MASS, NEEDLE, PINE_MASS, Geo


def test_raster_area_of_a_unit_square_seen_from_above():
    g = Geo()
    a = g.vert((0, 0, 0), (0, 0, 1), (0, 0), 0, 0, 2.25, 1)
    b = g.vert((1, 0, 0), (0, 0, 1), (0, 0), 0, 0, 2.25, 1)
    c = g.vert((1, 1, 0), (0, 0, 1), (0, 0), 0, 0, 2.25, 1)
    d = g.vert((0, 1, 0), (0, 0, 1), (0, 0), 0, 0, 2.25, 1)
    g.tri(a, b, c)
    g.tri(a, c, d)
    area = D.raster_area(np.array(g.P), g.tris, elev=np.pi / 2 - 1e-6, cell=0.02)
    assert abs(area - 1.0) < 0.06


def test_kmeans_is_deterministic_and_finds_separate_groups():
    rng = np.random.default_rng(3)
    X = np.concatenate([rng.normal((0, 0, 0), 0.1, (50, 3)), rng.normal((5, 0, 0), 0.1, (50, 3))])
    C1, lab1 = D.kmeans(X, 2)
    C2, lab2 = D.kmeans(X, 2)
    assert np.allclose(C1, C2) and (lab1 == lab2).all()
    assert sorted(round(float(c[0])) for c in C1) == [0, 5]


def test_solve_scale_bisects_to_the_target():
    s = D.solve_scale(lambda x: x * x * 10.0, 14.4)
    assert abs(s - 1.2) < 0.01


def _areas(name, parts0, parts1):
    fam, ev, build, seed, lv = V.REGISTRY[name]
    g0, _ = build(seed, 0)
    g1, _ = build(seed, 1)
    a0 = D.raster_area(np.array(g0.P), D.part_tris(g0, parts0))
    a1 = D.raster_area(np.array(g1.P), D.part_tris(g1, parts1))
    return g0, g1, a0, a1


def test_level1_matches_level0_covered_screen_area_and_budget():
    cases = (('oak', (LEAF, MASS), (MASS,)), ('birch', (LEAF, MASS), (MASS,)), ('spruce', (NEEDLE,), (EVERGREEN_MASS,)),
             ('fir', (NEEDLE,), (EVERGREEN_MASS,)), ('pine', (NEEDLE,), (PINE_MASS,)))
    # Stage 8d level-1 triangle counts: stage 9 stays at or under them.
    # Stage 10: broadleaf + 6 x LEVEL1_EXTRA_LIMBS (the Lead's +48 for the winter skeleton).
    budget = {'oak': 222 + 48, 'birch': 222 + 48, 'spruce': 172, 'fir': 172, 'pine': 180}
    for name, p0, p1 in cases:
        g0, g1, a0, a1 = _areas(name, p0, p1)
        ratio = a0 * V.LEVEL1_COVER[name] / a1
        assert 0.95 <= ratio <= 1.05, (name, ratio)
        assert g1.triangles <= budget[name], (name, g1.triangles)
        assert g1.triangles < g0.triangles / 2, name


def _branch_tris(g):
    from vegmesh import BRANCH
    return sum(1 for t in g.tris if abs(g.part[t[0]] - BRANCH) < 0.01)


def test_level1_broadleaf_keeps_up_to_8_largest_secondary_limbs_within_48_triangles():
    """Stage 10 (Lead): winter level 1 read as a pole with a blur; its skeleton gains the largest
    remaining limbs of level 0 as 3-sided single-segment prisms (6 triangles each)."""
    assert V.LEVEL1_EXTRA_LIMBS == 8
    for name, seed in (('oak', 11), ('birch', 13)):
        g, _ = V.broadleaf(name, seed, 1)
        extra = _branch_tris(g) - 3 * 12
        assert 0 < extra <= 48, (name, extra)
        assert extra % 6 == 0
