import json,sys
from collections import Counter
for l in open(sys.argv[1]):
    if l[:9]!='{"k":"pl"': continue
    r=json.loads(l)
    if r['side']==0 and int(r['t'])%25==0:
        C=Counter(g[13].split(':')[0]+(':-1' if g[13]=='hold:-1' else '') for g in r['g'] if len(g)>13)
        print(r['t'],r['dir'],r['idle'],dict(C),[ (s[0],s[5],s[6],s[7],s[8]) for s in r['st']])
