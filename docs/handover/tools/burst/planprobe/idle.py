import json,sys
from collections import Counter
for f in sys.argv[1:]:
    c=Counter(); n=0; opt=Counter(); L=Counter(); hot=0
    for l in open(f):
        if l[:9]=='{"k":"in"':
            r=json.loads(l)
            if r['t']>200: opt[min(12,len(r['inp']['options']))]+=1
            continue
        if l[:9]!='{"k":"pl"': continue
        r=json.loads(l)
        if r['t']<200: continue
        n+=1; c['OP' if r['op'] else (r['idle'] or '?')]+=1
        for g in r['g']:
            if len(g)>13: L[g[13].split(':')[0]]+=g[15]
        hot+=sum(s[7] for s in r['st'])
    T=sum(L.values())
    print(f.split('/')[-1],{k:round(v/n,2) for k,v in c.items()},'options',sorted(opt.items()),'hot/look',round(hot/n,1)); print('   ',{k:round(v/T,2) for k,v in L.most_common(12)})
