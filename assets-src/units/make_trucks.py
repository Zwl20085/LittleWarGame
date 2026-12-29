"""
Supply truck and troop truck (5.0 Phase 4, stage 4): one generic period 6x4 cargo truck chassis
(bonnet, closed cab with canvas roof, ladder frame, twin rear axles) with two bodies. Run headless
from the repo root:

    blender -b -P assets-src/units/make_trucks.py -- <repo root> [supply_truck|troop_truck|missile_launcher|missile_launcher_empty|tactical_launcher]

(or `python` with the bpy package), then pack_maps.py and ../textures/make_ktx2.py.

The rig is the tank rig with no turret and no belts: road wheels (part 4) turn about their own
axles by the distance driven, the body bobs on its springs. Footprint and wheel stations follow
the 4.x procedural truck (render/vehicleModels.ts truckChassis) so contact blobs, slope rest and
convoy spacing (TRUCK_FOOT, CONVOY_GAP) still fit. The wreck is burnt out: tyres gone, sitting on
its rims, cab glass and tarp burnt away, bonnet sprung.
"""
import math
import os
import sys

import bpy  # noqa: F401  (registers mathutils)
from mathutils import Matrix

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import tankpaint as TP  # noqa: E402
import unitkit as K  # noqa: E402
import vehiclekit as V  # noqa: E402

ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
REPO = next((a for a in ARGS if os.path.isdir(a)), None) or os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(REPO, 'public', 'assets', 'units')
ONLY = [a for a in ARGS if a.endswith('_truck') or a.startswith('missile') or a.startswith('tactical')]
P = K.PART
HALF_PI = math.pi / 2
WHEEL_R = 0.5
AXLES_X = (2.25, -0.6, -1.9)
TRACK_Y = 1.0
FRAME_Z = 0.88
BED = (-1.0, 3.4, 2.2, 1.15)   # centre x, length, width, floor z
LOD_PPM = [5.0, 1.6]


def wheels(M, wreck, axles=AXLES_X):
    out = []
    r = WHEEL_R * (0.62 if wreck else 1.0)
    for x in axles:
        for s in (1, -1):
            twin = x < 0
            y = s * (TRACK_Y + (0.0 if twin else 0.02))
            w = V.wheel(f'w{x}{s}', x, WHEEL_R, r, 0.34 if not twin else 0.4, y, s, M, lugs=6, verts=14, tyre='steel' if wreck else 'rubber', hub=0.36)
            out += w
    for x in axles:
        out.append(K.cyl(f'axle{x}', 0.07, TRACK_Y * 2, (x, 0, WHEEL_R), M['steel'], P['hull'], (HALF_PI, 0, 0), verts=6))
        out.append(K.box(f'diff{x}', (0.32, 0.36, 0.3), (x, 0, WHEEL_R), M['steel'], P['hull'], bevel=0.04))
    for s in (1, -1):
        out.append(K.box(f'spring{s}', (1.9, 0.1, 0.1), (-1.25, s * 0.55, WHEEL_R + 0.22), M['steel'], P['hull']))
        out.append(K.box(f'fspring{s}', (1.1, 0.1, 0.08), (2.25, s * 0.55, WHEEL_R + 0.2), M['steel'], P['hull']))
    return out


def chassis(M, lod, wreck):
    """Frame, bonnet, grille, wings, cab, running boards, tank and tool box."""
    out = []
    for s in (1, -1):
        out.append(K.box(f'rail{s}', (5.7, 0.1, 0.24), (0.05, s * 0.48, FRAME_Z), M['steel'], P['hull']))
    for x in (2.7, 0.8, -1.2, -2.6):
        out.append(K.box(f'xmember{x}', (0.12, 0.9, 0.16), (x, 0, FRAME_Z), M['steel'], P['hull']))
    out.append(K.box('bumper', (0.14, 2.2, 0.18), (3.22, 0, 0.92), M['steel'], P['hull'], bevel=0.02))
    out.append(K.box('bonnet', (1.05, 1.15, 0.62), (2.68, 0, 1.4), M['paint'], P['hull'], bevel=0.05, taper=(1.0, 0.86), segs=2))
    out.append(K.box('radiator', (0.12, 1.2, 0.95), (3.2, 0, 1.4), M['paint'], P['hull'], bevel=0.03))
    out.append(K.box('grille', (0.03, 0.9, 0.72), (3.27, 0, 1.4), M['dark'], P['hull']))
    for i in range(9 if lod == 0 else 0):
        out.append(K.box(f'gbar{i}', (0.04, 0.04, 0.72), (3.29, -0.4 + i * 0.1, 1.4), M['steel'], P['hull']))
    for i in range(5 if lod == 0 else 0):
        for s in (1, -1):
            out.append(K.box(f'louvre{i}{s}', (0.12, 0.02, 0.05), (2.35 + i * 0.16, s * 0.56, 1.5), M['dark'], P['hull']))
    for s in (1, -1):
        # Front wing: arched over the wheel, running into the running board.
        wing = [(1.55, 0.95), (2.85, 0.95), (3.05, 1.05), (2.95, 1.25), (2.55, 1.35), (2.0, 1.36), (1.62, 1.18)]
        out.append(K.prism(f'wing{s}', wing, 0.44, s * 0.95, M['paint'], P['hull'], bevel=0.02))
        out.append(K.box(f'board{s}', (1.0, 0.3, 0.05), (1.3, s * 1.02, 0.95), M['steel'], P['hull']))
        out.append(K.cyl(f'lamp{s}', 0.13, 0.16, (3.08, s * 0.72, 1.48), M['steel'], P['hull'], (0, HALF_PI, 0), verts=10))
        out.append(K.cyl(f'lens{s}', 0.1, 0.02, (3.17, s * 0.72, 1.48), M['glass'], P['hull'], (0, HALF_PI, 0), verts=10))
        out.append(K.box(f'mirror{s}', (0.03, 0.12, 0.2), (2.2, s * 1.1, 2.15), M['glass'], P['hull']))
        out.append(K.box(f'mirrorarm{s}', (0.03, 0.12, 0.03), (2.2, s * 1.03, 2.08), M['steel'], P['hull']))
    out += cab(M, lod, wreck)
    out.append(K.cyl('fueltank', 0.26, 0.9, (0.25, -0.95, 1.0), M['paint'], P['hull'], (0, HALF_PI, 0), verts=12, bevel=0.02))
    out.append(K.box('toolbox', (0.7, 0.3, 0.32), (0.25, 0.95, 1.0), M['paint'], P['hull'], bevel=0.02))
    out.append(K.cyl('exhaust', 0.05, 1.2, (0.9, -0.62, 0.72), M['steel'], P['hull'], (0, HALF_PI, 0), verts=6))
    return out


def cab(M, lod, wreck):
    out = [K.box('cab', (1.45, 2.0, 1.05), (1.55, 0, 1.6), M['paint'], P['hull'], bevel=0.04, segs=2)]
    out.append(K.box('cabtop', (1.5, 2.04, 0.12), (1.52, 0, 2.38), M['canvas'] if not wreck else M['dark'], P['hull'], bevel=0.03))
    for s in (1, -1):
        out.append(K.box(f'pillar{s}', (0.08, 0.08, 0.32), (2.25, s * 0.95, 2.22), M['paint'], P['hull']))
        out.append(K.box(f'door{s}', (0.8, 0.02, 0.62), (1.6, s * 1.005, 1.55), M['paint'], P['hull'], bevel=0.005))
        out.append(K.box(f'handle{s}', (0.12, 0.03, 0.03), (1.95, s * 1.02, 1.72), M['steel'], P['hull']))
        if not wreck:
            out.append(K.box(f'side{s}', (0.66, 0.02, 0.34), (1.6, s * 1.0, 2.12), M['glass'], P['hull']))
            out.append(K.box(f'screen{s}', (0.04, 0.85, 0.32), (2.27, s * 0.48, 2.2), M['glass'], P['hull']))
    out.append(K.box('screenbar', (0.05, 0.06, 0.34), (2.27, 0, 2.2), M['paint'], P['hull']))
    out.append(K.box('cabback', (0.05, 1.9, 0.5), (0.8, 0, 2.08), M['paint'], P['hull']))
    out.append(K.box('band', (0.05, 1.7, 0.42), (0.78, 0, 1.6), M['band'], P['hull'], tint=1.0))
    for s in (1, -1):
        out.append(K.box(f'doorpanel{s}', (0.5, 0.02, 0.3), (1.55, s * 1.012, 1.48), M['band'], P['hull'], tint=1.0))
    return out


def bed_sides(M, lod, height):
    """Cargo bed: floor, slatted wooden sides, tailboard with hinges, mud flaps."""
    cx, ln, w, z = BED
    out = [K.box('bedfloor', (ln, w, 0.12), (cx, 0, z), M['wood'], P['hull'], bevel=0.01)]
    for s in (1, -1):
        out.append(K.box(f'bedside{s}', (ln, 0.08, height), (cx, s * (w / 2 - 0.04), z + height / 2 + 0.06), M['wood'], P['hull'], bevel=0.01))
        for i in range(5 if lod == 0 else 0):
            out.append(K.box(f'stake{s}{i}', (0.08, 0.1, height + 0.06), (cx - ln / 2 + 0.2 + i * (ln - 0.4) / 4, s * (w / 2 - 0.02), z + height / 2 + 0.06), M['steel'], P['hull']))
        out.append(K.box(f'flap{s}', (0.04, 0.5, 0.45), (-2.5, s * 1.0, 0.62), M['rubber'], P['hull']))
        out.append(K.box(f'rwing{s}', (1.9, 0.6, 0.05), (-1.25, s * 1.0, 1.08), M['paint'], P['hull']))
    out.append(K.box('tailboard', (0.08, w, height), (cx - ln / 2 + 0.04, 0, z + height / 2 + 0.06), M['wood'], P['hull'], bevel=0.01))
    out.append(K.box('tailplate', (0.02, 0.5, 0.25), (cx - ln / 2 - 0.01, 0.4, z + 0.3), M['band'], P['hull'], tint=1.0))
    for s in (1, -1):
        out.append(K.box(f'taillamp{s}', (0.05, 0.12, 0.1), (cx - ln / 2 - 0.02, s * 0.9, z - 0.12), M['dark'], P['hull']))
    return out


def hoops(M, xs, r, z, bare):
    out = []
    for x in xs:
        for k in range(7):
            a0 = k * math.pi / 7
            a1 = (k + 1) * math.pi / 7
            y0, z0 = math.cos(a0) * r, math.sin(a0) * r * 0.55 + z
            y1, z1 = math.cos(a1) * r, math.sin(a1) * r * 0.55 + z
            out.append(V.weld(M, (x, y0, z0), (x, y1, z1), r=0.03 if bare else 0.02))
        for s in (1, -1):
            out.append(K.box(f'hoopleg{x}{s}', (0.05, 0.05, 0.5), (x, s * r, z - 0.25), M['steel'], P['hull']))
    return out


def supply_body(M, lod, wreck):
    cx, ln, w, z = BED
    out = bed_sides(M, lod, 0.5)
    if wreck:
        return out + hoops(M, (cx + 1.4, cx, cx - 1.4), w / 2 - 0.06, z + 0.95, True)
    # Tarp over hoops: a half-cylinder squashed into a box-top shape, with tie-down ropes.
    tarp = K.cyl('tarp', w / 2 + 0.04, ln + 0.05, (cx, 0, z + 0.8), M['canvas'], P['hull'], (0, HALF_PI, 0), verts=16, bevel=0.02)
    tarp.data.transform(Matrix.Translation((cx, 0, z + 0.8)) @ Matrix.Diagonal((1, 1, 0.62, 1)) @ Matrix.Translation((-cx, 0, -(z + 0.8))))
    out.append(tarp)
    out.append(K.box('tarpwall', (ln + 0.02, w + 0.06, 0.45), (cx, 0, z + 0.62), M['canvas'], P['hull'], bevel=0.02))
    for i in range(6 if lod == 0 else 0):
        x = cx - ln / 2 + 0.3 + i * (ln - 0.6) / 5
        for s in (1, -1):
            out.append(K.box(f'rope{i}{s}', (0.025, 0.02, 0.5), (x, s * (w / 2 + 0.04), z + 0.6), M['dark'], P['hull']))
    out.append(K.cyl('spare', 0.45, 0.25, (-2.2, 0, 0.62), M['rubber'], P['hull'], verts=12))
    out.append(K.box('jerrys', (0.5, 0.12, 0.4), (-2.3, -1.12, 1.35), M['paint'], P['hull'], bevel=0.02))
    return out


def seated_soldier(M, x, s):
    """A rifleman on the bench, facing across the bed, dressed like the soldier model (soldier_body.py): jacket and
    helmet in the faction's colour, drab trousers, webbing, pack against the side, rifle upright between the knees."""
    y, f = s * 0.66, -s
    lean = (f * -0.06, 0, 0)
    # By the coarsest level that has them: the silhouette, the limbs, the small things.
    far = [
        K.box(f'jacket{x}{s}', (0.4, 0.26, 0.5), (x, y, 1.66), M['cloth'], P['hull'], rot=lean, bevel=0.07, tint=0.75, taper=(0.98, 0.9)),
        K.sphere(f'helmet{x}{s}', 0.165, (x, y + f * 0.02, 2.04), M['cloth'], P['hull'], scale=(0.95, 1.05, 0.85), segs=10, rings=6, tint=1.0, cut_below=0),
    ]
    mid = [
        K.sphere(f'head{x}{s}', 0.115, (x, y + f * 0.03, 2.01), M['skin'], P['hull'], segs=8, rings=5),
        K.box(f'pack{x}{s}', (0.32, 0.13, 0.32), (x, y - f * 0.19, 1.72), M['webbing'], P['hull'], bevel=0.03),
    ]
    near = [
        K.box(f'belt{x}{s}', (0.42, 0.285, 0.06), (x, y, 1.5), M['webbing'], P['hull'], bevel=0.01),
        K.cyl(f'rifle{x}{s}', 0.02, 1.0, (x, y + f * 0.42, 1.7), M['wood'], P['hull'], (f * -0.05, 0, 0), verts=5),
    ]
    for k in (1, -1):
        far.append(K.box(f'thigh{x}{s}{k}', (0.16, 0.44, 0.16), (x + k * 0.1, y + f * 0.22, 1.46), M['uniform'], P['hull'], bevel=0.05))
        mid.append(K.box(f'shin{x}{s}{k}', (0.14, 0.15, 0.3), (x + k * 0.1, y + f * 0.4, 1.32), M['uniform'], P['hull'], bevel=0.04))
        mid.append(K.box(f'arm{x}{s}{k}', (0.12, 0.14, 0.36), (x + k * 0.235, y + f * 0.04, 1.72), M['cloth'], P['hull'], rot=(f * 0.35, k * -0.12, 0), bevel=0.045, tint=0.75))
        mid.append(K.box(f'fore{x}{s}{k}', (0.1, 0.3, 0.1), (x + k * 0.17, y + f * 0.24, 1.6), M['cloth'], P['hull'], rot=(f * 0.15, 0, k * f * 0.5), bevel=0.035, tint=0.75))
        near.append(K.box(f'boot{x}{s}{k}', (0.13, 0.26, 0.09), (x + k * 0.1, y + f * 0.44, 1.2), M['boot'], P['hull'], bevel=0.03))
        near.append(K.box(f'strap{x}{s}{k}', (0.045, 0.28, 0.46), (x + k * 0.1, y, 1.69), M['webbing'], P['hull'], rot=lean))
        near.append(K.sphere(f'hand{x}{s}{k}', 0.055, (x + k * 0.06, y + f * 0.38, 1.6 + k * 0.06), M['skin'], P['hull'], segs=6, rings=4))
    return V.riders(far, 2) + V.riders(mid, 1) + V.riders(near, 0)


def troop_body(M, lod, wreck):
    cx, ln, w, z = BED
    out = bed_sides(M, lod, 0.45)
    out += hoops(M, (cx + 1.4, cx - 0.1, cx - 1.5), w / 2 - 0.06, z + 1.0, True)
    if wreck:
        return out
    for s in (1, -1):
        out.append(K.box(f'bench{s}', (ln - 0.3, 0.3, 0.06), (cx, s * 0.62, 1.4), M['wood'], P['hull']))
    # Tarp rolled up behind the cab, tied to the first hoop.
    out.append(K.cyl('tarproll', 0.3, w - 0.1, (cx + ln / 2 - 0.25, 0, z + 1.05), M['canvas'], P['hull'], (HALF_PI, 0, 0), verts=10, bevel=0.03))
    for i in range(4):
        for s in (1, -1):
            out += seated_soldier(M, -0.15 - i * 0.78, s)
    return out


# ---------------------------------------------------------------- ballistic missile on a long supply truck

# The missile lies over the cab in a cradle that is hinged at the tail (the gun part about HINGE): raised, it stands behind the truck.
HINGE = (-4.75, 1.45)
MISSILE = dict(x0=-5.1, z=2.98, length=8.4, r=0.44)
MISSILE_AXLES = (2.25, -1.5, -2.75, -4.0)


def missile(M, part, spec=MISSILE, y=0.0):
    """The missile, nose to +x: a drab body with two pale bands, a dark waist, a pointed nose, four fins, a nozzle."""
    x0, z, ln, r = (spec[k] for k in ('x0', 'z', 'length', 'r'))
    q = r / MISSILE['r']
    flat = (0, HALF_PI, 0)
    body = ln * 0.66
    out = [K.cyl('mbody', r, body, (x0 + 0.35 + body / 2, 0, z), M['paint'], part, flat, verts=20, bevel=0.01)]
    out.append(K.cyl('mtail', r * 0.86, 0.36, (x0 + 0.18, 0, z), M['steel'], part, flat, verts=20, r2=r))
    out.append(K.cyl('mnozzle', r * 0.62, 0.3, (x0 - 0.1, 0, z), M['dark'], part, flat, verts=16, r2=r * 0.4))
    n0 = x0 + 0.35 + body
    for i, (a, b, ra, rb) in enumerate(((0.0, 0.3, 1.0, 0.9), (0.3, 0.6, 0.9, 0.66), (0.6, 0.85, 0.66, 0.34), (0.85, 1.0, 0.34, 0.03))):
        nl = ln - 0.35 - body
        out.append(K.cyl(f'mnose{i}', r * ra, nl * (b - a), (n0 + nl * (a + b) / 2, 0, z), M['white'] if i < 3 else M['steel'], part, flat, verts=20, r2=r * rb))
    for i, x in enumerate((x0 + 1.5 * q, n0 - 0.35 * q)):
        out.append(K.cyl(f'mband{i}', r + 0.012, 0.28 * q, (x, 0, z), M['band'], part, flat, verts=20, tint=1.0))
    out.append(K.cyl('mwaist', r + 0.008, 0.1, (x0 + 0.35 + body * 0.5, 0, z), M['dark'], part, flat, verts=20))
    for k in range(4):
        a = math.pi / 4 + k * HALF_PI
        fin = K.prism(f'mfin{k}', [(x0 + 0.05, r * 0.8), (x0 + 1.35 * q, r * 0.8), (x0 + 0.55 * q, r + spec.get('fin', 0.5)), (x0 - 0.02, r + spec.get('fin', 0.5))], 0.05, 0, M['paint'], part, bevel=0.01)
        fin.data.transform(Matrix.Translation((0, 0, z)) @ Matrix.Rotation(a, 4, 'X'))
        out.append(fin)
    if y:
        for o in out:
            o.data.transform(o.matrix_world.inverted() @ Matrix.Translation((0, y, 0)) @ o.matrix_world)
    return out


def launcher_body(loaded):
    def build(M, lod, wreck):
        hx, hz = HINGE
        x0, z, ln, r = (MISSILE[k] for k in ('x0', 'z', 'length', 'r'))
        out = []
        for s in (1, -1):
            out.append(K.box(f'xrail{s}', (2.3, 0.12, 0.26), (-3.75, s * 0.48, FRAME_Z), M['steel'], P['hull']))
            out.append(K.box(f'locker{s}', (3.0, 0.42, 0.62), (-1.1, s * 0.92, 1.42), M['paint'], P['hull'], bevel=0.03))
            for i in range(4 if lod == 0 else 0):
                out.append(K.box(f'lid{s}{i}', (0.66, 0.02, 0.46), (-2.2 + i * 0.74, s * 1.135, 1.42), M['paint'], P['hull'], bevel=0.006))
                out.append(K.box(f'latch{s}{i}', (0.12, 0.03, 0.04), (-2.2 + i * 0.74, s * 1.15, 1.6), M['steel'], P['hull']))
            out.append(K.box(f'lband{s}', (0.6, 0.02, 0.3), (0.1, s * 1.15, 1.42), M['band'], P['hull'], tint=1.0))
            out.append(K.box(f'rguard{s}', (3.4, 0.56, 0.05), (-2.75, s * 1.0, 1.08), M['paint'], P['hull'], bevel=0.01))
            out.append(K.box(f'flap{s}', (0.04, 0.5, 0.45), (-4.6, s * 1.0, 0.66), M['rubber'], P['hull']))
            # the hinge posts, and the jacks that carry the tail while it stands
            out.append(K.prism(f'post{s}', [(hx - 0.3, FRAME_Z - 0.1), (hx + 0.55, FRAME_Z - 0.1), (hx + 0.16, hz + 0.16), (hx - 0.16, hz + 0.16)], 0.12, s * 0.66, M['paint'], P['hull'], bevel=0.015))
            out.append(K.cyl(f'pin{s}', 0.11, 0.2, (hx, s * 0.7, hz), M['steel'], P['hull'], (HALF_PI, 0, 0), verts=12))
            out.append(K.cyl(f'jack{s}', 0.07, 0.8, (-4.85, s * 0.95, 0.55), M['steel'], P['hull'], verts=10))
            out.append(K.cyl(f'jackfoot{s}', 0.2, 0.06, (-4.85, s * 0.95, 0.12), M['steel'], P['hull'], verts=12))
        out.append(K.box('deck', (4.6, 1.5, 0.08), (-1.95, 0, 1.12), M['paint'], P['hull'], bevel=0.01))
        out.append(K.box('rest', (0.14, 1.0, 0.16), (0.72, 0, 2.5), M['steel'], P['hull'], bevel=0.02))
        for s in (1, -1):
            out.append(K.box(f'restleg{s}', (0.12, 0.1, 1.4), (0.72, s * 0.46, 1.8), M['steel'], P['hull']))
        out.append(K.cyl('ram', 0.13, 2.1, (-1.9, 0, 1.36), M['steel'], P['hull'], (0, HALF_PI - 0.12, 0), verts=12))
        # What is raised: two girders under the missile, rungs, saddles, the launching ring at its tail.
        arm = []
        zb = z - r - 0.14
        for s in (1, -1):
            arm.append(K.box(f'girder{s}', (6.0, 0.12, 0.2), (hx + 2.75, s * 0.36, zb), M['paint'], P['gun'], bevel=0.015))
            arm.append(K.box(f'heel{s}', (0.34, 0.14, zb - hz + 0.24), (hx, s * 0.5, (zb + hz) / 2), M['paint'], P['gun'], bevel=0.02))
        for i in range(8):
            arm.append(K.box(f'rung{i}', (0.09, 0.72, 0.08), (hx + 0.3 + i * 0.76, 0, zb), M['steel'], P['gun']))
        for i, x in enumerate((hx + 1.4, hx + 3.4, hx + 5.4)):
            for s in (1, -1):
                arm.append(K.box(f'saddle{i}{s}', (0.16, 0.34, 0.14), (x, s * 0.3, zb + 0.18), M['steel'], P['gun'], rot=(s * 0.6, 0, 0)))
                arm.append(K.box(f'claw{i}{s}', (0.1, 0.06, 0.5), (x, s * (r + 0.06), z - 0.18), M['paint'], P['gun'], bevel=0.01))
        arm.append(K.cyl('table', 0.62, 0.12, (x0 - 0.3, 0, z), M['steel'], P['gun'], (0, HALF_PI, 0), verts=16))
        arm.append(K.box('tablearm', (0.5, 0.5, 0.14), (x0 - 0.05, 0, zb + 0.02), M['steel'], P['gun'], bevel=0.02))
        if loaded and not wreck:
            arm += missile(M, P['gun'])
        if wreck:
            V.displace(arm, V.about((hx, 0, hz), (0.05, -0.22, 0.03)))
        return out + arm
    return build


# ---------------------------------------------------------------- two tactical missiles on the ordinary supply truck

TACTICAL_HINGE = (-2.7, 1.45)
TACTICAL = dict(x0=-2.95, z=2.86, length=5.3, r=0.27, fin=0.13)
TACTICAL_Y = 0.44


def tactical_body(M, lod, wreck):
    """Side by side in one cradle that is raised as the big one's is. Each missile is a part of its own (bits 1 and 2 of `_upg`): the game hides the ones that have gone."""
    hx, hz = TACTICAL_HINGE
    x0, z, ln, r = (TACTICAL[k] for k in ('x0', 'z', 'length', 'r'))
    out = []
    for s in (1, -1):
        out.append(K.box(f'locker{s}', (2.1, 0.4, 0.55), (-0.95, s * 0.9, 1.4), M['paint'], P['hull'], bevel=0.03))
        for i in range(3 if lod == 0 else 0):
            out.append(K.box(f'lid{s}{i}', (0.6, 0.02, 0.42), (-1.65 + i * 0.7, s * 1.105, 1.4), M['paint'], P['hull'], bevel=0.006))
            out.append(K.box(f'latch{s}{i}', (0.12, 0.03, 0.04), (-1.65 + i * 0.7, s * 1.12, 1.56), M['steel'], P['hull']))
        out.append(K.box(f'lband{s}', (0.4, 0.02, 0.28), (-0.2, s * 1.12, 1.4), M['band'], P['hull'], tint=1.0))
        out.append(K.box(f'rguard{s}', (2.4, 0.5, 0.05), (-1.4, s * 1.0, 1.1), M['paint'], P['hull'], bevel=0.01))
        out.append(K.prism(f'post{s}', [(hx - 0.25, FRAME_Z - 0.1), (hx + 0.5, FRAME_Z - 0.1), (hx + 0.15, hz + 0.15), (hx - 0.15, hz + 0.15)], 0.12, s * 0.78, M['paint'], P['hull'], bevel=0.015))
        out.append(K.cyl(f'pin{s}', 0.1, 0.2, (hx, s * 0.82, hz), M['steel'], P['hull'], (HALF_PI, 0, 0), verts=12))
        out.append(K.cyl(f'jack{s}', 0.06, 0.75, (-2.85, s * 1.0, 0.55), M['steel'], P['hull'], verts=10))
        out.append(K.cyl(f'jackfoot{s}', 0.17, 0.06, (-2.85, s * 1.0, 0.12), M['steel'], P['hull'], verts=12))
        out.append(K.box(f'restleg{s}', (0.1, 0.09, 1.3), (0.62, s * 0.62, 1.75), M['steel'], P['hull']))
    out.append(K.box('deck', (3.3, 1.5, 0.08), (-1.1, 0, 1.12), M['paint'], P['hull'], bevel=0.01))
    out.append(K.box('rest', (0.12, 1.4, 0.14), (0.62, 0, 2.42), M['steel'], P['hull'], bevel=0.02))
    out.append(K.cyl('ram', 0.11, 1.5, (-1.35, 0, 1.36), M['steel'], P['hull'], (0, HALF_PI - 0.12, 0), verts=12))
    arm = []
    zb = z - r - 0.12
    for s in (1, -1):
        arm.append(K.box(f'girder{s}', (3.9, 0.11, 0.17), (hx + 1.8, s * 0.72, zb), M['paint'], P['gun'], bevel=0.015))
        arm.append(K.box(f'heel{s}', (0.3, 0.12, zb - hz + 0.22), (hx, s * 0.66, (zb + hz) / 2), M['paint'], P['gun'], bevel=0.02))
        arm.append(K.cyl(f'table{s}', 0.36, 0.1, (x0 - 0.24, s * TACTICAL_Y, z), M['steel'], P['gun'], (0, HALF_PI, 0), verts=14))
    arm.append(K.box('spine', (3.9, 0.12, 0.17), (hx + 1.8, 0, zb), M['paint'], P['gun'], bevel=0.015))
    arm.append(K.box('tablearm', (0.4, 1.3, 0.12), (x0 - 0.02, 0, zb), M['steel'], P['gun'], bevel=0.02))
    for i in range(6):
        arm.append(K.box(f'rung{i}', (0.08, 1.5, 0.07), (hx + 0.2 + i * 0.7, 0, zb), M['steel'], P['gun']))
    for i, x in enumerate((hx + 1.0, hx + 3.2)):
        for y in (TACTICAL_Y, -TACTICAL_Y):
            for s in (1, -1):
                arm.append(K.box(f'claw{i}{y}{s}', (0.09, 0.05, 0.36), (x, y + s * (r + 0.04), z - 0.14), M['paint'], P['gun'], bevel=0.008))
    if not wreck:
        for bit, y in ((1, TACTICAL_Y), (2, -TACTICAL_Y)):
            m = missile(M, P['gun'], TACTICAL, y)
            V.tag_upg(m, bit)
            arm += m
    if wreck:
        V.displace(arm, V.about((hx, 0, hz), (0.05, -0.22, 0.03)))
    return out + arm


def body_parts(build, lod, wreck, axles=AXLES_X):
    M = dict(V.mats(wreck))
    M['white'] = M['steel'] if wreck else TP.vehicle_paint('white', (0.62, 0.6, 0.53), rough=0.6, mud=0.1, dust=0.3, wear=0.1, streaks=0.2)
    if not wreck:
        M['rubber'] = TP.vehicle_paint('tyre', (0.03, 0.03, 0.03), rough=0.9, mud=0.45, dust=0.6, wear=0.0, streaks=0.0)
        M['uniform'] = K.paint_material('uniform', (0.15, 0.135, 0.095), mud=0.3, dust=0.2, wear=0.0)
        M['cloth'] = K.paint_material('cloth', (0.40, 0.385, 0.33), mud=0.0, dust=0.1, wear=0.0)
        M['webbing'] = K.paint_material('webbing', (0.36, 0.31, 0.18), mud=0.0, dust=0.1, wear=0.0)
        M['boot'] = K.paint_material('boot', (0.075, 0.045, 0.026), mud=0.3, dust=0.1, wear=0.0)
        M['skin'] = K.paint_material('skin', (0.50, 0.31, 0.21), mud=0.0, dust=0.1, wear=0.0)
    parts = chassis(M, lod, wreck) + build(M, lod, wreck) + wheels(M, wreck, axles)
    if wreck:
        bonnet = [o for o in parts if o.name.startswith('bonnet')]
        V.displace(bonnet, V.about((2.2, 0.55, 1.7), (-0.55, 0, 0)))
        # Burnt out on its rims (the whole truck drops by the burnt tyre): settle, nose down on the collapsed front springs, list to one side.
        V.displace(parts, V.about((0, 0, 0), (0.06, 0.04, 0)) @ Matrix.Translation((0, 0, WHEEL_R * 0.62 - WHEEL_R)))
    return M, parts


def details(M):
    out = []
    for s in (1, -1):
        out += V.bolts(M, [(x, s * 0.53, FRAME_Z + 0.06) for x in [2.8 - i * 0.45 for i in range(12)]], r=0.018)
        out.append(V.weld(M, (2.2, s * 0.58, 1.1), (3.15, s * 0.58, 1.1), r=0.015))
    return out


SPECS = {'supply_truck': supply_body, 'troop_truck': troop_body, 'missile_launcher': launcher_body(True), 'missile_launcher_empty': launcher_body(False), 'tactical_launcher': tactical_body}
# Decimation per level: the truck, and the men on it (who also lose their small parts, seated_soldier).
RATIOS = (1.0, 0.33, 0.1)
RIDER_RATIOS = (1.0, 0.3, 0.3)


def make(asset_id):
    baker = V.Baker(OUT, 1024)
    tris = {}
    for wreck in (False, True):
        K.reset_scene()
        name = f'{asset_id}_wreck' if wreck else asset_id
        M, parts = body_parts(SPECS[asset_id], 0, wreck, MISSILE_AXLES if asset_id.startswith('missile') else AXLES_X)
        lods = baker.bake(parts, name, RATIOS, details(M), wreck, ground=12, ao_dist=0.5, rider_ratios=RIDER_RATIOS)
        tris[name] = V.export_levels(baker, name, lods, lambda i: [])
    hinge = HINGE if asset_id.startswith('missile') else TACTICAL_HINGE if asset_id.startswith('tactical') else (0.0, 1.5)
    rig = {'turretPivot': [0.0, 1.5], 'gunPivot': list(hinge), 'link': 0.16, 'trackDir': 1, 'bobY': 0.9}
    if asset_id.startswith('tactical'):
        rig['upgrades'] = True
    V.describe(OUT, asset_id, [asset_id], rig, LOD_PPM, tris)


for aid in ONLY or list(SPECS):
    make(aid)
