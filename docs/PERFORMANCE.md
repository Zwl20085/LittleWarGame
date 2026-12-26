# Performance: budgets, tools and the 1.0 optimisation round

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

Workflow for a change: run `perf.ts` before and after (mean *and* p99), then `profile.mjs` to see
where the remaining time goes; for anything touching the renderer, `perf-browser.mjs` against a
static build (`npx vite build --outDir /tmp/dist && npx vite preview --outDir /tmp/dist --port 4174`).

## What the 1.0 round found and changed

Baseline (v0.5.0, seed 7, 10 min, ~450 units): **4.5 ms/tick**, 60.9 s CPU for the run. Profile
shares: path building 19 %, per-tick movement 25 %, spatial queries 5.5 %, front-line field 4 %,
combat + line of sight under 3 %.

| Change | Effect |
|---|---|
| Flow-field paths built in 40-cell (320 m) stretches (`pathPartial`), goal lattice 64 → 128 m, cache 96 → 128, one shared long-route grid for all foot units | `pathByField` self time 13 % → 2 %; field builds 3.6/s → 1.1/s; cache evictions 1 939 → 391 per 10 min |
| String pulling: skip the 1.5 m building pass on open ground, binary search instead of scanning every look-ahead point | part of the above |
| Movement: terrain speed factor sampled every 5 ticks, wall test once per waypoint, stuck test only when blocked, small detour window first (22 m, then 40 m) | movement self time 8.9 % → ~7 % |
| Terrain cover and height only recomputed when the unit moved; cover every 4 ticks; field-work garrison scan every 5 ticks | `coverAt`+`buildingH` 11 % (after the new wall-cover rule) → staggered |
| Front-line field update and per-faction front info spread over consecutive ticks instead of one 10 ms burst every 2 s | removes the periodic spike |
| Escort check reads a per-faction "trucks under fire" list instead of a 300 m friendly scan per unit every 0.4 s; idle coax MGs rescan every 0.5 s instead of every tick; `findOwner` early-exit queries for "any enemy near?" | spatial query self time 5.5 % → ~3 % |
| Flat `aliveUnits` array for the tick loops; projectile positions updated in place; note de-duplication without JSON | loop overhead and GC |
| Renderer: settlement markers as 4 instanced meshes (poles, cloth flags, rings, capture arcs with a per-instance fraction) instead of ~600 meshes; static matrices frozen; map label widths cached; arrow geometry rebuilt at most every 400 ms; objectives sent as flat arrays in snapshots | scene objects 1 242 → 671, shadow casters 632 → 346; `gl.render` at the overview 7.2 → 5.3 ms; snapshot apply 1.5 → 1.0 ms |
| Quality tiers (`src/render/quality.ts`): high / medium / low (shadow map 2048 / 1024 / off, pixel ratio 2 / 1.5 / 1, scatter and soldier shadows off below high); **auto** lowers one tier after 3 s of frames slower than 24 ms, with a 12 s cooldown, and tells the player | weaker GPUs keep the frame rate |

Result on the dev machine (Ryzen 7 3800X, idle machine, same seed and 10 game-minutes):

| | v0.5.0 | 1.0.0 |
|---|---|---|
| Units alive at 10 min | 448 | 345 (the new AI fights harder; fewer survive) |
| Mean tick | 3.4 ms | 2.0 ms (1.4 ms over the last minute) |
| Tick p50 / p90 / p99 | – | 1.2 / 4.0 / 11.9 ms |
| Cost per unit-tick | 7.6 µs | 5.8 µs |

The per-unit cost fell by about a quarter although the 1.0 gameplay added work per tick (building
cover rules, the battle-event log, concentration of force that keeps far more units marching). In
the browser (Edge, 1600×900, high quality) the worker holds 8.0× with 350–500 units and
`renderer.frame` averages 5–8 ms (`gl.render` 3–5 ms); snapshot apply is 1.0–1.2 ms.

## 1.1 round (no gameplay change)

| Change | Effect |
|---|---|
| Faction records in snapshots only every 4th snapshot (the HUD refreshes at 5 Hz); visibility sets and enemy memory only in fog mode and only for the observer | snapshot apply 1.06 → 0.54 ms |
| Every hot spatial query (target selection, blast, wipe morale, capture presence, supply, crowding, AP collision, observers) reuses a module-level result array | fewer short-lived arrays per tick |
| Front info skipped for eliminated factions | front-line pass shrinks as the war narrows |
| Map labels drawn from cached sprites (halo + fill rendered once per text/font/dpr) | labels 0.71 → 0.58 ms at the overview |
| Vegetation tiles 400 → 800 m, settlement tiles 600 → 900 m | scene objects 671 → 493, shadow casters 346 → 168; `gl.render` 4.0 → 3.7 ms overview, ~2.0 ms in battle views |

Browser at 8× (Edge, 1600×900, high quality, ~350 units): `renderer.frame` 6.2 ms overview, 3.5 ms
front, 3.4 ms close; 8.00× achieved in all views. Headless mean tick 1.6 ms at 330 units
(p50 0.9, p90 3.2, p99 10.7) with other work running on the machine.

## Where the remaining time goes

Headless, final tree, ~350 units: path building + flow-field expansion 12 % (units now march far
more), per-tick movement 7 %, tick loop + weapons 6.5 %, spatial queries 5 %, front field + chamfer
+ front info 10 % (spread over ticks), GC 3 %, combat and line of sight under 3 %. Main thread: `gl.render` is per-object overhead (≈ 650 objects,
the 2 048² shadow pass), labels 0.3–0.8 ms (canvas text), units.sync 0.5–0.8 ms.

Ideas not done yet, in order of payoff: hierarchical (16 m) long-haul flow fields; scratch arrays
for every spatial query call site (GC); text sprites for map labels; merging vegetation /
settlement tiles into fewer instanced meshes at the overview zoom.

## 2.0 round (command hierarchy, structures, challenge lab)

2.0 added a theatre planner (every 5 s per AI faction), dynamic fronts with commander units,
pillbox / bunker construction and garrison checks, fortification planners, order lines and the
new effects. Profiled on the 2.0 tree (`node scripts/profile.mjs 600 7 --no-inline`, seed 7,
10 game-minutes, ~390 units): the new systems are each under 1 % of sim CPU (theatre planner,
`seekGarrison`, fort plans). The hot set is unchanged — flow-field settle 10 %, movement 6 %,
spatial queries + rebuild 5.5 %, the front field and its distance transform 7.4 % combined,
terrain height sampling 3 %. Two new leaves appeared behind the line planners:
`crossesWater` / `defensivePosition` (1.5 %) and recon cover searches (3.8 % inclusive).

| Change | Effect |
|---|---|
| Enemy-distance transform (`frontai.ts`) on a 32 m grid instead of the 16 m field; the front cells stay at 16 m; the two full-grid passes are one pass | `chamfer` 2.8 % → 0.8 % of sim CPU |
| `defensivePosition` results cached 20 s per anchor cell / bearing step / radius (terrain is static apart from pontoons) | `crossesWater` / `defensivePosition` leave the top 30 |
| Recon cover spot reuses the line-slot cover cache (recomputed only when the post moves > 8 m) | recon think 3.8 % → under 1 % inclusive |
| `World.fortById`: per-tick id → fort index for hit resolution, garrison checks and builders (they scanned the fort list linearly; 100+ works late in a war) | removes an O(forts) scan per hit |
| Convoy truck list no longer copies/filters per truck think | fewer short-lived arrays |

Paired run on the same machine, same seed, back to back (`scripts/perf.ts generated 600 7`,
other work running):

| | 2.0 foundation (before the new systems) | 2.0 head (all systems + this round) |
|---|---|---|
| Units at 10 min | 398 | 391 |
| Mean tick | 1.5 ms | 1.4 ms |
| p50 / p90 / p99 | 0.8 / 2.8 / 10.7 ms | 0.7 / 2.6 / 11.1 ms |

So the whole 2.0 feature set costs nothing net per tick. Browser (headless Edge, 1600×900, high
quality, static build, `perf-browser.mjs 7 300 15 8`): see the table below (filled from the
release run); the visuals agent measured `renderer.frame` 4.8 ms at the overview and 3.3–3.5 ms
in battle views with 8.00× achieved.

| View (8× requested, ~380–420 units) | fps | `renderer.frame` avg / p95 | `gl.render` | snapshot apply | achieved speed |
|---|---|---|---|---|---|
| overview | 59.6 | 5.1 / 8.1 ms | 2.6 ms | 0.43 ms × 852/s | 8.00× |
| front | 59.9 | 3.9 / 6.9 ms | 2.3 ms | 0.45 ms × 864/s | 7.99× |
| close | 59.6 | 4.7 / 8.2 ms | 2.2 ms | 0.68 ms × 813/s | 7.99× |

Measured while a 60-minute soak ran on the same machine. Lag frames 0 % in every view; the new
order lines, structures and effects together cost under 0.5 ms per frame (`forts` 0.09–0.20 ms,
`opArrows` 0.11–0.13 ms, `fx` 0.02–0.11 ms).

## 2.2 round (render agent)

Measured on the dev machine (Ryzen 7 3800X, RTX 2070 SUPER, headless Edge with the GPU on,
1600×900, high quality, static `vite build` + `vite preview`, generated 4-faction map, 8×
requested). Other agents were building and running soaks on the same machine during the round
(CPU load 40–97 %), so every before/after pair below was run back to back on the 2.1 build
(`83571b8`) and this branch; max frame times and fps are the load-sensitive numbers, the
per-frame CPU costs are steadier.

### Browser: before → after

Seed 7, 20 game-minutes (~440–460 units), `perf-browser.mjs 7 1200 15 8`:

| view | fps | frame p50 / p95 / max | `renderer.frame` avg / p95 | `gl.render` | snapshot apply |
|---|---|---|---|---|---|
| overview | 57.7 → **60.0** | 16.7 / 16.9 / 83.5 → 16.7 / 16.8 / 33.4 ms | 7.19 / 11.9 → **5.72 / 9.1** ms | 4.11 → **2.86** ms | 0.86 → **0.63** ms |
| front (z3) | 58.4 → **60.0** | 16.7 / 16.8 / 66.8 → 16.7 / 16.8 / 17.2 ms | 5.52 / 9.9 → **4.36 / 7.2** ms | 3.29 → **2.22** ms | 0.84 → **0.63** ms |
| close (z6) | 58.6 → **60.0** | 16.7 / 16.9 / 66.7 → 16.7 / 16.8 / 17.3 ms | 5.36 / 8.9 → **3.77 / 6.3** ms | 3.34 → **2.03** ms | 0.91 → **0.62** ms |

Seed 4242, 25 game-minutes (~405–427 units), `perf-browser.mjs 4242 1500 15 8`:

| view | fps | frame p95 / max | `renderer.frame` avg / p95 | `gl.render` | snapshot apply | achieved |
|---|---|---|---|---|---|---|
| overview | 56.8 → **60.0** | 18.7 / 66.6 → 16.8 / 17.1 ms | 7.61 / 12.9 → **5.44 / 8.4** ms | 4.54 → **2.76** ms | 1.03 → **0.70** ms | 7.92× → 7.99× |
| front | 58.4 → **60.0** | 16.9 / 66.5 → 16.8 / 17.0 ms | 5.75 / 9.7 → **4.66 / 7.7** ms | 3.51 → **2.36** ms | 0.89 → **0.74** ms | 7.99× → 8.00× |
| close | 59.7 → **60.0** | 16.8 / 49.9 → 16.8 / 17.1 ms | 4.80 / 9.0 → **4.12 / 7.1** ms | 2.78 → **2.04** ms | 0.83 → **0.70** ms | 8.01× → 8.00× |

The 2.1 build dropped a frame every second or so (the 33–83 ms maxima) and 1–3 fps on average;
the 2.2 build holds vsync in every view with no frame over 17.3 ms in these runs (one 33 ms
frame at the overview in one run). Draw calls are unchanged (65–151); the gain is CPU per
frame and the removal of the stalls.

### What was found (profile first)

New tool: `node scripts/profile-browser.mjs [seed] [ff] [seconds] [speed] [view]` — DevTools
CPU profile of the running game's main thread (self / inclusive time per function;
`CALLERS=fn` prints the stacks into a hot function). Build with `vite build --minify false` for
readable names. `scripts/review-shots.mjs <url> <outDir> [seed] [ff]` takes the fixed visual
review set used below.

| Finding (2.1) | Cost | Fix |
|---|---|---|
| Overlay route lines rebuilt every 250 ms disposed their `LineDashedMaterial`s; the program was released with the last user and **relinked synchronously** on the next rebuild (`getProgramInfoLog` waits for the driver) | ~4 shader links/s, 12 ms/s of stalls, the 33–83 ms frames | materials cached per colour / style, only geometry rebuilt |
| Minimap redrew the control field with one `fillRect` + `fillStyle` per 10 m cell at every HUD refresh (5 Hz) | ~10–12 ms per refresh (61 ms/s) | field painted once per field version into a cell-sized image, drawn scaled |
| HUD read `offsetHeight` of two panels right after their DOM writes every refresh | forced layout, ~1.5 ms per refresh | `ResizeObserver` keeps the CSS variables |
| Territory wash: canvas `blur(6px)` of the field onto a 2.5 m canvas (1 456² on a 3.6 km map) at every field update | ~15 ms per update, 4/s at 8× | one texel per cell, premultiplied, softened by 5 bilinear taps in the terrain shader |
| Shell instance buffer (2 000 × 64 B) uploaded in full every frame; craters' 1 200-instance buffer in full for every new crater; shock rings likewise | 128 kB/frame + 77 kB per crater | upload only the live range / the changed slot |
| Empty `InstancedMesh`es (unit kinds not on the map, wreck and garrison variants, idle particle pools) still went through `setProgram`, uniform upload and VAO setup in the colour **and** shadow pass | ~100 empty batches per pass | batches, particle pools and trail meshes are hidden while empty |
| Scene root (and container groups) recomposed their matrix every frame, which flagged the whole tree dirty and forced a world-matrix multiply for ~540 objects | ~0.5 ms/frame | root, container groups and instanced batches are frozen (`matrixAutoUpdate = false`); moving objects still update |
| Snapshots cloned all works (70–100 records, 0.30 ms per snapshot to clone) and all supply nodes (0.16 ms) every snapshot, up to 60/s | ~0.45 ms per snapshot on each thread | works every other snapshot (and whenever works are added / removed), supply nodes with the faction records (every 4th) |
| `SimHost.fastForward` resolved on any snapshot, so a queued advance batch (or the initial snapshot) ended a fast-forward while the worker was still running it | perf harnesses intermittently measured a frozen game (0× achieved, 228 units) | a fast-forward resolves on its own (`ff`-tagged) reply |

Auto quality now starts at a tier guessed from the WebGL renderer string and core count
(software rasterisers → low; integrated GPUs or ≤ 4 cores → medium; otherwise high) instead
of always starting high and stuttering for 3 s on weak machines; it still steps down on slow
frames. The new procedural ground texture is part of the profile (`groundDetail`, off on low).

### Simulation

No change to `step()` — results are identical (determinism test green). Headless
`perf.ts generated 1500 <seed>` on this branch, during the same machine load:

| seed | units at 25 min | mean tick | p50 / p90 / p99 / max |
|---|---|---|---|
| 7 | 453 | 3.0 ms | 1.9 / 5.9 / 22.1 / 163 ms |
| 4242 | 431 | 2.5 ms | 1.7 / 5.0 / 14.5 / 134 ms |

(An earlier seed-7 run at ~90 % machine load gave 6.9 ms mean with the identical end state —
453 units, 24 trucks lost, 40 raids — which also confirms the run is deterministic.)

The worker holds 8× with ~450 units at 20–25 minutes in the browser runs above. A spike
attribution from the CPU profile (`profile.mjs`) was not reliable under the machine load
(descheduled samples inflate single calls); the hot set is unchanged from 2.0 (movement and
flow-field paths ~25 %, spatial queries ~10 %, AI think ~25 % inclusive). The AI and economy
code is being rewritten by the 2.2 sim agents, so no sim hot spot was touched in this round.

Remaining ideas: map labels and unit counters redraw the 2D overlay canvas every frame
(0.3–0.6 ms at the overview); the standing order ribbons keep a 45 % minimum width at close
zoom (a 60 px band at z6 — belongs with the command rework).

## 3.0 round (WP-M)

Dev machine as before, but **fully loaded** for the whole round: 100 % CPU, ~55 node processes from
other agents' soaks and labs. Every comparison below was therefore run side by side (both trees at
once, same seeds). Single numbers swing ±20–40 % between runs, so only the paired ratios carry much
weight. Behaviour was held fixed with `scripts/simhash.ts` (a state hash every minute to 30 min,
medium and large maps, seeds 7 and 11). Every change had to keep it identical.

### New tools

| Command | What it does |
|---|---|
| `SIZE=large npx tsx scripts/perf.ts generated 2400 7` | as before, plus the large map, a window mean from the tick sums and µs per unit-tick |
| `node scripts/profile.mjs 1800 7 --no-inline --dir d`, then `--dir d --reuse --callers fn` | module names in the report; keeps the profile so it can be re-analysed without running the war again |
| `SIZE=large npx tsx scripts/spike.ts 7 10060,26907` | replays the deterministic war and profiles only the listed slow ticks (`SPIKE_MS=60` lists them) |
| `SIZE=large npx tsx scripts/snapsize.ts 2400 7 600` | structured-clone size of the worker snapshot per field, plus make / serialize ms |
| `SIZE=large npx tsx scripts/simhash.ts 1800 7` | per-minute state hash (the behaviour check for perf work) |
| `SIZE=large GOVERNOR=6 node scripts/perf-browser.mjs …` | large map; the quality tier in every line; GOVERNOR runs auto quality under a CDP CPU throttle; the 3.0 render parts (rails, day, orderLines, …) are timed |

### Simulation: 2.2.1 vs 3.0 (4 AI, 8 runs at once per round)

Window mean ms/tick (and µs per unit-tick) at 10 / 20 / 30 / 40 game-minutes.

Round 1: `feat/v3.0` fd3a892 (before this round) vs `main` 2.2.1.

| map, seed | 2.2.1 | 3.0 before |
|---|---|---|
| medium 7 | 4.5 / 4.7 / 3.7 / 3.6 ms (12.5 / 11.7 / 8.6 / 9.1 µs), 400 units at 40 min | 4.8 / 5.3 / 7.4 / 6.0 ms (12.5 / 12.2 / 14.6 / 11.5 µs), 523 units |
| medium 11 | 4.6 / 4.9 / 4.5 / 3.3 (13.0 / 11.3 / 8.6 / 7.4), 453 | 5.3 / 5.1 / 8.9 / 7.2 (13.9 / 11.3 / 15.5 / 11.8), 611 |
| large 7 | 3.0 / 5.8 / 6.3 / 5.2 (7.6 / 11.5 / 9.5 / 7.9), 658 | 4.9 / 6.9 / 9.2 / 13.2 (11.9 / 12.9 / 13.1 / 15.6), 843 |
| large 11 | 2.8 / 7.0 / 7.3 / 9.6 (7.1 / 13.8 / 10.2 / 13.1), 735 | 4.4 / 7.6 / 7.9 / 15.3 (10.7 / 14.0 / 12.9 / 19.7), 776 |
| mean µs/unit-tick | 10.2 | 13.4 (**×1.31**) |
| p99 / max (worst run) | 30 / 355 ms | 49 / 576 ms |

Round 2: this branch (after the WP-REV merge and the changes below) vs 2.2.1.

| map, seed | 2.2.1 | 3.0 after |
|---|---|---|
| medium 7 | 5.9 / 5.9 / 4.7 / 4.0 ms (16.4 / 14.8 / 10.9 / 9.9 µs), 400 units | 6.9 / 8.2 / 6.9 / 8.7 (17.9 / 19.3 / 14.1 / 15.3), 570 |
| medium 11 | 7.1 / 6.4 / 6.4 / 6.5 (20.0 / 15.0 / 12.1 / 14.4), 453 | 8.8 / 6.1 / 12.6 / 9.1 (22.7 / 13.7 / 23.8 / 14.7), 616 |
| large 7 | 6.8 / 6.4 / 9.3 / 4.7 (17.3 / 12.7 / 14.2 / 7.2), 658 | 5.0 / 9.5 / 7.4 / 9.9 (12.1 / 18.0 / 11.0 / 12.0), 822 |
| large 11 | 4.5 / 7.4 / 11.6 / 6.4 (11.5 / 14.6 / 16.2 / 8.7), 735 | 4.9 / 10.6 / 6.7 / 13.6 (12.1 / 20.2 / 10.0 / 16.6), 822 |
| mean µs/unit-tick | 13.5 | 15.8 (**×1.17**; medium ×1.24, large ×1.08) |
| p99 / max (worst run) | 60 / 578 ms | 68 / 406 ms |

Cost per unit is not linear (spatial queries grow with density), and 3.0 armies are 25–40 % larger
at 40 min, so ×1.17 is an upper bound at equal unit counts. The spec target (≤ ×1.2) is met on the
large map. On the medium map it is borderline, within this machine's run-to-run noise.

### What the profile showed (large map, seed 7, 30 min, `--no-inline`)

What 3.0 added over 2.2.1, as inclusive share of sim CPU:

- Infiltration ≈ 12 %: rear reports 5 %, the anchor scan inside them 2.9 %, and hunters re-pathing
  toward moving intruders 5.9 %.
- Extra flow-field settling 5 %: the 3.0 wheeled-truck grid and the chase goals (2.1 field builds/s
  vs 1.45).
- Convoy think +1.6 %, rail and zone-of-control hooks ≈ 2 %, match load +1.8 %.

The WP-REV anchor grid then cost 7 % on its own, because it was rebuilt in full on every capture.
After this round, infiltration is ≈ 5 %.

The worst single ticks were lazy nav-grid builds. The first heavy tank (or crew, wheeled truck, …)
of a match built its movement class's grid inside the tick: 0.3 s per class, 1.6 s under the
profiler at tick 10060.

### Changes (each one behaviour-identical, checked with simhash)

| Commit | Change | Effect |
|---|---|---|
| `perf(sim): share class-independent terrain samples between nav grids` | ground, slope, building raster and ford banks per 8 m cell are sampled once per terrain and refreshed with `refreshArea` | lazy grid build on the large map: 230–370 → 50–140 ms per class |
| `perf(sim): economic lot search scans only the roads that can be nearest` | road segments sorted by distance from the town; the scan stops by the triangle inequality; slope test first | match load (large) econLots 2 464 → 272 ms; lots identical (sha1 of every slotPos) |
| `perf(sim): resolve a unit type's nav grid once` | `navFor` cached per def (it re-derived the wheeled class from the transport rules on every call) | navFor + wheeledNav + moveClassOf were 2 % inclusive |
| `perf(sim): anchor grid applies settlement captures incrementally` | a capture lowers the new holder's cells and rescans only the old holder's cells whose minimum was that town; full build only when a faction falls | mean ms/tick over 30 min, side by side: medium 6.18 → 5.98 / 6.76 → 5.74, large 8.40 → 7.77 / 8.74 → 8.04 |

Tried and dropped: a typed-array bucket queue for the flow-field Dijkstra, and a modulo-free ring
index. Neither gained anything, because the settle loop is memory-bound.

### Snapshots (worker → main), `snapsize.ts`, seed 7

| | 10 min | 20 min | 30 min | 40 min |
|---|---|---|---|---|
| 2.2.1 medium | 103 kB | 120 kB | 137 kB | 138 kB (400 units) |
| 3.0 medium | 116 kB | 131 kB | 159 kB | 178 kB (523 units) |
| 2.2.1 large | 110 kB | 144 kB | 189 kB | 218 kB (658 units) |
| 3.0 large | 121 kB | 158 kB | 208 kB | 262 kB (843 units) |

The per-unit record is the same size (34 float64; `upg` was added). 80 % of the bytes are the unit
buffer, which is transferred, not cloned. The cloned part at 40 min (large map): works 26 kB,
faction records 23 kB (every 4th snapshot), economic buildings 9.5 kB, transport and zones under
1 kB. The growth comes from more units and works, not from the 3.0 records. `makeSnapshot` takes
1.4–2.1 ms at 700–840 units on the loaded machine; the cost is memory-bound unit reads.

### Renderer (headless Edge, RTX 2070 SUPER, 1600×900, high, static build, 8×, seed 7, 20 min)

| view | 2.2.1 (paired) | 3.0 (paired) | 3.0 after (other runs) | target |
|---|---|---|---|---|
| overview | 6.75 ms | 7.94 ms | 5.74–7.26 ms | ≤ 6 |
| front | 5.23 | 5.46 | 4.68–5.59 | — |
| close | 4.82 | 5.42 | 5.17–5.69 | ≤ 4 |
| close-low (blur off by default) | 5.60 | 5.10 | 5.05–6.25 | — |

Values are the `renderer.frame` average. Every medium-map run held 60 fps with 0 % lag frames.

- The 3.0 render parts are small: rails/trains 0.01–0.03 ms, time of day 0.04–0.07 ms, order
  ribbons 0.10–0.19 ms. Draw calls are 93–183 (2.2.1: 86–162).
- Under this load 2.2.1 misses the close target too. gl.render is 2.5–3.3 ms, a quarter of it the
  shadow pass; units.sync 0.7 ms, works 0.3–0.5 ms, map labels 0.3–0.7 ms at the overview.
- No renderer change in this round. The ideas left from 2.2 still apply: label / counter canvas
  redraw, and the field-works rebuild on every progress step.

Large map in the browser (20 min, 550–650 units): 60 fps in every view, but the **worker** does
not hold 8×. 3.0 before: 4.5–6.7×; after: 6.2–7.3×; 2.2.1 on the same map: 6.9–8.0×.

Quality governor (auto, large map, CDP CPU throttle ×6): tier 0 → 1 after ~14 s of slow frames,
then 1 → 2 after the 12 s cooldown. It still steps down with the 3.0 meshes.

### Open (proposals)

1. Infiltration hunters (`closeOn`) re-path toward a moving intruder snapped to a 50 m lattice, so
   a long chase builds new flow fields again and again: 2–6 % of sim CPU, and the 100–500 ms ticks
   late in a large-map war. Proposal: aim far chases at the report position on the 128 m field
   lattice, and hold the route while the target stays within ~150 m of it. This changes behaviour,
   so it needs the infiltration lab.
2. Flow-field memory: each grid caches 128 fields, ≈ 180 MB per class on the large map and
   ~700 MB of array buffers across the six classes. 53 % of builds re-create an evicted field. A
   shared budget across classes, or coarser long-haul fields, would cut both memory and builds.
3. Map load on the large map takes 11–16 s here (`generateMap` 5 s, terrain 2.3 s).

### WP-M2: hunter re-pathing and flow-field memory (proposals 1 and 2)

Same loaded machine (other agents' soaks; single ms/tick values swing ±30 % and more). Every
comparison ran side by side. Before = `feat/v3.0` 24b6837.

| Commit | Change |
|---|---|
| e969f29 | `scripts/fieldmem.ts`: array buffers, cached fields per movement class, touched share, rebuilds of evicted goals, every 5 game-minutes |
| 40bd479 | hunters: a chase more than 150 m from its target aims at the report position snapped to the 128 m field lattice (all hunters of a report share one field) and keeps that aim while the target stays within 150 m of it; re-aim after `infiltration.hunt_repath_s` (new key, 15 s). Changes behaviour |
| d886b10, d7f3763 | flow fields: one 192 MB budget per terrain shared by all movement classes, LRU across classes (was 128 dense fields per class). A field being expanded is dense ("hot", 6 per terrain, the 3.0 loop unchanged); a cold field keeps only the 32-cell chunks its search touched (Uint16 chunk table). A* scratch arrays shared per terrain. Behaviour-identical |

The cache cannot change a path: a field's settled values are the unique Dijkstra distances, and
the descent only reads cells cheaper than its start, which are settled, so values do not depend
on when a field was built, evicted or rebuilt. `tests/flowfield.test.ts` checks the hot / cold
field against an eager dense Dijkstra and identical paths under a 1 MB budget that evicts across
two classes. `simhash.ts` to 30 min, 40bd479 vs d7f3763: all 30 per-minute hashes identical for
medium 7 / 11 and large 7 / 11 (final 7929a422, 3d7bcabd, f25d66ed, ac74c582).

A first version expanded directly on the chunked storage. An in-process A/B showed 205–290 vs
151–207 ns per settled cell (30–40 % slower), so expansion now always runs dense.

**Infiltration lab** (`scripts/lab30/infiltration.ts --variants on`, removed on 2026-12-25, 12 min + 10 min, 48 scripted
infiltrators per run). Open: seeds 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61; fog:
the first nine. The hunts run all game, so the wars diverge before the launch and the rows are not
paired by seed. Groups get through all or nothing, so per-seed outcomes are lumpy.

| run | group | runs | units | past the line | past undetected | seen | reported | median s to detected | engaged | median s to engaged | mean depth m | at 700 m ring | alive |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| open, before | detachment | 15 | 90 | 5 (6 %) | 2 (2 %) | 77 (86 %) | 76 (84 %) | 7 | 84 (93 %) | 286 | 93 | 24 (27 %) | 45 (50 %) |
| open, after | detachment | 15 | 90 | 13 (14 %) | 0 (0 %) | 64 (71 %) | 78 (87 %) | 1 | 66 (73 %) | 287 | 135 | 28 (31 %) | 52 (58 %) |
| open, before | raid | 15 | 150 | 41 (27 %) | 0 (0 %) | 136 (91 %) | 137 (91 %) | 18 | 105 (70 %) | 292 | 191 | 58 (39 %) | 99 (66 %) |
| open, after | raid | 15 | 150 | 43 (29 %) | 0 (0 %) | 133 (89 %) | 136 (91 %) | 40 | 98 (65 %) | 233 | 139 | 56 (37 %) | 116 (77 %) |
| fog, before | detachment | 9 | 54 | 15 (28 %) | 6 (11 %) | 54 (100 %) | 23 (43 %) | 95 | 38 (70 %) | 212 | 131 | 12 (22 %) | 36 (67 %) |
| fog, after | detachment | 9 | 54 | 6 (11 %) | 0 (0 %) | 43 (80 %) | 17 (31 %) | 83 | 36 (67 %) | 163 | 65 | 6 (11 %) | 28 (52 %) |
| fog, before | raid | 9 | 90 | 13 (14 %) | 1 (1 %) | 79 (88 %) | 51 (57 %) | 59 | 53 (59 %) | 287 | 107 | 33 (37 %) | 62 (69 %) |
| fog, after | raid | 9 | 90 | 18 (20 %) | 0 (0 %) | 81 (90 %) | 44 (49 %) | 97 | 61 (68 %) | 333 | 90 | 24 (27 %) | 54 (60 %) |

Past the line undetected: 9 of 1 152 units before (fog seed 37, open / fog seed 61), 0 after. All
units past the line 74 → 80 of 1 152. The other columns move both ways by about the spread between
seeds. Engagement in open mode is lower after (189 → 164 of 240 units hit), the one
column to watch.

**Memory and field work** (`fieldmem.ts`, large map, seed 7, 30 min; 40bd479 and d7f3763 play the
same war):

| | array buffers | heap | cached fields | builds | rebuilds of evicted goals |
|---|---|---|---|---|---|
| 40bd479 (128 dense per class) | 876 MB | 267 MB | 544 (730 MB) | 3 281 | 1 429 (44 %) |
| d7f3763 (shared budget, hot / cold) | **316 MB** | 157 MB | 525 (192 MB) | 2 577 (−21 %) | 728 (28 %) |

At 10 / 20 min: 425 → 231 MB and 848 → 338 MB. In the 40-min `perf.ts` runs, cells settled by
flow-field searches (deterministic, independent of machine load) fell by 21 % (seed 7) and 12 %
(seed 11) against 40bd479. Cold fields made dense again: 1 676–1 832 per 40 min (≈ 0.5 ms each).

**Sim time** (`SIZE=large perf.ts generated 2400`, before and after side by side), window mean
ms/tick at 10 / 20 / 30 / 40 min, p99 and worst tick:

| seed | before | after |
|---|---|---|
| 7 | 3.8 / 21.0 / 16.2 / 13.5 ms, p99 113, max 660 | 3.9 / 17.4 / 15.1 / 14.0 ms, p99 75, max 394 |
| 11 | 4.1 / 16.0 / 13.1 / 15.1 ms, p99 72, max 528 | 4.2 / 24.8 / 15.4 / 13.9 ms, p99 110, max 704 |
| field builds / cells settled | 7: 5 016 / 265 M; 11: 4 471 / 243 M | 7: 4 424 / 242 M; 11: 3 919 / 231 M |

Wall time on this machine cannot resolve the change: the windows swing 30–50 % between the two
seeds in opposite directions. Earlier pairs gave the same picture (hunters alone: 14.3 → 14.0 and
14.5 → 13.5 ms/tick mean; hot / cold vs dense: 11.5 → 11.2 and 10.3 → 13.4).

What the hunter change does on its own (CPU profile, large, seed 7, 30 min, `--no-inline`):
`closeOn` → `moveTo` 2.1 % → 1.4 % of sim CPU, `infiltrationDuty` 3.0 % → 2.0 %. It does not build
fewer fields (5 016 → 5 358 builds, a different war with the same units). `spike.ts` on the slowest
late-war ticks of the before run (seed 7, #25800, #34521, #35443: 197–225 ms) shows them inside
`pathByField` with the field search inlined (64–87 % self): lazy expansions of far fields for
siege parties, convoy trucks and commanders, not hunters (`closeOn` ≤ 0.3 %). Ticks over 150 ms
(`SPIKE_MS=150`): seed 7, 30 min, 20 → 3; seed 11, 40 min, 32 → 160. The load swings decide those
counts, so there is no evidence either way on the spikes.

**Browser** (static builds, headless Edge, large map, seed 7, 20 min, 8×, high, 1600×900;
before / after alternated twice):

| view | before (1st / 2nd) | after (1st / 2nd) |
|---|---|---|
| overview | 7.78× / 6.72× | 6.92× / 7.77× |
| front | 7.43× / 7.36× | 6.69× / 7.54× |
| close | 6.77× / 7.43× | 6.70× / 7.63× |
| close-low | 5.99× / 6.73× | 5.42× / 6.79× |

60 fps (p95 16.8 ms) in every view and run. The worker still does not hold 8× on the large map;
the two builds are within run-to-run spread.

Left open: the slow late-war ticks are cold far-field expansions (a full large-map field is ≈ 0.35 M
cells, 50–60 ms). Spreading a big expansion over ticks, or a coarse long-haul field, would change
paths and needs the labs.

## 4.0.1 visual baseline (Phase 0)

The "before" numbers for the 5.0 visual overhaul (`docs/archive/VISUAL_OVERHAUL_ROADMAP.md`): the 4.0.1
renderer at the default army scale 60, three zoom bands, 1x and 8x. Every later visual phase is
measured against this table with the same command.

**Machine.** AMD Ryzen 7 3800X (8 cores / 16 threads, 3.9 GHz), 32 GB DDR4-2667, NVIDIA GeForce
RTX 2070 SUPER (driver 32.0.16.1088), desktop at 3840x2160 60 Hz, Windows 11 Pro 26200. Headless
Edge used the discrete GPU: WebGL `UNMASKED_RENDERER` =
`ANGLE (NVIDIA, NVIDIA GeForce RTX 2070 SUPER (0x00001E84) Direct3D11 vs_5_0 ps_5_0, D3D11)`.
Viewport 1600x900, device pixel ratio 1, drawing buffer 1600x900, quality forced `high` (tier 0,
2048 shadow map). Static build served by `vite preview`. The machine was not idle: about 11-19 %
total CPU before the runs (desktop apps, a user Edge window, Task Manager), 32-56 % during run 3
with the harness running.

**War.** Generated medium map, 4 factions FFA, seed 7, spectate, army scale 60 (from
`docs/data/rules.json`, the non-test default). Fast-forward 900 s of game time: 2,241-2,242 live
units after the fast-forward, 2,148-2,219 during sampling. Seed 7 does not reach 2,500 in the
browser: the count was 1,882 / 2,054 / 2,096 / 2,136 / 2,166 / 2,185 / 2,186 / 2,213 / 2,221 /
2,159 / 2,175 at 100 s steps from 102 s to 1,124 s, so 900 s is close to the peak.

**Bands.** ppm = pixels per metre (`renderer.pixelsPerMetre()`, 2.8125 x zoom at 900 px). All at
45 degrees elevation.

| Band | Camera | Zoom | ppm |
|---|---|---|---|
| overview | map centre | 0.25 | 0.70 |
| mid | unit with the most hostiles within 150 m | 0.70 | 1.97 |
| close | same point as mid | 1.75 | 4.92 |

**Command** (static build first, then three runs back to back):

```
npx vite build --outDir <tmp>/dist && npx vite preview --outDir <tmp>/dist --port 4174
PERF_URL=http://localhost:4174 QUALITY=high BASELINE=1 FF_BUDGET_MS=900000 node scripts/perf-browser.mjs 7 900 15 8
```

`BASELINE=1` runs overview, mid, close at 1x, then the same three at 8x, 15 s of sampling each
after a 1.5 s settle, in one session (so the 8x rows are about 1-2 game-minutes later in the same
war). Columns:

- **fps / worst**: frames per second and the longest frame in the sample. Headless Edge caps the
  frame rate at 100 fps, so fps does not show headroom; use the GPU column for that.
- **frame**: `renderer.frame` CPU time, average / p95 (includes `units.sync` and all parts).
- **gl.render**: CPU time inside `WebGLRenderer.render` per frame (all passes).
- **GPU**: GPU time of the whole frame from `EXT_disjoint_timer_query_webgl2` (available here,
  no disjoint samples in any run), average / p95.
- **calls / tris**: draw calls and triangles per frame, average / max, summed over every
  `render()` pass of the frame (shadow map included). The max is the frame that also redraws the
  shadow map: at the overview (ppm < 1) the shadow map is refreshed every 8th frame only.
- **apply**: snapshot apply on the main thread, ms per snapshot (ms per second).
- **speed**: achieved simulation speed.

`performance.now()` in headless Edge is coarse (0.1 ms steps, frame p50 reads exactly 10.00 ms),
so single-frame values are quantised; averages are not.

| Config | Run | Units | fps | Worst ms | frame avg / p95 ms | gl.render ms | GPU avg / p95 ms | Calls avg / max | Tris avg / max | Apply ms (ms/s) | Speed |
|---|---|---|---|---|---|---|---|---|---|---|---|
| overview 1x | 1 | 2,219 | 97.8 | 60.0 | 7.08 / 9.30 | 2.15 | 8.44 / 11.15 | 312 / 494 | 3.48 M / 5.52 M | 1.28 (26.2) | 1.10x |
| overview 1x | 2 | 2,219 | 94.5 | 30.0 | 8.56 / 10.60 | 2.73 | 9.58 / 13.41 | 311 / 494 | 3.48 M / 5.52 M | 1.68 (33.4) | 1.00x |
| overview 1x | 3 | 2,219 | 95.5 | 70.1 | 8.23 / 10.80 | 2.60 | 9.25 / 12.73 | 311 / 494 | 3.48 M / 5.52 M | 1.53 (31.2) | 1.12x |
| mid 1x | 1 | 2,205 | 100.0 | 10.3 | 5.28 / 6.60 | 1.77 | 6.70 / 8.56 | 237 / 238 | 2.80 M / 2.87 M | 1.22 (24.3) | 1.00x |
| mid 1x | 2 | 2,205 | 100.0 | 10.3 | 6.18 / 7.50 | 2.12 | 7.68 / 9.93 | 237 / 238 | 2.78 M / 2.86 M | 1.36 (27.2) | 1.00x |
| mid 1x | 3 | 2,206 | 100.0 | 20.0 | 6.55 / 7.90 | 2.31 | 7.91 / 10.29 | 237 / 238 | 2.79 M / 2.87 M | 1.36 (27.1) | 1.00x |
| close 1x | 1 | 2,193 | 100.0 | 10.3 | 4.43 / 5.50 | 1.59 | 5.98 / 7.96 | 196 / 198 | 2.42 M / 2.43 M | 1.18 (23.6) | 1.00x |
| close 1x | 2 | 2,192 | 100.0 | 10.4 | 5.21 / 6.50 | 1.89 | 6.09 / 8.50 | 196 / 198 | 2.42 M / 2.43 M | 1.26 (25.2) | 1.00x |
| close 1x | 3 | 2,192 | 100.0 | 20.0 | 5.63 / 7.30 | 2.10 | 6.29 / 8.84 | 196 / 198 | 2.42 M / 2.43 M | 1.44 (28.9) | 1.00x |
| overview 8x | 1 | 2,148 | 99.6 | 20.0 | 7.02 / 9.20 | 2.06 | 7.97 / 10.61 | 315 / 502 | 3.57 M / 5.73 M | 1.42 (23.7) | 5.13x |
| overview 8x | 2 | 2,159 | 96.2 | 20.2 | 8.31 / 10.60 | 2.56 | 9.26 / 12.91 | 314 / 501 | 3.57 M / 5.72 M | 1.71 (28.0) | 4.10x |
| overview 8x | 3 | 2,154 | 92.4 | 30.0 | 8.72 / 11.60 | 2.72 | 9.61 / 13.92 | 314 / 502 | 3.57 M / 5.72 M | 1.76 (28.1) | 3.88x |
| mid 8x | 1 | 2,168 | 100.0 | 10.3 | 5.63 / 7.90 | 1.80 | 6.91 / 8.81 | 249 / 253 | 2.87 M / 2.90 M | 1.45 (25.4) | 5.50x |
| mid 8x | 2 | 2,175 | 99.4 | 20.1 | 6.75 / 8.90 | 2.18 | 7.90 / 10.58 | 248 / 251 | 2.89 M / 2.92 M | 1.63 (27.2) | 4.43x |
| mid 8x | 3 | 2,175 | 99.4 | 20.2 | 6.92 / 9.10 | 2.31 | 8.08 / 10.63 | 247 / 250 | 2.90 M / 2.92 M | 1.62 (27.0) | 4.39x |
| close 8x | 1 | 2,166 | 100.0 | 10.2 | 5.05 / 7.70 | 1.78 | 5.99 / 8.07 | 205 / 209 | 2.34 M / 2.40 M | 1.56 (26.6) | 4.97x |
| close 8x | 2 | 2,183 | 99.9 | 19.9 | 5.57 / 7.90 | 2.00 | 6.06 / 8.65 | 203 / 205 | 2.25 M / 2.30 M | 1.68 (28.8) | 4.57x |
| close 8x | 3 | 2,182 | 100.0 | 10.2 | 5.62 / 7.90 | 2.04 | 6.05 / 8.56 | 203 / 205 | 2.25 M / 2.26 M | 1.61 (27.6) | 4.66x |

Largest CPU parts per frame besides `gl.render` (ms, runs 1-3): overview 1x `units.sync`
1.92 / 2.22 / 2.13, `counters` 1.29 / 1.62 / 1.53, `labels` 0.92 / 1.09 / 1.06; mid 1x
`units.sync` 2.06 / 2.45 / 2.55, `counters` 0.55-0.65; close 1x `units.sync` 1.80 / 2.20 / 2.30,
everything else under 0.3.

**What stands out.**

- **The GPU is the larger cost in every band.** GPU frame time (6.0-9.6 ms average, p95 up to
  13.9 ms) is above the CPU `renderer.frame` time (4.4-8.7 ms). Against a 16.7 ms (60 Hz) frame,
  the average GPU frame leaves 8.6-10.7 ms at mid and close and 7.1-8.7 ms at the overview (2.8-6.1
  ms at the overview's p95). Phase 1 (HDR, AO, bloom, DoF) adds GPU
  work on top of this.
- **The overview is the most expensive band, not the close one.** It has the most triangles
  (3.5 M average, 5.5-5.7 M on the shadow-refresh frames), the most draw calls (311-315, peak
  494-502), the highest `renderer.frame` (7.0-8.7 ms, p95 9.2-11.6 ms, over the 8 ms budget) and
  the highest GPU time. The 2D overlay (`counters` + `labels`, about 2.2-2.9 ms) is a third of its
  CPU frame. Closer bands are cheaper because fewer units are on screen.
- **Triangles are over the roadmap's 2.0 M budget in every band** (2.25-2.9 M at mid and close).
  Draw calls are inside the 350 budget on average everywhere but peak at about 500 at the overview.
- **8x is simulation-bound, not render-bound.** The worker achieved 3.9-5.5x of 8x at about
  2,148-2,183 units while the main thread showed 0 % lag frames; `renderer.frame` at 8x is within
  about 15 % of 1x in the same band. Snapshot apply is 1.2-1.8 ms per snapshot, 23-33 ms per second.
- **Run-to-run spread is about 10-20 %**, on CPU and GPU alike: run 1 is consistently the fastest,
  runs 2 and 3 agree with each other. This is machine contention (see above), and during run 1's
  fast-forward (before any sampling) a `tsc --noEmit` was also running. Compare later phases
  against the run 2 / run 3 rows, or rerun the baseline beside them in one sitting.

**Golden screenshots.** `docs/media/visual-baseline/v4.0.1/` (8 JPGs, 1600x900, quality 88,
about 2.7 MB, plus `manifest.json` with the game times, camera targets, ppm and GPU string).
Seed 7; fast-forward to 900 s, play 30 s at 1x so shells land and smoke is up, pause at 930 s
(tick 18,600) and take shots 01-07 of that frozen moment; then fast-forward to 1,800 s, play
10 s, pause at 1,810 s (tick 36,200) and take 08. High quality, HUD hidden. Two runs gave the
same ticks, the same camera targets and image sizes within 0.5 %.

| Shot | Target | Zoom / elevation | ppm |
|---|---|---|---|
| 01-overview | map centre, minimum zoom | 0.103 / 60 | 0.29 |
| 02-front-mid | unit with most hostiles within 150 m | 0.70 / 45 | 1.97 |
| 03-infantry-close | infantryman with most hostile infantry within 60 m | 4 / 40 | 11.25 |
| 04-tanks-close | tank with most friendly tanks within 60 m | 4 / 40 | 11.25 |
| 05-town-close | largest town | 3 / 45 | 8.44 |
| 06-river-bridge | non-pontoon bridge nearest the map centre | 2.5 / 50 | 7.03 |
| 07-barrage-craters | 120 m cell with the most shell landings in the 30 s of play | 2.5 / 45 | 7.03 |
| 08-latewar-wide | unit with most hostiles within 150 m at 1,810 s | 0.45 / 50 | 1.27 |

Retake after each phase into a new folder (static build served on port 4174 as above):

```
node scripts/visual-baseline.mjs docs/media/visual-baseline/<phase>
```

### Phase 0 camera spike (perspective vs orthographic)

The roadmap's camera decision (section 7): one narrow-angle perspective camera
(`src/render/camera.ts`), default on; `?cam=ortho` restores the 4.x orthographic camera exactly.
`zoom` keeps its meaning (ground half-height at the target, perpendicular to the view axis, is
160 m / zoom), so pixels per metre at the target and every ppm-gated level of detail are
unchanged. Vertical field of view: 8 degrees at the minimum zoom, smoothstep in log-zoom to
22 degrees from zoom 1 up; distance = half-height / tan(fov / 2) (about 22 km at the overview of
a medium map, 137 m at zoom 6). Near / far are refitted every frame around the frustum between
the lowest terrain - 30 m and the highest + 400 m, near never under 0.2 x distance:

| View | near / far (m) | far / near |
|---|---|---|
| minimum zoom 0.103, 35-70 degrees | 19,243-20,911 / 28,864-31,367 | 1.50 |
| zoom 1, 45 degrees | 203 / 1,185 | 5.8 |
| zoom 6, 35 degrees | 27 / 390 | 14.2 |
| zoom 6, 70 degrees | 27 / 244 | 8.9 |

Depth resolution at the target (24-bit) is about 2 mm at the overview and under 0.1 mm close in
(orthographic: 0.7 mm everywhere); no z-fighting on roads, decals or water was seen in the
golden shots. The three constant-NDC depth offsets (front lines, operation arrows, order
ribbons) are converted to the same metres in view space under perspective (`depthBias.ts`).

**Same sitting**, ABBA order (ortho, perspective, perspective, ortho), Playwright's Chromium
153 (the Edge 158 install failed to launch headless while an update was pending:
`BROWSER_EXE=.../ms-playwright/chromium-1243/chrome-win64/chrome.exe`), same GPU, viewport,
quality and war as the 4.0.1 table; `CAM=ortho|perspective` selects the projection:

```
CAM=<mode> BROWSER_EXE=<chrome> PERF_URL=http://localhost:4174 QUALITY=high BASELINE=1 FF_BUDGET_MS=900000 node scripts/perf-browser.mjs 7 900 15 8
```

`renderer.frame` avg ms, triangles per frame avg, draw calls avg, GPU avg ms; runs O1 / P1 / P2 / O2:

| Band | frame O1 / O2 | frame P1 / P2 | Δ frame (means) | tris O | tris P | Δ tris | calls O / P | GPU O1 / O2 | GPU P1 / P2 |
|---|---|---|---|---|---|---|---|---|---|
| overview 1x | 6.83 / 7.93 | 8.62 / 8.57 | +1.22 | 3,476k / 3,475k | 3,559k / 3,561k | +2.4 % | 312 / 312 | 6.18 / 5.68 | 6.13 / 5.91 |
| mid 1x | 4.94 / 5.73 | 6.42 / 5.62 | +0.69 | 2,795k | 2,675k / 2,677k | -4.3 % | 237 / 245 | 4.40 / 4.93 | 4.88 / 4.61 |
| close 1x | 4.20 / 5.42 | 5.19 / 4.12 | -0.16 | 2,416k | 2,245k / 2,241k | -7.2 % | 196 / 192 | 3.65 / 4.20 | 3.80 / 3.51 |
| overview 8x | 7.41 / 8.54 | 9.03 / 7.51 | +0.30 | 3,572k / 3,568k | 3,644k / 3,652k | +2.2 % | 315 / 315 | 5.80 / 5.85 | 6.17 / 5.90 |
| mid 8x | 6.01 / 6.84 | 6.93 / 5.88 | -0.02 | 2,856k / 2,896k | 2,779k / 2,719k | -4.4 % | 248 / 255 | 5.28 / 5.75 | 5.59 / 5.18 |
| close 8x | 4.74 / 5.47 | 5.68 / 4.61 | +0.04 | 2,321k / 2,245k | 2,179k / 2,255k | -2.9 % | 204 / 204 | 3.93 / 4.22 | 4.32 / 3.96 |

Run-to-run spread within one mode is up to 1.3 ms (close 1x ortho 4.20 vs 5.42), larger than
every difference except overview 1x, and the camera-independent snapshot apply moved with it
(1.18 vs 1.47 ms per snapshot between O1 and P1). To separate the projection from the running
simulation, a paused probe (same war at 900 s, 600 frames per band, ABAB) measured:

| Band | frame O / O | frame P / P | on-screen units O / P |
|---|---|---|---|
| overview | 7.33 / 7.19 | 7.28 / 7.63 | 1,160 / 1,224 (+5 %) |
| mid | 6.16 / 4.98 | 5.13 / 5.92 | 295 / 283 |
| close | 4.79 / 4.22 | 4.43 / 4.93 | 187 / 182 |

Means: overview +0.20 ms, mid -0.05 ms, close +0.18 ms. Reading: triangles are within +10 % in
every band (+2.4 % at the overview, fewer at mid and close because the light-space shadow fit is
tighter than the old square box); GPU time is unchanged within noise. `renderer.frame` is within
+0.5 ms in five of six bands and in every band of the paused probe; the overview 1x band missed
it in the live matrix (+1.2 ms) in both perspective runs. The one structural cost found is the
overview footprint: the trapezoid reaches further at the top of the screen, so about 5 % more
units are on screen (units.sync, counters and labels scale with them); that explains roughly
0.2-0.3 ms, the rest is within this machine's spread.

## Phase 1a overview diet (5.0)

Goal: buy back frame budget before any new visuals, without visible loss. Every cut is gated on
pixels per metre like the rest of the renderer's LOD, its tuning lives in `src/render/diet.ts`
(`DIET`), and `?diet=off` turns all of them off at load (the "before" of every comparison below,
same build, same sitting). Same machine, viewport, quality (`high`, 2048 shadow map), war (seed 7,
900 s), camera (perspective) and browser workaround as "Phase 0 camera spike".

### Tools

- `scripts/perf-attrib.mjs`: attributes triangles and draw calls to their source. It wraps
  `WebGLRenderer.renderBufferDirect` (every draw of every pass goes through it), reads
  `renderer.info` around each call, walks the drawn object up to a known root (terrain tiles,
  vegetation, settlements, units, ...) and splits the shadow-map pass from the main pass. The war
  is paused, 64 frames per view; at the overview (ppm < 1) the shadow map is redrawn every 8th
  frame, so its column is per shadow-refresh frame. Views: the three BASELINE bands and the
  player's start view (slot 0's opening camera: zoom 1, yaw 0.18, 45 degrees).
- `scripts/perf-paused.mjs`: `renderer.frame`, `gl.render`, `units.sync`, counters and labels
  over 600 frames of one frozen moment per view (no simulation spread).
- `DIET=off` on `perf-browser.mjs`, `perf-attrib.mjs`, `perf-paused.mjs` and
  `visual-baseline.mjs` adds `?diet=off`.

```
PERF_URL=http://localhost:4174 BROWSER_EXE=<chrome> [DIET=off] node scripts/perf-attrib.mjs 7 900 64
PERF_URL=http://localhost:4174 BROWSER_EXE=<chrome> [DIET=off] node scripts/perf-paused.mjs 7 900 600
```

### Step 1: where the triangles and draw calls went (`?diet=off`)

Triangles / draw calls per frame by source, main pass and shadow pass (overview: per
shadow-refresh frame):

| Source | overview main tris / calls | overview shadow tris / calls | mid main tris / calls | mid shadow tris / calls | close main tris / calls | close shadow tris / calls | start main tris / calls | start shadow tris / calls |
|---|---|---|---|---|---|---|---|---|
| vegetation | 1475k / 36 | 1545k / 42 | 707k / 12 | 626k / 16 | 494k / 8 | 369k / 6 | 482k / 12 | 540k / 14 |
| settlements | 303k / 64 | 320k / 70 | 127k / 30 | 101k / 27 | 217k / 20 | 274k / 19 | 305k / 18 | 382k / 23 |
| units | 329k / 12 | 330k / 12 | 391k / 15 | 54k / 9 | 199k / 13 | 197k / 12 | 255k / 23 | 67k / 16 |
| terrain tiles | 770k / 94 | - | 188k / 23 | - | 74k / 9 | - | 131k / 16 | - |
| field works | 75k / 6 | 75k / 6 | 75k / 6 | 75k / 6 | 75k / 6 | 75k / 6 | 75k / 6 | 75k / 6 |
| rail | 115k / 5 | 1k / 1 | 115k / 5 | 1k / 1 | 115k / 5 | 1k / 1 | 115k / 5 | 1k / 1 |
| scatter | - | - | 91k / 10 | - | 66k / 8 | - | 103k / 13 | - |
| water | 54k / 1 | - | 54k / 1 | - | 54k / 1 | - | 54k / 1 | - |
| objective markers | 38k / 4 | 10k / 2 | 38k / 4 | 10k / 2 | 38k / 4 | 10k / 2 | 38k / 4 | 10k / 2 |
| econ structures | 24k / 16 | 24k / 16 | 24k / 16 | 24k / 16 | 24k / 16 | 24k / 16 | 24k / 16 | 24k / 16 |
| structures | 21k / 11 | 21k / 11 | 21k / 11 | 21k / 11 | 21k / 11 | 21k / 11 | 21k / 11 | 21k / 11 |
| order lines | 9k / 1 | - | 9k / 1 | - | 9k / 1 | - | 9k / 1 | - |
| effects | 6k / 7 | - | 9k / 7 | - | 9k / 7 | - | 9k / 7 | - |
| op arrows | 8k / 1 | - | 8k / 1 | - | 8k / 1 | - | 8k / 1 | - |
| bridges | 4k / 10 | - | 3k / 9 | - | 3k / 9 | - | 4k / 10 | - |
| front lines | 2k / 1 | - | 2k / 1 | - | 2k / 1 | - | 2k / 1 | - |
| table base | 1k / 8 | 1k / 8 | 0k / 1 | 0k / 1 | 0k / 1 | 0k / 1 | - | - |
| other | 0k / 6 | 1k / 27 | 0k / 6 | - | 0k / 6 | - | 0k / 12 | 0k / 14 |
| **total** | **3234k / 282** | **2328k / 196** | **1863k / 159** | **913k / 89** | **1407k / 127** | **972k / 74** | **1635k / 157** | **1121k / 103** |

Totals per frame: overview 3.53 M average (3.23 M main + the 2.33 M shadow pass every 8th
frame, so 5.6 M on those frames), mid 2.78 M, close 2.38 M, start 2.76 M. Reading:

- **Vegetation is the largest source everywhere**: 1.47 M of the overview's 3.2 M main-pass
  triangles (trees are 3-5 px there), 1.5 M of its 2.3 M shadow pass, and 0.86-1.33 M at mid,
  close and start. Trees are instanced per 800 m tile, so close in the camera and the shadow
  camera still draw whole 800 m tiles.
- **Town props** are merged into 900 m landmark meshes (up to 89k triangles each), drawn and
  shadow-cast whole at close and start (0.49-0.69 M).
- **Rails and sleepers** (115k) are one map-wide mesh each: drawn in every band, sub-pixel at
  the overview.
- Terrain tiles are 0.77 M at the overview (94 calls); units 0.33 M (vehicles; soldiers are
  hidden); settlement bodies 0.3 M. Static map-wide structure meshes cost 54 draw calls per frame
  (both passes) for 45k triangles.

### Step 2: the cuts

| Cut | Where (ppm) | Payoff (triangles; calls) |
|---|---|---|
| Far vegetation: one low-poly crown per tree (5-triangle spire, 8-triangle octahedron, no trunk, smooth normals so it shades like the faceted full tree), 800 m tiles | < 1 | overview main 1,475k → 258k, shadow refresh 1,545k → 270k |
| Near vegetation: full trees in 400 m tiles (camera and shadow frusta cull finely) | >= 1 | mid 1,333k → 834k (+23 calls), close 863k → 489k (+12), start 1,022k → 423k (+11) |
| Town props as their own 300 m-tile meshes instead of merged into 900 m landmark meshes | > 2.5 | close 491k → 187k (+2 calls), start 687k → 343k (+16) |
| Rails and sleepers hidden below ppm 1 (8 cm / 26 cm, under 0.2 px) and tiled at 800 m | all | overview 115k → 22k (-2 calls); mid / close / start 115k → 35-47k (+2-4) |
| Rocks and shrubs share one mesh per tile (same icosahedron, scale moved into the instance matrix) | > 1 | -4 to -6 calls |
| Finished structures: body and roof merged into one instanced geometry | all | -4 calls per pass |
| Table slab: six material groups regrouped into two | all | -4 calls |
| Counter + count badge pre-composed into an atlas sprite; HP bars filled as four paths; HQ pennants pre-drawn | < 0.9 | see CPU table |
| Map labels: width and sprites kept per label (no canvas font / letter spacing per label per frame); symbol + name (+ elevation) pre-composed into one atlas sprite | all | see CPU table |
| Shadow box: perspective half-extents capped at the orthographic 300/zoom (still centred on the footprint), quantised up to 1/16 of their power of two and the centre snapped to whole shadow texels | all | stops shadow shimmer while panning; the cap did not bind in the four measured views (box 1152 x 1088 / 432 x 416 / 176 x 176 / 304 x 304 m half-extents vs 1123 x 1051 / 417 x 413 / 173 x 173 / 296 x 295 before: the quantisation adds up to 6 %) |

Tried and dropped:

- Far terrain blocks (2 x 2 tiles through shared attributes and index ranges, no extra memory):
  overview calls 94 → 33, but triangles 770k → 1,080k because partly visible blocks are drawn
  whole; the overview would have missed the 2.2 M target.
- Near vegetation and props in 500 m / 450 m tiles: mid rose to 2.47 M triangles and the call
  counts barely fell (tile alignment); back to 400 m / 300 m.
- A memo in front of the units' ground height lookups: no measurable change in `units.sync`.
- Sub-texel shadow caster culling was not implemented: after the cuts above the overview's
  shadow-refresh frame is 2.99 M (target 3.2 M), soldiers already stop casting below ppm 4.2,
  and the remaining small casters (field-work sandbags, posts, wire, pennants: 75k, 6 calls) form
  walls whose shadows read as a whole, so no class was found whose removal is invisible.

After (`?diet` on), same table:

| Source | overview main tris / calls | overview shadow tris / calls | mid main tris / calls | mid shadow tris / calls | close main tris / calls | close shadow tris / calls | start main tris / calls | start shadow tris / calls |
|---|---|---|---|---|---|---|---|---|
| vegetation | 258k / 36 | 270k / 42 | 442k / 26 | 392k / 25 | 270k / 14 | 219k / 12 | 210k / 16 | 213k / 21 |
| units | 332k / 12 | 336k / 12 | 393k / 15 | 54k / 9 | 197k / 13 | 195k / 12 | 258k / 23 | 70k / 16 |
| terrain tiles | 772k / 94 | - | 180k / 22 | - | 66k / 8 | - | 131k / 16 | - |
| settlements | 303k / 64 | 325k / 71 | 127k / 30 | 102k / 28 | 94k / 21 | 93k / 20 | 156k / 24 | 187k / 33 |
| field works | 75k / 6 | 75k / 6 | 75k / 6 | 75k / 6 | 75k / 6 | 75k / 6 | 75k / 6 | 75k / 6 |
| scatter | - | - | 100k / 6 | - | 66k / 4 | - | 105k / 7 | - |
| water | 54k / 1 | - | 54k / 1 | - | 54k / 1 | - | 54k / 1 | - |
| objective markers | 38k / 4 | 10k / 2 | 38k / 4 | 10k / 2 | 38k / 4 | 10k / 2 | 38k / 4 | 10k / 2 |
| econ structures | 24k / 14 | 24k / 14 | 24k / 14 | 24k / 14 | 24k / 14 | 24k / 14 | 24k / 14 | 24k / 14 |
| structures | 21k / 9 | 21k / 9 | 21k / 9 | 21k / 9 | 21k / 9 | 21k / 9 | 21k / 9 | 21k / 9 |
| rail | 22k / 3 | 1k / 1 | 47k / 9 | 1k / 1 | 38k / 7 | 1k / 1 | 35k / 7 | 1k / 1 |
| order lines | 9k / 1 | - | 9k / 1 | - | 9k / 1 | - | 9k / 1 | - |
| effects | 6k / 6 | - | 9k / 6 | - | 9k / 6 | - | 9k / 6 | - |
| op arrows | 5k / 1 | - | 5k / 1 | - | 5k / 1 | - | 5k / 1 | - |
| bridges | 4k / 6 | - | 3k / 5 | - | 3k / 5 | - | 4k / 6 | - |
| front lines | 2k / 1 | - | 2k / 1 | - | 2k / 1 | - | 2k / 1 | - |
| table base | 1k / 8 | 1k / 8 | 0k / 1 | 0k / 1 | 0k / 1 | 0k / 1 | - | - |
| other | 0k / 6 | 1k / 28 | 0k / 6 | - | 0k / 6 | - | 0k / 12 | 0k / 14 |
| **total** | **1925k / 272** | **1063k / 194** | **1530k / 163** | **681k / 95** | **970k / 122** | **639k / 77** | **1136k / 154** | **602k / 116** |

Totals: overview 2.06 M average (1.93 M main + 1.06 M shadow pass every 8th frame, so 2.99 M on
those frames), mid 2.21 M, close 1.61 M, start 1.74 M; draw calls 296 / 258 / 199 / 270 (off:
306 / 248 / 201 / 260).

### Same-sitting A/B (live matrix, ABBA)

`BASELINE=1` matrix as in Phase 0, runs in the order off, on, on, off (`DIET=off` for off), same
build, 2026-12-05 16:40-16:57. The machine was busy (Claude desktop app, a user Edge window,
Task Manager; about 35 % total CPU with the harness running), and a 20 s `tsc --noEmit` overlapped
the end of run 1's overview 8x / mid 8x sampling; run 1 is the slowest of the four everywhere.

```
BROWSER_EXE=<chrome> PERF_URL=http://localhost:4174 QUALITY=high BASELINE=1 FF_BUDGET_MS=900000 [DIET=off] node scripts/perf-browser.mjs 7 900 15 8
```

| Band | Run | frame avg / p95 | units.sync | gl.render | counters + labels | GPU avg / p95 | calls avg / max | tris avg / max |
|---|---|---|---|---|---|---|---|---|
| overview 1x | 1-off | 9.51 / 13.60 | 2.49 | 3.00 | 2.94 (1.98 + 0.96) | 6.42 / 9.88 | 312 / 489 | 3.56 M / 5.62 M |
| overview 1x | 2-on | 8.76 / 12.60 | 2.67 | 3.18 | 1.80 (1.45 + 0.35) | 5.69 / 8.63 | 300 / 474 | 2.08 M / 3.03 M |
| overview 1x | 3-on | 7.76 / 9.60 | 2.58 | 2.75 | 1.47 (1.19 + 0.28) | 5.61 / 7.97 | 301 / 475 | 2.08 M / 3.03 M |
| overview 1x | 4-off | 8.30 / 10.10 | 2.13 | 2.57 | 2.62 (1.76 + 0.86) | 5.71 / 8.45 | 312 / 489 | 3.56 M / 5.62 M |
| mid 1x | 1-off | 7.18 / 9.50 | 2.99 | 2.40 | 0.99 (0.74 + 0.25) | 5.17 / 7.76 | 244 / 245 | 2.68 M / 2.75 M |
| mid 1x | 2-on | 6.59 / 8.20 | 2.60 | 2.38 | 0.83 (0.71 + 0.12) | 4.91 / 7.14 | 250 / 251 | 2.12 M / 2.19 M |
| mid 1x | 3-on | 6.53 / 8.20 | 2.49 | 2.38 | 0.87 (0.75 + 0.12) | 4.85 / 6.91 | 250 / 251 | 2.11 M / 2.19 M |
| mid 1x | 4-off | 6.26 / 7.40 | 2.41 | 2.16 | 0.91 (0.68 + 0.23) | 5.03 / 6.49 | 244 / 245 | 2.68 M / 2.75 M |
| close 1x | 1-off | 6.06 / 8.20 | 2.62 | 2.12 | 0.50 (0.34 + 0.16) | 3.85 / 5.93 | 192 / 195 | 2.24 M / 2.25 M |
| close 1x | 2-on | 5.84 / 7.40 | 2.45 | 2.17 | 0.44 (0.33 + 0.11) | 3.88 / 5.37 | 192 / 196 | 1.54 M / 1.56 M |
| close 1x | 3-on | 5.43 / 7.70 | 2.15 | 2.11 | 0.41 (0.30 + 0.11) | 3.68 / 5.30 | 192 / 196 | 1.54 M / 1.55 M |
| close 1x | 4-off | 5.76 / 7.30 | 2.39 | 2.03 | 0.48 (0.33 + 0.15) | 3.90 / 5.36 | 192 / 195 | 2.24 M / 2.25 M |
| overview 8x | 1-off | 9.77 / 13.40 | 2.59 | 3.01 | 3.11 (2.15 + 0.96) | 6.73 / 10.55 | 313 / 497 | 3.64 M / 5.80 M |
| overview 8x | 2-on | 8.71 / 12.30 | 2.63 | 3.23 | 1.86 (1.54 + 0.32) | 5.93 / 8.89 | 300 / 476 | 2.16 M / 3.21 M |
| overview 8x | 3-on | 8.09 / 11.40 | 2.52 | 2.98 | 1.66 (1.35 + 0.31) | 5.50 / 8.56 | 300 / 475 | 2.17 M / 3.21 M |
| overview 8x | 4-off | 9.05 / 12.90 | 2.36 | 2.80 | 2.89 (1.99 + 0.90) | 6.02 / 9.26 | 314 / 496 | 3.65 M / 5.80 M |
| mid 8x | 1-off | 7.44 / 10.30 | 2.98 | 2.45 | 1.15 (0.89 + 0.26) | 5.76 / 8.31 | 253 / 257 | 2.75 M / 2.80 M |
| mid 8x | 2-on | 7.49 / 10.20 | 2.91 | 2.64 | 1.06 (0.93 + 0.13) | 5.91 / 8.50 | 261 / 268 | 2.28 M / 2.30 M |
| mid 8x | 3-on | 6.86 / 9.30 | 2.56 | 2.43 | 0.98 (0.86 + 0.12) | 5.86 / 8.33 | 262 / 270 | 2.29 M / 2.31 M |
| mid 8x | 4-off | 6.87 / 9.00 | 2.59 | 2.26 | 1.10 (0.85 + 0.25) | 5.73 / 7.88 | 256 / 262 | 2.77 M / 2.82 M |
| close 8x | 1-off | 5.96 / 8.20 | 2.37 | 2.11 | 0.56 (0.40 + 0.16) | 4.15 / 6.49 | 203 / 207 | 2.15 M / 2.21 M |
| close 8x | 2-on | 5.86 / 8.10 | 2.18 | 2.23 | 0.51 (0.40 + 0.11) | 4.12 / 6.33 | 201 / 205 | 1.43 M / 1.44 M |
| close 8x | 3-on | 5.60 / 8.00 | 1.95 | 2.16 | 0.52 (0.41 + 0.11) | 4.21 / 6.20 | 200 / 205 | 1.43 M / 1.44 M |
| close 8x | 4-off | 5.49 / 7.60 | 1.97 | 1.98 | 0.54 (0.39 + 0.15) | 4.28 / 6.47 | 202 / 204 | 2.18 M / 2.22 M |

| Band | frame avg off / on | frame p95 off / on | gl.render off / on | counters+labels off / on | GPU avg off / on | tris avg off / on |
|---|---|---|---|---|---|---|
| overview 1x | 8.91 / 8.26 | 11.85 / 11.10 | 2.79 / 2.96 | 2.78 / 1.63 | 6.06 / 5.65 | 3.56 M / 2.08 M |
| mid 1x | 6.72 / 6.56 | 8.45 / 8.20 | 2.28 / 2.38 | 0.95 / 0.85 | 5.10 / 4.88 | 2.68 M / 2.11 M |
| close 1x | 5.91 / 5.63 | 7.75 / 7.55 | 2.08 / 2.14 | 0.49 / 0.42 | 3.88 / 3.78 | 2.24 M / 1.54 M |
| overview 8x | 9.41 / 8.40 | 13.15 / 11.85 | 2.90 / 3.10 | 3.00 / 1.76 | 6.38 / 5.71 | 3.64 M / 2.17 M |
| mid 8x | 7.16 / 7.18 | 9.65 / 9.75 | 2.35 / 2.54 | 1.12 / 1.02 | 5.75 / 5.88 | 2.76 M / 2.29 M |
| close 8x | 5.72 / 5.73 | 7.90 / 8.05 | 2.04 / 2.20 | 0.55 / 0.52 | 4.21 / 4.17 | 2.17 M / 1.43 M |

The 8x rows reach the same game time a minute or two later; overview 8x max triangles (3.21 M)
is the shadow-refresh frame with more units on screen than at 1x.

### Same-sitting A/B (paused war, ABBA)

`perf-paused.mjs`, 600 frames per view of the war frozen at 900 s, runs off, on, on, off,
16:57-17:07 (`renderer.frame` avg / p95, then parts, ms):

| View | off (runs 1 / 4) | on (runs 2 / 3) |
|---|---|---|
| overview frame | 7.51 / 9.10, 7.44 / 8.80 | 7.59 / 10.50, 7.07 / 9.00 |
| overview gl.render / units.sync / counters + labels | 2.33 / 2.16 / 2.42, 2.32 / 2.18 / 2.39 | 2.79 / 2.48 / 1.70, 2.53 / 2.43 / 1.50 |
| mid frame | 5.79 / 6.70, 6.30 / 8.60 | 6.54 / 9.40, 5.75 / 6.70 |
| mid gl.render / counters + labels | 2.04 / 0.83, 2.27 / 0.95 | 2.61 / 0.84, 2.24 / 0.71 |
| close frame | 5.14 / 6.10, 5.20 / 5.90 | 5.21 / 6.40, 5.01 / 5.60 |
| start frame | 5.46 / 6.40, 5.63 / 6.30 | 5.64 / 7.10, 5.43 / 6.20 |

Run 2 (the first "on") is slower in every part, including `units.sync`, which the diet does not
touch, so the spread between identical runs (up to 0.8 ms in `renderer.frame`, 0.4 ms in
`gl.render`) is larger than the differences being measured. A direct check of `gl.render` at the
overview in one page each (240 frames, alternating runtime toggles) read 2.30 ms on and 2.24 ms
off. The one part that moves well clear of the spread is the 2D overlay at the overview:
counters + labels 2.4 → 1.5-1.7 ms paused and 2.8-3.0 → 1.6-1.8 ms live.

### Against the Phase 1a gate

| Target | Result | Met |
|---|---|---|
| Overview triangles avg <= 2.2 M, max <= 3.2 M | 2.06-2.17 M avg; 3.03 M max at 1x, 3.21 M at 8x (live) | avg yes, max at 1x yes, 8x 0.3 % over |
| Overview counters + labels <= 1.2 ms | 1.5-1.7 ms paused, 1.6-1.9 ms live (from 2.4-3.1) | no |
| Overview `renderer.frame` p95 <= 8.0, avg <= 6.5 ms | live avg 8.91 → 8.26 (1x), 9.41 → 8.40 (8x); p95 11.9 → 11.1, 13.2 → 11.9 | no |
| Mid / close triangles <= 2.3 / 2.0 M | 2.11-2.29 M / 1.43-1.61 M | yes |
| Mid / close `renderer.frame` not worse | live means -0.16 / -0.28 (1x), +0.02 / +0.01 (8x); paused within the run spread | yes, within noise |
| Start view triangles <= 2.0 M | 1.74 M | yes |
| GPU frame not worse | overview 6.06 → 5.65 / 6.38 → 5.71, mid 5.10 → 4.88 / 5.75 → 5.88, close 3.88 → 3.78 / 4.21 → 4.17 ms | yes (mid 8x +0.13 within the spread) |

What blocks the overview CPU target: the frame there is `units.sync` (2.1-2.7 ms, every unit's
interpolation, ground and slope sampling even with soldiers hidden), `gl.render` (2.3-3.0 ms for
about 300 draw calls; the triangle cut does not reduce CPU) and the 2D overlay (1.5-1.8 ms, of
which about 0.55 ms is the unit loop and the rest about 350 `drawImage` calls). None of the
cuts in this phase touch `units.sync`, and the draw calls left at the overview are terrain tiles
(94), settlements (64) and vegetation (36): fewer of them costs triangles (the terrain block
experiment above) unless the meshes themselves are rebuilt (terrain LOD, merged town tiles).

### Golden shots

`docs/media/visual-baseline/phase1a/` (diet on) against `phase0-perspective/` and against the
same build with `?diet=off` (not committed): no difference a player would notice in any of the
eight. The pixel differences are the frozen moment's randomness (smoke puffs, muzzle flashes,
soldier walk phase), a 1-3 px framing shift between sessions, and at 01 (ppm 0.29) the far trees:
same tone and coverage at 1:1 (dark-green canopy pixels 6.3 % vs 6.7 %, their mean colour within
0.3/255, whole-image mean within 0.1/255), a little crisper per tree when magnified. A separate
check at the overview band itself (ppm 0.70, not a golden shot) reads the same: canopy pixels
14.8 % vs 15.7 %, mean colour within 2/255, image mean within 0.7/255. A first version of the
far trees (octahedron radius 3.2 m, spire 2.7 m) covered 11 % less canopy there and was enlarged
to 3.45 m / 2.85 m.

## Phase 1 frame pipeline (5.0)

Goal: a markedly better look from light and post-processing alone, within +1.5 ms GPU at mid and
close, +1.0 ms at the overview and +0.4 ms `renderer.frame` CPU in every band (high tier,
1600x900). Everything is behind `?post=off` (`POST=off` on `perf-browser.mjs`, `perf-paused.mjs`,
`visual-baseline.mjs`), which restores the Phase 1a look: same build, same sitting. Same
machine, war (seed 7, 900 s), camera and browser workaround as "Phase 1a overview diet".

### What the chain is

| Step | Where | Bands | Tiers |
|---|---|---|---|
| Scene into a 4x MSAA HDR target (R11F_G11F_B10F where it can be multisampled, else RGBA16F) with a depth texture | `post/postPipeline.ts` | all | all |
| Ambient occlusion: normals rebuilt from depth, 12-tap spiral, 2.2 m radius, half resolution, depth-aware 7-tap blur | `postShaders.ts` `AO_FRAG` | ppm 0.9 → 1.6 ramp | high |
| Bloom: HDR threshold 1.15 (soft knee), Karis prefilter, 4 mips below half resolution | `BLOOM_*` | all | high, medium |
| Depth of field: CoC from depth around the rig's target distance, sharp band refitted per frame to the middle 58 % of the screen, 22-tap gather at half resolution | `DOF_*`, `post/postView.ts` | ppm 1.4 → 4.5 ramp | high, medium (player setting) |
| Composite: DoF mix, AO, bloom, white balance, saturation, ACES (three.js's formula), sRGB, lift / gamma / gain, vignette, 1-LSB dither; writes the scene depth | `COMPOSITE_FRAG` | all | all |
| Map ink (front lines, operation arrows, order ribbons, route lines, order markers) drawn after the composite on the canvas, depth-tested, tone-mapped by three.js exactly as before | `renderer.ts` (`ink` scene) | all | all |

Light: `lightPresets.ts` (`lowSun` default with Phase 1, `classic` = 4.x; `?light=` overrides):
sun 17-30 degrees through the day, warm key, cool sky fill, cool grade (saturation 0.84,
exposure 1.25). Shadows: 4096 `PCFShadowMap` on high (2048 medium), every soldier casts from ppm 3.
Fire light: `fireLights.ts`, 4 point lights on high following the strongest blasts, gun flashes
and wreck fires, shown only from ppm 3 (hidden below 2.7; both shader variants precompiled).

Implementation choice: hand-written passes on three.js `ShaderMaterial`, no new dependency.
Measured in one page at close zoom (dev build): three's `SAOPass` / `SSAOPass` / `GTAOPass` all
need a normal re-render of the scene, which alone costs 1.1-1.2 ms CPU and 0.44 ms GPU (over the
whole CPU budget); `UnrealBloomPass` costs 0.13 ms GPU / 0.22 ms CPU; this whole chain (AO, bloom,
DoF, composite) 0.44 ms GPU / 0.21 ms CPU. The `postprocessing` npm package (6.39.6 supports r169)
was not installed or measured.

Checks: post on with a neutral grade, `?light=classic`, effects off and 2048 PCF-soft shadows
matches post off within 0.1/255 mean at mid and close and 1.8/255 at the overview (no double tone
mapping or encoding). Ink-only renders (everything else hidden) give the same edge gradient on
and off (0.19 / 0.19, 0.21 / 0.20). Playable in both cameras with post on: box select, click
select, move order, wheel zoom through all bands, pause, 8x (scripted, no page errors).

### Attribution (paused, features toggled at runtime in one page, GPU ms)

| Config | overview | mid | close |
|---|---|---|---|
| everything on (RGBA16F target, lights always on) | 6.84 | 5.53 | 4.52 |
| no fire lights | 6.09 | 5.07 | 4.17 |
| no bloom | 6.35 | 5.29 | 4.34 |
| 2048 shadows | 6.71 | 5.35 | 4.39 |
| no MSAA on the HDR target | 5.51 | 4.87 | 4.07 |

Four point lights cost 0.35-0.75 ms even at intensity 0 (every lit fragment evaluates them), and
the RGBA16F 4x MSAA target 0.45-1.33 ms. Fixes: the pool is hidden outside the close band, and the
target uses packed 11/11/10-bit floats (half the bandwidth; capability-checked).

### Same-sitting A/B, live matrix (before the two fixes)

`BASELINE=1` ABBA (off, on, on, off), 18:18-18:34:

| Band | frame off / on | Δ frame | GPU off / on | Δ GPU |
|---|---|---|---|---|
| overview 1x | 7.64 / 7.68 | +0.04 | 5.58 / 6.71 | +1.13 |
| mid 1x | 6.20 / 6.39 | +0.19 | 5.04 / 5.94 | +0.90 |
| close 1x | 5.26 / 5.77 | +0.51 | 3.84 / 4.84 | +1.00 |
| overview 8x | 7.75 / 8.31 | +0.56 | 5.39 / 6.83 | +1.44 |
| mid 8x | 7.09 / 7.66 | +0.56 | 6.26 / 7.13 | +0.88 |
| close 8x | 5.51 / 5.87 | +0.36 | 4.06 / 5.26 | +1.20 |

Draw calls +10 (overview) to +25 (close) per frame: the post passes. Triangles unchanged at the
overview, +0.08-0.1 M at mid and close (soldier shadows from ppm 3). **Not re-measured after the
fixes.**

### Same-sitting A/B, paused (after the two fixes)

`perf-paused.mjs`, 600 frames per view, off, on, on, off, 19:36-19:47, machine quiet:

| View | GPU off (1 / 4) | GPU on (2 / 3) | Δ GPU | frame off | frame on | Δ frame |
|---|---|---|---|---|---|---|
| overview | 6.05 / 6.07 | 6.61 / 6.56 | +0.53 | 5.86 / 5.85 | 5.92 / 6.02 | +0.12 |
| mid | 4.52 / 4.90 | 5.51 / 5.54 | +0.82 | 5.11 / 6.03 | 5.32 / 5.40 | -0.21 |
| close | 3.45 / 3.55 | 4.73 / 4.77 | +1.25 | 4.52 / 4.94 | 4.88 / 4.88 | +0.15 |
| start | 4.53 / 4.61 | 5.89 / 5.84 | +1.30 | 4.90 / 5.12 | 5.31 / 5.27 | +0.28 |

Before the fixes the same probe read +1.15 / +1.35 / +1.28 / +1.10 ms GPU. Against the gate
(paused): overview +0.53 <= 1.0, mid +0.82 and close +1.25 <= 1.5, CPU within +0.4 everywhere
(mid's negative delta is run 4's slow mid view, within the 0.8 ms spread). The live matrix was not
re-run after the fixes, so the live gate is unconfirmed.

### Golden shots and clips

`docs/media/visual-baseline/phase1/` (same seed, ticks 18,600 / 36,200 and cameras as phase1a).
`phase1/clips/` (`scripts/visual-clips.mjs`): infantry, tanks / village under fire, barrage, and
clip 1 with `?post=off` side by side; recorded before the last tuning pass (milder depth of field,
exposure 1.15 → 1.25, glow gain on the sprite core only, capped flash light), not re-recorded.

## Effects rewrite (5.0)

The 4.x CPU particle system is replaced by `src/render/fx/`; its five files (`particles.ts`, `impactFx.ts`,
`artilleryFx.ts`, `shellTrails.ts`, `townFires.ts`) are deleted, and `src/render/effects.ts` only re-exports
the new router. Look and design: `docs/archive/VISUAL_OVERHAUL_ROADMAP.md`,
Phase 3 result. `?fx=off` spawns nothing (the "before" of an A/B in the same build).

### What it costs per frame, by construction

| Part | Where | Draws |
|---|---|---|
| Lit smoke, dust, trails into a half-resolution RGBA16F buffer, soft against the scene depth | `translucentPass.ts`, `shaders/sprite.ts`, `ribbons.ts` | 2 |
| Depth-aware upsample into a full-resolution effects target | `shaders/upsample.ts` | 1 |
| Fire and streaks (sparks, tracers, shell heads, pebbles) at full resolution, soft | `shaders/sprite.ts`, `shaders/streak.ts` | 2 |
| Mesh debris in the scene (+1 shadow draw on high) | `debrisMesh.ts` | 1 (+1) |
| Scorch decals and cast-shadow blobs in the scene (multiplied) | `decals.ts` | 2 |

CPU work happens only at spawn: a recipe expands into 32-float records written into ring-allocated
interleaved instance buffers; only the slot ranges written that frame are uploaded. Motion
(drag toward the wind, gravity, turbulence), growth, fade, flipbook frames and motion stretch are
solved in the vertex shader from the record and the effect clock. The effects target is merged
into the bloom prefilter and the composite (fire glows; smoke is not darkened by AO).

Pool caps (high tier; medium 50 %, low 25 % of every band; `FX_CAPS` in `fxSystem.ts`): smoke
6,000 short / 3,000 long (long band refuses rather than recycles), fire 2,500 / 200, streaks
7,000 / 2,500, debris 300 / 2,500, 3,000 trail segments, 1,500 scorch decals, 160 shadow blobs.
Textures: `public/assets/fx/` 7.4 MB PNG (smoke six-way pair 4.9 MB, fire 2.4 MB, scorch 0.3 MB),
about 60 MB of GPU memory with mipmaps.

### Same-sitting A/B (live, 1x, ABBA)

`scripts/perf-fx.mjs`, static build, Playwright Chromium, reference machine (Ryzen 7 3800X,
RTX 2070 SUPER), seed 7, fast-forward 900 s plus 30 s of shell tracking, 1600x900, high tier,
15 s per view (about 1,500 frames). Barrage = the war's densest shell-landing cell at zoom 2.5
(ppm 7.0, the barrage clip's camera); overview = the same spot at zoom 0.4 (ppm 1.1). Runs at
22:15 (off), 22:18 (on), 22:21 (on), 22:24 (off), with the caps before the last raise (smoke short
3,500, streak long 300, debris long 1,500).

| View | GPU off (1 / 4) | GPU on (2 / 3) | Δ GPU | frame off | frame on | Δ frame | calls off / on | fx draws |
|---|---|---|---|---|---|---|---|---|
| barrage | 4.28 / 4.11 | 4.68 / 4.43 | **+0.36** | 4.84 / 4.84 | 4.92 / 4.60 | **-0.08** | 187 / 196 | 7 (+1 shadow) |
| overview | 5.48 / 5.36 | 5.94 / 5.99 | **+0.55** | 6.47 / 6.05 | 7.11 / 7.15 | **+0.87** | 419 / 428 | 7 (+1 shadow) |

Against the budgets: barrage +0.36 ms GPU (<= +2.0) and about 0 ms `renderer.frame` (<= +0.5);
overview +0.55 ms GPU (<= +1.5). The overview's CPU cost (+0.87 ms) is spawn work for every
event along the whole front (events far outside the view keep only their lasting smoke); it has
no budget of its own in the brief and is listed as a follow-up. Effect draw calls: 7 measured,
8 with the debris shadow (<= 12). Machine noise is up to 0.8 ms between identical runs.

### Band pressure (starvation)

Cumulative since the start of the measurement, from the same runs (`ring.stats()`):

| Run | smoke short recycled | smoke long refused | streak long recycled | debris long recycled | peak live smoke |
|---|---|---|---|---|---|
| barrage (ff 900) | 1,043-1,378 | 0 | about 3,000 | about 2,500 | 4,600-4,970 |
| big fight (ff 1800) | 1,434 | 0 | 1,490 | 450-497 | 4,890 |

The long smoke band (wreck columns, haze, linger) never refused a spawn at 3,000 slots, so it stays
at 3,000. The short smoke band (impact fingers and plumes) recycled live puffs, landed flecks (6-10 s)
overflowed the 300-slot long streak band and clods (12-15 s) the 1,500-slot debris band, so the
caps were raised to smoke short 6,000, streak long 2,500 and debris long 2,500 (`FX_CAPS`).

With the raised caps (ABA, 22:33-22:41: on, off, on), no smoke band recycled or refused (peak 4,940
live smoke, 2,490 debris, 1,630 streaks). The streak short band still reports recycling: shell
heads are re-spawned every frame with a one-frame life and are counted as live for one probe;
they are invisible by then (bookkeeping, not lost effects).

| View | GPU off | GPU on (1 / 3) | Δ GPU | frame off | frame on (1 / 3) | Δ frame |
|---|---|---|---|---|---|---|
| barrage | 4.21 | 4.71 / 5.18 | +0.73 | 4.21 | 4.59 / 4.92 | +0.55 |
| overview | 5.49 | 5.85 / 5.76 | +0.32 | 5.74 | 6.76 / 6.59 | +0.94 |

This ABA's off run was the fastest of all five off/on sittings (barrage frame 4.21 against 4.84
twice before); across all runs the barrage `renderer.frame` is 4.63 ms off (3 runs) and 4.76 ms on
(4 runs), +0.13 ms. GPU stays well inside both budgets. The barrage CPU budget (+0.5 ms) is met by
the ABBA and by the all-runs mean, and missed by 0.05 ms in this single ABA, within the 0.8 ms
machine noise; the finger links stay at 8 (the Lead's rule: cut them below the close band only on
a confirmed miss).

### Tooling

- `?lab=fx` effects lab (`render/fx/fxLab.ts`): `&shot=artillery|mortar|tank|kill|building|salvo|smallarms|collapse|water|town|barrage`,
  `&speed=0.25`, keys 1-9 / R / S, `window.__fxLab` for scripts.
- `FX_LAB=1 node scripts/visual-clips.mjs docs/media/visual-baseline/fx/lab <url>`: lab clips and the artillery contact sheet.
- `FX_GAME=1 node scripts/visual-clips.mjs docs/media/visual-baseline/fx/game <url> 7 900`: battle clips.
- `scripts/perf-fx.mjs`: the A/B above, with band pressure.
- `assets-src/fx/make_fx_atlases.py`: regenerates the atlases in Blender (`FX_ONLY=smoke|fire|decal`).

### Chimney smoke (5.0 Phase 5, stage 4)

Soft columns from about half the house chimneys (the same houses every time) and a darker, larger
plume from every factory stack, drawn by the effects system: `fx/chimneySmoke.ts` (emitter,
pure), `fx/chimneyLooks.ts` (the house and stack looks, the zoom response), `fx/chimneyLayer.ts`
(its smoke layer), `fx/preAge.ts` (fade-in of a plume that comes into view),
`FxSystem.addSmokeLayer`. Pots come from `BuildingArt.chimneyTops()` (level-0 and level-1
buildings in view, nearest first, at most 384 pots, kind `POT_HOUSE` / `POT_STACK`); the list is
re-read when `chimneyVersion` changes, at most once every 6 frames. `?chimneys=off` drops it;
`CHIMNEYS=off`, `CHIMNEYS_AB=N`, `CHIMNEYS_TARGET=pass|main|auto` and `CALM=1` (no battle effects
on the paused frame) in `scripts/perf-paused.mjs`.

| Item | Value |
|---|---|
| Draw calls | one (its own instanced pool, smoke material with `LAYER_ZOOM`, half-res smoke pass); none below 1.2 px/m (overview) or on the low tier |
| Instances drawn | only up to the highest live slot; the live range is sized to the chimneys in view (20 slots per smoking house, 56 per stack; 6,144 at most, 3,072 on medium) |
| House wisp | one every 0.8-1.3 s (medium 0.6x), 12-15 s life, 0.9-1.2 m growing to 10-13 m, opacity 0.40-0.52 at the base, warm grey to pale; rises about 10 m and leans 20-30 m downwind |
| Stack wisp | always smoking, one every 0.55-0.8 s, 24-30 s life, starts at 0.78 x the 0.83 m lip radius, grows to 34-44 m, dark grey to pale |
| Zoom | layer opacity 0 at 1.2 px/m, full from 1.8; sprites grow by (3.2 / ppm)^0.8 below 3.2 px/m (1.46x at 2 px/m, at most 2.2x), opacity +35 % per unit of growth |
| CPU per frame | no allocation; emitter `update` 7-9 us with 320 pots (157 smoking) steady, 28-30 us while the list changes every frame (node, `.probe/fx/bench.test.ts`, machine 90 % busy; measured before the look round) |
| New plume | pre-warmed (a whole plume at once); fades in over 1.5 s while the war runs, shown as is while paused |

Same-session A/B on the final build, 2560x1440, seed 7, paused, `CHIMNEYS_AB=3 TOWN=1`, new - old (ms):

| Run | View | GPU mean | GPU median | GPU p95 | renderer.frame | calls |
|---|---|---|---|---|---|---|
| calm frame (`CALM=1`, t = 0): chimneys alone switch the half-res pass on | town-mid | +0.01 | -0.02 | +0.16 | +0.36 | +2 |
| | town-close | +0.10 | +0.12 | -0.05 | -0.11 | +2 |
| battle frame (900 s): the pass is already on | overview | -1.13 | -1.01 | -3.51 | -0.83 | 0 |
| | town-mid | +0.04 | -0.01 | +0.07 | -0.05 | +1 |
| | town-close | -0.01 | -0.02 | +0.27 | +0.08 | +1 |

At the overview the code path is one early return and nothing is drawn (calls +0): the -1.13 ms
is the noise of a busy machine (other engineers' builds), not the feature. Earlier rounds on
smaller plumes, with the layer in the main scene instead of the pass, read within ±0.08 ms GPU
mean, so the layer stays in the pass (soft edges). Probe of the stills, 1600x900, 900 s: town-mid
93 smoking chimneys (167 pots), town-close 62 (122 pots), 0.8-1.7 k wisps alive.
Media: `docs/media/visual-baseline/fx/chimneys/` (stills at the mid, close and closer zoom with
off/on compares, `chimney-smoke.mp4` 7 s with the effect clock stepped 1/30 s per frame).

## Ground rewrite (5.0)

The 4.x vertex-coloured ground with painted fields is replaced by textured material layers and a
persistent scar map (`src/render/ground/`). Look and design: `docs/archive/VISUAL_OVERHAUL_ROADMAP.md`,
Phase 2 result. `?ground=off` restores the 4.x ground and the decal scorch (the "before" of an A/B
in the same build); the measurement scripts take `GROUND=off` and `VIEWPORT=WxH`.

### What it costs, by construction

| Part | Where | Cost |
|---|---|---|
| Ground shader, near path (ppm >= ~1.8): masks into nine layer weights, top two layers sampled (albedo, normal + height, one larger breakup tap) and height-blended, scar map read with slope | `groundShader.ts`, `groundShaderLib.ts` | up to 6 layer taps + 3 scar taps per pixel |
| Ground shader, far path: vertex colour, field tint, one scar tap | same | 1 tap per pixel |
| New marks: three instanced passes per batch (soot / churn / wear ADD, raised ground MAX, dug ground MIN) into the coarse map and the resident fine tiles | `scarMap.ts`, `scarStamp.ts` | a few draws per frame with new marks |
| Fine tiles entering the window: cleared and redrawn from the mark log | `scarMap.ts` | at most 2 tiles per frame (1 on medium) |
| Coarse mipmaps | `scarMap.ts` | regenerated at most every 0.5 s while marks arrive |
| Trails from sim snapshots (vehicles, squads) | `groundTrails.ts`, `trackRecorder.ts` | one pass over the units per sim tick |

Memory (high tier): coarse scar map 4096² RGBA8 64 MB + 21 MB mips; fine atlas 4096² 64 MB (4 x 4
tiles of 256 m at 0.25 m); layer stacks 2 x 9 x 1024² RGBA8 with mips about 100 MB; mark log at
most 600,000 x 32 B = 19 MB (CPU). Medium: coarse 2048², fine 2 x 2 tiles, stacks at 512 px. Low:
coarse 2048², no fine level, no trampling. Shipped textures: `public/assets/ground/` 9.3 MB WebP
(procedural, `assets-src/ground/make_ground_textures.py`).

### Same-sitting A/B at 2560x1440 (paused war, ABBA)

`scripts/perf-paused.mjs`, static build, Playwright Chromium, reference machine, seed 7, ff 900,
600 frames per view, high tier, `VIEWPORT=2560x1440`, runs 03:21-03:32 (off, on, on, off).

| View | GPU off (1 / 4) | GPU on (2 / 3) | Δ GPU | frame off | frame on | gate |
|---|---|---|---|---|---|---|
| overview | 9.71 / 10.30 | 10.39 / 9.93 | +0.1 to +0.7 | 6.87 / 7.19 | 8.96 / 8.59 | +0.5 (borderline) |
| mid | 8.66 / 8.75 | 9.51 / 9.43 | +0.7 to +0.9 | 5.07 / 5.30 | 6.90 / 5.86 | +1.0 (met) |
| close | 7.30 / 7.60 | 8.99 / 9.29 | +1.4 to +2.0 | 4.53 / 4.81 | 4.65 / 5.17 | +1.0 (missed) |
| start | 8.33 / 8.87 | 9.37 / 9.26 | +0.4 to +1.0 | 4.70 / 5.74 | 5.74 / 5.53 | - |

### Same-sitting A/B at 2560x1440 (live war, ABBA)

`scripts/perf-browser.mjs` with `BASELINE=1`, same build and machine, runs 03:32-03:49. GPU frame
average, ms (off 1 / 4, on 2 / 3):

| View | 1x off | 1x on | Δ 1x | 8x off | 8x on | Δ 8x |
|---|---|---|---|---|---|---|
| overview | 10.05 / 10.46 | 10.18 / 10.54 | +0.1 | 10.99 / 11.15 | 12.72 / 11.66 | +0.5 to +1.7 |
| mid | 9.00 / 9.16 | 9.38 / 9.24 | +0.1 to +0.4 | 9.21 / 9.07 | 9.70 / 10.05 | +0.5 to +1.0 |
| close | 9.01 / 9.04 | 9.53 / 9.36 | +0.3 to +0.5 | 9.15 / 8.86 | 9.58 / 9.33 | +0.2 to +0.7 |

`renderer.frame` (render avg) shows no ground cost outside the overview at 8x, where the first
"on" run (10.26 ms) is above both "off" runs (8.69 / 9.94) and the second (9.64) is between them.
Machine noise is up to 0.8 ms between identical runs.

Attribution (close view, 2560x1440, one page, features toggled at runtime): the far path
everywhere costs what the 4.x ground costs (about +0.3 ms); the near path adds about 1.8 ms, of
which layer texture taps about 0.6, mask and field weights about 0.6-0.9, layer selection, tints
and blend the rest. Scar map reads and the fine level are not measurable. The close-band gap is
shader arithmetic; the next cut is to bake the static masks (fields, hedges, verges, ground types,
roads) into a map-space plan texture once at load.

### Soak (40 game minutes at 8x, trails and trampling on)

`scripts/ground-soak.mjs 7 40`: every crater stamped stays in the log (14,134 of 14,134 at 40 min);
765,100 marks stamped, 447,653 logged (13.7 MB), the rest thinned in cells already worn through
(they are still drawn into the coarse map). The 600,000 cap is not reached in 40 minutes.

### Round 5: plan bake, ground cover (2560x1440, final build)

Since the round 3 numbers above: the static masks (field patchwork, hedge distance, ground-type
pair) are baked once at load into a 2600² RGBA8 plan (`planBake.ts`, 1.4 m texels, 25.8 MB);
fine layer detail draws only from about ppm 12; untouched ground skips the scar map with one tap of
a coarse mip; ground cover (`ground/cover/`: 3D hedgerows with trees, crater clods, grass tufts)
is drawn from ppm 1.5 (hedges), 5 (tufts) and 9 (clods). Paused ABBA 06:05-06:14 (the first "off"
overview run is contaminated: p95 44.8 ms; it is left out of the mean).

| View | GPU off (1 / 4) | GPU on (2 / 3) | Δ GPU | frame off | frame on | calls off / on | gate |
|---|---|---|---|---|---|---|---|
| overview | (13.24) / 9.51 | 9.13 / 8.93 | -0.5 | 6.71 / 6.43 | 7.02 / 7.06 | 634 / 634 | +0.5 met |
| mid | 8.42 / 8.61 | 9.12 / 9.09 | +0.59 | 5.21 / 4.93 | 5.39 / 5.33 | 317 / 344 | +1.0 met |
| close | 6.27 / 6.86 | 7.97 / 8.09 | +1.46 | 4.34 / 4.26 | 4.80 / 4.84 | 228 / 258 | +1.0 missed |

Live ABBA 06:14-06:29, GPU frame avg (off 1 / 4, on 2 / 3): overview 1x 9.69 / 10.70 against
9.68 / 10.04 (about -0.3), mid 1x 8.78 / 8.75 against 9.27 / 9.29 (+0.5), close 1x 8.96 / 8.96
against 9.25 / 9.39 (+0.36); 8x mid 9.23 / 9.07 against 9.95 / 9.60 (+0.6), close 8x +0.5.
`renderer.frame`: +0.3 to +0.5 ms at close and mid (hedge draw calls and the shadow pass).

Close-band attribution (one page, runtime toggles): hedgerows about 0.4 ms GPU (shadows included),
the ground shader about +1.0 ms over the 4.x terrain. The gate is missed by about 0.45 ms.

Accepted debt (Lead, 2026-12-06): close band paused +1.46 ms GPU against the +1.0 ms gate at
2560x1440, and `renderer.frame` about +0.5 ms at close, accepted until the vegetation phase replaces
the placeholder hedge meshes and re-budgets them; hedge shadows stay on from ppm 4.

### Round 6d: photographic vs procedural layers (2560x1440, paused, ABBA)

Build after the 6c shader changes and the 6d re-bake (photo albedo flattened of its tile-scale
colour drift, `scripts/ground_photo_bake.py` `flatten()`: the cause of the regular meadow stripes at
hero zoom). `scripts/perf-paused.mjs` had dropped `GROUNDTEX` from the page URL; restored, and
the script now logs which albedo stack loaded (proc runs `/assets/ground/`, photo runs
`/assets/ground/photo/`, checked). GPU idle check (two `nvidia-smi` samples at or under 12 %)
before every run; runs 10:29-10:50. GPU avg ms:

| View | proc (1 / 4) | photo (2 / 3) | photo - proc | gate +0.2 |
|---|---|---|---|---|
| overview | 10.00 / (12.35) | 10.06 / 9.68 | -0.1 | met |
| mid | 9.49 / 9.61 | 9.33 / 9.57 | -0.1 | met |
| close | 10.05 / 10.94 | 9.23 / 9.38 | -1.2 | met |

The second proc overview run is contaminated (p95 20.1 ms) and left out; the proc close runs are
noisy (p95 14.0 / 16.5 against 11.0 / 11.8 for photo), so the close difference is noise, not a
photo saving. Same-pixel cost is the same by construction: both sets are the same 1024² array
stacks with the same samples per pixel.

On/off after 6/6b/6c (one run each, same sitting): GROUND=off 10.43 / 9.08 / 7.80, on (photo)
10.27 / 9.29 / 9.25 (overview / mid / close), so -0.2 / +0.2 / +1.45 ms against round 5's
-0.5 / +0.59 / +1.46. The close band is where it was (the accepted debt above); mid is lower.

## Units, stage 1 (5.0 Phase 4)

Authored medium tank and rifle-squad soldier (`src/render/units/`, assets from
`assets-src/units/`); every other unit type still draws the 4.x procedural model. `?units=old`
restores the 4.x units entirely. Reference machine (Ryzen 7 3800X, RTX 2070 SUPER), Playwright
Chromium, static build served by `vite preview`, seed 7, war fast-forwarded 900 s, high tier.

### What it costs, by construction

| Item | 4.x | Stage 1 |
|---|---|---|
| Medium tank triangles | 1,228 (hull 836 + turret 392), one level | 6,608 / 2,097 / 687 (levels 0 / 1 / 2 above / below 3.0 and 1.2 instance ppm) |
| Medium tank shadow | full model | level 1 proxy for level 0 (shadow-only layer) |
| Medium tank wreck | the hull and turret, darkened | authored, 6,268 / 1,995 / 777 |
| Rifle squad soldier | 146 (one pose per batch; legs sheared in the shader) | 842 / 250 / 96, all kits in one mesh (above / below 6.0 and 2.2 instance ppm) |
| Soldier animation | leg shear by stride | VAT: 4 texel fetches a vertex, 8 while cross-fading |
| Per-instance data, soldier | 20 floats | 27 floats |
| Draw calls | hull + turret per tank type; 6 soldier kinds | 3 levels + proxy per asset, empty levels hidden; leader / gunner / rifleman share one call |
| Shipped bytes | 0 | 10.8 MB (`rifleman_vat.bin` 9.2 MB, tank and wreck GLBs 1.6 MB, textures 0.3 MB) |

Instance level of detail is chosen per unit from its own on-screen scale (perspective-aware,
12 % hysteresis), so the foreground of a close shot uses level 0 and the horizon level 2.

### Triangles and draw calls (1600x900, `scripts/perf-attrib.mjs`, units only)

| View | 4.x main | 4.x shadow | Stage 1 main | Stage 1 shadow |
|---|---|---|---|---|
| overview (ppm 0.7) | 320.5k / 12 calls | 39.3k / 1.5 | 301.7k / 11 | 37.8k / 1.4 |
| mid (ppm 2.0) | 391.0k / 15 | 54.5k / 9 | 307.6k / 14 | 59.0k / 8 |
| close (ppm 4.9) | 199.6k / 13 | 197.4k / 12 | 302.8k / 12 | 280.8k / 10 |

### Same-session A/B at 2560x1440 (paused war)

`UNITS_AB=4 node scripts/perf-paused.mjs 7 900 600`: per view the units are switched at runtime
on the same frozen frame, old / new four times (ABBA), 300 frames each, after a warm-up of both.
This removes the run-to-run drift (0.4-0.6 ms GPU between two "old" runs of a classic ABBA in
separate browser sessions, 07:40-08:05). Final build, 09:20-09:30, GPU idle 7 % before the run.
Segments with a frame p95 more than 3 ms above their neighbours are left out (overview new #1,
close old #2, close new #3).

| View | GPU old | GPU new | Δ GPU | frame old | frame new | Δ frame | units.sync Δ | gate |
|---|---|---|---|---|---|---|---|---|
| overview | 8.96 | 9.07 | +0.11 | 6.71 | 6.73 | +0.02 | +0.03 | "no increase": GPU within noise, not met strictly |
| mid | 8.96 | 9.18 | +0.22 | 5.20 | 5.56 | +0.36 | +0.27 | GPU met, CPU +0.3 missed |
| close | 8.04 | 8.47 | +0.43 | 4.62 | 5.00 | +0.38 | +0.42 | GPU met, CPU +0.3 missed |
| start | 9.25 | 9.36 | +0.11 | 4.86 | 5.09 | +0.23 | +0.17 | |

History of the close-band GPU cost: +0.78 ms with level 0 casting its own shadow and soldier
level 0 from 5 ppm; +0.44 with the level-1 shadow proxies and level 0 from 6 ppm.

Where the CPU goes (CPU profile, mid view, dev build): the soldier path adds about 0.13 ms of
clip bookkeeping (`drawIn`: clip choice, clock, cross-fade), 0.12 ms of instance writes (`push`)
and 0.16 ms of corpse drawing (2,500 corpses in view at this tick, each re-packing its clip); the
4.x squad path skipped most of this. The static-squad matrix cache is reused by the authored
path, but in a fight almost no squad is static (50 of 50 on screen "moving" at the close view).

### Live ABBA at 2560x1440 (contaminated)

`BASELINE=1 QUALITY=high UNITS=old|new node scripts/perf-browser.mjs 7 900 10 8`, 09:35-10:20. The
machine was busy (GPU 72-86 % before runs 2-4 with the browser closed; desktop apps); run 2 (new)
needed 192 s to fast-forward against 111-115 s and doubled every figure, run 4 (old) has 8x
outliers. Only run 1 (old) against run 3 (new) at 1x is comparable: GPU frame overview 9.62 / 10.05,
mid 9.19 / 9.28, close 8.44 / 9.12 ms; `renderer.frame` 8.98 / 9.05, 6.74 / 6.38, 5.30 / 5.88 ms.
No live conclusion is drawn; the same-session paused A/B above is the figure of record.

### Projection for the full roster

Same construction for every type (three levels, level-1 shadow proxy, authored wreck for
vehicles and guns, VAT families for soldiers):

| | Close (ppm ~5) | Mid (ppm ~2) | Overview |
|---|---|---|---|
| Units triangles, main | ~0.45 M (soldiers ~0.3 M, vehicles and guns ~0.15 M) | ~0.35 M | ~0.25 M (vehicles at level 2, soldiers hidden) |
| Units triangles, shadow | ~0.35 M | ~0.07 M | ~0.04 M |
| Units draw calls (main + shadow) | ~40 + ~25 (only levels present are drawn) | ~35 + ~15 | ~25 + ~3 |

Inside the roadmap budgets (3.5 M triangles, 350 calls) against today's 2.0-2.4 M and 256-315
calls; the CPU of the soldier animation is the item that does not scale for free.

### Golden shots and clips

`docs/media/visual-baseline/units/golden-old/` and `golden-new/` (shots 02 front mid, 03 infantry
close, 04 tanks close; `SHOTS=02,03,04 [UNITS=old] node scripts/visual-baseline.mjs`), lab clips
and the squad contact sheet in `docs/media/visual-baseline/units/clips/`
(`UNITS_LAB=1 node scripts/visual-clips.mjs docs/media/visual-baseline/units/clips`).

## Units, stage 2 (5.0 Phase 4: look pass and shader clocks)

Same two assets, rewritten: a smooth-skinned, textured soldier (skin-modifier body with linear
blend skinning, rigid kit, 512 atlas, quantized VAT) and a weathered tank (normal and ORM maps,
grime pass, stowage, track sag, larger faction areas). Clip clocks moved into the VAT shader;
corpses and wrecks became persistent fields (`src/render/units/deadField.ts`). Corpses stay
180 s, wrecks all battle (cap 600, oldest sink away); `?unitlife=short` (perf scripts:
`UNITLIFE=short`) restores 25 s / 75 s to measure that change alone.

### By construction

| Item | Stage 1 | Stage 2 |
|---|---|---|
| Soldier triangles (all kits) | 842 / 250 / 96 | 1,410 / 393 / 149 (levels above 9 and 3 instance ppm, was 6 and 2.2) |
| Tank triangles | 6,608 / 2,097 / 687 | 7,196 / 2,211 / 710 (levels above 5 and 1.6 ppm, was 3 and 1.2) |
| Soldier per-frame CPU | clip choice + clock advance + cross-fade maths per soldier | clip choice; clocks only re-anchored on a clip or speed change (RETIME_TOL 4 %) |
| Corpses | rebuilt every frame (frustum, level, clip pack per corpse) | written once; rebuilt only after a real camera move or an expiry (at most every 6 frames); no shadows; one level coarser |
| Wrecks | rebuilt every frame, 75 s | persistent, whole battle, cap 600 |
| VAT | half-float RGBA positions, RGBA8 normals: 9.2 MB | RGB uint16 positions in the asset bounds (step 0.09 / 0.06 / 0.04 mm on x / y / z), octahedral RG8 normals, 20 fps: 3.63 MB |
| Asset payload | 10.8 MB | 8.4 MB (VAT 3.63, tank + wreck GLBs 1.8, tank maps 2.7, soldier atlas 0.32) |

### Same-session A/B at 2560x1440 (paused war)

`UNITS_AB=4 node scripts/perf-paused.mjs 7 900 600`, final build, GPU 7 % before each run
(checked again 20 s after the first run; the ground engineer's pass was not running).

| View | GPU old | GPU new | Δ GPU | frame old | frame new | Δ frame | gate |
|---|---|---|---|---|---|---|---|
| overview | 9.21 | 9.22 | +0.02 | 6.69 | 6.60 | -0.10 | no increase: met |
| mid | 9.28 | 9.33 | +0.05 | 5.02 | 5.32 | +0.29 | +0.5 / +0.3: met (CPU at the edge) |
| close | 8.61 | 8.95 | +0.33 | 4.67 | 4.88 | +0.20 | +0.5 / +0.3: met |

The longer lives on their own (`UNITLIFE=short`, same build, same method): overview -0.07 GPU,
close +0.32 GPU against +0.33 with the long lives, i.e. no measurable difference once corpses stopped
casting shadows and drop a level; the short-life mid run had a contaminated segment
(`renderer.frame` +0.92 with `gl.render` +0.43) and is not used.

History at close (GPU / frame): first stage-2 build +0.95 / +0.37 (corpses at full level with
shadows, soldier level 0 from 6 ppm, tank level 0 from 3 ppm); with corpse shadows off, corpses one
level coarser and the new thresholds +0.38 to +0.61 / +0.18; with the lighter belts and soldier
levels 1-2 the figures above.

## Units, stage 4 (5.0 Phase 4: full roster)

Authored art for every unit type that has a 4.x model, except the commander's staff group, trains
and fixed bunkers. Stage 3 changes (VAT pose once per vertex, clock rebase, idle stances and
per-soldier variety, corpse retirement) are inside these figures.

| Item | Stage 2 | Stage 4 |
|---|---|---|
| Assets | medium tank, rifleman | + light tank, heavy tank, supply truck, troop truck, MG, AT gun, mortar, howitzer; soldier kits for crew, loader, engineer, recon |
| Triangles per level (live) | tank 7,196 / 2,211 / 710; soldier 1,410 / 393 / 149 | light 4,092 / 1,294 / 521; heavy 5,628 / 1,746 / 664; supply truck 3,248 / 1,071 / 324; troop truck 5,248 / 1,723 / 516; MG 444 / 133 / 44; mortar 520 / 156 / 51; AT gun 1,148 / 344 / 114; howitzer 1,212 / 363 / 121; soldier 1,646 / 495 / 202 |
| VAT | 3.63 MB (stage 3: 3.45) | 4.87 MB: new kit columns +0.81 MB (loader 0.27, engineer 0.25, recon 0.11, shared crew/recon bag and holster 0.17), crew clips `serve` + `load` +0.61 MB |
| Asset payload | 8.4 MB | 19.9 MB (GLB 7.5, maps 7.1 WebP + 0.45 PNG, VAT 4.9); target 40 MB |
| Normal / ORM maps | PNG | WebP: normals lossless, ORM 512 px lossy q90 (`pack_maps.py`) |
| Draw calls (same frame) | | -6 overview, -11 mid, -15 close against the 4.x units |

CPU measures added for the bigger roster: a settled squad or gun crew (every clip a loop or a held
pose, gun at rest) re-appends last frame's instance block in one copy per attribute array instead
of re-packing each soldier (`UnitArt.reuseGroup`); a vehicle at its coarsest level skips the
wheel / spring step; the art path for tanks no longer builds the 4.x hull and turret matrices.

### Same-session A/B at 2560x1440 (paused war, seed 7, 900 s)

`UNITS_AB=6|8 node scripts/perf-paused.mjs 7 900 600`, new minus old (4.x units), ms.

| Run | GPU before | View | Δ GPU | Δ frame | Δ units.sync | Δ calls |
|---|---|---|---|---|---|---|
| 1: roster in, no CPU measures (x6) | 2 % | overview / mid / close | +0.27 / +0.33 / +0.78 | +0.49 / +0.56 / +1.41 | +0.30 / +0.80 / +0.86 | -6 / -11 / -15 |
| 2: + settled squads re-appended, coarse vehicles not stepped (x6) | 11 % | overview / mid / close | +0.08 / +0.02 / +0.35 | +0.36 / +0.90 / +0.56 | +0.23 / +0.59 / +0.41 | -6 / -11 / -15 |
| 3: + settled gun crews re-appended (x6) | 4 % | overview / mid / close | +0.20 / +0.30 / +0.08 | +0.67 / +0.54 / +0.19 | +0.29 / +0.66 / +0.44 | -6 / -11 / -15 |
| 4: + tank path without 4.x matrices (x8) | 2 %, then ~40 % from another process | overview / mid / close | -0.03 / +1.25 / +2.25 | +0.49 / +1.14 / +1.27 | +0.32 / +1.02 / +1.01 | contaminated |
| 5: same build again (x8) | 14 %, 99 % by the end | overview / mid / close | -0.60 / +1.76 / +1.60 | +0.68 / +1.01 / +1.02 | +0.30 / +0.77 / +0.71 | contaminated |

Runs 4 and 5 ran while another process held the GPU at about 40 % (the authored-buildings work
had also landed in the build: the scene's GPU time doubled from about 9-11 to 17-20 ms in both
modes, and mid-run in run 5). Their GPU columns are not used. From the clean runs 2 and 3: the GPU
gate (+0.5 at mid and close, nothing at the overview) holds within the run-to-run spread (overview
+0.08 / +0.20); the CPU gate (+0.3 `renderer.frame` at mid and close, nothing at the overview) does
not: `units.sync` costs +0.2 to +0.3 at the overview, +0.6 at mid and +0.4 at close. The cost is
per drawn art unit (wheel / spring step, clip choice and pack for every moving soldier, gun crews
while they work); the 4.x path pushed one matrix per part. Draw calls are 6 to 15 fewer than the
4.x units in every view. Triangles were not measured this stage.

## Buildings, stage 1 (5.0 Phase 5: town house, apartment block, factory)

Authored buildings for the three commonest kinds (houses 4,938, blocks 227, factories 68 of the
5,643 buildings on seed 7, medium map); churches (25), towers (56) and barns (329) keep the 4.x
drawing. `?buildings=old` keeps the 4.x buildings for every kind; `BUILDINGS=old` in
`perf-paused.mjs`, `perf-attrib.mjs` and `visual-baseline.mjs`; `BUILDINGS_AB=N` is the
same-session A/B (`renderer.buildingArt.setEnabled`); `TOWN=1` adds the biggest town at the mid
and close zoom (`town-mid`, `town-close`); `VIEWPORT=WxH` now also on `perf-attrib.mjs`.

### By construction

| Item | 4.x | Stage 1 |
|---|---|---|
| Level 0 (building above 6 px/m, at most 160 buildings) | - | assembled modules: house about 1,100-1,500 triangles, block about 2,500, factory about 1,400 (module triangles in `town.json` / `factory.json`), no shadow of their own |
| Level 1 (2.2-6 px/m) | box walls + gable roof instances, landmark mesh per 900 m tile | one shell instance (36 floats): 34 triangles (house, block: walls, gables, roof with overhangs, two chimney boxes), 42 (factory: three teeth, chimney), 162 (ruins); facade cards with normal map |
| Level 2 (below 2.2 px/m) | the same | one shell instance: 14 triangles, cards without normal map |
| Shadows | every part | levels 1 and 2 cast with a depth material; level 0 casts through its level-1 shell (an invisible proxy in the colour pass) |
| Draw calls | per 900 m tile and part (wall, factory wall, plain wall, gable, flat roof) plus landmark meshes | one per module type present (31 types) and per shell kind and level (15 layers); empty layers hidden |
| CPU per frame | none | none while the view is still; on a real move (0.2 % of the camera distance, 0.05 degrees, 0.3 % of scale): cull, level and instance refill for all authored buildings |
| Damage state | - | render-side ledger from the explosion events (collapse exact by the sim's signature, damage from blasts on the footprint) |
| Shipped bytes | 0 | 2.47 MB (atlases 2.0 MB, facade cards 0.24 MB, GLBs 0.2 MB) |

### Survey: how buildings were drawn (4.x)

| Item | Finding |
|---|---|
| Drawing | `settlements.ts`: per 900 m tile one InstancedMesh per part (wall / factory wall / plain wall boxes with a procedural window shader, gable roof, flat roof) plus one merged landmark mesh per tile (steeples, factory sawtooth and chimney, tower tops, block cornices, dormers and chimneys, house chimneys); `townProps.ts`: lamps, carts, squares, gardens, church and factory yards, telegraph poles merged per 300 m tile (diet) and shown above 2.5 px/m; `structures.ts`: pillboxes, bunkers and econ buildings (not town buildings) |
| Kinds, seed 7 medium (large) | house 4,938 (8,165), barn 329 (601), block 227 (250), factory 68 (92), tower 56 (68), church 25 (45); 5,643 (9,221) in all |
| Footprints | house w 6.0-13.7 (median 8.6), d 5.0-11.0, h 4.5-11.9 (1/2/3 storeys 549 / 3,757 / 599); block 9.6 x 8.0-11.0, h 11-18; factory 19.2 x 12.9-17.6, h 9-13 |
| Levels of detail | none per building; tiles frustum-culled; town props only above 2.5 px/m on high quality |
| Sim state per building | none in the snapshot. The worker keeps a damage ledger (`sim/buildings.ts`: HE accumulated per building, collapse at 900-3,600 by kind, then no garrison cover, windows or perch) and marks a collapse with an HE explosion on the building centre, radius min(16, 6 + max(w, d) / 2). Ownership and capture are per town (objectives); garrison is adjacency to a wall |

### Triangles and draw calls (`perf-attrib.mjs`, 2560x1440, seed 7, 900 s, paused)

Settlements (the 4.x buildings still drawn: churches, towers, barns, town props) plus buildings
(the authored ones), main pass and shadow pass, against `BUILDINGS=old`:

| View (ppm) | old main | new main | old shadow | new shadow |
|---|---|---|---|---|
| overview (1.13) | 303.7k / 63.9 | 30.7k / 57.8 + 22.4k / 3.0 | 324.9k / 70.9 | 33.7k / 62.9 + 22.4k / 3.0 |
| mid (3.15) | 167.3k / 34.0 | 51.4k / 30.0 + 6.2k / 4.0 | 283.4k / 50.0 | 147.3k / 46.2 + 6.2k / 4.0 |
| close (7.87) | 94.0k / 21.0 | 27.8k / 19.0 + 219.2k / 19.0 | 156.2k / 27.0 | 85.4k / 24.0 + about 4k / 4 (proxies; measured on town-close after the proxy fix below) |
| town-mid (3.15) | 249.2k / 35.0 | 150.1k / 31.0 + 15.6k / 3.0 | 346.2k / 58.0 | 190.5k / 53.0 + 15.6k / 3.0 |
| town-close (7.87) | 160.9k / 21.0 | 80.1k / 18.0 + 213.0k / 23.0 | 189.6k / 34.0 | 80.4k / 29.0 + 4.4k / 4.0 |

Frame totals (all sources): overview 4.82 M / 626 calls old against 4.30 M / 618 new (both
passes, shadow refreshed every frame at this size); town-close 1.62 M / 241 against 1.66 M / 261.
The 1600x900 bands (as in the Phase 1a tables) draw no level 0 at mid and close (4.9 px/m at the
centre) and fall to 53k triangles at the overview (304k old).

### Projection for every building kind

Same construction for churches, towers and barns (the remaining 410 buildings): level 0 adds
about 2-4k triangles per landmark in view, the shells about 40 triangles each; with the cap of
160 level-0 buildings the town-close worst case stays near 0.25 M module triangles (about 25
module draw calls + 15 shell layers + 5 proxies), inside the 3.5 M / 350 budget against today's
1.6-2.9 M / 240-340. Payload for the full set about 6-8 MB (target 30 MB).

### Same-session A/B at 2560x1440 (paused war)

`TOWN=1 VIEWS=overview,mid,close,town-mid,town-close BUILDINGS_AB=4 VIEWPORT=2560x1440 node
scripts/perf-paused.mjs 7 900 600` (Playwright's Chromium 1243 through `BROWSER_EXE`: the
installed Edge failed to launch while an update was pending), static build, 13:21-13:27, GPU 12 %
before the run and no other perf or visual script running during it (checked every 15 s). The
authored buildings are switched at runtime on the frozen frame, old / new four times (ABBA), 300
frames each, after a warm-up of both. `buildings` = `renderer.buildingArt.frame` per frame.

| View | Delta GPU | Delta `renderer.frame` | Delta `gl.render` | Delta calls | `buildings` | Gate |
|---|---|---|---|---|---|---|
| overview | -2.08 | -1.47 | -0.74 | -8 | 0.01 | no increase: met (every pair new < old; the segments are noisy, 11-15 ms) |
| mid | +0.46 (-0.06 without new #2) | +0.65 (-0.33 without new #2) | +0.44 | 0 | 0.01 | met without the outlier segment (new #2: GPU 11.4, frame 11.4 against 9.3 / 6.8-8.7 for its neighbours) |
| close | +0.33 | -0.10 | +0.10 | +20 | 0.00 | +0.5 / +0.3: met |
| town-mid | -0.17 | +0.11 | -0.01 | -3 | 0.01 | met |
| town-close | -0.03 | +0.34 | +0.26 | +19 | 0.01 | GPU met; CPU +0.34 against +0.3: at the edge (the 19 extra draw calls in `gl.render`) |

History: the first build rebuilt the instances every paused frame (the camera's matrix moved by
more than the 1 mm signature while easing): `buildings` 0.5-1.2 ms, `renderer.frame` +0.75 (mid),
+2.04 (close), +1.23 (town-close) in a 6-rep A/B at 12:56. Rebuilds now wait for a real move
against the pose of the last rebuild (`ViewChange`), and the shell instances are precomputed per
building (36 floats copied, not composed). A 13:10 run overlapped another engineer's
`perf-paused.mjs` (both GPU columns doubled) and is not used.

Shadow proxies: three r169's shadow map tests an object's layers against the main camera, so a
mesh on a shadow-only layer (`units/instanceLayer.ts` SHADOW_LAYER) never casts. The building
proxies are drawn on the default layer with a material that writes nothing (one draw call each
in the colour pass) and cast through their depth material: town-close shadow 0.8k / 1 call before,
4.4k / 4 after.

## Vegetation, stage 1 (5.0 Phase 5: trees, hedges, forest edge and floor)

Authored vegetation (`src/render/vegetation/`, assets from `assets-src/vegetation/`) replaces the
4.x trees (`vegetation.ts`), the forest-edge shrubs of `scatter.ts` and the placeholder hedge
meshes of `ground/cover/hedgerows.ts` once its assets load. `?veg=old` keeps the 4.x vegetation;
`VEG=old` in `perf-paused.mjs` and `perf-attrib.mjs`; `VEG_AB=N` is the same-session A/B
(`terrainView.vegetation.setEnabled`); `FOREST=1` adds the densest forest at the mid and close
zoom (`forest-mid`, `forest-close`), the vegetation worst case.

### Survey: how vegetation was drawn (4.x, seed 7)

| Item | Medium map | Large map |
|---|---|---|
| Forest ground | 166,559 cells, 2.66 km² | 264,307 cells, 4.23 km² |
| Trees drawn (sim trees + 8 m infill) | 42,867 (16,263 sim) | 67,953 (25,621 sim) |
| Near set (ppm >= 1, 400 m tiles) | 1.62 M triangles, 154 meshes (~38 per tree) | 2.57 M, 258 |
| Far set (ppm < 1, 800 m tiles) | 283k triangles, 48 meshes | 448k, 72 |
| Scatter (rocks + edge shrubs, merged) | 239k triangles, 25 meshes | 409k, 36 |
| Hedges (ground cover) | 20-triangle bush per hedge point, 300 m tiles, from ppm 1.5 (half), 4 (all, shadows) | |

At 2560x1440 the overview is ppm 1.13, so the 4.x near set (1.6 M triangles) was drawn there.

### By construction

| Item | 4.x | Stage 1 |
|---|---|---|
| Species | conifer and broadleaf blob (one mesh each) | oak, beech, birch, spruce, fir, pine, fruit tree; two hedge bushes; fern |
| Level 0 (trees above 11 instance ppm, bushes above 5, ferns above 6.5) | about 38 triangles | oak 928, beech 980, birch 1,126, spruce 576, fir 472, pine 374, fruit 696; bush 152; fern 54 |
| Level 1 (trees 2.6-11, bushes 2-5, half the bushes) | - | 92-160 (opaque crown hull + 7 cards; conifers a few skirts of cards); bush 50 (hull + 4 cards) |
| Level 2 (trees below 2.6) | 6.6-triangle canopy (far set) | one camera-facing impostor quad (2 triangles), all trees in one draw call |
| Crowns | flat-shaded solids | opaque lumpy hull (drawn first) + alpha-to-coverage leaf cards with crown-spherized normals |
| Shadows | every tree mesh | every tree through its impostor quad facing the sun (one draw call); bush level 0; meshes do not cast |
| Level choice | per 400 / 800 m tile by the centre ppm | per 50 m cell from the ppm at its nearest point (perspective-aware, 12 % hysteresis), on a real camera move only, at most every 3rd frame while moving; a cell level texture hides the impostors where meshes draw |
| Draw calls | per tile and kind | per species and level (up to 19) + 1 impostor + shadow casters (1 + bush level 0) |
| CPU per frame | none | wind clock; on a camera move: cull, level and one block copy per species and cell |
| Shell damage | none | explosion events strip / burn (1.3 r) or blow down to a ragged stump (0.45 r); bushes and ferns blown away |
| Shipped bytes | 0 | 1.54 MB (2048² albedo 443 KB + normal 679 KB WebP, GLBs 419 KB); impostors rendered at load |
| Plants (medium) | 42,867 trees | ~50k trees (forest, orchards, hedgerow trees), ~179k bushes (hedges, forest edge, understory), ~40k ferns |

## Trains and fortifications, stage 1 (5.0: trains, track, fortifications, economy structures)

Authored consist and track (`src/render/trains/`, `assets-src/trains/`) and authored pillbox,
bunker, factory, recruiting office and depot (`src/render/fortArt/`, `assets-src/structures/`).
`?trains=old` keeps the 4.x train and track, `?forts=old` the 4.x structures; `TRAINS=old` /
`FORTS=old` in `perf-paused.mjs` and `perf-attrib.mjs`; `TRAINS_AB=N` / `FORTS_AB=N` are the
same-session A/Bs (`railField.setArtEnabled`, `structureViews` / `extraViews.setArtEnabled`);
`RAIL=1` / `FORT=1` add the views `rail-close` (a running train, else the middle of line 0, zoom
1.75) and `fort-close` (the densest cluster of pillboxes, bunkers and economy buildings, zoom 1.75).

### Survey (4.x, seed 7, medium, `.probe/structures-survey.mjs`)

| Item | Finding |
|---|---|
| Track | 12 lines, 11 stations, 10.4 km. 4.x: bed boxes every 6 m, sleepers every 2.4 m and rail boxes per 6 m piece (rails and sleepers in 800 m tiles, shown from 1 px/m, so also at the 1.13 px/m overview): 115k triangles, 30 meshes, 9.5k instances map-wide |
| Trains | 0 at 900 s, 2 running at 1800 s (they appear only with rail trips). One instanced 1.2k-triangle mesh, 48 slots; main thread knows id, owner, head position and heading, riders, state; no path. The sim never destroys a train (it leaves only after unloading or an empty boarding), so there is no death to show |
| Structures (forts) | 900 s: pillbox 13 (2 building), bunker 7 (1), strongpoint 16, trench 26, sandbag 17, field cover 3, minefield 1. Pillbox and bunker drawn by `structures.ts` (body / roof / skirt / whole batches): 20.7k triangles, 9 meshes; trenches and sandbags by `fieldWorks.ts` |
| Economy | 900 s: factory 18 (1 building), recruiting office 13, depot 2, economic zones 4: 24.2k triangles, 14 meshes |
| State on the main thread | per record: kind, position, facing, progress, hp / maxHp, owner, ruined (economy); construction stages from progress (footing below 15 %, walls to 85 %, roof) |

### By construction

| Item | 4.x | Stage 1 |
|---|---|---|
| Train | one 1.2k mesh (engine, tender, van, flat as one rigid block, origin mid-train) | four cars strung along the line under the head (they bend round curves): engine 4,962 / 1,687 / 495, tender 1,454 / 494 / 145, van 1,326 / 450 / 131, flat 1,284 / 435 / 128 triangles (8.9k a train at level 0); one atlas; wheels, coupling rods, main rods and crossheads posed in the vertex shader from the distance run (`trains/kinematics.ts`); load on the flat wagon while troops ride; wrecks 2 levels (engine on its side with the tender, van burnt to its frame, flat slewed) |
| Track | boxes (see survey) | ballast bed strip with sloped shoulders (about 10k triangles map-wide, always drawn), modelled rails (I-profile, from 1.6 px/m) and sleepers at 0.72 m pitch (from 3.6 px/m, 300 m tiles); the bed shader paints sleepers and rails at the same pitch and fades them to their mean where they are under a pixel |
| Structures | 3-6 vertex-coloured parts per kind, height scaled while building | one mesh per kind and level (structure / dressing / site parts by attribute): pillbox 3,212 / 1,124 / 321, bunker 3,632 / 1,271 / 363, factory 3,356 / 1,174 / 335, office 3,924 / 1,373 / 392, depot 2,394 / 837 / 239; ruins 2 levels (544-799 / 136-199); levels per structure from the camera (5 / 1.8 px/m), re-picked only on a real camera move |
| Construction | footing slab, then the body scaled in height, roof at 85 % | the finished model clipped at a rising height (footing from below ground, walls, then the roof), the cut closed by drawing back faces as a level fresh top; formwork, rebar and props (or scaffolds) while building; dressing (sandbags, earth cover, yards) once complete |
| Damage | instance colour 1 / 0.82 / 0.64 | soot blooms and spalled patches in model space by damage step, per-structure seed |
| Payload | 0 | trains 2.15 MB (GLB 1.74), structures 4.14 MB (GLBs 2.87): 6.29 MB (target 8 MB) |
| CPU per frame | trains re-posed; structures on signature change | trains: track lookup with a remembered segment, 4 cars each; structures: unchanged signature path, plus a level re-pick on camera moves |

### Triangles and draw calls (`perf-attrib.mjs`, 2560x1440, seed 7, 1800 s, paused)

Main pass / shadow pass, thousands of triangles / calls, old (`TRAINS=old FORTS=old`) against new.
`rail` includes the track, the trains, girders, roads and stations; `structures` and `econ` include
the kinds still drawn the 4.x way (strongpoints, zones). Instance layers are not frustum-culled,
so every structure on the map is counted at its level (far ones at level 2).

| View (ppm) | rail main | rail shadow | structures main (= shadow) | econ main (= shadow) |
|---|---|---|---|---|
| overview (1.13) | 74.2 / 14 -> 9.4 / 11 | 3.1 / 2 -> 2.8 / 5 | 21.9 / 12 -> 33.4 / 10 | 27.9 / 16 -> 22.8 / 12 |
| mid (3.15) | 42.5 / 10 -> 12.7 / 12 | 3.1 / 2 -> 19.3 / 10 | 21.9 / 12 -> 42.9 / 12 | 27.9 / 16 -> 31.7 / 15 |
| rail-close (7.87) | 49.3 / 8 -> 68.9 / 13 | 3.1 / 2 -> 79.0 / 12 | 21.9 / 12 -> 59.3 / 11 | 27.9 / 16 -> 56.2 / 17 |
| fort-close (7.87) | 24.1 / 4 -> 3.1 / 6 | 3.1 / 2 -> 2.8 / 5 | 21.9 / 12 -> 55.6 / 12 | 27.9 / 16 -> 36.2 / 15 |

Frame totals: overview 2.23 M / 344 -> 2.18 M / 335; rail-close 3.43 M / 231 -> 3.69 M / 252;
fort-close 3.49 M / 261 -> 3.54 M / 259. The new track casts shadows (rails and sleepers, 60k at
rail-close, the 4.x rails did not): the first thing to drop if the shadow pass needs room.

### Same-session A/B at 2560x1440 (paused war)

`TRAINS_AB=4 VIEWS=overview,rail-close ... perf-paused.mjs 7 1800 600` and `FORTS_AB=4
VIEWS=overview,fort-close ... perf-paused.mjs 7 900 600` (Playwright's Chromium 1243, static build,
15:36-15:51 UTC, GPU 6 % before, `.perf.lock` held, no other perf script; the GPU log shows only
this run). Old / new four times (ABBA), 300 frames each, after a warm-up of both.

| A/B | View | Delta GPU | Delta `renderer.frame` | Delta `gl.render` | Delta calls | Gate |
|---|---|---|---|---|---|---|
| trains + track | overview | -0.25 | -0.03 | -0.03 | 0 | no increase: met |
| trains + track | rail-close | +0.06 | +0.09 | +0.17 | +15 | +0.3 / +0.2: met |
| structures | overview | +0.30 (-0.01 without the first pair: new 11.67 against 9.3-10.0 for every other segment) | +0.03 | +0.08 | -12 | no increase: met on the GPU only without the outlier segment; rerun before closing |
| structures | fort-close | -0.14 | +0.14 | +0.16 | -2 | met |

## Water, stage 1 (5.0 Phase 5: rivers, shores, bridges)

The 4.x flat blue-green river sheet and box bridges are replaced (`src/render/water/`): a lit,
depth-tinted, flowing river sheet, a shore term in the ground shader and authored bridges.
`?water=old` keeps the 4.x sheet and bridges for every view; `WATER=old` in `perf-paused.mjs`;
`WATER_AB=N` is the same-session A/B (`renderer.terrainView.water.setEnabled`), which also adds
the views `river-mid` and `river-close` (the first road bridge at zoom 0.7 and 1.75; `RIVER=1`
adds them without the A/B).

### By construction

| Item | 4.x | Stage 1 |
|---|---|---|
| River sheet | one mesh, flat colour by depth, value-noise ripples (finite differences: 6 noise evaluations), fixed sun spot | the same mesh and vertex grid (one draw call); per pixel 4 taps of one 256² RGBA8 slope / noise texture made at load (two flow phases x two scales; medium and low: one scale), 1 foam tap (+1 behind piers), the sun's shadow map (PCF), sky reflection from the hemisphere light, GGX sun glint; premultiplied transparency by depth (the bed shows through the shallows) |
| Flow | per-vertex gradient of the water surface, blurred; flat stretches drifted one fixed way | tangent of the nearest river centreline, downstream by the river's fall, faster mid-channel and over fords (`waterField.ts`) |
| Shore (ground shader) | the plan's bank cells as 1.4 m mud / gravel texels (a chequer) | per vertex the nearest water level (`aShoreY`, 4 B per terrain vertex): a contour-following band of pebbles at the water and sandy mud above (2 extra layer taps in the band only, near path), a wet, glossy line, the bed tinted and darkened under the water |
| Bridges | one merged box mesh per bridge (stone or truss), drawn in the colour and shadow passes | 13 module types (`bridges.glb`, 1.9k triangles in all) as one InstancedMesh each for the whole map: at most 13 draw calls per pass (seed 7: 12, 14 bridges incl. 3 rail crossings, 14.5k triangles) |
| CPU per frame | uniform updates | uniform updates; no per-frame bridge work |
| Load (main thread, seed 7, measured in node) | the sheet | sheet arrays with flow and bank distance 0.14 s (medium and large), ripple texture 0.14 s, shore levels 0.03 s; the 4.x sheet and bridges are still built for the A/B |
| Shipped bytes | 0 | 1.3 MB (`public/assets/water/`: atlas 2048x1664 at 29 px/m, albedo 243 KB, normal 530 KB, mask 375 KB WebP; GLB 156 KB) |

### Same-session A/B at 2560x1440 (paused war)

`WATER_AB=4 VIEWPORT=2560x1440 VIEWS=overview,river-mid,river-close node scripts/perf-paused.mjs
7 900 600` (Playwright's Chromium 1243 through `BROWSER_EXE`), static build, 16:15-16:20, GPU
13 % before the run, `.perf.lock` held. Old / new four times each (ABBA), 300 frames each, after a
warm-up of both.

| View | Delta GPU | Delta `renderer.frame` | Delta `gl.render` | Delta calls | Gate (GPU <= +0.4, frame <= +0.2; overview no increase) |
|---|---|---|---|---|---|
| overview | +0.02 | +0.03 | +0.03 | +7 | met within noise (segments 8.99-9.40 ms GPU) |
| river-mid | +0.18 | +0.08 | +0.08 | +13 | met |
| river-close | +0.34 | -0.09 | +0.01 | +16 | met (GPU near the edge; the last pair alone +0.91) |

The extra calls are the bridge module types drawn in both passes for every bridge on the map
(their instances are not culled per bridge; at 14.5k triangles that is cheaper than culling).

A second replicate at 16:34-16:45 is not used: the GPU was at 36-39 % before it started and
another agent's browser started at 16:43 under the held lock (absolute GPU 17-19 ms against 9.3
in the clean run; deltas overview -0.07, river-mid +0.67, river-close +1.01). The clean result
above is one run; a repeat in a quiet window should confirm river-close (+0.34 against +0.4).

## Units, stage 5 (5.0 Phase 4: CPU pass, shadow-proxy fix, look fixes)

What changed for the frame:

- `unitViews.ts` split: squads in `units/squadView.ts`, tanks / guns / crews / staff in
  `units/gunView.ts` and `units/staffView.ts`, the shared surface in `units/viewHost.ts`
  (unitViews.ts 487 lines; behaviour unchanged, full test suite green before the CPU work).
- Parked vehicles frozen (`units/tankFreeze.ts`): an unchanged tank, truck or gun re-appends last
  frame's instance (27 floats) instead of re-deriving it, and skips the wheel / spring step while
  it stands. Wakes the same frame on a move, turn, traverse, shot, slope, setup, upgrade mask,
  colour or camera change (tests in `tests/tankFreeze.test.ts`). The camera counts as changed
  only past 0.2 % of its distance or scale (the rig's easing never quite stops; exact equality
  woke every vehicle every frame).
- Squads whose draw inputs did not change since last frame (places, facings, postures, speeds,
  firing) re-append their block (`squadView.ts` `squadKey`), on top of the settled-squad and gun
  crew freezes of stage 4; the per-squad level of detail is re-picked only on a camera change or
  a move; the squad lookup is cached across one squad's members.
- Shadow proxies fixed (critical): three r169 `WebGLShadowMap.renderObject` tests object layers
  against the main camera, so the stage 2-4 proxies on SHADOW_LAYER cast nothing; level-0 soldiers,
  tanks, trucks and guns had no shadow (shot `stage5/shadow-before-after-*.jpg`). Proxies are now
  on the default layer with a colour material that clips every vertex (nothing rasterised or
  written) and their own depth material for the shadow pass (test in `tests/instanceBlock.test.ts`).
  The stage 2-4 GPU figures were measured without these shadow casters.

### Shadow casters restored

Counted on the same frozen frame (`.probe` count of the proxy meshes, final build): overview and
mid 0 (no unit reaches level 0 there), close 10 level-0 units in 3 proxy meshes, 15,025 triangles
per shadow pass. Those are the shadow-pass triangles that were silently missing; they are inside
the A/B below.

### Same-session A/B at 2560x1440 (paused war, seed 7, 900 s)

`UNITS_AB=6 node scripts/perf-paused.mjs 7 900 600`, new minus old (4.x units), ms. `BUILDINGS`
unset: the checkout's default buildings in both modes. Each run under `.perf.lock`, started only
after 20 s of GPU below 15 %.

| Run | GPU before / after | View | Δ GPU | Δ frame | Δ units.sync | Δ calls |
|---|---|---|---|---|---|---|
| 1 | 9 % / 15 % | overview / mid / close | +1.06 / +0.46 / +0.48 | +1.30 / +0.72 / +1.36 | +0.68 / +0.65 / +0.56 | -6 / -11 / -9 |
| 2 | 12 % / 21 % | overview / mid / close | -0.75 / +0.54 / +0.84 | +0.15 / +1.32 / +0.35 | +0.21 / +0.68 / +0.25 | -6 / -11 / -9 |
| 3 | 8 % / 99 % (another process came on) | overview / mid / close | (+0.35 / +1.12 / +2.19) | +1.79 / +0.74 / +0.87 | +0.88 / +0.72 / +0.61 | -6 / -11 / -9 |
| mean of 1-3 | | overview / mid / close | runs 1-2: +0.16 / +0.50 / +0.66 | +1.08 / +0.93 / +0.86 | +0.59 / +0.68 / +0.47 | |

Gate (`units.sync` +0.1 overview, +0.3 mid and close): **not met**. The run-to-run spread of the
`units.sync` delta is about ±0.3 ms (overview +0.21 to +0.88 in the same build), so single runs
cannot resolve the remaining gap; the means are over the gate at every view.

Where the art time goes (`.probe`-style wrapper on every UnitArt call, same build, ms per frame
including about 0.3 µs of timer overhead per call):

| View | Calls per frame | ms |
|---|---|---|
| overview | drawTank 454, tankFor 638, soldierFor 345 | 0.56 + 0.25 + 0.13 |
| mid | reuseGroup 256, squadLod 256, soldierFor 570, tankFor 397, drawTank 83, freeze / draw a few dozen | 0.53 + 0.22 + 0.23 + 0.17 + 0.12 + 0.15 |
| close | reuseGroup 173, squadLod 173, soldierFor 517, tankFor 352 | 0.22 + 0.15 + 0.21 + 0.15 |

Before the squad freeze the mid view spent 1.5-1.8 ms in 1,240 per-soldier `drawSoldier` calls a
frame (squads flagged moving in the paused war). What is left is per-unit overhead (a block copy
per squad, a lookup or two per unit, one instance per vehicle) against the 4.x path's one matrix
per part. Closing it needs the frozen squads and vehicles kept in persistent instance slots (like
the corpse and wreck fields) instead of being re-appended every frame: a change to InstanceLayer
and the art's frame loop, proposed for the next round.

Not re-measured after the late fit of the bunker and pillbox dressing into the 4.x envelope
(bunker 3,632 -> 3,000 triangles at level 0, ruin 726 -> 410; pillbox 3,212 -> 3,100): both cheaper
than in the runs above.

### Scale and footprint

The consist is at true scale, as the 4.x train was (4.x 34 m; new 36.3 m over buffers, engine 4.05 m
to the chimney top, drivers 1.5 m, gauge 1.44 m, track rail top 0.51 m above the bed). Soldiers are
drawn at `SOLDIER_SCALE` 2.9 (about 5.1 m tall) and vehicles at `VEHICLE_SCALE` 1.75, so a soldier
beside the engine stands taller than its cab: the soldiers are the exaggerated party, not the train.
Matching the vehicles would mean drawing the cars and the track (gauge, bed, sleepers) 1.75x
(a 63 m consist, render-only; the sim's line polylines are unchanged): a decision for the lead.
The bunker's earth cover and entrance trench and the pillbox's earth bank were pulled in to the
4.x drawing's envelope (bunker -5.2..+4.8 m along its facing, +-6.5 m across, against the 4.x berm
to +5.8 / +-6.3; pillbox within 4.5 m of its centre) after the first stills showed the mound over
a house corner.

### Media

`docs/media/visual-baseline/structures/stage1/` (2560x1440 captures scaled to 1600 wide, HUD
cropped): `train-side-close`, `train-other-side`, `train-mid`, `train-wrecks`; per structure
`pillbox-site-10 / -50 / -90`, `-complete`, `-damaged`, `-heavy-damage`, `-ruin` and the same
for the bunker (site 50, complete, heavy damage, ruin), factory (site 50, complete, ruin), office
(complete), depot (complete, ruin); `lineup-<kind>` (site 10 / 50 / 90 %, complete, damaged, badly
damaged, ruin in a row); `compare-*` (4.x left, 5.0 right). The bunker stills show the dressing
before it was fitted into the 4.x envelope. Clips not delivered yet: the page video lags real
time by about 3 s (the first capture held 3 s of the previous view), the frame-stepped re-capture
waited for the measurement lock and its scripts were then removed from `.probe/`.

## Buildings, stage 2 (5.0 Phase 5: every town kind, roof forms, ruins, cross-fade)

Every town building kind is drawn from the authored art (houses, blocks with 28 % flat roofs
and parapets, towers, churches, barns, factories); no 4.x box remains with `buildings=new`.
Roof forms per building from its seed (gable, hip, mansard, flat with parapet, cross gables),
irregular ruins (surviving corners, mid and low wall runs, floor remains, rubble spilling onto
the street), lit interiors behind holes and blown windows, soot on the hit side, and a dithered
cross-fade between the three levels (a 10 % band around each threshold). Quality tiers now
reduce the building levels: high modules above 6 px/m (at most 160 buildings), medium above
9 px/m (at most 70), low none (shells only, detailed shell above 3.5 px/m).

### By construction

| Item | Stage 1 | Stage 2 |
|---|---|---|
| Kinds on the new art | house, block, factory | all six (churches, towers, barns added) |
| Modules | 31 | 47 (town 32, landmark 7, factory 8); 2-944 triangles each (tower base the largest) |
| Shell layers | 15 | 12 (town, church, factory, ruin x level 1, level 2, proxy); one town shell carries every roof form, collapsed per instance |
| Module layers | 31 | 47 drawn whole plus 47 dithered (filled only for buildings inside a blend band; empty layers are hidden) |
| Shipped bytes | 2.47 MB | 4.27 MB (atlases and cards 3.75 MB WebP, GLBs 0.52 MB) |

### Triangles and draw calls (`perf-attrib.mjs`, 2560x1440, seed 7, 900 s, paused)

Main pass, old (`BUILDINGS=old`: settlements) against new (settlements + buildings):

| View | old main | new main | old shadow | new shadow |
|---|---|---|---|---|
| overview | 303.4k / 63.8 | 0.0k / 14.0 + 88.1k / 3.0 | 324.7k / 70.9 | 0.0k / 15.0 + 88.1k / 3.0 |
| mid | 167.4k / 34.3 | 40.1k / 11.0 + 15.9k / 4.0 | 283.5k / 50.3 | 133.4k / 24.0 + 15.9k / 4.0 |
| close | 94.0k / 21.0 | 21.6k / 5.0 + 318.2k / 31.0 | 156.2k / 27.0 | 78.3k / 9.0 + 8.6k / 3.0 |
| town-mid | 249.2k / 35.0 | 138.5k / 17.0 + 37.8k / 5.0 | 346.2k / 58.0 | 174.4k / 28.0 + 37.8k / 5.0 |
| town-close | 160.9k / 21.0 | 69.6k / 6.0 + 314.5k / 29.0 | 189.6k / 34.0 | 69.3k / 14.0 + 9.5k / 3.0 |

(The settlements rows left over are the town props, squares, yards and poles.)

### Same-session A/B at 2560x1440 (paused war)

`TOWN=1 BUILDINGS_AB=4 VIEWPORT=2560x1440 node scripts/perf-paused.mjs 7 900 600`, static build,
Chromium 1243, under the measurement lock. Overview and mid from the 16:20-16:31 run (no level 0
at those views, so the two fixes below do not apply to them); close, town-mid and town-close from
the 17:39-17:46 run with both fixes. ABBA, 300 frames per segment; segments of one mode spread by
up to 2.7 ms GPU at town-close, so +-0.3 ms is within the noise.

| View | Delta GPU | Delta `renderer.frame` | Delta `gl.render` | Delta calls | `buildings` | Gate |
|---|---|---|---|---|---|---|
| overview | +0.02 | -0.34 | -0.44 | -100 | 0.00-0.01 | no increase: met (GPU within noise) |
| mid | -0.26 | +0.00 | -0.14 | -41 | 0.01 | met |
| close | +0.19 | +0.12 | +0.16 | -2 | 0.00-0.02 | +0.5 / +0.3: met |
| town-mid | +0.23 | +0.29 | -0.04 | -37 | 0.01 | met (CPU at the edge; `units.sync` +0.24 in the same run) |
| town-close | +0.15 | +0.17 | +0.17 | +8 | 0.01 | met |

History of this round:
- First stage-2 run (15:13-15:20): close GPU +1.40 / CPU +1.63, town-close +1.27 / +1.23,
  `buildings` 0.9 ms per frame. The frozen war keeps the last camera shake (the effects decay it
  with the sim clock), so the camera jittered by about a metre every paused frame and every frame
  rebuilt the level-0 instances (2 ms per rebuild with 132 buildings at level 0). `ViewChange` now
  widens its position test by the rig's shake amplitude (4.24 x shake: two shaken poses).
- After that fix (16:20-16:31): close GPU +1.12, town-close +0.65. A shader variant probe showed
  the cost in the dither `discard` of the module material: a shader with a discard loses the
  early depth test for all its fragments, and the lit interiors behind facades are overdraw. The
  modules of buildings drawn whole now use a material compiled without it (`B_NO_DITHER`); only
  buildings inside a blend band go to the dithered copy of each module layer.
- A 17:17-17:26 run overlapped another engineer's media capture and is not used.

Ruin rework after these runs (rubble field 482 -> 1,160 triangles per ruined building, taller
standing cores, a 1024 px rubble tile in the town atlas): not re-measured. On the paused 900 s
views few buildings are ruined, so the change is expected inside the noise; the next A/B should
include `battle-town-close`-like views with many ruins.

Camera moves: a real move rebuilds the instances for every authored building in view, 2.0 ms at
town-close with 132 buildings at level 0 (0.05 ms at 1280x720 where none is at level 0). Not in
the paused gates; it is the next cost to cut (copy module runs with `set` instead of per-float
loops, or keep level-0 instances across moves).

## Trains and fortifications, stage 2 (vehicle scale, every fort and economy kind)

### What changed

| Item | Stage 1 | Stage 2 |
|---|---|---|
| Train and track scale | true scale (gauge 1.44 m, consist 36.3 m) | the vehicles' 1.75x, render only (`TRACK_SCALE`): gauge 2.52 m, sleepers 4.55 x 0.42 m at 1.26 m pitch, rail top 0.89 m above the bed height; the sim's lines, stations and bridges unchanged |
| Consist | engine, tender, van, flat | three cars, 47.95 m: engine, tender and the flat wagon with its load while troops ride, otherwise the covered van (`consistFor`) |
| Ballast bed | top half width 1.75 m, shoulders to 2.45 m | top half width 2.9 m (inside the sim's 3 m rail deck), shoulders to 4.29 m on land, vertical edges over a bridge |
| Termini and junctions | the string ran straight off a line's end | it follows the line that meets this one at a station; at a dead end the consist slides forward to stand on the rails (a train boarding at a terminus waits with its last buffer at the end of the line): worst-case slide 47.95 m, with the head exactly at the terminus |
| Kinds drawn from assets | pillbox, bunker, factory, office, depot | + strongpoint, fortress, AT emplacement, minefield (stretched to the rules' depth x length), economic zones 1-3 (`make_works.py`), and the squad's field cover and the MG nest (`make_posts.py`), which the renderer drew as 4.x fort models: `renderer.syncForts` skips a kind `structureViews.drawsKind` claims (second renderer hunk, one condition); the owner pennant is an authored, faction-tinted pole and swallow-tail (`posts` asset, falls back to the 4.x pennant) |
| Culling | none (instance layers drawn map-wide) | per structure against the camera frustum with a 30 m margin, re-tested on a real camera move; out-of-view structures are left out of the instance refill |
| Track shadows | rails and sleepers cast | only the rolling stock casts; the ballast receives |
| Atlas islands | 0.3 % margin | 0.7 % margin (pale bleed on the bunker mound) |

### API for the rail bridge art (`railField.ts`)

- `TRACK_SPEC` = { gauge 2.52, bedHalfTop 2.9, bedHalfFoot 4.29, bedTopY 0.525, railTopY 0.893 } (m, above
  the bed height: the ground, or water + 1.2 over a river, as `RailField.bedY`).
- `railField.railCrossings()`: `{ line, x0, z0, x1, z1, y }[]`, one per run of bridged 6 m track pieces
  along each line (ends at the run's outer piece ends, `y` the highest bed height), rebuilt with the track.
- `railField.setGirdersVisible(false)`: hides the side girders this field draws on rail bridges.
- `railField.setCrossingState(i, 'intact' | 'broken' | 'repairing', progress)`: broken leaves no
  sleepers or rails over the span (cut at the abutments by bisection, to about a centimetre);
  repairing brings them back from the span's first end over `progress` of it (5 % steps; the
  track geometry is rebuilt only on a change). Over every span there is no ballast:
  `TRACK_SPEC.sleeperBottomY` (0.3675 m above the bed height) is where the bridge deck's top goes,
  `TRACK_SPEC.sleeperLength` 4.55 m.
- Crossings are stretches of their own line by distance along it (`trains/crossings.ts`
  `lineCrossings`: 2 m samples, runs under 10 m apart joined, under 6 m dropped, padded 5 m to the
  abutments as the bridge layout pads them); the deck is at least level with the banks at its
  ends. The bed height the track uses is eased onto the deck along that line only (level at the
  abutment, easing in over 12 m, then 1:15 down to the ground; other lines are not lifted); off
  the spans the track follows the ground, kept 5 cm clear of water. The cars project onto the
  crossing's line to share the same profile. Rails and bed share their end rows from stretch to
  stretch, the bed is closed with an end face at an abutment and its shoulders reach down to the
  ground where it is raised. The lines' corners are rounded (two rounds of corner cutting, render
  only), which removed the polygonal kinks; the cars are strung along the same rounded lines.
- Stage 2 first cut (fixed): crossings were chords between the first and last bridged 6 m
  pieces, tested by distance to the chord, so on a curving approach the test came and went
  (separate bed blocks with gaps, rails cut and restarted), the deck could sit below the bank
  (a step at the abutment), and any line within 20-50 m of a bridge was lifted.

### Triangles and draw calls (`perf-attrib.mjs`, 2560x1440, seed 7, 900 s, paused)

Old = 4.x trees + scatter (rocks and edge shrubs) + ground-cover hedges; new = 5.0 vegetation
(trees, hedges, edge and floor plants) + scatter (rocks only). Per frame, k triangles / draw calls.

| View (ppm) | old main | new main | old shadow | new shadow |
|---|---|---|---|---|
| overview (1.13) | 1,262k / 100 | 218k / 14 | 1,374k / 119 | 99k / 1 |
| mid (3.15) | 685k / 60 | 669k / 15 | 469k / 33 | 99k / 1 |
| close (7.87) | 407k / 27 | 385k / 15 | 465k / 37 | 313k / 3 |
| forest-mid (3.15) | 620k / 58 | 1,186k / 16 | 476k / 32 | 99k / 1 |
| forest-close (7.87) | 362k / 22 | 684k / 17 | 465k / 30 | 236k / 3 |

### Same-session A/B at 2560x1440 (paused war)

`FOREST=1 VIEWS=overview,mid,close,forest-mid,forest-close VEG_AB=6 VIEWPORT=2560x1440 node
scripts/perf-paused.mjs 7 900 600`, static build, Playwright Chromium 1243, 19:16-19:24 under
`.perf.lock.d`, GPU 5 % before the run. New minus old, ms:

| View | Δ GPU | Δ `renderer.frame` | Δ `gl.render` | Δ calls | Gate (GPU / frame) |
|---|---|---|---|---|---|
| overview | -0.08 | -1.58 | -1.56 | -204 | no increase: met (GPU at the edge) |
| mid | -0.40 | -1.28 | -1.17 | -77 | +0.5 / +0.3: met |
| close | -0.32 | -0.90 | -0.85 | -47 | +0.5 / +0.3: met |
| forest-mid | +1.93 | -1.68 | -1.40 | -73 | GPU missed, frame met |
| forest-close | +3.81 | -0.87 | -0.65 | -32 | GPU missed, frame met |

Forest-close segments: old 8.8-9.6 ms, new 12.1-14.9 ms; forest-mid old 13.2-14.1, new 14.6-17.3.
The close band re-budget the ground phase deferred: the close view is now 0.32 ms under the 4.x
vegetation and hedges, so the ground debt (+1.45 ms) is reduced to about +1.1 ms there.

History (same method, x4 unless noted):

| Build | overview | mid | close | forest-mid | forest-close |
|---|---|---|---|---|---|
| 1: card crowns, every mesh level casts | -2.38 | +4.22 | +1.53 | +6.45 | +24.2 |
| 3: opaque crown hull + fewer cards, trees cast through the impostor, bushes thinned at level 1 (tree shadows not drawn: bug below) | -0.58 | -0.41 | -0.94 | +0.30 | +5.46 |
| 4: + tree level 0 only above 11 ppm (same shadow bug) | -1.55 | -0.84 | -1.68 | +2.45 (noisy) | +3.03 |
| final (x6): + level-1 crowns 7 cards, ferns sparser, impostor shadows fixed | -0.08 | -0.40 | -0.32 | +1.93 | +3.81 |

Shadow bug found on the stills (rounds 3 and 4): three r169's shadow map draws a custom depth material
with `shadowSide[material.side]`, so a FrontSide material is drawn back faces only and a quad facing
the sun is culled; the impostor material now sets `shadowSide = DoubleSide`. Rounds 3 and 4 therefore
measured the forest without tree shadows; the final row has them (against round 4: about +1.5 ms
at the overview and close, +0.4 at mid).

Where the forest cost is (one-page attribution, GPU median, round 3 build): almost all of it is the
level-0 / level-1 crowns' fill (alpha-to-coverage cards over the opaque hull, full PBR per fragment,
self-shadowed); bushes, ferns and impostors are each within the ±1 ms noise of that method. The
forest views have 2x the 4.x main-pass triangles (1.19 M against 0.62 M at forest-mid) but a third of
its shadow triangles and a fifth of its draw calls.

### Same-session A/B at 2560x1440 (paused war)

Rail: `TRAINS_AB=4 VIEWS=overview,rail-close perf-paused.mjs 7 1800 600`, slot 20:37-21:02 UTC, build
of 20:44 (1.75x scale, three-car consist, culling, track shadows off; before the paused-shake fix,
so both modes carry the camera jitter). Forts: `FORTS_AB=4 VIEWS=overview,fort-close perf-paused.mjs
7 900 600`, slot 22:06-22:17 UTC, build of 21:18 (with the paused-shake fix), three runs started:
the first found the preview server not yet listening and did not run, so two runs.

| A/B | View | Delta GPU | Delta `renderer.frame` | Delta `gl.render` | Delta calls | Gate |
|---|---|---|---|---|---|---|
| trains + track | overview | +0.02 | +0.10 (pairs -0.22 / +0.20 / +0.48 / -0.07) | +0.07 | -2 | GPU met; CPU within the pair spread, not clearly met |
| trains + track | rail-close | -0.06 | -0.30 | -0.19 | +6 | met |
| trains + track, build 03:01 (shake fix, crossings, smoothed profile) | overview | +0.07 | +0.09 | +0.03 | -2 | GPU noise level; CPU +0.09 again: a small real cost (the cars re-posed and re-uploaded every frame) |
| trains + track, build 03:01 | rail-close | -0.01 | +0.08 | +0.06 | +6 | met |
| trains + track, build 04:04 (still frames keep last instances) | overview | -0.02 | +0.32 (`units.sync` +0.10 in the same pairs: system noise, the units are not toggled) | +0.14 | -2 | GPU met; CPU not shown to meet "no increase" in three runs (+0.10, +0.09, +0.32) |
| trains + track, build 04:04 | rail-close | +0.02 | +0.00 | +0.05 | +6 | met |
| trains + track, build 05:10 (crossings on their own lines, rounded corners) | overview | +0.10 (median -0.02, p95 +0.64) | +0.02 | +0.03 | -2 | met within the spread (median) |
| trains + track, build 05:10 | rail-close | -0.02 | +0.14 | +0.13 | +6 | met |
| structures, run 1 | overview | -0.05 | -0.21 | -0.21 | -52 | met |
| structures, run 1 | fort-close | -0.14 | -0.45 | -0.35 | -36 | met |
| structures, run 2 | overview | -0.34 | -0.29 | -0.27 | -52 | met |
| structures, run 2 | fort-close | -0.58 | -0.49 | -0.41 | -36 | met |

The structures now draw fewer calls than the 4.x parts (every kind on one layer per level instead
of body / roof / skirt / whole batches, and out-of-view structures culled).

### Status (stage 2)

Payload: 11.05 MB (trains 2.15, structures 8.90: forts 1.19, econ 1.93, works 3.65, posts 0.95 MB plus JSON),
against the 12 MB cap.

### Media (`docs/media/visual-baseline/structures/stage2/`)

2560x1440 captures scaled to 1600 wide, build of 21:18, seed 7, war paused, lineups on open ground
(the most open, flattest spot away from towns, forests and water): `lineup-<kind>` (site 10 / 50 /
90 %, complete, damaged, badly damaged, ruin in a row) for every kind, close stills
`<kind>-site50 / -complete / -heavy / -ruin`, `compare-lineup-<kind>` and `compare-train-*` (4.x
left, 5.0 right), `train-side-close`, `train-other-side`, `train-mid`, `train_5s.mp4` (a train
followed from the side for 5 s, last 5 s of a 16 s page recording). `bunker_5s.mp4`: a bunker on open ground rising from footing to
complete in 150 stepped frames (formwork, walls with a fresh cut top, slab, then the earth cover).
`rail-crossing-<k>-intact / -broken / -repairing-50` (seed 7, crossings 0-2, with the water
engineer's `?bridges=destroyed` / `?bridges=repair`): intact and broken read as intended; in the
repair stills no track shows over the span. A test driving this railField through the water
side's own `RailCrossingSync` with repair 0.5 keeps the first half of every span (kept pattern
11111111111 0000000000 along each), so the page did not send `repairing`: open with the water
engineer. The soot of the damage states
in these stills predates the softer soot and the roughness floor (build after 23:43).

## Trains and fortifications, stage 3 (earth works, minefield, atlas split, rail approaches)

| Item | Stage 2 | Stage 3 |
|---|---|---|
| Strongpoint, fortress | concrete boxes | earth-and-concrete works (`make_strong.py`): blockhouse 3.8 m / two casemates under a smooth turf cover with a cosine fall to the field, only the front face bare, deep splayed embrasures, steel cupolas with sandbag collars, entrance trench with steps, wire belt on pickets, connecting trench, camouflage net over the fortress's rear block; the cover's last 0.2 m dissolves into the ground along a noisy line (`fortMaterial.ts`) |
| Construction stages | dark: the earth cover baked the walls black (AO) | dressing baked apart from the structure (`split_dress` in `make_forts.build`): fresh grey concrete, pale ply formwork, light loam spoil |
| Damage on earth works | soot only (spall on turf read as camouflage spots) | authored damage parts 3 (craters: dark floor, loam rim; from damaged) and 4 (more craters, chipped concrete slabs through the cover; heavy); the shader tears the turf open to brown earth in patches; spall only on pale non-turf surfaces |
| Minefield | stakes, two strands, dark patches | 1.35 m stakes, three strands, pale cloth strips, signs on all four sides, red row flags, five staggered rows of dug earth as smooth light-loam ribbons with low humps |
| Atlases | works (7 kinds in one map) | strong (strongpoint, fortress), works (AT emplacement, minefield), zones (zones 1, 2), zone3: four maps |
| GLB attributes | the train kit's axle data (`_ax`, `_ay`, `_rad`) in every structure | dropped (`rigFortGeometry`, old assets stripped at load): -21 % GLB |
| Rail plan | Chaikin corners: S-wiggles where the sim's arcs meet | Gaussian smoothing (each point moved at most 3 m), each span laid on its chord with a 40 m smoothstep blend (`lineShape.ts`) |
| Rail profile | deck at the banks' height at the abutments; hump before some decks | deck at least as high as the banks within 15 m; the bed held up by every bank sample until passed, then eased down (monotone); ballast thins to the sleepers' foot over 4 m into the abutment |
| Raised bed | shoulders straight down to the ground (grey wall) | ballast shoulder, then an earth slope at 1 : 1.5 to a toe sunk 8 cm under the terrain, earth giving way to grass |
| Crossing state | prefix (repair from the first abutment) | optional gap `{from, to}` on `setCrossingState`: one fallen span of several (the water side passes it) |

Payload: 11.86 MB (trains 2.15; structures: forts 1.30, econ 1.74, strong 1.53, works 1.31, zones 1.27,
zone3 1.23, posts 1.31 MB), against the 12 MB cap.

A/Bs (new minus old, x4, 2560x1440, seed 7, `perf-paused.mjs 7 1800 600`, GPU mean / GPU median, ms):

| A/B, build | View | Delta GPU | Delta GPU median | Delta `renderer.frame` | Delta calls |
|---|---|---|---|---|---|
| forts, final (15:55) | overview | -0.02 | -0.05 | -0.20 | -65 |
| forts, final | fort-close | +0.02 | -0.04 | -0.13 | -46 |
| forts, final | fort-damaged (new view: densest cluster, hp 50 / 20 % alternately) | +0.09 | +0.08 | -0.24 | -48 |
| trains, final with the embankment (16:15) | overview | -0.04 | +0.10 | +0.23 | -2 |
| trains, final | rail-close | +0.13 | +0.08 | +0.08 | +6 |
| forts, run14 (11:21) | overview / fort-close | -0.17 / -0.01 | -0.11 / +0.00 | -0.39 / -0.06 | -65 / -46 |
| trains, run14 | overview / rail-close | +0.10 / +0.07 | +0.06 / -0.06 | +0.06 / -0.07 | -2 / +6 |

WebGL warnings ("bufferSubData: srcOffset + length too large"): bisected by URL flags (11 page loads,
seed 7, camera sweep): all new 162, all old/off 0, `buildings=old` 0, every other single flag
158-257 (257 = the browser's cap). Owner: the buildings art; routed to the buildings engineer.

Media (`docs/media/visual-baseline/structures/stage3/`, HUD hidden in every still and clip):
`lineup-<kind>` and `<kind>-site10/50/90 / -complete / -damaged / -heavy / -ruin` for every kind
(the pillbox, bunker and economy stills from the build of 13:02, before the turf-only spall gate;
strongpoint, fortress, works, zones, posts and trains from the build of 14:21),
`*-first-bake` (the first stage-3 bake of the strongpoint, fortress and minefield, for comparison),
`rail-crossing-<k>-intact / -broken / -repairing` (gap 0.5..1 from the water side),
`rail-embankment-water-camera-intact / -broken` (the water engineer's bridge-rail camera),
`train_5s.mp4`, `bunker_5s.mp4`.

## Trains and fortifications, stage 4 (embankment ends, winter)

| Item | Stage 3 | Stage 4 |
|---|---|---|
| Earth bank under a raised bed | part of the bed: two flat quads per side, a pale wedge at each span end, a toe dissolved by cutting triangles | its own kind (`trackBank.ts`): four smooth-shaded columns per side whose height above the ground falls as (1 - t)^1.6 to a toe 8 cm under the terrain (or the water surface), following the ground; drawn in to the ballast foot over the last 14 m before a span; the end face is flat earth behind the abutment |
| Bank colour | meadow grass, toe cut by noise | trodden earth in the top third, grass below, a smooth blend by position on the slope into the ground's colour at the toe (`aGround`, `RailField.setGroundColorAt`; TODO: the ground's `groundColorAt`, until then the summer meadow), lit more and more as level ground toward the toe |
| Winter, track | none | per-vertex snow (`aSnow`) from the ground's cover (`renderer.ts`: `railField.setSnowAt(terrainView.snowAt)`; SNOW.open without it): bank, ballast top (stone tops showing), sleeper tops; rails dark with clean heads |
| Winter, structures | none | one global cover (SNOW.open, from the page's season) on up faces of every structure: earth covers, roofs, sandbag tops, dug strips; vertical faces and embrasures stay dark |
| Season | | `groundSeason(location.search)` (the vegetation's `?season=`), no new flag |

A/B (AMENDMENT 8/8b ruler: uncapped Chromium 1243, one hold 10:38-10:43 UTC, GPU busy 6 % at start and 5 % at end,
free RAM 6.88 GB, seed 7 after ff 900 s, 2560x1440, segments A B A B A B A B A of 240 frames (A = 4.x, B = 5.0),
each B against the mean of its neighbouring A segments; a difference is real only if its sign holds in every pair and
the mean exceeds the SD of the pair differences; ms):

| View | Measure | B - mean(A neighbours), per pair | Mean | SD | Verdict |
|---|---|---|---|---|---|
| forts overview | GPU mean | -0.56 / -0.06 / -0.09 / +0.48 | -0.06 | 0.43 | not measurable |
| forts overview | GPU median | -0.29 / +0.01 / -0.11 / +0.39 | +0.00 | 0.29 | not measurable |
| forts overview | rAF interval | -0.40 / -0.40 / -0.37 / -0.05 | -0.30 | 0.17 | REAL saving |
| forts overview | CPU frame | -0.53 / -0.36 / -0.21 / -0.07 | -0.29 | 0.20 | REAL saving |
| fort-close | GPU mean | +0.57 / +0.25 / +0.47 / -0.31 | +0.24 | 0.39 | not measurable |
| fort-close | GPU median | +0.73 / -0.10 / +0.21 / -0.23 | +0.15 | 0.43 | not measurable |
| fort-close | rAF interval | +1.29 / -0.18 / +0.15 / +0.06 | +0.33 | 0.65 | not measurable |
| fort-close | CPU frame | +1.21 / -0.02 / +0.14 / +0.05 | +0.34 | 0.58 | not measurable |
| rail-close | GPU mean | -0.21 / -0.39 / +0.12 / +0.17 | -0.08 | 0.27 | not measurable |
| rail-close | GPU median | -0.07 / +0.01 / +0.08 / +0.00 | +0.00 | 0.06 | not measurable |
| rail-close | rAF interval | -0.32 / -0.07 / -0.22 / +0.03 | -0.15 | 0.16 | not measurable |
| rail-close | CPU frame | -0.21 / -1.17 / -1.40 / -1.19 | -0.99 | 0.53 | REAL saving |

No real regression in any measure (gate met). Real savings: forts overview rAF interval and CPU frame, rail-close CPU frame.

The capped stage-4 numbers before this ruler (forts overview +0.45, trains rail-close +0.45) are superseded.

Media (`docs/media/visual-baseline/structures/stage4/`): `pair-*` (left before, right after): the water engineer's
rail-bridge camera and rail crossings 0 and 1, summer and winter, intact and broken; winter forts lineups;
`seed9-sloping-*` (seed 9, crossing 3, banks on a cross-slope, summer and winter); `winter-*-overview-check`.

## Water, stage 2 (5.0 Phase 5: banks, rebaked bridges with damage, screen-space water)

Lead's stage-2 brief: banks tied to the bank slope, reeds and stones, rebaked bridges (camber,
approaches, wing walls, cutwaters, parapets) with damaged / destroyed / repair states from the
sim's bridge record (`src/sim/bridgeSites.ts`, `bridgeDamage.ts`), refraction, soft depth edges
and reflections from the post chain's scene, the quality tier at run time, rail bridges carrying
railField's bed. Same switches as stage 1 (`?water=old`, `WATER=old`, `WATER_AB=N`); new:
`?bridges=damaged|destroyed|mixed` (debug override of the sim's bridge states, for media).

### By construction

| Item | Stage 1 | Stage 2 |
|---|---|---|
| River sheet | 4 ripple taps + 1 foam (+1 pier) | the same plus, from 2.5 px/m on the high and medium tiers: one blit of the opaque scene's colour and depth (resolving the MSAA target; `screenCopy.ts`, from the water mesh's onBeforeRender, no extra scene render), 3 depth + 1 colour taps (refraction, per-colour absorption, soft edge from the real water thickness); a 5-tap screen-space reflection march (`full`) is built but off on every tier for now (about 0.2 ms at river-close); 2 foam taps (drifting blobs), debris foam (up to 8 spots) |
| Ground shore term | band from height above water and the plan's bank cells | per vertex `aShore` (level, signed distance to the sub-cell waterline, band width from the bank slope; 12 B): band up to a height above the water (0.3-2.6 m by slope), at most 4 m from the waterline; the plan's bank mud / gravel and the slope rock within 6-12 m of the water switched off when the term is on |
| Reeds and stones | - | instanced per 512 m tile, shown from 3 px/m (medium: half the reeds; low: none), no shadows: about 100 / 20 triangles per clump / stone |
| Bridges | 13 module types | 22 (9 damaged / destroyed / debris); per bridge one mesh merged from its modules (one draw call per pass, culled with the bridge), rebuilt alone when its look changes (state, `wear` past the light-damage mark, repair in 1/16 steps) or railField's crossing list changes |
| Approaches | - | render heights ramped to the deck road over 14 m (+5 m shoulders) at each road-bridge end (`approach.ts`) |
| Renderer hunk | - | one line: `terrainView.water.update(..., ppm, this.quality.level, w, this.railField)` |


## Water, stage 3 (5.0 Phase 5: rail through girder, rail crossing state, strand)

Lead's stage-3 brief: rebake the rail span as a through plate girder with damaged / destroyed /
repair modules, wire railField's crossing state from the bridge-state poll, give gentle and far
banks a visible strand with bars at bends, re-shoot the media. Same switches as stage 2.

### By construction

| Item | Stage 2 | Stage 3 |
|---|---|---|
| Rail span | deck girder under railField's bed | through plate girder (girders 2.45 m off the track centre, 1.3 m above and 1.4 m below the deck, floor beams every 2.5 m, knee braces), damaged (holed web, buckled flange) and destroyed modules; deck top seated at `y + TRACK_SPEC.sleeperBottomY`. Same module count per bridge, still one merged mesh |
| Rail crossing state | girders only | `railCrossingState.ts`: each of `railCrossings()` matched to its bridge plan (15 m), `setCrossingState(i, 'intact' / 'broken' / 'repairing', repair/255)` called only on a change (railField keeps each index's state across its rebuilds, so a crossing that turns intact is sent intact); broken and repairing carry the fallen span's range (`railGapRange`, fractions of the crossing) and the plain repair value, so railField keeps the track on both intact spans and relays it across the gap with the timber span; under `?bridges=` rail plans added from railField get the override's look too |
| Strand | band 0.3-2.6 m above the water | on gentle banks a wider sand / pebble band whose height and pebble size vary along the river (2 extra value-noise taps per ground fragment inside the band); steep banks unchanged |
| Point bars | - | render heights raised to just below the water on the inside of bends (`pointBars.ts`, at build: about 24 ms on the medium map, 69 ms on the large) |

### Same-session A/B at 2560x1440 (paused war, two x6 runs, new - old)

| View | Run 1 (03:10) GPU / frame | Run 2 (04:16) GPU / frame | Mean GPU (spread) | Mean frame (spread) | Gate |
|---|---|---|---|---|---|
| overview | -0.09 / -0.04 | +0.03 / -0.22 | -0.03 (-0.09..+0.03) | -0.13 (-0.22..-0.04) | no measurable increase: met |
| river-mid | 0.00 / +0.13 | -0.16 / +0.21 | -0.08 (-0.16..0.00) | +0.17 (+0.13..+0.21) | GPU <= +0.3, frame <= +0.2: met (run 2 frame at the edge) |
| river-close | -0.03 / +0.27 | +0.14 / +0.17 | +0.06 (-0.03..+0.14) | +0.22 (+0.17..+0.27) | GPU <= +0.6 met; frame <= +0.2 slightly over |

Run 2's overview GPU median was -0.02 ms (p95 +0.27). Calls: +1 overview, +7 river-mid, +3
river-close (bridge meshes and the reed / stone tiles). Media: docs/media/visual-baseline/water/stage3/.

## Water, stage 4 (5.0 Phase 5: bridges at close zoom)

Lead's stage-4 brief: wrecks that read as the same bridge, girder and abutment detail, repair
trestles and the engineers' yard. Asset version 3 (`assets-src/water/wreck_modules.py` new).

### By construction

| Item | Stage 3 | Stage 4 |
|---|---|---|
| Destroyed rail span | the girder span dropped and tilted whole, two stone debris heaps | `rail.span_x`: the span bent in Blender (bearing end on the pier, buckled near mid-span, twisted, torn far end in the river), its own sleepers askew and rails drooping; `debris.steel` (floor beams, a plate, sleepers); lowered 2.1 m under the timber span during repair |
| Other debris | `debris.stone` boxes for every type | by type: `debris.stone` (jittered ring stones, spandrel blocks, deck slabs with their setts), `debris.slab` (truss: concrete deck slabs with tarmac and rebar), `debris.timber` |
| Rail girders | web, flanges, stiffeners every 1.5 m | flange angles and cover plates, angle stiffeners outside and in, doubled end stiffeners, an outside walkway with handrail; `girder` material: rivet rows along the angles and up the stiffeners, rust rings and runs below them, scorch (the wreck's warp keeps them: bake patterns read the pre-warp `rest` position) |
| Piers and abutments | plain stone boxes, wing walls ending in a knife edge | coursed ashlar faces with dressed quoins and seat coping, bed stones and rocker bearings, cutwater caps; wing walls stepping down into the bank to capped terminal piers; board-marked concrete (truss) with drain stains |
| Foam | the first 8 debris spots of the map | the 8 debris spots nearest the camera (re-picked every 25 m of camera travel); two spots along the collapsed rail span's far half where it enters the river |
| Rail abutment fill | - | a grassed quarter cone of embankment fill at each back corner (1:1.5, burying the wing walls, which fall with it) |
| Repair | timber span over the gap | plus `repair.yard` behind the near abutment while repairing: timber stacks on cribbing, piles, sheerlegs |
| Bake | 2048 atlas, 20.4 px/m | 2560 x 2176 atlas, 19.3 px/m (rail spans and piers weighted 2x, abutments 2.5x: 27-31 px/m) |
| Payload | 1.84 MB (GLB 0.41) | 2.57 MB (GLB 0.74): +0.73 MB |

### Same-session A/B at 2560x1440 (paused war, x6, new - old)

| View | GPU mean | GPU median | GPU p95 | renderer.frame | Gate |
|---|---|---|---|---|---|
| river-close (13:28, first stage-4 bake) | +0.08 | -0.17 | +0.22 | +0.10 | GPU mean <= +0.3: met |

The final bake (14:30) adds 70 triangles (rail.end fill cones) and changes only destroyed-state
modules and materials otherwise, well under the 20 % that would call for a new A/B.

Intact bridges keep one merged mesh per bridge; the wreck, debris and yard modules are drawn only
for destroyed bridges. Media: docs/media/visual-baseline/water/stage4/.

## Water, stage 5 (5.0 Phase 5: abutment fill cones, winter reeds)

Fill cones at the rail abutments: 14 x 6 rings swept from 26 degrees toward the river round to
the bank, smooth shaded, normals bent 70 % toward up as railField's embankment grass, the turf's
matched meadow values (trackMaterial.ts bankGrass) with an earth band and a stone toe at the foot
(rail.end 490 -> 618 triangles). Winter (`?season=winter`, the water's season): reed clumps of dead
straw, 0.6x blade width, leaning further, 40 % snapped over (procedural; no payload).

| river-close, 2560x1440, paused, x5 | GPU mean | median | p95 | renderer.frame |
|---|---|---|---|---|
| before (water A/B new - old, 18:59) | +0.28 | +0.18 | +0.60 | -0.10 |
| after (19:12, same slot) | +0.10 | -0.14 | +0.21 | +0.04 |
| after - before | -0.18 | | | +0.14 |

Payload 2,621,886 -> 2,600,678 bytes (-21 KB). Media: docs/media/visual-baseline/water/stage5/.

Stage 5b (run-time fill cones): the baked cone is gone from rail.end (back to 310 triangles); the
cones are built at run time (`fillCones.ts`, `fillConesView.ts`): 16 rays x 7 rings per cone, each
ray cut where it meets the terrain or the water (outer ring 3 cm into the ground, never below the
water), reach capped at 1.2 radius with a 1 m fade ring, 1:1.1 below a rounded shoulder; one draw
for all cones in railField's embankment grass, normals bent 70 % up, the outer 30 % dissolved
into the ground; winter takes the ground's snow (0.92 open-meadow fallback until terrainView passes
`snowAt`). Cones-only A/B at the first rail abutment (cone-close, x5, GPU 19-26 % busy from desktop
processes throughout): GPU -0.12 ms mean, median -0.03, p95 -0.81; calls +1. Payload 2,621,334 bytes
(+20.6 KB over the stage-5 bake, accepted).

## Vegetation, stage 2 (5.0 Phase 5: readable forests, cheaper crowns)

What changed against stage 1 (`src/render/vegetation/`, `assets-src/vegetation/`):

| Item | Stage 1 | Stage 2 |
|---|---|---|
| Crown core | one opaque lumpy hull + 7 cards (level 1) | 4 (level 1) / 6 (level 0) overlapping opaque sub-crowns (clumped outline) + 4 fringe cards at level 1 |
| Level-1 material | as level 0 (normal-map tangent frame per pixel) | `VEG_LOW`: no normal-map tap or tangent frame; one material per group and level |
| Level changes | per cell with 12 % hysteresis (a pop) | dithered cross-fade over ±12 % of each threshold, per instance in the vertex shader (cells in a band draw both levels) |
| Interior trees (no open ground within 20 m) | as edge trees | thresholds x2.2: impostor and low mesh sooner |
| Foliage light | albedo x AO | albedo x1.25, ±22 % value and a warm / cool hue per plant, sky and scattered-sun glow (0.22-0.42 of albedo, more on top), AO floor 0.35 |
| Impostor shadow quad | pushed toward the sun (shaded its own crown) | behind the crown seen from the sun, 92 % size, stricter cut-out (sun gaps on the floor) |
| Bark | painted | CC0 photo strips (Poly Haven), x1.35 |
| Pine tufts | needle rings (dots at close range) | dense core under each tuft |
| Forest floor | ferns, understory | + fallen logs and stumps; ground layer `forest_floor` (CC0, was `forest_leaves_02`), tint `#6b5a40` |
| Tiers | all on every tier | medium / low: no level 0, understory, ferns, edge shrubs, fallen wood; low: no hedges |
| Hedge points | second scan of the 2600² plan | handed over by `GroundCover.hedgePoints` (read-only export) |
| Shipped bytes | 1.54 MB | 2.23 MB (atlas 703 + 1,052 KB WebP with the photo bark, GLBs 477 KB) |

### Same-session A/B at 2560x1440 (paused war, after the camera-shake fix)

`FOREST=1 VEG_AB=N VIEWPORT=2560x1440 node scripts/perf-paused.mjs 7 900 600`, static build, fair-queue
slots. New minus old (4.x trees, scatter shrubs, ground-cover hedges), GPU / `renderer.frame` ms:

| Build | overview | mid | close | forest-mid | forest-close |
|---|---|---|---|---|---|
| stage 2 a (x6, 21:26): clumps, low material, cross-fade, interior x1.6, reveal | -0.33 / -1.26 | -0.35 / -0.61 | +0.14 / -0.66 | +1.35 / -0.70 | +3.51 / -0.30 |
| stage 2 b (x4, 23:11): + front-to-back cells, opaque mesh shadows, interior x2.2, ferns 0.42 | -0.03 / -1.32 | +0.35 / -1.06 | -0.92 / -0.63 | +2.74 / -0.02 | +3.62 / -0.30 |

Forest-close segments (b): old 8.8-9.1 ms, new 12.3-12.9 ms. The opaque mesh shadows made forest-mid
worse (every low mesh in the mid-zoom shadow box casts its whole crown) and were reverted; front-to-back
order is kept (close -0.92).
| stage 2 c (x4, 00:47): opaque mesh shadows reverted, per-plant level switch (no stipple) | - | +0.87 / -1.11 | +0.56 / -0.52 | +1.96 / -0.81 | +4.33 / -0.47 |

Run-to-run spread between these rounds is up to about 1 ms GPU (mid reads -0.35, +0.35 and +0.87 for
nearly the same content), so only the forest gap is a firm result: the forest-mid gate (+0.5) and the
forest-close gate (+0.8) are missed.

GPU attribution of build c (one page, 150-frame medians, ±1 ms; parts hidden at runtime):

| View | 4.x | new, all | no tree level 1 | no tree impostors (and their shadows) | no bushes / ferns / floor | no vegetation |
|---|---|---|---|---|---|---|
| forest-mid | 11.35 | 10.93 | 9.93 | 9.49 | within noise | 9.61 |
| forest-close | 9.09 | 10.79 | 8.83 | 9.44 | within noise | 6.35 |

The forest-close cost is the ~2,500 level-1 trees in view (about 2 ms: 230 triangles each, opaque
sub-crowns plus four alpha cards, full lighting) and the impostor layer with every tree's shadow quad
(about 1.4 ms).

## Units, stage 6 (5.0 Phase 4: persistent instance slots, staff kit)

What changed for the frame:

- Persistent slots (`units/slotRegion.ts`, `units/instanceLayer.ts`). Each InstanceLayer now
  holds a dense kept region `[0, kept)` and then the transient run of the frame. Frozen squads,
  gun crews, staff groups and parked vehicles keep their slots across frames: they are written
  once when they freeze and after that only marked as drawn. `begin()` starts the frame's
  appends after the kept region. `keep(i)` promotes an instance written this frame. `release(s)`
  frees a slot. At `end()` the region settles by swap-remove: a freed slot takes the last kept
  instance, and the gap that leaves is filled from the end of the transient run. The region
  never has holes, so there is nothing to fragment. Capacity grows to the peak of kept plus
  transient and is reused from then on. Still one draw call per layer; the stage-5 API (`add`,
  `snapshot`, `addBlock`, `copyFrom`, `persistent`, `count`, `hidden`, `shadow`) is unchanged
  for buildings, vegetation, trains and forts.
- Upload: three r169 `WebGLAttributes.updateBuffer` merges the update ranges and issues one
  `bufferSubData` per merged range; a buffer with no range is uploaded whole. `end()` sets a
  single range per attribute, `[min(lowest slot rewritten by the settle, start of the transient
  run), count)`, and sets no range and no `needsUpdate` when nothing changed. A frame whose
  instances are all kept uploads nothing. A frame with only a few moving units uploads only
  their tail.
- Wake conditions are the same frame as the change.
  - Vehicles (`units/tankFreeze.ts`): position, heading, pitch, roll, scale, turret, gun
    elevation, setup, recoil, colour (with the upgrade mask), the camera version, a clock
    rebase.
  - Groups (`unitArt.ts`): the squad / crew key, member count, level of detail, clock base, the
    asset.
  - When the war is paused the camera rig keeps easing, so a camera change counts only past
    0.2 % of the distance. The lead fixed the paused camera shake that kept the camera
    jittering every frame; the 0.2 % tolerance stays.
- Slot lifetime:
  - A kept group or vehicle not drawn in a frame (culled, hidden, under fog, aboard a train,
    dead) loses its slot at the frame's end.
  - `forget`, `forgetConvoy` and a soldier-shadow switch free it at once. Kept groups carry
    shadow-proxy copies, so a switch sends them back to fresh drawing.
  - A level-of-detail change frees the slot in the old level's layer and keeps one in the new
    level's layer.
- Bug found while measuring: the renderer calls `setSoldierShadows` every frame. Acting on every
  call woke every frozen group every frame (paused `units.sync` +2 ms). It now acts only on a
  change; a test covers it.
- Tests: `tests/slotRegion.test.ts` (allocate, free, compaction, 10,000 random keep / release /
  transient steps with drawn == live checked every step); `tests/keptGroups.test.ts` (keep,
  every wake condition in the same frame, sweep of undrawn groups, LOD change moving layers,
  forget, shadow switch); `tests/tankFreeze.test.ts` (slots kept and freed, sweep, LOD change);
  `tests/instanceBlock.test.ts` (upload range of kept instances, shadow proxy).
- Staff kit (soldier family, same mesh and VAT):
  - Officer: no rifle, pistol holster, cap with visor, binoculars or a map case, a map in hand;
    `lean` (over the map table) and `point` idle clips.
  - Radio operator: crew kit with a headset, working the set (`serve`).
  - Runner: rifle slung (`idleSlung`).
  - Nobody in the staff group holds a rifle at the ready. VAT 4.87 -> 5.93 MB.

### Same-session A/B at 2560x1440 (paused war, seed 7, 900 s)

`UNITS_AB=6 node scripts/perf-paused.mjs 7 900 600`, new minus old (4.x units), ms. The build
was made from the checkout after the paused-shake fix. `BUILDINGS` was unset, so both modes
used the checkout's default buildings. Each slot was taken under the fair queue
(`.perf.queue` + `.perf.lock.d`). A smoke check loaded the build in both modes before any run.
Each run started after up to 2 min of waiting for 20 s of GPU below 15 %.

| Run | GPU before / after | View | Δ GPU | Δ frame | Δ units.sync | Δ calls |
|---|---|---|---|---|---|---|
| 1 | 7 % / 9 % (clean) | overview / mid / close | +0.05 / +0.83 / +0.68 | +0.13 / +0.58 / +0.63 | +0.25 / +0.33 / +0.35 | -6 / -11 / -9 |
| 2 | 9 % / 83 % (another process came on) | overview / mid / close | (-0.17 / -0.15 / +0.65) | (-0.13 / +0.62 / +0.26) | +0.11 / +0.42 / +0.28 | -6 / -11 / -9 |
| 3 | 13 % / 11 % (no 20 s idle window in 2 min) | overview / mid / close | (+1.32 / +0.41 / +0.64) | (+0.65 / +0.54 / +0.11) | +0.26 / +0.40 / +0.31 | -6 / -11 / -9 |
| mean of 1-3 (spread) | | overview | | | **+0.21** (+0.11 .. +0.26) | |
| | | mid | | | **+0.38** (+0.33 .. +0.42) | |
| | | close | | | **+0.31** (+0.28 .. +0.35) | |

GPU and `renderer.frame` are given as measured only for run 1. Runs 2 and 3 are in brackets
and not used.

Gate (`units.sync` +0.1 overview, +0.3 mid and close): **not met**.

- Close is at the gate (+0.31).
- Mid is over by about 0.08 ms.
- Overview is over by about 0.1 ms.

Absolute `units.sync` in run 3 (old -> new): overview 2.69 -> 2.95, mid 3.07 -> 3.47,
close 2.64 -> 2.95.

The same A/B on the stage-6 build before the shake fix (one run, `s6b-paused-1`, camera
jittering) gave +0.40 / +0.47 / +0.23. The stage-5 figures (+0.59 / +0.68 / +0.47) were also
taken with the jitter. The persistent slots and the shake fix together account for the drop,
but they were not separated: that needs a stage-5 build re-run.

### Live war (unpaused, 8x)

`.probe/units/perf-live.mjs` is `perf-paused.mjs` with `paused = false; speed = 8`. One run,
same build:

| View | Δ GPU | Δ frame | Δ units.sync | Δ calls | old -> new units.sync |
|---|---|---|---|---|---|
| overview | -0.11 | +1.12 | +0.60 | +2.5 | 3.56 -> 4.16 |
| mid | +5.44 | +5.24 | **+3.09** | +7.8 | 5.36 -> 8.44 |
| close | +2.42 | +3.04 | +1.83 | +10.8 | 3.90 -> 5.73 |

The GPU read 63 % after the run (another process). In a live war the ABBA halves see different
moments, so these numbers are rougher than the paused ones. The CPU gap is still clear: when
squads move, every soldier is animated and written each frame (clip choice, track update, an
instance of five attributes). The 4.x path wrote one matrix per soldier. Persistent slots do
nothing for units that are moving.

### Media

`docs/media/visual-baseline/units/stage6/`:

- `staff-group`, `staff-group-detail`: the command post with the officer leaning over the map,
  the officer pointing, the radio operator and the runner.
- `lineup-roster`
- `battle-mid`
- `battle-close-live-8x`

### Same-session A/B at 2560x1440 (paused war, after the camera-shake fix)

`WATER_AB=6 VIEWPORT=2560x1440 VIEWS=overview,river-mid,river-close node scripts/perf-paused.mjs
7 900 600`, Playwright's Chromium 1243, static build, lock and fair queue held. Old / new six times
each (ABBA), 300 frames each. Absolutes are not comparable with stage 1 (the shake fix).

| Run | View | Delta GPU | Delta `renderer.frame` | Delta calls | Gate (GPU / frame) |
|---|---|---|---|---|---|
| 01:21, per-bridge merged meshes, screen path from 2.5 px/m, reflections on | overview | -0.10 | -0.22 | +1 | no increase: met |
| | river-mid | +0.07 | -0.14 | +7 | +0.3 / +0.2: met |
| | river-close | +0.87 | +0.26 | +3 | +0.6 / +0.2: missed (GPU +0.27 over, frame +0.06 over) |
| 02:02, final: reflection march off on every tier | overview | +0.28 | +0.15 | +1 | within noise (pairs -0.08 to +0.55; the overview draws nothing new: no screen path, no props; the 01:21 run gave -0.10 / -0.22) |
| | river-mid | +0.09 | +0.17 | +7 | met |
| | river-close | +0.35 | +0.18 | +3 | met |

Earlier runs, for the record: 00:10 (map-wide instanced bridge meshes, screen path from 1.6 px/m)
overview +0.05 / -0.10, river-mid +0.95 / +0.47, river-close +0.89 / +0.05; 21:51 (background GPU
16-20 %) overview -0.14 / -0.44, river-mid +0.35 / +0.17, river-close +0.74 / +0.59.


## Vegetation, stage 3 (5.0 Phase 5: forest cost, units in woods)

| Item | Stage 2 | Stage 3 |
|---|---|---|
| Level-1 broadleaf / fruit | 4 opaque sub-crowns + 4 alpha cards, 148-170 triangles | 3 larger opaque sub-crowns, no cards, 138 triangles |
| Level-1 conifers | skirts of alpha cards | 3 stacked opaque needle masses (part 3.25, blue-green), 164-174 triangles |
| Interior trees | thresholds x2.2 | x3.6: impostors throughout the close band (low mesh only above ~9 px/m) |
| Tree shadows | every standing tree's impostor quad | only trees within 1.2 x the camera's target distance (near part of the shadow box) |
| Canopy reveal | per-fragment dither over infantry, 9 m discs | whole plants lose their crown (vertex stage, no stipple) in 6 m discs over every unit and 6 m toward the camera; revealed trees cast no shadow (the clearing is sunlit); uploads only when units or the view change |
| Forest floor tint | `#6b5a40` | `#7d6a4b` |

### Same-session A/B at 2560x1440 (paused war, slot 01:34, x6)

| View | Δ GPU | Δ `renderer.frame` | Δ calls | gate |
|---|---|---|---|---|
| overview | +0.07 | -1.09 | -204 | met (noise) |
| mid | +0.86 | -0.55 | -75 | worse than stage 2 a (-0.35) |
| close | +0.25 | -0.35 | -38 | |
| forest-mid | +1.70 | -0.64 | -71 | +0.5: missed |
| forest-close | +1.86 | -0.26 | -24 | +0.8: missed (stage 2: +4.33) |

The new-mode segments carry GPU spikes: forest-close p95 16-19 ms against 10-12 ms for the 4.x
vegetation, while the one-page attribution by GPU median (same build, same views) puts the new
forest at or below the old: forest-close 8.77 against 8.96 ms, forest-mid 10.13 against 10.61 ms
(all vegetation hidden: 6.46 / 10.43). The averages therefore carry a periodic cost; the reveal map
re-upload every third frame (now skipped when nothing changed) is the first suspect.

Slot 02:42 (x6, forest views only, reveal uploads skipped when unchanged): forest-mid **+0.52**
(gate +0.5: on the line), forest-close **+1.37** (gate +0.8: missed). The skip did not remove the
spikes: new segments still reach p95 14-18 ms against 11-15 ms old, with `renderer.frame` lower in
new (-0.86 / -0.14), so the extra cost is GPU-side and intermittent, not per frame.

Slot 03:36 (final build with rocks): mid **+0.19**, close **+0.18** GPU (x3; `renderer.frame` -1.19 /
-0.24). Per-frame GPU series on one page (300 frames each, medians, ms):

| Config | forest-mid | forest-close |
|---|---|---|
| old / old repeat | 9.23 / 9.36 | 8.01 / 8.12 |
| new / new repeat | 9.49 / 9.68 | 9.36 / 9.96 |
| new, vegetation casts no shadow | 9.17 | 9.14 |
| new, reveal frozen | 9.66 | 9.07 |
| new, no billboards | 9.66 | 9.08 |

Spikes (frames over 1.3 x median) come in runs of consecutive frames and appear in old segments too
(old repeat at forest-mid: 21), so they are not a periodic vegetation pass. At forest-close the new
vegetation carries a steady **+1.0 to +1.8 ms** median that no single switch removes (shadows,
reveal and billboards each take 0.2-0.9 ms off and overlap). Rocks at the densest rock cluster, by
median: mid 9.24 against 9.14 with rocks hidden, close 6.53 against 6.33 (the noise is about 0.2 ms).

## Vegetation, stage 4 (rocks, confirming forest A/B)

Field stones replace the 4.x scatter icosahedra on the high tier: three styles (rounded boulder,
standing stone, fractured block), 320 / 80 triangles, flat-shaded fracture faces, mid grey-brown
albedo with per-stone value and hue, soil-contact AO, a fifth of each stone buried. About 45 % of
leaders carry 1-3 smaller stones (groups of 2-4); seed 7 places 9,688 stones (6,868 before groups).
None within 6 m of water or a ford. `shrubs.glb` 85 -> 225 KB (flat shading splits vertices).

`perf-paused.mjs` A/B line: two fields appended after `calls`, the existing fields unchanged:
`GPU median` and `GPU p95` (new minus old, quantiles of every GPU frame of a mode pooled over its
segments).

Confirming A/B on the shipped assets (slot 04:51, x6, 2560x1440, paused):

| View | Δ GPU mean | Δ GPU median | Δ GPU p95 | Δ `renderer.frame` | Δ calls |
|---|---|---|---|---|---|
| forest-mid | +0.76 | +0.63 | +1.09 | -0.45 | -74 |
| forest-close | +1.26 | +0.99 | +1.73 | -0.44 | -20 |

Accepted by the Lead at about +1.4 ms forest-close on the high tier (frame far inside 16.7 ms).
Media: docs/media/visual-baseline/vegetation/stage4/.

## Buildings, stage 3 (5.0 Phase 5: progressive battle damage, incremental levels)

Progressive damage between the sim-driven states: every blast on or beside a footprint and every
small-arms round that meets a wall leaves a mark in one of six slots per building (world position
and radius; chips negative; blasts never pushed out by chips), uploaded as a float texture the
module and shell shaders read by building index (soot, round shrapnel pocks, flaked plaster, a
breach with a brick rim, roof tiles gone over the rafters, blown windows). No new draw calls; the
instance attribute that held the hit angle now holds the building index. Debug flag `?bruins=0.3`
(`RUINS=0.3` in `perf-paused.mjs`) starts 30 % of the buildings ruined.

Camera moves are incremental: buildings are culled by 96 m cells first, levels are chosen for the
candidates only, and each building keeps its instances in persistent slots (units'
`InstanceLayer.keep`) until its level, fade step (eighths) or state changes; at most three
level-0 buildings change per frame (the rest the next frame).

### Same-session A/B at 2560x1440 (paused war), 05:27-05:37 under `.perf.lock.d`

`TOWN=1 VIEWS=overview,mid,close,town-mid,town-close BUILDINGS_AB=3 VIEWPORT=2560x1440 node scripts/perf-paused.mjs 7 900 600`

| View | Delta GPU | Delta `renderer.frame` | Delta `gl.render` | Delta calls | Gate |
|---|---|---|---|---|---|
| overview | -0.83 | -1.43 | -1.00 | -100 | met |
| mid | -0.08 | +0.09 | -0.10 | -41 | met |
| close | +0.03 | +0.30 | +0.16 | 0 | met (CPU at the edge) |
| town-mid | -0.04 | -0.13 | -0.18 | -40 | met |
| town-close | -0.01 | +0.19 | +0.18 | +8 | met |

Ruin-heavy town (`RUINS=0.3`, 04:03 run, same code but the final pock shape): town-mid GPU +0.10 /
CPU -0.14, town-close GPU +0.10 / CPU -0.10 (+28 calls: ruin module layers).

### Scripted pan (`.probe/buildings/pan.mjs`, town-close zoom, 2560x1440, paused)

`renderer.buildingArt.frame` per frame while the camera target moves 2 or 6 m a frame:

| Build | 2 m/frame mean / p95 / max | 6 m/frame mean / p95 / max |
|---|---|---|
| stage 2 (full rebuild per move) | 1.49 / 2.40 / 3.80 | 1.37 / 2.10 / 2.80 |
| persistent slots | 1.27 / 1.90 / 2.80 | 1.68 / 2.70 / 4.40 |
| + cell culling | 0.66 / 1.20 / 1.80 | 0.96 / 1.80 / 2.40 |
| + candidate levels, fade eighths | 0.43 / 0.80 / 1.20 | 0.68 / 1.30 / 2.30 |
| + level-0 budget (3 per frame) | 0.51 / 0.90 / 1.40 | 0.43 / 0.60 / 6.50 (one frame) |

Target was 0.5 ms worst frame: not met (mean about 0.5, p95 0.6-0.9 ms).

## Units, stage 7 (5.0 Phase 4: live-war CPU, slot fixes)

What changed (all in `src/render/units`):

- `SlotRegion.settle` bug (found by the lead):
  - Freeing the last kept slot while transient instances exist refills that slot from the end
    of the transient run. The refilled slot was not reported as dirty, so the GPU kept the freed
    instance for one frame.
  - Now reported. A test checks that every drawn slot `settle()` writes is at or above
    `dirtyFrom`, in the targeted case and over the 10,000 random steps.
- `SlotRegion.release` is O(1).
  - Kept slots to free are a Set.
  - Pending keeps are indexed by their transient index; a cancelled keep is marked free and
    skipped.
  - The promote fix-up of a swap is a map lookup, where stage 6 scanned the whole promote list.
  - Same public API and the same layout: a test checks against the stage-6 implementation
    with thousands of releases, cancels and double releases in one frame.
- Keep only on a repeated draw.
  - A group or vehicle is kept on the second of two draws with the same inputs: the squad or
    crew key, member count, level and clock base for groups; the pose, colour, camera version
    and level for vehicles.
  - Something whose inputs change every frame is no longer kept and released every frame:
    drifting soldiers, a traversing turret, any unit under a moving camera.
  - Waking still happens the same frame. Re-keeping comes one frame later.
- Clip choice skipped when unchanged (`animClips.advanceClip`).
  - `chooseClip` / `nextClip` run only when a soldier's inputs change their code (speed band,
    posture, firing), or while he plays the timed `stop`.
  - Walkers still get their rate re-derived.
  - A test runs 20,000 random frames against the stage-6 step and requires identical clocks.
- Moving squads skip the keep machinery. A squad with anyone walking cannot be kept, so it no
  longer hashes its key or does the keep bookkeeping. Kit variants are computed once per squad.

### Live war (unpaused, 8x), same-session A/B at 2560x1440

`UNITS_AB=6 node .probe/units/perf-live.mjs 7 900 600` (`perf-paused.mjs` with
`paused = false; speed = 8`), new minus old, ms, `units.sync`. Each slot started with a smoke
check of both modes.

| Run | GPU before / after | overview | mid | close |
|---|---|---|---|---|
| stage 6 (one run) | 11 % / 63 % | +0.60 | +3.09 | +1.83 |
| after the first cuts (one run) | 4 % / 48 % | +0.64 | +2.32 | +1.15 |
| 1 | 2 % / 34 % | +0.89 | +2.12 | +1.38 |
| 2 | 2 % / 3 % (clean) | +0.61 | +2.30 | +1.24 |
| 3 | 4 % / 99 % | +0.67 | +1.63 | +0.60 |
| **mean of 1-3 (spread)** | | **+0.72** (+0.61 .. +0.89) | **+2.02** (+1.63 .. +2.30) | **+1.07** (+0.60 .. +1.38) |

Gate (+0.3 / +1.0 / +0.8): **not met**. The first cuts took about 0.8 ms off mid and about
0.6 ms off close. Clean run 2, GPU / `renderer.frame`: overview +0.25 / +1.10, mid +2.96 / +3.88,
close +1.86 / +2.15.

Where the live time goes (CPU profile, unminified build, 0.1 ms sampling; 3 runs new, 1 run old,
mid, stage-6 code; ms per frame under the profiler):

- `units.sync` 5.7 new vs 4.1 old. Most of the gap is in the authored squad path,
  `drawArtSquad` 1.08 ms inclusive:
  - per-soldier step and write: `drawGroupMember` 0.73, of which `drawIn` 0.65 (`push` 0.11,
    `packAnim` 0.05)
  - `squadKey` 0.08
  - keep / release churn: `settle` 0.36 self, now removed by the O(1) release and keep-on-repeat
- `drawHardware` +0.29 (crews of firing guns, moving vehicles).
- Outside `units.sync`, in the render: first-use shader program setup (`onFirstUse`,
  `getProgramInfoLog`, about 1.8 ms per frame averaged over the 5 s window at mid) and texture
  uploads (`texSubImage2D`, 0.7 ms). These are the unit materials and textures being set up the
  first time they are seen. A warm-up pass at load (`renderer.compile` and a texture upload of
  the unit materials) would take them out of play.

### Paused war, same-session A/B at 2560x1440 (final build)

`UNITS_AB=6 node scripts/perf-paused.mjs 7 900 600`. All three runs were clean (GPU 2-3 %
before and after).

| Run | View | Δ GPU | Δ frame | Δ units.sync |
|---|---|---|---|---|
| 1 | overview / mid / close | +0.18 / +0.35 / +0.35 | +0.60 / +0.43 / -0.06 | +0.26 / +0.30 / +0.15 |
| 2 | overview / mid / close | -0.04 / +0.42 / +0.27 | +0.22 / +0.45 / +0.38 | +0.14 / +0.34 / +0.28 |
| 3 | overview / mid / close | -0.58 / +0.08 / +0.14 | +0.17 / +0.11 / +0.16 | +0.15 / +0.14 / +0.17 |
| **mean (spread)** | overview | -0.15 | +0.33 | **+0.18** (+0.14 .. +0.26) |
| | mid | +0.28 | +0.33 | **+0.26** (+0.14 .. +0.34) |
| | close | +0.25 | +0.16 | **+0.20** (+0.15 .. +0.28) |

Gate (+0.1 / +0.3 / +0.3): mid and close **met**; overview **not met**.

The parked-vehicle cut (motion state on the UnitView, an unchanged check before `drawTank`) was
not built. In the paused overview profile on this build, the per-vehicle compare (`samePose`) is
0.055 ms, and the whole `units.sync` under the profiler was below the 4.x path (2.41 vs 2.60 ms,
one run each). The cut would save at most the compare's call and lookup overhead, an estimated
0.05 ms or less.

The re-run of the stage-5 code, to separate the persistent slots from the shake fix, did not fit
in the slots (lowest priority) and was not done.

Rocks on open ground, final build (slot 06:17, x6, 2560x1440, paused): mid GPU +0.16 mean / +0.10
median / -0.11 p95, close +0.16 / -0.14 / +0.39 (`renderer.frame` -0.64 / -0.40). At the densest
rock cluster (one-page medians): mid 9.31 with rocks against 9.07 without; close 8.61 against 7.35,
so a close view centred on the worst cluster pays about 1.3 ms for ~1,250 level-0 stones that cast
shadows.

## Vegetation, stage 5 (town-tree hook)

`VegetationArt.setTownTrees(points)` / `clearTownTreesNear(x, z, r)` / `townTreesActive` /
`onTownTreesActive(cb)` (vegetation/townTrees.ts; `TerrainView.townTrees` is a no-op reporting false
with `?veg=old`). Town trees are a second small `VegField` with only the species in use (rebuilt
alone when the set changes; no full forest rebuild), sharing materials, impostor atlas, wind, reveal,
tiers and the blast ledger.

Rock level band tightened (stage 5): full mesh from 9 px/m (was 5), both levels cast so the
shadow never pops at the switch, stones under instance scale 0.7 cast at no level. Densest rock
cluster, one-page GPU medians, two runs (slot 07:24), rocks shown minus hidden: close **+0.27 /
+0.47 ms** (was +1.26), mid -0.28 / +0.20 (noise). The close view now draws no level-0 stones
(about 1,200 at level 1); the hero zoom (6) keeps ~700 at level 0. Media:
docs/media/visual-baseline/vegetation/stage5/ (cluster mid / close / hero stills, rocks-zoom.mp4).

## Buildings, stage 4 (5.0 Phase 5: battle read, chimney list, town trees)

More mark sources (render-side ledger only): rounds whose last 80 m cross a footprint, rounds
ending within 5 m of a wall, shooters within 6 m of a wall (return fire), soldiers dying within
4 m of a wall, dead vehicles as blasts; marks also wear a building toward its damaged look
(render-only: chips 0.12, blast marks up to 0.5, damaged at 2). Debris marks in the ground scar map
beside hit walls. `chimneyTops` lists level-0 and level-1 buildings nearest first (kind 1 house pot,
2 factory stack). Level-0 module plans are limited to one per frame.

Same-session A/B, 2560x1440, paused, 09:34-09:42 under `.perf.lock.d` (mean, then the GPU
median and p95 fields `perf-paused.mjs` now prints):

| View | Delta GPU mean / median / p95 | Delta `renderer.frame` | Delta calls |
|---|---|---|---|
| overview | -0.46 / -0.10 / -0.94 | -0.30 | -100 |
| mid | -0.19 / -0.16 / -0.84 | -0.76 | -40 |
| close | +0.24 / +0.02 / +0.74 | +0.00 | +1 |
| town-mid | +0.09 / -0.04 / +0.08 | -0.40 | -39 |
| town-close | +0.31 / +0.01 / +1.30 | -0.12 | +9 |
| town-mid, `RUINS=0.3` | +0.21 / +0.20 / +0.82 | -0.06 | -35 |
| town-close, `RUINS=0.3` | +0.44 / +0.14 / +1.28 | +0.20 | +29 |

Scripted pan (`.probe/buildings/pan.mjs`, town-close): 2 m/frame mean 0.43, p95 0.70, max 1.00 ms;
6 m/frame mean 0.41, p95 0.60, max 0.80 ms (target p95 <= 1.0, no frame over 2.0: met; the 6.5 ms
frame of stage 3 was a burst of new level-0 plans, now one per frame).

War running (`.probe/buildings/battlecost.mjs`, seed 7 after 600 s, 20 s at speed 1):
`buildingArt.frame` mean 0.02, p95 0.10, max 1.2 ms; 0.47 fx events per frame reach it.

## Units, stage 8 (5.0 Phase 4: live-war attribution, warm-up, corpse field)

### Attribution (live 8x, mid and close)

Script: `.probe/units/attr.mjs`.

- Unminified build. Units switched old / new at runtime in one page (ABBA, 4 x 3 s per mode).
- CPU sampling profile: the time under `UnitViews.syncAll` split by call path.
- At mid, GPU timer means for old, new, new without unit shadows, and new with the unit art
  hidden but still synced.
- 3 runs, ms per frame under the profiler (stage-7 code).

| mid, new minus old | run 1 | run 2 | run 3 | mean | share |
|---|---|---|---|---|---|
| `syncAll` | +1.73 | +0.73 | +0.97 | +1.14 | 100 % |
| `drawSquad` (`drawArtSquad` +0.57, `drawIn` +0.44 in run 1) | +0.96 | +0.53 | +0.54 | +0.68 | 59 % |
| `drawHardware` (`drawTank` +0.12, crews) | +0.30 | +0.14 | +0.16 | +0.20 | 17 % |
| art `end` (corpse / wreck fields, layer ends) | +0.09 | +0.11 | +0.15 | +0.12 | 10 % |
| `syncAll` self and `interpolateFacing` (shared code, slower in the new mode) | +0.29 | n/a | +0.10 | ~+0.13 | ~11 % |

At close the `syncAll` delta was +0.47 (mean of 3):

- `drawSquad` +0.20 (42 %)
- art `end` +0.15 (32 %), almost all of it `DeadField.update` (corpse-field rebuilds)
- `drawHardware` +0.06 (12 %)

GPU at mid:

| | run 1 | run 2 | run 3 |
|---|---|---|---|
| old | 10.29 | 9.68 | 10.03 |
| new | 10.28 | 10.55 | 10.91 |
| new, unit shadows off | 10.14 | 10.15 | 10.54 |
| new, unit art hidden | 9.32 | 9.43 | 10.04 |
| triangles new / old | 3.4 / 2.5 M | 3.5 / 2.5 M | 3.6 / 2.6 M |

- In these windows the new units cost about +0.6 ms GPU over the 4.x ones.
- The new units draw in about 1.0 ms. Their shadows (casters and proxies) are about 0.3 ms;
  the rest is about +1 M triangles and the VAT vertex work.
- First-use program links and texture uploads were CPU time in the render (0.04 to 0.47 ms per
  frame, every run), not GPU time.

### What changed

- **Warm-up** (`units/warmUp.ts`; one hunk in `renderer.ts`, next to the unit lines).
  - After the assets attach, a probe records the render target the scene is drawn into (the
    post pipeline's).
  - Then a stand-in for every unit layer (live, corpse / wreck, shadow proxy) is compiled with
    `compileAsync` into that target, a few stand-ins per frame. The depth materials are set up
    as the shadow pass sets them (side, map). Lit materials compile once with the fire-light
    pool as it is and once flipped.
  - When every program is ready, the zero-scale stand-ins are drawn for one frame with a forced
    shadow update, which uploads the textures. Then they are removed.
  - `?unitwarm=off` skips it.
  - A first version drew every layer at once: frames after attach were 2,120 ms and 4,336 ms,
    because every program linked synchronously and the fire-light flip relinked the whole scene.
- **Corpse and wreck field under a running war** (`units/deadField.ts`).
  - Past the cap each new body faded the oldest one, and each fade and each expiry rebuilt the
    whole field (up to 4,000 bodies) every 6 frames.
  - Now the faded body is rewritten in its own slot (`InstanceLayer.rewrite`, additive).
  - Bodies that have finished sinking are dropped in batches: when max(64, a quarter of the cap)
    have sunk, or 10 s after the first.
  - Test: 14,400 deaths in 60 s at cap 500 went from 581 rebuilds to fewer than 150.
- Not built:
  - Pre-allocated corpse records: deaths showed only as field rebuilds, not as allocations.
  - In-place slots for moving squads: see below.

### Warm-up check (`.probe/units/warmcheck.mjs`, 2560x1440, quality set before the assets attach)

| | first frame | art attached | frames after attach (ms) | unit programs linked later in a live overview -> mid -> close session |
|---|---|---|---|---|
| warm-up off | 19,568 ms | 25,949 ms | 537 9 6 5 5 8 5 4 5 6 6 11 | 14 (`rifleman-1/2`, `supply_truck`, `staff_post`, `mg`, colour and depth) |
| warm-up on | 19,260 ms | 25,767 ms | 16 9 13 12 18 33 12 31 12 69 16 40 | 1 (`unit-vat-rifleman-2`) |

- Time to first frame is unchanged: the warm-up starts after the attach, and the assets load
  after the first frame.
- The warm-up spreads over about a dozen frames, the worst at 69 ms.
- One variant of one program (`unit-vat-rifleman-2`) is still linked late. Which variant it is
  has not been identified.

### Live war (unpaused, 8x), same-session A/B at 2560x1440, final build

All three runs were clean (GPU 2-3 % before and after).

```
s14-live-1  [overview] GPU +0.45 | frame +1.50 | units.sync +0.89   [mid] GPU +2.79 | frame +3.28 | units.sync +2.34   [close] GPU +1.96 | frame +1.56 | units.sync +1.24
s14-live-2  [overview] GPU +0.65 | frame +0.83 | units.sync +0.52   [mid] GPU +1.02 | frame +1.99 | units.sync +1.54   [close] GPU +0.58 | frame +0.81 | units.sync +0.68
s14-live-3  [overview] GPU +1.11 | frame +1.39 | units.sync +0.76   [mid] GPU +2.57 | frame +3.39 | units.sync +2.27   [close] GPU +1.64 | frame +1.95 | units.sync +1.23
```

| `units.sync`, mean (spread) | overview | mid | close |
|---|---|---|---|
| stage 7 (3 runs) | +0.72 | +2.02 | +1.07 |
| stage 8 (3 runs) | **+0.72** (+0.52 .. +0.89) | **+2.05** (+1.54 .. +2.34) | **+1.05** (+0.68 .. +1.24) |
| gate | | +1.3 | +0.8 |

- Gate **not met**. The changes of this stage do not show above the run-to-run spread.
- With the warm-up but before the corpse fix (s11 and s13), `units.sync` at mid was +1.70, +1.88,
  +1.98 and +1.50.
- Live GPU delta at mid from these clean runs: +2.13 ms mean (+1.02 .. +2.79), `renderer.frame`
  +2.89. That is more than the attribution windows showed (+0.6). The A/B mid view comes after
  the overview A/B, minutes later in a larger battle, and in a CPU-bound frame the timer query
  also counts GPU idle time while it waits on submission.
- What would get under +1.3 at mid (not built, per the brief):
  - (b) Advance and write the moving soldiers of squads at level 2 and coarser every other
    frame. That halves the per-soldier path, about -0.3 to -0.5 ms at mid. Positions step at
    30 Hz far away.
  - (c) Draw the coarsest level as one instance per squad, or as an impostor. This removes the
    per-soldier work there, about -0.5 ms or more. It is a look change.
  - (i) In-place slots for moving squads would save what the transient path writes beyond the
    matrix (clocks, tint, variety): `packAnim` plus part of `push`, about 0.1 ms at mid in the
    profile, at the cost of a critical change to the layer and art frame loop.

## Units, stage 9 (5.0 Phase 4: half-rate distant squads, stopped after the first run)

What was built:

- Moving squads at level 2 and coarser are animated and written every other frame
  (`UnitArt.halfStep` / `rewriteMember` / `keepHalf`, `squadView.drawHalfRate`).
  - Their soldiers keep persistent slots and are rewritten in place (`SoldierArt.rewriteAt`).
  - On the skipped frame nothing is advanced, packed or uploaded for that squad.
  - Squads are staggered by id parity, so half of them work in each frame.
  - Updated the same frame: a level change, a casualty, firing starting or stopping, a clock
    rebase, first sight; a stop or a full-rate draw leaves the half path.
  - Levels 0 and 1, selected squads and paused frames keep the full path.
  - `?unithalf=off` turns it off.
- `InstanceLayer.rewrite` now uploads the rewritten span as its own range (beside the appended
  / settled range) instead of everything from the lowest rewrite to the end. An untouched frame
  uploads nothing.
- Tests: `tests/halfRate.test.ts` (the gate predicate, stagger, skipped frames write nothing,
  forced updates, leaving the half path) and the rewrite ranges in `tests/instanceBlock.test.ts`.

First clean-start run (live 8x, same build; `HALF_AB` toggles the half rate at runtime in
`.probe/units/perf-live.mjs`):

```
s15-live-1 (new - old)        [mid] units.sync +1.83   [close] +1.05   [overview] -0.00
s15-half-1 (half on - off)    [mid] units.sync -0.26   [close] +0.12   [overview] -0.00
```

The saving at mid (-0.26 ms) is under the 0.3 ms stop line, so the work stopped there, as briefed.
No three-run acceptance and no clips. The GPU read 40 % and 82 % after the two runs, so their
GPU numbers are not used.

The half path halves only the art part of a moving soldier: the clip step and the instance write,
about 0.45 ms at mid in the stage-8 attribution. The rest of a moving soldier's frame is the
shared squad motion in `drawSquad` (stepping, ground height, blobs), which the 4.x path does too.
A one-frame lag of a skipped squad is at most 0.16 m at 8x (10 m/s at 60 fps), well under a pixel
at mid. Soldiers are hidden at the overview zoom.

## Vegetation, stage 6 (winter dress, stylised crowns)

Winter (`?season=winter`): leaf cards fall, the leaf-mass hulls stay as bare twig crowns (a
tileable twig tangle painted at load, `twigTexture.ts`, projected on the hull's outer side and drawn
see-through by alpha-to-coverage; impostors baked the same way); snow by how much a surface faces up
(needle boughs, evergreen masses, stone caps, limbs; little on twigs); a drift skirt at every trunk
base (part 0.6, winter only, no shadow); ferns stay as flattened dead bracken. Summer: leaf speckle
calms as a crown shrinks on screen (mip-blended toward a coarser tap), light crown tops and shaded
undersides, and the impostor bake uses the same colour path and AO term as the meshes (the level
switch keeps its tone). New species: poplar (15 m column; hedgerow trees and town streets); oak
broader and lower, birch narrower. Payload: `trees.glb` 407 -> 518 KB, `shrubs.glb` 225 -> 228 KB,
atlas unchanged, twig texture generated (+0.11 MB in all).

Fix: the town-tree field now draws from its own geometry copies (`geometryCopies.ts`). The shared
InstanceLayer now refuses a geometry already owned by a live layer; the town field shared the
species geometries with the main field, so loading threw and the whole map fell back to the 4.x
vegetation once the buildings side passed its town trees.

Paused A/B at 2560x1440 (new minus old, GPU mean / median, ms):

| View | Summer | Stage 5 | Winter (x3) |
|---|---|---|---|
| overview | -0.02 / -0.04 (x6) | +0.07 (stage 3) | |
| mid | -0.31 / -0.51 (x3) | +0.16 / +0.10 | +0.36 / +0.33 |
| close | -0.12 / +0.03 (x3) | +0.16 / -0.14 | |
| forest-mid | +0.64 / +0.46 (x6) | +0.76 / +0.63 | +0.60 / +0.59 |
| forest-close | +1.42 / +1.20 (x3) | +1.26 / +0.99 | +1.28 / +1.22 |

A first x3 run (16:32) gave overview +1.55 and forest-mid +1.67; a one-page attribution right after
put new and old at parity (overview 9.13 / 9.07 against 9.44 / 9.17, forest-mid 9.23 / 9.18 against
9.34 / 9.30) and the x6 rerun above confirmed it. Media: docs/media/visual-baseline/vegetation/stage6/.

Stage 6 follow-ups: snow albedo held to ~0.85 sRGB (linear 0.66-0.72), evergreen cap cover about
half, biased to the top and windward side, varying per tree (0.4-1.6x). forest-close confirmed at
x6 (18:47): GPU mean +1.03, median +0.55, p95 +2.22 (stage 5: +1.26 / +0.99). The flat grey-green
patches in the forest-close frame are the ground's slope rock layer (`groundBlend.ts` rockWeight,
slopes 25-44 degrees there) and grass splats; they stay with the vegetation hidden.

## Buildings, stage 5 (5.0 Phase 5: town prop kit, volleys, war-time cost)

Authored town props (`props` kit, 14 types, +0.34 MB; 26,076 placements on seed 7, of them 8,093
picket and 6,936 rail fence sections and 7,648 low wall sections) drawn as instanced layers per
type, culled by 512 m blocks and 64 m cells, faded in eighths; large props above 3 px/m, small
ones (fences, walls, washing lines, benches, woodpiles, crates) above 5 px/m without shadows.
Picket section 38 triangles (was 158). Knocked props topple or vanish beside ruins and blasts.

War-time cost (`.probe/buildings/battlecost2.mjs`, seed 7 after 600 s, 25 s at speed 1, x3):
`buildingArt.frame` mean 0.042 / 0.040 / 0.041 ms, p95 0.10, max 2.5 / 2.3 / 2.7 ms. Before the
fix 0.119 / 0.118 / 0.098 ms mean: `props.frame` ran on 89 % of frames (0.067-0.083 ms a frame)
because a knock in a cell off screen marked it for redraw and that cell was never visited again;
now 0.001 ms a frame (13-15 calls in 25 s).

Same-session A/B, 2560x1440, paused (GPU mean / median / p95, ms), 22:31-22:44:

| Run | View | GPU | `renderer.frame` | calls |
|---|---|---|---|---|
| BUILDINGS_AB=5 | town-close | +0.28 / +0.13 / +0.65 | +0.22 | +1 |
| RUINS=0.3, x3 | town-mid | +0.28 / +0.32 / -0.11 | -0.42 | -61 |
| RUINS=0.3, x3 | town-close | +1.00 / +0.67 / +1.50 | +0.56 | +21 |
| PROPS_AB=3 | town-mid | +0.48 / +0.12 / +2.74 | +0.41 | -25 |
| PROPS_AB=3 | town-close | +0.13 / +0.01 / +0.98 | -0.33 | -8 |

The 17:35 run of the same props A/B gave town-mid -0.02 / +0.05 / -0.08 and town-close -0.01 /
+0.03 / -0.09; this run's spreads (p95 +2.74) point to contention, so the props and ruin gates
are open until re-measured.

Scripted pan 2 m/frame x3 (21:15, GPU 27 % busy at the slot start): mean 0.80 / 0.73 / 0.79,
p95 1.5 / 1.4 / 1.4, max 2.4 / 2.8 / 3.6 ms; the 17:35 run on the build before the light
fence and the prop fix gave p95 1.0, max 1.9. Target (p95 <= 1.0, max <= 2.0) not met here.

## Units, stage 10 (5.0 Phase 4: why identical code looked slower; Part 2 reverted)

Investigation (`.probe/units/inv.mjs`): live 8x, mid, units switched old / new in one page, CPU
profile, GC time, sampled allocation and squad path counts per mode.

- **Same work in both modes.** Squads drawn 209 / 208, moving 174 / 165, soldiers 1,258 / 1,249
  (unminified build). Nothing the 4.x path skips is run by the new one.
- **GC and allocation.**
  - Unminified build: GC +0.23 ms per frame; allocation +162 KB per frame under `syncAll`,
    from the new per-soldier calls (`drawArtSquad` 38 KB, `drawHalfRate` 26 KB, `push` +21 KB).
  - Minified builds, before / after the fixes below: GC +0.05 / +0.09 ms per frame; allocation
    +185 / +161 KB per frame.
  - So GC accounts for about 0.1 ms of the gap, not the gap.
- **Where the delta is** (unminified, profile ms per frame):
  - The authored squad path itself: `drawArtSquad` 1.62, of which `drawHalfRate` 0.90.
  - Guns: `drawHardware` +0.58.
  - Art `end` +0.34.
  - `soldierBlob` 0.77 vs 0.25. Same calls and arguments; in the new mode it is not inlined.
  - The other shared per-soldier functions are within ±0.07 ms of each other in the two modes
    (`stepSoldier`, `surfaceAt`, `groundNormal`, `drawSquad` self), and `placeAll` is cheaper.
  - So the stage-8 reading that "shared code runs slower" was mostly attribution noise between
    inlined functions. The gap is the new path's own per-soldier work, plus `soldierBlob`.
- **Deopt trace: not obtained.** With `--log-deopt` the V8 log held only the browser process.
- **Cache pressure: not measured.** There are no hardware counters available here. It cannot
  be ruled in or out.
- **Fixes kept** (pure speed-ups, same values):
  - Per-soldier values go through typed buffers rather than double arguments, which V8 boxes
    into heap numbers when the call is not inlined: `drawSoldierAt`, `drawGroupMemberAt`,
    `rewriteMemberAt`, `SoldierArt.pushPlaced` / `rewritePlaced`, `soldierBlobAt`.
  - Vehicles: `drawTankPosed`, with the pose filled field by field.
  - The old argument APIs stay as wrappers. A test checks that they write the same as the
    buffer path.
  - The cross-build identical-output check is not valid: the tree changed between the two
    builds (other areas), and close instance counts differed 2,477 vs 1,667 in a paused frame,
    which these changes cannot cause.
- **Part 2 (no per-soldier motion on a half-rate squad's skipped frames): built, measured,
  reverted.** It did not pay.

```
s22-live-1 (GPU 19 % before, not clean)  [mid] units.sync +2.17   [close] +1.43   [overview] -0.10
s22-live-2 (GPU 8 % / 26 %)              [mid] units.sync +2.03   [close] +1.35   [overview] +0.26
```

- Against stage 8 (+2.05 / +1.05, 3 clean runs), these are no better and close is worse.
- The third run and the clips did not happen: the slot's old-mode smoke load timed out at 420 s.
- Targets (mid +1.3, close +0.8): not met.

## Winter ground (5.0)

`?season=winter` covers the ground with snow (`src/render/ground/groundSnow*.ts`; look:
`docs/archive/VISUAL_OVERHAUL_ROADMAP.md`, "Result, winter ground"). The snow pass is compiled into the ground
program only in winter; the summer program text is byte for byte the pre-winter text (asserted in
`tests/groundSnow.test.ts`), so summer pays nothing per pixel and nothing per frame on the CPU.

### What it costs, by construction

| Part | Where | Cost |
|---|---|---|
| Snow map: `groundSnowAt` per 2.5 m texel, baked once at load (winter only) | `groundSnowMap.ts` | ~2.1 M texels on the 3.6 km map, R8 2 MB; one bilinear tap per pixel |
| Noise: one 256² RG8 tileable texture (generated at load, mipmapped) | `groundSnowMap.ts` | 4 taps per pixel instead of value-noise evaluations |
| Early part (cover, waterline, war, patches) before the near path; the near path's layer weights and blend run only where some ground shows (`sAmt < 0.985`) | `groundSnowShader.ts` `SNOW_HOOKS`, `groundShader.ts` `groundFragMain` | saves the layer work under full snow |
| Shading part (tone, swells from screen derivatives, grain close in, sun tint) after the shore term | `SNOW_FRAG` | a few ALU, 2 taps |

### Same-page A/B of the snow pass (winter page, paused war, 2560x1440)

`.probe/ground/ab.mjs`: the winter page (vegetation, water ice and everything else in winter dress),
the ground recompiled without / with the snow pass (`terrainView.setSnowPass`), ABBA x5 per view, 300
frames each, views and timing as `scripts/perf-paused.mjs` (seed 7, ff 900, high tier). Playwright
Chromium 1243 (the installed Edge was mid-update). GPU ms, snow on minus off, mean of the five run
means / median of the five run medians:

| Version | overview | mid | close | off baseline |
|---|---|---|---|---|
| 1: all cover terms per pixel, value noise | +3.13 / +2.94 | +3.01 / +2.77 | +2.10 / +2.07 | 10.2-11.1 |
| 2: cover baked to the snow map | -0.33 / +0.50 | +1.77 / +1.93 | +0.79 / +0.89 | 11.5-13.5 (busy machine) |
| 3: + noise texture, jittered map read | +1.40 / +1.10 | +1.01 / +0.72 | +0.71 / +0.80 | 11.1-11.4 |
| 4 (shipped): + near path skipped under full snow, few live values | +0.91 / +0.96 | +0.64 / +0.63 | +0.57 / +0.52 | 10.0-10.4 |

Gate: winter within +0.3 ms of summer. **Missed** by about 0.3-0.6 ms (shipped version). Attribution on
version 1 (same page, parts compiled in one at a time, x2): any added code at all cost ~+0.5 ms
(register pressure in the long ground fragment), the wind-swell normal +0.4 to +0.7, grain and sun
tint +0.1 to +0.4; versions 2-4 removed most of the per-pixel work. The whole-frame winter-vs-summer
difference also includes the vegetation's and water's winter dress (one early page-load pair:
+4.4 ms GPU at every zoom), which this table excludes.

### Summer before / after (page loads, x5)

A first series (round 1) compared against a "before" build made hours earlier from the shared tree,
so it measured other owners' work too; it is discarded. The second series (2026-12-08 03:32-04:43,
rules v2 timing holds, GPU idle 6-8 % at each hold) uses a "before" build of the current tree with only
the ground owner's files restored, against the round-1 build (summer program byte-identical; the
forest rock rule is the only summer data change). `scripts/perf-paused.mjs`, seed 7, ff 900, 300
frames, 2560x1440, alternating order. GPU avg ms, overview / mid / close:

| Round | before | after |
|---|---|---|
| 1 | 10.38 / 9.79 / 10.97 | 10.01 / 9.49 / 10.05 |
| 2 | 10.49 / 9.87 / 10.17 | 12.66 / 11.05 / 10.96 |
| 3 | 16.64 / 11.03 / 10.82 | 15.86 / 13.83 / 13.79 |
| 4 | 10.38 / 10.01 / 10.17 | 11.88 / 10.01 / 14.97 |
| 5 | 9.70 / 10.08 / 9.62 | 10.32 / 9.64 / 10.06 |
| median | 10.38 / 10.01 / 10.17 | 11.88 / 10.01 / 10.96 |
| best of 5 | 9.70 / 9.79 / 9.62 | 10.01 / 9.49 / 10.05 |

Median difference +1.50 / 0.00 / +0.79, best-of-5 difference +0.31 / -0.30 / +0.43: inconclusive.
Round 3 is contaminated on both sides and the "after" side carries more outliers (12.66, 14.97);
nothing differs in summer per pixel or per frame by construction (identical program text, asserted
in `tests/groundSnow.test.ts`; the snow field is built at load without the winter base).

### Round 2 (look rework): same-page A/B of the snow pass

`scripts/ground-ab.mjs`, as above, rules v2 timing hold. GPU ms, snow on minus off, mean / median:

| Version | overview | mid | close | off baseline |
|---|---|---|---|---|
| 2b: thaw by cause, towns and packed share baked (RG map), no swell normal | +1.50 / +1.36 | +0.95 / +0.93 | +0.37 / +0.25 | 9.3-9.5 |
| 2c (shipped): far path reads only the map and one tone tap; explicit noise levels | +1.53 / +1.58 | +1.47 / +1.44 | +1.06 / +1.00 | 9.5-10.1 |

Gate (+0.3 ms, every view): **missed** in every version. Between 2b and 2c only the far path and the
noise taps' level choice changed, yet mid and close moved by +0.5 to +0.7: within this machine's
session-to-session spread (the 2c "on" segments rise from 10.8 to 12.3 ms over the five reps, "off"
from 9.7 to 10.4). Across rounds 1-2 every part cut (per-pixel cover terms, value noise, swell
normal, far-path work) moved the total by less than the spread once the pass was down to about
+1 ms: what remains behaves like a fixed cost of compiling the pass into the long ground fragment
(registers / occupancy), not like any one feature. Proposed next step: a GPU-side attribution with
a frame profiler (per-draw shader timings, occupancy), or a separate winter ground program that
replaces the near path instead of adding to it.

### Round 3: the winter ground replaces the near path

Attribution first (version 2c, one sitting, rules v2 hold, GPU 6 % / 6 %): the same A/B at 1280x720
(0.92 Mpx) gave +0.56 / +0.21 / +0.20 against +1.00 / +1.20 / +0.74 at 2560x1440 (3.69 Mpx). A fixed +
per-pixel fit: mid and close are fragment cost (fixed part -0.12 / +0.02 ms); the overview has a
fixed part of about +0.4 ms plus 0.16 ms per Mpx.

Changes: the winter program comes in two variants (`groundSnowShader.ts` `snowHooks`): `lite` has no
textured near path at all (compiled out; ground the snow leaves showing takes the far path's
untextured colour, `groundShader.ts` `FAR_BODY`), `full` keeps it only for pixels the snow leaves
partly bare. The camera zoom picks the variant each frame (`terrainView.ts`, lite below ppm 10,
1 ppm hysteresis; the renderer's existing `cover.update(ppm)` call drives it). The snow map became
RGBA (cover, packed, baked wind tone, spare: 4 B per texel, 8.5 MB on the 3.6 km map, mipmapped), so
the shading half reads one map tap and no tone noise.

Same-page A/B, `scripts/ground-ab.mjs`, ABBA x5, 300 frames, 2560x1440, GPU ms on minus off, mean /
median; every hold GPU busy <= 7 % at start and end:

| Variant | overview | mid | close | hold |
|---|---|---|---|---|
| lite below ppm 6 | +0.08 / +0.14 | +0.12 / +0.33 | +0.57 / +0.61 | 06:22, 7 % / 6 % |
| lite below ppm 10 | +1.57 / +1.65 | -0.26 / -0.20 | -0.19 / -0.07 | 06:34, 7 % / 5 % |
| shipped: lite below ppm 10, mipmapped map | +1.69 / +1.84 | -0.28 / -0.49 | -0.12 / -0.30 | 06:54, 7 % / 5 % |

A 06:02 hold was discarded (end GPU 19 %; another owner's smoke run overlapped it). Mid and close now
cost less than summer (the near path's layer work is gone under the snow). The overview misses the
gate: +1.6 to +1.8 ms in two holds; the +0.08 of the first hold came from "off" segments running high
(11.3-12.9 ms against 9.6-10.7 in the other holds), not from a cheaper "on". At the overview both
programs take the far path everywhere, so the snow pass adds work there instead of replacing it,
and part of it does not scale with pixels (the attribution above). Mipmapping the snow map did not
change it. Open: per-draw GPU profiling at the overview.

### Round 4: the overview cost, attributed

`scripts/ground-attrib.mjs` (winter page, overview only, paused war, 2560x1440), one rules v2 hold
07:33-07:43, GPU busy 7 % at start, 5 % at end.

Stability (off / on alternating ABBA x8, 600 frames, GPU mean ms per segment):

| rep | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 |
|---|---|---|---|---|---|---|---|---|
| off | 9.57 | 9.92 | 10.18 | 10.44 | 10.85 | 10.83 | 11.31 | 10.91 |
| on | 10.98 | 11.12 | 11.89 | 12.17 | 12.79 | 12.76 | 13.15 | 12.54 |
| on - off (adjacent) | +1.41 | +1.20 | +1.71 | +1.73 | +1.94 | +1.93 | +1.84 | +1.63 |

Both modes drift upward through the hold by ~1.7 ms (off spread 1.74, on spread 2.16), so absolute
means of separate segments are not comparable; the adjacent differences are steady (mean +1.67).
The round-3 overview +0.08 came from such drift in the "off" segments.

Attribution (each an on-vs-on swap, ABBA x2, 300 frames; draw calls 258 and ground draws 95 per
frame in every mode; no material version change and no variant switch during any segment):

| Swap | Δ GPU ms |
|---|---|
| (a) snow map 2-channel RG instead of RGBA | -0.11 |
| (a') RGBA without mipmaps | -0.23 |
| (b) snow map tap removed (constant cover) | -0.22 |
| (c) zoom variant pick frozen | +0.07 |
| (d) winter program with its snow code emptied, against the summer program | -0.32 |

None explains 60 % of the +1.67 ms gap: the map's size and format, its mipmaps, the per-frame
variant pick and anything outside the ground shader (draws, render targets, recompiles) are ruled
out. The cost is the snow code itself on the overview's far path, where it adds work instead of
replacing any. No fix was made (round rule); the overview is reported as winter-only debt. Mid and
close stay as in round 3 (-0.28 / -0.12 ms).

### Round 5: the `far` program, and the uncapped ruler

Bisect (capped method, overview, compile-out defines `SNOW_DBG_*`, ABBA x2, hold 08:22, GPU 7 % /
8 %): adjacent on-minus-piece deltas relief -0.25, sun tint and grain -0.93, war and packed mixes
-1.86, thaw -0.41, early shore and war terms -0.32, dead-ground tint -0.06, all of them -0.81. The
pairs disagree in size (first-rep outliers) and do not add up; what they did show is that no single
term dominates, so the fix is structural: a third program, `far`, for the overview (camera ppm below
2, +/- 0.25 hysteresis; `nextSnowVariant`), whose early hook sets `farG` so every pixel takes the far
path, and whose shading is one RGBA map tap (cover, packed, tone) mixed over the winter-dead far
colour. The lite program's thaw patterns now fade out by mpp 0.5, so the zoom across the far/lite
threshold shows no step (`winter2/r5-zoomsheet-far-lite.jpg`, `r5-zoomstep-far-lite.jpg`).

Capped stability with `far` (overview, ABBA x8, 600 frames, hold 09:18, GPU 6 % / 6 %): adjacent
on - off -0.10, -0.08, +0.19, +0.12, -1.16, -0.05, +0.42, -0.29 (mean -0.12).

Uncapped ruler (rules amendment 8; `scripts/ground-ruler.mjs`, Chromium 153 with
`--disable-gpu-vsync --disable-frame-rate-limit`, ANGLE D3D11 on the RTX 2070 SUPER; A B A B A B A B A,
300 frames per segment; hold 10:27-10:32, GPU 6 % / 6 %, free RAM 6.9-7.2 GB). Snow on minus off,
each B against its neighbouring A segments, GPU ms:

| View | pairs | mean | A spread | verdict |
|---|---|---|---|---|
| overview | -1.31 / +0.16 / +0.31 / -0.07 | -0.23 | 3.39 | not measurable |
| mid | -0.06 / -0.19 / -0.23 / -0.29 | -0.19 | 1.32 | not measurable |
| close | -0.27 / -0.25 / -0.15 / -0.35 | -0.25 | 0.70 | not measurable |

rAF interval and CPU frame: no consistent shift in any view. Gate ("no real regression by rule 3")
passed at every view; the winter ground is closed for cost.

## Vegetation, stage 7 (winter seating in the ground's snow)

Each plant samples the ground's snow once at placement (`terrainView.snowAt` through
`VegetationArt.setSnowAt`) as a level 0..7, folded into its existing level-scale channel
(`aTree.w = scale + 8 × level`: 0 bytes added). Winter programs only: the drift skirt shrinks,
flattens and thins with the level (gone below 0.07), the lowest trunk takes a snow line 0.08-0.5 m
high, and both fade out before the impostor swap (impostors carry neither). Other seasons compile
the stage-6 source unchanged (hash test in `tests/vegStage7.test.ts`). forest-close winter A/B x5
(01:54): GPU +1.03 mean / +0.79 median / +1.92 p95 (stage 6 winter x3: +1.28 / +1.22).
Media: docs/media/visual-baseline/vegetation/stage7/.

## Vegetation, stage 8 (winter tree quality: level-1 models)

Level 1 rebuilt (mesh-only bake, atlas unchanged): spruce and fir as 5 stacked opaque bough tiers
with jagged drooping rims (172 triangles), pine as an umbrella of 4 flat masses on 3 limbs (180),
broadleaf with 5 primary branches inside the crown masses (222; birch and poplar keep their narrow
upright crowns and steep limbs). Winter twig haze fades where its hull is seen edge-on (winter-only
source). `trees.glb` 518 -> 535 KB. forest-close A/B x5 (03:24, GPU 7 % at start, 5 % at end):
winter +0.91 mean / +0.79 median / +1.52 p95; summer +0.96 / +0.68 / +2.05 (stage 7: winter
+1.03 / +0.79, summer x6 +1.03 / +0.55). Media: docs/media/visual-baseline/vegetation/stage8/.

Stage 8b (lobed level-1 broadleaf crown, pine pads, level 0/1 random streams aligned): level 1
broadleaf 270 triangles, pine 198, `trees.glb` 547 KB. forest-close A/B x5: winter +0.99 / +0.79
(03:58), summer +1.09 / +0.83 (03:58, GPU 52 % at the end of the hold) and +1.28 / +0.90 (04:15,
GPU 7 % / 6 %); stage 8: winter +0.91, summer +0.96. Summer misses the +0.1 gate.

Stage 8c (fringe lobes dropped; level 1 broadleaf back to 222 triangles, `trees.glb` 537 KB):
forest-close A/B x5, clean hold 05:23 (GPU 7 % at start, between and end): winter +0.83 mean /
+0.63 median, summer +0.96 / +0.63 (stage 8: +0.91 / +0.96). Gate met. A 05:08 hold (winter +1.15,
summer +0.75) is discarded: its end-of-hold GPU read 73 %.

Stage 8d (level-1 tone matched to level 0; level-0 switch band 20 % in summer, 12 % in winter;
spruce/fir tiers at 0.92 of the whorl reach): summer source hashes changed (tests/vegStage7).
forest-close A/B x5: summer +1.03 mean / +0.82 median (07:25, GPU 7 % / 7 % / 7 %); winter, same
hold as the stage 8c build (08:39, GPU 10 % / 8 % / 7 %): 8c +1.18 / +0.92, 8d +1.08 / +0.71.
A 07:25 winter run with the 20 % band read +1.23; the winter band was narrowed back to 12 %.
Swap at the confirmed centre tree (largest frame-to-frame change in the crown box): oak 11.0 (8c) ->
3.2-3.9 (8d), spruce 9.2 -> 5.8. Media: docs/media/visual-baseline/vegetation/stage8d/.

## Units, stage 11 (5.0 Phase 4: slim soldier record, S1; live breakdown under the ruler)

S1, kept. It saves no measurable time but cuts allocation.

- **Slim instance record.**
  - The VAT shader composes the soldier's transform from `iPlace` (x, y, z, facing angle)
    and `iVar.zw` (scale x build, scale x height).
    - Colour, depth and shadow-proxy passes alike.
    - three's `project_vertex`, `worldpos_vertex` and `defaultnormal_vertex` chunks are
      expanded with the composed matrix.
    - `vatMaterial.placeMatrix` is the CPU reference.
  - Soldier layers are matrix-less (`InstanceLayer` option `matrix: false`); the instance
    matrix is never uploaded.
- **Moving squads keep their slots at every level.**
  - Every frame (every other frame at half rate) only the place is rewritten.
  - The three clock records are rewritten only when the clip changes (`AnimTracks.ver`).
  - Tint and shape are written when the group is kept.
  - `InstanceLayer.rewriteAttr(i, a)` gives one update range per attribute per frame.
  - `?unitslim=off` restores the full re-append for the A/B.
- **Identical output.**
  - Same page, paused, live vs full: mid 2,104 and close 1,068 soldiers, identical
    instance-data hash.
  - `tests/slimRecord.test.ts`: 300 frames with marching, stopping, firing, a casualty and a
    level change give identical layer data; the shader compose matches the stage-10 matrix.
- **Allocation** (unminified profile): `soldierBlob` 42 to 9 KB per frame; `drawArtSquad`
  0.90 to 0.65 ms under the profiler.
- **Same-page A/B, slim on minus off** (2 holds):
  - mid `units.sync` -0.03 / -0.28
  - close +0.28 / +0.33

Live 8x breakdown (ruler, amendment 8):

- Setup: uncapped Chromium 153 (ANGLE D3D11, RTX 2070 SUPER), 60 s pre-roll at the overview,
  new vs old units in one page.
- 4 B segments, each against its neighbouring A segments; values below are new minus old.

| View | rAF interval | CPU frame | units.sync | GPU | triangles |
|---|---|---|---|---|---|
| mid | +6.13 REAL | +5.54 REAL | +2.45 REAL | +3.95 REAL | +1.12 M |
| close | +2.67 REAL | +2.53 REAL | +0.86 REAL | +1.82 REAL | +0.64 M |

Upload bytes (+53 KB per frame at mid, about 0.05 ms) and draw calls (+8 to +11): not
measurable.

`units.sync` split at mid (profiled, +2.19 delta):

- `drawSquad` +1.20 (`drawArtSquad` 1.01)
- art `end()` +0.67
- `syncAll` self +0.16
- `drawHardware` +0.14

About 3.1 ms of the CPU-frame regression at mid is outside `units.sync`, in the render
submission.

The mid camera sees 89 % of its soldiers at level 2 (1,192 of 1,334) and close sees all at
level 1 (1,047). So GPU placement for level 2 and coarser (S2) could reach at most about 1.0 to
1.7 ms of the mid `units.sync` delta and nothing at close. S2 is not built.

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

The owner's Ryzen 7 3800X, four sides: 24.5 ms a tick on average over 10 minutes alone (1.6 to 2x). With four wars side by side a tick costs 28 to 30 ms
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

- The look in a second worker, orders 5 to 6 ticks later: acceptable if battle comparisons show no harm. First in one thread. Not begun.
- Checks only where needed (movement): the same war by hash on an older tree; about 5 % of CPU there in a scene of 1,256 units, on top of the one
  shape. Not measured on the present tree, not installed. Below about 3 % it is dropped.
- `settleUpTo` (flow fields): 51 times out of optimised code in a scene of 40 s, but about 4 of 3,797 in a war of 300 s. 1.0 to 1.3 ms a tick by itself.
  No fix was tried.
