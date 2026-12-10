"""
Photographic inputs for the building bakes (5.0 Phase 5, stage 2): Poly Haven CC0 texture sets
in assets-src/buildings/textures/<slug>/ (downloaded by the main session; images only, read as
pixel data, nothing in those folders is executed). The diffuse maps are flattened (their
tile-scale light drift removed, as scripts/ground_photo_bake.py does) so a repeat every metre or
two does not show as stripes; the bake graphs (facadepaint.py) project them in object space
(box projection, real-world size per tile) and keep their own weathering layers on top.
"""
import os

import bpy
import numpy as np

TEX = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'textures')
_cache = {}


def _path(slug, kind):
    return os.path.join(TEX, slug, f'{slug}_{kind}_1k.jpg')


def available(slug, kind='diff'):
    return os.path.isfile(_path(slug, kind))


def _flatten(px, frac=0.06):
    """Divide each channel (linear) by its wrapped Gaussian blur, times its mean."""
    h, w, _ = px.shape
    fy, fx = np.fft.fftfreq(h)[:, None], np.fft.fftfreq(w)[None, :]
    g = np.exp(-2.0 * (np.pi * frac * max(h, w)) ** 2 * (fx ** 2 + fy ** 2))
    out = px.copy()
    for c in range(3):
        blur = np.real(np.fft.ifft2(np.fft.fft2(px[:, :, c]) * g))
        out[:, :, c] = px[:, :, c] * px[:, :, c].mean() / np.maximum(blur, 1e-4)
    return np.clip(out, 0, 1)


def image(slug, kind):
    """The map as a Blender image (diffuse flattened, in linear float; others raw, Non-Color)."""
    key = (slug, kind)
    if key in _cache:
        return _cache[key]
    src = bpy.data.images.load(_path(slug, kind), check_existing=False)
    if kind != 'diff':
        src.colorspace_settings.name = 'Non-Color'
        _cache[key] = src
        return src
    src.colorspace_settings.name = 'sRGB'
    w, h = src.size
    # 8-bit pixels come back sRGB-encoded: linearise, flatten, store as raw (Non-Color) floats,
    # which the shader then reads as the linear colour they are.
    px = np.array(src.pixels[:], np.float32).reshape(h, w, 4)[:, :, :3]
    lin = np.where(px <= 0.04045, px / 12.92, ((px + 0.055) / 1.055) ** 2.4)
    flat = _flatten(lin)
    img = bpy.data.images.new(f'{slug}_flat', w, h, alpha=False, float_buffer=True)
    img.colorspace_settings.name = 'Non-Color'
    img.pixels.foreach_set(np.concatenate([flat, np.ones((h, w, 1), np.float32)], axis=2).ravel())
    img.pack()
    bpy.data.images.remove(src)
    _cache[key] = img
    return img


def node(g, slug, kind, tile, blend=0.3):
    """Box-projected texture node over object space at `tile` metres per repeat: output socket."""
    n = g.node('ShaderNodeTexImage')
    n.image = image(slug, kind)
    n.projection = 'BOX'
    n.projection_blend = blend
    n.interpolation = 'Cubic'
    m = g.node('ShaderNodeMapping')
    m.inputs['Scale'].default_value = (1.0 / tile, 1.0 / tile, 1.0 / tile)
    g.link(g.pos, m.inputs['Vector'])
    g.link(m.outputs['Vector'], n.inputs['Vector'])
    return n.outputs['Color']


def luminance(g, col):
    bw = g.node('ShaderNodeRGBToBW')
    g.link(col, bw.inputs['Color'])
    return bw.outputs['Val']


def height(g, slug, tile):
    """Displacement map as a bump height (0..1)."""
    sep = g.node('ShaderNodeSeparateColor')
    g.link(node(g, slug, 'disp', tile), sep.inputs[0])
    return sep.outputs[0]
