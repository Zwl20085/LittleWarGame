# Rust 核心试点（不进游戏，不进试玩包）

问题：把模拟的一部分移到 Rust（WebAssembly），单核能快多少，结果能不能和 TypeScript 完全一样。

- `rust-core/`：移动、列队跟随、部队间避让、桥面限位（`movement.rs`），邻近查询（`spatial.rs`），寻路（`path.rs`）。
- `bench.ts`：在真实战局里把同样的状态和调用交给两边，逐位比较结果并计时。
- 运行：`pilot/build.sh`，再 `node /tmp/pilot.mjs <种子> <分钟> <army_scale> [势力数]`（在仓库根目录）。需要 `cargo` 和 `wasm32-unknown-unknown`。

没有移植的部分：规划路线的决定（`moveTo` 的上层）、过桥排队、上下车、绕墙、目标状态。需要它们的部队这一步在两边都不动，不计时（约占 10%，行军中的部队约 14%）。

`sin`、`cos`、`hypot` 从宿主取：V8 和 Rust 的实现末位有时不同（`sin`、`cos` 约 1% 的参数），会让战局分叉。

为核对加了三个只读出口：`movement.heldSince`、`arbiterInfo` 的 `side` 和 `passedSide`。决定不移植时，连同本目录一起删掉。
