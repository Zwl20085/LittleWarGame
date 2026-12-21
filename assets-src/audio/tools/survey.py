"""Draw the raw-reel survey: one strip per raw file (spectrogram, waveform envelope, detected
events shaded with their index and flags, speech regions in magenta, steady tones in cyan).

    python -I assets-src/audio/tools/survey.py [substring ...]
Reads .probe/5.1/audio/review/survey/survey.json and the decode cache (float WAV, 48 kHz).
"""
import hashlib, json, os, re, sys
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from scipy.io import wavfile
from scipy.signal import spectrogram

ROOT = os.getcwd()
OUT = os.path.join(ROOT, '.probe/5.1/audio/review/survey')
CACHE = os.path.join(ROOT, 'assets-src/audio/raw/_cache')


def load(path):
    key = hashlib.sha1(path.encode('utf8')).hexdigest()[:16]
    sr, x = wavfile.read(os.path.join(CACHE, key + '.wav'))
    x = x.astype(np.float32)
    return sr, (x.mean(axis=1) if x.ndim > 1 else x)


def flags(e):
    f = []
    if e['onsets'] > 1: f.append('%dx' % e['onsets'])
    if e['doubt']: f.append('d')
    if e['speech'] > 0: f.append('SP')
    if e['tones']: f.append('T')
    if e['outlier'] > 2.5: f.append('O')
    return f


def draw(path, info):
    sr, x = load(path)
    dur = len(x) / sr
    w = min(30, max(10, dur * 0.35))
    fig, ax = plt.subplots(2, 1, figsize=(w, 3.6), sharex=True, gridspec_kw={'height_ratios': [1, 2.2]})
    hop = int(sr * 0.01)
    env = np.sqrt(np.convolve(x * x, np.ones(hop) / hop, 'same')[::hop] + 1e-12)
    ax[0].plot(np.arange(len(env)) * 0.01, 20 * np.log10(env), lw=0.4, color='k')
    ax[0].set_ylim(info['floorDb'] - 6, 0)
    f, t, S = spectrogram(x, sr, nperseg=1024, noverlap=512)
    ax[1].pcolormesh(t, f, 10 * np.log10(S + 1e-14), vmin=-120, vmax=-40, shading='auto', cmap='magma')
    ax[1].set_yscale('symlog', linthresh=500); ax[1].set_ylim(40, 20000)
    for e in info['events']:
        fl = flags(e)
        col = 'lime' if not fl else ('orange' if fl == ['d'] or fl == ['O'] else 'red')
        for a in ax: a.axvspan(e['start'], e['end'], color=col, alpha=0.12)
        ax[0].text(e['start'], -3, '%d %s' % (e['i'], ' '.join(fl)), fontsize=7, color=col if col != 'lime' else 'green', va='top')
    for t0, t1 in info['speech']: ax[0].axvspan(t0, t1, ymin=0, ymax=0.12, color='magenta', alpha=0.8)
    for t0, t1, hz in info['tones']: ax[1].plot([t0, t1], [hz, hz], color='cyan', lw=2)
    ax[1].set_xlim(0, dur); ax[1].set_xlabel('s')
    fig.suptitle('%s  floor %.0f dB' % (path.split('/')[-1], info['floorDb']), fontsize=9)
    fig.tight_layout()
    name = re.sub(r'[^A-Za-z0-9_-]+', '_', path.split('/')[-1].rsplit('.', 1)[0])
    fig.savefig(os.path.join(OUT, name + '.png'), dpi=55)
    plt.close(fig)


def main():
    data = json.load(open(os.path.join(OUT, 'survey.json'), encoding='utf8'))
    subs = sys.argv[1:]
    for path, info in data.items():
        if subs and not any(s in path for s in subs): continue
        draw(path, info)
        print('drew', path)


main()
