import gzip,json,os,sys
d=json.load(gzip.open(sys.argv[1])); o=sys.argv[2]; os.makedirs(o,exist_ok=True)
print({k:v for k,v in d.items() if k!='files'})
for k,v in d['files'].items(): open(os.path.join(o,os.path.basename(k)),'w').write(v)
