import subprocess,re,sys,collections
bad=0
for f in sys.argv[1:]:
    o=subprocess.run(['python3','/tmp/claude-0/s/975616958453/scratchpad/dec.py',f],capture_output=True,text=True).stdout
    T=collections.defaultdict(list)
    for m in re.finditer(r'^s (\d) t ([\d.]+) CHOSEN (\d+)',o,re.M): T[m[1]].append((float(m[2]),m[3]))
    end=max([x[0] for v in T.values() for x in v]+[1])
    for s,v in sorted(T.items()):
        w=max(sum(1 for y in v if x[0]<=y[0]<x[0]+60) for x in v)
        same=max(sum(1 for y in v if x[0]<=y[0]<x[0]+60 and y[1]==x[1]) for x in v)
        b=w>5 or same>3; bad+=b
        print(f"{f} side {s}: {len(v)} operations, {len(v)*60/end:.1f} a minute, most in 60 s {w}, same one {same} {'FAIL' if b else 'ok'}")
print('BURST CHECK', 'FAILED' if bad else 'PASSED'); sys.exit(1 if bad else 0)
