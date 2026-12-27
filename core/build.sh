#!/bin/sh
# src/sim -> Rust -> wasm.
set -e
cd "$(dirname "$0")/.."
[ "$1" = keep ] || node core/compile.mjs
cd core/rust && RUSTFLAGS="-C target-feature=+simd128,+bulk-memory -C link-arg=--export=__stack_pointer" cargo build --profile ${PROFILE:-release} --target wasm32-unknown-unknown
