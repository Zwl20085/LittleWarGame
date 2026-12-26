import sys
def ed(path, pairs):
    s=open(path).read()
    for a,b in pairs:
        n=s.count(a)
        if n!=1: print('!!',n,path,a[:90]); continue
        s=s.replace(a,b)
    open(path,'w').write(s)
