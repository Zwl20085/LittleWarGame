"""
Light and heavy tanks (5.0 Phase 4, stage 4): generic period designs on the medium tank's
pipeline (vehiclekit.py). Run headless from the repo root:

    blender -b -P assets-src/units/make_tanks.py -- <repo root> [light_tank|heavy_tank]

Each writes <id>.glb (3 levels), <id>.webp / _n.png / _orm.png, <id>_wreck.*, <id>.json under
public/assets/units/. Proportions follow the 4.x procedural models (render/vehicleModels.ts TANKS)
so the sim's muzzle offsets (unitModels.muzzleShift) still land on the barrel tip:
  light: hull 4.4 m, deck 1.85 m, turret ring x -0.1, muzzle ~ (2.6, 2.25)
  heavy: hull 6.3 m, deck 2.15 m, turret ring x 0.2, muzzle ~ (6.45, 2.65)
"""
import math
import os
import sys

from mathutils import Matrix

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import unitkit as K  # noqa: E402
import vehiclekit as V  # noqa: E402

REPO = next((a for a in sys.argv[sys.argv.index('--') + 1:] if os.path.isdir(a)), None) if '--' in sys.argv else None
REPO = REPO or os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(REPO, 'public', 'assets', 'units')
ONLY = [a for a in (sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []) if a.endswith('_tank')]
P = K.PART
HALF_PI = math.pi / 2


def _common_hull_kit(M, lod, L, W, deck, front, rear, tag):
    """Hatches with periscopes, lights with guards, lifting eyes, fenders with thickness, tow
    cables, tools, faction panels: the furniture every hull carries."""
    out = []
    for s in (1, -1):
        out.append(K.box(f'{tag}hatch{s}', (0.5, 0.5, 0.05), (front - 0.9, s * W * 0.22, deck + 0.025), M['paint'], P['hull'], bevel=0.01))
        out.append(K.box(f'{tag}scope{s}', (0.1, 0.18, 0.08), (front - 0.62, s * W * 0.22, deck + 0.06), M['glass'], P['hull']))
        out.append(K.cyl(f'{tag}light{s}', 0.07, 0.12, (front - 0.05, s * W * 0.38, deck - 0.25), M['steel'], P['hull'], (0, HALF_PI - 0.4, 0), verts=8))
        out.append(K.box(f'{tag}guard{s}', (0.04, 0.22, 0.18), (front + 0.04, s * W * 0.38, deck - 0.23), M['steel'], P['hull']))
        out.append(K.box(f'{tag}eye{s}', (0.1, 0.04, 0.1), (front - 0.3, s * W * 0.46, deck + 0.04), M['steel'], P['hull']))
        out.append(K.box(f'{tag}eyeR{s}', (0.1, 0.04, 0.1), (rear + 0.3, s * W * 0.46, deck + 0.04), M['steel'], P['hull']))
        out.append(K.box(f'{tag}panel{s}', (L * 0.32, 0.02, 0.5), (-L * 0.12, s * (W / 2 + 0.012), deck - 0.45), M['band'], P['hull'], tint=1.0))
        if lod == 0:
            out.append(K.cyl(f'{tag}cable{s}', 0.025, L * 0.55, (-L * 0.05, s * (W / 2 + 0.03), deck - 0.15), M['steel'], P['hull'], (0, HALF_PI, 0), verts=5))
            for e in (-L * 0.32, L * 0.22):
                out.append(K.box(f'{tag}cableclip{s}{e}', (0.05, 0.06, 0.08), (e, s * (W / 2 + 0.03), deck - 0.15), M['steel'], P['hull']))
    if lod == 0:
        out.append(K.box(f'{tag}shovel', (0.9, 0.05, 0.04), (-L * 0.2, W * 0.42, deck + 0.03), M['wood'], P['hull']))
        out.append(K.box(f'{tag}shovelb', (0.22, 0.16, 0.02), (-L * 0.2 + 0.55, W * 0.42, deck + 0.03), M['steel'], P['hull']))
        out.append(K.box(f'{tag}bar', (1.2, 0.04, 0.04), (-L * 0.15, -W * 0.42, deck + 0.03), M['steel'], P['hull']))
    return out


def _fenders(M, L, belt_y, belt_w, z, tag):
    out = []
    for s in (1, -1):
        out.append(K.box(f'{tag}fender{s}', (L * 0.98, belt_w + 0.12, 0.04), (0, s * belt_y, z), M['paint'], P['hull'], bevel=0.008))
        out.append(K.box(f'{tag}fenderlip{s}', (L * 0.98, 0.04, 0.12), (0, s * (belt_y + (belt_w + 0.1) / 2), z - 0.05), M['paint'], P['hull']))
    return out


def _grille(M, x0, x1, w, z, n, tag):
    out = [K.box(f'{tag}grille', (x1 - x0, w, 0.03), ((x0 + x1) / 2, 0, z), M['dark'], P['hull'])]
    for i in range(n):
        out.append(K.box(f'{tag}slat{i}', (0.045, w * 0.98, 0.05), (x0 + 0.08 + i * (x1 - x0 - 0.16) / max(1, n - 1), 0, z + 0.015), M['paint'], P['hull']))
    return out


# ---------------------------------------------------------------- light tank

LIGHT = dict(turret=(-0.1, 1.85), gun=(0.62, 2.25))
LIGHT_TRACKS = V.Tracks(belt_y=0.98, belt_w=0.3, wheel_r=0.22, wheels_x=(-1.45, -0.9, 0.45, 1.0), sprocket=(1.98, 0.62, 0.25), idler=(-2.05, 0.3, 0.24),
                        rollers_x=(-1.15, 0.72), roller_z=0.82)


def light(M, lod, wreck):
    tr = LIGHT_TRACKS
    tx, deck = LIGHT['turret']
    gx, gz = LIGHT['gun']
    hull = [K.box('ltub', (3.9, 1.35, 0.7), (-0.05, 0, 0.62), M['paint'], P['hull'], bevel=0.02)]
    prof = [(-2.15, 0.88), (1.78, 0.88), (2.12, 1.25), (1.55, 1.85), (-2.05, 1.85), (-2.18, 1.4)]
    hull.append(K.prism('lupper', prof, 2.12, 0, M['paint'], P['hull'], bevel=0.03, segs=2))
    hull.append(K.box('lsponsonbox', (1.6, 0.3, 0.42), (0.2, 0.92, 1.42), M['paint'], P['hull'], bevel=0.02))
    hull.append(K.box('ldriverhood', (0.45, 0.55, 0.3), (1.35, 0.35, 1.82), M['cast'], P['hull'], bevel=0.04, taper=(0.8, 0.9)))
    hull.append(K.sphere('lbowmg', 0.12, (1.68, -0.42, 1.55), M['cast'], P['hull'], segs=8, rings=5))
    hull.append(K.cyl('lbowmgb', 0.022, 0.35, (1.88, -0.42, 1.5), M['steel'], P['hull'], (0, HALF_PI - 0.3, 0), verts=6))
    hull += _grille(M, -2.0, -0.85, 1.5, 1.86, 7 if lod == 0 else 0, 'l')
    hull += _fenders(M, 4.3, tr.belt_y, tr.belt_w, 0.96, 'l')
    hull += _common_hull_kit(M, lod, 4.3, 2.12, 1.85, 1.55, -2.05, 'l')
    hull.append(K.box('lexhaust', (0.12, 0.9, 0.18), (-2.24, 0, 1.15), M['steel'], P['hull'], bevel=0.02))
    if lod == 0:
        hull.append(K.box('ljerry', (0.16, 0.34, 0.44), (-2.28, -0.75, 1.5), M['paint'], P['hull'], bevel=0.02))
        hull.append(K.cyl('lbedroll', 0.09, 0.7, (-1.4, 0.7, 1.95), M['canvas'], P['hull'], (HALF_PI, 0, 0), verts=8))
    turret = [K.cyl('lturret', 0.74, 0.78, (tx, 0, deck + 0.39), M['paint'], P['turret'], verts=8 if lod == 0 else 6, r2=0.62, bevel=0.02)]
    turret.append(K.cyl('lband', 0.75, 0.16, (tx, 0, deck + 0.3), M['band'], P['turret'], verts=8 if lod == 0 else 6, r2=0.73, cap=False, tint=1.0))
    turret.append(K.cyl('lcupola', 0.24, 0.2, (tx - 0.25, -0.3, deck + 0.86), M['paint'], P['turret'], verts=10, bevel=0.015))
    turret.append(K.cyl('lchatch', 0.22, 0.04, (tx - 0.25, -0.3, deck + 0.98), M['paint'], P['turret'], verts=10))
    turret.append(K.box('ltscope', (0.12, 0.08, 0.08), (tx + 0.25, 0.32, deck + 0.82), M['glass'], P['turret']))
    turret.append(K.box('ltmg', (0.4, 0.06, 0.08), (tx - 0.35, 0.35, deck + 0.98), M['steel'], P['turret']))
    turret.append(K.box('ltbin', (0.3, 0.9, 0.3), (tx - 0.8, 0, deck + 0.42), M['paint'], P['turret'], bevel=0.03))
    gun = [K.box('lmantlet', (0.22, 0.6, 0.36), (gx, 0, gz), M['cast'], P['gun'], bevel=0.05)]
    gun.append(K.cyl('lbarrel', 0.065, 1.9, (gx + 0.1 + 0.95, 0, gz), M['steel'], P['gun'], (0, HALF_PI, 0), r2=0.055, verts=10 if lod == 0 else 6))
    gun.append(K.cyl('lmuzzle', 0.075, 0.1, (gx + 2.0, 0, gz), M['steel'], P['gun'], (0, HALF_PI, 0), verts=10 if lod == 0 else 6))
    gun.append(K.cyl('lcoax', 0.02, 0.3, (gx + 0.25, 0.18, gz - 0.04), M['steel'], P['gun'], (0, HALF_PI, 0), verts=5))
    return finish(M, lod, wreck, tr, hull, turret, gun, LIGHT, missing=((1, 3),))


# ---------------------------------------------------------------- heavy tank

HEAVY = dict(turret=(0.2, 2.15), gun=(1.45, 2.65))
HEAVY_TRACKS = V.Tracks(belt_y=1.36, belt_w=0.68, wheel_r=0.4, wheels_x=tuple(-2.45 + i * 0.68 for i in range(8)), sprocket=(2.92, 0.88, 0.36),
                        idler=(-3.05, 0.78, 0.35), rollers_x=(), belt_t=0.07, sag=0.07)


def heavy(M, lod, wreck):
    tr = HEAVY_TRACKS
    tx, deck = HEAVY['turret']
    gx, gz = HEAVY['gun']
    hull = [K.box('htub', (5.8, 2.05, 0.9), (0, 0, 0.88), M['paint'], P['hull'], bevel=0.02)]
    prof = [(-3.1, 1.05), (2.85, 1.05), (3.15, 1.55), (2.75, 2.15), (-3.05, 2.15), (-3.15, 1.7)]
    hull.append(K.prism('hupper', prof, 3.4, 0, M['paint'], P['hull'], bevel=0.03, segs=2))
    hull.append(K.box('hvisor', (0.1, 0.5, 0.12), (2.95, 0.55, 1.98), M['dark'], P['hull']))
    hull.append(K.sphere('hbowmg', 0.14, (2.98, -0.6, 1.88), M['cast'], P['hull'], segs=8, rings=5))
    hull += _grille(M, -2.95, -1.3, 2.2, 2.16, 9 if lod == 0 else 0, 'h')
    for s in (1, -1):
        hull.append(K.cyl(f'hfan{s}', 0.32, 0.06, (-0.9, s * 0.75, 2.18), M['paint'], P['hull'], verts=14, bevel=0.01))
    hull += _fenders(M, 6.2, tr.belt_y, tr.belt_w, 1.12, 'h')
    hull += _common_hull_kit(M, lod, 6.2, 3.4, 2.15, 2.75, -3.05, 'h')
    for s in (1, -1):
        hull.append(K.cyl(f'hexh{s}', 0.09, 0.6, (-3.2, s * 0.6, 1.85), M['steel'], P['hull'], verts=8))
    if lod == 0:
        for i in range(4):
            hull.append(K.box(f'hlink{i}', (0.05, 0.62, 0.18), (2.98 - i * 0.02, -0.2 + i * 0.0, 1.3 + i * 0.17), M['steel'], P['hull'], rot=(0, -0.5, 0)))
        for s in (1, -1):
            hull.append(K.box(f'hjerry{s}', (0.16, 0.34, 0.46), (-3.25, s * 1.1, 1.6), M['paint'], P['hull'], bevel=0.02))
    turret = [K.box('hturret', (2.4, 2.5, 0.95), (tx - 0.1, 0, deck + 0.5), M['paint'], P['turret'], bevel=0.05, taper=(0.94, 0.94))]
    turret.append(K.cyl('hturretback', 1.22, 0.86, (tx - 0.55, 0, deck + 0.46), M['paint'], P['turret'], verts=16 if lod == 0 else 10, bevel=0.03))
    turret.append(K.box('hband', (2.42, 2.52, 0.18), (tx - 0.1, 0, deck + 0.62), M['band'], P['turret'], tint=1.0))
    turret.append(K.cyl('hcupola', 0.3, 0.26, (tx - 0.8, 0.75, deck + 1.08), M['cast'], P['turret'], verts=12, bevel=0.02))
    turret.append(K.cyl('hchatch', 0.28, 0.04, (tx - 0.8, 0.75, deck + 1.23), M['paint'], P['turret'], verts=12))
    turret.append(K.cyl('hlhatch', 0.26, 0.04, (tx - 0.4, -0.7, deck + 0.99), M['paint'], P['turret'], verts=12))
    turret.append(K.box('hbin', (0.45, 1.6, 0.5), (tx - 1.9, 0, deck + 0.55), M['paint'], P['turret'], bevel=0.04))
    turret.append(K.box('htscope', (0.14, 0.1, 0.1), (tx + 0.9, 0.55, deck + 1.0), M['glass'], P['turret']))
    gun = [K.box('hmantlet', (0.35, 1.5, 0.75), (gx, 0, gz), M['cast'], P['gun'], bevel=0.08, segs=2)]
    gun.append(K.cyl('hbarrel', 0.11, 4.7, (gx + 0.15 + 2.35, 0, gz), M['steel'], P['gun'], (0, HALF_PI, 0), r2=0.09, verts=12 if lod == 0 else 8))
    gun.append(K.cyl('hbrake', 0.16, 0.36, (gx + 4.85, 0, gz), M['steel'], P['gun'], (0, HALF_PI, 0), verts=10 if lod == 0 else 6))
    gun.append(K.box('hbrakeslot', (0.1, 0.34, 0.05), (gx + 4.85, 0, gz), M['dark'], P['gun']))
    return finish(M, lod, wreck, tr, hull, turret, gun, HEAVY, missing=((1, 7), (1, 6)))


# ---------------------------------------------------------------- shared assembly

def finish(M, lod, wreck, tr, hull, turret, gun, rig, missing):
    """Running gear + hull + turret + gun; the wreck has its turret knocked off its ring, the gun
    drooping, a hatch blown open, panels buckled, two road wheels gone and a belt thrown."""
    gear = tr.gear(M, lod, missing=missing if wreck else ())
    if wreck:
        gx, gz = rig['gun']
        tx, deck = rig['turret']
        V.displace(gun, V.about((gx, 0, gz), (0, 0.18, 0)))
        V.displace(turret + gun, V.about((tx, 0, deck), (0.18, 0.1, 0.7)))
        V.displace(turret + gun, Matrix.Translation((-0.35, 0.4, 0.12)))
        buckled = [o for o in hull if 'fender' in o.name or 'panel' in o.name]
        for i, o in enumerate(buckled):
            V.displace([o], V.about(tuple(o.data.vertices[0].co), (0.15 * (i % 2 * 2 - 1), 0.1, 0.05 * i)))
        hatches = [o for o in hull if 'hatch' in o.name]
        if hatches:
            h = hatches[0]
            V.displace([h], V.about(tuple(h.data.vertices[0].co), (0.0, -1.3, 0)))
    return gear + hull + turret + gun


def belts(tr, lod, wreck):
    if not wreck:
        return tr.belts(lod)
    thrown = tr.belts(lod, sides=(1,))
    V.throw(thrown, dy=tr.belt_w + 0.5)
    return tr.belts(lod, sides=(-1,)) + thrown


def details(M, wreck, L, W, z0, z1):
    return V.box_welds(M, -L / 2, L / 2 - 0.3, W / 2, z0, z1)


SPECS = {
    'light_tank': dict(build=light, tracks=LIGHT_TRACKS, rig=LIGHT, dims=(4.3, 2.12, 0.88, 1.85), lodPpm=[5.5, 1.8], tex=1024, bob=1.0,
                       upg=((-2.0, 1.7), 1.22, 0.93, 0.5, (-0.1, 1.85, 0.74, 0.78), (2.67, 2.25, 0.058), 0.28)),
    'heavy_tank': dict(build=heavy, tracks=HEAVY_TRACKS, rig=HEAVY, dims=(6.2, 3.4, 1.05, 2.15), lodPpm=[4.5, 1.5], tex=1024, bob=1.3,
                       upg=((-2.9, 2.7), 1.79, 1.09, 0.68, (0.1, 2.15, 1.25, 0.95), (6.48, 2.65, 0.092), 0.7)),
}


def make(asset_id):
    spec = SPECS[asset_id]
    baker = V.Baker(OUT, spec['tex'])
    tris = {}
    for wreck in (False, True):
        K.reset_scene()
        M = V.mats(wreck)
        name = f'{asset_id}_wreck' if wreck else asset_id
        body = spec['build'](M, 0, wreck)
        lods = baker.bake(body, name, (1.0, 0.3, 0.07), details(M, wreck, *spec['dims']), wreck)
        ups = None if wreck else (lambda i: (V.upgrade_parts(M, *spec['upg'], lod=i), spec['dims'][1] / 2))
        tris[name] = V.export_levels(baker, name, lods, lambda i: belts(spec['tracks'], 0 if i == 0 else 2, wreck), ups)
    tr = spec['tracks']
    rig = {'turretPivot': list(spec['rig']['turret']), 'gunPivot': list(spec['rig']['gun']), 'link': tr.link, 'trackDir': 1, 'bobY': spec['bob'], 'upgrades': True}
    V.describe(OUT, asset_id, [asset_id], rig, spec['lodPpm'], tris)


for aid in ONLY or list(SPECS):
    make(aid)
