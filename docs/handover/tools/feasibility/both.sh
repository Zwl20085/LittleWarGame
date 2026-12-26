#!/bin/bash
cd "$(dirname "$0")"; ./ask.sh $1 kern/bench.js; ./ask.sh $1 split.js; ./ask.sh $1 look.js
