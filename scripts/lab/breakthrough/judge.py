# judge.py BASE STATE [STATE...]   paired by seed, per cell: mean difference +- its standard error for ground held, attackers lost,
# defenders lost; breakthroughs. (j-old as BASE or STATE: the old structure, paired by seed; there BOTH sides run it.)
# CLEAR = more than two errors better in one of them and none more than two errors worse.
# Usage: LAB_JUDGE_ROOT=<folder> python3 scripts/lab/breakthrough/judge.py BASE STATE...
# A state is a folder prefix under ROOT (PREFIX-sK/<cell>/r/results.json); "old" cells are <cell>-old under OLD.
import json,glob,sys,statistics as st,math
import os
ROOT=os.environ.get('LAB_JUDGE_ROOT','.probe')
CELLS=os.environ.get('LAB_JUDGE_CELLS','bt-e3 bt-e4 bt-e3-2to1 bt-e4-2to1').split(); OLD='j-old'; BROKE=650
def load(name,sc):
    if name==OLD and not sc.endswith('-old'): sc+='-old'
    out={}
    for f in sorted(glob.glob(f'{ROOT}/{name}-s*/{sc}/r/results.json')):
        for x in json.load(open(f)):
            for r in x['rs']: out[r['seed']]=r
    return out
M=(('held',lambda r:r['held300'] if r['held300'] is not None else -999,+1),('A lost',lambda r:r['lost'][0],-1),('D lost',lambda r:r['lost'][1],+1))
def line(R):
    h=[M[0][1](r) for r in R.values()]
    return f"n={len(R):2} held {st.mean(h):5.0f} / {st.median(h):5.0f}  broke {sum(x>=BROKE for x in h):2}  lost A {st.mean(r['lost'][0] for r in R.values()):4.1f} D {st.mean(r['lost'][1] for r in R.values()):4.1f}"
def main(base,states):
    for c in CELLS:
        B=load(base,c); O=load(OLD,c+'-old')
        print(f'== {c}')
        if O: print(f'  {"old structure":14} {line(O)}')
        if not B: print('  base: no results'); continue
        print(f'  {base:14} {line(B)}')
        for s in states:
            R=load(s,c); seeds=sorted(set(R)&set(B))
            if len(seeds)<2: print(f'  {s:14} no results'); continue
            out=[]; good=bad=False
            for name,f,sign in M:
                d=[f(R[k])-f(B[k]) for k in seeds]; m=st.mean(d); se=st.stdev(d)/math.sqrt(len(d))
                z=sign*m/se if se>0 else 0
                good|=z>2; bad|=z<-2
                out.append(f'{name} {m:+6.1f} +-{se:5.1f}{"*" if abs(z)>2 else " "}')
            print(f'  {s:14} {line(R)} | paired on {len(seeds)}: '+'  '.join(out)+f'  -> {"CLEAR better" if good and not bad else "clearly worse" if bad and not good else "mixed" if good and bad else "not clear"}')
if __name__=='__main__': main(sys.argv[1],sys.argv[2:])
