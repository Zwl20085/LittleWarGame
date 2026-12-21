"""Contact sheets for the recorded effects review: one PNG and one HTML page per family under
.probe/5.1/audio/review/. Every candidate take gets a row: waveform (dB envelope and samples),
spectrogram, and its measurements (duration, onsets, pre-roll, tail level at the end, noise
floor, outlier score, flags). Shipped takes are marked SHIP, rejected ones REJECT with the
reason. Input: review/takes.json and review/wav/*.wav written by build.ts.

    python assets-src/audio/tools/sheets.py
"""
import html
import json
import os
from collections import defaultdict

import matplotlib
import numpy as np

matplotlib.use('Agg')
import matplotlib.pyplot as plt  # noqa: E402
from scipy.io import wavfile  # noqa: E402
from scipy.signal import spectrogram  # noqa: E402

REV = os.path.join(os.getcwd(), '.probe/5.1/audio/review')


def load(path: str) -> tuple[int, np.ndarray]:
    sr, x = wavfile.read(path)
    x = x.astype(np.float32) / 32768.0
    return sr, (x.mean(axis=1) if x.ndim > 1 else x)


def label(r: dict) -> str:
    v = r['review']
    state = ('ACCEPT' if r.get('accepted') else 'SHIP') if r['ships'] else 'REJECT'
    s = '%s_%d  %s  %.2fs  onsets %d(+%d?)  pre %.0fms  tail %.0fdB (%+.0f/100ms)  SNR %.0fdB  outl %.1f' % (
        r['id'], r['k'], state, v['seconds'], v['onsets'], v['doubtfulOnsets'], v['preRollMs'], v['tailDb'], v.get('tailSlope', 0), v.get('snrDb', 0), r['outlier'])
    if v.get('loop'):
        lp = v['loop']
        s += '\nloop: range %.1fdB trend %.1fdB/10s centroid %+.0f%%/10s seam jump %.1f step %.1fdB (typ %.1f) period %.2f@%.1fs' % (
            lp['rangeDb'], lp['levelTrend'], 100 * lp['centroidTrend'], lp['seamJump'], lp['seamStepDb'], lp.get('seamTypicalDb', 0), lp['period'], lp['periodLag'])
    s += '\n%s @%.2f-%.2fs  %s' % (r['file'].split('/')[-1][:60], r['t0'], r['t1'], r['endReason'])
    if v['flags']:
        s += '\nFLAGS: ' + ', '.join(v['flags'])
    if r.get('accepted'):
        s += '\naccepted: ' + r['accepted']
    if r.get('note'):
        s += '\n' + r['note'][:110]
    return s


def row(ax_w, ax_s, ax_t, r: dict) -> None:
    sr, x = load(os.path.join(REV, r['wav']))
    t = np.arange(len(x)) / sr
    ax_w.plot(t, x, lw=0.3, color='#345')
    hop = max(1, int(sr * 0.01))
    env = np.sqrt(np.convolve(x * x, np.ones(hop) / hop, 'same')[::hop] + 1e-12)
    ax_w2 = ax_w.twinx()
    ax_w2.plot(np.arange(len(env)) * 0.01, 20 * np.log10(env), lw=0.7, color='#c50')
    ax_w2.set_ylim(-90, 0); ax_w2.tick_params(labelsize=5)
    ax_w.set_ylim(-1, 1); ax_w.set_xlim(0, t[-1] if len(t) else 1); ax_w.tick_params(labelsize=5)
    f, tt, S = spectrogram(x, sr, nperseg=1024, noverlap=768)
    ax_s.pcolormesh(tt, f, 10 * np.log10(S + 1e-14), vmin=-125, vmax=-35, shading='auto', cmap='magma')
    ax_s.set_yscale('symlog', linthresh=500); ax_s.set_ylim(40, 20000); ax_s.tick_params(labelsize=5)
    ax_s.set_xlim(0, t[-1] if len(t) else 1)
    col = ('#060' if not r['review']['flags'] else '#a60') if r['ships'] else '#b00'
    ax_t.axis('off')
    ax_t.text(0, 1, label(r), va='top', fontsize=6.2, family='monospace', color=col, wrap=True)


PAGE = 12


def family_png(fam: str, rs: list, page: int, pages: int) -> str:
    n = len(rs)
    fig = plt.figure(figsize=(17, 1.25 * n + 0.6))
    gs = fig.add_gridspec(n * 2, 3, width_ratios=[2.2, 2.2, 3.2], height_ratios=[1, 1.6] * n, hspace=0.35, wspace=0.12, top=1 - 0.5 / (1.25 * n + 0.6))
    for i, r in enumerate(rs):
        ax_w = fig.add_subplot(gs[2 * i, 0:2])
        ax_s = fig.add_subplot(gs[2 * i + 1, 0:2])
        ax_t = fig.add_subplot(gs[2 * i:2 * i + 2, 2])
        row(ax_w, ax_s, ax_t, r)
    fig.suptitle('%s (page %d/%d): %d takes on this page, %d shipped' % (fam, page, pages, n, sum(1 for r in rs if r['ships'])), fontsize=10, y=1 - 0.15 / (1.25 * n + 0.6))
    name = 'sheet-%s-%d.png' % (fam, page)
    fig.savefig(os.path.join(REV, name), dpi=72, bbox_inches='tight')
    plt.close(fig)
    return name


def family_html(fam: str, rs: list, imgs: list) -> None:
    body = ['<h1>%s</h1><p>%d candidates, %d shipped. Images: %s</p>' % (fam, len(rs), sum(1 for r in rs if r['ships']), ' '.join('<a href="%s">%s</a>' % (i, i) for i in imgs))]
    body.append('<table border=1 cellspacing=0 cellpadding=3><tr><th>take</th><th>state</th><th>s</th><th>onsets</th><th>pre ms</th><th>tail dB (slope/100ms)</th><th>SNR dB</th><th>outlier</th><th>flags</th><th>source @ time</th><th>wav</th></tr>')
    for r in rs:
        v = r['review']
        state = ('ACCEPT' if r.get('accepted') else 'SHIP') if r['ships'] else 'REJECT'
        body.append('<tr style="color:%s"><td>%s_%d</td><td>%s</td><td>%.2f</td><td>%d (+%d?)</td><td>%.0f</td><td>%.0f (%+.0f)</td><td>%.0f</td><td>%.1f</td><td>%s</td><td>%s @%.2f-%.2f %s</td><td><a href="%s">wav</a></td></tr>' % (
            'green' if r['ships'] else 'firebrick', r['id'], r['k'], state, v['seconds'], v['onsets'], v['doubtfulOnsets'], v['preRollMs'], v['tailDb'], v.get('tailSlope', 0), v.get('snrDb', 0), r['outlier'],
            html.escape(', '.join(v['flags']) + ((' | accepted: ' + r['accepted']) if r.get('accepted') else '')), html.escape(r['file'].split('/')[-1]), r['t0'], r['t1'], html.escape(r['endReason']), r['wav']))
    body.append('</table>' + ''.join('<img src="%s" style="max-width:100%%">' % i for i in imgs))
    with open(os.path.join(REV, 'sheet-%s.html' % fam), 'w', encoding='utf8') as fh:
        fh.write('<!doctype html><meta charset="utf-8"><title>%s takes</title><body style="font:12px sans-serif">%s</body>' % (fam, '\n'.join(body)))


def main() -> None:
    rows = json.load(open(os.path.join(REV, 'takes.json'), encoding='utf8'))
    fams = defaultdict(list)
    for r in rows:
        fams[r['family']].append(r)
    index = ['<!doctype html><meta charset="utf-8"><title>audio review</title><body style="font:13px sans-serif"><h1>Recorded effects: contact sheets</h1><ul>']
    for fam, rs in fams.items():
        for old in os.listdir(REV):
            if old.startswith('sheet-%s' % fam) and old.endswith('.png'):
                os.remove(os.path.join(REV, old))
        pages = (len(rs) + PAGE - 1) // PAGE
        imgs = [family_png(fam, rs[i * PAGE:(i + 1) * PAGE], i + 1, pages) for i in range(pages)]
        family_html(fam, rs, imgs)
        index.append('<li><a href="sheet-%s.html">%s</a>: %d candidates, %d shipped</li>' % (fam, fam, len(rs), sum(1 for r in rs if r['ships'])))
        print('sheet', fam, len(rs))
    index.append('</ul>')
    with open(os.path.join(REV, 'index.html'), 'w', encoding='utf8') as fh:
        fh.write('\n'.join(index))


main()
