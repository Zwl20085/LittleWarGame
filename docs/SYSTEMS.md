# 谁说了算：每个问题只有一个回答者

写新系统之前查这张表：你要问的问题已经有人回答，就调用它；它答得不够，就扩充它，不在旁边再写一个。
右栏是现在还没有统一的地方，编号见 [COMPATIBILITY_WORKLIST.md](./COMPATIBILITY_WORKLIST.md)。加了新的公共问题，在这里加一行。

## 判断

| 问题 | 回答者（`src/sim/` 下） | 尚未统一 |
|---|---|---|
| 我看得见他吗 | `world.knows` | |
| 不在眼前的敌人，我知道他在哪 | `knownFoes.ts` `knownFoes`（按事件记，不按时间忘） | B4 |
| 一个单位、一处敌人值多少 | 现在值多少：`strength.ts` `unitValue`；满编值多少：`formulas.ts` `fullValue`；一处敌人：`strengthAt` | |
| 一个兵种算哪一类（编制、群里的任务、拖车、升级、掩蔽、弹药……都按类别查，不另写兵种名单）；挨高爆弹的倍数、占地的分量、要不要拖车 | `docs/data/units.csv` 的 `arm`、`he_mul`、`line_weight`、`towed` | |
| 一个兵种怎么显示（名字、图标、战报次序、一堆里显示谁） | `render/unitCards.ts` | |
| 一种间接火力怎么打（散布、弹道、离自己人多远），谁算炮 | `indirectTable.ts` | |
| 一发炮弹有没有路可走、怎么飞出去；落点附近有没有自己人 | `shellFire.ts` `openArc`、`lobShell`；`friendWithin` | |
| 进攻前的炮火准备打哪几圈、每圈要打掉多少、开始没有（侦察机、榴弹炮、火箭炮、攻击机都读它；只有它写 `Faction.prep`） | `groups/prepPlan.ts` | |
| 火箭炮连和导弹车站哪、打哪里、要几个连；一处在不在主攻方向前面（`beforeMain`）；导弹要侦察机去哪里找目标（`missileLook`） | `groups/salvoPlan.ts` | |
| 铁路能从哪修到哪、怎么走 | `railPlan.ts` `planTrack` | |
| 列车炮站哪、打哪里、何时转移、要几门；每门多久能打到一处（`railCan`） | `railGuns.ts` | |
| 双方全军谁强 | `armyWorth.ts` `armies`、`armyRatio`；几方合起来看：`worthBy`（含对未见敌军的估计） | |
| 首都怎么样了 | 全在 `capitalState.ts`，别处只读三个结果。**有威胁**（敌人会先到）：`command.homeThreat.alert`，由兵力计划写；**被围**（强敌在城下，不出兵、召回袭扰队）：`Faction.besieged`；**被切断**（出路全断，库存补充 ×0.4、自身产出 ×0.65）：`Faction.cutOff` | |
| 敌军大约多久到首都（首都卡片在有威胁时附带显示） | `capitalState.ts` `homeArrival` | |
| 几个单位才算一股 | `commandTable.ts` `BODY_UNITS` | |
| 这一方是不是大势已去（国防圈不再补人） | `capitalDefence.ts` `ringSupported` | |
| 这里补给通不通 | `supplyField.ts` `linkedAt`；一个单位断没断：`supplyState.ts` `isCutOff` | |
| 谁坐卡车走 | 借来的车：`liftRide.ts`（新兵、战斗群的每次长途行军、突破口的后续步兵）；此刻能不能上车：`movement.ts` `rideUnsafe` | |
| 岸上什么值得舰炮打 | `naval/shore.ts` `shoreMarks` | |
| 海路通不通（港口被封锁没有） | `naval/seaLink.ts` `seaLink`；补给网只经 `supplyField.buildField` 读它 | |
| 舰队造什么、每艘船做什么 | `naval/fleetPlan.ts` | |
| 哪些船编成一队、去哪片海岸外炮击；登陆前海上安不安全、滩头打过没有 | `naval/squads.ts` `formSquads`、`bestStation`；`seaHeld`、`shelled` | |
| 潜艇看不看得见 | `naval/ships.ts` `dived`，经 `world.knows` 和 `navy.seaSight` | |
| 船上的飞机去哪里 | `naval/shipAir.ts`；攻击机的目标仍由 `airPlan.strikeTarget` 选，战斗机和陆上的一起由 `airPlan.meetThem` 派 | |
| 战斗机拦截谁、护送谁、在哪巡逻；这片天空谁占优 | `airPlan.ts`（`meetThem`、`escort`、`patrol`、`skyMul`）；天上看得见的敌方战斗机 `airCombat.fightersKnown`，侦察机能不能去 `airCombat.clearSky`，敌机算不算飞到我们头上 `airCombat.overUs` | |
| 天上的飞机打谁、受伤、坠落 | `airCombat.ts`；高射炮和舰炮打飞机也经它的 `strike` 扣血 | |
| 打不打登陆、哪个群去、打哪里 | `groups/landing.ts`；舰队用 `landingsOf` 读 | |
| 口袋封没封住 | `groups/pocketClosed.ts` | |
| 这是谁的地 | 部队占着的：`frontline.ts` `ownerAt`；按最近的城镇和首都分的（战线、盟约）：`sectorLine.ts` `placeMap`，按点查 `pactGround.ts` `groundOf`；玩家画的和下令建的：`groundSeenBy`（迷雾里只按他看得到的）；占没占城镇：`objective.owner` | B3 |
| 生成的地图上地面多高 | `mapgen.ts`（低地起伏，山和丘陵平均抬多高）；抬高的部分是什么形状：`massif.ts` `erodeMassif` | |
| 首都有多大 | `capitalSize.ts` `homeGrowM` | |
| 打哪里、什么时候打 | `groups/forcePlan.ts`；打谁只由战争目标 `groups/campaignGoal.ts` 定 | |
| 上面的命令是什么（玩家的方针或总部的立场） | `groups/directiveName.ts` `leading`；立场由 `groups/stance.ts` 定 | |
| 一方按什么参数指挥（出兵、优势、预备队、合围、袭扰、投资、研究） | `template.ts` `steering`、`Faction.template`；数值在 `rules.json` `templates` | |
| 自动花钱能花多少 | `purse.ts` `freeP`、`freeM`、`setAside`；攒、付、退：`saveUp`、`payFrom`、`giveBack` | |
| 屋里的班组朝哪边、从哪边来的火被墙挡住 | `shelter.ts` `atWindows` | |
| 城镇街道的格子在哪里 | `terrain.ts` `streetGrids`（画面也读它，不再自己推算）；朝哪边、街区多宽：`roadShape.ts` | |
| 生成的地图上路怎么走 | 连哪两处、过哪座桥：`mapgen.ts`；走成什么样（并线、拉直、进城，两桥相叠时并成一座）：`roadShape.ts` `shapeRoads` | |
| 地图是哪种地形（平原、群山） | `MatchConfig.land`；群山的山、谷、隘口、主峰：`highland.ts` | |
| 地图奇观是什么、在哪里 | `wonder.ts` `siteWonder`（群山：`obeliskAt`）；模型 `render/wonder/wonder.ts` | |
| 哪些敌舰值得用战术导弹打、舰上能拦下几枚；几辆车一起打 | `naval/coastMissile.ts` `menaces`、`stops`；`groups/salvoPlan.ts` `seaMark` | |
| 谁看得见一枚导弹和它的发射 | `missileSight.ts` | |
| 飞机和打它的炮火在画面上画多高（真实高度在 `air.ts`） | `render/airHeight.ts` | |
| 一件武器的炮口、飞行尾迹和爆炸长什么样 | `render/fx/arsenal.ts`，一件武器一行，只选样式和大小；样式是模板里的一行数字：爆炸 `recipes/blast.ts`，炮口 `recipes/guns.ts`。加武器就加一行，不另写效果。烟和火的贴图由 `assets-src/fx/bake` 算出来 | |
| 岸上和陆上的敌军、前进补给堆、机场值多少炮火（火箭炮、导弹、列车炮、舰炮、飞机；榴弹炮数人头，见 `fireMission.worthNear`） | `targetWorth.ts` `worthTo`、`thingsSeen`；各家打掉几成是自己的一行 `Takes` | |
| 一方的东西能不能当目标（敌对，而且没有因结盟放过） | `pactRules.ts` `fairGame` | |
| 中队去哪里、轰炸哪几个城镇或机场、下一架买什么、在哪建前进机场 | `airPlan.ts`；玩家给中队的命令（`Wing.order`，`commands/air.ts`）优先，有命令的中队统帅部不碰 | |
| 机场能不能起飞、有几个空停机位、能不能整备、值不值得打（`fieldWorth`） | `airfields.ts`；场地在哪、多大（`Strip`）：`airstrip.ts` | |
| 兵力计划（`judgeForce`）能读到什么 | 只有参谋的副本：`staff.ts` 的 `StaffAsk`。计划要读新的战场状态，先加进 `StaffAsk`，否则副本里是旧值（`tests/staff61.test.ts` 用短战局对照，能发现大多数遗漏，不是全部） | |
| 要造什么兵 | `groups/groupProduction.ts` | |
| 一个兵种属于哪种战斗群 | `groups/battleGroups.ts` `kindOfSlot`（没登记的直接报错） | |
| 谁能过桥、什么时候过 | `crossingArbiter.ts`（卡车先由 `crossingTraffic.ts` 决定派不派） | B8 |
| 玩家看到什么消息 | 界面右侧一条流 `ui/wirePanel.ts`：统帅部日志（`world.log`，模拟写）和部队电报（`ui/wire/reporter.ts` 只读战场找时机，文字在 `ui/wire/text*.ts`，加一行就多一条；别处写好的一批用 `scripts/telegrams.ts` 检查并加入） | |

## 写入

| 状态 | 应当由谁写 | 尚未统一 |
|---|---|---|
| 单位的组内命令 `Unit.order6` | `groups/groupExec.ts` | |
| 单位此刻做什么（战斗单位） | `groups/unitAction.ts`；旧模块的判断要经 `groups/ask.ts` `asked` 问，不直接驱动单位 | |
| 玩家的直接命令 `Unit.manual` | `commands/`，由 `behavior.ts` 执行和收尾；盟约终止后的回撤也走它，标记 `home`（`pacts.ts`） | |
| 路线 `path`、`dest` | `movement.ts` | B8 |
| 钱 `Faction.p`、`m` | `economy.ts`；拨进和退出专项基金：`purse.ts` 的规则 | |
| 重弹药：生产、存量、装弹（`Place.heavy`、`Faction.heavyOrders`） | `heavyAmmo.ts` | |
| 前进补给堆的存货和耐久 | `supplyDumps.ts`；装卸和发放：`convoy.ts` | |
| 玩家定的袭扰群、火箭炮、导弹车数量（`Faction.groupsSaid`，没有的一项由指挥官定） | 命令 `setGroupCount`；有哪几种、最多几个：`groups/groupCount.ts` | |
| 火箭炮和导弹的打算（`Faction.salvo`） | `groups/salvoPlan.ts` | |
| 铁路线断在哪（`RailLine.cut`、`cutS`） | `rail.ts` `cutLine`；修好：`transportjobs.ts` | |
| 进攻前的炮火准备（`Faction.prep`） | `groups/prepPlan.ts`（玩家取消炮火经 `calledOff`） | |
| 列车炮的位置、朝向、开火（`Unit.railGun`）、岔线（`TransportState.sidings`）和炮击预约（`Faction.railBooks`） | `railGuns.ts`；别处只经 `bookRail`、`cancelRail`、`orderRailGuns` | |
| 哪个工兵在做什么（`dutyOf`） | 只有一本账：`engineerDuty.ts`。修桥、浮桥、炸桥、修铁路、修路各自只报“要几个人、在哪”，由 `dealErrands` 按玩家给的级别、再按这个先后统一派 | |
| 船的任务和航行（`Unit.ship`） | `naval/navalExec.ts` `setTask`；玩家的命令经 `commands/navy.ts` | |
| 海上贸易：商船和货物（`Navy.goods`、`Navy.nextTrade`） | `naval/seaTrade.ts`；收入经 `sim.economySecond` | |
| 登陆差事 `BattleGroup.sea` | 开始、换目标和结束由 `groups/landing.ts`；进行到哪一步、上下船和登陆艇由 `naval/seaLift.ts`，船在海上走不通时也由它结束 | |
| 海上补给航线 `Navy.lanes` | `naval/seaSupply.ts` `planLanes` | |
| 房屋的损伤和倒塌（占格、墙边、寻路） | `shelter.ts` `hitBuilding` → `buildings.ts` `razeBuilding` | |
| 飞机 `World.planes`（不是单位）和中队 `World.wings` | `air.ts`；起飞只经 `sendPlane`、`sendRaid`；召回只经 `callHome`；地面上的一段（停、滑、起、降、挨炸）由 `airfields.ts` 写 | |
| 机场（`World.econ` 里的一种建筑） | 建、毁、占领同别的城镇建筑：`econ.ts`；修跑道：`airfields.fieldSecond` | |
| 兵力计划的记忆 `Faction.forcePlan` | `judgeForce` 在副本上写，`orderCommand` 用 `takeForce` 取回；两次之间不要在别处改它 | |
| 方针 | `directive.ts` `setDirective`；交还指挥权在 `groups/stance.ts`、`commands/auto.ts`，对玩家的答复在 `groups/directiveAnswer.ts` | |
