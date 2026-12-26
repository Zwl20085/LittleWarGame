import json,sys
P={};seen=set()
for l in open(sys.argv[1]):
  if l[:9]!='{"k":"pl"': continue
  d=json.loads(l); s=d['side']; e=d.get('end'); o=d['op']; p=P.get(s)
  if e and (s,e['at']) not in seen:
    seen.add((s,e['at'])); print('s',s,'  END',e['id'],e['reason'],'at',round(e['at']),'age',round(e['age']),e.get('detail','')[:330])
  if o and (not p or p['since']!=o['since']):
    c={}
    for g in d['g']:
      if len(g)>15 and str(g[13]).startswith('attack'): c[g[4]+'/'+g[5]]=c.get(g[4]+'/'+g[5],0)+1
    print('s',s,'t',d['t'],'CHOSEN',o['id'],'through' if o['th'] else '','en',o['en'],c,'ref',d['ref'][1:5])
  P[s]=o
