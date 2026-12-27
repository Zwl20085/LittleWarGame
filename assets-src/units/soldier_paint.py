"""
Paint of the soldier's lofted parts (6.2 model): numpy functions from a texel's place on the part to linear albedo and
faction mask (1 cloth in the faction's colour, 0.25 helmet, 0 as painted). Cloth is light neutral grey: the game
multiplies it by the faction's cloth colour. Folds, seams, straps and pockets are painted with their light and shade,
since a figure is some 30 to 200 pixels tall on screen.
"""
import numpy as np

SKIN = (0.50, 0.31, 0.21)
TROUSERS = (0.15, 0.135, 0.095)
GAITER = (0.40, 0.355, 0.23)
WEBBING = (0.42, 0.36, 0.2)
LEATHER = (0.075, 0.045, 0.026)


def _hash(ix, iy, iz, seed):
    n = (ix * 374761393 + iy * 668265263 + iz * 2147483647 + seed * 974711) & 0xffffffff
    n = ((n ^ (n >> 13)) * 1274126177) & 0xffffffff
    return ((n ^ (n >> 16)) & 0xffff) / 65535.0


def noise(p, scale, seed=0):
    q = p * np.asarray(scale, np.float32)
    i = np.floor(q).astype(np.int64)
    f = q - i
    f = f * f * (3 - 2 * f)
    out = 0
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = (f[..., 0] if dx else 1 - f[..., 0]) * (f[..., 1] if dy else 1 - f[..., 1]) * (f[..., 2] if dz else 1 - f[..., 2])
                out = out + w * _hash(i[..., 0] + dx, i[..., 1] + dy, i[..., 2] + dz, seed)
    return out


def fbm(p, scale, seed=0):
    s = np.asarray(scale, np.float32)
    return 0.55 * noise(p, s, seed) + 0.3 * noise(p, s * 2.1, seed + 7) + 0.15 * noise(p, s * 4.3, seed + 13)


def band(x, lo, hi, soft=0.004):
    return np.clip((x - lo) / soft + 0.5, 0, 1) * np.clip((hi - x) / soft + 0.5, 0, 1)


def mix(a, b, k):
    return a * (1 - k[..., None]) + np.asarray(b, np.float32) * k[..., None]


def folds(P, joints, seed):
    """Light and shade of creases: long soft drapes, and tight ones gathered round `joints` ((point, reach), ...)."""
    warp = P + 0.05 * np.stack([noise(P, 9, seed + k) - 0.5 for k in range(3)], -1)
    h = 1.6 * fbm(warp, (12, 12, 5), seed)
    for c, reach in joints:
        d = np.linalg.norm(P - np.asarray(c, np.float32), axis=2)
        k = np.exp(-(d / reach) ** 2)
        h = h + k * 0.5 * np.abs(fbm(warp, (14, 14, 42), seed + 3) - 0.5)
    return h


def relief(h, gain):
    """Lit from above: a texel is lighter where the surface height falls off downwards (first row = lowest texel row)."""
    return np.clip(1 + gain * -(np.gradient(h, axis=0)), 0.5, 1.6)


def cloth(P, up, base, joints, seed, gain=15.0):
    v = relief(folds(P, joints, seed), gain) * (0.9 + 0.2 * noise(P, 170, seed + 5)) * (0.88 + 0.2 * np.clip(up + 0.35, 0, 1))
    return np.asarray(base, np.float32)[None, None] * v[..., None]


def edged(rgb, k, colour, shade=0.45, width=3):
    """Lay `colour` where k = 1, with a dark contact line round it and a light top edge."""
    grow = k.copy()
    for _ in range(width):
        grow = np.maximum(grow, np.maximum(np.maximum(np.roll(grow, 1, 0), np.roll(grow, -1, 0)), np.maximum(np.roll(grow, 1, 1), np.roll(grow, -1, 1))))
    rgb = rgb * (1 - (grow * (1 - k) * shade))[..., None]
    lit = np.clip(k - np.roll(k, -2, 0), 0, 1)
    rgb = mix(rgb, colour, k) if colour is not None else rgb
    return rgb * (1 + 0.45 * lit)[..., None]


def jacket(a, t, P, up):
    base = 0.42
    rgb = cloth(P, up, (base, base, base * 0.97), [((0, 0.2, 1.36), 0.1), ((0, -0.2, 1.36), 0.1), ((0.05, 0, 1.03), 0.11), ((-0.05, 0, 1.03), 0.11)], 3)
    z, y = P[..., 2], P[..., 1]
    front = P[..., 0] > 0
    mask = np.ones(z.shape, np.float32)
    # Placket, buttons, shoulder and side seams, hem.
    line = (band(y, 0.012, 0.017, 0.003) * front + band(z, 0.822, 0.827, 0.003) + band(np.abs(P[..., 0] + 0.01), 0, 0.003, 0.003) * (z > 1.0)).clip(0, 1)
    rgb *= (1 - 0.65 * line)[..., None]
    # Four patch pockets with flaps.
    for lo, hi, yy, hw in ((1.17, 1.265, 0.088, 0.04), (0.845, 0.94, 0.1, 0.052)):
        k = band(z, lo, hi, 0.005) * band(np.abs(y), yy - hw, yy + hw, 0.005) * front
        rgb = edged(rgb, k, None, 0.5)
        flap = band(z, hi - 0.032, hi, 0.005) * band(np.abs(y), yy - hw, yy + hw, 0.005) * front
        rgb = edged(rgb * (1 + 0.1 * k)[..., None], flap, None, 0.45)
    for bz in (0.93, 1.08, 1.15, 1.22, 1.29, 1.36):
        d = np.hypot(y, z - bz)
        rgb = mix(rgb, (0.2, 0.18, 0.14), np.clip((0.009 - d) / 0.003, 0, 1) * front)
    # Collar.
    col = np.clip((z - 1.43 - 0.03 * np.clip(-P[..., 0] * 8, -1, 1)) / 0.006, 0, 1)
    rgb = edged(rgb, col, None, 0.55)
    rgb *= (1 - 0.18 * col)[..., None]
    # Braces of the webbing: over the shoulders, crossing on the back; the belt with its buckle.
    lean = np.where(front, 0.075 + 0.045 * np.clip((z - 1.0) / 0.42, 0, 1), 0.02 + 0.1 * np.clip((z - 1.0) / 0.42, 0, 1))
    strap = band(np.abs(y), lean - 0.024, lean + 0.024, 0.004) * (z > 0.99)
    weave = 0.88 + 0.2 * noise(P, 120, 31)
    web = np.asarray(WEBBING, np.float32) * weave[..., None]
    rgb = edged(rgb, strap, web, 0.5)
    belt = band(z, 0.985, 1.04, 0.004)
    rgb = edged(rgb, belt, web * 0.82, 0.6)
    buckle = band(z, 0.99, 1.035, 0.003) * band(np.abs(y), 0, 0.026, 0.003) * front
    rgb = edged(rgb, buckle, (0.34, 0.27, 0.12), 0.5)
    mask *= 1 - np.maximum.reduce([strap, belt, buckle])
    return rgb, mask


def sleeve(seam_y, elbow, shoulder):
    def paint(a, t, P, up):
        rgb = cloth(P, up, (0.42, 0.42, 0.407), [(elbow, 0.1), (shoulder, 0.09)], 11)
        rgb *= (1 - 0.35 * band(np.abs(a), 1.55, 1.6, 0.03))[..., None]
        cuff = band(t, 0.86, 1.1, 0.01)
        rgb = edged(rgb, cuff, None, 0.55)
        return rgb * (1 - 0.14 * cuff)[..., None], np.ones(t.shape, np.float32)
    return paint


def trousers(knee, hip):
    def paint(a, t, P, up):
        rgb = cloth(P, up, TROUSERS, [(knee, 0.12), (hip, 0.12), ((knee[0], knee[1], 0.36), 0.07)], 19, 13.0)
        rgb *= (1 - 0.35 * band(np.abs(a), 1.55, 1.59, 0.03))[..., None]
        patch = band(P[..., 2], 0.44, 0.57, 0.006) * band(np.abs(a), 0, 0.8, 0.05)
        rgb = edged(rgb, patch, None, 0.3)
        k = np.clip((0.62 - P[..., 2]) / 0.3, 0, 1) * 0.35 * fbm(P, 16, 23)
        return mix(rgb, (0.16, 0.125, 0.08), k), np.zeros(t.shape, np.float32)
    return paint


def gaiter(a, t, P, up):
    z = P[..., 2]
    rgb = cloth(P, up, GAITER, [], 29, 4.0)
    lace = band(np.abs(a) % 3.2, 0, 0.1, 0.05) * (0.5 + 0.5 * np.sign(np.sin(z * 260)))
    rgb *= (1 - 0.45 * lace)[..., None]
    boot = np.clip((0.165 - z) / 0.006, 0, 1)
    return edged(rgb, boot, np.asarray(LEATHER, np.float32) * (0.8 + 0.6 * fbm(P, 30, 5))[..., None], 0.55), np.zeros(z.shape, np.float32)


def boot(a, t, P, up):
    z = P[..., 2]
    v = (0.75 + 0.6 * fbm(P, 28, 41)) * (0.85 + 0.8 * np.clip(up, 0, 1))
    rgb = np.asarray(LEATHER, np.float32) * v[..., None]
    sole = np.clip((0.02 - z) / 0.004, 0, 1)
    rgb = edged(rgb, sole, (0.028, 0.022, 0.018), 0.4)
    toecap = band(P[..., 0], 0.128, 0.134, 0.003)
    return rgb * (1 - 0.4 * toecap)[..., None], np.zeros(z.shape, np.float32)


def hand(a, t, P, up):
    v = 0.92 + 0.14 * fbm(P, 40, 51)
    rgb = np.asarray(SKIN, np.float32) * v[..., None]
    fingers = band(t, 0.45, 1.2, 0.02) * np.clip(np.cos(a * 8) - 0.72, 0, 1) * 3
    return rgb * (1 - 0.5 * np.clip(fingers, 0, 1))[..., None], np.zeros(t.shape, np.float32)


def head(scale, origin):
    def paint(a, t, P, up):
        q = (P - np.asarray(origin, np.float32)) / scale
        x, y, z = q[..., 0], np.abs(q[..., 1]), q[..., 2]
        face = x > 0
        rgb = np.asarray(SKIN, np.float32) * (0.92 + 0.12 * fbm(P, 30, 61))[..., None]
        rgb = mix(rgb, (0.56, 0.27, 0.2), 0.5 * np.exp(-(((y - 0.045) / 0.02) ** 2 + ((z - 0.155) / 0.018) ** 2)) * face)          # cheeks
        stubble = np.clip((0.148 - z) / 0.02, 0, 1) * np.clip((x + 0.02) / 0.03, 0, 1)
        rgb = mix(rgb, (0.25, 0.17, 0.13), 0.38 * stubble)
        rgb = mix(rgb, (0.17, 0.085, 0.06), 0.75 * np.exp(-(((y - 0.031) / 0.017) ** 2 + ((z - 0.197) / 0.011) ** 2)) * face)       # sockets
        rgb = mix(rgb, (0.03, 0.022, 0.02), np.clip((0.0085 - np.hypot(y - 0.031, (z - 0.193) * 1.3)) / 0.003, 0, 1) * face)         # eyes
        rgb = mix(rgb, (0.10, 0.06, 0.035), band(z, 0.208, 0.217, 0.004) * band(y, 0.012, 0.052, 0.006) * face)                     # brows
        rgb = mix(rgb, (0.27, 0.10, 0.085), band(z, 0.1265, 0.133, 0.004) * band(y, 0, 0.026, 0.006) * face)                       # mouth
        rgb *= (1 - 0.35 * np.exp(-((y / 0.017) ** 2 + ((z - 0.149) / 0.007) ** 2)) * face)[..., None]                             # under the nose
        rgb *= (1 + 0.25 * np.exp(-((y / 0.009) ** 2 + ((z - 0.175) / 0.02) ** 2)) * face)[..., None]                              # its bridge
        hair = np.clip((-0.012 - x) / 0.012, 0, 1) * np.clip((z - 0.12) / 0.01, 0, 1)
        rgb = mix(rgb, (0.075, 0.045, 0.026), np.maximum(hair, np.clip((z - 0.255) / 0.01, 0, 1)))
        strap = np.clip((0.007 - np.abs(x - 0.012 - (0.2 - z) * 0.3)) / 0.003, 0, 1) * (z > 0.09) * (z < 0.22)
        rgb = edged(rgb, strap, LEATHER, 0.35, 2)
        return rgb, np.zeros(z.shape, np.float32)
    return paint


def helmet(a, t, P, up):
    """Steel with a stretched net and a worn rim; mask 0.25: the shader paints it in the faction's colour, and takes
    light and shade from the paint's brightness."""
    v = 0.036 + 0.022 * fbm(P, 24, 71)
    net = np.maximum(np.cos(a * 22 + t * 34), np.cos(a * 22 - t * 34))
    v = v * (1 - 0.6 * np.clip((net - 0.88) / 0.08, 0, 1) * band(t, 0.36, 0.95, 0.03))
    rim = band(t, 0.17, 0.25, 0.02)
    v = np.where(t < 0.13, 0.004, v * (1 + 1.1 * rim)) * (0.72 + 0.5 * np.clip(up, 0, 1))
    return np.repeat(v[..., None], 3, 2) * np.asarray((1.0, 1.02, 0.85), np.float32), np.full(t.shape, 0.25, np.float32)


def steel(a, t, P, up):
    v = (0.8 + 0.4 * fbm(P, 30, 81)) * (0.9 + 0.5 * np.clip(up, 0, 1))
    return np.asarray((0.03, 0.03, 0.032), np.float32) * v[..., None], np.zeros(t.shape, np.float32)
