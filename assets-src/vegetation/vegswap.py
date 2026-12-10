"""
Swap measures (5.0 vegetation, stage 10): what the eye sees change when a tree switches from level 0
to level 1, beyond mean colour and area. Inputs are screenshots of the same view (RGB float arrays),
one with the vegetation and one without (the background), so the crown mask is exact.

- crown_mask: pixels that differ from the background;
- local_contrast: mean standard deviation of luminance in 5x5 windows inside the crown (leaf-scale
  texture: a smooth hull scores low, leaf clumps and gaps score high);
- edge_roughness: silhouette perimeter over the perimeter of the same silhouette smoothed at 9 px
  (1 = smooth outline, > 1 = ragged leaf fringe);
- crown_height: the crown's height in pixels.
"""
import numpy as np
from scipy import ndimage

LUMA = np.array([0.2126, 0.7152, 0.0722])


def crown_mask(img, background, threshold=18.0):
    """Pixels where the image differs from the background by more than `threshold` (sum of |dRGB|)."""
    d = np.abs(np.asarray(img, float) - np.asarray(background, float)).sum(-1)
    return d > threshold


def local_contrast(img, mask, size=5):
    """Mean over the crown of the luminance standard deviation in size x size windows."""
    lum = np.asarray(img, float) @ LUMA
    m1 = ndimage.uniform_filter(lum, size)
    m2 = ndimage.uniform_filter(lum * lum, size)
    sd = np.sqrt(np.maximum(0.0, m2 - m1 * m1))
    inner = ndimage.binary_erosion(mask, iterations=size // 2) if mask.sum() > size * size * 4 else mask
    return float(sd[inner].mean()) if inner.any() else 0.0


def _perimeter(mask):
    return int((mask & ~ndimage.binary_erosion(mask)).sum())


def edge_roughness(mask, smooth=9):
    """Silhouette perimeter relative to the perimeter of the silhouette smoothed at `smooth` px."""
    if mask.sum() == 0:
        return 0.0
    blurred = ndimage.uniform_filter(mask.astype(float), smooth) > 0.5
    p0 = _perimeter(blurred)
    return float(_perimeter(mask) / max(1, p0))


def crown_height(mask):
    rows = np.where(mask.any(1))[0]
    return int(rows[-1] - rows[0] + 1) if len(rows) else 0
