#!/bin/sh
# Runs one of the checks beside this file: core/run.sh checkmap 6
cd "$(dirname "$0")/.."
n=$1; shift
npx esbuild core/$n.ts --bundle --platform=node --format=esm --outfile=node_modules/.cache/core-$n.mjs --log-level=error && node --stack-size=4000 --enable-source-maps node_modules/.cache/core-$n.mjs "$@"
