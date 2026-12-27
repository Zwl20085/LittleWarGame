# Can 3x hold? Command in a second worker (A), unit columns (B)
26 Dec 2026. Nothing changed in live. Copy of the tree of about 09:35; seed 7, four sides, medium, open information.
State 1: second 360, 1,269 units. State 2: second 1,445, 1,530 units. Container under load, so read ratios, not absolute ms.
"Owner's ms" = container ms x 0.74 (22 / 29.7). The 22 is itself computed (24.5 measured, less the works fix), not measured.

## A. The look in a second worker: feasible
- **Reads:** 12 unit fields (id, owner, def, pos, hp, heading, ammo, primary, routing, moving, mounted, fixed), plus works, objectives, groups, sectors, defence, directive, econ. Few units also: truckDest, act6, order6.
  Also terrain, nav regions and the spatial grid. No random numbers were drawn.
- **Snapshot:** unit block 24 columns, 238 KB (287 KB in state 2). Packing from objects 0.9 ms (1.9). Transfer 0.05-0.07 ms. The other parts as objects 0.9 ms (1.8).
  Everything as objects: 6.5-8 ms. So flat and transferred. SharedArrayBuffer is not needed.
- **Comes back:** 5-7 KB a side: `written`, `out`, and homeThreat / finishTarget. The plan memory (55-84 KB) lives in the second worker; a copy is needed for saves and its readers (UI, raids, riders, fires).
- **Stays in the tick:** lookSectors, thinkGroups, player orders, directive, orderForce with its book (told, regIds, back), stepGroups, works.
- **Time:** one look took 31-64 ms (state 1). At 3x a tick is 16.7 ms and today's order comes 2 ticks after the look: too soon. N must be about 5-6 ticks (0.25-0.3 s of war).
  This changes every war once (same seed stays equal on all machines), so it needs a battle comparison. The lab must run the same snapshot path, in one thread.
- **Gain:** about 3.3 ms in the mean, and the 31-64 ms peak of a look leaves the sim thread.
- **Work:** forceInput takes a reduced world instead of World; terrain and nav regions are held twice (terrain 18 MB) and bridge/works changes are sent. Saves wait for the open look. Medium risk.
- **Not tested:** the look was not run end to end in a worker. Under fog, visibleTo and lastSeen are read as well (the study ran open).
- **New routes: no.** They read all paths and deck loads, write them for the next unit, and draw rngAi. 0.05 ms median, 0.17-0.19 mean, but one call of 17-21 ms: the field build is what to look at.

## B. Unit columns
Plain step + column rule + grid, ms a tick, cold cache (hot in brackets):

| | Objects | Typed arrays, JS | WASM |
|---|---|---|---|
| State 1 | 3.10 (1.86) | 0.47 (0.26) | 0.37 (0.22) |
| State 2 | 5.08 (4.62) | 0.58 (0.32) | 0.47 (0.27) |

- Same positions after 40 ticks: arrays and WASM exactly. Objects and arrays exactly in state 1; in state 2 four units differ by 1.0-2.1 m, cause not found.
- **WASM: no.** 0.1 ms better than typed arrays, and the shell's CSP blocks it (needs `wasm-unsafe-eval` and a new shell install).
- **The larger part is elsewhere.** The game's own updateMovement costs 7-10 ms in state 1 where the plain object step costs 1.7-2.7.
  State 2: walkers 9.9 against 3.9, standing units 2.0 against 0.6. The rest is checks asked of every unit every tick (fuel, mount, arbiter, deck mouth, lane, goal) and work the kernel leaves out.
  Asking them only where they can apply needs no columns.
- **Picture message:** 3.2 ms to make + 0.4 to send (5.8 + 1.1 in state 2), once per `advance`, on the sim thread and NOT in the tick figure. Copying 34 columns takes 0.15 ms.
- **Size:** 188 sim files and 75 render/UI files read these fields. With accessors on Unit the readers can stay; position writes are at about 31 places, other hot fields at about 290. High risk: slots on spawn and death, saves, the mirror world.

## C. Owner's case, 1,200 units, ms a tick (target 14)
| | Mean | Basis |
|---|---|---|
| Today | 22 | computed from a measured 24.5 |
| After A | 18.7 | profile share, measured send costs, estimated copy cost |
| After B, kernel only | 20.1-20.8 | measured gain, scaled |
| After "checks only where needed" alone (no columns) | 19.4-20 | ESTIMATE: half of the gap goes |
| After A + B, kernel only | 16.8-17.5 | sum |
| After A + checks | 16.1-16.7 | sum, partly estimated |
| After A + checks + B | 14.2-15.5 | sum, partly estimated |

**14 is not assured even with all of it.** Next in size: units' think (13 %, about 2.9 ms), orders (6 %), GC (6 %).

## Recommendation
1. **A**, first with the same thread and snapshot at N = 5-6 (proves equality and shows the effect on the war), then the worker.
2. **Checks only where needed**, on today's objects, after a43 is done in movement.ts. Same war by hash.
3. Measure on the owner's machine. Then the picture message and the units' think.
4. **B** only if still short, as typed arrays in JS behind accessors. No WASM, no SharedArrayBuffer.

SharedArrayBuffer (Chromium test with the shell's CSP; not the packaged shell itself): absent today; appears with COOP + COEP. In the shell that is a change under `electron/` and a new install. A worker inside the sim worker starts in all variants.
Probes: `/tmp/claude-0/s/975616958453/scratchpad/routwork2/keep/feas/`.

## Later the same day: step 2 prototyped, my estimate above was wrong
The gap between the game's step and the plain step was mostly not the checks. Units had up to ten object shapes (21 optional fields added later, in different orders), so the engine kept throwing `moveStep` out of its optimised form (26 times in 35 s).
Patch 1 (one shape) gives most of the gain, over the whole tick. Patch 2 (checks only where needed) adds little. Patches, tools and runs: `keep/step2/`. The figures of table C for "checks" are replaced by the owner's run of `a684-shape-checks.mjs`.
