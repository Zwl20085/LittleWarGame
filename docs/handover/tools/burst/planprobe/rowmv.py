import json,math,sys
from collections import Counter
prev={}; C=Counter(); K=Counter()
for l in open(sys.argv[1]):
    if l[:9]!='{"k":"pl"': continue
    r=json.loads(l)
    hot={s[0] for s in r['st'] if s[7]}
    G={g[0]:g for g in r['g'] if len(g)>13}; p=prev.get(r['side']); prev[r['side']]=(G,hot,{s[0] for s in r['st']},bool(r['op']))
    if r['t']<200 or not p: continue
    for i,g in G.items():
        q=p[0].get(i)
        if not q or not q[13].startswith('hold') or not g[13].startswith('hold') or q[13]==g[13]: continue
        d=math.dist((g[9],g[10]),(q[9],q[10]))
        if d<100: continue
        a=int(q[13][5:]); b=int(g[13][5:])
        k=('from hot ' if a in p[1] else 'from quiet ')+('gone ' if a not in {s[0] for s in r['st']} else 'still-hot ' if a in hot else '')+'-> '+('new hot' if b in hot and b not in p[1] else 'hot' if b in hot else 'new row' if b not in p[2] else 'quiet')
        C[k]+=d;K[k]+=1
print(sys.argv[1].split('/')[-1]); 
for k,v in C.most_common(12): print('  ',k,K[k],round(v/1000,1),'km')
