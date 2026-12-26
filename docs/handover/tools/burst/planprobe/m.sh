S=/tmp/claude-0/s/975616958453/scratchpad; cd $S/wt-plan
for s in ${SEEDS:-3 7}; do timeout 40 node planprobe/run.mjs march --in $S/base_$s.jsonl --out $S/m1_$s.jsonl --pace 1.6 | grep -E "${G:-operations}" ; python3 planprobe/an.py $S/m1_$s.jsonl 200 | grep -vE "^   \('"; done
