"""
Post-bake step (5.0 perf, L0/L1 match): scale each facade card so its mean albedo and mask R equal
the mean of its source module's faces that face the card (level 0 is the reference), measured in
linear light through the module's kit-atlas UVs. Only the card pixels the bake covered count (the
background inside a gable or spire card is left out and left alone). The scale is clamped to
CLAMP and clamped cards are reported. Idempotent: run twice, the second scales are ~1.

    python assets-src/buildings/normalise_cards.py <bake dir>

Reads card_sources.json (written by make_buildings.py), facade.json / facade.webp / facade_m.webp
and the kits' .glb / .webp / _m.webp; rewrites facade.webp and facade_m.webp.
"""
import json
import os
import struct
import sys

import numpy as np
from PIL import Image

CLAMP = (0.8, 1.25)
KITS = ('town', 'landmark', 'factory', 'props')
COVERED = 12 / 255  # a card pixel the bake left at black is background


def srgb_to_linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def linear_to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * np.power(c, 1 / 2.4) - 0.055)


def load_glb(path):
    b = open(path, 'rb').read()
    jl = struct.unpack_from('<I', b, 12)[0]
    j = json.loads(b[20:20 + jl])
    bin_ = b[20 + jl + 8:]

    def acc(i):
        a = j['accessors'][i]
        v = j['bufferViews'][a['bufferView']]
        n = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}[a['type']]
        dt = {5126: np.float32, 5125: np.uint32, 5123: np.uint16, 5121: np.uint8}[a['componentType']]
        off = v.get('byteOffset', 0) + a.get('byteOffset', 0)
        return np.frombuffer(bin_, dtype=dt, count=a['count'] * n, offset=off).reshape(a['count'], n)
    return {m['name']: m for m in j['meshes']}, acc


def module_mean(kit_dir, kit, name, normal_blender, drop, rng):
    """Area-weighted mean (linear albedo RGB, mask R) over the module's faces facing the card."""
    meshes, acc = load_glb(os.path.join(kit_dir, f'{kit}.glb'))
    alb = srgb_to_linear(np.asarray(Image.open(os.path.join(kit_dir, f'{kit}.webp')).convert('RGB'), np.float32) / 255)
    msk = np.asarray(Image.open(os.path.join(kit_dir, f'{kit}_m.webp')).convert('RGB'), np.float32) / 255
    x, y, z = normal_blender
    view = np.array([x, z, -y], np.float64)  # Blender -> glTF axes
    H, W = alb.shape[:2]
    sa, sm, ws = np.zeros(3), 0.0, 0.0
    for pr in meshes[name]['primitives']:
        P = acc(pr['attributes']['POSITION']).astype(np.float64)
        UV = acc(pr['attributes']['TEXCOORD_0']).astype(np.float64)
        var = acc(pr['attributes']['_VAR'])[:, 0] if '_VAR' in pr['attributes'] else np.zeros(len(P))
        idx = acc(pr['indices']).reshape(-1, 3) if 'indices' in pr else np.arange(len(P)).reshape(-1, 3)
        for t in idx:
            if any(int(round(float(var[v]))) in drop for v in t):
                continue
            a, b, c = P[t]
            nrm = np.cross(b - a, c - a)
            area = np.linalg.norm(nrm) / 2
            if area < 1e-6 or np.dot(nrm / (2 * area), view) < 0.7:
                continue
            k = max(1, int(area * 40))
            r1, r2 = rng.random(k), rng.random(k)
            s = np.sqrt(r1)
            uv = (1 - s)[:, None] * UV[t[0]] + (s * (1 - r2))[:, None] * UV[t[1]] + (s * r2)[:, None] * UV[t[2]]
            px = np.clip(((uv[:, 0] % 1) * W).astype(int), 0, W - 1)
            py = np.clip(((uv[:, 1] % 1) * H).astype(int), 0, H - 1)  # glTF UV: v down, image row 0 at top
            w = area / k
            sa += alb[py, px].sum(0) * w
            sm += msk[py, px, 0].sum() * w
            ws += w * k
    return (sa / ws, sm / ws) if ws > 0 else (None, None)


def main(d):
    src = json.load(open(os.path.join(d, 'card_sources.json'), encoding='utf8'))
    fac = json.load(open(os.path.join(d, 'facade.json'), encoding='utf8'))
    alb = srgb_to_linear(np.asarray(Image.open(os.path.join(d, 'facade.webp')).convert('RGB'), np.float32) / 255)
    msk = np.asarray(Image.open(os.path.join(d, 'facade_m.webp')).convert('RGB'), np.float32) / 255
    H, W = alb.shape[:2]
    kit_of = {}
    for kit in KITS:
        if os.path.exists(os.path.join(d, f'{kit}.glb')):
            for name in load_glb(os.path.join(d, f'{kit}.glb'))[0]:
                kit_of.setdefault(name, kit)
    rng = np.random.default_rng(1)
    gains = {}
    order = sorted(src, key=lambda k: src[k]['sameAs'] is not None)  # the sources of `sameAs` first
    for card in order:
        spec = src[card]
        r = fac['cards'][card]
        x0, x1 = int(round(r[0] * W)), int(round(r[2] * W))
        y0, y1 = sorted((int(round((1 - r[1]) * H)), int(round((1 - r[3]) * H))))
        reg_a, reg_m = alb[y0:y1, x0:x1], msk[y0:y1, x0:x1]
        cov = reg_a.max(2) > srgb_to_linear(np.float32(COVERED))
        if spec['sameAs']:
            g, gr, note = gains[spec['sameAs']][0], gains[spec['sameAs']][1], f"same as {spec['sameAs']}"
        else:
            mean, mr = module_mean(d, kit_of[spec['module']], spec['module'], spec['normal'], spec['drop'], rng)
            if mean is None or cov.sum() < 50:
                print(f'{card:12s} skipped (no faces facing the card or no coverage)')
                continue
            cm = reg_a[cov].mean(0)
            cmr = float(reg_m[cov][:, 0].mean())
            raw = mean / np.maximum(cm, 1e-4)
            rawr = mr / cmr if cmr > 0.02 else 1.0
            g = np.clip(raw, *CLAMP)
            gr = float(np.clip(rawr, *CLAMP))
            note = 'CLAMPED' if (np.any(np.abs(raw - g) > 1e-6) or abs(rawr - gr) > 1e-6) else ''
        gains[card] = (g, gr)
        reg_a[cov] *= g
        reg_m[..., 0][cov] *= gr
        print(f'{card:12s} albedo x {np.round(g, 3).tolist()} mask R x {gr:.3f} covered {cov.mean():.2f} {note}')
    Image.fromarray((linear_to_srgb(alb) * 255 + 0.5).astype(np.uint8)).save(os.path.join(d, 'facade.webp'), quality=90)
    Image.fromarray((np.clip(msk, 0, 1) * 255 + 0.5).astype(np.uint8)).save(os.path.join(d, 'facade_m.webp'), quality=92)


if __name__ == '__main__':
    main(sys.argv[1])
