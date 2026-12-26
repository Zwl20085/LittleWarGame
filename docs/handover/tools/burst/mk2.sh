# mk2.sh SRCROOT DIR
set -e; S=/tmp/claude-0/s/975616958453/scratchpad; cd $S; rm -rf $2; mkdir $2; cp -r $1/src $1/docs $1/scripts $1/package.json $1/tsconfig.json $2/; ln -s /home/user/LittleWarGame/node_modules $2/node_modules; mkdir $2/planprobe; cp planprobe_keep/war.ts planprobe_keep/war1.ts planprobe_keep/h.py planprobe_keep/run.mjs $2/planprobe/
python3 - $2 <<'P'
import sys; sys.path.insert(0,'/tmp/claude-0/s/975616958453/scratchpad'); from ed import ed
f='/tmp/claude-0/s/975616958453/scratchpad/'+sys.argv[1]+'/src/sim/groups/forcePlanInput.ts'
ed(f,[("  const plan = planForce(inp, m);","  const hk = (globalThis as any).__PLAN; hk?.pre(world, f, inp, m);\n  const plan = planForce(inp, m);\n  hk?.post(world, f, inp, m, plan);")])
P
