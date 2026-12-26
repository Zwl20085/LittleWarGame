# 6.0 交接（2026-12-26）

上一个会话停在这里，工作交给一个新的 project。**先读这一页，再按 [WORK_PACKAGES.md](./WORK_PACKAGES.md) 逐包做。**

- 分支：`feat/5.2-combat-economy-6uu0na`，基于 `main`（5.1.0，已发布），领先 97 个提交加本次交接。代码状态 = 提交 `01d8e3a`；交接只加了 `docs/handover/`。
- `package.json` 版本号仍是 5.1.0。**6.0 还不能发布**，完整测试套件自 `45558ad`（本轮第一个大提交）起没有整套跑过；每次提交只跑了相关测试、`tsc`，以及在需要时跑确定性测试和短局。
- 所有后台工作已停止。没装进代码的有两样：四环首都（`patches/`，见 WP-1）和审查列出的修复（WP-2，还没动手）。

## 1. 先读什么

1. `docs/README.md`：哪份文档说了算。
2. `docs/ARCHITECTURE_6.md`：指挥结构（第 3 节目标结构，3.2b 战役目标，6.12 袭扰，第 7 节以后要审视的系统）。
3. `docs/V6_DESIGN.md`：6.0–6.2 范围、阶段 A–I、所有者的决定（第 8 节），第 10 节结盟，第 11 节视觉轮，第 12 节四环首都。
4. `docs/BALANCE_SPEC.md` 11.4：弹药与补给线（最后调数值时做）。
5. 本目录：`design/`（四环首都；战役目标与钳形的设计和实测；3 倍速可行性）、`review-scenes/`（审查用的小场景）、`tools/`（给用户电脑跑的任务包、短局检查）、`pictures/`（四环首都截图）。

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

## 3. 所有者定下的规矩（都有效）

**做法**
- 先装上、跑起来、修 bug，再往前走。细节、数值和性能留到最后**一起**调，因为后面还有海战、火箭、空军等系统会影响平衡。
- 有了新结构就大刀阔斧替换，旧的删掉，不留两套。
- 不唯象地修：先找原因。指挥结构里不用计时器、任期、滞回，只用事件和事实（结盟除外）。
- 常做兼容性审查，发布前再做一次。运行中也要检查旧文件有没有互相矛盾。
- 往正确的方向做，不必机械照搬指令；能自己定的自己定，需要所有者拍板的才问。
- 不必执着战争多久分出胜负，判断结构是否健康（有没有卡死、来回横跳）。
- 实验室只用短局；长局在发布前跑，或交给所有者的电脑。

**玩法**
- 只打看得见的（开放和迷雾都一样）。
- 默认全自动；玩家随时可以接管，且不丢任何命令。
- 没有时限胜利规则。最高速度 3 倍（1×/2×/3×）。
- 中档画质要有很好的体验，不轻易降到低档。所有内容原创。
- 炮兵伤害占比不再作为中途的门槛，留到平衡轮。
- 弱势方可以结盟对付强势方，变化频率严格限制。
- 每方有袭扰队，数量由指挥官按战局定（上限 12），玩家可手动定；**只有首都被围才召回**。
- 包围 = 围住 1–2 个战斗群或一个城镇并歼灭，从缺口继续打；不搞大圈，不要复杂。
- 首都四层环，外环外随机放城镇，建筑增加，环间稀疏建筑兼作外围防御。

**所有者的电脑可以帮忙跑长任务**：Windows，Node 24，8 核 16 线程，64 GB。给他一个 zip，里面必须有**双击就能运行的 `run.bat`**，结果是一个 `.json.gz` 发回来。他电脑上还开着别的程序，时间数字只看大差别。做法见 `tools/pack/`。

**沟通**：所有者用中文，回答要短、直白，先说结果；数字给对比；没验证的要说明。

## 4. 提交前的检查

- `npx tsc --noEmit -p .` 和 `npx tsc --noEmit -p scripts/lab/tsconfig.json`。
- 相关测试（指挥改动：`forcePlan60 forcePlanInput60 groupExec60 planExec60 layers60 campaign* command6* effort* pincer60 raidInput60 enteredGround60`；地图改动：`capitalRoads60 mapPlaces60 railRoadBridges countryside structures`；加 `determinism`）。
- 指挥改动另跑三局短局的“连发”检查：同一方 60 秒内开始的进攻不超过 5 次，同一次进攻不重复超过 3 次（`tools/burst/`；脚本里的路径是旧容器的，要改）。
- 全套测试、`npm run release:check`、`scripts/soak.ts` 只在发布前跑。不为变绿而放松或跳过测试。

## 5. 工具

| 位置 | 用途 |
|---|---|
| `scripts/battlepack/pack.mjs OUT.mjs`，`read.mjs FILE OUTDIR` | 整局对战打成一个文件；读结果 |
| `tools/pack/run.mjs`，`run.bat`，`mk.py`，`unpack.py`，`RULES.txt` | 多任务包：可中断续跑；包号写在 `run.mjs` 里 |
| `tools/pack/sum.py`，`cmp.py` | 对战结果的汇总与新旧对比 |
| `tools/burst/` | 短局 + 连发检查 |
| `review-scenes/*.scene.ts` | 袭扰、首都告急、坦克分派的小场景；改名为 `*.test.ts` 放进 `tests/` 即可运行，打印现象，多数不是断言。修复后把要点写成正式测试 |

本目录是临时交接材料：工作包做完后删掉，长期有效的内容写进正式文档。
