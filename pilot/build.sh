#!/bin/sh
# Builds the Rust core and the check that runs it against the TypeScript sim (output: $1, default /tmp/pilot.mjs).
set -e
cd "$(dirname "$0")/.."
(cd pilot/rust-core && RUSTFLAGS="-C target-feature=+simd128,+bulk-memory" cargo build --release --target wasm32-unknown-unknown)
npx esbuild pilot/bench.ts --bundle --platform=node --format=esm --outfile="${1:-/tmp/pilot.mjs}" --log-level=error
