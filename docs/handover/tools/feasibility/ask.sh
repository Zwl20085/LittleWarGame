#!/bin/bash
# ask.sh NAME FILE : runs a probe in the idle process
cd "$(dirname "$0")"; rm -f $1.out; cp $2 $1.in2; mv $1.in2 $1.in; for i in $(seq 600); do [ -f $1.out ] && { cp $1.out $2.$1.txt; exit; }; sleep 0.5; done
