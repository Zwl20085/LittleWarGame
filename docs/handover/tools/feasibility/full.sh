#!/bin/bash
# full.sh SEED SECS NAME : plays the war, asks both probes, ends the process
cd "$(dirname "$0")"; ./start.sh $1 $2 $3; ./both.sh $3; touch $3.quit; sleep 2; rm -f $3.quit
