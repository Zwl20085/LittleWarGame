"""
Trains (5.0 trains and fortifications, stage 1): a generic period goods train drawn by the rail
renderer (src/render/trains/). Run headless from the repo root:

    blender -b -P assets-src/trains/make_trains.py -- <repo root>

One consist, one atlas: a 2-6-0 tender locomotive (spoked drivers with counterweights, outside
cylinders, slide bars, crosshead, main and coupling rods quartered left / right, boiler with
smokebox, chimney, dome, sand box and safety valves, cab, running boards), its six-wheeled
tender with coal, a covered goods van (planked body, diagonal bracing, sliding door, arched
roof) and a flat wagon with stakes and a tarpaulined load (the load is a part the game shows
when the train carries troops). Three levels each, and wrecks: the engine rolled on its side with
the tender slewed, the van burnt down to its frame, the flat wagon slewed off one axle.

Writes under public/assets/trains/: consist.glb (meshes <car><level>, <car>w<level>),
consist.webp (albedo x AO), consist_n.png, consist_orm.png, consist.json, manifest.json.
"""
import json
import math
import os
import sys

import bpy
from mathutils import Matrix

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import trainkit as T  # noqa: E402
from trainkit import K, V  # noqa: E402

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'units'))
import tankpaint as TP  # noqa: E402

ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
REPO = next((a for a in ARGS if os.path.isdir(a)), None) or os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(REPO, 'public', 'assets', 'trains')
TEX = int(os.environ.get('TRAIN_TEX', 1024))
os.makedirs(OUT, exist_ok=True)

HP = math.pi / 2
AXLE_Z = 0.75          # driver axle height (driver radius: wheels sit on the rail top, z = 0)
DRIVER_R = 0.75
DRIVERS_X = (1.7, 0.0, -1.7)
CRANK_R = 0.3
ROD_L = 2.35           # main rod, crank pin to crosshead
ROD_Y = 0.9            # coupling rod plane |y|; main rod and crosshead at ROD_Y + 0.1
PHASE = {1: HP, -1: 0.0}   # left side leads by a quarter turn (quartered cranks)
GAUGE_Y = 0.72         # wheel centre plane |y| (rail centres 1.44 apart)
LOD_RATIOS = (1.0, 0.34, 0.1)
LOD_PPM = [6.0, 2.2]
# Car lengths over buffers (m) and the spacing the game strings them at.
CARS = {'loco': 11.5, 'tender': 7.0, 'van': 8.9, 'flat': 8.9}


def paints():
    M = dict(V.mats(False, base=(0.035, 0.04, 0.035), tag='_loco'))
    # Engine and tender: dark green-black paint, sooty, light dust only on the upper faces.
    M['paint'] = TP.vehicle_paint('loco_paint', (0.03, 0.04, 0.032), rough=0.45, mud=0.55, dust=0.3, wear=0.45, streaks=0.7)
    M['black'] = TP.vehicle_paint('black', (0.022, 0.022, 0.021), rough=0.55, mud=0.6, dust=0.25, wear=0.5, streaks=0.4)
    M['steel'] = TP.vehicle_paint('rods', (0.09, 0.09, 0.088), rough=0.35, mud=0.3, dust=0.2, wear=1.0, streaks=0.0)
    M['red'] = TP.vehicle_paint('bufferbeam', (0.32, 0.05, 0.03), rough=0.6, mud=0.6, dust=0.3, wear=0.8)
    M['oxide'] = TP.vehicle_paint('oxide', (0.2, 0.085, 0.05), rough=0.75, mud=0.7, dust=0.5, wear=0.5)
    M['roof'] = TP.vehicle_paint('roof', (0.1, 0.1, 0.095), rough=0.85, mud=0.0, dust=0.6, wear=0.2, streaks=1.2)
    M['coal'] = TP.flat_paint('coal', (0.014, 0.014, 0.015), rough=0.85)
    M['brass'] = TP.flat_paint('brass', (0.35, 0.25, 0.08), rough=0.35)
    M['tarp'] = TP.vehicle_paint('tarp', (0.16, 0.15, 0.09), rough=0.92, mud=0.3, dust=0.6, wear=0.0, streaks=0.8)
    return M


# ---------------------------------------------------------------- locomotive

def loco_running_gear(M, lod):
    out = []
    for side in (1, -1):
        y = side * GAUGE_Y
        ph = PHASE[side]
        for i, x in enumerate(DRIVERS_X):
            out += T.rail_wheel(f'drv{side}{i}', x, AXLE_Z, DRIVER_R, y, side, M, spokes=10, verts=18,
                                counter=ph + math.pi, crank=(ph, CRANK_R), mat='black')
        out += T.rail_wheel(f'pony{side}', 4.6, 0.45, 0.45, y, side, M, spokes=0, verts=12, mat='black', lite=True)
        # Coupling rod: one bar through the three crank pins, bosses at each pin.
        pz = AXLE_Z + math.sin(ph) * CRANK_R
        px = math.cos(ph) * CRANK_R
        ry = side * ROD_Y
        rod = [K.box(f'crod{side}', (DRIVERS_X[0] - DRIVERS_X[-1] + 0.2, 0.05, 0.11), (px, ry, pz), M['steel'], T.PART_ROD, bevel=0.01)]
        for i, x in enumerate(DRIVERS_X):
            rod.append(K.cyl(f'crb{side}{i}', 0.1, 0.07, (x + px, ry, pz), M['steel'], T.PART_ROD, (HP, 0, 0), verts=10))
        out += T.rod_attrs(rod, T.PART_ROD, DRIVERS_X[1], AXLE_Z, ph)
        # Main rod from the middle driver's crank pin forward to the crosshead.
        mx = DRIVERS_X[1] + px
        dz = pz - AXLE_Z
        xc = mx + math.sqrt(ROD_L ** 2 - dz ** 2)
        my = side * (ROD_Y + 0.1)
        ang = math.atan2(AXLE_Z - pz, xc - mx)
        main = [K.box(f'mrod{side}', (ROD_L, 0.05, 0.13), ((mx + xc) / 2, my, (pz + AXLE_Z) / 2), M['steel'], T.PART_MAINROD, rot=(0, -ang, 0), bevel=0.01)]
        main.append(K.cyl(f'mrb{side}', 0.12, 0.07, (mx, my, pz), M['steel'], T.PART_MAINROD, (HP, 0, 0), verts=10))
        out += T.rod_attrs(main, T.PART_MAINROD, DRIVERS_X[1], AXLE_Z, ph)
        # Crosshead block and piston rod into the cylinder (slide along x).
        xh = [K.box(f'xh{side}', (0.3, 0.12, 0.2), (xc + 0.05, my, AXLE_Z), M['steel'], T.PART_CROSSHEAD, bevel=0.01)]
        xh.append(K.cyl(f'prod{side}', 0.035, 0.9, (xc + 0.6, my, AXLE_Z), M['steel'], T.PART_CROSSHEAD, (0, HP, 0), verts=8))
        out += T.rod_attrs(xh, T.PART_CROSSHEAD, DRIVERS_X[1], AXLE_Z, ph)
        # Slide bars (above and below the crosshead), cylinder with covers and valve chest.
        for dzb in (0.14, -0.14):
            out.append(K.box(f'slb{side}{dzb}', (1.25, 0.06, 0.05), (2.55, my, AXLE_Z + dzb), M['steel'], 0))
        out.append(K.cyl(f'cyl{side}', 0.32, 0.95, (3.6, my, AXLE_Z), M['black'], 0, (0, HP, 0), verts=14, cap=False))
        for cx in (3.12, 4.08):
            out.append(K.cyl(f'cylc{side}{cx}', 0.34, 0.06, (cx, my, AXLE_Z), M['steel'], 0, (0, HP, 0), verts=14))
        out.append(K.box(f'valve{side}', (0.8, 0.36, 0.34), (3.6, side * (ROD_Y - 0.02), AXLE_Z + 0.48), M['black'], 0, bevel=0.03))
        out.append(K.box(f'motb{side}', (0.12, 0.5, 0.7), (1.95, side * (ROD_Y - 0.2), AXLE_Z + 0.3), M['black'], 0))
        # Brake hangers and shoes in front of each driver.
        for i, x in enumerate(DRIVERS_X):
            out.append(K.box(f'shoe{side}{i}', (0.1, 0.1, 0.5), (x + DRIVER_R + 0.06, y, AXLE_Z), M['steel'], 0, rot=(0, 0.15, 0)))
        # Sand pipes down to the rail ahead of the drivers.
        out.append(K.cyl(f'sand{side}', 0.02, 1.0, (DRIVERS_X[0] + 0.9, y, 0.7), M['steel'], 0, (0, 0.2, 0), verts=5))
    return out


def loco_body(M, lod):
    out = []
    # Frames, buffer beams, running boards with valances, steps.
    for s in (1, -1):
        out.append(K.box(f'frame{s}', (9.4, 0.06, 0.95), (0.55, s * 0.55, 1.0), M['black'], 0))
        out.append(K.box(f'valance{s}', (7.3, 0.04, 0.2), (1.7, s * 1.35, 1.42), M['black'], 0))
        out.append(K.box(f'step{s}', (0.35, 0.3, 0.04), (5.15, s * 1.2, 0.55), M['steel'], 0))
        out.append(K.box(f'stepc{s}', (0.35, 0.25, 0.04), (-4.15, s * 1.2, 0.6), M['steel'], 0))
    out.append(K.box('runboard', (7.3, 2.7, 0.05), (1.7, 0, 1.53), M['black'], 0))
    out.append(K.box('beamf', (0.25, 2.75, 0.5), (5.38, 0, 1.05), M['red'], 0, bevel=0.02))
    out.append(K.box('beamr', (0.2, 2.6, 0.45), (-4.6, 0, 1.0), M['black'], 0))
    out += T.buffers(5.5, 1.05, M, front=True)
    # Boiler barrel with bands, smokebox and door, saddle.
    out.append(K.cyl('boiler', 0.78, 5.4, (0.9, 0, 2.35), M['paint'], 0, (0, HP, 0), verts=20, cap=False))
    out.append(K.cyl('smokebox', 0.84, 1.3, (4.25, 0, 2.35), M['black'], 0, (0, HP, 0), verts=20))
    out.append(K.cyl('sbdoor', 0.7, 0.08, (4.93, 0, 2.35), M['black'], 0, (0, HP, 0), verts=20, r2=0.62))
    out.append(K.box('sbhandle', (0.06, 0.4, 0.06), (5.0, 0, 2.35), M['steel'], 0))
    for hz in (2.0, 2.7):
        out.append(K.box(f'hinge{hz}', (0.04, 0.9, 0.06), (4.98, -0.2, hz), M['steel'], 0))
    out.append(K.box('saddle', (1.0, 1.1, 0.7), (4.2, 0, 1.75), M['black'], 0))
    # Chimney, dome, sand box, safety valves, whistle.
    out.append(K.cyl('chimbase', 0.42, 0.2, (4.25, 0, 3.15), M['black'], 0, verts=12, r2=0.3, cap=False))
    out.append(K.cyl('chimney', 0.26, 0.75, (4.25, 0, 3.6), M['black'], 0, verts=12, r2=0.24, cap=False))
    out.append(K.cyl('chimlip', 0.31, 0.1, (4.25, 0, 3.98), M['black'], 0, verts=12))
    out.append(K.cyl('dome', 0.42, 0.55, (1.2, 0, 3.05), M['paint'], 0, verts=12, r2=0.36, cap=False))
    out.append(K.sphere('domecap', 0.36, (1.2, 0, 3.32), M['paint'], 0, scale=(1, 1, 0.45), segs=12, rings=6, cut_below=0))
    out.append(K.box('sandbox', (0.6, 0.55, 0.35), (2.7, 0, 3.15), M['paint'], 0, bevel=0.05))
    out.append(K.cyl('safety', 0.14, 0.35, (-1.3, 0, 3.25), M['brass'], 0, verts=10))
    out.append(K.cyl('whistle', 0.05, 0.3, (-1.7, 0.2, 3.5), M['brass'], 0, verts=8))
    # Handrails along the boiler, steam pipes down to the cylinders, injector pipes.
    for s in (1, -1):
        out.append(K.cyl(f'rail{s}', 0.02, 5.6, (1.6, s * 0.86, 2.75), M['steel'], 0, (0, HP, 0), verts=6))
        out.append(K.cyl(f'steampipe{s}', 0.09, 1.2, (3.75, s * 0.85, 1.75), M['black'], 0, (s * 0.55, 0, 0), verts=10))
        out.append(K.cyl(f'inj{s}', 0.035, 3.2, (0.0, s * 0.82, 1.75), M['brass'], 0, (0, HP, 0), verts=6))
        out.append(K.box(f'tankbox{s}', (1.0, 0.25, 0.3), (-0.6, s * 1.15, 1.72), M['black'], 0))
    # Firebox and cab.
    out.append(K.box('firebox', (1.4, 1.7, 1.5), (-2.4, 0, 2.3), M['paint'], 0))
    cab = []
    cab.append(K.box('cabfront', (0.08, 2.7, 2.2), (-3.0, 0, 2.6), M['paint'], 0))
    for s in (1, -1):
        side = K.box(f'cabside{s}', (1.6, 0.06, 2.3), (-3.8, s * 1.32, 2.65), M['paint'], 0, tint=0.0)
        cab.append(side)
        cab.append(K.box(f'band{s}', (1.4, 0.07, 0.35), (-3.85, s * 1.33, 2.2), M['paint'], 0, tint=1.0))
        cab.append(K.box(f'cabwin{s}', (0.6, 0.07, 0.55), (-3.6, s * 1.335, 3.2), M['dark'], 0))
        cab.append(K.cyl(f'spect{s}', 0.2, 0.09, (-3.0, s * 0.75, 3.25), M['glass'], 0, (0, HP, 0), verts=12))
        cab.append(K.box(f'grab{s}', (0.03, 0.03, 1.0), (-4.55, s * 1.36, 2.0), M['steel'], 0))
    cab.append(K.prism('cabroof', [(-4.75, 3.75), (-2.85, 3.75), (-2.85, 3.9), (-3.4, 4.05), (-4.2, 4.05), (-4.75, 3.9)], 2.95, 0, M['roof'], 0))
    out += cab
    out.append(K.box('cabfloor', (1.8, 2.7, 0.08), (-3.75, 0, 1.55), M['black'], 0))
    # Lamps and lamp irons on the front beam, number plate on the smokebox.
    for y in (0.6, -0.6):
        out.append(K.box(f'lamp{y}', (0.2, 0.2, 0.26), (5.38, y, 1.45), M['black'], 0, bevel=0.03))
        out.append(K.cyl(f'lens{y}', 0.07, 0.03, (5.49, y, 1.47), M['glass'], 0, (0, HP, 0), verts=10))
    out.append(K.box('plate', (0.03, 0.6, 0.2), (4.97, 0, 2.95), M['brass'], 0))
    return out


def loco(M, lod):
    return loco_body(M, lod) + loco_running_gear(M, lod)


def loco_details(M):
    out = [K.cyl(f'band{bx}', 0.797, 0.06, (bx, 0, 2.35), M['steel'], 0, (0, HP, 0), verts=20, cap=False) for bx in (-1.2, 0.3, 1.8, 3.3)]
    pts = []
    for bx in (-1.2, 0.3, 1.8, 3.3):
        for k in range(16):
            a = k * 2 * math.pi / 16
            pts.append((bx, math.cos(a) * 0.79, 2.35 + math.sin(a) * 0.79))
    for k in range(22):
        a = k * 2 * math.pi / 22
        pts.append((4.94, math.cos(a) * 0.62, 2.35 + math.sin(a) * 0.62))
    out += T.rivets(M, pts, r=0.022)
    for s in (1, -1):
        out += T.rivets(M, [(x, s * 1.355, 1.42) for x in [-1.6 + i * 0.45 for i in range(16)]], r=0.018)
        out += T.rivets(M, [(-3.0 - i * 0.2, s * 1.355, 1.62) for i in range(8)], r=0.018)
    return out


# ---------------------------------------------------------------- tender

def tender(M, lod):
    out = []
    for s in (1, -1):
        y = s * GAUGE_Y
        for i, x in enumerate((-2.0, 0.0, 2.0)):
            out += T.rail_wheel(f'tw{s}{i}', x, 0.5, 0.5, y, s, M, spokes=0, verts=12, mat='black', lite=True)
            out += T.axle_box(f'tab{s}{i}', x, 0.5, s * 0.98, M)
        out.append(K.box(f'tframe{s}', (6.4, 0.06, 0.55), (0, s * 1.04, 0.95), M['black'], 0))
    out.append(K.box('tdeck', (6.4, 2.6, 0.1), (0, 0, 1.27), M['black'], 0))
    out += T.buffers(-3.2, 1.05, M, front=False)
    out.append(K.box('tbeam', (0.2, 2.6, 0.45), (-3.15, 0, 1.0), M['red'], 0))
    # Tank: flared top, coal space toward the cab, tool boxes, water filler.
    out.append(K.box('ttank', (6.0, 2.6, 1.5), (-0.1, 0, 2.05), M['paint'], 0))
    for s in (1, -1):
        out.append(K.box(f'tflare{s}', (4.3, 0.1, 0.32), (0.75, s * 1.36, 2.92), M['paint'], 0, rot=(s * 0.35, 0, 0)))
        out.append(K.box(f'tband{s}', (3.0, 0.07, 0.4), (-0.6, s * 1.32, 1.95), M['paint'], 0, tint=1.0))
        out.append(K.box(f'tladder{s}', (0.04, 0.3, 1.4), (-3.12, s * 0.9, 1.9), M['steel'], 0))
    out.append(K.box('tflarefront', (0.1, 2.7, 0.35), (2.95, 0, 2.95), M['paint'], 0))
    out.append(K.box('tdeckr', (1.6, 2.6, 0.08), (-2.3, 0, 2.82), M['paint'], 0))
    out.append(K.cyl('tfiller', 0.3, 0.25, (-2.4, 0, 2.95), M['black'], 0, verts=12))
    out.append(K.box('ttool', (0.5, 2.0, 0.4), (-2.95, 0, 3.0), M['black'], 0, bevel=0.03))
    # Coal heap: a low lumpy mound in the coal space, lumps of coal on it.
    coal = K.sphere('coal', 1.0, (0.85, 0, 2.62), M['coal'], 0, scale=(2.0, 1.2, 0.32), segs=12, rings=6, cut_below=0)
    import random
    rnd = random.Random(7)
    for v in coal.data.vertices:
        if v.co.z > 2.66:
            v.co.z += rnd.uniform(-0.06, 0.06)
    for i in range(8 if lod == 0 else 0):
        out.append(K.box(f'lump{i}', (0.22, 0.18, 0.14), (rnd.uniform(-0.6, 2.2), rnd.uniform(-0.8, 0.8), 2.82), M['coal'], 0, rot=(rnd.uniform(0, 1), rnd.uniform(0, 1), rnd.uniform(0, 3))))
    out.append(coal)
    return out


# ---------------------------------------------------------------- wagons

def underframe(M, name, L=7.9, wb=4.5):
    out = []
    for s in (1, -1):
        y = s * GAUGE_Y
        for i, x in enumerate((-wb / 2, wb / 2)):
            out += T.rail_wheel(f'{name}w{s}{i}', x, 0.46, 0.46, y, s, M, spokes=0, verts=12, mat='black', lite=True)
            out += T.axle_box(f'{name}ab{s}{i}', x, 0.46, s * 0.96, M)
        out.append(K.box(f'{name}sole{s}', (L, 0.08, 0.3), (0, s * 1.02, 1.0), M['black'], 0))
        out.append(K.box(f'{name}brake{s}', (1.6, 0.04, 0.06), (0, s * 1.08, 0.62), M['steel'], 0, rot=(0, 0.25, 0)))
        out.append(K.box(f'{name}vee{s}', (0.6, 0.05, 0.4), (0, s * 0.95, 0.72), M['black'], 0))
    for x in (L / 2, -L / 2):
        out.append(K.box(f'{name}beam{x}', (0.22, 2.6, 0.4), (x, 0, 1.02), M['oxide'], 0))
        out += T.buffers(x + (0.1 if x > 0 else -0.1), 1.02, M, front=x > 0)
    out.append(K.box(f'{name}floor', (L, 2.5, 0.12), (0, 0, 1.2), M['oxide'], 0))
    return out


def van(M, lod):
    out = underframe(M, 'v')
    L, W, H0, H1 = 7.6, 2.6, 1.26, 3.35
    walls = [K.box('vbody', (L, W, H1 - H0), (0, 0, (H0 + H1) / 2), M['oxide'], 0, tint=0.55)]
    T.tag(walls, _grp=1)
    out += walls
    roof = [K.prism('vroof', [(-L / 2 - 0.1, H1 - 0.02), (L / 2 + 0.1, H1 - 0.02), (L / 2 + 0.1, H1 + 0.1), (-L / 2 - 0.1, H1 + 0.1)], 0.01, 0, M['roof'], 0)]
    roof = [K.cyl('vroof', 2.2, L + 0.2, (0, 0, H1 - 1.68), M['roof'], 0, (0, HP, 0), verts=40 if lod == 0 else 24)]
    # Keep only the arched top of the roof cylinder: cut everything below the eaves.
    import bmesh
    bm = bmesh.new()
    bm.from_mesh(roof[0].data)
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, H1 - 0.02), plane_no=(0, 0, 1), clear_inner=True)
    bm.to_mesh(roof[0].data)
    bm.free()
    T.tag(roof, _grp=1)
    out += roof
    # Frame: corner and door posts, diagonal braces, door with runners and handle.
    frame = []
    for s in (1, -1):
        y = s * (W / 2 + 0.03)
        for x in (-L / 2 + 0.06, -1.0, 1.0, L / 2 - 0.06):
            frame.append(K.box(f'post{s}{x}', (0.12, 0.08, H1 - H0), (x, y, (H0 + H1) / 2), M['oxide'], 0))
        for x0, x1 in ((-L / 2 + 0.06, -1.0), (L / 2 - 0.06, 1.0)):
            dx, dz = x1 - x0, H1 - H0 - 0.1
            frame.append(K.box(f'brace{s}{x0}', (math.hypot(dx, dz), 0.07, 0.11), ((x0 + x1) / 2, y, (H0 + H1) / 2), M['oxide'], 0, rot=(0, -math.atan2(dz, dx) * (1 if x1 > x0 else -1), 0)))
        frame.append(K.box(f'rail_t{s}', (L, 0.09, 0.1), (0, y, H1 - 0.05), M['oxide'], 0))
        frame.append(K.box(f'rail_m{s}', (L, 0.08, 0.08), (0, y, (H0 + H1) / 2), M['oxide'], 0))
        door = [K.box(f'door{s}', (1.9, 0.06, H1 - H0 - 0.2), (0, y + s * 0.04, (H0 + H1) / 2), M['oxide'], 0, tint=0.55)]
        T.tag(door, _grp=1)
        frame += door
        frame.append(K.box(f'runner{s}', (4.0, 0.1, 0.08), (0.9, y + s * 0.09, H1 - 0.02), M['steel'], 0))
        frame.append(K.box(f'handle{s}', (0.05, 0.05, 0.5), (-0.7, y + s * 0.1, 2.2), M['steel'], 0))
    for x in (L / 2 + 0.03, -L / 2 - 0.03):
        frame.append(K.box(f'end{x}', (0.08, W, 0.1), (x, 0, (H0 + H1) / 2), M['oxide'], 0))
        frame.append(K.box(f'endv{x}', (0.08, 0.12, H1 - H0), (x, 0, (H0 + H1) / 2), M['oxide'], 0))
    out += frame
    return out


def van_details(M):
    """Plank grooves (proud strips the normal bake turns into joints) and strap bolts."""
    out = []
    L, W, H0, H1 = 7.6, 2.6, 1.26, 3.35
    for s in (1, -1):
        for k in range(1, 14):
            z = H0 + k * (H1 - H0) / 14
            out.append(K.box(f'grv{s}{k}', (L - 0.1, 0.02, 0.02), (0, s * (W / 2 + 0.005), z), M['oxide'], 0))
        out += T.rivets(M, [(x, s * (W / 2 + 0.08), z) for x in (-L / 2 + 0.06, -1.0, 1.0, L / 2 - 0.06) for z in (H0 + 0.3, H1 - 0.3)], r=0.025)
    for k in range(1, 22):
        out.append(K.box(f'rgv{k}', (0.02, W, 0.02), (-3.8 + k * 0.345, 0, H1 + 0.48), M['roof'], 0))
    return out


def flat(M, lod):
    out = underframe(M, 'f')
    L = 7.9
    for s in (1, -1):
        for k in range(5):
            x = -L / 2 + 0.4 + k * (L - 0.8) / 4
            stake = [K.box(f'stake{s}{k}', (0.1, 0.1, 1.1), (x, s * 1.28, 1.75), M['black'], 0)]
            if k % 2:
                T.tag(stake, _grp=1)
            out += stake
        out.append(K.box(f'side{s}', (L, 0.06, 0.32), (0, s * 1.27, 1.42), M['oxide'], 0, tint=0.5))
    for x in (L / 2 - 0.05, -L / 2 + 0.05):
        out.append(K.box(f'fend{x}', (0.06, 2.5, 0.32), (x, 0, 1.42), M['oxide'], 0))
    # Load: tarpaulined crates and a stack of open crates, roped down (part 12: shown when loaded).
    cargo = [K.box('tarpload', (4.6, 2.2, 1.3), (-1.0, 0, 1.95), M['tarp'], T.PART_CARGO, bevel=0.15, segs=1, taper=(0.92, 0.9))]
    for k, x in enumerate((-3.0, -2.0, -1.0, 0.0, 1.0)):
        cargo.append(K.box(f'rope{k}', (0.04, 2.3, 1.38), (x + 0.4, 0, 1.92), M['dark'], T.PART_CARGO))
    for k, (x, y, z, sz) in enumerate(((2.4, 0.55, 1.65, 0.8), (2.4, -0.5, 1.65, 0.8), (3.3, 0.0, 1.6, 0.7), (2.4, 0.05, 2.45, 0.75))):
        cargo.append(K.box(f'crate{k}', (sz, sz, sz), (x, y, z), M['wood'], T.PART_CARGO))
    for o in cargo:
        K.set_attrs(o, T.PART_CARGO)
    out += cargo
    return out


def flat_details(M):
    out = []
    for k in range(1, 20):
        out.append(K.box(f'deck{k}', (0.02, 2.4, 0.02), (-3.95 + k * 0.395, 0, 1.265), M['wood'], 0))
    return out


# ---------------------------------------------------------------- build

def build():
    K.reset_scene()
    M = paints()
    baker = V.Baker(OUT, TEX)
    cars = [(0, loco(M, 0)), (1, tender(M, 0)), (2, van(M, 0)), (3, flat(M, 0))]
    details = [(0, loco_details(M)), (1, []), (2, van_details(M)), (3, flat_details(M))]
    full = T.bake_consist(baker, cars, details, 'consist')
    names = {0: 'loco', 1: 'tender', 2: 'van', 3: 'flat'}
    meshes, tri = [], {}
    lv = {}
    for cid, obj in full.items():
        lv[cid] = T.levels(obj, names[cid], LOD_RATIOS)
        bpy.data.objects.remove(obj)
        tri[names[cid]] = [T.tris(o) for o in lv[cid]]
        meshes += lv[cid]
    # Wrecks: the engine rolled onto its right side and half sunk, the tender slewed against it.
    roll = Matrix.Translation((0.3, -0.4, 1.0)) @ Matrix.Rotation(-1.32, 4, 'X') @ Matrix.Rotation(0.1, 4, 'Z')
    slew = Matrix.Translation((-9.8, -0.9, -0.15)) @ Matrix.Rotation(0.32, 4, 'Z') @ Matrix.Rotation(-0.35, 4, 'X')
    wrecks = []
    for cid in lv:
        half = K.decimate(lv[cid][0], 0.5, f'{names[cid]}h')
        lv[cid] = [half, lv[cid][2]]
    for i in range(2):
        lw = T.wreck_of(lv[0][i], f'locow{i}', roll, drop_grp=False)
        tw = T.wreck_of(lv[1][i], f'tw{i}', slew, drop_grp=False)
        wrecks.append(K.join([lw, tw], f'locow{i}'))
        wrecks.append(T.wreck_of(lv[2][i], f'vanw{i}', Matrix.Translation((0, 0, -0.35)) @ Matrix.Rotation(0.06, 4, 'Y') @ Matrix.Rotation(-0.05, 4, 'X')))
        wrecks.append(T.wreck_of(lv[3][i], f'flatw{i}', Matrix.Translation((0.2, 0.6, -0.3)) @ Matrix.Rotation(0.18, 4, 'Z') @ Matrix.Rotation(0.12, 4, 'X')))
    for o in wrecks:
        tri[o.name[:-1]] = tri.get(o.name[:-1], []) + [T.tris(o)]
    for cid in lv:
        bpy.data.objects.remove(lv[cid][0])
    for o in meshes + wrecks:
        T.strip_build_attrs(o)
    K.export_glb(meshes + wrecks, os.path.join(OUT, 'consist.glb'))
    lod_names = lambda n: [f'{n}{i}' for i in range(3)]  # noqa: E731
    desc = {
        'kind': 'train', 'id': 'consist', 'glb': 'consist.glb', 'albedo': 'consist.webp', 'normal': 'consist_n.png', 'orm': 'consist_orm.png',
        'lodPpm': LOD_PPM,
        'cars': {n: {'length': CARS[n], 'lods': lod_names(n)} for n in ('loco', 'tender', 'van', 'flat')},
        'wrecks': {n: [f'{n}w0', f'{n}w1'] for n in ('loco', 'van', 'flat')},
        'rig': {'driverR': DRIVER_R, 'axleY': AXLE_Z, 'crankR': CRANK_R, 'rodL': ROD_L, 'chimney': [4.25, 4.05]},
        'triangles': tri,
    }
    with open(os.path.join(OUT, 'consist.json'), 'w', encoding='utf8') as f:
        json.dump(desc, f, indent=1)
    with open(os.path.join(OUT, 'manifest.json'), 'w', encoding='utf8') as f:
        json.dump({'version': 1, 'assets': ['consist']}, f, indent=1)
    K.log('triangles', tri)


build()
