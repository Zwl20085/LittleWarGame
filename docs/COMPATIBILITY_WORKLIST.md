# 兼容性工作清单

2026-12-27 对整个系统做的一次审查，代码是 `31bb390`（6.0 线程当时的最新提交）。只列问题，没有修。
做完一条就删掉一条，全部做完删掉本页。

- **已证实**：读代码能确定，或者跑过。写了“实测”的是跑出来的，其余是读代码得出的，没有在对局里复现。
- **待定**：要先做一个决定。
- 大小：小 = 几行到一个文件；中 = 几个文件加测试；大 = 单独一轮。

## 主要结论

- 指挥主干是干净的：战斗单位的动作只有一个执行者，旧模块只被询问；作战目标、兵力编成、工事派工、过桥各有一个主人。
- 剩下的冲突大多是同一种：**同一个问题有几个回答者**。新系统带来了自己的判断，旧的判断还有人在读。
- 影响 6.0 的 A 组已修完（兵力判断、炮兵按钮、玩家看到的地面、集火与撤退、花钱入口）；其中没定的两半并到了 B3 和 B6。B 组发布后逐条统一；C 组随手清理。

## B. 6.0 之后统一

### B1 “首都有危险”有四个说法，经济惩罚有三套（已证实，中）
| 说法 | 在哪 | 谁读 |
|---|---|---|
| 警报（敌人先到、我方来不及） | `forcePlanInput.ts:949` → `homeThreat` | 投资、科研、炸桥、工事、首都卡片 |
| 被围（500 m 内敌强我弱） | `production.ts:491` | 出兵、袭扰队召回 |
| 被切断（对外道路全断） | `capitalCutOff.ts:113` | 首都库存补充 |
| 敌军正在赶来 | `homeguard.ts:38` | 只有界面，自己又算一遍“4 个单位才算一股” |

首都卡片把第一种和第四种拼在一起显示，可能一个有、一个没有。`homeThreat.alert` 和 `active` 永远同值；它的注释还写着“警报时不袭扰”，与现行规则（只有被围才召回）不符。
经济上，被切断（`capital_cut_off.share`）、15 分钟后没有城镇（`sim.ts:293`，乘 0.65，写死的时间）、大势已去（`capitalDefence.ts:112` `ringSupported`，影响经济区产出）三套惩罚分别作用在库存、基础收入、经济区收入上，条件各算各的，可能同时生效。
**改法**：一个模块一次算清首都状态，其他人只读；三套惩罚合成一套（会改平衡，放平衡轮）。

### B2 “值多少”有四种算法（已证实，中）
`strength.ts` 按血量折算、指挥官算零、固定武器另有基数。自己另写公式的有：`infiltration.ts:47`、`production.ts:473`、`tacticsFallback.ts:39`、`proposeSurvive.ts:127`（按血量，但没有后两条规则）；
`forcePlanInput.ts:234`、`:306`、`:461`、`raceInput.ts:70`、`tacticsSense.ts:88`、`terrainai.ts:94`（全价，不看血量）。
另有 `armyWorth.ts` `whole`、`combat.ts:262`。
最值得先看的是单位后撤的判断 `tacticsFallback.ts:45` `losing`：己方按血量折算，敌方按全价（`tacticsSense.ts:88`），受伤的部队会把自己看得比实际更弱。
**改法**：`strength.ts` 提供“现值”和“满编价”两个函数，别处不再写 `costP + costM`。战力计划用全价可能是有意的，改之前先确认。

### B3 “谁的地”有三套几何（已证实，待定，中）
控制区 `frontline.ts:45`（按兵力影响）、最近的城镇 `pactGround.ts:6`（结盟用）、与敌方城镇的中分线 `infiltration.ts:199`（渗透报告用）。同一点可能三个答案。另有四个互不相干的函数都叫 `groundOf`（`pactGround.ts`、`standPoint.ts`、`forcePlan.ts`、`forcePlanInput.ts`）。
结盟和渗透要的是稳定的边界，未必适合换成控制区。**先定**哪些该合并，至少把名字分开。
迷雾模式下，各方指挥用的“离敌人多远”（`frontai.ts` `enemyDistance`，由 `sim.ts` 建立）来自真实控制区。实测同一局里，“300 米内有敌”的格子有 5% 到 25% 与该方自己看得到的结果不同，规格只允许补给阻截用真实控制。
建议改成各方自己的视图，但要多算几张控制区图，先和性能线程商量。玩家画线、布雷、浮桥、炸桥已经只看他看得到的地面（`frontline.ts` `groundSeenBy`）；**经济区还会泄露**：`econZones.ts` `zoneSiteFail` 用这个距离拒绝，看不见的敌人在 300 m 内也会被拒。
不能只去掉距离检查：区建在真实的敌方地面上，一秒内就归了敌人（`econZonesSecond`），要一起定怎么处理。

### B4 “记得多久”有三种（已证实，小）
`knownFoes` 按事件；`world.lastSeen` 记 15 秒（直射武器的短暂失去目标，合理）；渗透报告 `infiltration.ts` 自带 `report_forget_s`。**改法**：渗透报告改读 `knownFoes`。
另外 2v2 与结盟的视野共享是两段几乎相同的循环（`sim.ts` `updateVisibility` 末尾），可合成一段（结盟要复制记录，不能共用对象，`sim.ts:244` 有说明）。

### B5 两个 `linkedAt`（已证实，小）
`supplyField.ts:989` 问补给通不通（敌人能截断），`econZones.ts:265` 问有没有路连到己方城镇（不管敌人）。同名不同义，经济区可以在补给已断时仍算“已连接”。
**改法**：先改名（`roadToTown`）；经济区要不要受截断影响，放平衡轮决定。

### B6 目标选两次（已证实，中）
学说按“距离乘兵力比”挑一个首都（`doctrineai.ts:143`），战争目标按“最难的一段打不打得过”再挑一个（`campaignGoal.ts:62`）。学说的结果只作为偏好传给计划，两者可以指向不同的国家。
学说还自己记一场攻势的开始和结束，按 `max_s` 到时结束，与计划里的作战互不知道（通知已统一由 `groups/opNews.ts` 发）；`after_s`、`cooldown_s` 已有决定按“节奏”保留，`max_s` 没有提到，要先定。
**改法**：一起做，学说只影响打分，不另选目标，也不另记攻势。

### B7 工兵有五处在挑人（已证实，中）
工事已统一由 `dealEngineers` 派（玩家指名到防线上的工兵除外，`drawnLines.ts:477`）。修桥（`bridgeRepair.ts:114`）、炸桥（`demolition.ts:210`）、浮桥（`pontoon.ts:135`）、铁路公路（`transportjobs.ts:272`）、破障（`breach.ts:60`）仍各挑各的“最近的工兵”，靠互相检查避免撞车，
续约靠 4 秒计时（`engineerDuty.ts:22`）。已有一个漏洞：破障从本队挑人时不检查他是否正在修桥，这个工兵会同时挂两件事，实际继续修桥，他那份破障没人做。
**改法**：都并进 `dealEngineers`。漏洞可以先单独补上。

### B8 过桥和路线（已证实，大，建议不急）
放行只有一个入口，但卡车有自己的等候队列、“争夺中”判断和 `combatFirst` 规则（`crossingTraffic.ts:247`）。`path`、`dest` 除 `movement.ts` 外还有 5 个模块直接改（`crossingArbiter` 13 处，以及 `goalState`、`tow`、`deckLane`、`bridgeCut`）。
现在能用；**做海战登陆或新渡河方式之前**先收成一个改路线的接口，否则又多一个写入者。

### B9 系统借用了玩家的命令（已证实，小）
结盟结束时 `pacts.ts:160` `sendHome` 用 `Unit.manual` 让部队回家。玩家的部队在自动模式下会显示“手动覆盖”，到达后还通知“恢复自动”，玩家并没有下过命令。
**改法**：改成战斗群的任务，或给命令加来源标记。

### B10 同一个数抄了几份（已证实，小）
“4 个单位才算一股”：`forcePlanInput.ts:82`、`forcePlan.ts:107`、`homeguard.ts` 各一份。“首都城区 220 m”：`homeguard.ts` 和 `rules.json` 的 `siege_blocks_production_radius_m`。**改法**：各留一份，其余引用。

### B11 新兵种会被默认当成步兵（已证实，小）
`groups/battleGroups.ts:78` `kindOf` 把不认识的作战单位都归为步兵群；`production.ts:39` `slotsFor` 在一个生产点都没有时也返回 1。**做海战和火箭炮之前**改成：没登记的类型直接报错。

### B12 包围圈里的补给（待查，来自海战线程）
卡车选装货点 `convoy.ts:120` `bestStock` 不检查是否在同一块己方地面（`sameGround`），包围圈里的卡车可能选中圈外的首都；`missionPoint`、`outsideHome` 也总把首都当后方。后面的派车检查可能已经拦住，要跑一个包围场景确认。

### B13 “收官目标”换了意思，旧读者没跟上（已证实，小）
`command.finishTarget` 以前表示“已经能终结战争的那一方”，现在写的是战争目标的敌人（`forcePlanInput.ts:941`），开局不久就有（实测 120 秒时四方都已有目标）。
`liftRide.ts:188` 仍按旧意思，据此提前加买运兵卡车（要卡车全部外出、存量够才买，有上限）；`doctrineai.ts:167` 有 720 秒的门槛，影响小。**改法**：读者改成自己真正要问的条件，删掉这个字段。

## C. 清理（不改行为，随手做）

- **C1 关着的开关**：`FOCUS_AB` 的 `duelLeader`、`pairYield`、`forcedGather` 在 `src` 里已没有代码读（两个实验脚本还在设 `duelLeader`）。发布值为关的还有 `ARTY_AIM_AB.stay`、`ARBITER_AB.farBlock`、`GROUP_LIFT_AB`、`OPENING_GUNS_AB`、`CREW_HOLD_AB.post`：逐个决定启用还是删。`GROUP_LIFT_AB`、`OPENING_GUNS_AB`、`farBlock` 关着的理由写在代码或 `LABS.md` 里；`GROUP_LIFT_AB` 的代码玩家的命令还在用，只能删开关。
  `src` 里共有约 55 组 `*_AB` 开关，多数是 5.1、5.2 已经定案的，旧分支还留着。
- **C2 数据写了却不生效**：`rules.json` 的开局兵力里有迫击炮和榴弹炮，被 `OPENING_GUNS_AB` 关掉，只看数据会以为有。`match_seconds_limit`（值为 0，注释说明是有意留着的）、`sector_reinforcement_shares`、`simulation.speeds`（写着 1、2、4，实际最高 3 倍速）没有代码读。
- **C3 没人用的代码**：`frontops.ts` 整个文件；`config.ts` `AI` 里的 `frontThinkSeconds`、`rallyMinInfantry`、`rallyMaxWait`；函数 `columnLeader`、`heightVisionMul`、`ownHoldings`、`standsOf`、`isWire`、`withdrawWire`、`inWireNow`、`lineWith`、`observeCapital`、
  `musteringCount`、`queueLength`、`groupExec.frontageOf`、`baysAt`、`uncontestedHeld`、`distanceToHq`、`pontoonWorkers`、`isOrderedPontoon`、`wayAngle`、`riverClassAt`、`riverWidthAt`。以上在 `src`、`tests`、`scripts` 里都没有别的使用者；`queueLength` 在 `COMBAT_MOVEMENT.md` 和 `V6_DESIGN.md` 里还写成现行接口，要一起改。
  另外 `forcePlanInput.ts:689` 用敌人的真实人口算出 `aggression`，结果没有人读。
- **C4 注释指向已删除的东西**：`fortifyPost`、`fortifyHome`、`thinkHighCommand`、`chooseFinishTarget`、`planFront`、`chooseDirective`，以及 `warFocus.ts`、`fortplans.ts` 开头对旧战线的描述。照着注释找会走错路。
- **C5 画面的旧版本**：`?buildings=old`、`forts`、`trains`、`units`、`veg`、`water`、`ground=off`、`post=off` 仍保留整套 4.x 画法。其中建筑、单位、植被、工事、火车的旧画法还是素材没加载完时的替身，不能直接删。先定素材缺失时显示什么，再删。归画面线程，且与性能线程有关。

## 看过，没有问题

- 首都被围的半径没有随四环放大：是有意的，理由写在 `rules.json` 和 `capitalSize.ts`。
- 很多旧模块还在调用 `moveTo`：战斗单位的都经过 `asked`，或者是工兵和补给的专用动作，没有绕过执行者。
- 方针有几处写入（`directive.ts`、`doctrineInput.ts`、`directiveAnswer.ts`、`commands/auto.ts`），但玩家的、学说的立场、显示用的名字是分开的，计划不会读回自己写的名字。
- 出兵：权重、学说、敌情都汇到一张编成表，没有两套生产计划。

审查范围：`src/sim` 全部做了自动扫描（谁写、谁读、没人用），再对可疑处逐条读代码；`src/ui`、`src/render` 只看了与模拟的接口和旧版本开关；音频没有看；玩家的每一种命令、快照里的每个字段没有逐条对照，四环首都与钳形、首都防线的配合只看了半径。这些留给发布前的整体审查和试玩。清单经过一次独立复核，改正了其中写错的地方。
