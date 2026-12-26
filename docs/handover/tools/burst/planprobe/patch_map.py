import sys
f=sys.argv[1]+'/planprobe/war1.ts'; s=open(f).read()
s=s.replace("  if (w.time >= next) {\n    next += 5;","  if (w.time >= next) {\n    if (Math.round(next) % 50 === 0) buf.push(JSON.stringify({ k: 'map', t: Math.round(w.time), u: w.aliveUnits.filter((u) => u.primary !== null).map((u) => [u.owner, Math.round(u.pos.x), Math.round(u.pos.z), u.def.costP + u.def.costM]), f: w.fronts?.length }));\n    next += 5;",1)
open(f,'w').write(s)
