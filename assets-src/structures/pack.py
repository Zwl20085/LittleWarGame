"""
Pack the normal and ORM maps of the train and structure assets for shipping (5.0 trains and
fortifications), as assets-src/units/pack_maps.py does for the units. Plain Python (Pillow):

    python assets-src/structures/pack.py public/assets/trains public/assets/structures

  *_n.png   -> *_n.webp    lossless (normals do not survive chroma subsampling)
  *_orm.png -> *_orm.webp  512 px, lossy q90
and rewrites `normal` / `orm` in every asset json the folder's manifest lists. Idempotent.
"""
import json
import os
import sys

from PIL import Image

ORM_SIZE = 512
ORM_QUALITY = 90


def pack(path: str, key: str) -> str:
    out = path[:-4] + '.webp'
    im = Image.open(path).convert('RGB')
    if key == 'orm':
        im.resize((ORM_SIZE, ORM_SIZE), Image.LANCZOS).save(out, 'WEBP', quality=ORM_QUALITY, method=6)
    else:
        im.save(out, 'WEBP', lossless=True, method=6)
    os.remove(path)
    return os.path.basename(out)


def main(folders: list) -> None:
    for folder in folders:
        with open(os.path.join(folder, 'manifest.json'), encoding='utf8') as f:
            ids = json.load(f)['assets']
        for asset_id in ids:
            path = os.path.join(folder, f'{asset_id}.json')
            with open(path, encoding='utf8') as f:
                desc = json.load(f)
            changed = False
            for key in ('normal', 'orm'):
                name = desc.get(key, '')
                if not name.endswith('.png'):
                    continue
                src = os.path.join(folder, name)
                if os.path.exists(src):
                    desc[key] = pack(src, key)
                elif os.path.exists(src[:-4] + '.webp'):
                    desc[key] = name[:-4] + '.webp'
                else:
                    raise FileNotFoundError(src)
                changed = True
            if changed:
                with open(path, 'w', encoding='utf8') as f:
                    json.dump(desc, f, indent=1)
                sys.stdout.write(f'packed {asset_id}\n')


if __name__ == '__main__':
    main(sys.argv[1:] or [os.path.join('public', 'assets', 'trains'), os.path.join('public', 'assets', 'structures')])
