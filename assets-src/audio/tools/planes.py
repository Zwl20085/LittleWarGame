"""6.1 aircraft engines (engPlane), made from two recorded engine loops that already ship: the M4's radial, which was an
aircraft engine to begin with, runs faster for the attacker, and an army truck's for the light machine; the beat of the propeller is laid over.
Run from the repository root (needs numpy, ffmpeg):  python3 assets-src/audio/tools/planes.py
Then add the two takes to public/assets/audio/manifest.json with the source of the loop they come from.
"""
import subprocess
import numpy as np

SR = 48000
DIR = 'public/assets/audio/sfx/'
# out, loop it is made of, playback rate, blades a second, depth of the beat, low cut (Hz)
JOBS = [('engPlane_0.ogg', 'engTruck_1.ogg', 1.55, 38, 0.30, 70), ('engPlane_1.ogg', 'engTankIdle_1.ogg', 2.1, 33, 0.38, 55)]


def read(f):
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', DIR + f, '-f', 'f32le', '-ac', '1', '-ar', str(SR), '-'], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.float32).astype(np.float64)


for out, src, rate, blades, depth, low in JOBS:
    a = read(src)
    want = 5 * SR
    x = np.arange(want + SR // 2) * rate
    b = np.interp(x % len(a), np.arange(len(a) + 1), np.append(a, a[0]))  # the loop is sealed: it may be read round and round
    # seal the new one: its end runs over into its start
    n = SR // 2
    k = np.linspace(0, np.pi / 2, n)
    c = b[:want].copy()
    c[:n] = b[:n] * np.sin(k) + b[want:want + n] * np.cos(k)
    f = np.fft.rfft(c)
    hz = np.fft.rfftfreq(want, 1 / SR)
    c = np.fft.irfft(f * (hz / np.hypot(hz, low)) / np.sqrt(1 + (hz / 4200) ** 2), want)
    # a slow breathing evens the loudness out before the beat goes on
    env = np.sqrt(np.convolve(np.tile(c * c, 3), np.hanning(SR // 4) / np.hanning(SR // 4).sum(), 'same')[want:2 * want])
    c = c / np.maximum(env, env.mean() * 0.2)
    t = np.arange(want) / SR
    blade = 2 * np.pi * blades * t  # (a whole number of turns in the five seconds)
    c *= 1 - depth + depth * np.sin(blade) + 0.5 * depth * np.sin(2 * blade + 0.6)
    c *= 1 + 0.07 * np.sin(2 * np.pi * 0.6 * t)
    r = np.sqrt(np.mean(a * a))
    c *= r / np.sqrt(np.mean(c * c))
    c = np.tanh(c / 0.9) * 0.9
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f32le', '-ac', '1', '-ar', str(SR), '-i', '-', '-c:a', 'libopus', '-b:a', '64k', DIR + out], input=c.astype(np.float32).tobytes(), check=True)
    print(out, 'rms %.3f peak %.3f' % (np.sqrt(np.mean(c * c)), np.abs(c).max()))
