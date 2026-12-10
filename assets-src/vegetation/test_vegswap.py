"""Stage 10: texture and silhouette measures for the level-0 / level-1 swap (run: python -m pytest assets-src/vegetation -q)."""
import numpy as np

import vegswap as S


def _disc(n=64, r=20, rough=0.0, seed=1):
    yy, xx = np.mgrid[0:n, 0:n]
    ang = np.arctan2(yy - n / 2, xx - n / 2)
    rr = r * (1 + rough * np.sin(ang * 23 + seed))
    return np.hypot(yy - n / 2, xx - n / 2) <= rr


def test_crown_mask_is_what_differs_from_the_background():
    bg = np.full((32, 32, 3), 100.0)
    img = bg.copy()
    img[8:20, 10:22] = (40, 120, 40)
    m = S.crown_mask(img, bg)
    assert m.sum() == 12 * 12
    assert m[10, 12] and not m[0, 0]


def test_local_contrast_is_zero_on_flat_colour_and_grows_with_leaf_noise():
    m = np.ones((40, 40), bool)
    flat = np.full((40, 40, 3), 90.0)
    rng = np.random.default_rng(2)
    noisy = flat + rng.normal(0, 20, (40, 40, 1))
    assert S.local_contrast(flat, m) < 1e-6
    assert S.local_contrast(noisy, m) > 10


def test_edge_roughness_is_about_one_for_a_disc_and_higher_for_a_ragged_crown():
    smooth = S.edge_roughness(_disc())
    ragged = S.edge_roughness(_disc(rough=0.25))
    assert 0.9 < smooth < 1.3
    assert ragged > smooth * 1.2


def test_crown_height_in_pixels():
    m = np.zeros((50, 30), bool)
    m[10:41, 5:20] = True
    assert S.crown_height(m) == 31
