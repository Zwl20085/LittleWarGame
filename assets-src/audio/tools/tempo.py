"""Tempo of a music track from its decoded WAV: spectral-flux onset envelope (10 ms hop), tempo by
autocorrelation in 20 s windows (55-190 BPM, octave-folded to 70-160). A track gets a bpm only when
the windows agree (spread <= 2 %) and the beat is clear (peak strength >= 0.2), because the music
deck aligns crossfades to 4-beat bars from the file start: a guessed tempo on rubato music would
misplace them.

    python assets-src/audio/tools/tempo.py <cache.wav> [...]   -> one JSON line per file
"""
import json, sys
import numpy as np
from scipy.io import wavfile
from scipy.signal import stft

HOP = 0.01
WIN = 20.0


def onset_env(x, sr):
    n = int(sr * 0.046)
    _, _, Z = stft(x, sr, nperseg=n, noverlap=n - int(sr * HOP), boundary=None)
    mag = np.log1p(100 * np.abs(Z))
    flux = np.maximum(0, np.diff(mag, axis=1)).sum(axis=0)
    flux -= np.convolve(flux, np.ones(50) / 50, 'same')
    return np.maximum(0, flux)


def window_tempo(e):
    e = e - e.mean()
    ac = np.correlate(e, e, 'full')[len(e) - 1:]
    ac /= ac[0] + 1e-12
    lags = np.arange(len(ac)) * HOP
    ok = (lags >= 60 / 190) & (lags <= 60 / 55)
    i = np.argmax(np.where(ok, ac, -1))
    # parabolic refinement
    if 0 < i < len(ac) - 1:
        a, b, c = ac[i - 1], ac[i], ac[i + 1]
        d = 0.5 * (a - c) / (a - 2 * b + c + 1e-12)
    else:
        d = 0
    bpm = 60 / ((i + d) * HOP)
    while bpm < 70: bpm *= 2
    while bpm > 160: bpm /= 2
    return bpm, float(ac[i])


def main():
    for path in sys.argv[1:]:
        sr, x = wavfile.read(path)
        x = x.astype(np.float32)
        x = x.mean(axis=1) if x.ndim > 1 else x
        e = onset_env(x, sr)
        w = int(WIN / HOP)
        res = [window_tempo(e[s:s + w]) for s in range(0, max(1, len(e) - w + 1), w // 2)]
        bpms = np.array([r[0] for r in res]); st = np.array([r[1] for r in res])
        med = float(np.median(bpms))
        spread = float(np.median(np.abs(bpms - med)) / med)
        strength = float(np.median(st))
        steady = spread <= 0.02 and strength >= 0.2
        print(json.dumps({'file': path, 'bpm': round(med, 1), 'spread': round(spread, 4), 'strength': round(strength, 3), 'windows': len(res), 'steady': steady}))


main()
