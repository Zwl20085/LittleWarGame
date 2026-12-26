import json,sys,math
from collections import defaultdict as D
T0=float(sys.argv[2]) if len(sys.argv)>2 else 200
def cls(k):
    r=k.split(':')[0]
    return r+(':on' if k.endswith(':on') else '')
seq=D(list); 
for l in open(sys.argv[1]):
    if not l.startswith('{"k":"pl"'): continue
    r=json.loads(l); seq[r['side']].append(r)
N=dict(id=0,kind=1,x=2,z=3,st=4,why=5,tid=6,rev=7,tk=8,ax=9,az=10,len=11,dep=12,key=13,pw=14,w=15,ph=16,way=17,n=18)
march=D(float); tot=D(float); allm=allt=0
legs=[]; ops=[]
for side,rs in seq.items():
    cur={}; prevop=None
    for i,r in enumerate(rs):
        dt=(rs[i+1]['t']-r['t']) if i+1<len(rs) else 1
        t=r['t']; G=[g for g in r['g'] if len(g)>5]
        op=r['op']; oid=op and (op['id'],op['since'])
        for g in G:
            v=lambda k:g[N[k]]
            if v('kind') not in('infantry','armour'): continue
            k=cls(v('key'))
            d=math.hypot(v('x')-v('ax'),v('z')-v('az'))
            onmarch=v('ph') in('march',) and v('st')=='moving'
            if t>=T0:
                tot[k]+=dt; allt+=dt
                if v('st')=='moving': allm+=dt
                if onmarch: march[k]+=dt
            c=cur.get(v('id'))
            jump=c and (c['tid']!=v('tid') or math.hypot(c['ax']-v('ax'),c['az']-v('az'))>250)
            if c is None or jump:
                if c and c['open']:
                    c['open']=False; c['end']='redirect'; c['t1']=t; c['to']=k; c['tokey']=v('key'); c['d1']=math.hypot(v('x')-c['ax'],v('z')-c['az']); c['opchg']=oid!=c['op']; c['fin']=(r['end'] or {}).get('reason') if oid!=c['op'] else ''
                    c['same']=c['tid']==v('tid')
                # swap test
                best=0;who=None
                for h in G:
                    if h is g or h[N['kind']]!=v('kind') or h[4] in('spent','cut'): continue
                    if h[N['key']]==v('key') : continue
                    dh=math.hypot(h[2]-h[N['ax']],h[3]-h[N['az']])
                    now=d+dh; sw=math.hypot(h[2]-v('ax'),h[3]-v('az'))+math.hypot(v('x')-h[N['ax']],v('z')-h[N['az']])
                    if now-sw>best: best=now-sw; who=h[N['key']]
                c=dict(side=side,g=v('id'),kind=v('kind'),tid=v('tid'),t0=t,ax=v('ax'),az=v('az'),d0=d,way=v('way'),k=k,key=v('key'),pk=cls(c['key']) if c else '-',swap=best,who=who,op=oid,open=True,end='war end',t1=None,m=0,pw=v('pw'),x0=v('x'),z0=v('z'))
                cur[v('id')]=c; legs.append(c)
            if c['open']:
                if onmarch: c['m']+=dt
                c['ax'],c['az']=v('ax'),v('az')
                if v('st') in('ready','engaged','done') or (v('ph') not in('march',) and d<max(200,v('len')/2+v('dep'))):
                    c['open']=False;c['end']='arrived';c['t1']=t
                elif v('st') in('spent','cut','blocked') : c['open']=False;c['end']=v('st');c['t1']=t
print(f"fit field groups from t={T0:.0f}: moving {allm/allt:.0%} of group time, in march phase {sum(march.values())/allt:.0%}")
print("march phase by task: "+' | '.join(f"{k} {march[k]/tot[k]:.0%} of {tot[k]/allt:.0%}" for k in sorted(tot,key=lambda k:-tot[k])))
L=[c for c in legs if c['t0']>=T0-50 and c['m']>0]; M=sum(c['m'] for c in L)
def med(a): a=sorted(a); return a[len(a)//2] if a else 0
print(f"legs with a march {len(L)}, march group-s {M:.0f}; d0 median {med([c['d0'] for c in L]):.0f} m, way/straight median {med([c['way']/c['d0'] for c in L if c['way']>0 and c['d0']>300]):.2f}, share way>1.5x {sum(c['way']>1.5*c['d0'] for c in L if c['d0']>300)/max(1,sum(c['d0']>300 for c in L)):.0%}")
E=D(lambda:[0,0.])
for c in L: E[c['end']][0]+=1;E[c['end']][1]+=c['m']
print("ends: "+' | '.join(f"{k} {n} legs {m/M:.0%} of the march time" for k,(n,m) in E.items()))
def cause(c):
    if c['end']=='redirect': pre='c redirected'
    else: pre='kept'
    if c['d0']<=450: a='near(<450 m)'
    elif c['swap']>300: a='a: a swap with '+cls(c['who'])+' saves >300 m'
    else: a='b: nobody nearer'
    return pre,a
C=D(lambda:[0,0.])
for c in L:
    p,a=cause(c); 
    for k in ((p,a.split(' swap')[0]),('hold (d)' if c['k']=='hold' else c['k'],a.split(':')[0])): C[k][0]+=1;C[k][1]+=c['m']
for k,(n,m) in sorted(C.items(),key=lambda x:-x[1][1]): print(f"   {k}: {n} legs {m/M:.0%}")
print("redirects before arrival (from > to, operation changed?):")
R=D(lambda:[0,0.])
for c in L:
    if c['end']=='redirect': k=f"{c['k']} > {c['to']}{' same task, ground jumped' if c['same'] else ''}{' (op '+str(c['fin'])+')' if c['opchg'] else ''}"; R[k][0]+=1;R[k][1]+=c['m']
for k,(n,m) in sorted(R.items(),key=lambda x:-x[1][1])[:22]: print(f"   {k}: {n} legs {m/M:.0%}")
