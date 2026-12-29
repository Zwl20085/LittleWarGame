# 战术模板

每一方的统帅部按**同一套参数**指挥，没有另外的“风格”。参数在 `docs/data/rules.json` 的 `templates`：

- `base`：整套参数，也是玩家亲自指挥时用的中性值；
- `sets`：配置 1–4，各自只写与 `base` 不同的几项。改打法就改这里的数，不写代码；
- `vary`：没有指定配置的一方，抽到的配置数值再按种子浮动不超过这个比例，所以同一配置每局也不完全一样。

| 参数 | 管什么 | 谁读 |
|---|---|---|
| `production`、`caps` | 各兵种权重和上限的倍数（`PRODUCTION6.bounds` 仍然限制） | `cityai.ts`、`commands/production.ts` |
| `invest` | 投资意愿 | `econai.ts` |
| `air` | 空军在收入里占的份额，相对通常的一份 | `purse.ts` |
| `upgrades` | 自动研究的顺序 | `upgrades.ts` |
| `attack_ratio` | 进攻要多大优势（除以 `base` 的值，乘在 `FORCE.ratio`、`minRatio` 上） | `template.planStyle` → 兵力计划 |
| `stay_ratio` | 打进去之后，敌我之比差到这个数以下才停手（不大于 1；动手前仍按 1.0 放弃，动手的门槛不变） | 同上，`groups/groupExec.ts` |
| `main_share` | 主攻多拿多少，少留多少预备队 | 同上 |
| `press_above` | 兵力是已知最强对手的多少倍以上就全线压上，不只靠一处主攻（不小于 1） | `groups/stance.ts` → 兵力计划 |
| `pincer` | 合围圈住的敌军算多重，大于 1 更愿意钳形 | 同上，`forcePlanInput.ts` |
| `defend_below`、`defend_exit`、`contract_below` | 弱到什么程度就守、收缩，恢复到什么程度再打 | `groups/stance.ts` |
| `retreat_hp` | 受损到多少撤下 | `behavior.ts` |
| `raid_share`、`raid_targets` | 袭扰派多少、打什么 | `groups/raidInput.ts` |

**模板不选目标。** 打谁只由战争目标决定（`groups/campaignGoal.ts`）。

## 谁用哪一组

`MatchConfig.templates` 每方一项：1–4 或 `random`。指定的照原样用；其余从按种子洗过的牌里抽，先抽没人用的（`template.drawTemplates`）。结果在 `Faction.template`，开局后不变。

- 电脑：全部参数都用。
- 玩家：指挥类参数只在自动统帅生效时用（`template.steering`），下了自己的方针就回到 `base`；投资和研究各有自己的开关。出兵配比是玩家自己的，只有开局指定了配置才从它起步；出兵面板的预设也可以随时套用某个配置的配比。

界面上只有编号，鼠标停在上面显示数值（`ui/templateText.ts`）。

比较配置：`npm run quickwar -- duel --templates 2,3`。
