"""
Rifleman rig and animation (5.0 Phase 4), pure Python + mathutils (no armature): the soldier is
a set of rigid segments posed by forward kinematics, the arms by two-bone IK onto the weapon's
grips. Every clip is a function of time returning a pose; make_rifleman.py samples the clips
into vertex-animation textures.

Blender axes: +X forward, +Y left, +Z up; metres. Segment frames (local axes = body axes at
rest): pelvis (hip joint centre), torso (spine base), head (neck base), thigh/shin/foot L/R,
upper/fore L/R (arms point down -Z from their joint), gun (right-hand grip, barrel along +X).
"""
import math

from mathutils import Matrix, Vector

SEGMENTS = ('pelvis', 'torso', 'head', 'thighL', 'shinL', 'footL', 'thighR', 'shinR', 'footR',
            'upperL', 'foreL', 'upperR', 'foreR', 'gun')
THIGH = 0.43
SHIN = 0.42
ANKLE_H = 0.085
HIP_H = THIGH + SHIN + ANKLE_H        # standing hip-joint height
HIP_W = 0.1
SPINE = 0.06                          # pelvis -> spine base
TORSO = 0.48                          # spine base -> neck base
SHOULDER = (0.0, 0.19, 0.42)          # in the torso frame (y mirrored)
UPPER = 0.29
FORE = 0.31                           # elbow -> grip centre
GRIP_L = Vector((0.36, 0.0, 0.0))     # left hand on the fore-end, gun frame
GRIP_R = Vector((0.0, 0.0, 0.0))
FPS = 20
# Rest pose: arms hang ARM_OUT rad out from the body, so the skinned arm never touches the torso.
ARM_OUT = 0.42


def rx(a):
    return Matrix.Rotation(a, 4, 'X')


def ry(a):
    return Matrix.Rotation(a, 4, 'Y')


def rz(a):
    return Matrix.Rotation(a, 4, 'Z')


def tr(x, y, z):
    return Matrix.Translation((x, y, z))


def lerp(a, b, t):
    return a + (b - a) * t


def smooth(t):
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def ease_in(t):
    t = max(0.0, min(1.0, t))
    return t * t


def ease_out(t):
    t = max(0.0, min(1.0, t))
    return 1 - (1 - t) * (1 - t)


def base_pose():
    """Neutral standing pose; clips copy and modify it."""
    return {
        'root': (0.0, 0.0, 0.0), 'body': (0.0, 0.0, 0.0),        # body = (pitch fwd, roll, yaw) about the feet
        'hip_h': HIP_H, 'pelvis': (0.0, 0.0, 0.0),                 # (lean fwd, roll, yaw)
        'torso': (0.0, 0.0, 0.0), 'head': (0.0, 0.0, 0.0),
        'legL': (0.0, 0.05, 0.0, 0.0), 'legR': (0.0, 0.05, 0.0, 0.0),  # (hip flex fwd, abduct, knee bend, ankle)
        'gun': (0.26, 0.02, 0.1, 0.95, 1.1, 0.0),                  # torso frame: x, y, z, pitch (muzzle up), yaw (muzzle left), roll
        'gripR': (0.0, 0.0, 0.0),                                  # right-hand offset from its grip (bolt work)
        'elbowR': (-0.4, -1.0, -0.5), 'elbowL': (0.3, 0.8, -1.0),  # pole directions, torso frame
    }


def _frame_down(origin, target, ref):
    """Frame at `origin` whose -Z points at `target`, X as close to `ref` as possible."""
    z = (origin - target).normalized()
    x = (ref - z * ref.dot(z))
    x = x.normalized() if x.length > 1e-6 else Vector((1, 0, 0))
    y = z.cross(x)
    m = Matrix((
        (x.x, y.x, z.x, origin.x),
        (x.y, y.y, z.y, origin.y),
        (x.z, y.z, z.z, origin.z),
        (0, 0, 0, 1),
    ))
    return m


def _ik(shoulder, hand, pole, a, b):
    """Elbow position for a two-bone chain from shoulder to hand bending toward `pole`."""
    d = hand - shoulder
    dist = min(d.length, (a + b) * 0.999)
    dist = max(dist, abs(a - b) + 1e-3)
    dirv = d.normalized()
    cos_a = (a * a + dist * dist - b * b) / (2 * a * dist)
    sin_a = math.sqrt(max(0.0, 1 - cos_a * cos_a))
    perp = pole - dirv * pole.dot(dirv)
    perp = perp.normalized() if perp.length > 1e-6 else Vector((0, 0, -1))
    return shoulder + dirv * (a * cos_a) + perp * (a * sin_a)


def _leg(pelvis, side, leg):
    flex, abduct, knee, ankle = leg
    thigh = pelvis @ tr(0, side * HIP_W, 0) @ ry(-flex) @ rx(side * abduct)
    shin = thigh @ tr(0, 0, -THIGH) @ ry(knee)
    foot = shin @ tr(0, 0, -SHIN) @ ry(-knee + flex + ankle)
    return thigh, shin, foot


def solve(p):
    """Pose dict -> world matrix per segment."""
    rp, rr, ryaw = p['body']
    root = tr(*p['root']) @ rz(ryaw) @ ry(rp) @ rx(rr)
    lean, roll, yaw = p['pelvis']
    pelvis = root @ tr(0, 0, p['hip_h']) @ rz(yaw) @ ry(lean) @ rx(roll)
    lean, roll, yaw = p['torso']
    torso = pelvis @ tr(0, 0, SPINE) @ rz(yaw) @ ry(lean) @ rx(roll)
    nod, tilt, look = p['head']
    head = torso @ tr(0, 0, TORSO) @ rz(look) @ ry(nod) @ rx(tilt)
    out = {'pelvis': pelvis, 'torso': torso, 'head': head}
    for side, key in ((1, 'L'), (-1, 'R')):
        out['thigh' + key], out['shin' + key], out['foot' + key] = _leg(pelvis, side, p['leg' + key])
    gx, gy, gz, gp, gyaw, groll = p['gun']
    gun = torso @ tr(gx, gy, gz) @ rz(gyaw) @ ry(-gp) @ rx(groll)
    out['gun'] = gun
    rot = torso.to_3x3()
    fwd = (gun.to_3x3() @ Vector((1, 0, 0)))
    for side, key, grip in ((1, 'L', GRIP_L), (-1, 'R', GRIP_R)):
        s = torso @ Vector((SHOULDER[0], side * SHOULDER[1], SHOULDER[2]))
        off = Vector(p['gripR']) if key == 'R' else Vector((0, 0, 0))
        free = p.get('hand' + key)
        # A free hand (rifle slung) goes to a torso-frame point instead of the weapon's grip.
        hand = torso @ Vector(free) if free else gun @ (grip + off)
        pole = rot @ Vector(p['elbow' + key])
        elbow = _ik(s, hand, pole, UPPER, FORE)
        out['upper' + key] = _frame_down(s, elbow, fwd)
        out['fore' + key] = _frame_down(elbow, hand, fwd)
    return out


def rest_frames():
    """Segment frames of the authoring pose (standing, arms out in an A, gun at the hip)."""
    p = base_pose()
    m = solve(p)
    torso = m['torso']
    for side, key in ((1, 'L'), (-1, 'R')):
        s = torso @ Vector((SHOULDER[0], side * SHOULDER[1], SHOULDER[2]))
        down = Vector((0, side * math.sin(ARM_OUT), -math.cos(ARM_OUT)))
        e = s + down * UPPER
        h = e + down * FORE
        m['upper' + key] = _frame_down(s, e, Vector((1, 0, 0)))
        m['fore' + key] = _frame_down(e, h, Vector((1, 0, 0)))
    return m


def arm_point(side, along):
    """Rest-pose (A-pose) point `along` m down the arm from the shoulder."""
    p = rest_frames()['torso'] @ Vector((SHOULDER[0], side * SHOULDER[1], SHOULDER[2]))
    return p + Vector((0, side * math.sin(ARM_OUT), -math.cos(ARM_OUT))) * along


# ---------------------------------------------------------------- clips

AIM_GUN = (0.12, -0.12, 0.34, 0.0, 0.6, 0.0)      # stock in the right shoulder, sighting (torso bladed right)
PORT_GUN = (0.24, -0.1, 0.12, 0.62, 1.15, -0.25)   # across the chest, muzzle up-left
LOW_GUN = (0.3, -0.06, -0.02, 0.35, 0.35, 0.0)    # low ready


def _with(p, **kw):
    q = dict(p)
    q.update(kw)
    return q


def _mix_gun(a, b, t):
    return tuple(lerp(x, y, t) for x, y in zip(a, b))


def _fire_cycle(t, period, base_gun, torso):
    """Shot at the start of each period: recoil kick, then the bolt worked, then back on aim."""
    u = (t % period) / period
    kick = math.exp(-u * period / 0.07) if u * period < 0.4 else 0.0
    gun = list(base_gun)
    gun[0] -= 0.06 * kick
    gun[3] += 0.16 * kick
    bolt = smooth((u - 0.3) / 0.12) * (1 - smooth((u - 0.6) / 0.12))
    grip = (0.02 * bolt, -0.09 * bolt, 0.07 * bolt)
    lean, roll, yaw = torso
    return tuple(gun), grip, (lean - 0.05 * kick, roll, yaw), bolt


IDLE_T = 1.6


def idle(t):
    w = 2 * math.pi * t / IDLE_T
    p = base_pose()
    # Weight on the right leg, shifting; breathing lifts the chest; the head looks around.
    shift = math.sin(w)
    p['torso'] = (0.05 + 0.012 * math.sin(2 * w), -0.02 * shift, 0.06 * shift)
    p['pelvis'] = (0.0, 0.035 * shift, -0.04 * shift)
    p['head'] = (0.03, 0.02 * shift, 0.4 * math.sin(w + 0.6) * smooth(abs(math.sin(w + 0.6))))
    p['hip_h'] = HIP_H - 0.01 - 0.006 * (1 + math.sin(2 * w)) * 0.5
    p['legL'] = (0.06, 0.07 - 0.03 * shift, 0.06 + 0.04 * max(0.0, shift), 0.0)
    p['legR'] = (-0.04, 0.07 + 0.03 * shift, 0.05 + 0.04 * max(0.0, -shift), 0.0)
    g = list(_mix_gun(LOW_GUN, PORT_GUN, 0.3))
    g[2] += 0.006 * math.sin(2 * w - 0.5)
    p['gun'] = tuple(g)
    return p


def idle_slung(t):
    """At ease: rifle slung on the right shoulder, right hand on the sling, left arm loose,
    weight sagging onto one hip, a slow look around."""
    w = 2 * math.pi * t / IDLE_T
    p = base_pose()
    shift = math.sin(w)
    p['torso'] = (0.02 + 0.01 * math.sin(2 * w), 0.03 + 0.015 * shift, -0.08)
    p['pelvis'] = (-0.02, -0.05 + 0.015 * shift, 0.1)
    p['head'] = (-0.02, -0.03, 0.25 * math.sin(w + 1.0))
    p['hip_h'] = HIP_H - 0.012
    p['legL'] = (0.12, 0.1, 0.16, 0.05)
    p['legR'] = (-0.04, 0.04, 0.02, 0.0)
    p['gun'] = (-0.1, -0.2, 0.22, 1.32, 0.15, -0.3)
    p['handR'] = (0.05, -0.2, 0.42 + 0.005 * shift)
    p['handL'] = (0.04, 0.27, -0.08 + 0.01 * math.sin(w + 0.4))
    p['elbowR'] = (-0.2, -1.0, -0.8)
    p['elbowL'] = (-0.3, 1.0, -0.6)
    return p


def idle_scan(t):
    """Scanning: rifle at the ready, torso and head sweeping the ground ahead, a half step."""
    w = 2 * math.pi * t / IDLE_T
    p = base_pose()
    sweep = math.sin(w)
    p['torso'] = (0.08, 0.0, 0.3 * sweep)
    p['pelvis'] = (0.03, 0.02 * sweep, 0.12 * sweep)
    p['head'] = (0.06, 0.0, 0.35 * math.sin(w + 0.5))
    p['hip_h'] = HIP_H - 0.03
    p['legL'] = (0.22, 0.08, 0.2, -0.05)
    p['legR'] = (-0.12, 0.07, 0.14, 0.06)
    p['gun'] = _mix_gun(LOW_GUN, AIM_GUN, 0.35)
    return p


def _gait(t, period, flex_amp, knee_swing, knee_stance, bob, lean, gun, twist, drop):
    """Walk / run cycle with weight: hips drop on the swing side and turn with the leg, the
    shoulders counter-rotate, the head steadies, the weapon lags the body's bob and sway."""
    ph = 2 * math.pi * (t / period)
    p = base_pose()
    for side, key, off in ((1, 'L', 0.0), (-1, 'R', math.pi)):
        a = ph + off
        flex = flex_amp * math.sin(a)
        swing = max(0.0, math.cos(a))
        knee = knee_stance + knee_swing * swing ** 1.5
        ankle = 0.28 * math.sin(a - 0.8) - 0.1
        p['leg' + key] = (flex, 0.045, knee, ankle)
    p['hip_h'] = HIP_H - bob * (0.5 + 0.5 * math.cos(2 * ph)) - 0.025
    p['pelvis'] = (0.02, drop * math.cos(ph), 0.12 * math.sin(ph))
    p['torso'] = (lean + 0.025 * math.cos(2 * ph), -0.6 * drop * math.cos(ph), -twist * math.sin(ph))
    p['head'] = (-lean * 0.6 - 0.02 * math.cos(2 * ph), 0.3 * drop * math.cos(ph), 0.5 * twist * math.sin(ph))
    g = list(gun)
    g[2] += 0.022 * math.cos(2 * ph - 1.0)
    g[1] += 0.014 * math.sin(ph - 0.7)
    g[3] += 0.04 * math.cos(2 * ph - 1.2)
    g[4] += 0.05 * math.sin(ph - 0.7)
    p['gun'] = tuple(g)
    return p


WALK_T = 1.1
RUN_T = 0.7


def walk(t):
    return _gait(t, WALK_T, 0.42, 0.85, 0.12, 0.04, 0.08, PORT_GUN, 0.16, 0.06)


def run(t):
    return _gait(t, RUN_T, 0.74, 1.6, 0.25, 0.07, 0.3, _mix_gun(PORT_GUN, LOW_GUN, 0.35), 0.22, 0.08)


def stop(t):
    """Follow-through on a stop: momentum carries the body forward over the planted foot, the
    weapon swings on, then everything settles back into the stance with a small overshoot."""
    start = walk(0.0)
    end = idle(0.0)
    k = ease_out(t / 0.55)
    q = _blend(start, end, k)
    surge = math.sin(min(1.0, t / 0.5) * math.pi) * math.exp(-t * 2.5)
    lean, roll, yaw = q['torso']
    q['torso'] = (lean + 0.16 * surge - 0.03 * math.sin(max(0.0, t - 0.3) * 9) * math.exp(-t * 4), roll, yaw)
    q['hip_h'] = q['hip_h'] - 0.035 * surge
    g = list(q['gun'])
    g[0] += 0.05 * surge
    g[3] -= 0.12 * surge
    q['gun'] = tuple(g)
    return q


def fire(t):
    p = base_pose()
    p['legL'] = (0.28, 0.08, 0.18, -0.1)
    p['legR'] = (-0.2, 0.08, 0.1, 0.1)
    p['pelvis'] = (0.0, 0.0, -0.35)
    gun, grip, torso, _ = _fire_cycle(t, 1.5, AIM_GUN, (0.04, 0.0, -0.25))
    p['torso'] = torso
    p['head'] = (0.1, 0.15, 0.55)
    p['gun'] = gun
    p['gripR'] = grip
    p['elbowR'] = (-0.2, -1.0, 0.1)
    return p


def _kneel_legs(p):
    """Kneeling on the right knee, sitting back on the right heel: the right knee on the ground a
    little ahead of the hip, the shin folded back under the seat with the toes tucked; the left
    thigh rising forward, its shin upright with the foot planted close in. Compact, as at a gun.
    (Stage 5: was a lunge, the right thigh swept back and the left foot far forward.)"""
    p['hip_h'] = 0.4
    p['legR'] = (0.5, 0.06, 2.5, 0.7)
    p['legL'] = (1.75, 0.1, 1.75, 0.0)
    p['pelvis'] = (0.04, 0.0, -0.2)
    return p


def kneel(t):
    T = IDLE_T
    w = 2 * math.pi * t / T
    p = _kneel_legs(base_pose())
    p['torso'] = (0.12 + 0.01 * math.sin(2 * w), 0.0, 0.25)
    p['head'] = (0.0, 0.0, 0.3 * math.sin(w))
    p['gun'] = _mix_gun(LOW_GUN, (0.32, 0.05, 0.0, 0.3, 0.1, 0.0), 0.6)
    return p


def kneel_fire(t):
    p = _kneel_legs(base_pose())
    gun, grip, torso, _ = _fire_cycle(t, 1.5, AIM_GUN, (0.06, 0.0, -0.3))
    p['torso'] = torso
    p['head'] = (0.1, 0.15, 0.55)
    p['gun'] = gun
    p['gripR'] = grip
    p['elbowR'] = (-0.2, -1.0, 0.1)
    return p


def _prone_body(p):
    p['root'] = (-1.05, 0.0, 0.13)
    p['body'] = (1.5, 0.0, 0.0)
    p['torso'] = (-0.32, 0.0, 0.0)
    p['head'] = (-0.95, 0.0, 0.0)
    p['legL'] = (0.0, 0.16, 0.12, 0.7)
    p['legR'] = (0.0, 0.2, 0.25, 0.7)
    p['elbowR'] = (0.0, -1.0, -0.3)
    p['elbowL'] = (0.2, 0.9, -0.4)
    return p


PRONE_AIM = (0.05, -0.12, 0.46, 1.18, 0.0, 0.0)


def prone(t):
    T = IDLE_T
    w = 2 * math.pi * t / T
    p = _prone_body(base_pose())
    p['head'] = (-0.95 + 0.04 * math.sin(w), 0.0, 0.25 * math.sin(w))
    g = list(PRONE_AIM)
    g[3] -= 0.12
    g[2] -= 0.04
    p['gun'] = tuple(g)
    p['root'] = (-1.05, 0.0, 0.13 + 0.004 * math.sin(2 * w))
    return p


def prone_fire(t):
    p = _prone_body(base_pose())
    gun, grip, torso, _ = _fire_cycle(t, 1.5, PRONE_AIM, p['torso'])
    p['torso'] = torso
    p['gun'] = gun
    p['gripR'] = grip
    return p


def _blend(a, b, t):
    out = {}
    for k in a:
        va, vb = a[k], b[k]
        out[k] = tuple(lerp(x, y, t) for x, y in zip(va, vb)) if isinstance(va, tuple) else lerp(va, vb, t)
    return out


# Stage 12: where death A's rifle ends. On his back the torso's forward axis points at the sky, so
# the rifle lies flat only with no forward offset and its muzzle turned fully sideways (yaw pi/2);
# the old (0.4, 0.45, 0.1, -0.2, 1.3, 1.4) stood it up to ~1 m, like a pin in a heap of bodies.
DEATH_A_GUN = (0.02, 0.45, 0.12, 0.0, 1.57, 1.4)


def death_a(t):
    """Shot in the chest: jerks back, knees give, topples onto his back."""
    start = fire(0.6)
    hit = _with(start, torso=(-0.35, 0.1, 0.2), head=(-0.4, 0.2, 0.0), gun=_mix_gun(AIM_GUN, (0.2, 0.1, 0.25, 1.2, 0.6, 0.6), 0.8))
    if t < 0.18:
        return _blend(start, hit, ease_out(t / 0.18))
    buckle = _with(hit, hip_h=0.7, legL=(0.6, 0.1, 1.1, 0.0), legR=(0.4, 0.14, 1.0, 0.0), torso=(-0.2, 0.15, 0.3))
    if t < 0.55:
        return _blend(hit, buckle, smooth((t - 0.18) / 0.37))
    down = _with(buckle, root=(-0.25, 0.05, 0.12), body=(-1.52, 0.12, 0.0), hip_h=0.0, legL=(0.25, 0.25, 0.35, 0.5), legR=(0.1, 0.3, 0.6, 0.4),
                 torso=(0.08, 0.2, 0.25), head=(0.25, 0.4, 0.5), gun=DEATH_A_GUN, elbowL=(0.0, 1.0, 0.3), elbowR=(0.0, -1.0, 0.3))
    # Fall: accelerate (gravity), hips swing down to the ground.
    k = ease_in((t - 0.55) / 0.55)
    q = _blend(buckle, down, k)
    q['hip_h'] = lerp(0.7, 0.3, k) * (1 - k) + 0.12 * k
    if t > 1.1:
        # Impact: the body bounces once, the head and arms flop after it.
        u = t - 1.1
        settle = 0.035 * math.exp(-u * 8) * math.sin(u * 30)
        q['root'] = (q['root'][0], q['root'][1], q['root'][2] + abs(settle))
        flop = math.exp(-u * 5) * math.sin(u * 18)
        nod, tilt, look = q['head']
        q['head'] = (nod + 0.25 * flop, tilt, look + 0.2 * (1 - math.exp(-u * 4)))
        gx, gy, gz, gp, gyaw, groll = q['gun']
        q['gun'] = (gx, gy, gz + 0.05 * abs(flop), gp, gyaw, groll)
    return q


def death_b(t):
    """Crumples: drops to his knees, slumps, falls face down."""
    start = walk(0.0)
    knees = _with(start, hip_h=0.5, legL=(-0.1, 0.1, 1.6, 0.8), legR=(-0.1, 0.12, 1.6, 0.8), torso=(0.45, -0.1, 0.1), head=(0.5, 0.2, 0.0),
                  gun=(0.3, 0.0, -0.1, -0.3, 0.3, 0.3))
    if t < 0.45:
        return _blend(start, knees, ease_in(t / 0.45))
    down = _with(knees, root=(0.35, -0.05, 0.1), body=(1.5, -0.1, 0.15), hip_h=0.0, legL=(-0.15, 0.2, 0.5, 0.9), legR=(0.1, 0.12, 0.9, 0.9),
                 torso=(0.1, -0.2, 0.2), head=(-0.3, 0.6, 0.9), gun=(0.3, 0.3, 0.2, -1.4, 0.9, 1.0), elbowL=(0.0, 1.0, 0.4), elbowR=(0.0, -1.0, 0.4))
    k = ease_in((t - 0.45) / 0.7)
    q = _blend(knees, down, k)
    q['hip_h'] = lerp(0.5, 0.12, k)
    if t > 1.15:
        # Face-down landing: the shoulders and head settle, one leg slides out.
        u = t - 1.15
        flop = math.exp(-u * 5) * math.sin(u * 16)
        lean, roll, yaw = q['torso']
        q['torso'] = (lean + 0.06 * flop, roll, yaw)
        f, ab, kn, an = q['legR']
        q['legR'] = (f, ab + 0.12 * (1 - math.exp(-u * 3)), kn, an)
    return q


def death_blast(t):
    """Thrown up and back by a shell, tumbling, lands on his back."""
    start = walk(0.25)
    air = 0.85
    if t < air:
        u = t / air
        h = 1.25 * 4 * u * (1 - u)
        flail = math.sin(t * 18)
        return _with(start, root=(-2.4 * ease_out(u), 0.15 * u, h + 0.12 * u), body=(-1.7 * smooth(u), 0.35 * math.sin(u * 3), 0.6 * u),
                     legL=(0.5 + 0.4 * flail, 0.35, 0.9 + 0.4 * flail, 0.3), legR=(0.2 - 0.4 * flail, 0.3, 1.2 - 0.3 * flail, 0.3),
                     torso=(-0.3, 0.2, 0.3), head=(-0.5, 0.3, 0.0), gun=(0.5, 0.6, 0.3, 1.5, 1.6, 1.0),
                     elbowL=(0.0, 1.0, 1.0), elbowR=(0.0, -1.0, 1.0))
    bounce = 0.08 * math.exp(-(t - air) * 7) * abs(math.sin((t - air) * 14))
    end = _with(start, root=(-2.4, 0.15, 0.1 + bounce), body=(-1.55, 0.2, 0.6), hip_h=0.12, legL=(0.35, 0.35, 0.5, 0.4), legR=(0.0, 0.3, 0.7, 0.4),
                torso=(0.0, 0.25, 0.3), head=(0.2, 0.6, 0.6), gun=(0.5, 0.7, 0.0, -0.1, 1.6, 1.5), elbowL=(0.0, 1.0, 0.5), elbowR=(0.0, -1.0, 0.5))
    return end


# Breathing loops are smooth enough at half the frame rate: stored at SLOW_FPS (the game plays
# them at the right speed from the clip's own fps).
SLOW_FPS = 10

# name: (function, frames, loop, stride in model metres per loop, sample rate)
CLIPS = {
    'idle': (idle, int(IDLE_T * SLOW_FPS), True, 0.0, SLOW_FPS),
    'idleSlung': (idle_slung, int(IDLE_T * SLOW_FPS), True, 0.0, SLOW_FPS),
    'idleScan': (idle_scan, int(IDLE_T * SLOW_FPS), True, 0.0, SLOW_FPS),
    'walk': (walk, int(round(WALK_T * FPS)), True, 1.42, FPS),
    'run': (run, int(round(RUN_T * FPS)), True, 2.5, FPS),
    'stop': (stop, 14, False, 0.0, FPS),
    'fire': (fire, 30, True, 0.0, FPS),
    'kneel': (kneel, int(IDLE_T * SLOW_FPS), True, 0.0, SLOW_FPS),
    'kneelFire': (kneel_fire, 30, True, 0.0, FPS),
    'prone': (prone, int(IDLE_T * SLOW_FPS), True, 0.0, SLOW_FPS),
    'proneFire': (prone_fire, 30, True, 0.0, FPS),
    'deathA': (death_a, 30, False, 0.0, FPS),
    'deathB': (death_b, 32, False, 0.0, FPS),
    'deathBlast': (death_blast, 34, False, 0.0, FPS),
}
