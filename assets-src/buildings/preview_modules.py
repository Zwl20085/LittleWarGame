"""
Geometry check for the building modules: builds every module (no bakes) on a grid and renders a
Workbench contact sheet from the front and from above-front. Run headless:

    blender -b -P assets-src/buildings/preview_modules.py -- <out dir>
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import buildkit as K  # noqa: E402
import factory_modules as F  # noqa: E402
import landmark_modules as L  # noqa: E402
import town_modules as T  # noqa: E402

OUT = sys.argv[sys.argv.index('--') + 1] if '--' in sys.argv else os.getcwd()


def main():
    K.reset_scene()
    tm = T.materials()
    mods = {**T.build_all(tm)[0], **L.build_all(tm)[0], **F.build_all(F.materials())[0]}
    objs = [m.build() for m in mods.values()]
    x = 0.0
    for o in objs:
        w = o.dimensions.x
        o.location = (x + w / 2, 0, 0)
        x += w + 1.5
    sc = bpy.context.scene
    sc.render.engine = 'BLENDER_WORKBENCH'
    sc.display.shading.light = 'STUDIO'
    sc.display.shading.color_type = 'OBJECT'
    sc.display.shading.show_cavity = True
    sc.display.shading.show_shadows = True
    for i, o in enumerate(objs):
        o.color = (0.55 + 0.4 * ((i * 37) % 10) / 10, 0.6, 0.55 + 0.4 * ((i * 53) % 10) / 10, 1)
    sc.render.resolution_x, sc.render.resolution_y = 420, 420
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    sc.collection.objects.link(cam)
    sc.camera = cam
    cam.data.type = 'ORTHO'
    # One oblique shot per module (from front-left, above), tiled into a contact sheet.
    sheet = []
    for o in objs:
        lo = [o.matrix_world @ __import__('mathutils').Vector(c) for c in o.bound_box]
        cx = sum(v.x for v in lo) / 8
        cz = sum(v.z for v in lo) / 8
        size = max(o.dimensions) * 1.25
        cam.data.ortho_scale = size
        d = 40
        cam.rotation_euler = (math.radians(70), 0, math.radians(-25))
        fwd = cam.rotation_euler.to_matrix() @ __import__('mathutils').Vector((0, 0, -1))
        cam.location = __import__('mathutils').Vector((cx, 0, cz)) - fwd * d
        sc.render.filepath = os.path.join(OUT, f'_m_{o.name}.png')
        bpy.ops.render.render(write_still=True)
        img = bpy.data.images.load(sc.render.filepath)
        import numpy as np
        px = np.array(img.pixels[:], np.float32).reshape(420, 420, 4)
        sheet.append(px)
        bpy.data.images.remove(img)
        os.remove(sc.render.filepath)
    import numpy as np
    cols = 8
    rows = (len(sheet) + cols - 1) // cols
    grid = np.ones((rows * 420, cols * 420, 4), np.float32)
    for i, px in enumerate(sheet):
        r, c = rows - 1 - i // cols, i % cols
        grid[r * 420:(r + 1) * 420, c * 420:(c + 1) * 420] = px
    out = bpy.data.images.new('sheet', cols * 420, rows * 420, alpha=True)
    out.pixels.foreach_set(grid.ravel())
    out.filepath_raw = os.path.join(OUT, 'modules_sheet.png')
    out.file_format = 'PNG'
    out.save()
    names = [o.name for o in objs]
    K.log('order', names)


main()
