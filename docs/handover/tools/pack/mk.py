import json,sys
P=sys.argv[1];J=[]
for f in sys.argv[2:]:
    for l in open(f):
        p=[x.strip() for x in l.split('|')]
        if len(p)<4: continue
        a=p[1].split(); J.append(dict(file=p[0],args=a,out=a[-1],min=int(p[2].split()[0]),about=p[3]))
J.sort(key=lambda j:-j['min'])
assert len({j['out'] for j in J})==len(J)
json.dump(J,open(P+'/jobs.json','w'),ensure_ascii=False,indent=1); print(len(J),sum(j['min'] for j in J))
