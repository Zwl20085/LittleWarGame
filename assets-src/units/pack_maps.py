"""
Pack the vehicle normal and ORM maps for shipping (5.0 Phase 4 stage 4, payload <= 40 MB).
Run with plain Python (Pillow) after the Blender builds, from the repo root:

    python assets-src/units/pack_maps.py [public/assets/units]

  *_n.png   -> *_n.webp    lossless (normals do not survive chroma subsampling)
  *_orm.png -> *_orm.webp  512 px, lossy q90 (roughness is a soft, noisy field)

and rewrites the `normal` / `orm` names in every asset json (live and wreck). Idempotent: a
json already pointing at .webp is left alone; a PNG is removed once its WebP is written.
"""
import json
import os
import sys

from PIL import Image

ORM_SIZE = 512
ORM_QUALITY = 90


def pack(path: str, kind: str) -> str:
    out = path[:-4] + '.webp'
    im = Image.open(path).convert('RGB')
    if kind == 'orm':
        im.resize((ORM_SIZE, ORM_SIZE), Image.LANCZOS).save(out, 'WEBP', quality=ORM_QUALITY, method=6)
    else:
        im.save(out, 'WEBP', lossless=True, method=6)
    os.remove(path)
    return os.path.basename(out)


def fix_refs(desc: dict, folder: str) -> bool:
    changed = False
    for block in (desc, desc.get('wreck') or {}):
        for key in ('normal', 'orm'):
            name = block.get(key)
            if not name or not name.endswith('.png'):
                continue
            src = os.path.join(folder, name)
            if os.path.exists(src):
                block[key] = pack(src, key)
            elif os.path.exists(src[:-4] + '.webp'):
                block[key] = name[:-4] + '.webp'
            else:
                raise FileNotFoundError(src)
            changed = True
    return changed


def main(folder: str) -> None:
    with open(os.path.join(folder, 'manifest.json'), encoding='utf8') as f:
        ids = json.load(f)['assets']
    for asset_id in ids:
        path = os.path.join(folder, f'{asset_id}.json')
        with open(path, encoding='utf8') as f:
            desc = json.load(f)
        if desc.get('kind') != 'tank' or not fix_refs(desc, folder):
            continue
        with open(path, 'w', encoding='utf8') as f:
            json.dump(desc, f, indent=1)
        sys.stdout.write(f'packed {asset_id}\n')


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else os.path.join('public', 'assets', 'units'))
