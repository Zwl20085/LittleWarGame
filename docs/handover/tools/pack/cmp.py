import gzip,json,sys,re,collections
A,B=[{w['id']:w for w in json.load(gzip.open(p))['wars']} for p in sys.argv[1:3]]
def hold(k):return k.split('/')[0]
for k in B:
  for nm,W in(('old',A.get(k)),('new',B[k])):
    if not W: continue
    pm=W['perMinute']; print('==',k,nm,'min:units/ms/works',[(m['minute'],m['units'],m['mean'],m.get('works')) for m in pm[4::5]])
    en=collections.Counter(); beg=0; per=collections.Counter()
    for t,e in W['events']:
      if 'begun' in e and 'attack' in e: beg+=1; per[(e.split()[0],int(t//60))]+=1; 
      m=re.search(r'ended: ([^,]+), after (\d+)',e)
      if m: en[m[1]]+=1
      if 'envelop' in e: en['ENVELOP begun']+=1
    print('  ops',beg,dict(en),'max/min',max(per.values(),default=0))
    P=[(t,e) for t,e in W['events'] if 'pact' in e or ' out' in e]; print('  pact/out',P[:12])
    for i,r in enumerate(W['rows']):
      T=collections.Counter()
      for q in r:
        if q['t']>=300:
          for a,n in q['tasks'].items(): T[a]+=n
      s=sum(T.values()) or 1; G=collections.Counter()
      for a,n in T.items(): G[a.split('/')[-1]]+=n
      K=collections.Counter()
      for a,n in T.items(): K[a.split('/')[0]]+=n
      z=r[-1]; print('  s',i,'t',z['t'],'places',[q['places'] for q in r[19::20]],'worth',[round(q['worth']/1000) for q in r[19::20]],'lost/made',z['lost'],z['made'],'state%',{a:round(100*n/s) for a,n in G.most_common(7)},'task%',{a:round(100*n/s) for a,n in K.most_common(7)},'P/M end',z['p'],z['m'])
