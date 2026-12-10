"""
Medium tank (Sherman-type layout, the project's `medium_tank`): authored by script, baked and
exported for the 5.0 unit renderer. Run headless from the repo root:

    blender -b -P assets-src/units/make_medium_tank.py -- <repo root>

Writes under public/assets/units/:
  medium_tank.glb        meshes lod0 / lod1 / lod2 (one articulated mesh each, see unitkit.PART)
  medium_tank.webp       1024 albedo x baked ambient occlusion (sRGB): weathered paint (tankpaint.py)
  medium_tank_n.png      1024 tangent-space normals baked from a detail pass (welds, bolts, seams,
                         cast-armour pitting) onto the low mesh
  medium_tank_orm.png    1024 R unused, G roughness, B metalness
  medium_tank_wreck.*    the same for the wreck (3 levels): burnt, turret knocked askew, track thrown
  track.png              tiling track-link texture (one link per V repeat)
and prints the rig constants (turret pivot, gun trunnion, track gauge) that units/manifest.json
records. Model space: metres, the same proportions as the 4.x procedural model (5.8 m hull,
turret ring at 2.15 m, muzzle at x 3.95), so sim muzzle points and counters still line up.
"""
import json
import math
import os
import sys

from mathutils import Euler, Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import unitkit as K  # noqa: E402
import tankpaint as TP  # noqa: E402
import vehiclekit as V  # noqa: E402
import bpy  # noqa: E402

import numpy as np  # noqa: E402

REPO = sys.argv[sys.argv.index('--') + 1] if '--' in sys.argv else os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(REPO, 'public', 'assets', 'units')
TEX = int(os.environ.get('UNIT_TEX', 1024))
os.makedirs(OUT, exist_ok=True)

P = K.PART
TURRET_PIVOT = (0.0, 2.15)      # x, z of the turret ring centre
GUN_PIVOT = (0.92, 2.6)         # trunnion x, z
BELT_Y = 1.09                   # track centre line |y|
BELT_W = 0.42
BELT_T = 0.06
LINK = 0.16                     # track link pitch (m), one texture repeat
WHEEL_R = 0.26
AXLE_Z = WHEEL_R + BELT_T       # road wheels sit on the belt's inner face
SPROCKET = (2.62, 0.74, 0.33)
IDLER = (-2.72, 0.44, 0.27)
BOGIES = (-1.95, 0.0, 1.95)
ROLLER_Z = 0.93
ROLLER_R = 0.08
LOD_PPM = [5.0, 1.6]            # instance pixels per metre: lod0 above 5, lod1 above 1.6
TRACK_DIR = 1                   # belt texture direction (belt winding)
# Upgrade parts (vehiclekit.upgrade_parts): hull x span, skirt plane y, skirt top and height,
# turret (centre x, base z, half width, height), muzzle (x, z, barrel radius), extension per level.
UPGRADES = ((-2.6, 2.1), 1.36, 1.02, 0.6, (0.0, 2.15, 1.1, 0.72), (3.97, 2.6, 0.075), 0.42)
BOB_Y = 1.2                     # hull pitch axis height


def mats(wreck):
    if wreck:
        b = TP.burnt_paint('burnt')
        c = TP.burnt_paint('burnt_cast', cast=1.0)
        return dict(paint=b, cast=c, steel=b, rubber=b, wood=b, canvas=b, band=b, dark=b)
    od = (0.098, 0.11, 0.058)
    return dict(
        paint=TP.vehicle_paint('paint', od, exhaust=True),
        cast=TP.vehicle_paint('cast', od, cast=1.0),
        steel=TP.vehicle_paint('steel', (0.055, 0.055, 0.053), rough=0.45, mud=0.7, dust=0.5, wear=1.6, streaks=0.3),
        rubber=TP.vehicle_paint('rubber', (0.028, 0.028, 0.028), rough=0.9, mud=1.0, dust=0.7, wear=0.0, streaks=0.0),
        wood=TP.vehicle_paint('wood', (0.24, 0.14, 0.065), rough=0.8, mud=0.3, dust=0.6, wear=0.4, streaks=0.0),
        canvas=TP.vehicle_paint('canvas', (0.2, 0.18, 0.11), rough=0.92, mud=0.4, dust=0.9, wear=0.0, streaks=0.6),
        band=TP.vehicle_paint('band', (0.6, 0.6, 0.58), rough=0.6, mud=0.6, dust=0.6, wear=0.8, streaks=0.5),
        dark=TP.flat_paint('dark', (0.02, 0.022, 0.02), rough=0.6),
    )


# ---------------------------------------------------------------- running gear

def wheel(name, x, z, r, width, side, M, spokes=True, verts=12):
    """Road wheel / idler: rubber tyre, pressed-steel disc and hub on the outer face, five dark
    lugs (the dished wheel's holes) that show it turning."""
    y = side * BELT_Y
    ax = (x, z, r)
    rot = (math.pi / 2, 0, 0)
    out = [K.cyl(f'{name}_tyre', r, width, (x, y, z), M['rubber'], P['wheel'], rot, verts=verts, axle=ax)]
    face = y + side * (width / 2 + 0.01)
    out.append(K.cyl(f'{name}_disc', r * 0.8, 0.03, (x, face, z), M['steel'], P['wheel'], rot, verts=verts, axle=ax))
    out.append(K.cyl(f'{name}_hub', r * 0.3, 0.1, (x, face + side * 0.04, z), M['steel'], P['wheel'], rot, verts=6, axle=ax))
    if spokes:
        for k in range(5):
            a = k * 2 * math.pi / 5
            out.append(K.plate(f'{name}_lug{k}', (r * 0.2, r * 0.2), (x + math.cos(a) * r * 0.55, face + side * 0.017, z + math.sin(a) * r * 0.55),
                               M['dark'], P['wheel'], rot=(0, a, 0), axle=ax))
    return out


def sprocket(side, M, lod):
    x, z, r = SPROCKET
    y = side * BELT_Y
    ax = (x, z, r)
    rot = (math.pi / 2, 0, 0)
    out = []
    for dy in (-0.13, 0.13):
        out.append(K.cyl(f'spr{side}{dy}', r * 0.93, 0.06, (x, y + dy, z), M['steel'], P['wheel'], rot, verts=16, axle=ax))
        if lod == 0 and dy * side > 0:
            for k in range(11):
                a = k * 2 * math.pi / 11
                out.append(K.box(f'tooth{side}{dy}{k}', (0.07, 0.05, 0.09), (x + math.cos(a) * r, y + dy, z + math.sin(a) * r),
                                 M['steel'], P['wheel'], rot=(0, -a + math.pi / 2, 0)))
                K.set_attrs(out[-1], P['wheel'], 0, ax)
    out.append(K.cyl(f'sprhub{side}', r * 0.45, 0.42, (x, y, z), M['steel'], P['wheel'], rot, verts=10, axle=ax))
    out.append(K.cyl(f'sprcap{side}', r * 0.25, 0.5, (x, y, z), M['dark'], P['wheel'], rot, verts=8, axle=ax))
    # Final drive housing (part of the hull, does not turn).
    out.append(K.cyl(f'fdrive{side}', 0.2, 0.3, (x - 0.05, side * (BELT_Y - 0.32), z + 0.02), M['paint'], P['hull'], rot, verts=10))
    return out


def bogie(bx, side, M, lod):
    y = side * BELT_Y
    out = []
    for dx in (-0.4, 0.4):
        out += wheel(f'rw{bx}{side}{dx}', bx + dx, AXLE_Z, WHEEL_R, 0.2, side, M, spokes=lod == 0, verts=12 if lod == 0 else 8)
    # Volute spring housing, arms and skid (unsprung; does not turn).
    out.append(K.box(f'bog{bx}{side}', (0.62, 0.2, 0.42), (bx, y - side * 0.2, AXLE_Z + 0.24), M['paint'], P['gear'], bevel=0.03))
    if lod == 0:
        out.append(K.cyl(f'volute{bx}{side}', 0.09, 0.3, (bx, y - side * 0.2, AXLE_Z + 0.25), M['steel'], P['gear'], verts=6))
    out.append(K.box(f'rbr{bx}{side}', (0.12, 0.1, 0.5), (bx - 0.1, y - side * 0.2, ROLLER_Z - 0.18), M['paint'], P['gear']))
    out += [K.cyl(f'rr{bx}{side}', ROLLER_R, 0.2, (bx - 0.1, y, ROLLER_Z), M['rubber'], P['wheel'], (math.pi / 2, 0, 0), verts=8, axle=(bx - 0.1, ROLLER_Z, ROLLER_R))]
    return out


def belt_points(dense):
    pts = []
    n = 24 if dense else 10

    def ring(cx, cz, r):
        for k in range(n):
            a = k * 2 * math.pi / n
            pts.append((cx + math.cos(a) * r, cz + math.sin(a) * r))
    ring(SPROCKET[0], SPROCKET[1], SPROCKET[2] + 0.01)
    ring(IDLER[0], IDLER[1], IDLER[2])
    for bx in (BOGIES[0], BOGIES[-1]):
        for dx in (-0.4, 0.4):
            ring(bx + dx, AXLE_Z, WHEEL_R)
    for bx in BOGIES:
        ring(bx - 0.1, ROLLER_Z, ROLLER_R)
    hull = K.convex_hull_2d(pts)
    loop = K.subdivide_loop(hull, 0.35 if dense else 1.2)
    return sag(loop) if dense else loop


def sag(loop):
    """The top run hangs between the return rollers (and droops toward the idler)."""
    rollers = sorted([bx - 0.1 for bx in BOGIES] + [IDLER[0] + 0.2])
    top = ROLLER_Z + ROLLER_R + 0.001
    out = []
    for x, z in loop:
        if z > top - 0.02 and IDLER[0] + 0.15 < x < SPROCKET[0] - 0.2:
            left = max([r for r in rollers if r <= x], default=rollers[0])
            right = min([r for r in rollers if r > x], default=SPROCKET[0])
            span = max(0.2, right - left)
            u = (x - left) / span
            z -= 0.055 * span / 1.9 * math.sin(math.pi * max(0.0, min(1.0, u)))
        out.append((x, z))
    return out


def belts(M, lod, sides=(1, -1)):
    track_mat = M.get('track') or K.paint_material('trackmat', (0.05, 0.05, 0.05))
    pts = belt_points(lod == 0)
    return [K.loop_strip(f'belt{s}', pts, BELT_W, BELT_T, track_mat, P['track'], s * BELT_Y, LINK) for s in sides]


def running_gear(M, lod, wreck=False):
    out = []
    for side in (1, -1):
        out += sprocket(side, M, lod)
        idx, idz, idr = IDLER
        out += wheel(f'idler{side}', idx, idz, idr, 0.2, side, M, spokes=lod == 0)
        for bx in BOGIES:
            if wreck and side == 1 and bx == BOGIES[-1]:
                continue  # the front left bogie was blown off with the track
            out += bogie(bx, side, M, lod)
    return out


# ---------------------------------------------------------------- hull

def hull(M, lod):
    out = []
    # Lower hull tub between the tracks.
    out.append(K.box('tub', (5.2, 1.56, 0.95), (-0.1, 0, 0.78), M['paint'], P['hull'], bevel=0.03))
    # Upper hull: sloped glacis, flat deck, slightly sloped rear plate; wide over the tracks.
    prof = [(-2.78, 1.02), (2.18, 1.02), (2.18, 1.22), (1.12, 2.12), (-2.62, 2.12), (-2.8, 1.55)]
    out.append(K.prism('upper', prof, 2.56, 0, M['paint'], P['hull'], bevel=0.035, segs=2))
    # Three-piece rounded transmission nose.
    out.append(K.cyl('nose', 0.43, 1.86, (2.08, 0, 0.98), M['cast'], P['hull'], (math.pi / 2, 0, 0), verts=16 if lod == 0 else 8, bevel=0.02))
    out.append(K.box('nosebolts', (0.06, 1.9, 0.06), (2.32, 0, 1.28), M['paint'], P['hull']))
    # Faction patches on the hull sides (tint mask) and a sand-shield rail.
    for s in (1, -1):
        # Large faction panels on both hull sides and the glacis corners: they read at mid zoom.
        out.append(K.box(f'sideband{s}', (2.1, 0.02, 0.62), (-1.35, s * 1.285, 1.6), M['band'], P['hull'], tint=1.0))
        out.append(K.box(f'glacisband{s}', (0.5, 0.42, 0.02), (1.62, s * 0.8, 1.69), M['band'], P['hull'], rot=(0, -0.69, 0), tint=1.0))
        out.append(K.box(f'applique{s}', (0.9, 0.04, 0.5), (0.55, s * 1.29, 1.6), M['paint'], P['hull'], bevel=0.015))
        out.append(K.box(f'fenderF{s}', (0.55, 0.5, 0.03), (2.1, s * BELT_Y, 1.13), M['paint'], P['hull'], rot=(0, 0.35, 0)))
        out.append(K.box(f'fenderR{s}', (0.45, 0.5, 0.03), (-2.7, s * BELT_Y, 1.1), M['paint'], P['hull']))
    # Drivers' hoods, hatches, periscopes, bow MG, headlights, lifting eyes, spare links.
    for s, name in ((1, 'drv'), (-1, 'codrv')):
        out.append(K.box(f'{name}hood', (0.5, 0.56, 0.3), (1.12, s * 0.55, 2.08), M['paint'], P['hull'], bevel=0.04, taper=(0.8, 0.9)))
        out.append(K.cyl(f'{name}hatch', 0.27, 0.05, (0.45, s * 0.55, 2.15), M['cast'], P['hull'], verts=12, bevel=0.01))
        out.append(K.box(f'{name}scope', (0.12, 0.2, 0.08), (0.62, s * 0.55, 2.2), M['dark'], P['hull']))
        out.append(K.cyl(f'{name}light', 0.07, 0.12, (1.92, s * 0.98, 1.42), M['steel'], P['hull'], (0, math.pi / 2 - 0.9, 0), verts=8))
        out.append(K.box(f'{name}guard', (0.04, 0.24, 0.2), (2.02, s * 0.98, 1.44), M['steel'], P['hull']))
        out.append(K.box(f'{name}eye', (0.12, 0.04, 0.12), (1.0, s * 1.2, 2.18), M['steel'], P['hull']))
        out.append(K.box(f'{name}tow', (0.14, 0.08, 0.16), (2.55, s * 0.6, 0.72), M['steel'], P['hull']))
    out.append(K.sphere('bowball', 0.15, (1.62, -0.42, 1.68), M['paint'], P['hull'], segs=8, rings=5))
    out.append(K.cyl('bowmg', 0.025, 0.4, (1.85, -0.42, 1.62), M['steel'], P['hull'], (0, math.pi / 2 - 0.4, 0), verts=6))
    if lod == 0:
        for i in range(5):
            out.append(K.box(f'spare{i}', (0.15, 0.4, 0.045), (1.76 - i * 0.135, 0.42, 1.38 + i * 0.112), M['steel'], P['hull'], rot=(0, -0.69, 0)))
    # Engine deck: grilles, doors, fuel caps, tools.
    out.append(K.box('grille', (1.1, 1.6, 0.04), (-2.0, 0, 2.13), M['dark'], P['hull']))
    for i in range(7 if lod == 0 else 0):
        out.append(K.box(f'slat{i}', (0.05, 1.56, 0.05), (-2.48 + i * 0.16, 0, 2.15), M['paint'], P['hull']))
    for s in (1, -1):
        out.append(K.box(f'door{s}', (0.9, 0.7, 0.04), (-1.05, s * 0.4, 2.14), M['paint'], P['hull'], bevel=0.01))
        out.append(K.cyl(f'fuel{s}', 0.07, 0.05, (-0.55, s * 1.0, 2.15), M['steel'], P['hull'], verts=8))
    if lod == 0:
        out.append(K.box('shovelh', (1.1, 0.05, 0.04), (-1.4, 1.12, 2.16), M['wood'], P['hull']))
        out.append(K.box('shovelb', (0.25, 0.18, 0.02), (-0.75, 1.12, 2.16), M['steel'], P['hull']))
        out.append(K.box('axeh', (0.8, 0.045, 0.04), (-1.5, -1.12, 2.16), M['wood'], P['hull']))
        out.append(K.box('axeb', (0.08, 0.16, 0.03), (-1.1, -1.12, 2.16), M['steel'], P['hull']))
        out.append(K.box('bar', (1.5, 0.04, 0.04), (-1.0, 1.2, 2.06), M['steel'], P['hull']))
    if lod == 0:
        # Field stowage: jerry cans on the rear plate, an ammunition crate and a bedroll on the deck,
        # spare links hung on the hull side.
        for s in (1, -1):
            out.append(K.box(f'jerry{s}', (0.16, 0.34, 0.46), (-3.0, s * 0.86, 1.72), M['paint'], P['hull'], bevel=0.02))
        out.append(K.box('crate', (0.5, 0.36, 0.26), (-1.55, -0.72, 2.27), M['wood'], P['hull'], bevel=0.01))
        out.append(K.box('crate2', (0.42, 0.3, 0.22), (-1.6, -0.3, 2.25), M['wood'], P['hull'], rot=(0, 0, 0.12), bevel=0.01))
        out += tarp(M)
        out.append(K.cyl('rope', 0.16, 0.06, (-0.55, 0.62, 2.18), M['canvas'], P['hull'], verts=10, r2=0.12))
        for s in (1, -1):
            out.append(K.cyl(f'exhaust{s}', 0.07, 0.25, (-2.95, s * 0.35, 1.05), M['steel'], P['hull'], (0, math.pi / 2, 0), verts=8))
            out.append(K.box(f'mudflap{s}', (0.04, 0.46, 0.3), (-2.92, s * BELT_Y, 0.92), M['rubber'], P['hull']))
        out.append(K.cyl('bedroll', 0.1, 0.75, (-0.15, 1.02, 2.22), M['canvas'], P['hull'], (0, math.pi / 2, 0), verts=8))
        for i in range(3):
            out.append(K.box(f'sidelink{i}', (0.15, 0.04, 0.38), (-1.9 + i * 0.17, 1.3, 1.6), M['steel'], P['hull']))
    # Rear: exhaust deflector, stowage box and a tarp roll.
    out.append(K.box('deflector', (0.12, 2.0, 0.6), (-2.92, 0, 1.25), M['paint'], P['hull'], rot=(0, -0.35, 0), bevel=0.02))
    out.append(K.box('rearbox', (0.4, 0.8, 0.35), (-2.92, 0.55, 1.85), M['paint'], P['hull'], bevel=0.03))
    out.append(K.cyl('tarp', 0.16, 1.2, (-2.5, -0.15, 2.28), M['canvas'], P['hull'], (math.pi / 2, 0, 0), verts=10, bevel=0.02))
    return out


def tarp(M):
    """A canvas tarp roughly folded over the engine deck: a box whose top sags and ripples."""
    o = K.box('tarpsheet', (0.9, 1.5, 0.18), (-2.35, 0.1, 2.24), M['canvas'], P['hull'], bevel=0.05, segs=2)
    me = o.data
    for v in me.vertices:
        x, y, z = v.co
        if z > 2.2:
            v.co.z = z + 0.05 * math.sin(y * 7.3 + x * 3.1) - 0.04 * math.cos(x * 9.0)
    me.update()
    strap = [K.box(f'tarpstrap{i}', (0.05, 1.56, 0.2), (-2.6 + i * 0.5, 0.1, 2.25), M['wood'], P['hull']) for i in range(2)]
    return [o] + strap


# ---------------------------------------------------------------- turret and gun

def turret(M, lod):
    px, pz = TURRET_PIVOT
    out = []
    segs = 20 if lod == 0 else 12
    out.append(K.cyl('ring', 0.98, 0.12, (px, 0, pz + 0.04), M['paint'], P['turret'], verts=segs))
    out.append(K.sphere('cast', 1.0, (px - 0.08, 0, pz + 0.02), M['cast'], P['turret'], scale=(1.12, 0.98, 0.72), segs=segs, rings=10, cut_below=0.0))
    # Faction band around the turret (tint mask): follows the cast shell at mid height.
    zb = 0.26
    rb = math.sqrt(max(0.0, 1 - (zb / 0.72) ** 2))
    band = K.cyl('band', rb + 0.012, 0.26, (px - 0.08, 0, pz + 0.02 + zb), M['band'], P['turret'], verts=segs, cap=False, tint=1.0)
    band.data.transform(Matrix.Translation((px - 0.08, 0, 0)) @ Matrix.Diagonal((1.12, 0.98, 1, 1)) @ Matrix.Translation((-(px - 0.08), 0, 0)))
    out.append(band)
    # Commander's cupola with hatch and vision blocks, loader's hatch, vent, pistol port.
    cx, cy = -0.35, -0.42
    out.append(K.cyl('cupola', 0.33, 0.2, (cx, cy, pz + 0.78), M['paint'], P['turret'], verts=14, bevel=0.02))
    out.append(K.cyl('cuphatch', 0.3, 0.05, (cx, cy, pz + 0.9), M['paint'], P['turret'], verts=14))
    if lod == 0:
        for k in range(6):
            a = k * math.pi / 3
            out.append(K.box(f'vb{k}', (0.1, 0.12, 0.08), (cx + math.cos(a) * 0.33, cy + math.sin(a) * 0.33, pz + 0.8), M['dark'], P['turret'], rot=(0, 0, a)))
    out.append(K.cyl('loadhatch', 0.24, 0.05, (-0.3, 0.42, pz + 0.72), M['paint'], P['turret'], verts=12))
    out.append(K.sphere('vent', 0.12, (0.25, 0.3, pz + 0.7), M['paint'], P['turret'], segs=8, rings=4, cut_below=0.0))
    # Pintle MG and antenna.
    out.append(K.box('pintle', (0.05, 0.05, 0.4), (-0.75, 0.42, pz + 0.92), M['steel'], P['turret']))
    out.append(K.box('mg50', (0.5, 0.07, 0.1), (-0.6, 0.42, pz + 1.12), M['steel'], P['turret']))
    out.append(K.cyl('mg50b', 0.022, 0.75, (-0.1, 0.42, pz + 1.12), M['steel'], P['turret'], (0, math.pi / 2, 0), verts=6))
    out.append(K.cyl('antenna', 0.012, 1.2, (-0.95, -0.55, pz + 1.2), M['steel'], P['turret'], verts=4))
    # Bustle stowage.
    out.append(K.box('bustle', (0.32, 1.0, 0.32), (-1.25, 0, pz + 0.38), M['canvas'], P['turret'], bevel=0.06, segs=2))
    if lod == 0:
        # Spare links and a helmet hung on the turret sides, a bedroll on the bustle.
        for i in range(3):
            out.append(K.box(f'tlink{i}', (0.15, 0.04, 0.36), (-0.55 + i * 0.17, 0.98, pz + 0.3), M['steel'], P['turret'], rot=(0.25, 0, 0)))
        out.append(K.cyl('tbedroll', 0.09, 0.9, (-1.25, 0, pz + 0.62), M['canvas'], P['turret'], (math.pi / 2, 0, 0), verts=8))
    return out


def gun(M, lod):
    gx, gz = GUN_PIVOT
    out = []
    out.append(K.box('mantlet', (0.3, 1.0, 0.56), (gx + 0.12, 0, gz), M['cast'], P['gun'], bevel=0.07, segs=2))
    out.append(K.cyl('mantcheek', 0.22, 0.5, (gx + 0.3, 0, gz), M['paint'], P['gun'], (0, math.pi / 2, 0), verts=12, bevel=0.02))
    out.append(K.cyl('barrel', 0.085, 2.75, (gx + 0.3 + 1.375, 0, gz), M['steel'], P['gun'], (0, math.pi / 2, 0), r2=0.072, verts=12 if lod == 0 else 8))
    out.append(K.cyl('muzzle', 0.095, 0.16, (gx + 2.97, 0, gz), M['steel'], P['gun'], (0, math.pi / 2, 0), verts=12 if lod == 0 else 8))
    out.append(K.cyl('bore', 0.05, 0.02, (gx + 3.05, 0, gz), M['dark'], P['gun'], (0, math.pi / 2, 0), verts=8))
    out.append(K.cyl('coax', 0.025, 0.35, (gx + 0.42, 0.25, gz - 0.05), M['steel'], P['gun'], (0, math.pi / 2, 0), verts=6))
    return out


# ---------------------------------------------------------------- wreck

def wreck_pose(turret_objs, gun_objs, belt_objs):
    """Turret blown off its ring: lifted, slewed, tilted, shoved left; gun drooping."""
    px, pz = TURRET_PIVOT
    gx, gz = GUN_PIVOT
    droop = Matrix.Translation((gx, 0, gz)) @ Euler((0, 0.16, 0)).to_matrix().to_4x4() @ Matrix.Translation((-gx, 0, -gz))
    K.transform_objs(gun_objs, droop)
    toss = (Matrix.Translation((px - 0.35, 0.45, pz + 0.12)) @ Euler((0.2, 0.08, 0.62)).to_matrix().to_4x4()
            @ Matrix.Translation((-px, 0, -pz)))
    K.transform_objs(turret_objs + gun_objs, toss)
    throw_belt(belt_objs)


def throw_belt(belt_objs):
    """The left track, run off the wheels: flattened and lying beside the hull."""
    m = Matrix.Translation((-0.9, 0.85, 0.02)) @ Euler((0, 0, 0.12)).to_matrix().to_4x4() @ Matrix.Diagonal((0.9, 1, 0.12, 1))
    K.transform_objs(belt_objs, m)


# ---------------------------------------------------------------- normal-map detail

def _bolts(M, pts, r=0.022, part=0):
    return [K.sphere(f'bolt{i}', r, p, M['steel'], part, segs=6, rings=3) for i, p in enumerate(pts)]


def _weld(M, a, b, r=0.022):
    a, b = Vector(a), Vector(b)
    d = b - a
    o = K.cyl('weld', r, d.length, tuple((a + b) / 2), M['paint'], 0, verts=6)
    rot = d.normalized().to_track_quat('Z', 'Y').to_matrix().to_4x4()
    c = (a + b) / 2
    o.data.transform(Matrix.Translation(c) @ rot @ Matrix.Translation(-c))
    return o


def detail_objects(M, wreck):
    """High-frequency geometry baked into the normal map only: weld beads along the hull seams,
    bolt rows on the nose flange, hatches, fenders and final drives, deck panel joints."""
    out = []
    for s in (1, -1):
        y = s * 1.28
        out.append(_weld(M, (-2.62, y, 2.12), (1.12, y, 2.12)))
        out.append(_weld(M, (1.12, y, 2.12), (2.18, y, 1.22)))
        out.append(_weld(M, (-2.78, y, 1.02), (2.18, y, 1.02)))
        out.append(_weld(M, (-2.62, y, 2.12), (-2.8, y, 1.55)))
        out += _bolts(M, [(2.0 - 0.13 * i, s * 1.06, 1.15) for i in range(4)])
        out += _bolts(M, [(SPROCKET[0] - 0.05 + 0.14 * math.cos(a), s * (BELT_Y - 0.48), SPROCKET[1] + 0.14 * math.sin(a)) for a in [k * math.pi / 4 for k in range(8)]], 0.018)
        for hx in (0.45,):
            out += _bolts(M, [(hx + 0.3 * math.cos(a), s * 0.55 + 0.3 * math.sin(a), 2.17) for a in [k * math.pi / 5 for k in range(10)]], 0.016)
    out.append(_weld(M, (1.12, -1.28, 2.12), (1.12, 1.28, 2.12)))
    out.append(_weld(M, (2.18, -1.28, 1.22), (2.18, 1.28, 1.22)))
    out += _bolts(M, [(2.33, -0.9 + 0.12 * i, 1.3) for i in range(16)])
    for x in (-1.5, -0.6):
        out.append(K.box('deckjoint', (0.02, 2.4, 0.02), (x, 0, 2.125), M['paint'], 0))
    if not wreck:
        px, pz = TURRET_PIVOT
        for k in range(24):
            a = k * 2 * math.pi / 24
            out.append(K.sphere('ringbolt', 0.02, (px + 0.99 * math.cos(a), 0.99 * math.sin(a), pz + 0.1), M['steel'], 1, segs=6, rings=3))
    return out


# ---------------------------------------------------------------- build

def build(lod, M, wreck=False):
    objs = running_gear(M, lod, wreck) + hull(M, lod)
    t = turret(M, lod)
    g = gun(M, lod)
    bl = belts(M, lod, sides=(-1,) if wreck else (1, -1))
    if wreck:
        thrown = belts(M, lod, sides=(1,))
        wreck_pose(t, g, thrown)
        bl += thrown
    return objs + t + g, bl


def make_track_texture(path, w=256, h=128):
    """One steel track link per tile: grouser bar, end connectors, dark gaps, mud."""
    u = np.linspace(0, 1, w)[None, :]
    v = np.linspace(0, 1, h)[:, None]
    rng = np.random.default_rng(7)
    noise = rng.random((h, w)) * 0.03
    base = np.full((h, w), 0.075) + noise
    plate = (v > 0.08) & (v < 0.92)
    base = np.where(plate, base + 0.03, 0.018)
    grouser = np.exp(-((v - 0.5) / 0.07) ** 2)
    base = base + grouser * 0.09 - np.exp(-((v - 0.6) / 0.05) ** 2) * 0.04
    ends = (u < 0.12) | (u > 0.88)
    base = np.where(ends & plate, base * 0.75 + 0.02, base)
    bolt = (np.abs(v - 0.5) < 0.12) & ((np.abs(u - 0.06) < 0.03) | (np.abs(u - 0.94) < 0.03))
    base = np.where(bolt, 0.16, base)
    mud = np.clip(rng.random((h, w)) * 0.6 + np.abs(u - 0.5) * 0.5, 0, 1) * 0.45
    rgb = np.stack([base + mud * 0.07, base + mud * 0.055, base + mud * 0.035], axis=2)
    K.save_image(np.clip(rgb, 0, 1), path)


def lod_belts(M, lod, wreck):
    if not wreck:
        return belts(M, lod)
    thrown = belts(M, lod, sides=(1,))
    throw_belt(thrown)
    return belts(M, lod, sides=(-1,)) + thrown


def save_linear(rgb, path):
    """Linear 0..1 RGB as an 8-bit PNG without colour conversion (normal and ORM maps)."""
    h, w, _ = rgb.shape
    img = bpy.data.images.new(os.path.basename(path), w, h, alpha=False)
    img.colorspace_settings.name = 'Non-Color'
    img.pixels.foreach_set(np.concatenate([np.clip(rgb, 0, 1), np.ones((h, w, 1), np.float32)], axis=2).astype(np.float32).ravel())
    sc = bpy.context.scene
    sc.render.image_settings.file_format = 'PNG'
    sc.render.image_settings.color_mode = 'RGB'
    sc.render.image_settings.color_management = 'OVERRIDE'
    sc.render.image_settings.view_settings.view_transform = 'Standard'
    sc.display_settings.display_device = 'sRGB'
    img.filepath_raw = path
    img.file_format = 'PNG'
    img.save()
    K.log('wrote', path, f'{os.path.getsize(path) / 1024:.0f} KB')


def bake_normals(body, details):
    """Tangent-space normals of (a copy of the low mesh + the detail pass, with the materials'
    bump) onto the low mesh."""
    high = K.duplicate(body, 'high')
    high = K.join([high] + details, 'high')
    img = bpy.data.images.new('normal', TEX, TEX, alpha=False, float_buffer=True)
    img.colorspace_settings.name = 'Non-Color'
    for slot in body.material_slots:
        nt = slot.material.node_tree
        node = next((n for n in nt.nodes if n.name == 'bake_target'), None) or nt.nodes.new('ShaderNodeTexImage')
        node.name = 'bake_target'
        node.image = img
        nt.nodes.active = node
    for o in bpy.context.scene.objects:
        o.select_set(o in (body, high))
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.bake(type='NORMAL', normal_space='TANGENT', use_selected_to_active=True, cage_extrusion=0.03, max_ray_distance=0.08)
    px = np.array(img.pixels[:], dtype=np.float32).reshape(TEX, TEX, 4)
    bpy.data.objects.remove(high)
    return px[..., :3]


def bake_and_lods(body_objs, name, ratios, wreck, M):
    body = K.join(body_objs, f'{name}_body')
    K.unwrap(body)
    bpy.ops.mesh.primitive_plane_add(size=14, location=(0, 0, -0.01))
    ground = bpy.context.active_object
    rgb = K.bake_albedo_ao(body, TEX)
    bpy.data.objects.remove(ground)
    rough = K._bake(body, 'ROUGHNESS', TEX)[..., :1]
    nrm = bake_normals(body, detail_objects(M, wreck))
    # Blender rows run bottom-up: flip to image order once for all three maps.
    K.save_image(rgb, os.path.join(OUT, f'{name}.webp'))
    save_linear(nrm, os.path.join(OUT, f'{name}_n.png'))
    metal = np.full_like(rough, 0.15 if not wreck else 0.02)
    save_linear(np.concatenate([np.ones_like(rough), rough, metal], axis=2), os.path.join(OUT, f'{name}_orm.png'))
    lods = [K.decimate(body, r, f'{name}_b{i}') for i, r in enumerate(ratios)]
    return body, lods


def main():
    K.reset_scene()
    make_track_texture(os.path.join(OUT, 'track.png'))
    out = {}
    for wreck in (False, True):
        K.reset_scene()
        M = mats(wreck)
        name = 'medium_tank_wreck' if wreck else 'medium_tank'
        body0, belts0 = build(0, M, wreck)
        body, lods = bake_and_lods(body0, name, (1.0, 0.3, 0.08) if wreck else (1.0, 0.3, 0.06), wreck, M)
        for b in belts0:
            bpy.data.objects.remove(b)
        bpy.data.objects.remove(body)
        meshes = []
        for i, lb in enumerate(lods):
            m = K.join([lb] + lod_belts(M, 0 if i == 0 else 2, wreck), f'lod{i}')
            if not wreck:
                # Stage 5: armour skirts, turret plates and the gun extension, shown by upgrade bits.
                m = V.add_upgrades(m, V.upgrade_parts(M, *UPGRADES, lod=i), V.side_uv(m, 1.28))
            meshes.append(m)
        K.export_glb(meshes, os.path.join(OUT, f'{name}.glb'))
        out[name] = [K.tri_count(m) for m in meshes]
    K.log('triangles', out)
    desc = {
        'kind': 'tank', 'id': 'medium_tank', 'units': ['medium_tank'],
        'glb': 'medium_tank.glb', 'albedo': 'medium_tank.webp', 'normal': 'medium_tank_n.png', 'orm': 'medium_tank_orm.png', 'track': 'track.png',
        'lods': ['lod0', 'lod1', 'lod2'], 'lodPpm': LOD_PPM,
        'rig': {'turretPivot': list(TURRET_PIVOT), 'gunPivot': list(GUN_PIVOT), 'link': LINK, 'trackDir': TRACK_DIR, 'bobY': BOB_Y, 'upgrades': True},
        'wreck': {'glb': 'medium_tank_wreck.glb', 'albedo': 'medium_tank_wreck.webp', 'normal': 'medium_tank_wreck_n.png',
                  'orm': 'medium_tank_wreck_orm.png', 'lods': ['lod0', 'lod1', 'lod2']},
        'triangles': out,
    }
    with open(os.path.join(OUT, 'medium_tank.json'), 'w', encoding='utf8') as f:
        json.dump(desc, f, indent=1)
    K.log('wrote medium_tank.json')


main()
