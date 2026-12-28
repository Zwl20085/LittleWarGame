# 6.0 design: the front, combined arms, the wider battlefield

Status: decisions taken 2026-12-23 (section 8); stages A to E are built (`STAGE_E_SPEC.md` lists what of E is not), and the
command structure of battle groups has replaced the fronts (2026-12-25). Written from the owner's request list of 2026-12-23 and the
screenshot of a truck jam at a bridgehead. It builds on `COMBAT_MOVEMENT.md` (axioms) and
`SUPPLY_DESIGN.md` (Plan B); where this document adds a mechanism, it must fit those axioms.

**Command structure:** who decides what is in `ARCHITECTURE_6.md` (design, contract) and `CUTOVER_6.md` (what was removed). Both take
precedence over the planner sections below, which describe the removed structure of fronts.

## 1. The one idea

5.x battles are blobs meeting at chokepoints. 6.0 makes the **front line** the central object of the
game: a continuous line both sides man, extend, fortify, supply, break and repair. Every other request
is read against that: does it make the line real, give a tool to break it, or punish ignoring it?

Standing rule (owner): **everything is automatic by default, and the player may override anything.**
So each mechanism ships with an AI user and a player control in the same change.

## 2. The four renewals and where each request lands

| Renewal | Requests |
|---|---|
| Combat logic | infantry heavy weapons, tank facings, rocket artillery, HQ artillery group, buildings as cover, destructible bridges and buildings |
| Command system | continuous front, drawn defence lines, drawn attack arrows, selection limit bug, live battle report, traffic control |
| Battlefield | wide and fordable rivers, larger cities with 3x streets, tanks and slopes, sea |
| Economy | Plan B supply, ammunition as a produced good, rocket reloads at large towns |
| New arms | engineers with real work, reconnaissance aircraft, air force and anti-aircraft, battleships |

## 3. Command: the front becomes real

> **Replaced and removed (2026-12-25).** This chapter describes the planners of the structure of fronts: sectors that deal posts,
> `hqOps`, `sectorAxis`, the defender's ladder, the intents; most of the files and all switches (`SECTOR_AB`, `DEFENCE_AB`) it names
> are gone. The present structure is in `ARCHITECTURE_6.md`; what was kept of the old one in `CUTOVER_6.md`. The chapter stays as the record of what was measured. The wishes behind it (a manned line, drawn orders,
> pincers and counter-pincers) still hold.

### 3.1 Continuous front (first thing to build)
- The front is a polyline computed from the control map, cut into **sectors** of fixed length
  (proposed 250 m). Each sector is a long-lived task (axiom 1) with a required minimum garrison
  ("screen": 1 squad per sector) and a desired strength from the threat opposite.
- HQ fills sectors before it funds any attack. An unmanned sector is a failed contract and is
  reported up; it is never silently empty.
- Units on a sector **extend sideways automatically** to touch their neighbours, and dig in when
  static for N seconds (trench level 1 for free; higher levels need engineers and supply). Today a
  trench costs production (`WORKS.trench.costP` 8 in `src/sim/works.ts`); stage B removes the
  level-1 cost for this automatic dig-in. Engineer-built works keep their cost.
- A screen is 1 squad per 250 m = 0.4 units per 100 m, but `fronts.stretched_units_per_100m` in
  `rules.json` is 0.5 (read in `frontTiers.ts`), so a screen-only front would always be "stretched"
  and take the accuracy and morale penalty. Stage B lowers that value to 0.3 so that a screen is
  not penalised. (Done in stage B: the value is 0.3.)
- **As built (stage B, `src/sim/sectors.ts`, `sectorLine.ts`, numbers in `sectorTable.ts`, switch
  `SECTOR_AB`):** the line is read from the *holdings* (nearest held place: settlements and
  capitals, on a 32 m grid), not from the unit-driven control map: the control map has contact
  cells only where units already stand, so it cannot say where an empty line should be. The line
  therefore moves only when a place changes hands. Squads stay in their own front (no transfer);
  every front lends squads in every posture, except one under the player's binding order. The
  automatic level-1 dig-in is free (`SECTORS.autoDigCostP` 0). A river sector without a crossing
  is thinned to half a screen only while the screens are stretched. A player-drawn defence line
  within `drawnSnapM` of a sector is the line its squads stand on.
- Attack force = what is left after the screen. This is the force-budget item already planned as
  design phase 2 in `archive/AI_DESIGN.md`.
- **As built, second round (line at contact, depth, HQ axes, squad frontage):**
  - *Stand line* (`sectorContact.ts`). The holdings line is still where sectors are cut, but each
    sector's squads stand on that line shifted along its normal (`Sector.shiftM`, `stand`,
    `standMid`): forward to `followM` behind the second most forward of our free fighting units in
    its lane, never nearer the nearest known enemy than `standOffM`, at most `maxFwdM`, in bounds
    of at least `fwdStepM` (no waiting time between them; units that only march through do not count); back when the enemy is at the line
    and nobody of ours is within `backSlackM` of it: to our foremost man, once he stands. Coverage in the sim (`frontCoverage`) is
    measured on the stand lines while the switch is on.
  - *Depth.* Only the screen stands on the line. Strength above it (the threat's `desired`) is a
    **local reserve** per block of `reserveSpan` sectors (at most `reserveMaxPerBlock` squads,
    `reserveShareMax` of the force), `reserveBackM` behind the block; it goes `reserveCloseM`
    behind the most threatened sector of its block and stays `reserveHoldS` after the threat. A
    sector that is outmatched in contact (enemy opposite > `outmatchRatio` x ours, within
    `fallTriggerM`) **falls back in order** one of `fallBackStepsM` (the step that has own bays,
    else the middle one), at most every `fallEveryS`, and holds there `fallHoldS` before it may go
    forward again; it keeps its squads and its task. Neighbours bend: adjacent sectors never
    differ by more than `bendM`. The earlier "strike and rest" rule for outmatched sectors is gone.
    A sector's state is `thin` only below its *screen*; reserves are not counted on the line.
  - *HQ attacks are axis tasks* (`sectorAxis.ts`, table `AXES`, switch `SECTOR_AB.axes`). An AI
    HQ, and the player's auto-HQ, whose directive is advance / offensive and whose home is not
    threatened opens an axis (`drawnAxis.openAxisTask`, `manual: false`) with `forceShare` of
    `attackForce()` toward the enemy-held place with the lowest distance + known-enemy score: one
    axis, a second from `secondAtUnits` free units, `apartM` apart. Blocked axes are recalled
    after `blockedCancelS`; all are recalled when the HQ goes over to the defence. The rest of the
    free force holds with its front while an operation is alive (3.5, one chooser); with no operation alive the
    fronts' own planner attacks with it as before.
  - *A squad's defended frontage* (`squadFrontage.ts`, table `FRONTAGE`). A rifle squad within
    `deployWithinM` of its sector post is deployed: `teams` (3) fire teams over `frontageM`
    (100 m) across the sector's facing (`Unit.frontageM`, `frontDir`, in the snapshot). The unit
    stays one unit. What the spread means in the sim: a burst's damage and suppression fall on
    the squad by the mean over its teams (`damage.resolveBlast`), each team digs its own
    `teamBayM` bay (`sectors.digIn`; the squad digs standing deployed, a third of it per bay), and
    the sector arithmetic derives from it (`lengthM` = frontage + 2 x `coverGapM`, `coverRadiusM`
    = frontage / 2 + `coverGapM`). The renderer draws the men at the team places. **Not modelled
    per team:** rifle fire leaves from and is aimed at the squad's middle, cover, morale and
    suppression are the squad's, and a squad whose post is in a trench is drawn in its middle bay.
    Doing those honestly needs sub-units (a fire team as an entity with its own position, HP share
    and suppression), which is a change to `Unit`, the spatial index, targeting and the snapshot.
  - *Headcount per squad* is data already (`units.csv` `member_count`: rifle squad 8); the
    renderer draws that number and `formulas.firepowerScale` scales fire with the men left. It was
    not raised: see the hand-over note of the second round for what a larger squad would take.
- **Known duplicates of the strength estimate.** `strength.ts` (`unitValue`, `strengthAt`) is the
  one estimate the sectors, the reserves and the axes use. These older copies remain and can
  disagree with it; none was changed:
  - a second export of the same function in `roam.ts`;
  - private `valueOf` helpers (cost x hp / maxHp, without the fixed-HP rule) in `doctrine.ts`,
    `duelStorm.ts`, `econwar.ts`, `frontAssembly.ts`, `infiltration.ts`, `theatreq.ts`;
  - raw cost sums (no HP term) in `cityai.ts`, `command.ts` (two places), `directive.ts`,
    `doctrineai.ts`, `econai.ts`, `frontTiers.ts`, `operations.ts`, `tacticsSense.ts`,
    `tacticsFallback.ts`, `terrainai.ts`, `storm.ts`;
  - `storm.ts` `capitalDefence` counts with its own numbers.

### 3.2 Drawn orders
- **Defence line:** the player draws a line; it becomes a works order. Engineers build along it and
  troops assigned to the sector occupy it.
- **Attack arrow:** the player draws an arrow; it becomes an attack task with axis, start line and
  objective. Units on the sectors under the arrow's tail are assigned; HQ artillery supports it.
- Both are ordinary tasks in the HQ list, so the AI uses the same two objects for its own plans.

### 3.3 Selection and traffic
- **Selection limit:** orders to a large selection fail today. Fix: one group order, validated once,
  goal slots handed out by the formation code; no per-unit limit. This is a bug fix and goes first.
- **Traffic** (the screenshot: ~150 trucks jammed at one bridgehead):
  - a crossing or street has a **capacity**; the movement arbiter issues passes, others wait in a
    holding area off the road, not on the approach;
  - combat units outrank supply; trucks unload at a depot **behind** the crossing when it is contested;
  - HQ caps the number of trucks routed over one link. Stage A has its own trucks-per-crossing
    table for this; supply step 2 (stage D, Plan B link throughput) later reads the same table;
  - the player gets a traffic overlay and can close or prioritise a crossing.

### 3.4 Live battle report
- A panel openable at any time: casualties by arm and by cause, per sector and total, kills per arm,
  supply delivered and lost, a timeline of captures. The end-of-game report is the same data, final.

### 3.5 Operations: axis, pincer, counter-pincer (as built, third round of stage B)

Everything here is table-driven behind switches (`DEFENCE_AB.on`, `SECTOR_AB.axes`, `SECTOR_AB.pincer`,
`SECTOR_AB.oneChooser`, `SECTOR_AB.shoulders`, `pin`, `rings`, `exploit`, `pockets`) and lives on the HQ's task
board. Files: `defenceTable.ts` (table `DEFENCE`, records), `defence.ts`, `sectorAxis.ts` (tables `AXES`, `PINCER`),
`supplyLines.ts`, `unitIntent.ts`, `drawnAxis.ts` (the party), `neck.ts` (table `NECK`), `pocketCommand.ts` (table
`POCKET_CMD`), `frontref.ts` (`partyOf`, `unitFront`). Tests: `tests/defence60.test.ts`, `tests/ops60.test.ts`,
`tests/ops60b.test.ts`.

**Intents and ownership (`unitIntent.ts`; docs/archive/AI_DESIGN.md package P1).** A mission gives its units a `UnitIntent`
(`owner`, `missionId`, `goal`, `successM`, `stance` march / advance / assault / hold / delay / withdraw, `mayHalt`,
`holdUntil`, `facing`, `tempo`). `Unit.manual` is the player's direct order only: the HQ's axes, the arms of a pincer
and the counter-strokes set intents, and their units stay under the one reflex ladder.
(The full priority table, bands, levels and reflexes, is in `archive/AI_DESIGN.md` 1.1; `fire` 58 came with stage E.) `transfer(unit, intent | null, reason)` is the one door with the priority table `OWNER_PRIORITY` (front 0 < detach 30
< sector 40 < reserve 50 < works 55 < axis 60 < crossing 65 < counter 70 < home 80 < arrow 90 < player 100); the loser is told (`onRelease`: a sector
strikes the squad off through `leaveSector`, a reserve off its roll, an axis off its force). The planners that take
units without an intent of their own (garrisons, occupations, raids, hunts, rearguards, infiltration, the doctrine's
manoeuvre and siege parties, spearheads, tank riders, exit blocks, SECURE-REAR, the home guard) ask
`takeable(u, 'detach' | 'home')` / `claim(...)`: a detachment gets no mission's unit, the home guard gets any. `behavior.thinkUnit` calls `auditOwned`: a mission's unit
whose `opRole` or `spearhead` somebody wrote past the door is counted (`OWN_COUNT.takenWithoutTransfer`) and its
mission told; the test runs three minutes of both sides' planners and asserts 0. Every intent field has a reader
(listed in `unitIntent.ts`): `mayHalt: never` and stance `withdraw` (`withdrawing`: no halt on the way), `mayHalt:
bounds` (`byBounds` in `fireHalt.forwardOrder`), stance `delay` + `holdUntil` (`standsFast`: a rearguard does not
back out before its time), `facing` (crew guns set up for a mission; squad frontage), `tempo: fast` (`hurries` in
`fireHalt.presses`). **Engineers at work**: one book, `engineerDuty.ts` (`docs/SYSTEMS.md`).
**The player's drawn arrow** is carried out by battle groups (`groups/playerOrders.ts`), not by manual orders. **Stand points** (`standPoint.ts`) are never in
the side's own wire or minefield (`inOwnObstacle`); a drawn line of template `wire` is not manned. **Rearguard:** a
sector with two or more squads that falls back leaves the squad farthest
forward standing for `SECTORS.rearguardS`; when neighbouring sectors fall back together (trade space, a salient
taken back) every second sector's squad is the rearguard (withdrawal by alternate squads).

**One attack machine: the party (`drawnAxis.ts`, `fronts.planParty`).** The force of an axis task with
`manual: false` is a *party*: `Task.party` is a `Front` object that is not on the faction's roll (negative id, no
commander, no doctrine operation, no spearheads of its own). `frontref.unitFront(f, u)` returns the party for its
units (read by `behavior.decide`, `fireHalt`, `shelter`, `frontTiers`, `damage`); the units keep their `frontId`.
The party assembles at the tail as before; from then on `fronts.planParty` (the same `planFront` as every front)
plans it each front think: push by local ratio and the massing gate, bounded steps, armour block, crossing staging,
capture slots, shared barrage point. The operation gives WHERE and WHEN: the objective (an attack order on the
current point of `Task.axis`), `Task.hold`, `Task.press` (posture `assault`, else `cautious`: ordered operations and
pincer arms press; the HQ's own axis presses at `AXES.pressRatio` x the enemy known at its head), `Task.defensive`
(it holds where it is). The units' intents mirror the plan (goal = the unit's slot; stance advance / assault while
the party pushes, hold while it holds). A party that holds for `AXIS.heldS` reports `blocked: outmatched`. The
phase-line machine (`AXIS.phaseM`) is removed.

**One chooser of objectives (`sectorAxis.frontMayAttack`, `hqManoeuvres`; switch `SECTOR_AB.oneChooser`).** While
the HQ has an axis task of its own alive (and `AXES.holdAfterS` after), `theatre.attackNext` gives no attack order,
`fronts.thinkFronts` picks no new target and plans the front defensively (its free force holds; with no enemy at
its line it waits `SECTORS.depthBackM` behind its sectors), and the doctrine holds instead of running an operation.
Where the HQ plans operations the doctrine's own flank / pincer / infiltration are not chosen at all (frontal or
siege only). Exceptions that stay with the front machinery: a front bound for the finish capital or a finisher HQ, a
counter-strike on a capital, a recalled front and one defending the capital, a front under the player's order. When
no operation is alive the fronts attack as before (theatre order, `nextTarget`): the HQ's operations are not yet
the only offensive.

**The defender's ladder (`defence.ts`).**
1. *Detect* (known enemy only, `world.knows`): per sector lane the enemy value within `lookM` ahead / `lookBackM`
   behind and its closing speed. A lane is hot when the mass is at least `massMinSquads` squads and `massRatio` x the
   median lane or `overRatio` x what we have there, or when it closes at `closeMps`. Hot neighbours make one
   `ThreatRecord` {sectors, place, pos, strength, units, own, dir, closing, confidence, level 0-3, contact, pocket,
   shoulders, depthM, lead, feedM}; it stands from the first look at which the body is known and as long as it is, by facts
   and not by a time (`knownFoes.ts`: out of sight he is where he was last seen, until he is seen elsewhere, is dead, or that
   place is seen empty); margins, not clocks, keep it steady (`keepShare`, `levelKeep`, `contactLeaveM`). Log: `log.enemyMassing`.
2. *Thicken*: the threatened sectors get `thickenMax` more squads and their neighbours `thickenNeighbour`, from the
   free squads first, then from the block reserves of sectors no threat touches; at most `threatShareMax` of the pool.
3. *Operational reserve*: per front a share of the attack force (`opShare`; sizing by the threat, `opByThreat`, is built but off, see below):
   `opShareStanding` with no confirmed threat on or near the front, `opShare` with one, `opShareSerious` from
   level `commitLevel` on (`opMin`..`opMax`; tanks, then motorised, then foot), a task of kind `reserve`, held on a road `opBackM` behind the line; committed behind the threatened lane at
   level `commitLevel` (the weaker arm of a pincer first), for at least `commitMinS`. Log: `log.reserveCommitted`.
4. *Shoulders hold*: the sectors each side of a penetration are not pulled back with it (`shoulderFloor`) unless
   outmatched `shoulderOutmatchRatio` to one; the stand line is tapered over `refuseM` (a refused flank).
5. *Counter-attack*: when the penetration is `counterDepthM` deep, or its head has stalled `counterStallS`, or the
   attacker in the pocket is weaker than `counterWeakRatio` x the reserve: an axis task (`manual: false`) across the
   base of the pocket from a shoulder, from both shoulders when `counterBothSides` and each side has
   `counterSideMinUnits`. Abort when blocked `counterBlockedS`; rest `counterRestS`. Log: `log.counterAttack`.
6. *Trade space*: a level-3 threat for `tradeS` takes the whole run of sectors back one step of `tradeStepsM` (the
   best by bays, a river and places behind), not oftener than `tradeEveryS`; limited by `SECTORS.maxBackM`. On a
   river `demolition.demolitionVerdict` asks `threatAsksDemolition` (prepare only; never with troops of ours beyond
   the bridge, never a bridge of `noBlow`). Log: `log.frontWithdraws`.
7. *Own axes*: at level `axisHoldLevel` no new axis, at `axisReduceLevel` the youngest is recalled, at
   `axisRecallLevel` all (not before `axisMinLifeS`).
- *Pincer recognised*: two confirmed penetrations (`pincerArmDepthM`) on one line `pincerMinApartM`..`pincerMaxApartM`
  apart are one pincer (`log.enemyPincer`); the bridges on the salient's feed route go on `noBlow`; the salient
  between them is taken back to the deepest pocket's line when the gap is `neckMinM`, or the closing time is under
  `withdrawSafety` x the time to walk out, or its feed route (`supplyLines.feedRoute`) is within `feedCutM` of an
  arm's head (`log.salientWithdraws`).

**Who may attack while a threat stands.** Group 2 tuning (8 seeds a scenario): `threatLevel` (any confirmed
threat) held the fronts' own planner from `DEFENCE.frontsHoldLevel` (2) on, the finish offensive included unless
the side's army is `finishHoldRatio` (1.5) x its target's (`sectorAxis.frontMayAttack`). **Changed in the whole-war
round (2026-12-24, one war, seed 7, traced with `scripts/lab/trace`; the lab scenes have not been run again on it,
`axis-river` above all):** in the war every side carried ONE threat record of the whole opposing army (380 - 550
units) at level 2 for minutes 4 - 14, with a "pocket" of up to 19 of its 19 - 25 sectors; `pressLevel` was 2 or more in
45 of 48 looks, an operation was alive in 3, no main arm was ever active and 182 of 184 fronts waited. Now the fronts
read `pressLevel` as the operations do (`DEFENCE.frontsHoldByPress`), and a threat presses only when it is worth
`pressArmyShare` 0.1 of the side's whole army (`DefenceBoard.army`) AND either outweighs what stands round it
(`outweighRatio`) or is a dent: 2 sectors wide or 220 m deep as before, at most `pressPocketMaxShare` 0.4 of the
line, with `pressInShare` 0.08 of `ownAll` standing inside it. A home alarm stops the HQ's operations only for a
breach or a forecast of `HQ_OPS.homeAlarmShare` 0.1 of the army (`sectorAxis.homeStops`). Same war, 200 - 640 s, with
the first three rules: `pressLevel` 0 in 36 of 48 looks, a main arm active in 28, 97 of 194 fronts waiting, 11 places
changed hands. The threat RECORDS, their levels, the reserve and the counter-stroke are unchanged; the merge freeze
also holds while a reserve is out (`defenceTable.ladderAnswers`). The merging of fronts
(`theatre.mergeable`) is frozen by `pressLevel`, and the HQ's own operations read `pressLevel` too: only threats that have broken in
(a pocket) or outweigh what we can bring there by `DEFENCE.outweighRatio` (1.2; not `AXES.pressRatio`, the assault odds of an HQ axis) hold, reduce or recall them; an enemy line that
merely stands in contact does not. The operational reserve is `opShare` of the free force always
(`DEFENCE.opByThreat` is off). A pocket is also a sector that slid back without a fall-back of its own with the
enemy's lead in the ground it left. The salient of a recognised pincer is what stood between the arms when it was
first seen (`pincer.between`): a sector an arm turns into later goes back with the rest. A side that strips its
garrisons to the minimum (finisher, duel) sends no more than the minimum (`command.assignGarrisons`).

**The attacker's operations (`sectorAxis.ts`).** An `AxisOp` (parent task of kind `operation`, child axis tasks):
- `single`: the HQ's axis of the second round. **Plan-time contract** (`routeContract`): the `AXES.contractTop`
  best candidates by straight line are ranked by the real foot route; every unit class (foot, each vehicle type)
  must have a way on its own grid or is left out; the crossing on the way passes what the crossing table lets over
  in `PINCER.crossMaxS` (`supplyLines.capacityOf`), the rest is left out; march of the slowest class plus crossing
  must fit `AXES.arriveMaxS`, else the plan is refused (`axisRefused:unreachable | tooFar | noCrossing | noFeed`).
  The same contract is applied to each arm of a pincer, to every shoulder party, to the pinning party, to an
  exploitation and to the defender's counter-strokes (`counterRefused:<reason>`). The route it was made for is kept
  on the task (`Task.route`: demolition reads it). A ford is priced as the decks its fordable stretch has (one
  every `RIVER.fordLaneM`), a pontoon as a share of a deck. **A deck that is coming:** a vehicle class with no way
  over is not dropped when a pontoon can be laid on the way (`pontoon.bestPontoonSite` at the axis's river entry):
  the plan orders it (`keepContract` -> `openPontoon`), the foot go first, the vehicles wait (`Task.later`,
  `Task.deckAt`) and are added to the party when they have a path (`followUp`, every `AXES.followEveryS`; given up
  after `AXES.deckMaxS`). No HQ axis is aimed at an enemy capital or a place within `AXES.capitalClearM` of one:
  the siege machinery of the fronts (encircle, press, storm gate) counts fronts only.
- `pincer`: chosen when the attack force is `atUnits`, no axis is live, and a plan passes: junction = an enemy-held
  place `junctionMinM`..`junctionMaxM` behind the line, valued by what loses its feed route if the road is closed
  there (`supplyLines.feedLossAt`: the share of the known enemy between the entries whose route from his capital
  passes the junction, times `cutBonusM` x 2; at least half of that when it lies on the feed route of the stretch in
  front); entries = the weakest known sector within `entrySpan` sectors each side, `minApartM`
  ..`maxApartM` apart; local superiority `superiority` on both. `armShare` of the force per arm (vehicles and
  motorised first), the rest stays the line's. The arms wait for each other (`Task.hold` until both are formed, or
  `formMaxS`; `feintDelayS` staggers them). States: forming -> breaking -> closing (heads within `closingM`) ->
  closed (within `linkM`; `log.pincerClosed`) -> reducing -> done. One arm blocked `armStallS`: the operation becomes
  a single axis; both: recalled; `restS` before the next.
- **The neck (`neck.ts`), one function for both sides.** `neckOf(base, head, walls)` measures the corridor behind a
  penetration at stations `NECK.stepM` apart: how near the opposing troops stand on each wall; the neck is the
  narrowest station. *Attacker* (`sectorAxis.shoulders`, every HQ think, switch `SECTOR_AB.shoulders`): a wall nearer
  than half `NECK.minWidthM` gets a shoulder, a standing party (`Task.shoulderOf`, `defensive`) of
  `NECK.shoulderUnits` from the free force near the tail; an arm with a pressed wall and no force for its shoulder
  halts and consolidates (`Task.neckHeld`, counted `armHalted:neck`) until the wall is covered or gone: depth is
  limited by what the shoulders cost. *Defender* (`defence.counterNeck`): the counter-stroke's last point is the
  neck of the enemy's corridor between our troops when that is narrower than the pocket's base, else the base.
- **The operations budget (as built; `hqOps.ts`, table `HQ_OPS`, switch `SECTOR_AB.ops`).** One chooser
  (`sectorAxis.thinkAxes` -> `planOps`), every unit through the door (`openAxisTask` -> `transfer`).
  *How many:* by the fit attack force (free + in the HQ's operations) `maxByForce` (1 / 2 / 3 / 4 from 0 / 14 / 26 /
  44 units); `AXES.max` of them are main efforts (an axis, or the two arms of a pincer), the others holding attacks.
  *The main effort is sized to superiority:* `massRatio` (1.5) x the known enemy opposite its entry sector and at
  its head, drawn from the whole free force within `massWithinM` (nearest first), `mainShare` of the force at most;
  below `massMinRatio` there is none there (`axisRefused:noSuperiority`). The pick counts the known enemy opposite
  the entry sector, and counts nearer a sector a probe found weak, a head on the road that feeds the enemy opposite
  (`supplyLines.enemyFeedRoute`), and an entry with a ford or bridge. *Economy of force:* while a main effort lives
  (`SectorBoard.mainSector`) the quiet blocks away from its entry keep no local reserve; the screens stay.
  *Holding attack:* `holdingShare` of the force (3 - 6 foot) goes `holdingFwdM` forward of the sector with the most
  known enemy that is `holdingApartM` from every tail and holds there in contact (`Task.holding`, hold reason
  `fixing`); it is opened while the main effort still forms (the enemy sees it first: the feint) and ends after
  `holdingS` or with the main effort. *Probe:* the same party (3 units, `probeFwdM`, `probeS`) alone, only when a
  pick was refused for want of superiority, at the sector with the least known enemy; what it sights is that
  sector's `enemy` at the next pick (`SectorBoard.probes`). *The reserve takes the rest:* while the HQ runs an
  operation (the fronts may not attack: `frontMayAttack` false) every fit free unit of a front stands in its
  operational reserve (`defence.ts`); its CORE (the old `opShare`, `OpReserve.core`) answers threats and strikes,
  the rest carries no board task and is lent (`sectorTable.reserveLent`): the attack force, the sector budget
  (`fromReserve`) and the home guard draw on it. A front that may attack keeps its free force (the old share).
  *Support weapons:* a free MG, AT gun, mortar or howitzer of a holding front is the support of a manned sector
  (`sectors.support`: 2 direct-fire close behind the stand line, 1 indirect `supportDeepM` back; owner `sector`, not
  its screen). *Shoulders by pressure:* a shoulder post is `shoulderRatio` x the enemy known within
  `shoulderPressM` of its wall (3 - 8 units) and grows when the pressure does. *Relief of a pocket*
  (`sectorAxis.reliefs`): a sealed pocket of ours of `reliefPocketMin` armed units gets one axis from
  `Pocket.reliefFrom` to `gapAt`, fast, with `reliefShare` of the pocket's strength (5 - 20) from the free force,
  outside the budget and not recalled by the threat ladder; the pocket breaks out when the relief's front is within
  `POCKET_CMD.reliefJoinM` of the way out (`breakoutDue`, `joined`). The operation that reopens a cut feed
  route is built: `sectorAxis.reopens`, the consumer of `supplyState.feedThreats` (see "Reopen the route" below).
  Measured (6 seeds, on / off): `line-equal-war` attacking 38 / 38 % of unit-time against 46 / 45 %, idle 6 against
  20 %, losses 19.0 / 19.3 against 19.3 / 17.5; `line-equal-lines` (the duel) attacking 29 / 8 against 12 / 22 %,
  idle 8 against 32 %, places taken 0.25 against 1.0 a side. The budget does not raise the attacking share; it replaces
  the fronts' own pushing by fewer, massed operations and leaves nobody without a mission.
- **Why a party holds (`tasks.setHold`).** `Task.holds` lists the reasons (`neck`, `supply`, `ring`, `shoulder`,
  `fixing`, `partner`); `defensive` is derived and nobody writes it. A `blocked` task goes back to `active` through
  `tasks.unblock` only by the layer whose reason blocked it, and never by the march while supply holds the party.
  An arm of a pincer whose fellow is halted by supply holds at once (`partner`) until the fellow is fed or given up.
- **The home guard (`homeguard.ts`, `HOME.missionGuards`).** The forecast counts an enemy with a manned sector of
  ours between it and the capital at `screenedWeight` (0); a mission's unit is a guard only on the alert or a
  breach, after the free ones; at most `crewShare` of the side's MGs and AT guns stand at the capital; guards go
  back `guardReleaseS` after the alarm ended, the diggers of open works stay; a unit that is cut off or in a pocket
  is neither recalled nor counted.
- **The trace in the line (stage D review).** No new squad is dealt into a sector whose stand line and the ground
  behind it are cut off (`supplyState.cutAt`), no block reserve is kept there, and a reserve does not go to stand
  on cut ground; the answers there are the counter-stroke and the relief.
- **A party goes round what it need not fight (`bypassTable.ts`, switch `BYPASS.on`).** (1) A party's contact line
  is the contact ON ITS WAY (`frontai.partyAnchor`): the contact cells within `corridorM` (150) of the straight line
  from its body to the point it is bound for and ahead of the body, and any contact round that point itself. A body
  off to a side is not its fight: it marches past (mode `advance`; before this a party kept the `hold` of its last
  contact for ever once the contact was gone, because the planner writes the mode only in contact). (2) A party
  whose planner has held for `afterS` (20 s) with a body worth at least `bodyRatio` (0.5) of it in the way looks for
  a way round (`sectorAxis.bypasses`): a waypoint abeam of the body, `aroundM` (170) clear of its edge (the radius
  four in five of it stand within), on the shorter side, where the known enemy is worth at most `wayRatio` x the
  party and the plan-time contract passes the whole force. It leaves a SCREEN on the body (`screenShare` of the
  party, 3 - 8, a standing party that ends with its arm; `Task.screen`) and marches to the waypoint without taking
  up the contact it leaves (`marching`). Not when the body sits on the objective, not for the player's own arrow, at
  most `max` (2) times a party. Arms of an operation the player ordered do bypass (as they get shoulders).
- **The war takes ground (`hqOps.ts`).** *Carry on* (`HQ_OPS.carryOn`): a main effort does not end on its objective
  (`Task.stay`); made up from the free force and the lent reserve it goes on to the nearest enemy place beyond
  (`BOLD.exploitM` in `hqOps.ts`, within 60 deg ahead) that it outweighs by `carryRatio`, at most `carryMax` times, else it ends
  and the sectors follow. *Not head on* (`headOn`): a main effort still assembling whose entry sector the enemy is
  seen to mass on (a confirmed threat of `headOnUnits` known units) is re-aimed, with its own units, at an entry he
  is not massing on where it is `massRatio` x the known enemy; new picks avoid those sectors too. *Held at the
  contact line* (`redirect`): after `stuckS` the main effort is first made up from the reserve to `massRatio` x
  what stands there, then re-aimed in the same way, at most `redirectMax` times. *The trailer's local
  counter-attack* (`contractCounter`, OFF by default since the pace round: it took no ground, see `hqOps.ts`): the trailer of a duel (directive `contract`) with at least `contractRatio`
  (0.85) x its enemy's population present and no alarm at home keeps ONE operation, no pincer, on a place within
  `contractReachM` of its line. *What faces a mass stays* (`keepFacing`): while a confirmed mass is worth more than
  `keepRatio` x what stands round its sectors, no new operation is opened and a main effort assembling elsewhere
  is called off. A main effort still assembling is made up only for `formTopUpS` (later squads kept it at its
  tail until `AXIS.formMaxS`). Measured (command lab, 6 seeds, one frozen source, places taken a side W / E):
  line-equal-lines 0.17 / 0.67 before, 0.33 / 0.50 with all of it (37 / 39 % of unit-time attacking against
  15 / 21 %, 19 / 18 lost against 12 / 12: the trailer's counter-attack costs blood and takes about what the
  leader then does not); line-equal-war 0 / 0 before, 0.17 / 0.17 with it and 0 / 0 again with `headOn` off;
  480 s of the same war: 0.50 / 0.25 either way. An equal war still takes less than one place a side in five
  to eight minutes: the main efforts form for 90 s and go forward at the front planner's pace in contact.
  `HQ_OPS.restToReserve` stays on: off, the same scenarios took 0 / 0 and 0 / 0.17 with 13 - 17 % idle.
- **Reopen the route (`sectorAxis.reopens`, switch `HQ_OPS.reopen`).** The consumer of
  `supplyState.feedThreats`: for the worst hit on a line of communication that no party is on (a cut, or an
  interdiction with `reopenUnits` of ours behind it) ONE party of the free force goes there as an assault at speed,
  `reopenRatio` x the enemy known at the hit (`reopenMin`..`reopenMax`), from a tail `reopenTailM` nearer the
  capital. Outside the operations budget and not under the attack gate (a defending side reopens its roads too), as
  the relief of a pocket; it ends when the hit is gone, or after `AXES.blockedCancelS` blocked, and that stretch then
  rests `PINCER.restS`. `Task.reopen` marks it.
- **Operations group 3 (as built; switches `SECTOR_AB.pin`, `rings`, `exploit`, `pockets`).**
  *Pinning attack:* with a pincer, `PINCER.pinUnits` foot from the free force go `pinFwdM` forward on the face
  between the two entries and hold there in contact (a standing party of the first arm; it ends with it).
  *Rings:* an arm of a pincer does not end on the junction (`Task.stay`, it reports `reached`); when the pincer
  closes the first arm turns inward on the pocket (its axis is lengthened to the middle of the triangle tails -
  junction, as an assault: the inner ring) and the second stands at the junction as a standing party (the outer
  ring); after `PINCER.reduceMaxS` the rings stand down. *Exploitation:* an HQ axis that has taken its objective is
  followed once by the mobile units free within `AXES.exploitPickM` (at least `exploitMin`), fast, to the nearest
  enemy place within `BOLD.exploitM` ahead along the arm's direction that they outweigh, under the same contract.
  *Pincer by converging direction* (`defence.converging`): two penetrations of half the arm depth whose heads
  (tracked every `DEFENCE.headStepM`) go toward each other are a pincer before either is deep.
  *A cut-off body* (`pocketCommand.ts`; the only command reader of `supplyField.pocketsOf`): a sealed pocket (or one
  leaky for `leakyAfterS`) of
  `POCKET_CMD.minUnits` becomes one party of owner `counter` in all-round defence (`drawnAxis.standRing`: a ring
  round its centre, every unit facing outward); it breaks out as one assault through `gapAt` to `reliefFrom` after
  `waitS` when no own axis or counter-stroke is aimed near it (`waitMaxS` anyway, `starveS` without stock), goes
  back to the ring when it makes no ground for `stuckS`, and ends when the pocket is gone.
- **The pace of an arm (the round after; lab arm trace, docs/LABS.md).** Traced squad by squad, a main effort of 30
  squads spent 73 - 86 % of its squad-time moving, 3 % of its pushing time on its slot, and 9 - 15 of the 30 fired in
  any 20 s. Three causes, each with its switch:
  - *The neck read the enemy under attack as a wall* (`HQ_OPS.neckToBody`, `sectorAxis.bodyHead`). The corridor was
    measured to the party's planned line, which a pushing party lays up to 110 m beyond its contact; the enemy it
    attacked then lay inside the corridor, the arm was halted "at the neck", fell back to its holding line 35 m short
    of the enemy, was found open and pushed again: attack and halt changed every 4 - 6 s and every slot jumped 150 m.
    The corridor now ends where the foremost fifth of the body stands.
  - *A party was laid out as a front is* (`PARTY_FORM.block`, `frontslots.partyBlock`, `partyLine`): along the whole
    contact segment of the control map (30 squads over 860 m), re-dealt when the segment or the lean changed. It is
    now one block of at most 12 columns 24 m apart across its own line of attack (from where the body stood when it
    got its point, to the point); a squad keeps its column and row for as long as it is in the party.
  - *Forming waited for exact slots* (`AXIS.formBodyShare`, HQ tasks only): an arm goes when 60 % of it is within
    160 m of its tail (or 70 % on the slots, or at `formMaxS`); the block is formed on the move.
  And one rule (`PARTY_FORM.pushRule`, `frontslots.partyPush`, HQ tasks only): the front's rule pushed an `assault`
  party at any local ratio above 0.9, so at equal strength it attacked and stopped with the noise of the count. A
  party now goes in at 1.1 (1.3 when not told to press), or with fire superiority (30 % of the enemy's value at its
  contact line suppressed, pinned or broken and the ratio at least 0.8), and stays in while the ratio is 0.8.
  Measured (one frozen source, both sides West / East; "off" = every switch of this round off): `line-equal-war`,
  6 seeds: places taken 0.67 / 0.17 against 0.33 / 0.17, lost 13 / 18 against 13 / 22, slot jumps per unit
  1.27 / 1.00 against 1.69 / 1.81. `line-equal-long` (480 s), 4 seeds: places 0.50 / 0.25 against 1.25 / 0.00, lost
  13 / 23 against 20 / 34, deepest 212 / 266 m against 111 / 422 m. The places are within the noise of 4 - 6 seeds
  either way; the losses and the slot jumps are lower in every set. With the party going in only at 1.25 (the first
  value tried) a main effort at parity pushed 6 % of its time and held 46 %: it is 1.1 now. Pushing at any ratio
  above 0.9 without the halts (block and neck fix alone) cost more than it took: lost 21 / 27 against 15 / 20, places
  0.00 / 0.50 against 0.17 / 0.50. `axis-2to1` (one seed, the scripted arm, no contact on its way): on its objective
  at about 145 s against 175 s, the gain being the assembly (50 s against 105 s).
  *The bypass goes forward* (`BYPASS.maxDetour` 1.5): the way by the waypoint is at most 1.5 x the straight way to
  the objective. On `pocket-held` the northern arm of the pincer had been sent round the far side of the body, 560 m
  across its own front (1.85 x its way), and made 130 m in 100 s; it now takes the near side, and still halts about
  200 m short of that waypoint (a marching party has no contact line: its squads fight by reflex only). Open.
- **Boldness scales with superiority.** *The rule now (2026-12-25):* local superiority and what the
  force plan prices decide. An operation begins when its first echelon has `FORCE.ratio` 2.0 (at least `minRatio` 1.6),
  times the doctrine's factor, against what the defender can bring to the entry in time; a second arm or an envelopment
  when it can be paid as a whole and cuts off more than its arms face, also at parity in total. A stronger side is
  bolder through this: it can pay for more, wider and deeper operations. No separate boldness figure steers the plan.
  *The old structure (`hqOps.BOLD`, `sectorAxis.boldness`):* one figure: the side's population
  present against the strongest enemy it is at war with; 0 up to 1.2 : 1, 1 from 3 : 1, linear between (2 : 1 is
  0.44). A main effort whose force at hand is 3 x the enemy KNOWN on its stretch is at least 0.5 bold while the side is
  not the weaker in total (nothing known is not a flank). It sets, parity -> full: the main effort's share of the
  force 0.6 -> 0.9 and its cap 36 -> 120 units, fetched from 2,000 -> 4,500 m; operations above the table +0 -> +2
  and main efforts +0 -> +2; the longest assembly 90 -> 45 s; the ratio to go in 1.1 -> 0.9; the arm is given up
  below 0.25 -> 0.10 of its need; the objective up to 1,300 -> 3,000 m deep, carry-on up to 1,000 -> 2,500 m and
  2 -> 6 times; a blocked arm is left 60 -> 150 s (+120) before it is recalled; from 0.4 the quiet blocks of the
  line keep no local reserve. `Task.bold` carries it to the arm. Not scaled: the screens of the sectors themselves,
  the pincer's table (junction depth, arm share, 240 s). Also by boldness: the block's width 12 -> 24 columns
  (`cols`), the share of the body that must be formed before the start 1 -> 0.5 of `AXIS.formBodyShare` (`formShare`:
  the rest follows as it arrives), and from `frontsGoAt` 0.7 the fronts attack beside the HQ's operations.
- **Concentration (`HQ_OPS.concentrate`, `sectorAxis.concEnemy / concFor`).** While boldness is below
  `concBelowBold` 0.5 (the side is not clearly superior in total) the HQ plans no pincer. It makes ONE main effort
  sized to `concRatio` 2.2 x everything the defender can bring to the stretch in time: the known enemy within
  `concRadiusM` 600 m of the ground before the entry plus `concReserveShare` 0.5 of what is known out to `concReachM`
  1,200 m. It may take `concShare` 0.8 of the free force (held reserves included), `concMaxUnits` 90 at most, from
  `concWithinM` 3,000 m, and is `concBold` 0.5 bold (block up to 18 columns, starts at 0.75 of its body formed, the
  rest follows). The entry is chosen by that sum, and only among stretches where the force can reach `concMinRatio`
  1.6; where there is none (`concRefused:*`) one effort is planned the old way (1.5 x the enemy known on one
  sector, 36 units at most). Reason: the breakthrough drill (LABS.md): at 1 : 1 on 1,200 m nothing breaks a
  commanded defender with a reserve, the player's arrow included; at 2 : 1 the arrow, the ordered effort and the
  HQ's own choice all do. In the war the weakest stretch could be met by 2,200 - 5,800 of value, the median one by
  about 20,000, and the free force was worth 7,000 - 11,000.
  Measured (HQ trace, seed 7, 200-640 s, one seed): places changing hands 3 (old rules) -> 8 (threat ladder round)
  -> 19; but main arms active in only 4 side-samples (29 before) and `concRefused:noPick` 16: where no stretch can
  be given 1.6 : 1 the side now mostly waits. Superseded by the force plan (`groups/forcePlan.ts`), not tuned further.
- **A mass is a concentration (`HQ_OPS.massMaxLineShare` 0.4, `sectorAxis.isMass`).** "What faces a mass stays" and
  "not head on" read only threat records that cover at most that share of the side's sectors (3 at least): the one
  record of the whole opposing line called off every main effort assembling anywhere else (11 in 160 s of the war).
- **The reserve takes the rest, steadily (`HQ_OPS.restHoldS`, ships 0 = off: no new anti-churn rules, ARCHITECTURE_6.md).** Whether a reserve takes the rest of its front's
  free force is decided anew only after that long: it follows the fronts' leave to attack, which changes with
  every operation, and 39 squads joined and 39 left the reserves per 40 s of the war, each with a new place.
- (The grand envelopment, `ENVELOP`, was removed: the HQ now cuts one or two battle groups out of the line, `groups/pincer.ts`, ARCHITECTURE_6 3.2.)
- **Compatibility review of 49bad4a (fixed, `tests/review60`).** The plan-time contract prices each class on its own
  grid and speed: each vehicle type, men who wade, men and crews who do not, a towed gun on the truck's grid at the
  towed speed (by hand where no truck has a way or the trip is too short to limber); a route that stops short of the
  head is no way (`AXES.wayEndM`; `pathByField` answers `ok` with the nearest point it reaches); a class too slow for
  `arriveMaxS` is left out instead of failing the plan. A probe or a holding attack is not done on arrival
  (`drawnAxis.stepTask`) and only a main effort is exploited (not a probe, holding attack, reopen, relief, pocket
  party, screen or exploitation). A party leaves `marching` on a new objective and on its last leg. Only main efforts
  and pincers make the ordinary fronts wait (`HQ_OPS.frontsWaitForMains`). Standing parties end with their arm
  whatever is switched on (`standDown`). The units of a screen that could not be opened go back to their arm.
- Not built: the rings as sectors of their own (they are parties); the rearguard as a mission of its own for a
  salient; exploitation by the player's own arrow; a bypass for the player's own arrow. The pinning party does not
  assault: it holds in contact. (The relief of a pocket and shoulders sized by pressure are built: `hqOps.ts`.)

**Supply lines (`supplyLines.ts`), the interface stage D replaces the inside of.** `feedRoute(world, faction, point)`
(wheeled road route from the capital, its crossings and junctions), `enemyFeedRoute` (the same from map knowledge
only), `routeCapacity(route)` {trucksPerMin, squadsPerMin, secondsFor(n)} (the narrowest crossing sets it),
`vulnerablePoints(route)`, `distToRoute(route, p)`. Used by: axis and pincer planning (feed and crossing time),
junction ranking (what it cuts), the threat record (`feedM`: how near the penetration is to our feed route, which
raises its level inside `feedNearM`), the salient's withdrawal.

**One caller.** `thinkSectors` runs from `fronts.thinkFronts` only. `doctrine.planPincer` runs only when the HQ's
pincer is switched off.

## 4. Combat

### 4.1 Infantry heavy weapons
- **Grenades:** every rifle squad, short range, used in close assault and against trench bays and
  buildings. Automatic.
- **Rocket launcher team:** one per N squads, 2-3 rounds, strong against tank side and rear, weak
  frontally. Resupplied only at a depot.
- **Anti-tank gun:** towed by truck, slow to set up, long range, strong frontally from a prepared
  position. Fits the existing crewed-gun code.

### 4.2 Tank facings
- Facings already exist: `units.csv` has front / side / rear armour per unit and `armorFacing` in
  `src/sim/formulas.ts` picks the plate from the angle of the hit. Stage E **retunes that table**
  (proposed side 0.6 and rear 0.4 of front); there is no second armour table. The new part: the
  hull turns toward the main threat when halted. This makes flanking, AT gun siting and rocket
  teams matter. Renderer already knows hull heading, so axiom 7 holds.
  **As built (stage E, first part):** table `ARMOUR_FACING`, switch `ARMOUR_FACING_AB` in `src/sim/armourFacing.ts`
  (`ARMOUR` / `ARMOUR_AB` are the tank groups of `armour.ts`). The plates in `units.csv` are unchanged. Front and rear
  arcs 45 degrees each side; a round loses penetration with range (at its longest: AT gun 25 %, medium gun 5 %, other tank guns 10 %); damage x 1.5 through the side,
  x 1.75 through the rear; a halted heavy hull pivots at 0.6 of its rate. `behavior.thinkUnit` turns every halted tank to the ONE most
  dangerous known anti-tank weapon, whatever its order, and keeps it there until another is 1.5 times as dangerous or
  the first is gone (so a second attacker gets the side). A tank just out of its range moves up on an enemy tank that
  shows its side or is hurt (`tacticsThreat.movesUp`). Direct-fire guns hold fire while a friendly hull is in the lane
  (`lineOfFire.ts`). Hull only: the turret turns as before and has no plate. "AT gun waits for a
  side shot" applies to crews set up and hidden (`ARMOUR_FACING_AB.waitSide`, on: heavy tanks lost 249 money instead of 158). Lab: group `facing`.
- **Slopes:** a slope limit also exists (`max_slope_deg` in `units.csv`, enforced in
  `src/sim/nav.ts`). Stage C retunes it: higher limits for tanks plus a speed penalty by gradient
  (the new part), so tanks climb slowly instead of refusing hills; the reachability service takes
  the same table (axiom 4).
  **As built (stage C):** limits in `units.csv` are light 34, medium 31, heavy 27 degrees (were 22 / 18 / 15);
  trucks 22, gun crews 25, infantry 35 as before. The one curve is `src/sim/slopeTable.ts` `slopeSpeedMul`,
  read by nav cost (`nav.ts`), so by regions and reachability, and by movement speed (`movement.ts`): the old
  1 - 0.02 per degree (floor 0.45) up to 55 % of a vehicle's limit, then down to 0.2 of road speed at the limit.

### 4.3 Artillery tiers
- **Regimental** (existing mortar, howitzer): suppression first, creeping barrage (see the note of
  the previous discussion: guns pin trench crews, assault follows the barrage).
- **HQ artillery group:** heavy guns owned by HQ; fires automatically at the best observed target
  (massed troops, attack tasks' objectives); the player may take over and designate.
- **Rocket artillery:** very long range, very large blast, **one salvo**, then drives back to a
  large town to reload; the reload is a separately produced, expensive item. Its role is to make
  massing lethal. It needs an observed target.

### 4.4 Observation
- Artillery beyond direct sight needs an observer: front units, high ground, or a **reconnaissance
  aircraft**. Without one the guns are silent (section 8, decision 9); only the player's own barrage needs no observer.
- Recon aircraft: an HQ asset flying an orbit over a chosen sector, lifts fog there, can be shot
  down by anti-aircraft fire. Automatic orbit over the most active sector; player may place it.

### 4.5 Engineers
Engineers become the unit that changes the map:
- build pontoon bridges at fordable stretches and repair blown bridges;
- **blow bridges** (animation of the span collapsing; the wreck is cleared by rebuilding);
- build and extend railways (section 8, decision 11).

As built (stage C part 2; numbers in `src/sim/engineerTable.ts`, switches `ENGINEER_AB`):
- **Demolition** (`demolition.ts`): order *prepare* on a held, standing bridge (cost and time from the table, an
  engineer lays the charges), then *blow*; the deck is cut by the existing path (`bridgeCut.ts`). A fallen bridge
  leaves a **wreck**: repair crews clear it first (`wreckSeconds`), then rebuild (`bridgeRepair.ts`) — so "the wreck
  is cleared by rebuilding" means clearing is the first phase of the repair job, not a separate order.
- **Pontoons** (`pontoon.ts`, `pontoonDeck.ts`): at any stretch no wider than `PONTOON_ORDER.maxWidthM` (the narrow,
  fordable class of 5.1); row `pontoon` of the one crossing table (`crossingTable.ts`): slower and half the flow of
  a bridge; 320 HP, sunk by fire.
- **Wire belt** (`wire.ts`, fort kind `wire`): slows foot and wheels by a speed factor (no cover, absent from the
  protection table; not a path cost, so nothing routes around it), tracked vehicles crush a section, engineers cut
  it, blast damage clears it. Drawn-line templates `wire` and `wireTrench`.
- **Breach** (`breach.ts`): engineers in an axis force go to hostile wire and minefields ahead on the axis.
- **Jobs** (`engineerJobs.ts`): one ranked list per faction (repair > pontoon > breach > demolition > drawn works >
  front works > wire > upgrades > rear); idle engineers take the best job in reach; the engineering panel shows it.

### 4.6 Buildings and cities
- Infantry can garrison buildings (with firing arcs).
- Buildings have hit points, collapse to rubble under artillery, and rubble is still light cover.
- Cities grow; **streets three times wider** so units can fight inside; city blocks become sectors
  of their own.
- **As built (6.1):**
  - *Streets:* towns and cities have streets of 36 m from house front to house front (12 m before; `terrain.ts`
    `TOWN_STREET_M`), one terrace on each side of a block, open corners into the yard behind, a crossing in the middle of the
    place. `Terrain.streetGrids` is the one record of the grids; the picture reads it (`townPlan.ts`). The capitals keep their
    own plan (`capitalTown.ts`).
  - *A house has a front:* its squad has the `house` protection only against fire from within 75 degrees either side of its
    windows (`SHELTER.arcDeg`); from elsewhere it is in light cover. It fires at who is before its windows first; with nobody
    there it changes to the other windows, and its back is then the old front (`shelter.atWindows`, `faceWindow`). No timer.
  - *Rubble:* a collapsed house is open to walk, drive, shoot and see through, its ground is town ground (light cover), and the
    routes are laid anew there (`buildings.razeBuilding`). It comes down on the squads in it (15 % of their men,
    suppression, cause `collapse`), on the account of whoever fired (`shelter.hitBuilding`, the one door for blast on houses).
  - Not built: city blocks as sectors of their own. The sectors follow the settlements; a block is smaller than a battle group.

## 5. Battlefield

### 5.1 Rivers
- Two classes along one river: **wide** (impassable except by bridge or pontoon) and **narrow**
  (fordable by infantry slowly and exposed; vehicles need a pontoon).
- Even the narrowest river is much wider than today.
- **As built (stage C):** one table, `src/sim/riverProfile.ts` `RIVER`. Generated maps: narrow stretches 45-60 m,
  wide ones 90-140 m (5.x: 20-30 m everywhere), stretches of 220-620 m with 90 m transitions; a river is narrower
  where a settlement, a road or a railway hugs it; a fordable stretch (always a narrow one, 120 m or longer) at
  least every 900 m of river, 140 m or more from a bridge and 350 m from a capital. The two hand-made maps keep
  their scale: 34-36 m narrow, 48-56 m wide. A fordable stretch is `Ground.Ford` (the 5.x ford point is gone):
  foot units wade at 0.45 of their speed (`TERRAIN_MOVE.ford`), take the `water` row of the one protection table
  (`protection.ts`: hit x1.2, small arms x1.15, no cover) and fire at 0.3 of their accuracy
  (`TERRAIN_COMBAT.wadingHitMul`); nobody is ordered to stand in one. No vehicle wades (`FORD_RULES.vehiclesWade`);
  a pontoon may span any channel up to 70 m (`PONTOON_ORDER.maxWidthM`: every narrow stretch, fordable or not),
  never a wide one. Queries for other systems: `riverAt`, `fordableStretches`,
  `fordWatchPoints`, `deckSiteAt`.
- **As built, second round (stage C follow-ups):**
  - *Who wades:* one rule, `riverProfile.wadesFords(u)`: men on foot only. No vehicle, no squad riding its trucks
    (`u.mounted`), no crew of a towed gun (`FORD_RULES.towed`: at_gun, howitzer; a machine gun or mortar is carried and
    its crew wades). Such foot units path on the foot grid without the fords (`World.navFor`, `NavClass.noFord`); the
    bridge choice (`corridor.ts`) and the pontoon order (`pontoon.ts`) ask the same rule.
  - *Railways:* the rail net is routed in rounds (`RIVER.railRounds`, at most 4): after each, the river is drawn in to
    `railCrossM` (45 m) for `railReachM` either side of every crossing with a broad valley (`railValleyFadeM`), a
    station in or at the water gets the river drawn in beside it (`stationClearM`), and a line that crossed water
    twice within `railWeaveM` pays `railWeaveMul` for water there on the next round. A line whose junction cannot be
    faired keeps its straight chords over the decks (`railApproach.ts`).
  - *No cut-off land:* dry land of `pocketMinHa` (1.5 ha) or more that water alone cuts off from the first capital's
    land gets a road over the water at the nearest place (mapgen; the terrain builds the bridge). Pockets closed by
    slopes or houses, not water, are not touched.
  - *Ford or bridge:* a squad's route takes a ford off a bridge only when the queue ahead of it at the bridge
    (`corridor.queueAhead`, at `BRIDGE_CHOICE.deckFlowS` a squad) would cost more time than the detour and the wading;
    a unit bound for a ford is sent to the bank at its near end first (`deckVia`), since the far end is cheaper to
    reach over a bridge near by. Lab (`stretch-foot-120`): one bridge passes a squad in about 2 s, so with a ford 220 m
    off the road even a column of 108 squads stays on the bridge, and forcing the ford made the run slower (244 -> 267 s).
  - *Look:* the ford look fades into deep water over a ragged band (`waterField.fordBlend`, `FORD_BLEND`), on every
    graphics tier; computed once per map.
  - *Gun posts:* `tacticsHeight.standable` asks `standPoint.standsAt` (axiom 4): a height the gun cannot reach from
    where it stands is not a post.
- **The one crossing arbiter (stage E; `crossingArbiter.ts`, table `ARBITER`, switch `ARBITER_AB`).** "May this unit
  go onto this deck now" is asked at one door per crossing (a bridge deck, an engineer pontoon, a ford lane every
  80 m) and faction. `arbiterTick` asks it for every unit whose route crosses a deck, whoever ordered it: a front's
  squads, an operation's party, a towed crew, a break-out, the player's own units.
  - *Rows of the queue* (`ARBITER.priority`): the player's units; units falling back (routing, retreat, evacuate, an
    intent of stance `withdraw`); an operation's party (intent owner `axis`, `counter`, `arrow`) in its planned order
    (`partyOrder`: men, towed pieces, vehicles; a party's vehicle waits while its own men within `partyPhaseM` are
    still short of the deck, `partyPhaseMaxS` at most); supply trucks; everything else. First come within a row. A
    request older than `starveS` moves up a row. A row is not a lock: a unit is held for a reason (below), and the
    rows decide who of the held goes first and who may not go round the queue.
  - *Reasons to be held:* the one lane of a pontoon is the other bank's (vehicles alternate in batches of `batchN` or
    `batchMaxS`; men pass in single file both ways); the storm's release clock and count (`cap.storm`,
    `cap.stormReleaseS` from `crossingTable.ts`: the 5.1 storm gate, now a row of this table; who is under it is
    still `stormGate.gated`); a party's vehicle before its men; a unit of the same class waiting in the same or a
    higher row. Ordinary traffic has no count: the column rule and the lanes pace it.
  - *The far mouth (switch `ARBITER_AB.farBlock`, ships OFF):* with `far.standN` units standing within `far.zoneM`
    beyond the far end nobody is let on (free again at `far.freeN`; `far.maxHoldS` at most; never an assault or a
    storm). Off because the lab found no jam it prevents: units go round a standing unit, so traffic passes eight
    tanks standing two abreast in the mouth and nobody stops on the deck; the rule cost 11-48 s (`docs/LABS.md`).
  - *Hold areas:* a held unit walks to a slot off the road on its own bank (`ARBITER.stage`, the 5.1 gate's slots),
    or stands where it is when it is at the mouth already. Its status reads `status.waitCrossing` ("等待过桥").
    A unit held under the storm's count weighs the other decks again every `stage.reweighS`.
  - *Trucks:* `crossingTraffic.ts` still rules truck passes by need (its exports are unchanged); its `free` asks the
    arbiter too (`truckClear`: far mouth, lane), and its passes and holds are entered at the door (`truckPass`,
    `truckWaits`), so there is one count per deck.
  - *Deck choice:* `corridor.chooseBridge` weighs decks by load and takes the door's queue from `queuedAt`.
  - *Column on the deck:* `column.columnMul` asks `mouthStop` (the oncoming-traffic yield of `deckTraffic.ts`, and, with
    `farBlock` on, the blocked far mouth for a unit short of the water).
  - *Numbers for planners and UI:* `crossingStatus(world, owner)` (per crossing: waiting and passing per bank, by
    row, far mouth blocked, lane direction), `capacityOf(kind)`.
  - *Retired:* `crossingGate.ts` and its switch `CROSSING_GATE_AB` (the gate of every front, off since 5.1) are
    deleted with `CROSSING.squad.approachCap`; `tests/crossingGate51` became `tests/crossingArbiter60` (its storm
    scene kept with the same limits; its scene of the every-front gate has no door left to test).
  - *Spacing on the deck (was a known regression):* `tests/bridgeLanes51` asks 4.5 m on the deck and 10 m between
    waiting squads again (measured 5.0 m and 11.9 m; was 3.6 m and 8.7 m). Causes fixed: a squad took the lane of its
    march file although its route turned off to the other side beyond the deck and so crossed the other file at the
    far mouth (`deckLane.footLaneSide`, `DECK_EXIT`); the stagger between the two
    files was not kept on the approach (`COLUMN.approachStaggerM`); a leader held up at the far mouth and already
    turned was not seen by the squad behind it (`COLUMN.deckHeadingRad`, `deckTurn*`).
  - *Measured* (movement lab, `scripts/lab/scenarios/movement/arbiter.json`): see `docs/LABS.md`.
- **Known regressions of the wider rivers (open):**
  - `tests/railApproach` `KNOWN_TURN`: four rail junctions beside bank-side stations turn more than 6 deg per 3 m
    (7.8-11.3 deg; one line, seed 9 large line 9, has a 91 deg corner 84 m from its deck where no fairing stays out
    of the water). The decks themselves are straight on all 18 survey maps. Fix: the router should not cross a river
    twice to leave a station on the bank.
- Effect: fighting spreads along the river instead of stacking on bridges; with 3.3 this is the
  answer to the crossing jams.

### 5.2 Sea
Built in 6.2: [NAVAL_DESIGN.md](./NAVAL_DESIGN.md).
- Every match has the sea, four sides included, on a somewhat larger map (owner, 2026-12-27). Battleships (and at least one smaller escort class) are produced at a port,
  move on water only, and bombard land targets inside range with observation rules as 4.4.
- Detailed models and recorded gun sound are part of the item, not an afterthought.
- Counterplay: coastal guns (an engineer work), aircraft, and range limits inland.

### 5.3 Air: recommendation
Recommended: **yes, but as HQ assets, not as units the player flies.** Three items only:
recon aircraft (4.4), a ground-attack sortie (called on a target, limited sorties, rearm at an
airfield), and an **anti-aircraft unit** that denies an area. No fighters and no dogfights in 6.0:
they cost a great deal and add little to the land front.

**As built, `src/sim/air.ts`; numbers in `airTable.ts`.** Aircraft are no units. Three kinds, one row each: recon from minute 10 (up to two),
ground-attack aircraft from minute 15 (up to four), bombers from minute 20 (one wing of six, bought and filled up together). They take off from the
exit of the capital and come back there; getting one ready again takes time and munitions, paid in one sum. The staff puts part of its income aside for them (`Faction.airFund`).
What a recon aircraft passes over on its whole way is seen by its side, so guns can fire at it. Attackers go in pairs or more, drop four bombs each and then rake the place with
their guns. The bombers go **together, in formation, along one way over two or three enemy towns** (`airPlan.raidRoute`): where the most is known to stand, before the main attack first,
less where anti-aircraft guns stand. The side they fly at is warned as they take off. No bomb is dropped close to troops of its own side or an ally. Only fire from the ground brings aircraft down:
the anti-aircraft gun (`aa_gun`, towed, 340 m; one to an infantry group from the first enemy aircraft its side has seen), a little the machine guns, and warships; one gun fires at one aircraft at a time, so a formation needs several.
The player can switch the staff off, name the recon aircraft's place, order a strike, and name the first town of a raid; his orders come before the staff's (`Faction.air`).

## 6. Economy

Plan B as written. Additions from this request:
- ammunition for rocket artillery, rocket teams, aircraft sorties and ship salvos is **produced
  separately** and drawn from large towns or ports;
- works consume supply by type; engineers carry it;
- the capacity of a link limits trucks on it (the stage A table of 3.3, read by supply step 2).

## 7. Order of work

Each stage is playable and is verified in the numbers lab and unit tests only (seconds, not hours).

| Stage | Content | Why here |
|---|---|---|
| A | selection limit fix, traffic capacity, live battle report | bugs and the tool to judge everything after |
| B | continuous front, sectors, force budget, drawn defence line and attack arrow | the central object |
| C | rivers (wide and fordable), pontoons, bridge demolition, engineers' works, tank slopes | spreads the fight along the line |
| D | supply Plan B with produced ammunition | the front now costs something to hold |
| E | grenades, rocket teams, AT guns, tank facings, barrage, HQ artillery, observation | tools to break the line |
| F | rocket artillery, recon aircraft, air sortie, anti-aircraft | punish massing |
| G | cities: wide streets, garrisons, destructible buildings | new terrain for all of the above |
| H | sea: coast maps, ports, battleships, shore bombardment, models and sound | largest and most separate |
| I | visual round: land, models, sea polish, ornament of the panels (section 11) | last, on the finished content |

A to E could be released as 6.0 and F to H as 6.1 and 6.2, or all held for one release.

## 8. Decisions (owner, 2026-12-23)

1. Three releases: **6.0** = stages A-E, **6.1** = F-G, **6.2** = H.
2. Air as in 5.3: recon aircraft, ground-attack sortie, anti-aircraft unit; no fighters.
3. Sea: both shore bombardment and ship-against-ship in the first version.
4. Sector length 250 m and a one-squad screen as starting values.
5. Supply Plan B defaults are settled as in `SUPPLY_DESIGN.md` section 6; the numbers are to be tuned
   afterwards in the numbers lab.
6. **No lab may need a long run.** All labs are to be refactored to short scenarios; a long run exists
   only as the last check before a release.

7. **Compatibility review** (shortened 2026-12-27 after the owner found the process too heavy; the wording is Claude's). The one independent review of a pull request also checks the new work against the
   older layers: ownership of units, one estimate of each thing, documents against code. One more read-only review of the
   whole comes before a release. There is no separate review per stage or per commit.

   Wars (owner, 2026-12-24): wars that are compared with each other get enough time for problems
   to show. `npm run quickwar -- war` (30 minutes as shipped, one seed) is run in the background from a
   frozen copy, once before and once after a round of balance changes, not per change.

8. **A performance round closes 6.0** (owner, 2026-12-24). After stage E and before the release
   check: sim and render are measured and sped up, the medium tier first (the owner plays on it and
   it must not drop to low). Scope: tick cost at about 2,500 units on the largest map (supply field
   rebuild, mission grouping, sectors and operations thinks, movement, `thinkUnit`), snapshot size,
   overlay and ink redraws, draw calls and shader cost of the 6.0 visuals. Measured by short probes,
   not by long games.

9. **Guns fire only at what is seen** (owner, 2026-12-24: "只打看得见的"). Mortars and howitzers, in open and fog mode alike,
   need somebody of their side to see the target at every round; nothing is fired from memory. The same holds for the HQ's
   fire missions. The player's own barrage on a drawn place needs no observer (`STAGE_E_SPEC.md` 6.3).

10. **Fire decides** (owner, 2026-12-27, instead of the older 25 to 30 % for artillery's share of kills): heavy fire is much stronger, killing is to outrun production where fire is massed, so that a front breaks and does not only thicken. The older figure was: 25 to 30 % of all kills over a whole war, and at most 35 % in any 5 minutes of
   it. Not met by the last measured war (after-30min, seed 7, old structure): 4 % in minutes 0 - 5, 44 % in 5 - 10, 52 % in
   10 - 15, 26 % in 15 - 30 (`BALANCE_SPEC.md` 8.2). LEFT FOR THE BALANCE ROUND (owner, 2026-12-25): no longer a gate for
   any change to the structure, and nothing is tuned for it before that round.

11. **No field works** (owner, 2026-12-28): trenches, pits, wire, mines, belts and fortified zones are gone, dug by engineers or
   by the infantry; sections above that speak of them are history. The engineers build and extend railways instead. The
   capitals keep the pillboxes and strongpoints they start with. A drawn defence line is an order to hold there.

## 9. Risks

- Size: this is several times 5.1. Without stages it cannot be tested under the no-long-runs rule.
- Performance: buildings with hit points, wide cities and ships raise the draw and sim load; the
  startup stutter and the 48-voice sound cap seen in 5.1 are not yet solved.
- Map generation changes (rivers, cities, coast) invalidate existing saved maps and many tests.
- The AI must use every new tool, or the player wins by using what the AI ignores.

## 10. Pacts in wars of three and four sides (accepted 2026-12-25, built)

Wanted by the owner (2026-12-25): the weak sides may unite against the strong one; who is ally and who is enemy may change during a
war, but how often is strictly limited. Two sides and 2v2: no pact layer runs, results stay the same to the last digit. This is not the
cure for armies that stay at home on four sides (the home alarm is mended by itself, before this).

**One layer above the plan** (`src/sim/pacts.ts`). It owns `world.hostile`, which today is written once (`world.ts:128`) and read by
everything. Plan, groups and units keep asking `isHostile` and know nothing of pacts. State is plain data on the world, judged at a fixed
tick for all sides in order of number, without dice; the player's answers go through the command queue. Each pair of sides is in one of
three states: *war*, *pact*, *notice* (the pact has been ended, the troops go home).

**When a pact is made.** Each side judges with what IT knows (`pactRules.armyGuess`; the same reckoning makes and ends a pact): of itself its
true worth; of another what his capital and places could have raised so far (public: who held what, and when) at the share of such means
that it turned into men itself, less those it has seen fall: the units it knows of as it knows them, the rest as whole as its own army is on the average.
So hiding makes nobody weaker, and his losses count. Without fog what is known is all, and nothing is guessed. Let S be the strongest,
r = `ratio` (1.5; at 1.3 pacts were made about 8 minutes into the war against a side a third stronger than each member, that is far weaker than they together). A and B may join when, by what
they know TOGETHER, S >= r x A and S >= r x B: he could beat each of them singly. Who would join says how strong he is (a player who has not
answered yet does not); with each judging alone a guess at the partner that was too high forbade the pact (fog, seed 11: none in 960 s with S at 1.45x two others). Of those of whom that is true NO MORE unite than are needed: the weakest, as few as together
have the strength of S; all of them when even that is not enough. Another is taken in when the members no longer match S and one of them is still in danger. There is at
most one pact, always against S, and S never belongs to one. (The smallest group that is enough had been tried first, when the pact still attacked the weak side left out, and then dropped for all at once: three against one with
half their strength. Now who is outside is let be, below, and the smallest group is back.)

**Who is outside and is not S is let be** (`pactRules.spares`): while the pact stands the members' plans offer none of his places, nor his
capital, his bodies standing forward, a pincer round him, or raids on him. Except where he attacks: he is shot at like any enemy, the line and
the home alarm count him, and a place he took from a member is fought for. An axis the player gives by hand goes before this.

**A member whose line does not reach S**, or who has none left (allies all round), would never be offered an effort against him (traced: no
stretch at all, 10 looks in a row). It works from its allies' line opposite S as well, over their ground (`forcePlanInput.planLine`); these stretches are ways in only (`OpOption.abroad`):
he holds none of them and counts none of them as lost; a place belongs to who took it.

**When it ends.** The reason is gone with a margin: S could no longer beat ANY member singly even at 0.8 x r (one still in danger keeps it
standing, with three members too), or a member has itself become the strongest. The members tell each other what they know and so judge S alike.
S stays the one it was made against: a pact neither turns against another side that has grown strong meanwhile nor takes S in when he has
grown weak (both happened in one war at 611 s). It ends by notice, and a new danger is met by a new pact. Before the limit has run out this is not even asked.

**The hard limit**, the same for HQs and player, one block `diplomacy` in `docs/data/rules.json` (values to be judged in the lab):

| constant | start | meaning |
|---|---|---|
| `pact_min_s` | 300 | a pact cannot be ended earlier |
| `rejoin_s` | 300 | after its end the same two sides cannot join again for so long |
| `change_every_s` | 300 | a side earns the right to one change per 300 s, and keeps at most two |
| `changes_max` | 4 | changes per side in the whole war |

Entering and leaving are one change each FOR EVERY SIDE CONCERNED, and a change happens only if each of them has the right to it. Leaving
one pact to enter another at once therefore costs two. A pact is entered only with two changes left of `changes_max`, so nobody is caught in one.
The only exception, free and not counted: a member, or S, is out of the war. A side that refused, or left by its own will, is asked again only
against another S, or when S has grown by a further fifth against the average member; the others may unite without it.
No flicker follows from three things together: the limit, the margin, and `rejoin_s` for the same pair.

**What it gives.** No fighting between members: their common front vanishes from the line by itself (`sectorLine.frontCells` asks
`isHostile`), its groups are free for the plan. Sightings are shared, as in 2v2. The common enemy: S goes first in the plan's order of
targets (`forcePlanInput.ts`, "whose place", today the WEAKEST opposite us; this is one term, and it reads the pact layer's answer
"whom first"). Each member keeps its own economy, supply, places; a place belongs to who took it. Joint attacks at agreed times are left
out: whether S is beaten without them is a lab question for later.

**The end without a shot in the back.** (1) *Notice*: both are told first, with the reason. Still no fire; sharing of sightings stops.
(2) The LINE counts the other as an enemy at once (a second question, `opposes(a, b)` = war or notice, asked only where the line is cut and
faced). Each plan then deals its groups to its own ground again, by the same tasks as always; supply trucks and raiders behind his
line are called home. (3) War begins when no unit of either stands on the other's ground (nearest held place), not before 30 s (time to
man the line) and at the latest after 90 s. Who is still there then walks home under safe conduct: he neither shoots at the former partner nor
is hurt by him, and takes no place, until he is off that ground, for 90 s more at most. The other's mines do him no harm for the same time.

**Victory** stays one side's own: the last one standing. When S is out the notice begins by itself, uncounted, also with three members; two sides alone can make no pact. So the last war is always fought out, and nobody wins together. 2v2 stays as is.

**The player.** Set-up, three and four sides without 2v2: "Pacts: on / off" (default on). He is always asked before he enters one, on a slip in the middle of the screen (`ui/pactPanel.ts`), and has `answer_s`:
with the HQ automatic his silence is a yes if the reason still stands, else a no. A pact made (his, or one against him), its notice and the war after it come on the same slip; an ally is marked on the top bar, the
minimap and the names of his towns. A small panel at the places bar: who is allied against whom, the time until it may
be ended, changes left. He may offer a pact himself, to a side that by ITS knowledge would accept (else the refusal says why). He is
warned early when he is S: from 0.8 x of the condition on, "II and IV may unite against you"; and at once when they have. A drawn arrow
or fire order against an ally is refused with that reason; standing ones are laid down when the pact is made.

**Places that assume the table never changes** (read 2026-12-25):

| where | what goes wrong | what is done |
|---|---|---|
| `sim.ts` `checkElimination` | the war ends as won when all still alive are allies | ask the table of the set-up (2v2 or none), not the pact |
| `sim.ts` `updateVisibility` | sharing depends on `teams === '2v2'`; shared `lastSeen` entries are ONE object in both maps, and out of 2v2 they are written in place | share for any pact; copy the entries; at a new pact strike the ally's units from the memory |
| `snapshot.ts` | `hostile` is not sent: the screen (picking, music, colours) keeps the first table | send table and pacts in the slow part |
| `unitViews.ts:510` | in fog an ally's units are not drawn (he is never in `visibleTo`): so in 2v2 today | draw allies; the 2v2 case is a picture only |
| `capture.ts` `updateObjective`, `updateHq` | an ally on the same place stops the capture; two allied attackers block each other at a capital | in a pact the one with more progress counts, the other does not disturb |
| `structures.ts:271` | who enters another side's empty work owns it: also an ally's | only a hostile side's |
| `combat.ts`, tasks, missions, shells | a target chosen before the pact; shells in the air | strike targets and missions at the change; shells in the air land |
| `sectors.ts` `lookSectors` | the line is cut every `recutEveryS` only | cut at once at a change; the plan sees stretches merge or vanish by its usual events |
| `forcePlanInput.ts` operations | an operation against a new ally | ends as "objective gone" by itself (its test asks `isHostile`); same for raids |
| `minefields.ts`, `wire.ts`, `demolition.ts` | ask at the moment of the event: right in a pact, deadly at its end | safe conduct, above |
| `rail.ts`, `pontoon.ts`, `supplyField.ts` | ask live; an ally's ground and bridges are open, his depots are not ours | nothing (as in 2v2) |
| `knownFoes.ts`, `capitalCutOff.ts`, `warFocus.ts`, `hostileMask` | ask live, keep nothing | nothing |

There is no saved game today; the pact state is plain data for the day there is one. Not looked through line by line: the about 60 further
readers of `hostileMask` in combat and movement; they ask at every call.

**Tests.** No war can exceed the limit: random balances of power, 10,000 looks, every rule above checked after each. Two sides and 2v2: same
digest with the layer in as without. A pact ended with troops intermingled: nobody hit by the former partner on his way home. Set of
sides, war, victory: the last side wins alone. Same seed, same pacts.
**Lab** (three and four sides, frozen copy with pacts on / off): changes per side and war, how long pacts last, the same two sides back and forth
(should be about none), whether S still wins and how much later, share of squads at the front, fights between members (none).

**Decided** (2026-12-25): nobody leaves early, the player neither; one pact at a time, also on four sides; `changes_max` 4, that is two pacts
per side and war (4 against 6 is judged in the lab).
## 11. Stage I: a visual round after the sea (owner, 2026-12-26)

Order: after stage H (6.2). Two pictures by the owner give the direction: a Victoria 3 state view (land, panels) and a
naval battle in the manner of Hearts of Iron (sea). They are references for style only: every model, texture, ornament and text
of ours is original, and the pictures are not kept in the repository.

**Land and models** (first picture)
- A warm low sun and long soft shadows; hills that catch light on one side; haze that takes the colour out of the distance.
- Woods as loose groups of round crowns of uneven size and tone, not a carpet; meadows with fine grass texture and slight changes of hue.
- Towns as clusters of small, varied houses with smoke; rivers in a clear turquoise with visible banks; stone and iron bridges.
- The railway is a feature of its own: ballast, sleepers, long goods trains with different loads, steam.
- Place names as small plates standing over the place.

**Sea and fleet** (second picture; the sea of stage H starts from here at once, only the polish waits for this round)
- Deep blue water, large soft patches of light and dark, a broken glitter along the light; shallow water and coast lighter.
- Long slender hulls, light grey with a red water line, turrets, funnels and masts that read from the usual height; a bright bow wave and wake.
- Black funnel smoke, muzzle flash, tall white splashes of misses, fire and smoke on a ship that is hit.

**Panels**
- Ornament on what is there, no new screens (no technology tree): a dark cloth ground in green and wine red, thin brass frames with corner
  pieces, a title bar with emblem, painted pictures on the unit cards, round brass buttons for the main groups, the clock as an instrument.
- Unit panels after Hearts of Iron 2 and 3. From a developer diary: strength and organisation come first, then width, then the attack values.
  From guides: a list that opens level by level (theatre, army, corps, division), and the chain of command drawn on the map. For us: the list of
  battle groups opens to its squads; every row has a picture, name, two bars (men, morale), task and state; a group picked shows lines on the map
  from its commander to its squads. (That HoI rows look so is from memory, not from a source; look at real pictures when the round starts.)
- Readability goes before ornament: same information or less per area, texts not smaller, zh and en, 1280x720. No frame may cost layout work each second.

**Models with a CAD tool** (owner's suggestion: Claude's 3D Builds). It makes solid objects for printing and building (STEP, STL, 3MF), not low-polygon game
models: no texture, no levels of detail. To be tried on one battleship: hull and turrets there, STL reduced to our triangle budget and painted by our
own shader, against the same ship built in code as today. The better one by picture and cost decides for the rest.

**Limits:** medium quality keeps today's frame cost; whatever costs more goes to high only.

## 12. The capital with four rings (user's order, 26 December)
Rings 1 and 2 (88 m, 180 m) as built; ring 3 about 290 m and ring 4 about 410 m, avenues running on and branching outward. More houses, about
320-380 a capital, denser inside and loose outside. Outside ring 4 a series of settlements at random bearings (5-8 a capital, about 520-850 m), real
places taken out of the map's present number, so that the economy stays. Bunkers stay between rings 2 and 3 as the last line, the trench line goes
outside ring 4. Part of 6.0; it goes in after the production commit.
