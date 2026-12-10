"""
Regenerate the effect flipbook atlases of LittleWarGame (5.0 effects rewrite).

Run inside Blender 5.x (tested 5.1.2), e.g. from the Scripting tab or
    blender --background --python assets-src/fx/make_fx_atlases.py -- <repo root>
It builds its own scenes (fx_smoke, fx_fire), renders with Cycles on the CPU, assembles the
atlases with numpy and writes, under <repo>/public/assets/fx/:

  smoke_p.png  2048x2048, 8x8 frames of 256 px: six-way light map, light from +x / +y / front
               in R / G / B (square-root encoded: value = sqrt(light)), density in A.
  smoke_n.png  the same for light from -x / -y / back; A = 1.
               Variant 0 (frames 0-31) a soft billowing puff, variant 1 (32-63) a clumpy,
               cauliflower puff (dust bursts, gun smoke, black oil smoke). Each variant plays the
               puff's life once: it opens, billows and thins.
  fire.png     2048x2048, 8x8 frames, 4 variants of 16: 0-1 fireballs (white core, turbulent,
               cooling and collapsing), 2 a looping flame tongue, 3 flash stars.
               R = G = B = temperature (0..1), A = density.
  scorch.png   1024x1024, 2x2 variants: R soot darkness, G thrown earth, A coverage.

Six-way trick: each light direction is a pure colour channel (red from +x, green from +y,
blue from the front) and the smoke is white, so one render gives three directional lightings;
two renders per frame cover all six directions. Light strength is pi, so a white Lambert
surface facing a light would read 1.

Timing on the reference machine (Ryzen 7 3800X, CPU Cycles): about 2-3 s per smoke render at
16 samples, so the smoke atlas takes a few minutes; fire and decals are faster.
The .blend with the generated scenes is written next to this script (fx_atlases.blend).
"""
import math
import os
import tempfile
import sys
import time

import bpy
import numpy as np

# ---------------------------------------------------------------- settings
REPO = None
if '--' in sys.argv:
    REPO = sys.argv[sys.argv.index('--') + 1]
REPO = REPO or globals().get('FX_REPO') or os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(REPO, 'public', 'assets', 'fx')
TMP = globals().get('FX_TMP') or os.path.join(tempfile.gettempdir(), 'lwg_fx_frames')
CELL = int(globals().get('FX_CELL', 256))
GRID = 8
SAMPLES = int(globals().get('FX_SAMPLES', 16))
ONLY = globals().get('FX_ONLY') or (set(os.environ['FX_ONLY'].split(',')) if os.environ.get('FX_ONLY') else None)  # e.g. FX_ONLY=decal
SMOKE_EXPOSURE = 0.9  # front-lit brightness the smoke atlas is normalised to
DOMAIN = 2.4  # cube edge (m); the camera's ortho width equals it, so a frame = the domain

os.makedirs(OUT, exist_ok=True)
os.makedirs(TMP, exist_ok=True)


def log(*a):
    print('[fx]', *a, flush=True)


# ---------------------------------------------------------------- scene helpers
def fresh_scene(name):
    s = bpy.data.scenes.get(name) or bpy.data.scenes.new(name)
    for o in list(s.collection.objects):
        bpy.data.objects.remove(o, do_unlink=True)
    try:
        s.render.engine = 'CYCLES'
    except TypeError as e:
        raise RuntimeError(f'Cycles is required: {e}')
    s.render.resolution_x = s.render.resolution_y = CELL
    s.render.resolution_percentage = 100
    s.render.film_transparent = True
    s.render.image_settings.file_format = 'OPEN_EXR'
    s.render.image_settings.color_depth = '32'
    s.view_settings.view_transform = 'Standard'
    s.view_settings.look = 'None'
    c = s.cycles
    c.device = 'CPU'
    c.samples = SAMPLES
    c.use_adaptive_sampling = False
    c.use_denoising = True
    c.volume_step_rate = 2.0
    c.volume_max_steps = 256
    c.volume_bounces = 4
    c.max_bounces = 4
    c.transparent_max_bounces = 8
    w = bpy.data.worlds.get('fx_black') or bpy.data.worlds.new('fx_black')
    w.use_nodes = True
    bg = next(n for n in w.node_tree.nodes if n.type == 'BACKGROUND')
    bg.inputs[1].default_value = 0.0
    s.world = w
    cd = bpy.data.cameras.new(name + '_cam')
    cd.type = 'ORTHO'
    cd.ortho_scale = DOMAIN
    cam = bpy.data.objects.new(name + '_cam', cd)
    s.collection.objects.link(cam)
    cam.location = (0, -10, 0)
    cam.rotation_euler = (math.pi / 2, 0, 0)
    s.camera = cam
    return s


def domain(scene, mat):
    me = bpy.data.meshes.new(scene.name + '_domain')
    h = DOMAIN / 2
    v = [(x, y, z) for x in (-h, h) for y in (-h, h) for z in (-h, h)]
    f = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    me.from_pydata(v, [], f)
    ob = bpy.data.objects.new(scene.name + '_domain', me)
    scene.collection.objects.link(ob)
    me.materials.append(mat)
    return ob


def node(nt, kind, **inputs):
    n = nt.nodes.new(kind)
    for k, val in inputs.items():
        if k.startswith('_'):
            setattr(n, k[1:], val)
        else:
            n.inputs[k].default_value = val
    return n


def math_node(nt, op, a=None, b=None, clamp=False):
    n = nt.nodes.new('ShaderNodeMath')
    n.operation = op
    n.use_clamp = clamp
    if a is not None and not hasattr(a, 'links'):
        n.inputs[0].default_value = a
    if b is not None and not hasattr(b, 'links'):
        n.inputs[1].default_value = b
    return n


def render_to_array(scene, path):
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True, scene=scene.name)
    img = bpy.data.images.load(path, check_existing=False)
    a = np.empty(len(img.pixels), dtype=np.float32)
    img.pixels.foreach_get(a)
    w, h = img.size
    bpy.data.images.remove(img)
    return a.reshape(h, w, 4)[::-1]  # top row first


def save_png(arr, path):
    """arr: H x W x 4 floats 0..1, top row first; written as non-colour data."""
    h, w, _ = arr.shape
    img = bpy.data.images.new(os.path.basename(path), w, h, alpha=True, float_buffer=False)
    img.colorspace_settings.name = 'Non-Color'
    img.pixels.foreach_set(np.ascontiguousarray(arr[::-1]).astype(np.float32).ravel())
    img.filepath_raw = path
    img.file_format = 'PNG'
    img.save()
    bpy.data.images.remove(img)
    log('wrote', path, f'{os.path.getsize(path) / 1048576:.1f} MB')


def place(atlas, frame, tile):
    c = frame % GRID
    r = frame // GRID
    atlas[r * CELL:(r + 1) * CELL, c * CELL:(c + 1) * CELL] = tile


def edge_fade(tile):
    """Fade the outermost pixels of a frame to zero (no bleed between atlas cells)."""
    n = tile.shape[0]
    y, x = np.mgrid[0:n, 0:n]
    d = np.minimum(np.minimum(x, n - 1 - x), np.minimum(y, n - 1 - y)).astype(np.float32)
    return np.clip(d / 6.0, 0, 1)


# ---------------------------------------------------------------- smoke
def smoke_material():
    """Density: a noisy sphere with sharp, billowing edges. Driven by custom properties on the
    material: fx_t (life 0..1), fx_seed, fx_clumpy (0 billow, 1 cauliflower)."""
    mat = bpy.data.materials.get('fx_smoke_vol') or bpy.data.materials.new('fx_smoke_vol')
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = node(nt, 'ShaderNodeOutputMaterial')
    vol = node(nt, 'ShaderNodeVolumePrincipled', Color=(0.82, 0.82, 0.82, 1.0), Anisotropy=0.25)
    tc = node(nt, 'ShaderNodeTexCoord')
    val = {}
    for key in ('radius', 'w', 'lowAmp', 'hiAmp', 'sharp', 'dens', 'rise', 'lowScale', 'hiScale'):
        val[key] = node(nt, 'ShaderNodeValue')
        val[key].label = key
    # p' = p - (0, 0, rise) : the puff rolls upward as it ages.
    sub = node(nt, 'ShaderNodeVectorMath', _operation='SUBTRACT')
    comb = node(nt, 'ShaderNodeCombineXYZ')
    nt.links.new(val['rise'].outputs[0], comb.inputs['Z'])
    nt.links.new(tc.outputs['Object'], sub.inputs[0])
    nt.links.new(comb.outputs[0], sub.inputs[1])
    length = node(nt, 'ShaderNodeVectorMath', _operation='LENGTH')
    nt.links.new(sub.outputs[0], length.inputs[0])
    lo = node(nt, 'ShaderNodeTexNoise', _noise_dimensions='4D', Detail=3.0, Roughness=0.5, Distortion=0.4)
    hi = node(nt, 'ShaderNodeTexNoise', _noise_dimensions='4D', Detail=6.0, Roughness=0.6, Distortion=0.1)
    for n_, sc in ((lo, 'lowScale'), (hi, 'hiScale')):
        nt.links.new(sub.outputs[0], n_.inputs['Vector'])
        nt.links.new(val['w'].outputs[0], n_.inputs['W'])
        nt.links.new(val[sc].outputs[0], n_.inputs['Scale'])
    # sdf = |p| / R - 1 + (lo - 0.5) * lowAmp + (hi - 0.5) * hiAmp
    r_div = math_node(nt, 'DIVIDE')
    nt.links.new(length.outputs['Value'], r_div.inputs[0])
    nt.links.new(val['radius'].outputs[0], r_div.inputs[1])
    terms = []
    for n_, amp in ((lo, 'lowAmp'), (hi, 'hiAmp')):
        c = math_node(nt, 'SUBTRACT', None, 0.5)
        nt.links.new(n_.outputs['Fac'], c.inputs[0])
        m = math_node(nt, 'MULTIPLY')
        nt.links.new(c.outputs[0], m.inputs[0])
        nt.links.new(val[amp].outputs[0], m.inputs[1])
        terms.append(m)
    s1 = math_node(nt, 'ADD')
    nt.links.new(r_div.outputs[0], s1.inputs[0])
    nt.links.new(terms[0].outputs[0], s1.inputs[1])
    s2 = math_node(nt, 'ADD')
    nt.links.new(s1.outputs[0], s2.inputs[0])
    nt.links.new(terms[1].outputs[0], s2.inputs[1])
    # density = clamp((1 - sdf_total) * sharp, 0, 1) * dens  (sdf_total = |p|/R + noise)
    one_minus = math_node(nt, 'SUBTRACT', 1.0)
    nt.links.new(s2.outputs[0], one_minus.inputs[1])
    sh = math_node(nt, 'MULTIPLY', clamp=True)
    nt.links.new(one_minus.outputs[0], sh.inputs[0])
    nt.links.new(val['sharp'].outputs[0], sh.inputs[1])
    dn = math_node(nt, 'MULTIPLY')
    nt.links.new(sh.outputs[0], dn.inputs[0])
    nt.links.new(val['dens'].outputs[0], dn.inputs[1])
    nt.links.new(dn.outputs[0], vol.inputs['Density'])
    nt.links.new(vol.outputs[0], out.inputs['Volume'])
    return mat, val


def smoke_params(variant, t, seed):
    clumpy = variant == 1
    return {
        'radius': 0.4 + 0.4 * t ** 0.7,
        'w': seed + t * (1.2 if clumpy else 0.9),
        'lowAmp': 1.6 if clumpy else 1.25,
        'hiAmp': 0.5 if clumpy else 0.35,
        'sharp': (9.0 if clumpy else 5.0) * (1.0 - 0.45 * t),
        'dens': (16.0 if clumpy else 10.0) * (1.0 - 0.7 * t) ** 1.5,
        'rise': -0.06 * t,
        'lowScale': 1.7 if clumpy else 1.35,
        'hiScale': 5.5 if clumpy else 4.0,
    }


def build_smoke():
    s = fresh_scene('fx_smoke')
    mat, val = smoke_material()
    domain(s, mat)
    lights = {}
    for name, rot, col in (
        ('px', (0, math.radians(90), 0), (1, 0, 0)), ('py', (0, 0, 0), (0, 1, 0)), ('pz', (math.radians(90), 0, 0), (0, 0, 1)),
        ('nx', (0, math.radians(-90), 0), (1, 0, 0)), ('ny', (math.radians(180), 0, 0), (0, 1, 0)), ('nz', (math.radians(-90), 0, 0), (0, 0, 1)),
    ):
        ld = bpy.data.lights.new('fx_' + name, 'SUN')
        ld.energy = math.pi
        ld.color = col
        ld.angle = math.radians(4)
        ob = bpy.data.objects.new('fx_' + name, ld)
        ob.rotation_euler = rot
        s.collection.objects.link(ob)
        lights[name] = ob
    return s, val, lights


def make_smoke():
    s, val, lights = build_smoke()
    frames = GRID * GRID
    per = frames // 2
    P = np.zeros((GRID * CELL, GRID * CELL, 4), np.float32)
    N = np.zeros_like(P)
    t0 = time.time()
    for f in range(frames):
        variant = f // per
        t = (f % per) / (per - 1)
        for k, v in smoke_params(variant, t, 3.7 + variant * 11.0).items():
            val[k].outputs[0].default_value = v
        tiles = {}
        for side in ('p', 'n'):
            for name, ob in lights.items():
                ob.hide_render = not name.startswith(side)
            tiles[side] = render_to_array(s, os.path.join(TMP, f'smoke_{side}_{f:02d}.exr'))
        fade = edge_fade(tiles['p'])
        a = np.clip(tiles['p'][..., 3], 0, 1) * fade
        place(P, f, np.dstack([tiles['p'][..., :3], a]))
        place(N, f, np.dstack([tiles['n'][..., :3], np.ones_like(a)]))
        log(f'smoke frame {f + 1}/{frames}  {time.time() - t0:.0f}s')
    # Exposure: dense media scatter little light back with few bounces; scale so that the
    # front-lit face of the puffs reads about 0.9 (relative shading is kept), then sqrt-encode.
    dense = P[..., 3] > 0.5
    k = SMOKE_EXPOSURE / max(1e-4, float(np.percentile(P[..., 2][dense], 95)))
    log(f'smoke exposure x{k:.2f}')
    for arr in (P, N):
        arr[..., :3] = np.sqrt(np.clip(arr[..., :3] * k, 0, 1))
    save_png(P, os.path.join(OUT, 'smoke_p.png'))
    save_png(N, os.path.join(OUT, 'smoke_n.png'))


# ---------------------------------------------------------------- fire
def fire_material():
    """Emission volume: temperature from a noisy core; density smokes as it cools."""
    mat = bpy.data.materials.get('fx_fire_vol') or bpy.data.materials.new('fx_fire_vol')
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = node(nt, 'ShaderNodeOutputMaterial')
    vol = node(nt, 'ShaderNodeVolumePrincipled', Color=(0.02, 0.02, 0.02, 1.0))
    vol.inputs['Emission Color'].default_value = (1, 1, 1, 1)
    tc = node(nt, 'ShaderNodeTexCoord')
    val = {}
    for key in ('radius', 'w', 'amp', 'sharp', 'dens', 'heat', 'scale', 'stretch', 'lift'):
        val[key] = node(nt, 'ShaderNodeValue')
        val[key].label = key
    # Flames stretch upward: p' = (x, y, (z - lift) / stretch).
    sep = node(nt, 'ShaderNodeSeparateXYZ')
    nt.links.new(tc.outputs['Object'], sep.inputs[0])
    zl = math_node(nt, 'SUBTRACT')
    nt.links.new(sep.outputs['Z'], zl.inputs[0])
    nt.links.new(val['lift'].outputs[0], zl.inputs[1])
    zs = math_node(nt, 'DIVIDE')
    nt.links.new(zl.outputs[0], zs.inputs[0])
    nt.links.new(val['stretch'].outputs[0], zs.inputs[1])
    comb = node(nt, 'ShaderNodeCombineXYZ')
    nt.links.new(sep.outputs['X'], comb.inputs['X'])
    nt.links.new(sep.outputs['Y'], comb.inputs['Y'])
    nt.links.new(zs.outputs[0], comb.inputs['Z'])
    length = node(nt, 'ShaderNodeVectorMath', _operation='LENGTH')
    nt.links.new(comb.outputs[0], length.inputs[0])
    noise = node(nt, 'ShaderNodeTexNoise', _noise_dimensions='4D', Detail=6.0, Roughness=0.6, Distortion=0.6)
    nt.links.new(tc.outputs['Object'], noise.inputs['Vector'])
    nt.links.new(val['w'].outputs[0], noise.inputs['W'])
    nt.links.new(val['scale'].outputs[0], noise.inputs['Scale'])
    r_div = math_node(nt, 'DIVIDE')
    nt.links.new(length.outputs['Value'], r_div.inputs[0])
    nt.links.new(val['radius'].outputs[0], r_div.inputs[1])
    c = math_node(nt, 'SUBTRACT', None, 0.5)
    nt.links.new(noise.outputs['Fac'], c.inputs[0])
    m = math_node(nt, 'MULTIPLY')
    nt.links.new(c.outputs[0], m.inputs[0])
    nt.links.new(val['amp'].outputs[0], m.inputs[1])
    sdf = math_node(nt, 'ADD')
    nt.links.new(r_div.outputs[0], sdf.inputs[0])
    nt.links.new(m.outputs[0], sdf.inputs[1])
    inside = math_node(nt, 'SUBTRACT', 1.0)
    nt.links.new(sdf.outputs[0], inside.inputs[1])
    core = math_node(nt, 'MULTIPLY', clamp=True)
    nt.links.new(inside.outputs[0], core.inputs[0])
    nt.links.new(val['sharp'].outputs[0], core.inputs[1])
    dens = math_node(nt, 'MULTIPLY')
    nt.links.new(core.outputs[0], dens.inputs[0])
    nt.links.new(val['dens'].outputs[0], dens.inputs[1])
    nt.links.new(dens.outputs[0], vol.inputs['Density'])
    # Temperature: hottest in the core (core^2), scaled by heat; emission = temperature.
    sq = math_node(nt, 'POWER', None, 2.0)
    nt.links.new(core.outputs[0], sq.inputs[0])
    temp = math_node(nt, 'MULTIPLY')
    nt.links.new(sq.outputs[0], temp.inputs[0])
    nt.links.new(val['heat'].outputs[0], temp.inputs[1])
    nt.links.new(temp.outputs[0], vol.inputs['Emission Strength'])
    nt.links.new(vol.outputs[0], out.inputs['Volume'])
    return mat, val


def fire_params(variant, k, n):
    t = k / (n - 1)
    if variant <= 1:
        return {
            'radius': 0.45 + 0.5 * t ** 0.6, 'w': 1.3 + variant * 7 + t * 1.8, 'amp': 1.4, 'sharp': 3.5, 'dens': 10 * (1 - 0.5 * t),
            'heat': 9.0 * (1 - t) ** 1.3 + 0.15, 'scale': 2.6 + variant * 0.6, 'stretch': 1 + 0.25 * t, 'lift': 0.12 * t,
        }
    # Looping flame: tall, licking tongues (a narrow, very stretched noisy column), rendered on a
    # 2n-frame strip and cross-faded to n frames afterwards.
    return {
        'radius': 0.33, 'w': 20.0 + t * 2.4, 'amp': 1.9, 'sharp': 3.0, 'dens': 8.0,
        'heat': 6.5, 'scale': 3.4, 'stretch': 3.3, 'lift': 0.05,
    }


def flash_tile(k, rng):
    """A flash star (numpy): white core, ragged radial spikes; temperature = alpha shape."""
    n = CELL
    y, x = np.mgrid[0:n, 0:n].astype(np.float32)
    u = (x + 0.5) / n * 2 - 1
    v = (y + 0.5) / n * 2 - 1
    r = np.hypot(u, v)
    ang = np.arctan2(v, u)
    spikes = np.zeros_like(r)
    for _ in range(18):
        a0 = rng.uniform(-math.pi, math.pi)
        width = rng.uniform(0.03, 0.09)
        length = rng.uniform(0.45, 0.95)
        d = np.angle(np.exp(1j * (ang - a0)))
        spikes = np.maximum(spikes, np.exp(-(d / width) ** 2) * np.clip(1 - r / length, 0, 1) ** 0.7)
    core = np.clip(1 - r / (0.32 + 0.04 * rng.uniform()), 0, 1) ** 0.6
    shape = np.clip(np.maximum(core, spikes * 0.9), 0, 1)
    temp = np.clip(core * 1.1 + spikes * 0.75, 0, 1)
    tile = np.dstack([temp, temp, temp, shape])
    tile[..., 3] *= edge_fade(tile)
    return tile


def make_fire():
    s = fresh_scene('fx_fire')
    mat, val = fire_material()
    domain(s, mat)
    per = 16
    A = np.zeros((GRID * CELL, GRID * CELL, 4), np.float32)
    t0 = time.time()

    def shot(variant, k, n):
        for key, v in fire_params(variant, k, n).items():
            val[key].outputs[0].default_value = v
        tile = render_to_array(s, os.path.join(TMP, f'fire_{variant}_{k:02d}.exr'))
        lum = np.clip(tile[..., :3].max(axis=2), 0, None)
        temp = lum / (1.0 + lum) * 1.6  # soft knee: keeps the white-hot core below 1
        a = np.clip(tile[..., 3], 0, 1) * edge_fade(tile)
        return np.dstack([np.clip(temp, 0, 1)] * 3 + [a])

    for variant in (0, 1):
        for k in range(per):
            place(A, variant * per + k, shot(variant, k, per))
            log(f'fireball {variant} {k + 1}/{per}  {time.time() - t0:.0f}s')
    strip = [shot(2, k, 2 * per) for k in range(2 * per)]
    for k in range(per):
        wgt = k / per
        place(A, 2 * per + k, strip[k] * wgt + strip[k + per] * (1 - wgt))
    log(f'flame loop  {time.time() - t0:.0f}s')
    rng = np.random.default_rng(7)
    for k in range(per):
        place(A, 3 * per + k, flash_tile(k, rng))
    save_png(A, os.path.join(OUT, 'fire.png'))


# ---------------------------------------------------------------- scorch decals
def fbm2(u, v, seed, octaves=5):
    from mathutils import Vector, noise
    out = np.zeros_like(u)
    flat_u = u.ravel()
    flat_v = v.ravel()
    res = np.empty(flat_u.shape, np.float32)
    for i in range(flat_u.size):
        res[i] = noise.fractal(Vector((flat_u[i], flat_v[i], seed)), 0.55, 2.1, octaves)
    out[:] = res.reshape(u.shape)
    # mathutils fractal noise is roughly zero-centred: normalise to about 0..1.
    return np.clip(0.5 + (out - out.mean()) / (4.0 * max(1e-6, float(out.std()))), 0, 1)


def make_decals():
    size = 1024
    cell = size // 2
    A = np.zeros((size, size, 4), np.float32)
    rng = np.random.default_rng(11)
    n = 256  # compute at 256 and upsample (fbm in Python is slow)
    y, x = np.mgrid[0:n, 0:n].astype(np.float32)
    u = (x + 0.5) / n * 2 - 1
    v = (y + 0.5) / n * 2 - 1
    r = np.hypot(u, v)
    ang = np.arctan2(v, u)
    for k in range(4):
        warp = fbm2(u * 2.5, v * 2.5, k * 3.1, 4) * 0.25
        rough = fbm2(u * 7, v * 7, 10 + k, 5)
        fingers = fbm2(np.cos(ang) * 2.2 + k, np.sin(ang) * 2.2, 20 + k, 3)
        reach = 0.5 + 0.35 * fingers
        rr = r + warp
        # A solid burnt core that breaks up toward ragged, finger-like edges.
        soot = np.clip((reach - rr) / (reach * 0.75), 0, 1) ** 0.6 * np.clip(0.8 + (rough - 0.5) * 0.5, 0, 1)
        ring = np.exp(-((rr - reach * 0.85) / 0.1) ** 2) * np.clip(0.3 + rough, 0, 1)
        flecks = np.zeros_like(r)
        for _ in range(140):
            a0 = rng.uniform(-math.pi, math.pi)
            d0 = rng.uniform(0.3, 0.95)
            fx, fy = math.cos(a0) * d0, math.sin(a0) * d0
            sz = rng.uniform(0.008, 0.03)
            flecks = np.maximum(flecks, np.exp(-(((u - fx) ** 2 + (v - fy) ** 2) / (sz * sz))))
        # Radial streaks of thrown soil fanning out of the crater.
        rays = np.zeros_like(r)
        for _ in range(30):
            a0 = rng.uniform(-math.pi, math.pi)
            width = rng.uniform(0.02, 0.07)
            reach_r = rng.uniform(0.6, 0.98)
            d = np.angle(np.exp(1j * (ang - a0)))
            along = np.clip((rr - 0.25) / 0.2, 0, 1) * np.clip((reach_r - rr) / 0.15, 0, 1)
            rays = np.maximum(rays, np.exp(-(d / width) ** 2) * along * (0.6 + 0.8 * rough))
        earth = np.clip(ring * 0.9 + flecks + rays * 0.85, 0, 1)
        cov = np.clip(np.maximum(soot, earth), 0, 1) * np.clip((1 - r) / 0.08, 0, 1)
        tile = np.dstack([soot, earth, np.zeros_like(r), cov]).astype(np.float32)
        big = np.repeat(np.repeat(tile, cell // n, axis=0), cell // n, axis=1)
        c, rw = k % 2, k // 2
        A[rw * cell:(rw + 1) * cell, c * cell:(c + 1) * cell] = big
        log('decal', k)
    save_png(A, os.path.join(OUT, 'scorch.png'))


# ---------------------------------------------------------------- main
def main():
    t = time.time()
    if not ONLY or 'decal' in ONLY:
        make_decals()
    if not ONLY or 'fire' in ONLY:
        make_fire()
    if not ONLY or 'smoke' in ONLY:
        make_smoke()
    keep = [bpy.data.scenes[n] for n in ('fx_smoke', 'fx_fire') if n in bpy.data.scenes]
    if keep:
        blend = os.path.join(REPO, 'assets-src', 'fx', 'fx_atlases.blend')
        bpy.data.libraries.write(blend, set(keep), fake_user=True)
        log('saved', blend)
    log(f'done in {time.time() - t:.0f}s')


if __name__ == '__main__' or globals().get('FX_RUN'):
    main()
