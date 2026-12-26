# operations started, how they end, their lives; share of time with an op; retasks per group and minute (and those from line row to line row); blow meets blow
import json,sys,math
from collections import Counter,defaultdict
def seg(p,a,b):
  dx,dz=b[0]-a[0],b[1]-a[1];l=max(1e-6,dx*dx+dz*dz);t=max(0,min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dz)/l));return math.dist(p,(a[0]+dx*t,a[1]+dz*t))
for F in sys.argv[1:]:
  st={};E=defaultdict(list);on=Counter();looks=Counter();prev={};sw=Counter();gm=0;last=None;T0=None;cent={};meet=[];both=0;nl=0
  for l in open(F):
    if l[:9]!='{"k":"pl"': continue
    r=json.loads(l);s=r['side'];t=r['t']
    if t<20: continue
    looks[s]+=1;o=r['op']
    if o: st[(s,o['id'],o['since'])]=t;on[s]+=1
    if r['end']:
      e=r['end'];E[(s,e['id'],e['at'])]=(e['reason'],e['age'])
    for g in r['g']:
      if len(g)<19 or g[1] not in('infantry','armour'): continue
      gm+=1;k=(s,g[0]);q=prev.get(k)
      if q and q!=g[13]:
        sw['all']+=1
        if q.startswith('hold') and g[13].startswith('hold'): sw['line-line']+=1
        elif {q.split(':')[0],g[13].split(':')[0]}=={'hold','reserve'}: sw['line-reserve']+=1
      prev[k]=g[13]
    A=[g for g in r['g'] if len(g)>=19 and g[13].startswith(('attack','feed'))]
    cent[s]=(t,[(g[0],(g[2],g[3]),(g[9],g[10])) for g in A] if o else [],o and o['id'])
    # my attackers whose way is crossed by attackers of another side coming the other way
    nl+=1
    hit=set()
    for s2,(t2,B,o2) in cent.items():
      if s2==s or t-t2>1.5: continue
      n=sum(1 for g in A if any(math.dist(g_xy(g),b[1])<=250 and math.dist(g_xy(g),b[2])<=250 for b in B)) if False else sum(1 for g in A if any(math.dist((g[2],g[3]),b[1])<=250 and ((g[9]-g[2])*(b[2][0]-b[1][0])+(g[10]-g[3])*(b[2][1]-b[1][1]))<0 for b in B))
      if A and n*2>=len(A): hit.add(s2)
    if hit: both+=1
  life=sorted(a for _,a in E.values());C=Counter(r for r,_ in E.values())
  n=sum(looks.values()); mn=n/60
  print(f"{F}: ops {len(st)} in {mn:.0f} side-min | with an op {100*sum(on.values())/n:.0f}% of looks | ends {dict(C)} median life {life[len(life)//2] if life else 0:.0f} s ({[round(x) for x in life]}) | retasks per group-min {60*sw['all']/gm:.2f} (line-line {60*sw['line-line']/gm:.2f}, line-reserve {60*sw['line-reserve']/gm:.2f}) | blow meets blow {100*both/n:.0f}% of looks")
