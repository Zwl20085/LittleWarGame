"""
Gun-crew clips for the soldier family (5.0 Phase 4, stage 4), on soldier_rig's poses. Importing
this module adds them to soldier_rig.CLIPS (make_rifleman.py samples every clip there).

  serve  kneeling at the gun, both hands working the breech / sight / traverse wheel (loop)
  load   the loader's round: stoop to the ready rounds on his right, lift the round to the chest,
         step in and ram it home, step back (loop; the game starts it when the gun fires)
  lean   a staff officer leaning on the map table on both hands, weight shifting (loop)
  point  a staff officer pointing along the map with his right hand, the map in his left (loop)

The crew kit has no rifle: its `gun` segment carries the round (loader variant), so in `load`
the gun frame is the round, held by both hands at its ends.
"""
import math

import soldier_rig as R

SERVE_T = 2.0
LOAD_T = 2.4
LOAD_FPS = 15


def serve(t):
    w = 2 * math.pi * t / SERVE_T
    p = R._kneel_legs(R.base_pose())
    p['pelvis'] = (0.1, 0.0, -0.1)
    p['torso'] = (0.32 + 0.03 * math.sin(w), 0.02 * math.sin(w * 0.5), 0.12 * math.sin(w * 0.5))
    p['head'] = (0.15 + 0.08 * math.sin(w + 0.8), 0.0, 0.25 * math.sin(w * 0.5 + 0.4))
    # Hands on the breech and the elevating wheel: small turning and pulling motions.
    p['handR'] = (0.36 + 0.04 * math.sin(w), -0.12, 0.18 + 0.05 * math.cos(w))
    p['handL'] = (0.4 + 0.03 * math.sin(w * 2 + 1.0), 0.16, 0.26 + 0.03 * math.sin(w * 2))
    p['elbowR'] = (-0.3, -1.0, -0.4)
    p['elbowL'] = (-0.3, 1.0, -0.4)
    # No weapon: tuck the gun frame (the loader's round) low by the right hip.
    p['gun'] = (0.12, -0.24, -0.2, -0.2, 0.2, 1.5)
    return p


def _load_keys():
    """Key poses of the load cycle: (time 0..1, pose)."""
    stand = R.base_pose()
    stand['torso'] = (0.08, 0.0, 0.0)
    stand['gun'] = (0.22, -0.18, 0.05, 0.2, 0.0, 1.57)

    stoop = R._with(stand, hip_h=R.HIP_H - 0.28, torso=(0.85, -0.12, -0.45), head=(-0.3, 0.0, -0.3),
                    legL=(0.55, 0.12, 0.75, -0.2), legR=(0.2, 0.08, 0.6, 0.0), gun=(0.42, -0.3, -0.18, -0.15, -0.6, 1.57),
                    elbowR=(0.0, -1.0, -0.3), elbowL=(0.2, 1.0, -0.3))
    chest = R._with(stand, hip_h=R.HIP_H - 0.04, torso=(0.15, 0.0, 0.0), head=(0.1, 0.0, 0.0), gun=(0.24, -0.16, 0.2, 0.05, 0.0, 1.57))
    ram = R._with(chest, hip_h=R.HIP_H - 0.12, torso=(0.42, 0.0, 0.05), head=(-0.2, 0.0, 0.0),
                  legL=(0.6, 0.08, 0.45, -0.15), legR=(-0.3, 0.08, 0.15, 0.2), gun=(0.62, -0.04, 0.22, 0.0, 0.0, 1.57),
                  elbowR=(-0.6, -1.0, -0.2), elbowL=(-0.6, 1.0, -0.2))
    back = R._with(stand, torso=(0.1, 0.0, 0.1), head=(0.05, 0.0, 0.3))
    return [(0.0, stand), (0.28, stoop), (0.38, stoop), (0.55, chest), (0.72, ram), (0.8, ram), (1.0, back)]


_KEYS = None


def load(t):
    global _KEYS
    if _KEYS is None:
        _KEYS = _load_keys()
    u = (t % LOAD_T) / LOAD_T
    for (ta, a), (tb, b) in zip(_KEYS, _KEYS[1:]):
        if ta <= u <= tb:
            k = R.smooth((u - ta) / (tb - ta)) if tb > ta else 1.0
            q = R._blend(a, b, k)
            # The end of the cycle blends back to the start so the loop closes.
            return q
    return _KEYS[-1][1]


STAFF_T = 2.4
# Map held at the chest in the left hand / tucked under the left arm (the officer's gun frame).
MAP_HELD = (0.28, 0.12, 0.2, 0.6, 0.5, 0.0)
MAP_TUCKED = (0.0, 0.22, 0.25, 1.45, 0.0, 0.2)


def lean(t):
    w = 2 * math.pi * t / STAFF_T
    p = R.base_pose()
    p['hip_h'] = R.HIP_H - 0.03
    p['pelvis'] = (0.08, 0.02 * math.sin(w), 0.0)
    p['torso'] = (0.55 + 0.03 * math.sin(w), 0.03 * math.sin(w * 0.5), 0.05 * math.sin(w * 0.5))
    p['head'] = (0.1 + 0.08 * math.sin(w + 1.0), 0.0, 0.2 * math.sin(w * 0.5 + 0.3))
    p['legL'] = (0.08, 0.08, 0.06, 0.0)
    p['legR'] = (-0.1, 0.08, 0.1, 0.05)
    p['handR'] = (0.46, -0.2, -0.12)
    p['handL'] = (0.46, 0.22, -0.12 + 0.01 * math.sin(w))
    p['elbowR'] = (-0.3, -1.0, 0.2)
    p['elbowL'] = (-0.3, 1.0, 0.2)
    p['gun'] = MAP_TUCKED
    return p


def point(t):
    w = 2 * math.pi * t / STAFF_T
    p = R.base_pose()
    s = R.smooth(0.5 + 0.5 * math.sin(w))
    p['torso'] = (0.28, -0.05, -0.15 + 0.2 * s)
    p['pelvis'] = (0.04, 0.0, -0.05)
    p['head'] = (0.25, 0.0, -0.1 + 0.15 * s)
    p['legL'] = (0.2, 0.08, 0.12, -0.05)
    p['legR'] = (-0.12, 0.08, 0.08, 0.05)
    # Right arm out along the map, the finger sweeping between two places.
    p['handR'] = (0.6, -0.12 + 0.18 * s, -0.05)
    p['elbowR'] = (0.2, -1.0, -0.3)
    p['gun'] = MAP_HELD
    return p


R.CLIPS['lean'] = (lean, int(STAFF_T * R.SLOW_FPS), True, 0.0, R.SLOW_FPS)
R.CLIPS['point'] = (point, int(STAFF_T * R.SLOW_FPS), True, 0.0, R.SLOW_FPS)
R.CLIPS['serve'] = (serve, int(SERVE_T * R.SLOW_FPS), True, 0.0, R.SLOW_FPS)
R.CLIPS['load'] = (load, int(LOAD_T * LOAD_FPS), True, 0.0, LOAD_FPS)
