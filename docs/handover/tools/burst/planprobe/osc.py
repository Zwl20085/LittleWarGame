import json,math,sys
from collections import Counter,defaultdict
f=sys.argv[1]; t0=float(sys.argv[2]) if len(sys.argv)>2 else 200
prev={}; ex=[]; km=Counter(); n=Counter(); last={}; T=0
for l in open(f):
    if l[:9]!='{"k":"pl"': continue
    r=json.loads(l); T=r['t']
    if r['t']<t0: continue
    for g in r['g']:
        if len(g)<=13: continue
        k=(r['side'],g[0]); p=prev.get(k); prev[k]=g
        if not p or not p[13].startswith('hold') or not g[13].startswith('hold'): continue
        d=math.dist((g[9],g[10]),(p[9],p[10]))
        if d<100: continue
        c='same row' if p[13]==g[13] else 'other row'
        # back within 60 m of a middle it had in the last 30 s?
        h=last.setdefault(k,[]); back=any(r['t']-t<30 and math.dist(q,(g[9],g[10]))<60 for t,q in h); h.append((r['t'],(p[9],p[10])))
        c+=' BACK' if back else ''
        km[c]+=d; n[c]+=1
print(f.split('/')[-1],'t',T,{k:(n[k],round(v/1000)) for k,v in km.most_common()})
