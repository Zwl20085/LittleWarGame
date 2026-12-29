# Rust 核心

规则只写在 `src/sim`（TypeScript）。`core/compiler` 把它整个转成 Rust，再编译成 WebAssembly，游戏的两个 worker（`src/core/sim.worker.ts`、`staff.worker.ts`，都由页面启动：6.3.4 里由 worker 再启动的 worker 在桌面版没有加载出来）跑的就是它。不带画面的整局测试 `npm run quickwar` 也跑它（观察者 `scripts/quickwar/watched.ts` 一起转成 Rust；`--set`／`--ab` 改到规则里的表、`--fires`、`--profile` 时用 TypeScript）。测试、其他实验室和画面线程的镜像仍直接用 TypeScript，两边逐位相同。四方战局每个 tick 的时间约为原来的 0.6 倍。

- `npm run dev`、`npm run build` 会在规则变了之后自动重新编译（约两分钟，结果存在 `node_modules/.cache/core`）。构建的机器要有 Rust（rustup）；玩家不需要。
- `npm run core:check`：转换、编译，再开两局边随机下命令边逐 tick 比较。更长的比较：`core/run.sh checkwar 秒 方数 种子 medium|large open|fog`，环境变量见文件开头。
- 与外面的边界是 `src/sim/war.ts` 里的函数，加上不带画面时的观察者 `scripts/quickwar/watched.ts`。观察者连同 `scripts/quickwar/probe.ts`、`scripts/lab/record/record.ts`、`recorder.ts` 也编进游戏用的核心：改这四个文件同样要跑 `npm run core:check`，转换不了游戏就构建不出来。新的入口加在那里、`core/compiler/main.ts` 的 `ENTRIES` 和 `core/rust/src/lib.rs` 的 `run`。

## 写规则时要避开的写法

转换器遇到不会的写法会报错并指出位置，下面几种最常见：

- 用 `=== undefined` 和 `=== null` 区分两种意思。在 Rust 里都是“没有”；改用 `.has(key)` 或另起一个字段。返回 `null` 的拿去和 `undefined` 比（或反过来）也会报错：那在 TypeScript 里永远是同一个答案，在 Rust 里却不是。
- `Object.assign(a, b)`：`b` 要是完整的对象，它没有的字段在 `a` 上会一起清掉。来源是 `Partial` 会报错。展开 `{ ...a, ...b }` 时 `b` 里为 `undefined` 的字段不盖掉 `a` 的值，要清掉就单独写 `k: undefined`。
- 用变量当字段名的解构和字面量（`{ [k]: v }`、`const { [k]: _, ...rest } = x`）；复制后 `delete`，或把几种情况写开。
- 函数的类型说一定有值，实际可能没有（例如查表 `TABLE[id]` 却返回 `X`）。TypeScript 里悄悄得到 `undefined`，Rust 里会报错停下；把返回类型写成 `X | undefined`，或先问 `id in TABLE`。
- 直接把 `条件 ? 某对象 : undefined` 传给参数，而参数的类型比这个对象的字段少，函数又要改它：在 Rust 里传过去的是一份抄件，原件不变，也不报错（`core:check` 会比出来）。先 `const x = 条件 ? 某对象 : undefined`，再传 `x`。
- 正则和字符串只支持用到过的几种；少了就在 `core/compiler/lib.ts` 和 `core/rust/src/rt` 加。
