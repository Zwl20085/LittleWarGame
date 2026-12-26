#!/bin/bash
# check3.sh SRC TAG : the three short wars on SRC; FAILS when a side begins more than 5 operations within 60 s, or the same one more than 3 times
S=/tmp/claude-0/s/975616958453/scratchpad; cd $S; bash war3.sh $1 $2 > /dev/null
for i in $(seq 360); do [ -s $2_v7.log ] && [ -s $2_v8.log ] && [ -s $2_7.log ] && break; sleep 5; done
python3 atk.py $2_v7.jsonl $2_v8.jsonl $2_7.jsonl | cut -c1-330
python3 burst.py $2_v7.jsonl $2_v8.jsonl $2_7.jsonl
