import json,sys,math
from collections import defaultdict as D
last={};A=D(list);mps={}
for l in open(sys.argv[1]):
    r=json.loads(l)
    if r['k']=='in':
        for g in r['inp']['groups']: mps[(r['side'],g['id'])]=g['mps']
        continue
    if r['t']<200 or int(r['t'])%20: continue
    for g in r['g']:
        if len(g)<6: continue
        k=(r['side'],g[0]); p=last.get(k)
        if p and p[2]=='march' and g[16]=='march' and p[3]==g[6] and r['t']-p[4]<=25: A[(g[1],mps.get(k))].append((math.hypot(p[5]-g[9],p[6]-g[10])*0+math.hypot(p[0]-g[2],p[1]-g[3]))/(r['t']-p[4]))
        last[k]=(g[2],g[3],g[16],g[6],r['t'],g[9],g[10])
for k,v in sorted(A.items(),key=str):
    v.sort(); 
    if len(v)>10: print(k,len(v),'median m/s %.2f mean %.2f'%(v[len(v)//2],sum(v)/len(v)),'ratio %.2f'%(sum(v)/len(v)/k[1]))
