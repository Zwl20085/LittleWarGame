# Performance: budgets, tools and the 6.0 measurements

The rounds before 6.0 (1.0 to 5.0, renderer stages included) are in [archive/PERFORMANCE_LOG.md](./archive/PERFORMANCE_LOG.md).

The game runs the deterministic simulation (20 Hz) in a Web Worker and renders on the main
thread. The highest speed is 3× (6.0; it was 8×, and older sections measure at 8×). There the worker must finish 60 ticks per
second **and** build a snapshot for every rendered frame; the main thread must apply that snapshot, update the instanced unit
views and render. Either side can make a high speed "slow": the HUD shows the *simulation slow* badge when the worker
falls behind, and frames stutter when the renderer does.

## Targets (6.0)

- **A full 3×** with four sides and 1,200 units on an ordinary desktop: a mean tick of at most 16.7 ms, with the picture running beside it.
- **1× and 2× without stutter** with 2,500 units: a mean tick below 25 ms, and few ticks above it.

## Budgets (per tick / per frame)

| Item | Budget | Why |
|---|---|---|
| Sim tick, mean, 1,200 units, four sides | ≤ 16.7 ms | 60 ticks/s at 3× fill one core; the old figure (≤ 2.5 ms at 500 units) was made for 8× |
| Sim tick, p99 | ≤ 10 ms | a 3-tick batch must fit in one 16.7 ms frame |
| Snapshot make + apply | ≤ 1.5 ms combined | up to 60 snapshots/s |
| Renderer frame CPU (`renderer.frame`) | ≤ 8 ms at 1600×900, high quality | 60 fps with the HUD and audio on top |
| Scene objects / shadow casters | ~700 / ~350 | Three.js CPU cost is per object, not per triangle |

## Tools

All tools are deterministic in what they run (same seed → same war), so numbers differ only by
machine load. **Measure on a quiet machine**: other processes (test runs, builds) inflate the
p99/max by preempting the process, which shows up as "100 ms scavenges" in `--trace-gc`.

| Command | What it measures |
|---|---|
| `npx tsx scripts/perf.ts generated 600 7` | Headless 10-min war: ms/tick mean, p50/p90/p99/max, the 10 slowest ticks with their phase in the 1 s / 2 s schedules, flow-field builds/hits/evictions, stuck units, supply health |
| `node scripts/profile.mjs 600 7 [--no-inline] [--callers fn]` | V8 CPU profile of the same run: hottest functions by self and inclusive time; `--no-inline` attributes small helpers exactly; `--callers` shows who calls a hot leaf |
| `node scripts/perf-browser.mjs 7 420 15 8` | Real game in headless Edge (GPU on) at 8×: fps, frame p50/p95, `renderer.frame` breakdown (gl.render, units.sync, labels, arrows, counters, front paint…), snapshot apply cost, achieved speed vs requested; `QUALITY=low` forces a tier; `PERF_URL` points at a `vite preview` build so HMR reloads don't interrupt |
| `node scripts/perf-probe.mjs 7 300` | Toggles scene parts live (shadows, terrain, units, scatter, markers…) and times `WebGLRenderer.render` for each, plus a scene census (objects, meshes, shadow casters, instances) |

Measure only for a performance change, or when a change adds work per unit per tick or per frame. Then: `perf.ts` before and
after (mean *and* p99), `profile.mjs` to see where the remaining time goes; for anything touching the renderer, `perf-browser.mjs` against a
static build (`npx vite build --outDir /tmp/dist && npx vite preview --outDir /tmp/dist --port 4174`).

## 6.0 command structure: where the tick goes before the performance round (measured 2026-12-25, nothing optimised)

A measurement only: the list the performance round starts from. Simulation tick alone (no snapshot, no renderer), tree
`aab69d9` with `COMMAND6_AB.on` plus the one-line change of `proposeWork.ts` (engineers keep their job while riding).

| Run | Units | CPU per tick: mean / p50 / p90 / p99 / max | Ticks over 30 ms |
|---|---|---|---|
| War, 4 AI sides, generated medium map, seed 7, minutes 4 - 8 | 1187 - 1281 | 46.1 / 30.8 / 97.6 / 193 / 780 ms | 2512 of 4801 |
| The same, seed 3 | 1230 - 1316 | 30.8 / 19.9 / 64.4 / 122 / 415 ms | 1320 |
| The same, seed 7, old structure (switch off) | 1255 - 1330 | 41.1 / 33.3 / 64.3 / 139 / 744 ms | 3011 |
| Two Wings Plain, 2 : 1, seed 0, minutes 4 - 8 (`wings.ts --settle 60`) | 306 - 317 | 6.8 / 3.6 / 12.7 / 49 / 246 ms | 148 |

**Read the shares, not the milliseconds.** The machine (4 cores, Xeon 2.1 GHz) was shared with other test runs; the process's
CPU time includes the threads of the garbage collector and rises when the caches are shared. The two seeds differ by a half for
about as many units, so old against new structure is not decided by one run each. Shares come from a V8 sampling profile (0.5 ms)
without inlining, which attributes small helpers exactly and makes them somewhat dearer than they are in the game.

What does not depend on the machine: four times the units cost about seven times the time. The parts that grow faster than the
units are the input of the force plan (0.2 to 6.4 ms a tick) and the group executor (0.3 to 4.4 ms).

### The parts of a tick

| Part | War, seed 7 | Two Wings |
|---|---|---|
| Movement (`updateMovement`) | 34.2 % | 30.4 % |
| Force plan: input (`forceInput`) | 12.4 % (1.0 % of it the exits of a besieged capital) | 2.8 % |
| Force plan: the rest (sectors, `planForce`) | 3.3 % | 4.9 % |
| Units think | 10.6 % | 16.9 % |
| Garbage collector | 8.0 % | 4.9 % |
| Group executor (`stepGroups`) | 7.9 % | 4.1 % |
| Supply trucks think | 2.8 % | under 0.5 % (its supply is given) |
| Supply field (`supplyFieldTick`) | 1.8 % | 9.0 % |
| Heights 2.6 / 4.0, morale 2.1 / 3.0, weapons 1.8 / 2.5, economy 1.1 / 1.5, infiltration, visibility and spatial rebuild under 1.4 each | | |

### The twenty dearest functions, 4-sided war (own time, without inlining)

| # | Function | Own | With callees | Who asks |
|---|---|---|---|---|
| 1 | `dist` (vec) | 9.5 % | 14.5 % | `decksBy` 6.1 of the 14.5; `price` and `toSeg` of the force plan 4.4; `moveStep` 1.5 |
| 2 | garbage collector | 8.0 % | | |
| 3 | `moveStep` (movement) | 6.0 % | 28.2 % | |
| 4 | `dist2` (vec) | 5.3 % | | through `dist` |
| 5 | `step` (sim) | 4.2 % | 90.3 % | the unit loops themselves |
| 6 | `updateMovement` | 4.1 % | 34.2 % | |
| 7 | the loop over enemy places in `forceInput` | 2.3 % | 8.2 % | every side, every second |
| 8 | `queryOwners` (spatial) | 2.1 % | | `columnMul` 1.2 |
| 9 | `settleUpTo` (flowfield) | 2.1 % | 2.4 % | `pathByField` |
| 10 | `dist` of `groupExec` | 1.9 % | | `inReach` |
| 11 | `inReach` (groupExec) | 1.3 % | 3.7 % | `member`, asked again for the same unit from seven places |
| 12 | `heightAt` | 1.2 % | | |
| 13 | `buildingH` | 1.0 % | | |
| 14 | `idxXZ` (nav) | 1.0 % | 1.2 % | |
| 15 | `offStretch` (groupExec) | 1.0 % | | |
| 16 | `decksBy` (deckTraffic) | 1.0 % | 6.9 % | `columnMul` → `mouthStop` → `yieldsAtDeck` |
| 17 | `groundAt` | 0.9 % | 1.0 % | |
| 18 | `columnMul` (column) | 0.9 % | 12.3 % | `moveStep` |
| 19 | `execGroup` (groupExec) | 0.9 % | 7.8 % | |
| 20 | `updateMorale` | 0.8 % | 2.1 % | |

On Two Wings the order is `moveStep` 5.7, garbage collector 4.9, `truckFlood` 4.8, `step` 4.7, `updateMovement` 4.5, `queryOwners`
3.0, `pop` of the supply field 2.7, `dist2` 2.6, `settleUpTo` 2.4, `windowBest` 2.2, `buildField` 1.9 %; the rest is under 1.6 each.

### Spikes

In the war a tick of the quieter half costs about 30 ms on this machine, so "over 30 ms" is the ordinary tick and says little. The
causes are named by what a tick has MORE than a quiet one, over 60 and over 100 ms (profiled run, 4801 ticks):

| Largest excess | Over 60 ms (1255 ticks) | Over 100 ms (663) | Mean excess over 100 ms, greatest |
|---|---|---|---|
| Input of the force plan | 649 | 406 | 41, 158 ms |
| Group executor | 191 | 138 | 45, 140 ms |
| Movement | 146 | 8 | 36, 53 ms |
| Units think | 145 | 19 | 44, 70 ms |
| Exits of a besieged capital (`siegeRing` → `exitPosts` → `pathByField`) | 38 | 38 | 57, 136 ms |
| Garbage collector | 21 | 17 | 73, 176 ms |
| Trucks think | 21 | 6 | 41, 86 ms |
| Engineers' second (`planDemolition` → `feedRoute` → `junctionsOn`) | 19 | 19 | 36, 76 ms |
| Economy second (mostly `convoySecond`) | 12 | 12 | 29, 73 ms |

- **They come in a row.** `thinkCommand6` runs once a second for side f on tick f of the second. Ticks 0 to 3 therefore cost 104 to
  167 ms each, the other 16 about 38: four long ticks one after the other, every second.
- **Exits of a capital** are worked out again for every capital whenever any bridge on the map changes.
- **On Two Wings** ticks over 30 ms are few (206 of 4713) and three quarters lie on tick 0 of the second, where the once-a-second jobs
  meet: the supply field, the supply view, the force plan. Only six ticks pass 100 ms, three of them by units thinking.

### What falls away with the old structure

Next to nothing at run time (the deletion landed in `0c686be`, after these runs). With the switch on, 10,967 lines stop running already (`scripts/cutover-reach.mjs` on that tree), so they are not in
this profile. Of the functions that did run, those absent from the second stage of the deletion take 0.3 % of the war and 0.3 % of Two
Wings by own time (`decide`, `otherFrontOpen`, `frontById`, `laneVia`, `sharedTargetShare`). The deletion buys clarity, not speed.

### Proposed order for the round

First what gives the same war to the last digit (the determinism tests and a replay prove it), then what shifts events.

1. **`decksBy`: about 7 %.** `bridgesNear` hands it the bridges of the unit's cell, but it walks ALL fords of the map (`fordDecks`)
   for every unit. Give the fords the same cell list. Smallest change, largest gain.
2. **The loop over enemy places in `forceInput`: about 8 %, and the first cause of spikes.** `price` goes through all units of the map
   and asks `world.knows` for each, for every place. List the known enemies once per think and use the list. `onAxis` likewise.
3. **`groupExec`: `member` / `inReach`: about 4 %, second cause of spikes.** Work out a member once per think of the group.
4. **`exitsOf`: 1 % but up to 136 ms at once.** Recompute only the capital whose ways use the bridge that changed.
5. **Spread the once-a-second jobs over the second.** Sides on ticks 0, 5, 10, 15 instead of 0 to 3; the supply field and view off
   tick 0. The sum stays, the longest ticks come apart. It shifts events by up to 0.75 s: needs the usual comparison of wars.
6. **Garbage: 8 %.** Take an allocation profile after 1 to 3, which may remove some of it (`decksBy` makes arrays, the plan sorts copies).
7. **Movement itself: `moveStep`, `updateMovement`, the rest of `columnMul`: about 25 %.** The largest block but no single culprit; last,
   because each step needs its own proof.
8. **Single peaks:** `planDemolition` with `junctionsOn`, trucks that all look for a mission in one tick. **Supply field:** 9 % on Two Wings.

The percentages are what each part costs now, not a promised gain. Measure again on the tree after the deletion, on a quiet machine, before the first change.

### Items 1 to 4 done (2026-12-25, tree after the deletion)

The war is the same to the last digit: a hash of units, orders, groups, forts, bridges and dice, taken every 10 ticks over 300 s, agrees before
and after on the generated medium map (four sides, seed 7) and on Two Wings (seed 0), and the determinism tests pass. No bridge fell in either
run, so the exits were also compared with a fresh reckoning after each of 117 random cuts and repairs on three maps (480 looks): no difference.

Measured as above (war seed 7, minutes 4 to 8, about 1200 units, 4801 ticks), before and after in turn on a machine that other jobs kept busy.
Trust the shares more than the milliseconds.

| | Before | After |
|---|---|---|
| CPU per tick without the profiler: mean / p99 | 34.8 / 146 ms | 27.8 / 119 ms |
| Ticks over 30 ms of CPU | 1406 | 1167 |
| Profiled time per tick: mean / p99 | 35.0 / 134 ms | 30.5 / 114 ms |
| Profiled ticks over 100 ms | 212 | 91 |
| `yieldsAtDeck` with `decksBy` | 6.1 % | 1.5 % |
| Input of the force plan | 17.0 % | 12.9 % |
| `stepGroups` (in it `member`) | 6.1 % (2.2 %) | 4.9 % (0.8 %) |
| Exits of a besieged capital | 0.5 % | 0 |

- **Exits** are read again when a bridge they go over is cut, or when one that was cut at the last reading is open again (it may be the
  shorter way). Shells on a deck, charges and repairs under way no longer count.
- **Next in the order stands item 5:** ticks 0 to 3 of a second still cost 60 to 100 ms, the others about 20. The input of the force plan is
  still the greatest cause of ticks over 60 ms. Garbage is unchanged at 8 %.

## 6.0: the game's progress and the command (2026-12-25 to 26)

The question was whether the progress of the war can be made independent of the command, without wasting work. Test war: generated medium
map, four sides, seeds 7 and 3, 800 to 1,250 units. Milliseconds are CPU time on a machine that other jobs kept busy; pairs were run in
turn, shares are more reliable than milliseconds. *Computed* marks what was reckoned from measured parts and not run.

### What was found first

| | Seed 7 | Seed 3 |
|---|---|---|
| CPU per tick: mean / p99 | 28.0 / 125 ms | 29.5 / 131 ms |
| Ticks over 50 ms (a tick at 1x) | 16 % | 16 % |
| Command, all sides, per second of war (seed 7: 28 % of all CPU) | about 160 ms | |
| Computed: sides spread over the second, not divided: p99, ticks over 50 ms | 107 ms, 16 % | 111 ms, 17 % |
| Computed: spread and divided into four parts | 84 ms, 6 % | 86 ms, 7 % |
| Computed: no command at all: mean, highest speed | 20.0 ms, 2.5x | 21.5 ms, 2.3x |

- **Smoothing helps at 1x and brings no higher speed.** Even without any command the rest of the tick allowed about 2.5x on that busy machine.
- **A second worker is not worth it now.** The simulation already runs beside the drawing. Input and memory of the plan are about 105 KB of
  plain data, about 1 ms to hand over, so it could be done; it would cost a second core and a frozen copy of the world for one part of the tick.
- **So the look had to become cheap first**, and then be taken out of the tick in which the orders are given.

### The look made cheap (same war to the last digit)

A hash of units, orders, groups and dice agrees before and after each step (seed 7 open over 300 to 480 s, seed 3 with fog over 300 s).

1. **Geometry worked out once per look:** stretches as segments, foes as arrays with cosine and sine.
2. **A price stops when it is dear enough** (`price(..., enough)`): the cheapest of several ways needs no exact price for the others.
3. **Questions that need not be asked.** Only the six best places are offered. Who stands at the place and on the axis gives a least price;
   the full price is reckoned from the top down until no other place can get among the six. A smaller blow's worth (`PlanInput.blocks`) is asked
   only when it can decide the choice of an operation, and only of those that can still win.

| Seed 7, minutes 1 to 8, about 1,140 units | Before 3 | After 3 |
|---|---|---|
| Input of the plan (`forceInput`), mean | 57.7 ms | 20.3 ms |
| Input and plan, p50 / p99 | 55 / 154 ms | 20 / 99 ms |
| Ways priced per look | 298 | 36 |

Later changes to the plan made it compare all smaller blows with each other again (10 % of all CPU in a profile of the merged tree); the last
sentence of point 3 is the answer to that. It brought `planForce` from 13.0 to 4.6 % and the command from 32.8 to 25.8 % of the CPU.

Thinking anew only about what has changed was not built: it would change the war and could save only part of what is left.

### Look and order at fixed ticks (changes the war's events)

`command6.ts`: a side looks at tick 2 of its part of the second and orders at tick 4; the sides follow each other five ticks apart
(`COMMAND_TICKS`). The delay is a number of ticks, never "when it is ready", so a war is the same at every speed and on every machine.
Between the two waits only `PlanMemory.written`, plain data. The order goes to the groups as they are then: what is gone, taken by the
player or no longer hostile is dropped. The player's own commands do not wait for a look.

| 600 s, minutes 1 to 10, before -> after | Seed 7 | Seed 3 |
|---|---|---|
| Ticks over 50 ms, measured | 14.0 -> 7.0 % | 12.8 -> 10.2 % |
| Ticks over 50 ms, computed for equal load | 14.0 -> 9.6 % | 12.8 -> 7.8 % |
| p99, measured | 141 -> 117 ms | 135 -> 122 ms |
| Mean, computed for equal load | 29.4 -> 30.2 ms | 27.6 -> 27.5 ms |
| Units lost | 243 -> 213 | 180 -> 209 |
| Operations begun / reached or taken | 12 / 7 -> 11 / 5 | 12 / 8 -> 15 / 9 |
| Places taken | 119 -> 120 | 128 -> 135 |

"Equal load": each run is scaled by the median of the ticks in which neither version has command work. The war shows no direction, here or
in six 1v1 pairs run on the tree before the cheap look. Two wars of one seed each way say nothing finer than that.

### The opening second

The first second is the dearest: flow fields are cold, every unit looks for its first way, every side makes its first plan. Measured (seed 7):
about 1.6 s of CPU with two sides and 2.8 s with four, single ticks up to 450 ms. `sim.openMatch` plays these 20 ordinary ticks before
the worker reports ready, and the loading screen now waits for that. With four sides the second second still has ticks of 200 to 330 ms.

### Where the tick goes now

CPU profile, seed 7, minutes 4 to 8, about 1,140 units, 4,801 ticks. Tree with the cheap look, before look and order were parted.

| Part | Share | In it |
|---|---|---|
| Movement (`updateMovement`) | 29.2 % | `moveStep`'s and `updateMovement`'s own lines 13.2, `columnMul` 5.9, `speedOf` 1.8, `handleMount` 1.8 (half of it `rideUnsafe`), crossing arbiter 1.0, `walkableXZ` 0.7, `buildingH` 0.6 |
| Command | 25.8 % | input of the plan 13.4, `stepGroups` 4.6, `planForce` 4.6, `lookSectors` 1.2 |
| Units think (`thinkUnit6`) | 12.6 % | choosing (`choose`) 5.1, carrying out 3.2 (nearly all `moveTo`, `pathByField` 2.3), looking 3.1 (`selectTarget` 1.0) |
| Garbage collector | 7.3 % | |
| `step`'s own lines | 5.3 % | the unit loops |
| Height and cover (`updateHeight`) | 3.4 % | |
| Supply field 2.5, morale 2.2, weapons 2.0, trucks 1.5, economy 1.4, sight 1.1, infiltration 0.8, engineers 0.7 | 12.2 % | |

- **Movement has no single culprit.** Its own 13 % lie spread over the lines that every unit runs in every tick, whether it walks or stands.
- **Units think spread out already:** each has its own next time, 0.4 to 0.6 s later, shifted by its id.

Allocations (minutes 4 to 6, before the last part of point 3): 11 MB a tick.

| Who allocates | Share |
|---|---|
| Command | 53 % |
| - input of the plan | 35 % (in it `raidInput` 13, `stretchRaces` 5.5, `price` 7) |
| - `planForce` | 10 % |
| - `stepGroups` | 5 % |
| Movement | 21 % (`columnMul` 8) |
| Units think | 8 % |
| Morale | 6 % (`steadyAt` 3) |
| Ways of supply (`shaped`, `junctionsOn`) | 4 % |

### Tried and taken out, and two prototypes (2026-12-26)

- `raidInput` made cheaper, same war (hash over 600 s): asks what a unit is before how far it is and whether it is known, and measures distances
  without making points. 1.9 -> 0.7 % of the CPU; garbage 8.7 -> 7.6 %.
- The same treatment of `stretchRaces` (2.1 -> 2.2 %) and `columnMul` (6.0 -> 6.3 %) gave the same war and no gain. Not kept.
- **The figures for "movement alone at 10" in this table are void** (two faults in the prototype, see "What grows with the war"). The third column was not checked again.
- **Prototypes at 10 per second instead of 20,** four sides, 600 s, minutes 1 to 10, not in the game. CPU per second of war:

| | Now | Movement alone at 10 | Whole simulation at 10 |
|---|---|---|---|
| Seed 7 | 586 ms | 444 ms (-24 %) | 475 ms (-19 %) |
| Seed 3 | 531 ms | 455 ms (-14 %) | 440 ms (-17 %) |
| Ticks over 50 ms, seeds 7 / 3 | 10.8 / 7.4 % | 4.1 / 4.9 % | 37 / 32 % (each tick is twice as long) |
| Units lost, seeds 7 / 3 | 125 / 181 | 155 / 115 | 170 / 117 |
| Places taken, seeds 7 / 3 | 113 / 125 | 112 / 113 | 119 / 127 |

  Two wars show no direction.
- Micro-measurement for typed arrays: a pass over all units costs about 380 ns a unit with objects and 42 with arrays, a distance scan 50 to 140 ns
  against 2 to 5. An upper bound, on cold data; what it would bring in the tick was not worked out.

### Against the target of 3x (2026-12-26)

Live tree of 02:00 UTC with everything above, generated medium map, four sides, open information, minutes 4 to 8, 1,145 to 1,258 units.
The machine (2.1 GHz Xeon, four cores) was never quiet: load 7 to 10. The war is the same each time, so it was played several times and **the lowest
cost of each tick** taken; that is as near to a quiet moment as could be had. It leaves out most of the garbage pauses, and the load still takes some
cache, so the two errors go in opposite directions. Building the snapshots for the picture is not in it.

| CPU per tick | Mean | p50 | p99 | Over 16.7 ms | Over 50 ms |
|---|---|---|---|---|---|
| Seed 7, lowest of four runs | 20.3 ms | 16.9 ms | 60 ms | 51 % | 1.7 % |
| Seed 7, the runs as they were | 24.1 to 26.8 ms | 19 to 22 ms | 83 to 97 ms | 60 to 66 % | 4.7 to 7.6 % |
| Seed 3, lowest of two runs | 21.2 ms | 18.0 ms | 66 ms | 55 % | 2.4 % |
| Seed 3, the runs as they were | 23.6 to 24.6 ms | 19 to 20 ms | 79 to 85 ms | 59 to 61 % | 4.1 to 5.0 % |

- **On this machine that is 2.4 to 2.5x; 3x needs a core about 1.25 times as fast.** Whether an ordinary desktop has that must be measured there
  (F3 in the game, or `scripts/perf.ts`); it was not measured here.
- **Double army** (`armyScale` 72, seed 7, minutes 1 to 4, 1,461 to 1,894 units, with the profiler and under load): mean 42.7 ms against 32.1 with
  the normal army (789 to 1,187 units) measured the same way. The cost grows about in step with the number of units.
- *Computed* from both for 2,500 units, quiet: a mean of about 40 ms. That carries 1x here, not 2x: 2x needs a core about 1.6 times as fast.

### What grows with the war (2026-12-26)

The owner's Ryzen 7 3800X, four sides: 24.5 ms a tick on average over 10 minutes alone (1.6 to 2x). In his long run
of 2026-12-27 (build 07852da) one four-sided war alone reached 2.3x, and six side by side went down to 1.2x. With four wars side by side a tick costs 28 to 30 ms
at minute 5 and 51 to 56 ms at minute 30, with 1.1 to 1.3 times the units. Below: the container, under load, one war (seed 7, medium, open) to 1,500 s.

| Profile, ms a tick | Minute 5 | Minute 15 | Minute 25 |
|---|---|---|---|
| Units / field works | 1,172 / 117 | 1,359 / 273 | 1,482 / 448 |
| All | 25.4 | 35.0 | 42.8 |
| Works, asked by each unit | 0.9 | 2.8 | 4.0 |
| Look (`thinkForce`) | 4.8 | 5.9 | 9.8 |
| Movement without the works | 7.7 | 9.2 | 10.2 |
| Units think | 3.4 | 4.0 | 5.0 |
| "Enemy in reach", each member asks every unit | 0.3 | 0.9 | 0.9 |

- **Works pile up and every unit walked through all of them.** Now a grid of works (`worksNear.ts`), and the trench slots reject by box first.
  "In reach" asks the grid of units. Same war (hash every 10 ticks over 900 s, seed 7): -9 % CPU in minutes 0 to 5, -14 % in minutes 10 to 15
  (one run each, one after the other). At minute 25 works fall from 9.3 to 2.9 % of the tick, "in reach" from 2.0 to 0.1 %.
- **The rest of the growth stands:** the look (stretches times known enemies, in many small loops) and the number of units. Cheaper loops over the
  ledger there gave the same war and no gain that could be seen. Not kept.
- The Ryzen's wars grew more than this one at like numbers of units; they were not profiled.

**Movement at 10 per second, done again.** The first prototype doubled `world.dt`, and with it the clock (`time = tick * dt`) inside movement; and the check
for entering a pillbox falls on odd ticks and never came. With only the step doubled:

- Gain, two wars to 1,500 s, by shares of the profile: about 7 % of the tick at minute 5, 3 % at minute 25. Checks on a tick cadence do not get rarer,
  and fast units take twice the sub-steps.
- Drills (93 tests on movement and crossings): 87 pass. The deck's rules hold (one lane, far mouth, order). Three fail by definition (they cap the step
  or turn of one tick), three just past their threshold: 24 squads over a deck 62.9 s (limit 60), re-choice no shorter hold, storm gap 23.6 m (24).
- 20 starts each, until half are over: infantry 48.7 -> 56.3 s (+-1.7 / 4.9), tanks 20.3 -> 23.2 (0.9 / 3.3), mixed 30.9 -> 32.8 (1.8 / 2.6). All slower,
  none beyond chance by itself. No unit left behind, no closer pairs.
- The picture draws from `prev` to `pos` each tick and would have to be taught that a unit moves every other tick.

### One shape for all units, and the look mended (2026-12-26)

Four sides, seed 5, open, the first 300 s; CPU time of the main thread (container, runs in turn), ms a tick:

| Build | Run 1 | Run 2 |
|---|---|---|
| 13c27c8 | 22.6 | 24.0 |
| 26fbd22 (units of one shape) | 23.1 | 24.2 |
| 26fbd22 with the look mended | 19.6 | 23.8 |

- **4c3deda, before it, was 11 and 22 % dearer than 13c27c8** (two pairs of runs). About half of the profile's difference was the look (goal of the
  war, entered ground); in movement no single item stood out.
- **One shape.** Optional fields were added to units later, in different orders: eight to ten shapes, and the engine threw optimised code away again
  and again. All are named at birth now (`world.spawnUnit`; a field left out does not compile). Never `delete` a unit's field.
- **The look.** Whose a place is, is answered once a look; men far from a stretch or from the way are rejected by box; what serves the goal is asked
  once per option; a capital's town radius is kept. The same war by hash in four wars of 200 to 300 s, 1.0 to 1.6 ms a tick less in the open ones,
  0.5 in fog.
- **Tried, not kept.** A number field's first fraction gives all units a new shape. Showing the fractions at the first spawn cut such failures on
  units from 1,648 to 19 in 150 s and gave no time.

**Open, for the tuning at the end:**

- Checks only where needed (movement): the same war by hash on an older tree; about 5 % of CPU there in a scene of 1,256 units, on top of the one
  shape. Not measured on the present tree, not installed. Below about 3 % it is dropped.
- `settleUpTo` (flow fields): 51 times out of optimised code in a scene of 40 s, but about 4 of 3,797 in a war of 300 s. 1.0 to 1.3 ms a tick by itself.
  No fix was tried.

### The force plan beside the war (6.1, 2026-12-27)

The plan is judged on a copy of the war (`staff.ts`): in the game by a thread of its own, elsewhere in the same thread; the same war either way. The
order follows the look after 7 ticks instead of 2. Container, seed 7 for four sides (open, 360 s, two pairs of runs), the war paced at 3x, ms a tick:

| | Mean | p90 | p99 |
|---|---|---|---|
| 6.1 before (f06788d) | 15.3 | 30.7 | 54.7 |
| With the staff in its own thread | 11.8 | 19.8 | 39.2 |

- A judgement takes about 20 ms and is out of the war's thread; writing the ask costs it about 2.5 ms, once a second and side. The war waited for the
  staff 5 to 8 times in 7,200 ticks.
- Not measured on the owner's machine. Wars in one thread (labs, tests) gain nothing by it.
