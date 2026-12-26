import json,sys
for f in sys.argv[1:]:
    out={}
    dirs={}
    for l in open(f):
        if l[:9]!='{"k":"pl"': continue
        r=json.loads(l); e=r['end']
        if e: out[(r['side'],e['id'],round(e['at']))]=(e['kind'],e['reason'],round(e['age']))
        d=dirs.setdefault(r['side'],[]); 
        if not d or d[-1]!=r['dir']: d.append(r['dir'])
    from collections import Counter
    print(f.split('/')[-1],len(out),dict(Counter(v[1] for v in out.values())),'median age',sorted(v[2] for v in out.values())[len(out)//2] if out else 0,'directive changes',[len(d)-1 for d in dirs.values()])
