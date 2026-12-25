# 6.0 切换清单：旧指挥结构里什么可以删，什么还不能删

本文是删除旧结构的依据，与 `ARCHITECTURE_6.md` 第 6 节配套：那里写接入和缺口归哪一层，这里写每个旧文件的去向、谁还在读它、
按什么顺序删、哪些测试随之消失。缺口补上一项，就在第 1 节改一项。

**怎么得出的。** `node scripts/cutover-reach.mjs` 用类型检查器解析 `src/sim` 的函数引用图，比较开关关闭与打开时从 `sim.step`、
玩家命令和界面能走到的函数。它是静态分析，没有跑对局：说“停止运行”可靠，说“仍运行”只表示仍有代码引用它。
2026-12-25 的结果：116 个文件里共 10,969 行停止运行，10,424 行仍运行（前一天是 118 个、11,207 行；工事接上之前是 126 个、12,613 行）。加 `--tests` 列出各测试用到的停止函数，加函数名列出谁引用它。

## 1. 缺口：旧结构在做、新结构还没有完全接手的事

状态：**缺** 没有人做；**部分** 做了一部分；**已写** 代码在，尚未在整场对局里看过。状态按代码核对（2026-12-24），不表示效果已验证。

| # | 事情 | 旧代码 | 现状 | 状态 | 归谁 |
|---|---|---|---|---|---|
| 1 | 敌方首都：选目标、围城、总攻 | `command.chooseFinishTarget`、`storm`、`doctrine.stepCapitalSiege`、`frontAssembly`、`duelStorm`、`warFocus` | 首都是计划的一个选项：正面分梯队 `attack`；第一梯队穿过首都前的地面（前面没有已知敌人时立即）以后，两侧才派 `block` 合围（ARCHITECTURE_6 6.10）；打开入口只是一步，下一个任务的区域就是首都。攻下后两个班站上指挥点，直到它易手（`groupExec` 的 `prize`）。`lastBattle60` 从围城打到终局 | 已写 | 兵力计划、战斗群 |
| 2 | 修什么、在哪里修 | `fortplans.planStructures`（只由 `homeguard.fortifyHome` 调用）及其下的 `drawnLines`、`worksTiers`、`beltPlan`、`planWire`、`planZoneJobs` | 见第 5 节 | 已写 | `groups/groupWorks.ts` |
| 3 | 施工 | `structures.structureDuty` | `proposeWork` 的 `work.site` 执行派给单位的活 | 已写 | 单位层 |
| 4 | 中立城镇 | `command.assignOccupations`、`captureTask`、`captureStand` | 计划的 `takes`：由近到远，每处派一个群 | 已写 | 兵力计划 |
| 5 | 首都防卫：预警、召回、守指挥点 | `homeguard`、`homeguardUnit`、`homeForecast`、`homeSpread` | 首都附近有已知敌人、或有敌军正朝它来时，成为一段要守的地，守地的群有一个班站在指挥点上；平时指挥点没有人；警报由计划写出（见 13） | 部分 | 兵力计划 |
| 6 | 城镇驻军；进驻工事 | `command.assignGarrisons`、`structures.seekGarrison`、`trenchManning` | 群派出分遣队守区域内的城镇；`work.man` 进驻碉堡、地堡；战壕是普通阵位 | 已写 | 战斗群、单位层 |
| 7 | 就地挖掘 | `sectors.digIn`、`fortplans.planFrontLines` | `work.dig`：守地的班到位后挖一次 | 已写 | 单位层 |
| 8 | 后方：清剿、追剿、封堵出口、渗透 | `rearTask`、`roamHunt`、`exitBlock`、`infiltration.infiltrationDuty` | 区域内由本群预备队清剿。所有区域之外由 `groups/rearAnswer.ts` 指定一个群：最近的预备群，没有就是最近的、没在交战的守地群；它派出预备席位，其余不动。固定火力（`guard`）只守原地。总开关打开时不再给部队标 `hunt`、`screen`。封堵出口：围城的两个 `block` 任务站在敌方首都最繁忙的两条出路上（不含我方自己进攻的那条），见 `siegeRing.ts`；没有围城时不封 | 已写 | `rearAnswer.ts`、`siegeRing.ts` |
| 9 | 袭扰（车队、经济、铁路）；护送 | `operations`、`econwar`、`railraid`、`behaviorOps.thinkEscort` | `raidInput.ts` 提出目标，计划用剩下的群去做（装甲群以轻型坦克为主，或没有守在受攻击地段的步兵群）。目标：已看见的卡车、仓库等经济建筑、经济区、阵地上的火炮、铁路；守备强或路上敌人多的不去；袭扰和护送合计最多占步兵与装甲群数的 12%，先护送后袭扰。**步兵与装甲群合计不足九个的一方既不袭扰也不护送**：小部队没有多余的群，这是有意的。频率和目标种类按学说。护送：有卡车挨打、或有渗透报告靠近卡车路线时，派一个群横守那段路。由事件结束：袭扰者死亡、在别处被看见或已不在原处；有卡车未挨打通过；那里看得见、没有敌人也没有卡车要来；那段路不再在防线后方。袭扰者不见了，护送的群就派一个班去看他最后出现的地方，看到什么就是事件，所以每次护送都会结束。频率、距离沿用旧数字 | 已写 | `raidInput.ts`、兵力计划 |
| 10 | 后卫 | `sectors.nameRearguard`、`behaviorOps.thinkRearGuard` | 单个群后撤时两段交替。多个群一起后撤由 `handOver.ts` 安排：隔一个走一个，每次一段（400 米），走的站稳后留守的才走，越过他们再走一段 | 已写 | `handOver.ts` |
| 11 | 口袋：解围、突围时机 | `pocketCommand`、`sectorAxis.reliefs` | 被切断的群突围，预备队向它进攻；“等援军靠近再突围”没有。换防：接替的群在地段上站稳后，原来的群才离开；被迂回、受阻、打残或被切断的不等 | 部分 | 兵力计划、`handOver.ts` |
| 12 | 指挥官：补缺、位置 | `frontCommander.upkeepCommander`、`behaviorCrew.thinkCommander` | 见第 6 节 | 已写 | `groups/groupCommanders.ts` |
| 13 | 总部的态势与方针 | `command.assessMood`、`directive.chooseDirective`、`doctrineai` | 计划每次思考把 `finishTarget`、`aggression`、`need`、首都警报（有无、方向、敌方价值）写进 `f.command`，旧读者照常读。总方针由总部自己选，四种学说作用于计划与经济：见第 8 节 | 已写 | 兵力计划、`doctrineInput.ts` |
| 14 | 反击 | `defence.thinkReserves`、`theatre.counterStrike` | 预备队胜过突入之敌时向它进攻 | 已写 | 兵力计划 |
| 15 | 玩家的进攻箭头 | `drawnAxis.stepAxisTasks` | `playerOrders`：尾部附近的群沿箭头进攻，按等级决定归属 | 已写 | 玩家命令 |
| 16 | 玩家画的防线 | `drawnLines.planDrawnLines` | 修：第 5 节。守：`playerOrders` 让附近的步兵群各守一段 | 已写 | `groupWorks.ts`、玩家命令 |
| 17 | 玩家的总方针 | `theatre.applyDirectiveNow` | 种类（防守、筑垒、收缩）使计划不开始进攻；玩家指的点或线成为计划的偏好（`directiveInput.ts`）。计划每次都答复（`directiveAnswer.ts`，写入日志）：去；不去，原因是兵力不够（附敌我比）、刚失败过、已有作战在进行、那个方向没有目标。重复或坚持同一方针不会让主攻转向 | 已写 | 玩家命令、兵力计划 |
| 18 | 部队规模给的士气与精度加成 | `frontTiers.updateFrontTier` | 归指挥官：见第 6 节。旧字段只在总开关关闭时读 | 已写 | `groupCommanders.ts` |
| 19 | 经济区工地未通路时的运输活 | `transportjobs` 的 `unlinkedZoneSites` | `command6` 传入 `unlinkedZoneSites` | 已写 | 接入 |

### 1.1 总开关打开后仍读旧字段的地方

| 字段 | 谁还在读 | 现状 |
|---|---|---|
| `homeThreat.eta`、`recall` | 界面总部卡片 | 停在 −1 与空；卡片只显示警报，不显示时间和召回数。切换时删掉这两项 |
| `directive.kind` | `econai`（投资意愿）、兵力计划、界面 | 已写：总部按原来的 5 秒节奏自己选（第 8 节） |
| `fronts[].tier`、`barrage`、`posture` | `cityai` 的补充权重、`combat` 的齐射加成 | 停在初值，等于没有加成；随方面军一起删 |
| `command.finisher` | `directive.chooseDirective`、`warFocus.duelTrailer` | 停在“否”：总攻由计划的围城选项和学说的进攻代替；两方对决时，敌方人口达到我方 2.0 倍（`FORCE.ratio`）弱方就收缩，低于 1.6 倍（`minRatio`）时结束；只在 `duelTrailer` 一处判断。`fullness` 由 `doctrineInput` 写 |

### 1.2 兼容性审查留下的待办（2026-12-25）

| 事情 | 哪里 | 要做的 |
|---|---|---|
| 计划读到的威胁与防线仍带时间常数 | `lookSectors` 调用的 `defence.detect`：威胁满 16 秒才确认，最后看见后保留 45 秒，级别 30 秒后才降；`sectorContact.contact`：地段前移后 30 秒、后退后 90 秒内不再前移 | **未完成**。改为事件：看见；死亡；离开；最后的位置已看清而没有敌人。代码另行修改（`ARCHITECTURE_6.md` 第 5 节规则 3） |
| 升级项 `staff` 打开后没有作用 | 只有 `frontTiers.updateFrontTier` 读 `staffThresholdMul`，它不再运行；四种学说的购买次序里都有它 | 已改：战斗群指挥官的加成除以 `staffThresholdMul`（0.8），即 11% 变为约 14%（`groupCommanders.commanderBonus`，`playerGroups60`） |

## 2. 每个旧文件的去向

“整个删除”的前提是对应缺口已补。“留下判断”指新结构调用或应当调用的函数，留在原处或移到新文件，其余删除。

### 2.1 整个删除

| 文件 | 先补缺口 | 连带处理 |
|---|---|---|
| `frontslots`、`supportPosts`、`crewai`、`bypassTable`、`tacticsGroup`、`roleFire`、`frontSpear`、`trenchPosts`、`trenchManning`、`garrisonPosts` | — | 跟踪脚本 `hqtrace` 读 `supportPosts` |
| `squadLadder`、`tacticsUnit`、`tacticsCrew`、`behaviorCrew` | 12（`thinkCommander`） | 下层判断已由各 `propose*` 直接调用 |
| `behaviorOps` | 9、10 | 八个旧角色一起消失 |
| `frontAssembly`、`ringSlots`、`duelStorm`、`duelSweep`、`encircle`、`press` | 1 | `ringSlots.sharedTargetShare` 仍有调用者（`corridor`），先改；`press` 只剩 `frontRides` 在用 |
| `rearTask`、`rearSet`、`rearTrace`、`captureTask`、`captureStand`、`frontCapture` | 8 | |
| `econwar`、`railraid`、`escortCap`、`operations` | 9 | `econwar.econWorth`、`operations.crowding` 与 `revealBattery` 留下 |
| `homeguardUnit`、`homeSpread`、`homeSlots`、`homeOrders`、`homeGarrison` | 5 | |
| `frontops`、`frontresponse`、`frontCommander`、`frontLineHold`、`theatre`、`theatreHold`、`compliance` | 12、13、17 | 界面的方面军卡片 `ui/fronts`。先移走两个仍在用的函数：`theatre.garrisonsZone`（`armour` 的 `armourFront`、`concentrateArmour` 调用）、`compliance.insisted`（玩家重复或坚持总方针，`commands/directive` 调用） |
| `pickets`、`roam`、`roamHunt`、`exitBlock` | 8 | `exitBlock.exitPosts` 仍由 `siegeRing` 使用，留下 |
| `pocketCommand` | 11 | |
| `frontRides` | — | 旧结构里谁可以坐卡车（`duelSweep`、`roamHunt`、`exitBlock`、`press`、`tasks` 的回答）；只有 `liftRide` 的旧分支调用它 |

两边都读的数值（`STORM`、`DOCTRINE`、`ENCIRCLE`、`NECK`、`HOME`、`AXIS`、`HQ`）已移到 `commandTable.ts`。`src` 里都从那里读；旧模块只为旧测试转出同名常量，随模块一起删。

### 2.2 留下判断，其余删除

| 文件 | 留下 | 删除 |
|---|---|---|
| `sectors`、`sectorLine`、`sectorContact` | `lookSectors` 及切线、接触、威胁的读取 | 发岗位、预算、挖掘、预备队 |
| `defence`、`defenceTable` | `detect`、`threatsOf` | `thinkReserves` 与各种派兵 |
| `sectorAxis` | `boldness`、`AXES`、路线能否按时走通 | `thinkAxes` 及全部分支 |
| `envelop` | `planEnvelop`、`trappedIn` | `openEnvelop`、`stepEnvelop`、岗位 |
| `hqOps`、`neck` | `boldnessOf`、`neckOf`、两肩的计算 | 许可与编组 |
| `storm`、`warFocus` | 首都守军的估算；“只剩两方时谁领头” | 终结者状态 |
| `homeguard`、`homeForecast` | 来袭预测，作为一次“看”，供 5 | 召回、常备守军、分配 |
| `directive`、`doctrineai` | 选立场的规则：`directiveChoice`、`chooseDirective`、`doctrineChoice`（`doctrineInput` 调用，见第 8 节） | 只对方面军下达的部分 |
| `command` | 据点价值 | 指令、驻军、占领的分派 |
| `doctrines`、`doctrine` | 四种学说的数值 | 机动、渗透、围城的步骤 |
| `behavior` | `runManual`、`needsRetreat`、`readyToReturn`、`nearRepairPoint`、补给卡车分支 | `decide` 的其余部分、`thinkAssault`、`advance` |
| `structures` | 工事规则、`jobStep`、`claimBuilding`、`buildStep` | `structureDuty`、`mayHold`、`seekGarrison` |
| `fortplans` | 布置与施工顺序：`bayItems`、`supportItems`、`layoutZone`、`layoutCapital`、`advancePlan`、`labourStep` | `planFrontLines`、`frontDigPool`、`quietFront` |
| `drawnLines`、`worksTiers`、`beltPlan`、`engineerJobs`、`econZones`、`capitalDefence`、`wire` | 几乎全部 | 各自挑选工兵的部分 |
| `drawnAxis`、`drawnOrders` | 画线几何、价格、校验 | `stepAxisTasks` 及其突击群 |
| `infiltration` | 控制区、接触、后方报告 | `assign`、`infiltrationDuty` 及其调用的分派 |
| `firePlan` | 阵地与弹药的计算、反炮兵（受支援的进攻进行时优先于总部的其他火力，只打此刻看得见的炮，够不着时换阵地）。火炮各自上路，不成队行军；准备射击在进攻群就位时看一次：有半个炮连够得着、有弹、有看得见的目标就打，冲击不等（`FIRE_AB.awaitGuns` 开着时等到有一个炮连就位或都到不了；默认关，见 `LABS.md`）；去阵地的榴弹炮一直拖行到离敌 170 米；计划没有主攻时，炮兵支援玩家自己的进攻 | `thinkFire`、`planDefensive`、`planInterdiction` |
| `tasks`、`unitIntent`、`orderPriority` | 卡车、铁路、过河的归属；玩家的优先级 | 旧任务的归属表 |

### 2.3 方面军（`Front`）本身

`Front` 最后删除，因为读它的代码最多：开关打开时仍有 46 个 `src/sim` 函数读 `Unit.frontId`。

| 谁在读 | 读什么 | 换成什么 |
|---|---|---|
| `production`、`muster`、`liftRide`（新兵的去向） | 目的地 | **已接**：`arrivals`；方面军编号只作标签 |
| `cityai`、`armour.concentrateArmour` | 姿态、主攻、补充份额 | **已接**：旧的一半在 `cityFronts.ts`（打开时不运行，随方面军一起删）。补充看 `BattleGroup.refill`，由计划分档（主攻第一梯队 3，受威胁处 2，守备 0.5，其余 1），敌情压力不另作渐变；拆桥前看计划的作战轴线和各群的行军路（`demolition.attackOver`）；挖首都战壕的步兵看所在群的任务 |
| `frontTiers`（经 `damage`、`combat`） | 士气与精度加成 | 缺口 18 |
| `convoy`、`supplyMission` | 卡车的目的地 | 群的编号（`supplyMission` 已有） |
| `stormGate` | 渡口放行 | 随 1 |
| `opening`、`fronts.initFronts` | 开局部署 | 登记的第一次分群 |

## 3. 模拟以外的读者

| 哪里 | 读什么 | 切换时 |
|---|---|---|
| `ui/fronts`（卡片、总方针、预警）、`ui/hud`、`ui/input`（数字键选方面军）、`game`（镜头跟随） | `f.fronts`、`directive`、`directives`、`homeThreat` | `ui/groupsPanel` 接替；总方针随 17 |
| `ui/labels`、`ui/selection`、`ui/zones`、`ui/trenchLines`、`ui/minimap` | 方面军名称与位置 | 群的名字 （已接：选中面板写所属战斗群，工事与地带写最近的群，小地图不再画方面军命令与名字） |
| `render/orderLines`、`render/opArrows`、`render/selectionOverlays`、`render/cameraModes` | 目标、行动箭头 | 群的任务区与轴线；`render/groupMark` 是开头 （已接：`opArrows` 画兵力计划的行动 `forcePlan.op` 各臂的轴线，集结路线不画，镜头跟随选中的群，远景写各群名字） |
| `render/sectorInk` | `command.sectors` | 可保留：切线仍在运行 |
| `render/drawnInk`、`ui/drawTools` | 箭头任务、炮击 | 随 15 |
| `audio/director`、`audio/score` | `homeThreat` | 随 5、13，否则首都遇袭没有音乐变化 |
| `snapshot` | 整个 `Faction`，另对 `fronts`、`command` 逐项裁剪 | 删字段时去掉裁剪；`groups`、`forcePlan` 是普通数据，已随之传送 |
| 存档 | `src` 中没有写到磁盘的存档，快照只在线程间传送 | 不需要转换旧存档 |
| `docs` | `AI_DESIGN`、`COMMAND_V2` 主要描述旧结构；`V6_DESIGN` 只有第 3 章；`SUPPLY_DESIGN`、`STAGE_E_SPEC`、`LABS`、`DOCTRINES`、`BALANCE_SPEC`、`UPGRADES`（`staff`）有引用 | 前两份归档（`AI_DESIGN` 中战斗与移动的公理先移出）；`V6_DESIGN` 不归档，第 3 章已标明被取代；其余逐处改 |
| 根目录 `README.md`、`README.zh-CN.md` | 方面军可以拒绝命令、“强制执行”的旧含义、数字键 1–8 展开方面卡、“How a war plays”和“Under the hood”里的指挥层级 | 与切换同一次提交改写 |
| `scripts` | 约 19 个脚本读方面军，主要在 `lab/command`、`lab/trace`、`lab/breakthrough` | `lab/command` 与 `hqtrace` 测的就是旧结构，重写或删除；其余只读标签 |


### 3.1 界面、绘制、补给的读者：逐个清点（2026-12-24）

开关打开时，下列读者都不再读 `fronts`、`frontId` 或方面军类型；删除方面军时每一行都是“删掉旧分支”，不是改写。

| 读者 | 开关打开时 | 删除方面军时 |
|---|---|---|
| `ui/fronts.ts` | 只剩旧的方面卡（`FrontCards`），隐藏且不刷新 | 整个文件删除；`ui/hud` 的 `fronts` 字段与 4 行、`game.ts` 的 `expandedFront`、`ui/context` 的 `followFront` 一起删 |
| `ui/hqPanel.ts`（新） | 统帅部卡、总方针、简报、战报流水；不读方面军。旧统帅部的参谋记事（`command.directives`）、预警的到达时间与回防数不显示；强制执行时写兵力比 | 删去 `COMMAND6_AB.on` 判断的旧支 |
| `ui/groupsPanel.ts` | 接替方面卡：按任务分栏的群清单、状态与原因、下任务、交还 | 不变 |
| `ui/input.ts` | 数字键选群；总方针落点的虚影从首都出发（不再找最近的方面军） | 删旧分支与 `nearestFront` |
| `ui/labels.ts` | `bodyLabel`、`nearestBodyLabel` 给群名；战报定位不查方面军 | 删 `frontLabel` 与两处旧分支 |
| `ui/selection.ts`、`ui/zones.ts`、`ui/trenchLines.ts` | 所属战斗群；工事与地带写最近的群 | 删 `inPosition`（只有方面卡用）与旧分支 |
| `ui/minimap.ts` | 不画方面军命令与名字 | 删 `drawOrders` 中的循环 |
| `ui/cameraControls.ts`、`render/cameraModes.ts` | 跟随选中的群（`kind: 'group'`） | 删 `kind: 'front'` |
| `render/orderLines.ts` | 只画筑垒地域及其标注（`zonesOnly`），不画方面军的命令 | 方面军部分删除，保留地带线 |
| `render/opArrows.ts` | 画兵力计划的行动：各臂空心箭头、一二梯队、肩部括线 | 删 `f.fronts` 分支，`Route` 不再借用 `Front` 的字段 |
| `render/selectionOverlays.ts` | 不画集结路线 | 删该段 |
| `render/groupMark.ts` | 选中群的标记；远景写各群名字 | 不变 |
| `sim/supplyMission.ts` | 只有群的任务（键 `g<群号>`），`Mission.frontId` 为 -1 | 删 `rawKey`、`sectorGroups`、“小部队并入本方面”一段和 `frontId` 字段 |
| `sim/convoy.ts` | 卡车为谁出车只记在 `TRUCK_KEY`；不写 `u.frontId`，不查方面军 | 删四处旧分支 |
| `sim/supplyState.ts` | `cutByFront`、`supplyHoldsFront` 只有 `frontSpear` 读 | 随 `frontSpear` 删除 |
| `ui/battleReport.ts`、`ui/results.ts`、`ui/statsOverlay.ts`、`sim/stats.ts` | 不读方面军（战报与终局统计按阵营、兵种、地点） | 不变 |
| `ui/musicCues.ts`、`audio/*` | 不读方面军；只读 `homeThreat`（兵力计划仍在写 `alert`、`active`） | 不变 |
| 通知 | `log.frontOpened`、`frontMerged`、`frontFallBack`、`frontFromCluster`、`frontTierUp`、`frontDeclined`、`frontWithdraws` 由旧模块发出，开关打开时无人发 | 连同文字一起删。群没有“开设、合并”；行动的通知由 `groups/opNews.ts` 发 |
| 文字 | `ui/i18n-groups.ts`：讲方面军的句子在开关打开时的写法（总方针五条说明、`dir.how`、帮助、简报 `brief.body6`、镜头提示、`zone.unheld`、`draw.forceAuto` 等），`t()` 先取它 | 用它替换同名条目，删 `front.*`、`order.*`、`resp.*`、`log.front*` |

### 3.2 玩家的命令：旧 → 新

| 今天（方面军） | 战斗群下 | 备注 |
|---|---|---|
| 总方针 Z X C V B，可点选方向 / 重点，筑垒可拖线 | 相同；兵力计划按它取舍（`directiveInput`） | |
| 强制执行（方面军不得拒绝） | 保留，含义改为：带方向的进攻总方针强制时，兵力比不足也在该方向发起战役（保卫首都的兵力不动），命令有效期间不因敌军增援而放弃；统帅部卡写兵力比作警告（`PlanPrefer.force`，由 `planForce` 读） | 手划的进攻箭头本来就不因兵力比被拒绝，只警告 |
| 自动统帅开关 | 相同 | 关掉时留下的是最后的立场，不是方针的名字（8.1） |
| 自动工程开关 | 关掉后工兵只去玩家自己下令的工地：画的防线、筑垒地域、经济区、升级、雷场（`groupWorks.orderSite`）；打开时这些工地也先于统帅部的 | |
| 数字键 1–8 展开方面卡 | 1–8 选清单里的第 n 个群，再按一次放开 | |
| 点方面卡：定位指挥官 | 点清单里的群：镜头移到群中心 | |
| 双击方面卡 / F：镜头跟随方面军 | 清单上双击该群，或选中后按 F | |
| 方面卡“前往目标” | 选中群后的“到任务区”按钮 | |
| 方面卡档案：战法、阶段、姿态、到位人数、命令已下多久 | 清单写任务、状态、原因；行动的阶段由地图上的箭头表示。选中群后的原因行写到位人数（`BattleGroup.facts`） | 到位人数由模拟线程每秒数好（`groups/groupFacts.ts`），随群传到界面。命令已下多久 **没有对应**：那一行写的是当前状态持续了多久 |
| 方面卡上的指挥官：血量、状态、阵亡后补任倒计时 | 选中群后一行写指挥官血量，或“无指挥官 · 新指挥官 mm:ss 后到任” | |
| 方面军规模等级与“战线过长”标记 | 选中群后写“现有 / 编制”数；规模加成归指挥官（`groupCommanders`）；守地的群的地段比它的班能站满的长时，原因行写两个长度（`group.stretched`） | 同上；只在选中该群时看得到 |
| ★ 主攻方面 | ★ 改指“你下达的任务”；统帅部的主攻由行动箭头表示 | 含义变了 |
| 划进攻箭头（T）、防御线（L）、炮击、优先级 | 相同；不选部队时就近抽群，至多一半，标牌写兵力比 | |
| 给一个群直接下任务：防守、进攻、预备队、后撤、交还 | 新增 | 炮兵群的进攻、防守变成他的 `support` 任务：在射程内就位、打那个地点；守备群是固定火力，不提供任务，命令会被拒绝并说明。群合并时玩家的任务优先：合并后的群接着执行并留在原箭头或防线上；两个群有不同的玩家任务则不合并；群被全歼时写日志（`log.groupOrderLost`） |
| 部队命令：移动、攻击移动、固守、撤退、归建（G） | 相同；归建回到所属的群 | |
| 出兵时指定方面（`queueUnit.frontId`） | 界面一直传 -1（由统帅部安排），没有损失 | 字段归 a270 删 |
| 地图上的方面军命令线与名字、小地图上的方面军名 | 行动箭头、群的标记与名字 | |
| 通知：方面开设、合并、回防、拒绝、扩编 | 战役的通知，每个事件一条，只发给本方：发起（附兵力比）、突破口打开、合围、歼灭、达成、放弃（附原因）（`groups/opNews.ts`） | |

## 4. 删除顺序

每一步之后都应能编译，并能跑一场开关打开的对局。前一步没完成不做后一步。

1. **补缺口**：只剩 5（平时守指挥点）和 11（等援军靠近再突围），以及第 1.2 节的两项。没有接通的玩家命令必须拒绝，不能返回成功。
2. **开关默认打开**，旧代码仍在，可以对照。跑兼容性审查和 30 分钟对局；第 1 节的“已写”在这里变成“已验证”。
3. **单位层**：`thinkUnit` 只留补给卡车；删 `squadLadder`、`tacticsUnit`、`tacticsCrew`、`behaviorCrew`、`behaviorOps`、`crewai`、`roleFire`。
4. **阵位与分派**：`frontslots`、`supportPosts`、`frontAssembly`、`trenchPosts`、`trenchManning`、`frontSpear`，以及 `sectors`、`defence` 中派兵的部分。
5. **总部**：`command`、`sectorAxis`、`envelop` 的分派部分、`pocketCommand`、`rearTask`、袭扰各文件、首都防卫各文件、`doctrine` 的步骤。
6. **方面军**：先换掉第 2.3、3 节的读者，再删 `fronts`、`frontops`、`theatre`、`frontresponse`、`compliance`、`directive` 的旧部分（留下的函数见 2.1、2.2），
   最后删 `Faction.fronts`、`Unit.frontId`、`opRole`、`spearhead` 字段。
7. **收尾**：删开关本身、只服务旧代码的 A/B 开关、数值表和 `rules.json` 条目；重跑 `cutover-reach`，逐个确认剩下的函数有人用。

## 5. 工事需求（缺口 2）

`groups/groupWorks.ts`，每秒一次；其中规划按总部原来的 5 秒节奏。

- **修什么。** 守地的群（`hold`、`garrison`、`block`，以及已经拿下据点的 `take`）：900 米内有已知敌人就修一座碉堡；受威胁（2 级以上）时
  修两座碉堡、一座地堡、一片雷区；敌方有坦克时加一个反坦克炮位。没有已知敌人就只有各班自己挖的战壕。
  不属于任何群的工程仍由 `fortplans.planStructures` 规划：首都防线、筑垒地域、玩家画的防线、战壕等级、铁丝网、修理、后方劳工。
- **谁去修。** 所有工地统一分配一次（`dealEngineers`），取代每个规划各自挑人：玩家的工程按等级在前（“低”排在总部的之后），然后按工程种类、
  所在群的威胁、距离。工兵把手上的活干完才换；只有玩家的工程能把他从总部的活上叫走。工兵在本群区域内干活；区域内没活、
  本群又不受威胁时，去不属于任何群的工地。
- **不在敌方地面上修。** 工兵能修的地方按他自己的命令区域算，也就是本群站立的地方；`pin` 的任务区域，以及 `attack`、`exploit`、`take`、`raid`
  尚未拿下的区域是敌方地面，总部的工地不派人进去（`mayBuildAt`）。
- **进攻轴线上的桥和障碍。** 浮桥、修桥、破障改读战斗群的轴线（`groups/groupAxes.ts`）。
- **不需要存档。** 需求按区域里已有的工事现数，被毁的自然再要。首都防线、筑垒地域、画线的施工计划仍在模块内存里，不在 `Faction` 上；
  现在没有写盘的存档，所以没有影响。

首都防线、雷区的朝向在警报时跟随威胁，平时朝出口。

**实测**（一局，种子 21，两方都由总部指挥，10 分钟）：双方完成碉堡 3 座与 4 座、战壕 18/21 段与 17/17 段。接入前一段都不会修。

**按群修的碉堡和地堡为什么少见：缺零件。** 同一种子再跑 16 分钟（2 分 30 秒之后每 5 秒看一次）：守地的群有 91% 的时候在 900 米内
有已知敌人，但双方只有 14% 的时候零件够 150（碉堡价格 50 的三倍，`TIERS.spareMul`）。两个条件同时满足占 21%。期间按群修了 7 座碉堡，
都在一方；没有一座地堡（要 300 零件）。手工场景也一样：敌人在 500 米、零件 160 时开工，120 时不开工；敌人在 1000 米时，零件再多也不开工。
距离、选址和工兵都不是原因。

**余量（2026-12-24 改）。** 被攻击的地段，或已确认有敌军正朝它来的地段，零件够一座的价格就开工；平静的地段仍要三倍（`groupWorks.spareFor`）。
步枪班没有被挤掉。同一棵代码树，只差这一条规则，普通难度，每种各一局：

| 局 | 规则 | 新造步枪班（甲 / 乙） | 新修工事（甲 / 乙） |
|---|---|---|---|
| 种子 21，16 分钟 | 新 | 49 / 47 | 15 / 5 |
| | 旧（一律三倍） | 44 / 34 | 9 / 5 |
| 种子 7，12 分钟 | 新 | 11 / 22 | 8 / 10 |
| | 旧 | 19 / 16 | 10 / 9 |

两局合计：新 129 个班、38 座工事，旧 113 个班、33 座。单方有升有降（种子 7 甲方 19 → 11），只有两局，不能说新规则让步枪班变多，只能说看不出总体减少。

## 6. 指挥官（缺口 12）

`groups/groupCommanders.ts`，每秒一次。

- **数量**：与开局相同（`rules.command.fronts_initial`，3 名）。旧规则随方面军增加而增加，新规则不增加。
- **带哪个群**：先第一梯队（`attack`，梯队 0），再守着被攻击地段的群（2 级以上），再最强的群。记在 `BattleGroup.commanderId`。只有两种情况换：
  其中一方不在了；或有这样的群没有指挥官，而他带的群两者都不是（最近的一位过去）。计划不需要另外输出，读的是它给的任务种类、梯队和级别。
- **位置**：群后方 200 米、离敌占地至少 200 米的一块区域，作为普通的 `UnitTask` 下达，由单位层行军、找掩体、避炮火。
- **补缺**：阵亡后过 `commander_respawn_seconds`（90 秒），按原价补一名。
- **作用**：离他 500 米以内的本群成员精度高 11%、士气损失少 11%（`commanderBonus`）。旧方面军等级加成（扣除“拉长”惩罚）按单位平均是
  0.110（种子 21，1 至 14 分钟，双方）。他阵亡就没有，补缺的到位才恢复；没有“60 秒只守不攻”。
- **总量比旧结构小得多**：3 名指挥官的群只占全军约 17%，其中约八成在 500 米内，全军平均约 0.016，旧的是 0.110。
  只有开局约 60 个单位时略高于旧值（合计 3.2 对 2.8）。总量变小已被接受：少数几份给主攻和被攻击的地段。
- 界面 `ui/selection` 仍写“某方面指挥官”，切换时改为群名（`ledBy`）。

## 7. 测试：删掉哪些，它们保护的是什么

63 个测试文件至少用到一个停止运行的函数。大多数只是借用一个辅助函数，改一行即可。下面是真正检验旧行为的。
“保护要求”与实现无关，是新结构也必须满足的那一句；“新测试”按用例标题核对。

| 旧测试 | 保护要求 | 新测试 |
|---|---|---|
| `sectors60` | 防线处处有主；人不够时加宽并报告，没有悄悄空出的地段；失守时邻段弯回而不离线 | `forcePlan60` 有前两条；弯回没有 |
| `defence60`、`ops60b` | 威胁按看见的判断，由事件开始和结束（不按持续时间；代码未改，见 1.2）；突破口遭反击；被围先环形防御再突围 | 识别仍由原测试覆盖（`detect` 保留）；反击在 `forcePlan60`；后退时轮流掩护、换防时先到后走在 `handOver60`；突围时机（等援军靠近）没有 |
| `ops60` | 一个单位只有一个主人；玩家的命令总能取走单位；不能按时走通的路线不走；不炸自己进攻路线上的桥 | 归属在 `battleGroups60`；桥在 `cityFronts60`（作战轴线经过的桥不装药）；路线没有 |
| `ops60c`、`pace60` | 按优势决定行动规模；势均力敌时至多一个主攻；敌重兵当面的部队不抽走 | `forcePlan60` |
| `ops60d` | 警报不召回口袋里的部队；守军不反复派出又撤回；行军绕开路边之敌 | 前两条部分在 `forcePlan60`；绕行没有 |
| `envelop60` | 两翼各自都有局部优势、包围圈里有值得的目标才做包围（总兵力相当也可以；旧规则“势均力敌不做”已放弃）；一翼失败另一翼继续 | `forcePlan60` 有第一条；第二条没有 |
| `support60` | 反坦克炮有自己的位置，只为明显更好的位置移动；优势越大越大胆 | 第一条在 `unitAction60`；第二条现在由局部优势和计划的价格体现（`V6_DESIGN.md` 第 3 章的说明），`forcePlan60`；旧的 `BOLD` 表（`support60`、`pace60`）随代码删 |
| `frontAssembly51`、`duelStorm51`、`storm`、`crowd51` | 攻首都先集结再一起上，不零星送死；各部分占不同弧段 | 集结在 `groupExec60`；围城任务在 `forcePlan60`；首都战斗到终局在 `lastBattle60` |
| `endgame51`、`warFocus51`、`press51`、`duelSweep51` | 只剩两方时总有一方去结束战争，且不来回换；优势方封堵出口、清空地 | `lastBattle60`：强的一方选定目标、围城并坚持，首都前有敌人时第一梯队打通之前不派围城的群，弱的一方不进攻。弱方收缩在 `raidInput60`。封堵的位置在 `doctrineInput60`。两方势均力敌没有 |
| `homeguard`、`homeForecast`、`homeSpread51`、`forcedRecall` | 小股偷袭首都会被发现并按比例应对；远处的大军不引起全线召回；指挥点始终有人 | “家里有威胁不召回进攻”在 `forcePlan60`；小股偷袭的发现、方向和按比例应对在 `lastBattle60`；指挥点始终有人没有 |
| `secureRear52` | 空据点有人去占；够不着的地方换路再试，之后放一放；损失会补 | 第一条在 `forcePlan60`；“换路、放一放”新结构没有（7.2 第 9 条） |
| `garrisonPosts51` | 一个城镇的守军分散在全镇，不挤在一点 | `groupExec60`（环形防守） |
| `trenchManning`、`trenchPosts51`、`digIn*`、`fieldworks` | 守军进战壕而不是站在旁边；每段一个班；没开工的退钱 | 进战壕在 `unitAction60`，各班挖一次在 `groupWorks60`；没开工的退钱在 `kept60` |
| `drawnOrders60` | 收费、开工、退款、进度正确；箭头的部队归还 | `playerOrders60`、`groupDemand60`；收费与退款仍由原测试覆盖 |
| `econwar`、`doctrines`、`escortCap51` | 袭扰队小、挑弱的目标、守备强时不去；护送有上限；四种学说打法不同 | `raid` 的执行在 `groupExec60`；目标、守备、数量、间隔、护送在 `raidInput60`；学说在 `doctrineInput60` |
| `fronts`、`directive`、`theatreHold51`、`frontLineHold` | 玩家的命令有约束力，不被总部改写；防线不来回挪；指挥官会补 | 第一条在 `directive60`、`binding60`；第二条在 `forcePlan60`；指挥官在 `groupDemand60` |
| `fireHalt51`（“halt to fire”一组，7 个用例） | 步兵停下射击，不边走边打；进攻时轮流前进，不冻结；后撤时不停下射击 | `fireHalt60`：同一片空地、同样的战斗，班由 `Unit.order6` 派出。旧用例的班由方面军的岗位派出，开关打开时没有任务，所以不动 |
| `liftRide51`（票据、集结、行程，6 个用例） | 远处的新兵和长途行军坐卡车；卡车有限；阵亡的车要等补充 | `liftRide60`：目的地是群给他的地方，不是方面军的位置；整群一起坐车或都不坐，中途各段不下车。车辆的归还与损失由同一段代码处理。总部的群自己行军时默认步行（`GROUP_LIFT_AB` 关）：四方 6 个种子 × 600 秒，开与关据点数相同（801 : 801，见 `LABS.md`）；玩家的命令和包围的合拢臂（`riders`）照常坐车 |
| `roadside`（“shelled squads take cover in buildings”第一个用例） | 挨炮击的班进旁边的房子，炮击期间留在里面；进攻的班要更多炮弹才进 | `shelter60`：守地方、去占无人据点、进攻三种任务 |
| `routeQueue`、`warRecord`、`fullauto`（警报期间不攒研究经费） | 只是夹具依赖旧结构：手动行军的班会被战斗群带走；没算进投降的班；警报被计划每次重写 | 已改夹具，开关两边都绿，不需要新测试 |
| `fullauto`（20 分钟不下命令） | 会研究；总方针随战局改变 | `directiveName60`：方针是计划所做之事的名字，见 8.1 |
| `events`（作战与命令的流水） | 作战的开始、结果和占领都有记录，且可重现 | 交战和占领的记录不变；作战的开始、突破、结束由 `opNews` 记（`opNews60`）。`BattleLog.ops`、`directives`、`responses` 只有旧方面军在写，只有 `scripts/strategy`、`scripts/challenge`、`lab30` 在读，随方面军一起删 |
| `engineers60c`（进攻的工兵剪铁丝网） | 进攻轴线上的工兵先去清障 | 同一用例现在对两种轴线各跑一次（任务板的、战斗群的） |
| `infiltration`（反应组、后方清剿） | 越过防线或进入后方的敌人会被发现，并有人去打 | 发现与报警不变（`infiltration` 其余用例）；派谁去由 `rearAnswer` 决定（见第 2 节第 8 行） |
| `structures`（“a holding front mans every pillbox / bunker”） | 守军进驻自己地段的碉堡和地堡 | `groupWorks60`：区域内的碉堡进一个班，地堡进机枪组 |
| `muster51`（“a town-built order rolls out at the capital gate nearest its front”） | 新兵从离去处最近的城门出来 | `groupArrivals60`：去处是群，不是方面军 |
| `movement51`（“a holding squad that walked onto the objective …”） | 守军按自己的位置找掩体，不挤在据点中心 | 守军的位置在 `groupExec60`、`unitAction60` |
| `supply60`（“a party far ahead of its front …”） | 远离主力的部队有自己的补给点 | 补给任务就是战斗群（`supplyMission.groupMissions`） |
| `fireMission60`（“ships with the HQ's own missions off …”） | 开关关闭时总部不自己开炮 | 开关打开时炮兵群开火是设计：`groupFires60` |
| `rout60`（被赶出阵地的班休息更久） | 失去阵地的班休整更久 | 同一用例，任务由 `Unit.order6` 给出 |
| `squadLadder52`、`tactics`、`armour` | 先找掩体再趴下；不攻击未被压制的敌人；重火力下会溃退也会重整；少数坦克不单独进攻 | 溃退重整在 `unitAction60`；坦克不单独进攻只做到一半（7.2 第 11 条） |

其余 18 个用到停止函数的文件（`cutover-reach --tests`，2026-12-25）。“删用例”指只删用到旧函数的用例，其余保留。

| 旧测试 | 用到的停止函数 | 怎么办 |
|---|---|---|
| `orderPriority60` | `orderPriority.reflex` | 反射用例随旧阶梯删；“任期 45 秒”与新规则相反，随旧的归属表删；玩家的优先级用例保留 |
| `review60` | `sectorAxis`、`drawnAxis`、`sectors` 的派兵 | 整个删；要先有“不能按时走通的路线不走”的新测试（见 7.2） |
| `reachSlots51` | `reachSlots`、`frontAssembly.assemblySlots` | 删用例；保留“长途目标在同一片可达地面上”。要求“位置必须是车辆到得了的地面”在 `kept60` |
| `stormEncircle51` | `encircle`、`storm` | 整个删：总攻人数由计划的梯队与围城任务算 |
| `review`（哨位一例） | `pickets` | 删这一例 |
| `rounds60`（火箭筒伏击一例） | `squadLadder.climb` | 用例改用单位层；带火箭筒的班留在战壕里伏击，是要保留的行为 |
| `squadRules52`（选位的用例） | `squadPosition.takePosition` | 删用例；“两个班不选同一位置”在 `unitAction60` |
| `crewHold`（一例） | `crewHold.postStands` | 删这一例 |
| `tacticsGuns`、`vision`（高处观察两例） | `vision.heightAdvantageAt`、`bestObservationSpot`、`tacticsHeight` | **待决定**：旧结构让火炮走到高处射击和观察，新的炮位（`groupFires.layPost`）不看高度；实验结果见 7.2 第 14 条 |
| `crowdLimits51` | `crowdLimits.chargesFoe` | 删用例；“一个入侵者不引来整个守军”在 `kept60` |
| `moveHold52`、`standPoint52` | `formation.disperseFront`、`standPoint.standSlot` | 删旧函数的用例，其余保留 |
| `terrainai`、`trenchSlots`、`bridgeBlock`、`navRefresh` | 单个辅助函数 | 改夹具或删用例；自动架桥仍由 `pontoon` 按战斗群的轴线做 |
| `upgrades` | `upgradestats.staffThresholdMul` | 随 `staff` 的决定（1.2） |

### 7.1 现在就是红的三个旧测试

它们检验的是要删除的代码，保持原样：不跳过，不放宽，随代码一起删。它们保护的要求由右列的新测试检验。

| 旧测试 | 随哪些代码删除 | 新测试 |
|---|---|---|
| `directive`：“a front facing a much stronger enemy at the axis declines, says why …”（重复下令后，主攻换到了另一个方面军） | `theatre.applyDirectiveNow`、`compliance`、`frontresponse` | `directive60`：重复和坚持四次，主攻、第一梯队和每个群的任务都不变；换方向不打断进行中的作战，并告诉玩家；兵力不够时拒绝，说明地点和兵力比 |
| `fronts`：“binds an attack order” | `fronts`、`frontops`，以及从方面军抽人的 `command`、`sectors`、`operations` | `binding60`：玩家的箭头，逐秒检查每个成员都在本群任务上，直到命令结束 |
| `fronts`：“binds a defend order” | 同上 | `binding60`：玩家的防线，受攻击 180 秒，无人离队，无人越过防线去追 |

`binding60` 只放过死亡、溃退和玩家直接下令的单位。

**规则：** 一个旧测试只有在它的保护要求都有新测试、或所有者决定放弃该要求之后才删除。

### 7.2 保护要求逐条核对（2026-12-25）

总开关打开，小型实验场地，不打整场战争。有这个行为的写了新测试 `kept60`；没有的写明现在会怎样、多常见、建议做还是放弃。

“所有者决定”一栏：保留（写新测试）或放弃。空着表示还没有决定。

| # | 要求 | 旧测试 | 新结构里有没有这个行为 | 所有者决定 |
|---|---|---|---|---|
| 1 | 一个地段失守时邻段弯回，不离线 | `sectors60` | 没有这句话的行为。失守的地段退到后备线，由退下去的群守住（`forcePlan60`）；邻段不弯。一个实验场景（一次）：受攻击后地段界线前后错开 150 至 250 米，群改派以后两段之间有一处约 530 米没有人守。每次突破都会遇到。**建议：放弃“弯回”；空档由兵力计划的负责人查** | |
| 2 | 被围的部队等援军靠近再突围 | `defence60`、`ops60b` | 没有（缺口 11）：被切断的群立即突围，预备队同时向它进攻，两边不等。形成口袋时才有。**建议：做**，突围等到解围的群接敌 | |
| 3 | 不能按时走通的路线不走 | `ops60`、`review60` | 没有，也不再有“按时”：放行看群是否就位，不看钟（`forcePlan60`、`groupExec60`）。但走不通的路也不查：任务在没有桥的河对岸时，坦克停在岸边，群一直报“行军中”。桥被炸后会遇到。**建议：放弃“按时”；与第 9 条一起做“走不通就上报受阻”** | |
| 4 | 不炸自己进攻路线上的桥 | `ops60` | 有：`cityFronts60` 已检验“桥在作战轴线上时不装药” | |
| 5 | 行军绕开路边之敌 | `ops60d` | 没有。行军的路段取直线，不看路边之敌。实验（12 个班，路边 6 个班，两次）：敌人离路 60 米时，260 秒后还停在那里交火，只走了三分之一，仍报“行军中”；140 米和 220 米时边走边挨打，能走到。多数行军在己方线后，不常见。**建议：放弃绕行；行军被挡住时要报“受阻”，计划已会处理** | |
| 6 | 包围的一翼失败，另一翼继续 | `envelop60` | 没有：一翼的群全部打残，整个包围以 `stopped` 结束，另一翼也收回；同一次思考可改选一个正面作战（用手工数据运行 `planForce` 确认）。只在包围时有。**建议：放弃**，单独一翼合不拢口袋；已经打开入口的一翼可另议 | |
| 7 | 两方势均力敌，战争也有结局 | `endgame51`、`warFocus51` | 有：`lastBattle60` 检验剩两方时只靠计划就打到结局，`forcePlan60` 检验 1 : 1 时也能进攻。势均力敌的完整战争没有检验；实验场对等兵力 700 秒内双方共发起 4 次作战，一个据点易手。不另写测试 | |
| 8 | 首都的指挥点始终有人 | `homeguard` | 平时没有（缺口 5）：60 秒内指挥点 60 米内没有一个武装单位。从前线后方出发的 3 个班会被拦下；但 3 个班若出现在 500 米外，78 秒走到指挥点，无人来守，**整局就输了**。很少发生，后果最重。**建议：做**，平时固定一个班 | |
| 9 | 够不着的地方换路再试，之后放一放；损失会补 | `secureRear52` | 没有。没有桥的河心据点：一个 9 个班的群一直领着占领任务，在岸边站到实验结束（240 秒），不放弃，也不换路；计划的选点不查能不能到。地图生成时少见，桥被炸后会有。**建议：做**，到不了的据点报“受阻”，到路网改变为止不再派。“损失会补”由补员按任务分配承担 | |
| 10 | 没开工的工事退钱 | `fieldworks` | 有：`kept60`（总开关打开时，取消还没动工的防线，全价退回）；已动工的不退，见 `drawnOrders60`。班自己挖的战壕不花钱；群的碉堡在开工时付款，没有预付 | |
| 11 | 少数坦克不单独进攻 | `armour` | 一半。第一梯队里有步兵群时，坦克和步兵一起走（两次实验，坦克在射程内而 200 米内没有步兵的时间为 0）。装甲群**单独**成为第一梯队时，5 辆坦克独自攻打 14 个班的城镇，交战时间的约三分之二（1134 秒中的 734 秒）旁边没有步兵。装甲群离得最近时就会这样。**建议：做**，第一梯队守方有步兵时必须带一个步兵群 | |
| 12 | 位置必须是车辆到得了的地面 | `reachSlots51` | 有：`kept60`（区域跨河时坦克在自己一岸就位；区域全在对岸时试几处后停住，不来回开） | |
| 13 | 一个入侵者不引来整个守军 | `crowdLimits51` | 有：`kept60`（36 个班的守军，背后来一个班，只有 4 个班去，敌人被消灭）。只管区域中心**背后**的敌人；从侧面或正面进入区域的由各班就地开火，不派人 | |
| 14 | 火炮利用高处射击和观察 | `tacticsGuns`、`vision` | 没有，而且影响大。`layPost` 只看距离和射程。实验（4 门榴弹炮，炮位区内有 30 米高的山，敌人在前沿前 260 米、步兵看不见，三次）：按现在的炮位，240 秒没有命中；炮放在山顶，敌人损失 47% 至 53% 的生命值。5 张生成地图的 300 个取样区里，39% 有能看 300 米以上的点，正中的点只有 13% 看得到。**建议：做**，`layPost` 在同样够得着的点里先选看得远的 | |

## 8. 总部的总方针与四种学说（缺口 13）

`groups/doctrineInput.ts`。学说的数值（`rules.json` 的 `doctrines`）和选方针的规则（`chooseDirective`、`doctrineai`）没有改，只改它们作用于什么：

| 学说的数值 | 作用于计划 | 猛攻 / 发展 / 机动 / 消耗 |
|---|---|---|
| 方针种类（`defend_below`、`contract_below`） | 防守、筑垒、收缩：不开始进攻，不投资 | 己方低于最强之敌的 0.35 / 0.45 / 0.35 / 0.35 |
| 方针的目标（`offensive`） | 总部自己的“进攻”指向哪里，计划就先开始通往那里的作战 | 首都 / 首都 / 孤立的敌军所在据点 / 首都 |
| `attack_ratio`，除以四种的平均 | 乘在所需兵力比上（`FORCE.ratio`、`minRatio`） | 0.85 / 0.96 / 1.06 / 1.13 |
| `main_share` 的倒数 | 乘在预备队份额上（`FORCE.reserveShare`） | 0.71 / 1 / 0.67 / 1 |

### 8.1 立场与方针：谁带领谁

- 学说选出来的叫**立场**（`Faction.stance`，`doctrineInput.thinkDirective`），是计划的输入：上表的“方针种类”“方针的目标”都指它。它不显示给玩家。
- 自动指挥时，**方针只是计划正在做什么的名字**（`directiveName.nameDirective`，在 `thinkForce` 算完计划之后写），没有计时器，计划不读它：

| 计划的状态 | 方针 |
|---|---|
| 有作战且已放行（之后各步等待自己的放行时不改口） | 进攻，指向作战目标 |
| 按缩短的防线收缩 | 收缩 |
| 没有放行的作战，敌军已在防线之内，或首都告急 | 防守 |
| 作战还在集结，或只占无人据点 | 推进 |
| 没有作战，因为立场不许进攻 | 立场自己的名字（防守、筑垒） |

- 玩家下的方针带领计划，绝不被改写；读它的一处是 `directiveName.leading`：玩家的方针有效时用它，否则用立场。到时交还总部的规则不变（`auto_resume_s`；“推进”是交还的命令，指了地点的保留 60 秒）。
- 玩家关掉自动统帅而自己没有下方针时，`f.directive` 改为最后的立场：否则突破或告急那一刻写下的“防守”会一直领着计划。
- 投资和袭扰读 `leading`，不读名字，所以改名不会反过来改变行动。

- 经济：投资意愿、生产配比、上限、升级次序原来就直接读学说，不变；方针变为防守或收缩时投资停止。
- 袭扰：`raid_rate`、`raid_targets` 决定间隔和目标种类，`raid_on_defence` 决定防守时是否照常。
- 收缩：`contractLine.ts` 把现有防线朝首都等形缩短，直到能作战的群并排站得满、预备队仍留得出，不近于首都 600 米。只在开始收缩时定一次；连预备队也填进去仍守不满时才再缩。不考虑新防线是否靠河。
- 玩家一方：玩家的方针始终有效。只有 `autoCommand` 打开、且没有生效的手动方针时，才按他抽到的学说行动。
- 没有对应的：占领分遣队的多少（计划按群数派）、受伤后撤的血量、哨位间距、方面军密度。
- “孤立的敌军”在旧结构里按敌方方面军的位置找；打开时改为在敌方据点上找。
