"""
5.0 ground: builds the photographic ground layer set from downloaded Poly Haven (CC0) sources.

Inputs (downloads only, never executed):
    assets-src/ground/<slug>/          one directory per Poly Haven texture: *_diff_*, *_nor_gl_*,
                                       optional *_disp_* (height); jpg or png
    assets-src/ground/photo_layers.json  layer -> {"slug": ..., "tile": metres} or {"proc": true}
Outputs (same stack format as the procedural set, see make_ground_textures.py):
    public/assets/ground/photo/ground_albedo.webp, ground_normal.webp, ground_meta.json (set "photo")

Layers marked "proc" (row layers whose direction the shader controls: stubble, plough) are copied
from the procedural stack. Run with Blender's Python (numpy and an image writer, no other deps):
    blender -b --factory-startup --python scripts/ground_photo_bake.py -- [size=1024]
"""
import glob
import json
import os
import sys

import bpy
import numpy as np

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SRC = os.path.join(ROOT, "assets-src", "ground")
PROC = os.path.join(ROOT, "public", "assets", "ground")
OUT = os.path.join(PROC, "photo")
LAYERS = ["grass", "stubble", "plough", "road", "forest", "gravel", "mud", "rock", "churn"]


def load_rgba(path):
    """Image file -> float array (H, W, 4), row 0 at the top, stored values (no colour conversion)."""
    im = bpy.data.images.load(path, check_existing=False)
    im.colorspace_settings.name = "Non-Color"
    w, h = im.size
    px = np.empty(w * h * 4, dtype=np.float32)
    im.pixels.foreach_get(px)
    bpy.data.images.remove(im)
    return np.flipud(px.reshape(h, w, 4))


def resize(a, n):
    """Box-filter down (or nearest up) to n x n."""
    h, w = a.shape[:2]
    if h % n == 0 and w % n == 0:
        return a.reshape(n, h // n, n, w // n, a.shape[2]).mean(axis=(1, 3))
    yi = (np.arange(n) * h // n)
    xi = (np.arange(n) * w // n)
    return a[yi][:, xi]


def find(slug, kind):
    hits = sorted(glob.glob(os.path.join(SRC, slug, f"*_{kind}_*")))
    hits = [h for h in hits if h.lower().endswith((".jpg", ".jpeg", ".png"))]
    return hits[0] if hits else None


def srgb_to_linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def flatten(a, frac=0.05):
    """Remove the tile-scale light/colour drift: divide each channel by its wrapped Gaussian blur
    (sigma = frac x tile), times the channel mean. A photo's soft blotches repeat every tile and
    read as regular stripes at close zoom; the shader's own mottle supplies large-scale variation."""
    n = a.shape[0]
    f = np.fft.fftfreq(n)
    g = np.exp(-2.0 * (np.pi * frac * n) ** 2 * (f[:, None] ** 2 + f[None, :] ** 2))
    lin = srgb_to_linear(np.clip(a, 0, 1))
    out = np.empty_like(lin)
    for c in range(lin.shape[2]):
        blur = np.real(np.fft.ifft2(np.fft.fft2(lin[:, :, c]) * g))
        out[:, :, c] = lin[:, :, c] * lin[:, :, c].mean() / np.maximum(blur, 1e-4)
    out = np.clip(out, 0, 1)
    return np.where(out <= 0.0031308, out * 12.92, 1.055 * out ** (1 / 2.4) - 0.055)


def photo_layer(slug, n):
    """(albedo sRGB HxWx3, packed normal HxWx3: R = n.x, G = n.z (rows downward), B = height)."""
    diff = find(slug, "diff") or find(slug, "diffuse")
    nor = find(slug, "nor_gl")
    if not diff or not nor:
        raise SystemExit(f"{slug}: needs *_diff_* and *_nor_gl_* images in {os.path.join(SRC, slug)}")
    alb = resize(load_rgba(diff)[:, :, :3], n)
    nrm = resize(load_rgba(nor)[:, :, :3], n) * 2.0 - 1.0
    nrm /= np.maximum(1e-6, np.linalg.norm(nrm, axis=2, keepdims=True))
    disp = find(slug, "disp")
    if disp:
        h = resize(load_rgba(disp)[:, :, :1], n)[:, :, 0]
    else:
        h = np.dot(srgb_to_linear(alb), [0.2126, 0.7152, 0.0722])
    h = (h - np.percentile(h, 1)) / max(1e-6, np.percentile(h, 99) - np.percentile(h, 1))
    # OpenGL normals: +y points up the image (toward row 0) = toward -z in the game's layout.
    packed = np.stack([0.5 + 0.5 * nrm[:, :, 0], 0.5 - 0.5 * nrm[:, :, 1], np.clip(h, 0, 1)], axis=2)
    return flatten(alb), packed


def save_stack(path, layers, n):
    img = np.concatenate(layers, axis=0)
    rgba = np.ones((img.shape[0], n, 4), dtype=np.float32)
    rgba[:, :, :3] = img
    im = bpy.data.images.new(os.path.basename(path), width=n, height=img.shape[0], alpha=False)
    im.colorspace_settings.name = "Non-Color"
    im.pixels.foreach_set(np.flipud(rgba).ravel())
    im.file_format = "WEBP"
    im.filepath_raw = path
    im.save(filepath=path, quality=90)
    bpy.data.images.remove(im)


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    n = int(argv[0]) if argv else 1024
    spec = json.load(open(os.path.join(SRC, "photo_layers.json"), encoding="utf-8"))
    proc_meta = json.load(open(os.path.join(PROC, "ground_meta.json"), encoding="utf-8"))
    proc_alb = proc_nor = None
    albedo, normal, meta = [], [], []
    for k, name in enumerate(LAYERS):
        s = spec[name]
        if s.get("proc"):
            if proc_alb is None:
                pn = proc_meta["size"]
                proc_alb = load_rgba(os.path.join(PROC, "ground_albedo.webp"))[:, :, :3]
                proc_nor = load_rgba(os.path.join(PROC, "ground_normal.webp"))[:, :, :3]
            a = resize(proc_alb[k * pn:(k + 1) * pn], n)
            nh = resize(proc_nor[k * pn:(k + 1) * pn], n)
            pm = proc_meta["layers"][k]
            tile, amp, source = pm["tile"], pm["amp"], "procedural (assets-src/ground/make_ground_textures.py)"
        else:
            a, nh = photo_layer(s["slug"], n)
            tile, amp, source = float(s["tile"]), float(s.get("amp", 0.05)), f"polyhaven:{s['slug']}"
        albedo.append(a)
        normal.append(nh)
        mean = srgb_to_linear(a).reshape(-1, 3).mean(axis=0)
        meta.append({"name": name, "tile": tile, "amp": amp, "mean": [round(float(v), 4) for v in mean], "source": source})
        print(f"layer {k} {name}: {source}, tile {tile} m, mean linear {mean.round(3)}")
    os.makedirs(OUT, exist_ok=True)
    save_stack(os.path.join(OUT, "ground_albedo.webp"), albedo, n)
    save_stack(os.path.join(OUT, "ground_normal.webp"), normal, n)
    with open(os.path.join(OUT, "ground_meta.json"), "w", encoding="utf-8") as f:
        json.dump({"size": n, "set": "photo", "layers": meta}, f, indent=1)


main()
