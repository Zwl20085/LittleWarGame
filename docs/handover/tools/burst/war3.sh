# war3.sh SRC TAG : three wars
S=/tmp/claude-0/s/975616958453/scratchpad; cd $S; bash mk2.sh $S/$1 wt-P$2 | tail -1; python3 planprobe_keep/patch_map.py wt-P$2 | tail -1
q(){ (cd wt-P$2; SHORT=1 setsid nohup ../slot node planprobe/run.mjs war1 --map "{\"mapId\":\"$3\",\"factions\":$4}" --seed $5 --until $6 --out ../$2_$7.jsonl > ../$2_$7.log 2>&1 < /dev/null &) ; }
q $1 $2 greystone_pinecreek 2 7 480 v7; q $1 $2 greystone_pinecreek 2 8 480 v8; q $1 $2 four_cities 4 7 300 7
