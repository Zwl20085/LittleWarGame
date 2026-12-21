"""
GPU-compressed (KTX2 / Basis Universal) copies of the shipped textures (5.1 video-memory cut).
Run from the repo root with plain Python (Pillow) and the KTX-Software tools (see README.md):

    python assets-src/textures/make_ktx2.py [--force] [--only <substring>]

For every image under the table's `dirs` (and the layer stacks in `arrays`) it writes
`<name>.ktx2` next to the shipped image, with a full box-filtered mip chain, and lists it in
public/assets/ktx2.json, which the game reads to decide which files have a compressed copy.
The shipped .webp/.png stay: they are the fallback for GPUs without BC7/ASTC and for any load
failure. Inputs are the shipped images themselves, so the compressed copy matches what the game
shows today. Re-runs skip files whose source, settings and encoder are unchanged (`stamp`).
"""
import hashlib
import json
import os
import subprocess
import sys
import tempfile

from PIL import Image

ROOT = 'public/assets'
TABLE = 'assets-src/textures/ktx2_table.json'
MANIFEST = os.path.join(ROOT, 'ktx2.json')
IMAGE_EXT = ('.webp', '.png')


def kind_of(rel: str, table: dict) -> str:
    """Map kind from the name; the table's `kindOverride` (path prefix -> kind) wins."""
    for prefix, kind in table['kindOverride'].items():
        if rel.startswith(prefix):
            return kind
    stem = os.path.splitext(os.path.basename(rel))[0]
    if stem.endswith(('_n', '_normal')):
        return 'normal'
    if stem.endswith(('_m', '_orm', '_dirt')):
        return 'mask'
    return 'albedo'


def encoder_args(table: dict, kind: str, wrap: bool, mode: str) -> list:
    """ktx create arguments for one texture (format, transfer, mips, codec)."""
    k = table['kinds'][kind]
    srgb = k['tf'] == 'srgb'
    channels = {'RGBA': 'R8G8B8A8', 'RGB': 'R8G8B8'}[mode]
    args = ['--format', channels + ('_SRGB' if srgb else '_UNORM'), '--assign-tf', k['tf'], '--assign-primaries', 'srgb' if srgb else 'none']
    args += table['mipmap'] + ['--mipmap-wrap', 'wrap' if wrap else 'clamp']
    return args + table['codecs'][k['codec']]


def stamp(paths: list, args: list, version: str) -> str:
    h = hashlib.sha256(version.encode())
    h.update(json.dumps(args).encode())
    for p in paths:
        with open(p, 'rb') as f:
            h.update(f.read())
    return h.hexdigest()[:16]


def prepare(src: str, flip: bool, tmp: str, layers: int) -> tuple:
    """Decode the shipped image to PNG layer files (RGB or RGBA; L becomes RGB as three uploads it)."""
    im = Image.open(src)
    im = im.convert('RGBA' if 'A' in im.getbands() else 'RGB')
    if flip:
        im = im.transpose(Image.FLIP_TOP_BOTTOM)
    w, h = im.size
    lh = h // layers
    if lh * layers != h:
        raise ValueError(f'{src}: height {h} is not {layers} layers')
    out = []
    for i in range(layers):
        p = os.path.join(tmp, f'l{i}.png')
        im.crop((0, i * lh, w, (i + 1) * lh)).save(p)
        out.append(p)
    return out, im.mode


def encode(table: dict, rel: str, kind: str, layers: int, wrap: bool, old: dict, force: bool) -> dict:
    src = os.path.join(ROOT, rel)
    dst_rel = os.path.splitext(rel)[0] + '.ktx2'
    dst = os.path.join(ROOT, dst_rel)
    flip = any(rel.startswith(p) for p in table['flipY'])
    with tempfile.TemporaryDirectory() as tmp:
        pngs, mode = prepare(src, flip, tmp, layers)
        args = encoder_args(table, kind, wrap, mode) + (['--layers', str(layers)] if layers > 1 else [])
        key = stamp([src], args + ['flip' if flip else ''], table['encoder']['version'])
        prev = old.get(rel)
        if not force and prev and prev.get('stamp') == key and os.path.exists(dst):
            return prev
        cmd = [os.path.abspath(table['encoder']['path']), 'create'] + args + pngs + [dst]
        res = subprocess.run(cmd, capture_output=True, text=True)
        if res.returncode != 0:
            raise RuntimeError(f'{rel}: ktx create failed\n{res.stdout}\n{res.stderr}')
    entry = {'ktx2': dst_rel, 'kind': kind, 'codec': table['kinds'][kind]['codec'], 'layers': layers, 'flipY': flip, 'bytes': os.path.getsize(dst), 'stamp': key}
    print(f"{rel:48} {entry['codec']:6} {os.path.getsize(src) / 1024:8.0f} KB -> {entry['bytes'] / 1024:8.0f} KB")
    return entry


def candidates(table: dict) -> list:
    """(relative path, kind, layers, wrap) for every texture the table covers."""
    out = []
    for d in table['dirs']:
        for name in sorted(os.listdir(os.path.join(ROOT, d))):
            rel = f'{d}/{name}'
            if not name.lower().endswith(IMAGE_EXT) or rel in table['skip']:
                continue
            w, h = Image.open(os.path.join(ROOT, rel)).size
            if min(w, h) < table['minSize']:
                continue
            out.append((rel, kind_of(rel, table), 1, any(rel.startswith(p) for p in table['wrap'])))
    for a in table['arrays']:
        out.append((a['file'], a['kind'], a['layers'], a['wrap']))
    return out


def main() -> None:
    force = '--force' in sys.argv
    only = sys.argv[sys.argv.index('--only') + 1] if '--only' in sys.argv else ''
    with open(TABLE, encoding='utf8') as f:
        table = json.load(f)
    if not os.path.exists(table['encoder']['path']):
        sys.exit(f"encoder not found at {table['encoder']['path']} (see assets-src/textures/README.md)")
    old = {}
    if os.path.exists(MANIFEST):
        with open(MANIFEST, encoding='utf8') as f:
            old = json.load(f).get('files', {})
    files = {}
    for rel, kind, layers, wrap in candidates(table):
        if only and only not in rel:
            if rel in old:
                files[rel] = old[rel]
            continue
        files[rel] = encode(table, rel, kind, layers, wrap, old, force)
    with open(MANIFEST, 'w', encoding='utf8', newline='\n') as f:
        json.dump({'version': 1, 'encoder': table['encoder']['version'], 'files': files}, f, indent=1, sort_keys=True)
        f.write('\n')
    total = sum(e['bytes'] for e in files.values())
    print(f'{len(files)} files, {total / 2 ** 20:.1f} MB of KTX2; manifest {MANIFEST}')


if __name__ == '__main__':
    main()
