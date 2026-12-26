import json,math,sys
from collections import Counter
# why is a holder in march: how did he come to it (previous key at start of the march), how long, how far, and does centre approach?
for f in sys.argv[1:]:
    prev={}; C=Counter(); N=Counter(); start={}
    for l in open(f):
        if l[:9]!='{"k":"pl"': continue
        r=json.loads(l)
        for g in r['g']:
            if len(g)<=13: continue
            k=(r['side'],g[0]); p=prev.get(k); prev[k]=g
            if r['t']<200 or g[1]!='infantry': continue
            if not g[13].startswith('hold') : start.pop(k,None); continue
            if g[16]!='march': start.pop(k,None); continue
            if k not in start:
                if not p: why='first'
                elif not p[13].startswith('hold'): why='from '+p[13].split(':')[0]
                elif p[6]!=g[6]: why='hold: new number'
                elif p[7]!=g[7]: why='hold: revision, '+('same row' if p[13]==g[13] else 'other row')
                else: why='hold: same task, phase '+p[16]
                start[k]=why; N[why]+=1
            C[start[k]]+=1
    T=sum(C.values()); print(f.split('/')[-1],T,[(k,N[k],f'{v/T:.0%}',round(v/N[k])) for k,v in C.most_common(9)])
