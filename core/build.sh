#!/bin/sh
# src/sim -> Rust -> wasm.
set -e
cd "$(dirname "$0")/.."
[ "$1" = keep ] || node core/compile.mjs
cd core/rust && RUSTFLAGS="-C target-feature=+simd128,+bulk-memory" cargo build --release --target wasm32-unknown-unknown
