# 6.0 交接（2026-12-26）

上一个会话停在这里，工作交给一个新的 project。**先读这一页，再按 [WORK_PACKAGES.md](./WORK_PACKAGES.md) 逐包做。**

- 分支：`feat/5.2-combat-economy-6uu0na`，基于 `main`（5.1.0，已发布），领先 97 个提交加本次交接。代码状态 = 提交 `01d8e3a`；交接只加了 `docs/handover/`。
- `package.json` 版本号仍是 5.1.0。**6.0 还不能发布**，完整测试套件自 `45558ad`（本轮第一个大提交）起没有整套跑过；每次提交只跑了相关测试、`tsc`，以及在需要时跑确定性测试和短局。
- 所有后台工作已停止。没装进代码的有两样：四环首都（`patches/`，见 WP-1）和审查列出的修复（WP-2，还没动手）。

## 1. 先读什么

规则看根目录的 [CLAUDE.md](../../CLAUDE.md)，然后直接看工作包。设计文档按需查，索引在 `docs/README.md`。
本目录另有：`design/`（四环首都；战役目标与钳形；3 倍速可行性）、`review-scenes/`、`tools/`、`pictures/`。

## 2. 代码地图：指挥链

```
command6.ts  lookCommand / orderCommand（每方每秒一次；看与令在固定 tick 分开）
  forcePlanInput.ts   从世界读出：防线段、敌情账、候选进攻、告急、价格
    campaignInput.ts / campaignGoal.ts   战役目标与各段
    pincer.ts         小钳形的形状（纯函数）；envelop.ts / pocketClosed：是否封闭
    raidInput.ts / raiders.ts            袭扰：选路、数量、组建
    enteredGround.ts                     敌人进到我方地面：反击或退线
  forcePlan.ts        planForce：把战斗群分给守、攻、二梯队、预备队
  groupExec.ts        stepGroups：集结、出发、突击、巩固
    propose*.ts → 单位动作；tankDeal.ts（坦克归战斗群处理）、gunsDeal.ts、groupFires.ts（炮兵阵位）
groupProduction.ts / production.ts        按战斗群的需要生产（唯一的生产系统）
pact*.ts                                  三、四方对战的结盟
```

## 3. 规矩与检查

见 [CLAUDE.md](../../CLAUDE.md)。这里只补充两点：

- 指挥改动的相关测试：`forcePlan60 forcePlanInput60 groupExec60 planExec60 layers60 campaign* command6* effort* pincer60 raidInput60 enteredGround60`；地图改动：`capitalRoads60 mapPlaces60 railRoadBridges countryside structures`。挑改到的那几个跑。
- 改了进攻何时开始、何时结束的规则时，跑短局看有没有连发（`docs/LABS.md` 的 Battle pack 一节：`--pack short` 加 `check.mjs`；`tools/burst/` 的脚本写死了旧容器路径，不要直接用）：同一方 60 秒内开始的进攻不超过 5 次，同一次进攻不重复超过 3 次。

**所有者的电脑可以帮忙跑长任务**：Windows，Node 24，8 核 16 线程，64 GB。给他一个 zip，里面有双击就能运行的 `run.bat`，结果是一个 `.json.gz` 发回来。时间数字只看大差别。做法见 `docs/LABS.md` 的 Battle pack 一节。

## 4. 工具

| 位置 | 用途 |
|---|---|
| `scripts/battlepack/pack.mjs OUT.mjs`，`read.mjs FILE OUTDIR` | 整局对战打成一个文件；读结果 |
| `tools/pack/run.mjs`，`run.bat`，`mk.py`，`unpack.py`，`RULES.txt` | 多任务包：可中断续跑；包号写在 `run.mjs` 里 |
| `tools/pack/sum.py`，`cmp.py` | 对战结果的汇总与新旧对比 |
| `tools/burst/` | 短局 + 连发检查 |
| `review-scenes/*.scene.ts` | 袭扰、首都告急、坦克分派的小场景；改名为 `*.test.ts` 放进 `tests/` 即可运行，打印现象，多数不是断言。修复后把要点写成正式测试 |

本目录是临时交接材料：工作包做完后删掉，长期有效的内容写进正式文档。
