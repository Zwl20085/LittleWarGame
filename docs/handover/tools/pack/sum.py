import gzip,json,sys,re,collections
d=json.load(gzip.open(sys.argv[1]))
for w in d['wars']:
    print('==',w['id'],w['endS'])
    print(' units/mean ms per 5 min',[(m['units'],m['mean']) for m in w['perMinute'][4::5]])
    ev=collections.Counter()
    for t,e in w['events']:
        e=re.sub(r'#\d+|obj_\d+|\d+ s','',e); ev[re.sub(r'\b[IV]+\b','X',e).strip()]+=1
    print(' ',ev.most_common(22))
    print('  key',[ (t,e) for t,e in w['events'] if 'out' in e or 'pact' in e][:30])
    for i,r in enumerate(w['rows']):
        def av(f,a=300): 
            x=[f(q) for q in r if q['t']>=a]; return round(sum(x)/max(1,len(x)),2)
        z=r[-1]
        print('  side',i,'last t',z['t'],'places',[q['places'] for q in r[19::20]],'worth k',[round(q['worth']/1000) for q in r[19::20]],'pop/cap',[f"{q['pop'][0]}/{q['pop'][2]}" for q in r[19::40]],'P',[q['p'] for q in r[19::40]],'M',[q['m'] for q in r[19::40]],
          '| attack',av(lambda q:q['attack']),'ready',av(lambda q:q['ready']),'stuck%',round(100*av(lambda q:q['stuck']/max(1,sum(q['have'].values()))),1),'nearhome%',round(100*av(lambda q:q['nearHome']/max(1,sum(q['have'].values())))),'nogroup',av(lambda q:q['noGroup']),'dry',av(lambda q:q['dry']),'firing%',round(100*av(lambda q:q['firing']/max(1,sum(q['have'].values())))),'lost/made',z['lost'],z['made'],
          'end army',{k:f"{z['have'].get(k,0)}/{z['plan'].get(k,'-')}" for k in ['infantry','mg','at_gun','mortar','engineer','light_tank','medium_tank','heavy_tank','howitzer','supply_truck']})
