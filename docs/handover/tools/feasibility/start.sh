#!/bin/bash
# start.sh SEED SECS NAME : plays the war inside the slot, then leaves the process idle outside it
cd "$(dirname "$0")"; rm -f $3.ready; setsid nohup node --expose-gc srv.mjs $1 $2 $3 > $3.log 2>&1 < /dev/null 9>&- & p=$!; cd "$(dirname "$0")"; echo $p > $3.pid
while [ ! -f $3.ready ] && kill -0 $p 2>/dev/null; do sleep 1; done
