"""
Crew-served guns (5.0 Phase 4, stage 4): machine gun on a tripod, anti-tank gun, mortar and field
howitzer, each with an abandoned / wrecked state. Generic period designs. Run headless:

    blender -b -P assets-src/units/make_guns.py -- <repo root> [mg|at_gun|mortar|howitzer|aa_gun|salvo_launcher]

Rig (the tank rig, read by tankMaterial.ts): part 0 carriage, 2 the elevating mass (cradle,
barrel, breech: recoils along the bore and elevates about `gunPivot`), 4 road wheels, 6 / 7 the
left / right trail (or the tripod's front legs), which swing open about their hinge
(rig.trail = [hinge x, hinge |z|, spread rad]) by the sim's setup state. Proportions follow the
4.x procedural guns (render/vehicleModels.ts crewGunGeo and unitModels GUN_TIPS), so muzzle
flashes and crew slots still fit: barrel origin / elevation / length
  at_gun  (0.2, 0.8)  0     3.0      howitzer (0.2, 1.05) 0.32  3.6      mortar (-0.2, 0.15) 1.0  1.4
"""
import math
import os
import sys

import bpy
from mathutils import Matrix

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import unitkit as K  # noqa: E402
import vehiclekit as V  # noqa: E402

ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
REPO = next((a for a in ARGS if os.path.isdir(a)), None) or os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(REPO, 'public', 'assets', 'units')
P = K.PART
TL, TR = V.PART_TRAIL_L, V.PART_TRAIL_R
HALF_PI = math.pi / 2


def tube(name, x0, z0, el, length, r0, r1, M, part, verts=12, y=0.0):
    """A barrel from (x0, z0) along elevation `el` (rad), tapering r0 -> r1."""
    cx = x0 + math.cos(el) * length / 2
    cz = z0 + math.sin(el) * length / 2
    return K.cyl(name, r0, length, (cx, y, cz), M['steel'], part, (0, HALF_PI - el, 0), verts=verts, r2=r1)


def at_point(x0, z0, el, d):
    return x0 + math.cos(el) * d, z0 + math.sin(el) * d


# ---------------------------------------------------------------- towed guns (AT gun, howitzer)

def towed(M, wreck, big):
    gx, gz = (0.2, 1.05) if big else (0.2, 0.8)
    el = 0.32 if big else 0.0
    length = 3.6 if big else 3.0
    wr, wy = (0.62, 1.1) if big else (0.55, 0.95)
    out = []
    # Axle, wheels (pressed steel discs, solid tyres), axle beam and the cradle's saddle.
    for s in (1, -1):
        out += V.wheel(f'gw{s}', 0.0, wr, wr, 0.2, s * wy, s, M, lugs=8, verts=18, hub=0.32)
    out.append(K.cyl('axle', 0.06, wy * 2 - 0.15, (0, 0, wr), M['steel'], P['hull'], (HALF_PI, 0, 0), verts=8))
    out.append(K.box('beam', (0.35, 0.7, 0.25), (0.0, 0, wr + 0.08), M['paint'], P['hull'], bevel=0.03))
    out.append(K.box('saddle', (0.7, 0.42, gz - wr), (gx - 0.25, 0, (gz + wr) / 2 + 0.05), M['paint'], P['hull'], bevel=0.04, taper=(0.8, 1.0)))
    # Shield: two angled plates with a sight window between, a top plate, faction band.
    sh = 1.3 if big else 1.15
    w = 1.0 if big else 0.85
    for s in (1, -1):
        out.append(K.box(f'shield{s}', (0.05, w, sh), (gx + 0.15, s * (w / 2 + 0.07), wr + sh / 2 - 0.15), M['paint'], P['hull'], rot=(0, -0.12, s * 0.18), bevel=0.01))
        out.append(K.box(f'shieldlip{s}', (0.06, 0.05, sh * 0.9), (gx + 0.13, s * (w + 0.06), wr + sh / 2 - 0.15), M['paint'], P['hull'], rot=(0, -0.12, 0)))
    out.append(K.box('shieldtop', (0.05, 0.3, 0.32), (gx + 0.12, 0, wr + sh - 0.12), M['paint'], P['hull'], rot=(0, -0.12, 0)))
    out.append(K.box('band', (0.02, w * 1.8, 0.12), (gx + 0.2, 0, wr + sh - 0.32), M['band'], P['hull'], rot=(0, -0.12, 0), tint=1.0))
    out.append(K.box('apron', (0.05, 1.0, 0.3), (gx + 0.25, 0, wr - 0.25), M['paint'], P['hull']))
    # Elevating mass: cradle, recoil cylinder(s), barrel, muzzle brake, breech; sight on the left.
    gun = [K.box('cradle', (1.3, 0.3, 0.26), (gx - 0.15, 0, gz), M['paint'], P['gun'], bevel=0.03)]
    gun.append(K.box('breech', (0.45, 0.34, 0.34), (gx - 0.95, 0, gz), M['steel'], P['gun'], bevel=0.03))
    gun.append(K.cyl('recup', 0.09 if big else 0.07, length * 0.45, (gx + length * 0.15, 0, gz - (0.22 if big else 0.16)), M['paint'], P['gun'], (0, HALF_PI, 0), verts=10))
    if big:
        gun.append(K.cyl('recup2', 0.08, length * 0.4, (gx + length * 0.12, 0, gz + 0.22), M['paint'], P['gun'], (0, HALF_PI, 0), verts=10))
    gun.append(tube('barrel', gx - 0.6, gz, 0.0, length + 0.6, 0.11 if big else 0.075, 0.09 if big else 0.06, M, P['gun']))
    tx = gx + length
    gun.append(K.cyl('brake', 0.13 if big else 0.1, 0.3, (tx - 0.15, 0, gz), M['steel'], P['gun'], (0, HALF_PI, 0), verts=10))
    gun.append(K.box('brakeslot', (0.18, 0.3, 0.04), (tx - 0.15, 0, gz), M['dark'], P['gun']))
    gun.append(K.box('sight', (0.25, 0.06, 0.1), (gx - 0.25, 0.25, gz + 0.2), M['steel'], P['gun']))
    gun.append(K.cyl('sightlens', 0.035, 0.05, (gx - 0.39, 0.25, gz + 0.2), M['glass'], P['gun'], (0, HALF_PI, 0), verts=8))
    if el:
        V.displace(gun, V.about((gx, 0, gz), (0, -el, 0)))
    out.append(K.cyl('handwheel', 0.12, 0.03, (gx - 0.5, -0.3, gz - 0.15), M['steel'], P['hull'], (HALF_PI, 0, 0), verts=10))
    # Split trails, built closed (packed); they swing open about their hinges when set up.
    out += trails(M, big, wr)
    out += ready_rounds(M, big)
    if wreck:
        wreck_pose(out, gun, (gx, gz), wr, wy)
    return out + gun


TRAIL = {False: dict(hinge=(-0.25, 0.2), end=-2.55, h=0.16), True: dict(hinge=(-0.3, 0.24), end=-2.9, h=0.2)}


def trails(M, big, wr):
    t = TRAIL[big]
    hx, hy = t['hinge']
    out = []
    for s, part in ((1, TL), (-1, TR)):
        ln = hx - t['end']
        # Box section tapering to the spade; a slight toe-in so the closed trails meet at the lunette.
        beam = K.box(f'trail{s}', (ln, 0.14, t['h']), (hx - ln / 2, s * hy, wr * 0.55), M['paint'], part, taper=(1.0, 0.8), bevel=0.02)
        V.displace([beam], V.about((hx, s * hy, wr * 0.55), (0, 0.18, -s * 0.06)))
        spade = K.box(f'spade{s}', (0.08, 0.36, 0.38), (t['end'] + 0.05, s * (hy - 0.12), 0.2), M['steel'], part, rot=(0, 0.35, 0))
        handle = K.box(f'handle{s}', (0.04, 0.3, 0.04), (t['end'] + 0.35, s * (hy - 0.12), 0.42), M['steel'], part)
        out += [beam, spade, handle]
    out.append(K.box('lunette', (0.12, 0.12, 0.08), (TRAIL[big]['end'] - 0.05, 0, 0.32), M['steel'], TL))
    return out


def ready_rounds(M, big):
    """An open crate of rounds beside the breech, and two rounds laid on the grass."""
    out = [K.box('crate', (0.6, 0.35, 0.22), (-0.9, -1.3, 0.11), M['wood'], P['hull'], bevel=0.01)]
    r = 0.075 if big else 0.055
    for i in range(3 if big else 2):
        out.append(K.cyl(f'round{i}', r, 0.62 if big else 0.5, (-0.45, -1.6 - i * 0.18, r), M['brass'], P['hull'], (0, HALF_PI, 0), verts=8, r2=r * 0.7))
    return out


def wreck_pose(out, gun, pivot, wr, wy):
    """Knocked out: barrel blown to the right and down, the right wheel gone, the carriage
    slumped onto the axle stub, the trails splayed."""
    gx, gz = pivot
    V.displace(gun, V.about((gx, 0, gz), (0.1, 0.22, -0.35)))
    gone = [o for o in out if o.name.startswith(('gw-1', 'spoke-1'))]
    for o in gone:
        out.remove(o)
        bpy.data.objects.remove(o)
    V.displace(out + gun, V.about((0, -wy, 0), (-0.22, 0, 0)) @ Matrix.Translation((0, 0, -wr * 0.35)))


# ---------------------------------------------------------------- field howitzer

HOW = dict(pivot=(-0.15, 1.45), el=0.75, length=2.7, bore=0.15, wheel=(0.82, 1.3))


def howitzer(M, wreck):
    """A heavy field howitzer, a different class from the AT gun at a glance: big spoked
    wheels, a tall box carriage, a short fat tube on a long recoil sled laid at high angle,
    a low half-shield, long split trails."""
    gx, gz = HOW['pivot']
    el, length, r = HOW['el'], HOW['length'], HOW['bore']
    wr, wy = HOW['wheel']
    out = []
    for s in (1, -1):
        out += V.wheel(f'gw{s}', 0.0, wr, wr, 0.26, s * wy, s, M, lugs=12, verts=20, hub=0.24)
        for k in range(6):
            a = k * math.pi / 6
            out.append(K.box(f'spoke{s}{k}', (wr * 1.4, 0.05, 0.06), (math.cos(a) * 0.0, s * (wy + 0.02), wr), M['wood'], P['wheel'], rot=(0, a, 0)))
            K.set_attrs(out[-1], P['wheel'], 0, (0.0, wr, wr))
    out.append(K.cyl('axle', 0.08, wy * 2 - 0.2, (0, 0, wr), M['steel'], P['hull'], (HALF_PI, 0, 0), verts=10))
    # Box carriage: two cheeks rising from the axle to the trunnions.
    for s in (1, -1):
        cheek = [(-0.9, wr - 0.15), (0.35, wr - 0.15), (0.3, gz + 0.12), (-0.5, gz + 0.12)]
        out.append(K.prism(f'cheek{s}', cheek, 0.08, s * 0.36, M['paint'], P['hull'], bevel=0.01))
    out.append(K.box('transom', (0.5, 0.66, 0.14), (-0.3, 0, wr + 0.1), M['paint'], P['hull'], bevel=0.02))
    # Low half-shield on the axle (crew cover for the wheels, not a full gun shield).
    for s in (1, -1):
        out.append(K.box(f'shield{s}', (0.05, 0.75, 0.55), (0.42, s * 0.72, wr + 0.1), M['paint'], P['hull'], rot=(0, -0.1, 0), bevel=0.01))
    out.append(K.box('band', (0.02, 0.6, 0.12), (0.45, 0.72, wr + 0.32), M['band'], P['hull'], tint=1.0))
    out.append(K.box('band2', (0.02, 0.6, 0.12), (0.45, -0.72, wr + 0.32), M['band'], P['hull'], tint=1.0))
    out.append(K.cyl('handwheelL', 0.16, 0.03, (gx - 0.3, 0.46, gz - 0.2), M['steel'], P['hull'], (HALF_PI, 0, 0), verts=12))
    out.append(K.cyl('handwheelR', 0.13, 0.03, (gx - 0.1, -0.46, gz - 0.35), M['steel'], P['hull'], (HALF_PI, 0, 0), verts=12))
    # Elevating mass, built level about the trunnion then laid at `el`: long sled, recuperator
    # and buffer cylinders over and under the tube, a big breech, a short fat tube, no brake.
    gun = [K.box('sled', (1.9, 0.36, 0.26), (gx + 0.2, 0, gz - 0.02), M['paint'], P['gun'], bevel=0.03)]
    gun.append(K.cyl('recup', 0.12, 1.7, (gx + 0.25, 0, gz + 0.27), M['paint'], P['gun'], (0, HALF_PI, 0), verts=12))
    gun.append(K.cyl('buffer', 0.1, 1.4, (gx + 0.1, 0, gz - 0.24), M['paint'], P['gun'], (0, HALF_PI, 0), verts=12))
    gun.append(K.box('breech', (0.55, 0.46, 0.44), (gx - 0.95, 0, gz), M['steel'], P['gun'], bevel=0.04))
    gun.append(K.box('breechring', (0.14, 0.5, 0.5), (gx - 0.66, 0, gz), M['steel'], P['gun'], bevel=0.02))
    gun.append(tube('barrel', gx - 0.7, gz, 0.0, length + 0.7, r, r * 0.92, M, P['gun'], verts=14))
    gun.append(K.cyl('muzzleswell', r * 1.18, 0.22, (gx + length - 0.11, 0, gz), M['steel'], P['gun'], (0, HALF_PI, 0), verts=14))
    gun.append(K.cyl('bore', r * 0.6, 0.02, (gx + length + 0.005, 0, gz), M['dark'], P['gun'], (0, HALF_PI, 0), verts=10))
    gun.append(K.box('sight', (0.22, 0.07, 0.12), (gx - 0.3, 0.32, gz + 0.3), M['steel'], P['gun']))
    V.displace(gun, V.about((gx, 0, gz), (0, -el, 0)))
    for s, part in ((1, TL), (-1, TR)):
        beam = K.box(f'trail{s}', (3.2, 0.18, 0.24), (-1.95, s * 0.26, wr * 0.5), M['paint'], part, taper=(1.0, 0.75), bevel=0.02)
        V.displace([beam], V.about((-0.35, s * 0.26, wr * 0.5), (0, 0.2, -s * 0.05)))
        out += [beam, K.box(f'spade{s}', (0.1, 0.5, 0.5), (-3.45, s * 0.2, 0.25), M['steel'], part, rot=(0, 0.35, 0)),
                K.box(f'handle{s}', (0.05, 0.35, 0.05), (-3.05, s * 0.2, 0.5), M['steel'], part)]
    out.append(K.box('crate', (0.7, 0.45, 0.3), (-1.2, -1.7, 0.15), M['wood'], P['hull'], bevel=0.01))
    for i in range(4):
        out.append(K.cyl(f'shell{i}', 0.1, 0.62, (-0.6, -2.0 - i * 0.24, 0.1), M['brass'], P['hull'], (0, HALF_PI, 0), verts=8, r2=0.06))
    if wreck:
        wreck_pose(out, gun, (gx, gz), wr, wy)
    return out + gun


def howitzer_tip():
    """Barrel origin (x, z), elevation and length for the muzzle flash (unitModels GUN_TIPS)."""
    gx, gz = HOW['pivot']
    return [gx, gz, HOW['el'], HOW['length'] + 0.02]


# ---------------------------------------------------------------- rocket launcher

SALVO = dict(pivot=(-0.35, 1.25), el=0.5, tube=2.5, bore=0.068, step=0.17, cols=9, rows=4, wheel=(0.55, 1.15))


def salvo_launcher(M, wreck):
    """A towed rocket launcher: thirty-six open tubes in four rows of nine, bound by three frames, on a
    light two-wheeled carriage with split trails; a blast plate behind the wheels, loose rockets beside it."""
    gx, gz = SALVO['pivot']
    ln, r, st = SALVO['tube'], SALVO['bore'], SALVO['step']
    wr, wy = SALVO['wheel']
    cols, rows = SALVO['cols'], SALVO['rows']
    out = []
    for s in (1, -1):
        out += V.wheel(f'gw{s}', 0.0, wr, wr, 0.22, s * wy, s, M, lugs=10, verts=18, hub=0.3)
        # Two posts carry the trunnions; a strut to each.
        out.append(K.prism(f'post{s}', [(-0.75, wr - 0.1), (0.15, wr - 0.1), (-0.2, gz + 0.1), (-0.5, gz + 0.1)], 0.07, s * 0.72, M['paint'], P['hull'], bevel=0.01))
        out.append(K.box(f'guard{s}', (0.62, 0.3, 0.03), (0.0, s * wy, wr * 2 + 0.07), M['paint'], P['hull'], bevel=0.01))
        out.append(K.box(f'band{s}', (0.5, 0.22, 0.02), (0.0, s * wy, wr * 2 + 0.095), M['band'], P['hull'], tint=1.0))
    out.append(K.cyl('axle', 0.065, wy * 2 - 0.2, (0, 0, wr), M['steel'], P['hull'], (HALF_PI, 0, 0), verts=10))
    out.append(K.box('bed', (0.95, 1.4, 0.12), (-0.3, 0, wr + 0.05), M['paint'], P['hull'], bevel=0.02))
    out.append(K.cyl('ring', 0.42, 0.12, (-0.3, 0, wr + 0.16), M['steel'], P['hull'], verts=16))
    out.append(K.cyl('jackfoot', 0.17, 0.05, (0.42, 0, 0.03), M['steel'], P['hull'], verts=10))
    out.append(K.cyl('jack', 0.05, wr, (0.42, 0, wr / 2), M['steel'], P['hull'], verts=8))
    out.append(K.cyl('handwheel', 0.15, 0.03, (gx - 0.1, 0.84, gz - 0.25), M['steel'], P['hull'], (HALF_PI, 0, 0), verts=12))
    # The bundle, built level about the trunnions, then laid at `el`.
    gun = []
    x0 = gx - ln * 0.42
    z0 = gz + 0.22
    for i in range(rows):
        for j in range(cols):
            y = (j - (cols - 1) / 2) * st
            z = z0 + i * st
            gun.append(K.cyl(f'tube{i}{j}', r + 0.012, ln, (x0 + ln / 2, y, z), M['steel'], P['gun'], (0, HALF_PI, 0), verts=8))
            gun.append(K.cyl(f'mouth{i}{j}', r, 0.02, (x0 + ln + 0.004, y, z), M['dark'], P['gun'], (0, HALF_PI, 0), verts=8))
            gun.append(K.cyl(f'nose{i}{j}', r * 0.82, 0.16, (x0 + ln + 0.03, y, z), M['brass'], P['gun'], (0, HALF_PI, 0), verts=6, r2=r * 0.3))
            gun.append(K.cyl(f'tail{i}{j}', r, 0.02, (x0 - 0.004, y, z), M['dark'], P['gun'], (0, HALF_PI, 0), verts=6))
    w = st * cols + 0.1
    h = st * rows + 0.1
    zc = z0 + st * (rows - 1) / 2
    for k, at in enumerate((0.08, 0.5, 0.9)):
        x = x0 + ln * at
        for s in (1, -1):
            gun.append(K.box(f'fv{k}{s}', (0.09, 0.05, h), (x, s * w / 2, zc), M['paint'], P['gun'], bevel=0.008))
            gun.append(K.box(f'fh{k}{s}', (0.09, w, 0.05), (x, 0, zc + s * h / 2), M['paint'], P['gun'], bevel=0.008))
        for i in range(1, rows):
            gun.append(K.box(f'fm{k}{i}', (0.07, w, 0.03), (x, 0, z0 + (i - 0.5) * st), M['paint'], P['gun']))
    for s in (1, -1):
        gun.append(K.box(f'rail{s}', (ln * 0.8, 0.09, 0.1), (x0 + ln * 0.5, s * 0.4, z0 - st / 2 - 0.06), M['paint'], P['gun'], bevel=0.01))
    gun.append(K.box('sight', (0.2, 0.07, 0.14), (gx, w / 2 + 0.1, zc), M['steel'], P['gun']))
    V.displace(gun, V.about((gx, 0, gz), (0, -SALVO['el'], 0)))
    for s, part in ((1, TL), (-1, TR)):
        beam = K.box(f'trail{s}', (2.3, 0.13, 0.17), (-1.6, s * 0.3, wr * 0.6), M['paint'], part, taper=(1.0, 0.8), bevel=0.02)
        V.displace([beam], V.about((-0.45, s * 0.3, wr * 0.6), (0, 0.14, -s * 0.09)))
        out += [beam, K.box(f'spade{s}', (0.08, 0.34, 0.36), (-2.7, s * 0.14, 0.18), M['steel'], part, rot=(0, 0.35, 0))]
    out.append(K.box('lunette', (0.14, 0.12, 0.08), (-2.8, 0, 0.3), M['steel'], TL))
    # Rockets for the next loading: in an open crate and on the grass.
    out.append(K.box('crate', (1.3, 0.5, 0.26), (-0.9, -1.9, 0.13), M['wood'], P['hull'], bevel=0.01))
    for i in range(3):
        y = -2.35 - i * 0.27
        out.append(K.cyl(f'rocket{i}', 0.09, 0.95, (-0.8, y, 0.1), M['paint'], P['hull'], (0, HALF_PI, 0), verts=8))
        out.append(K.cyl(f'rnose{i}', 0.09, 0.3, (-0.175, y, 0.1), M['brass'], P['hull'], (0, HALF_PI, 0), verts=8, r2=0.02))
        out.append(K.box(f'rfin{i}', (0.16, 0.26, 0.015), (-1.2, y, 0.1), M['steel'], P['hull']))
    if wreck:
        wreck_pose(out, gun, (gx, gz), wr, wy)
    return out + gun


def salvo_tip():
    """The mouth of the middle tubes, as howitzer_tip."""
    gx, gz = SALVO['pivot']
    up = 0.22 + SALVO['step'] * (SALVO['rows'] - 1) / 2
    return [gx - math.sin(SALVO['el']) * up, gz + math.cos(SALVO['el']) * up, SALVO['el'], SALVO['tube'] * 0.58]


# ---------------------------------------------------------------- light anti-aircraft gun

AA = dict(pivot=(0.05, 1.2), el=0.62, length=3.0, wheel=(0.4, 0.8), bogies=(-1.75, 1.6))


def aa_gun(M, wreck):
    """A light automatic gun on a cross-shaped travelling carriage: a long girder on two small bogies, two outriggers on
    screw jacks, a turning platform with two cheeks and a layer's seat either side, a thin long barrel laid high with a
    recuperator spring round its root and a flash cone, a clip of rounds standing in the feed."""
    gx, gz = AA['pivot']
    length = AA['length']
    wr, wy = AA['wheel']
    x0, x1 = AA['bogies']
    out = [K.box('girder', (x1 - x0 + 0.3, 0.3, 0.2), ((x0 + x1) / 2, 0, 0.52), M['paint'], P['hull'], bevel=0.03)]
    for i, x in enumerate((x0, x1)):
        out.append(K.cyl(f'axle{i}', 0.05, wy * 2 - 0.1, (x, 0, wr), M['steel'], P['hull'], (HALF_PI, 0, 0), verts=8))
        out.append(K.box(f'bogie{i}', (0.3, 0.7, 0.16), (x, 0, wr + 0.08), M['paint'], P['hull'], bevel=0.02))
        for s in (1, -1):
            out += V.wheel(f'gw{s}{i}', x, wr, wr, 0.17, s * wy, s, M, lugs=5, verts=16, hub=0.34)
    for s in (1, -1):
        arm = K.box(f'arm{s}', (0.2, 1.5, 0.14), (0.05, s * 0.9, 0.44), M['paint'], P['hull'], taper=(0.8, 1.0), bevel=0.02)
        out += [arm, K.cyl(f'jack{s}', 0.05, 0.5, (0.05, s * 1.6, 0.27), M['steel'], P['hull'], verts=8),
                K.cyl(f'pad{s}', 0.2, 0.05, (0.05, s * 1.6, 0.03), M['steel'], P['hull'], verts=12),
                K.box(f'crank{s}', (0.26, 0.04, 0.04), (0.05, s * 1.6, 0.54), M['steel'], P['hull'])]
    out.append(K.box('drawbar', (0.9, 0.1, 0.1), (x0 - 0.55, 0, 0.45), M['steel'], P['hull']))
    out.append(K.cyl('ring', 0.62, 0.1, (0, 0, 0.66), M['steel'], P['hull'], verts=20))
    out.append(K.cyl('platform', 0.78, 0.05, (0, 0, 0.73), M['paint'], P['hull'], verts=20))
    for s in (1, -1):
        cheek = [(-0.45, 0.74), (0.4, 0.74), (0.22, gz + 0.12), (-0.12, gz + 0.12)]
        out.append(K.prism(f'cheek{s}', cheek, 0.07, s * 0.27, M['paint'], P['hull'], bevel=0.01))
        out.append(K.box(f'seatarm{s}', (0.06, 0.34, 0.06), (-0.4, s * 0.5, 0.84), M['steel'], P['hull']))
        out.append(K.box(f'seat{s}', (0.32, 0.32, 0.05), (-0.45, s * 0.68, 0.98), M['canvas'], P['hull'], bevel=0.02))
        out.append(K.box(f'seatback{s}', (0.05, 0.32, 0.26), (-0.62, s * 0.68, 1.13), M['paint'], P['hull'], rot=(0, -0.2, 0), bevel=0.01))
        out.append(K.cyl(f'wheelhand{s}', 0.14, 0.03, (0.02, s * 0.52, gz - 0.1), M['steel'], P['hull'], (0, 1.0, 0), verts=12))
        # Small angled shields before the layers.
        out.append(K.box(f'shield{s}', (0.04, 0.62, 0.7), (0.52, s * 0.62, 1.12), M['paint'], P['hull'], rot=(0, -0.2, 0), bevel=0.01))
        out.append(K.box(f'band{s}', (0.02, 0.56, 0.12), (0.555, s * 0.62, 1.32), M['band'], P['hull'], rot=(0, -0.2, 0), tint=1.0))
    gun = [K.box('receiver', (1.15, 0.26, 0.3), (gx - 0.3, 0, gz), M['paint'], P['gun'], bevel=0.03)]
    gun.append(K.box('breech', (0.28, 0.3, 0.34), (gx - 0.95, 0, gz), M['steel'], P['gun'], bevel=0.03))
    gun.append(K.box('feed', (0.24, 0.16, 0.3), (gx - 0.2, 0, gz + 0.28), M['steel'], P['gun'], bevel=0.02))
    for i in range(4):
        gun.append(K.cyl(f'clip{i}', 0.03, 0.42, (gx - 0.12, 0, gz + 0.36 + i * 0.07), M['brass'], P['gun'], (0, HALF_PI, 0), verts=6, r2=0.018))
    gun.append(K.cyl('spring', 0.095, 0.85, (gx + 0.68, 0, gz), M['steel'], P['gun'], (0, HALF_PI, 0), verts=12))
    for i in range(6):
        gun.append(K.cyl(f'coil{i}', 0.108, 0.04, (gx + 0.36 + i * 0.13, 0, gz), M['dark'], P['gun'], (0, HALF_PI, 0), verts=12))
    gun.append(tube('barrel', gx + 0.2, gz, 0.0, length - 0.25, 0.06, 0.042, M, P['gun'], verts=10))
    gun.append(K.cyl('flashcone', 0.05, 0.3, (gx + length - 0.12, 0, gz), M['steel'], P['gun'], (0, HALF_PI, 0), verts=10, r2=0.1))
    gun.append(K.cyl('bore', 0.07, 0.02, (gx + length + 0.03, 0, gz), M['dark'], P['gun'], (0, HALF_PI, 0), verts=10))
    for s in (1, -1):
        gun.append(K.box(f'sightbar{s}', (0.05, 0.3, 0.05), (gx + 0.1, s * 0.26, gz + 0.2), M['steel'], P['gun']))
        gun.append(K.cyl(f'sightring{s}', 0.12, 0.02, (gx + 0.14, s * 0.42, gz + 0.26), M['steel'], P['gun'], (0, HALF_PI, 0), verts=12))
    V.displace(gun, V.about((gx, 0, gz), (0, -AA['el'], 0)))
    out.append(K.box('crate', (0.6, 0.36, 0.24), (-1.0, -1.45, 0.12), M['wood'], P['hull'], bevel=0.01))
    out.append(K.box('crate2', (0.6, 0.36, 0.24), (-0.95, 1.5, 0.12), M['wood'], P['hull'], rot=(0, 0, 0.3), bevel=0.01))
    for i in range(3):
        out.append(K.cyl(f'round{i}', 0.035, 0.42, (-0.45, -1.55 - i * 0.1, 0.035), M['brass'], P['hull'], (0, HALF_PI, 0), verts=6, r2=0.02))
    if wreck:
        # The barrel dropped, a bogie gone, the platform tipped off its jacks.
        V.displace(gun, V.about((gx, 0, gz), (0.1, AA['el'] + 0.2, -0.4)))
        for o in [o for o in out if o.name.startswith('gw-11')]:
            out.remove(o)
            bpy.data.objects.remove(o)
        V.displace([o for o in out if not o.name.startswith(('crate', 'round'))] + gun, V.about((x0, wy, 0), (-0.16, 0.05, 0)) @ Matrix.Translation((0, 0, -0.08)))
    return out + gun


# ---------------------------------------------------------------- mortar

def mortar(M, wreck):
    out = [K.cyl('base', 0.42, 0.07, (0, 0, 0.035), M['steel'], P['hull'], verts=10, r2=0.44, bevel=0.01)]
    for i in range(6):
        a = i * math.pi / 3
        out.append(K.box(f'rib{i}', (0.36, 0.03, 0.05), (math.cos(a) * 0.2, math.sin(a) * 0.2, 0.08), M['steel'], P['hull'], rot=(0, 0, a)))
    el = 1.0
    out.append(K.sphere('socket', 0.1, (-0.2, 0, 0.12), M['steel'], P['hull'], segs=8, rings=5))
    tubeo = tube('tube', -0.2, 0.15, el, 1.4, 0.085, 0.08, M, P['turret'])
    out.append(tubeo)
    bx, bz = at_point(-0.2, 0.15, el, 0.95)
    out.append(K.cyl('collar', 0.11, 0.08, (bx, 0, bz), M['steel'], P['turret'], (0, HALF_PI - el, 0), verts=10))
    for s in (1, -1):
        leg = V.weld(M, (bx, 0, bz), (0.48, s * 0.36, 0.02), r=0.03)
        leg.name = f'bipod{s}'
        out.append(leg)
        out.append(K.box(f'foot{s}', (0.12, 0.08, 0.03), (0.48, s * 0.36, 0.015), M['steel'], P['hull']))
    out.append(K.box('screw', (0.06, 0.6, 0.06), (0.43, 0, 0.4), M['steel'], P['hull']))
    out.append(K.box('sight', (0.12, 0.08, 0.14), (bx + 0.02, 0.15, bz + 0.12), M['steel'], P['hull']))
    out.append(K.box('band', (0.02, 0.2, 0.08), (bx - 0.15, 0, bz + 0.1), M['band'], P['turret'], rot=(0, -el, 0), tint=1.0))
    out.append(K.box('bombcrate', (0.55, 0.32, 0.2), (-0.75, 0.45, 0.1), M['wood'], P['hull'], bevel=0.01))
    for i in range(3):
        out.append(K.cyl(f'bomb{i}', 0.04, 0.34, (-0.6, -0.55 - i * 0.12, 0.04), M['paint'], P['hull'], (0, HALF_PI, 0), verts=8, r2=0.02))
    if wreck:
        V.displace([tubeo] + [o for o in out if o.name.startswith(('collar', 'band'))], V.about((-0.2, 0, 0.12), (0.5, 0.75, 0.3)))
        V.displace([o for o in out if o.name.startswith(('bipod', 'foot', 'screw', 'sight'))], Matrix.Translation((0.25, 0.3, 0)) @ V.about((0.45, 0, 0), (1.3, 0, 0)))
    return out


# ---------------------------------------------------------------- machine gun

def mg(M, wreck):
    head = (0.0, 0.0, 0.5)
    out = [K.box('cradle', (0.18, 0.14, 0.14), head, M['steel'], P['hull'], bevel=0.02)]
    # Tripod: rear leg rigid, front legs swing open with setup (trail parts about the head).
    rear = V.weld(M, head, (-0.85, 0, 0.02), r=0.025)
    rear.name = 'legrear'
    out.append(rear)
    for s, part in ((1, TL), (-1, TR)):
        leg = V.weld(M, head, (0.42, s * 0.12, 0.02), r=0.022)
        K.set_attrs(leg, part)
        leg.name = f'leg{s}'
        out.append(leg)
        out.append(K.box(f'pad{s}', (0.1, 0.06, 0.02), (0.42, s * 0.12, 0.01), M['steel'], part))
    gx, gz = 0.0, 0.6
    gun = [K.box('receiver', (0.5, 0.11, 0.14), (gx - 0.1, 0, gz), M['steel'], P['gun'], bevel=0.015)]
    gun.append(K.cyl('jacket', 0.045, 0.75, (gx + 0.52, 0, gz), M['steel'], P['gun'], (0, HALF_PI, 0), verts=10))
    for i in range(6):
        gun.append(K.box(f'vent{i}', (0.05, 0.095, 0.02), (gx + 0.25 + i * 0.1, 0, gz + 0.04), M['dark'], P['gun']))
    gun.append(K.cyl('muzzle', 0.03, 0.12, (gx + 0.95, 0, gz), M['steel'], P['gun'], (0, HALF_PI, 0), verts=8))
    gun.append(K.box('grips', (0.08, 0.16, 0.1), (gx - 0.4, 0, gz - 0.02), M['wood'], P['gun']))
    gun.append(K.box('feed', (0.12, 0.16, 0.05), (gx - 0.05, 0.1, gz + 0.03), M['steel'], P['gun']))
    gun.append(K.box('belt', (0.05, 0.25, 0.04), (gx - 0.05, 0.28, gz - 0.1), M['brass'], P['gun'], rot=(0.9, 0, 0)))
    gun.append(K.box('band', (0.18, 0.115, 0.03), (gx - 0.15, 0, gz + 0.075), M['band'], P['gun'], tint=1.0))
    out.append(K.box('ammobox', (0.28, 0.12, 0.2), (-0.05, 0.4, 0.1), M['paint'], P['hull'], bevel=0.01))
    out.append(K.box('ammobox2', (0.28, 0.12, 0.2), (-0.45, 0.45, 0.1), M['paint'], P['hull'], bevel=0.01))
    if wreck:
        V.displace(gun, V.about((gx, 0, 0.0), (0.9, 0.6, 0.4)) @ Matrix.Translation((0, 0, -0.35)))
        for o in out:
            if o.name.startswith(('leg', 'pad', 'legrear', 'cradle')):
                V.displace([o], V.about((0, 0, 0), (1.35, 0, 0.3)))
    return out + gun


# ---------------------------------------------------------------- build

SPECS = {
    'mg': dict(build=lambda M, w: mg(M, w), pivot=(0.0, 0.6), trail=[0.0, 0.0, 0.5], lodPpm=[10.0, 3.5], tex=512, ground=3, recoil=0.05, bob=0.4),
    'mortar': dict(build=lambda M, w: mortar(M, w), pivot=(-0.2, 0.15), trail=None, lodPpm=[10.0, 3.5], tex=512, ground=3, recoil=0.0, bob=0.2),
    'at_gun': dict(build=lambda M, w: towed(M, w, False), pivot=(0.2, 0.8), trail=[-0.25, 0.2, 0.42], lodPpm=[7.0, 2.2], tex=1024, ground=7, recoil=0.4, bob=0.6),
    'howitzer': dict(build=lambda M, w: howitzer(M, w), pivot=HOW['pivot'], trail=[-0.35, 0.26, 0.5], lodPpm=[7.0, 2.2], tex=1024, ground=9, recoil=0.5, bob=0.9,
                     muzzle=howitzer_tip()),
    'salvo_launcher': dict(build=lambda M, w: salvo_launcher(M, w), pivot=SALVO['pivot'], trail=[-0.45, 0.3, 0.45], lodPpm=[7.0, 2.2], tex=1024, ground=9, recoil=0.12, bob=0.7,
                           muzzle=salvo_tip()),
    'aa_gun': dict(build=lambda M, w: aa_gun(M, w), pivot=AA['pivot'], trail=None, lodPpm=[7.0, 2.2], tex=1024, ground=7, recoil=0.18, bob=0.6,
                   muzzle=[*AA['pivot'], AA['el'], AA['length'] + 0.05]),
}


def gun_mats(wreck):
    M = dict(V.mats(wreck))
    M['brass'] = M['steel'] if wreck else K.paint_material('brass', (0.42, 0.3, 0.1), rough=0.4, metal=0.8, mud=0.1, dust=0.3, wear=0.2)
    return M


def make(asset_id):
    spec = SPECS[asset_id]
    baker = V.Baker(OUT, spec['tex'])
    tris = {}
    for wreck in (False, True):
        K.reset_scene()
        name = f'{asset_id}_wreck' if wreck else asset_id
        M = gun_mats(wreck)
        parts = spec['build'](M, wreck)
        lods = baker.bake(parts, name, (1.0, 0.3, 0.1), [], wreck, ground=spec['ground'], ao_dist=0.35)
        tris[name] = V.export_levels(baker, name, lods, lambda i: [])
    rig = {'turretPivot': [0.0, 0.0], 'gunPivot': list(spec['pivot']), 'link': 0.16, 'trackDir': 1, 'bobY': spec['bob'], 'recoil': spec['recoil']}
    if spec['trail']:
        rig['trail'] = spec['trail']
    if spec.get('muzzle'):
        rig['muzzle'] = spec['muzzle']
    V.describe(OUT, asset_id, [asset_id], rig, spec['lodPpm'], tris)


for aid in [a for a in ARGS if a in SPECS] or list(SPECS):
    make(aid)
