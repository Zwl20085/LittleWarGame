# LittleWarGame docs index / 文档入口

**规则只有一页：[../CLAUDE.md](../CLAUDE.md)。** The rules for working on this project are in `CLAUDE.md` only. The pages here describe the
design; look up the section you need, there is no reading list. What comes after 6.0: [ROADMAP.md](./ROADMAP.md) (Chinese).

When sources disagree: the owner's latest word, then data (`docs/data/`) and code, then these pages. Correct the page
you found wrong; do not check the others.

| You work on | Look in |
|---|---|
| Anything new: who already answers this question, who writes this state | [SYSTEMS.md](./SYSTEMS.md) (Chinese); known conflicts: [COMPATIBILITY_WORKLIST.md](./COMPATIBILITY_WORKLIST.md) |
| The Rust core made from `src/sim`; how to write rules that it can take | [CORE.md](./CORE.md) (Chinese) |
| Numbers of units, weapons, rules | [data/units.csv](./data/units.csv), [data/weapons.csv](./data/weapons.csv), [data/rules.json](./data/rules.json): what the game loads |
| Command: battle groups, force plan, raiders | [ARCHITECTURE_6.md](./ARCHITECTURE_6.md) section 3, 6.12 (Chinese) |
| What became of the old fronts; player's orders old and new | [CUTOVER_6.md](./CUTOVER_6.md) (Chinese) |
| How a unit fights and moves | [COMBAT_MOVEMENT.md](./COMBAT_MOVEMENT.md) |
| Supply | [SUPPLY_DESIGN.md](./SUPPLY_DESIGN.md) |
| The sea (6.2): ports, supply ships, warships | [NAVAL_DESIGN.md](./NAVAL_DESIGN.md) (Chinese) |
| Troops by sea and landings (built); planned: archipelago map, long steel bridges, submarines and carriers | [ARCHIPELAGO_DESIGN.md](./ARCHIPELAGO_DESIGN.md) (Chinese) |
| Grenades, rockets, towed guns, fire missions, observation | [STAGE_E_SPEC.md](./STAGE_E_SPEC.md) |
| Rocket artillery (6.1), heavy ammunition shared with ships and aircraft | [SALVO_DESIGN.md](./SALVO_DESIGN.md) (Chinese) |
| The air force: squadrons, airfields, air combat | [AIR_DESIGN.md](./AIR_DESIGN.md) (Chinese) |
| Railways laid by engineers, the three railway guns | [RAIL_GUNS.md](./RAIL_GUNS.md) (Chinese) |
| Scope of 6.0 to 6.2, the owner's decisions, pacts, visual round, the four-ring capital | [V6_DESIGN.md](./V6_DESIGN.md) sections 7, 8, 10, 11, 12 (its chapter 3 is replaced by ARCHITECTURE_6) |
| Formulas; the last balance round | [BALANCE_SPEC.md](./BALANCE_SPEC.md) (Chinese); its number tables and section 6 are out of date, 11.4 is the plan |
| Game rules as a player sees them | [GAME_DESIGN.md](./GAME_DESIGN.md) (Chinese); 2.1.1 wins over its older text |
| Tactical template, upgrades, music | [TACTICAL_TEMPLATE.md](./TACTICAL_TEMPLATE.md), [UPGRADES.md](./UPGRADES.md), [MUSIC.md](./MUSIC.md) |
| What each release up to 5.1 changed (6.x: the two READMEs) | [CHANGELOG.md](./CHANGELOG.md) |
| Look and UI direction | [VISUAL_UX.md](./VISUAL_UX.md) (Chinese) |
| Building a release, the updater | [UPDATER.md](./UPDATER.md) |
| A performance or balance question | [PERFORMANCE.md](./PERFORMANCE.md), [LABS.md](./LABS.md) |

## Historical

Results and plans of finished rounds. Do not take current numbers, commands or task lists from them.

| Document | What it was |
|---|---|
| [DEBUG_LAB.md](./DEBUG_LAB.md) | Anomaly detection in whole wars (3.0) |
| [lab/](./lab/) | Stored 2.2.1 baselines of the challenge lab's experience metrics |
| [archive/AI_DESIGN.md](./archive/AI_DESIGN.md) | 5.2: one logic for command, combat and movement, with the structure of fronts. What still holds is in COMBAT_MOVEMENT.md |
| [archive/COMMAND_V2.md](./archive/COMMAND_V2.md) | Supreme HQ, fronts, front commanders (2.0 to 5.2) |
| [archive/BALANCE_LAB.md](./archive/BALANCE_LAB.md) (Chinese) | Balance rounds 1.0 to 2.2 with long multi-seed runs; several probes it names are deleted |
| [archive/STRATEGY_LAB.md](./archive/STRATEGY_LAB.md) | Operation statistics and AI rounds up to 3.0; its diagnostic scripts were local and are gone |
| [archive/CHALLENGE_LAB.md](./archive/CHALLENGE_LAB.md) | Scripted strategies against the AI, and the definitions of the experience metrics `scripts/challenge.ts` still reports |
| [archive/AGENT_HANDOFF.md](./archive/AGENT_HANDOFF.md) (Chinese) | Module boundaries and work order written before the first prototype |
| [archive/V22_SPEC.md](./archive/V22_SPEC.md) | 2.2 team spec: directive, supply stocks, per-town production, economic buildings |
| [archive/V30_SPEC.md](./archive/V30_SPEC.md) | 3.0 team spec: doctrines, fronts, roads and rail, zones, perimeter, upgrades, updater |
| [archive/V30_CODEMAP.md](./archive/V30_CODEMAP.md) | Code map made for the 3.0 work packages |
| [archive/wp-status/](./archive/wp-status/) | Status notes of the 3.0 work packages |
| [archive/VISUAL_OVERHAUL_ROADMAP.md](./archive/VISUAL_OVERHAUL_ROADMAP.md) | Plan and results of the 5.0 visual overhaul |
| [archive/VISUAL_OVERHAUL_STATUS.md](./archive/VISUAL_OVERHAUL_STATUS.md) | Snapshot of 2026-12-10: 5.0 visual status and known issues |
| [archive/PERFORMANCE_LOG.md](./archive/PERFORMANCE_LOG.md) | Performance rounds 1.0 to 5.0 |
| [archive/STAGE_E_PLAN.md](./archive/STAGE_E_PLAN.md) | Steps, acceptance figures and risks of stage E |
| [archive/LAB_RESULTS_6.md](./archive/LAB_RESULTS_6.md) | Finished lab experiments of 6.0 |
| [archive/CAMPAIGN_GOAL_AND_PINCER.md](./archive/CAMPAIGN_GOAL_AND_PINCER.md) (Chinese) | Draft behind the goal of the war and the small pincer of 6.0 |
| [archive/FOUR_RINGS.md](./archive/FOUR_RINGS.md) | How the four-ring capital was made and measured |
| [archive/PERFORMANCE_3X_FEASIBILITY.md](./archive/PERFORMANCE_3X_FEASIBILITY.md) | Study: can 3x speed hold with 1,200 units |
| [archive/ARCHITECTURE_6_LOG.md](./archive/ARCHITECTURE_6_LOG.md) (Chinese) | Analysis, steps and measurements behind the command structure of 6.0 |

Source comments, tests and the comments in `data/rules.json` still cite `V22_SPEC §n`, `V30_SPEC §n`,
`AGENT_HANDOFF §n` and `docs/BALANCE_LAB.md`, `docs/STRATEGY_LAB.md`, `docs/CHALLENGE_LAB.md`; those files are
now under `archive/`, as are `AI_DESIGN.md` and `COMMAND_V2.md`.

## Media

`media/` holds the images and clips used by the two READMEs. `scripts/readme-clips.mjs` films them again from real wars, and with
`title` the film behind the start screen (`public/assets/menu/`); what it films is listed in `scripts/readme-shots.mjs`.
