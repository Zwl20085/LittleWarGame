"""
Adds the rocket-launcher man to the shipped soldier (6.0 stage E) without baking the soldier again: a bake lays the
atlas out anew, and the compressed textures would no longer fit. Needs Blender's Python for the rig (soldier_rig.py) and
numpy; run once, after make_rifleman.py and the texture step:

    python assets-src/units/add_launcher.py <repo root> [output directory]

Kit bit 512 `launcher`: everything the rifleman wears except his rifle, and a launcher tube on the weapon frame. The
tube is rigid: its pose in every frame is the pose of the rifle, read back from the vertex animation itself. It is
coloured from one steel texel of the rifle. Run on a soldier that has the bit already it changes nothing.
"""
import json
import os
import struct
import sys

import bpy  # noqa: F401  (registers mathutils)
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import soldier_rig as R  # noqa: E402

REPO = sys.argv[1]
UNITS = os.path.join(REPO, 'public', 'assets', 'units')
OUT = sys.argv[2] if len(sys.argv) > 2 else UNITS
BIT = 512
RIFLED = 1 | 4 | 32 | 64
# Along the weapon frame (m): x forward, z up. (radius, x) of each ring, per level, and the sides of a ring.
TUBE = [(0.07, -0.33), (0.05, -0.23), (0.05, 0.56), (0.068, 0.58), (0.068, 0.68), (0.012, 0.82)]
LEVELS = [(TUBE, 8), ([TUBE[0], TUBE[2], TUBE[4], TUBE[5]], 4), ([(0.058, -0.33), (0.05, 0.8)], 3)]
AXIS_Z = 0.05
GRIP = [((-0.02, 0.02), (-0.016, 0.016), (-0.1, 0.0)), ((0.24, 0.28), (-0.016, 0.016), (-0.1, 0.0))]


def read_glb(path):
    b = open(path, 'rb').read()
    n = struct.unpack('<I', b[12:16])[0]
    return json.loads(b[20:20 + n]), b[28 + n:]


def launcher(rings, sides, grips):
    """Points, normals (weapon frame) and triangles."""
    pts, nrm, tri = [], [], []
    for i, (r, x) in enumerate(rings):
        for k in range(sides):
            a = 2 * np.pi * k / sides
            pts.append((x, r * np.cos(a), AXIS_Z + r * np.sin(a)))
            nrm.append((0, np.cos(a), np.sin(a)))
            if i:
                p, q = (i - 1) * sides + k, (i - 1) * sides + (k + 1) % sides
                tri += [(p, q + sides, q), (p, p + sides, q + sides)]
    c = len(pts)
    pts.append((rings[0][1], 0, AXIS_Z))
    nrm.append((-1, 0, 0))
    tri += [(c, k, (k + 1) % sides) for k in range(sides)]
    for xs, ys, zs in GRIP if grips else []:
        o = len(pts)
        for x in xs:
            for y in ys:
                for z in zs:
                    pts.append((x, y, z))
                    nrm.append(((-1 if x == xs[0] else 1), (-1 if y == ys[0] else 1), -0.5))
        for f in ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4)):
            tri += [(o + f[0], o + f[1], o + f[2]), (o + f[0], o + f[2], o + f[3])]
    n = np.array(nrm, float)
    return np.array(pts, float), n / np.linalg.norm(n, axis=1)[:, None], np.array(tri)


def oct_encode(n):
    n = n / np.abs(n).sum(axis=-1, keepdims=True)
    e = n[..., :2].copy()
    neg = n[..., 2] < 0
    s = np.where(e >= 0, 1.0, -1.0)
    e[neg] = ((1 - np.abs(n[..., :2][..., ::-1])) * s)[neg]
    return np.clip(np.round((e * 0.5 + 0.5) * 255), 0, 255).astype(np.uint8)


def rigid(p, q):
    """Rotation and shift of every frame that take points p (n, 3) to q (frames, n, 3)."""
    pc, qc = p.mean(0), q.mean(1)
    h = np.einsum('ni,fnj->fij', p - pc, q - qc[:, None])
    u, _, vt = np.linalg.svd(h)
    d = np.sign(np.linalg.det(np.einsum('fji,fkj->fik', vt, u)))
    vt[:, 2] *= d[:, None]
    r = np.einsum('fji,fkj->fik', vt, u)
    return r, qc - np.einsum('fij,j->fi', r, pc)


def main():
    desc = json.load(open(os.path.join(UNITS, 'rifleman.json'), encoding='utf8'))
    if 'launcher' in desc['variants']:
        print('the soldier has a launcher already')
        return
    js, raw = read_glb(os.path.join(UNITS, 'rifleman.glb'))
    vat = open(os.path.join(UNITS, 'rifleman_vat.bin'), 'rb').read()
    frames = desc['frames']
    lo, hi = np.array(desc['bounds']['min']), np.array(desc['bounds']['max'])
    gun = np.array(R.rest_frames()['gun'])
    to_gltf = np.array([[1, 0, 0], [0, 0, 1], [0, -1, 0]], float)

    def accessor(i):
        a = js['accessors'][i]
        v = js['bufferViews'][a['bufferView']]
        w = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3}[a['type']]
        t = {5126: '<f4', 5123: '<u2'}[a['componentType']]
        return np.frombuffer(raw, t, a['count'] * w, v['byteOffset']).reshape(a['count'], w).copy()

    levels, out_lods, pose, steel = [], [], None, None
    for d, lod in enumerate(desc['lods']):
        prim = js['meshes'][d]['primitives'][0]
        at = {k: accessor(v) for k, v in prim['attributes'].items()}
        idx = accessor(prim['indices']).ravel()
        n = lod['vertices']
        pos = lo + np.frombuffer(vat, '<u2', frames * n * 3, lod['posOffset']).reshape(frames, n, 3) / 65535 * (hi - lo)
        nrm = np.frombuffer(vat, 'u1', frames * n * 2, lod['nrmOffset']).reshape(frames, n, 2)
        rest = np.zeros((n, 3))
        rest[at['_VID'].ravel().round().astype(int)] = at['POSITION']
        var = np.zeros(n, int)
        var[at['_VID'].ravel().round().astype(int)] = at['_VAR'].ravel().round().astype(int)
        local = ((rest @ to_gltf) - gun[:3, 3]) @ gun[:3, :3]  # (weapon frame)
        if pose is None:
            seed = (var == RIFLED) & (local[:, 0] > 0.3) & (np.abs(local[:, 1]) < 0.06) & (np.abs(local[:, 2]) < 0.08)
            pose = rigid(rest[seed], pos[:, seed])
        r, t = pose
        off = np.linalg.norm(np.einsum('fij,nj->fni', r, rest) + t[:, None] - pos, axis=2).max(0)
        rifle = (var == RIFLED) & (off < 0.004)
        assert rifle.sum() > 8 and local[rifle][:, 0].min() < -0.2, 'the rifle was not found'
        print(f"{lod['mesh']}: {rifle.sum()} rifle vertices, rigid within {off[rifle].max() * 1000:.2f} mm")
        # The launcher in the rest pose, then in every frame.
        p, m, tri = launcher(*LEVELS[d], grips=d == 0)
        p = (p @ gun[:3, :3].T + gun[:3, 3]) @ to_gltf.T
        m = m @ gun[:3, :3].T @ to_gltf.T
        P = np.einsum('fij,nj->fni', r, p) + t[:, None]
        N = np.einsum('fij,nj->fni', r, m)
        vid = at['_VID'].ravel().round().astype(int)
        if steel is None:
            steel = at['TEXCOORD_0'][np.argmax(np.where(rifle[vid], local[vid][:, 0], -9))]  # (the muzzle's texel)
        wears = ((var & 1) == 1) & ~rifle
        at['_VAR'] = (at['_VAR'].round().astype(int) + BIT * wears[vid][:, None]).astype('<f4')
        k = len(p)
        base = len(vid)
        at['_VAR'] = np.vstack([at['_VAR'], np.full((k, 1), BIT, '<f4')])
        at['_VID'] = np.vstack([at['_VID'], np.arange(n, n + k, dtype='<f4')[:, None]])
        at['POSITION'] = np.vstack([at['POSITION'], p.astype('<f4')])
        at['NORMAL'] = np.vstack([at['NORMAL'], m.astype('<f4')])
        at['TEXCOORD_0'] = np.vstack([at['TEXCOORD_0'], np.repeat(steel[None], k, 0)])
        levels.append((lod['mesh'], prim, at, np.concatenate([idx, (tri + base).ravel()]).astype('<u2'), np.concatenate([pos, P], 1), np.concatenate([nrm, oct_encode(N)], 1)))
        desc['triangles'][d] += len(tri)

    # Vertex animation: the box may have grown by the tube.
    lo2 = np.minimum(lo, np.min([x[4].min((0, 1)) for x in levels], 0))
    hi2 = np.maximum(hi, np.max([x[4].max((0, 1)) for x in levels], 0))
    blob = b''
    for name, _, _, _, P, N in levels:
        q = np.clip(np.round((P - lo2) / (hi2 - lo2) * 65535), 0, 65535).astype('<u2').tobytes()
        out_lods.append({'mesh': name, 'vertices': P.shape[1], 'posOffset': len(blob), 'nrmOffset': len(blob) + len(q)})
        blob += q + N.tobytes()
        blob += b'\0' * (-len(blob) % 4)
    desc['lods'] = out_lods
    desc['bounds'] = {'min': [float(x) for x in lo2], 'max': [float(x) for x in hi2]}
    desc['precisionMm'] = [round(float(x) / 65535 * 1000, 3) for x in hi2 - lo2]
    desc['variants']['launcher'] = BIT

    # Mesh file: the same accessors, longer.
    data = b''
    for _, prim, at, idx, _, _ in levels:
        for i, arr in [(prim['attributes'][k], v) for k, v in at.items()] + [(prim['indices'], idx)]:
            a = js['accessors'][i]
            a['count'] = len(arr)
            if 'min' in a:
                a['min'], a['max'] = [float(x) for x in arr.min(0)], [float(x) for x in arr.max(0)]
            v = js['bufferViews'][a['bufferView']]
            v['byteOffset'], v['byteLength'] = len(data), arr.nbytes
            data += arr.tobytes()
            data += b'\0' * (-len(data) % 4)
    js['buffers'][0]['byteLength'] = len(data)
    head = json.dumps(js, separators=(',', ':')).encode()
    head += b' ' * (-len(head) % 4)
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, 'rifleman.glb'), 'wb') as f:
        f.write(struct.pack('<4sII', b'glTF', 2, 28 + len(head) + len(data)) + struct.pack('<I4s', len(head), b'JSON') + head + struct.pack('<I4s', len(data), b'BIN\0') + data)
    with open(os.path.join(OUT, 'rifleman_vat.bin'), 'wb') as f:
        f.write(blob)
    with open(os.path.join(OUT, 'rifleman.json'), 'w', encoding='utf8') as f:
        json.dump(desc, f, indent=1)
    print('vertices', [x['vertices'] for x in out_lods], 'triangles', desc['triangles'], 'bounds', lo2 - lo, hi2 - hi)


main()
