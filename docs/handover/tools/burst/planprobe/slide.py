import json,sys,math
from collections import defaultdict as D
seq=D(list)
for l in open(sys.argv[1]):
    if l.startswith('{"k":"pl"'):
        r=json.loads(l); 
        if r['t']>195: seq[r['side']].append(r)
C=D(lambda:[0,0.]); shown=0
for side,rs in seq.items():
    p=None
    for r in rs:
        G={g[0]:g for g in r['g'] if len(g)>5}
        H={i:g for i,g in G.items() if g[13].startswith('hold')}
        if p:
            pH={i:g for i,g in p[0].items() if g[13].startswith('hold')}
            come=set(H)-set(pH); left=set(pH)-set(H)
            pst={s[0]:s for s in p[1]['st']}; st={s[0]:s for s in r['st']}
            cut=set(st)!=set(pst); 
            hot=[s for s in st if s in pst and st[s][7]!=pst[s][7]]
            floor=sum(abs(st[s][6]-pst[s][6]) for s in st if s in pst)
            big=[]
            for i in set(H)&set(pH):
                if H[i][6]!=pH[i][6]: continue
                m=math.hypot(H[i][9]-pH[i][9],H[i][10]-pH[i][10])
                if m<25: continue
                k=('come/left' if come or left else 'no change of who')+(' + recut' if cut else '')+(' + attacked mark' if hot else '')+(' + op' if (r['op'] or {}).get('since')!=(p[1]['op'] or {}).get('since') else '')
                C[k][0]+=1;C[k][1]+=m; big.append((i,round(m),H[i][13]==pH[i][13]))
            if sum(b[1] for b in big)>1500 and shown<14: shown+=1; print(side,r['t'],'came',come,'left',left,'recut',sorted(set(st)-set(pst)),sorted(set(pst)-set(st)),'hot',hot,'holders',len(H),big)
        p=(G,r)
T=sum(v[1] for v in C.values())
for k,(n,m) in sorted(C.items(),key=lambda x:-x[1][1]): print(f"{k}: {n} moves, {m:.0f} m ({m/T:.0%})")
