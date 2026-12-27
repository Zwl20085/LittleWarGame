# Stage E: the plan of work (6.0)

> Historical: steps 0 to 7, their acceptance figures, costs and risks. The specification is [../STAGE_E_SPEC.md](../STAGE_E_SPEC.md).

### 9.1 Steps, owners of files, checks

Files not listed are not touched. A file appears in one running step at a time. Steps on the same line of the plan below run in parallel.

```
Round 1:  0 role flag  ->  then  1 rounds + grenades   |  2 towed guns       |  3 observation
Round 2:                         4 rockets             |  5 fire missions    |
Round 3:                         6 automatic artillery + rolling barrage
Round 4:                         7 headcount 12
```

Start only when the four engineers' work is committed. Step 0 touches 64 files and must be alone.

| Step | Files it owns | Lab scenarios (new ones in italics) and acceptance |
|---|---|---|
| **0** Role flag | `units.csv`, `data/types.ts`, `loader.ts`, `formulas.ts`, the A and B sites | No effect: same `simhash` before and after on 3 seeds; the grep test |
| **1** Rounds, grenades | new `rounds.ts`; `closeAssault.ts`, `upgradekit.ts`, `squadTable.ts`, `beltWorks.ts`, `settlements.ts`, `convoy.ts`, `muster.ts`, `snapshot.ts`, `types.ts`, `ui/selection.ts` | *`nade-trench`* (3 squads assault 1 in a level-1 trench after suppression): attacker wins 55-80 %; with `ROUNDS_AB.grenades=off` at least 15 points fewer. *`nade-defence`*: close defence costs the attacker 10-30 % more. `supply-sustained-mixed`: delivered / used within 3 %, mean ammunition within 2 points of off |
| **2** Towed guns | new `tow.ts`; `movement.ts`, `march.ts`, `world.ts` (navFor), `riverProfile.ts`, `sectors.ts` (`support`), `sectorTable.ts`, `behaviorCrew.ts`, `crewai.ts`, `defence.ts`, `render/unitViews.ts`, `units/convoy.ts` | *`tow-move`* (movement: 6 guns, 1,200 m of road): 4 times faster than by hand or more, none stuck. *`at-placement`* (command, line with a tank lane): 80 % of set guns see tank ground at 100 m or more. `gun-*` and `heavy-v-guns-*` of `facing` keep their bands |
| **3** Observation | new `observation.ts`; `sim.ts` (updateVisibility), `terrainrules.ts`, `combat.ts` (indirect target test, sigma), `config.ts`, `supplyField.ts` (`denierAt` only) | *`guns-blind`*: no observer, no aimed shell. *`guns-observer`*: with one squad in sight, shells land within 1.3 of today's mean miss. `artillery` group: guns' share of kills not below 70 % of now. `supply-*` unchanged in open mode |
| **4** Rockets | new `rocketTeam.ts`; `weapons.csv`, `combat.ts` (one call), `squadLadder.ts`, `tacticsSense.ts`, `armourFacing.ts` (`dangersTo`, `waitsForSide`), `stats.ts`, `kits.ts`, `fxRouter.ts`, audio recipe | *`rocket-medium-side`* (3 carriers, 40 m): kills 40-70 %. *`rocket-heavy-front`*: at most 10 %. *`rocket-ambush`* against tanks with and without infantry: escort halves the loss or better. `waitSide` A/B on `gun-*`: turn on for guns only if exchange improves by 10 % |
| **5** Fire missions, player tool | new `fireMission.ts`, `fireTable.ts`; `unitIntent.ts`, `tasks.ts`, `combat.ts` (`fireAt`), `behaviorCrew.ts`, `supplyTable.ts` (rows), `commands.ts`, `commands/drawn.ts`, `ui/drawTools.ts`, `i18n-drawn.ts`, drawn-order ink | *`barrage-map`* / *`barrage-observed`*: 24 shells on a box with 4 squads; observed does 1.6 times the damage or more. Safety: 0 shells of a mission with own troops inside its safe distance at opening. `takenWithoutTransfer` = 0 |
| **6** Automatic artillery | `fireMission.ts` (planner part, new `firePlan.ts`), `command.ts` (one call), `drawnAxis.ts` (`prepUntil`), `fireGroups.ts`, `supplyField.ts` (beaten stamp) | *`axis-prepared`* (axis-vs-line with 6 howitzers a side) A/B `FIRE_AB.preparation`: attacker's losses down 10 % or more, H-hour delayed 60 s at most. *`defensive-fire`*: penetration no deeper than off. *`guns-duel`*: counter-battery kills or moves a firing battery in 90 s in half the runs. *`interdict-bridge`* (supply): trucks delivered down 15-40 % |
| **7** Headcount | `units.csv`, `weapons.csv`, `rules.json`, tables named in 7.1; renderer layouts | 7.3 |

Conflicts to respect: `combat.ts` is touched by 3, 4 and 5. Step 3 must be merged before round 2; in round 2, step 5 owns
`combat.ts` and step 4 asks it for the one call. `behaviorCrew.ts` goes from step 2 to 5. `supplyField.ts` goes from 3 to 6. `sectors.ts` belongs to
step 2 only. `armourFacing.ts` must be finished by its present owner before 4.

New scenario files: `scenarios/grenades.json`, `rockets.json`, `barrage.json`, `movement/tow.json`; additions to `command/axis.json` and
`supply/network.json`. The combat family has no command layer, so *`axis-prepared`* and *`defensive-fire`* are command scenarios. That
family puts every unit's ammunition back each second (`LABS.md`): cost is checked in the supply family only. All runs stay in the
budgets (combat 5 s, command 15-18 s, supply 15 s).

### 9.2 Cost per tick (estimates, to be measured by the short perf probe)

| Step | Cost | Limit it by |
|---|---|---|
| 1 | one integer test a unit; one query a second per squad in contact | skip unless a contact is known |
| 2 | fewer path requests in total (faster trips), one more path per hitch; placement: 15 candidates x 20 samples a sector, cached | recompute on a new cut only, one sector a think |
| 3 | **the largest:** query area x1.7 at radius x1.3 in `updateVisibility`; more sight lines | the clear-zone shortcut; test distance by posture before the sight line; measure at 2,500 units before and after, limit +15 % of that pass |
| 4 | one query a second per halted carrier with a round, and only with a known vehicle in the area | `f.enemyArmour` seen flag |
| 5, 6 | one planner a side every 5 s over at most 10 missions; feed route asked every 30 s from the cache | |
| 7 | fewer units: every pass gets cheaper; drawn soldiers about equal | |

Drawing on the medium tier: one truck and one gun instance per limbered gun (at most about 40 a side), one hatch per own mission,
rocket trails from the existing ribbon pool. No new shader and no new light.

### 9.3 Risks

- **Close assault gets weaker** when throws are counted, and trench lines may become unbreakable. The acceptance number of step 1 guards it;
  the lever is `max`, then the interval.
- **Guns starve already** (`SUPPLY_DESIGN.md` 5.9: lowest mean 24 % for mortars and howitzers). `SUPPLY_AB.batteries` and
  `.byBurn` [moving] answer this and are not yet in that document. If their result is poor, step 6 must wait: a barrage of
  six rounds is more than half a load.
- **Open mode loses blind fire** (6.3). It may shift the balance toward the defender, whose guns see from trenches and heights.
- **Late attacks:** preparation adds up to 60 s to each main effort.
- **Files in motion:** `sectors.support` (written this round) and `hqOps.ts` are the base for 4.3 and 5.6. Read them again first.
- **Headcount** moves nearly every measured number. Whatever is tuned before it is tuned again: keep the tuning before step 7 coarse.
