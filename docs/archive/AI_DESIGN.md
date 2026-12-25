# AI design: operations, command, combat, movement, supply (5.2, 6.0)

One logic for all layers. Written from four read-only audits of 5.1.0 (`.probe/5.2/audit/`) and an audit
of the tree on 2026-12-23 (stage C, since finished: sectors, axes, defender's ladder, engineers, rivers; the
operations budget of `hqOps.ts` and stage D's supply network were built after it and are marked where they changed a statement). This
document is the rule to design against; where code and document disagree, the code is to be brought to
the document or the document changed on purpose. Each part says what is **as built** and what is **to do**.

**Archived 2026-12-25** with the old command structure (fronts, sectors' posts, the task board of the HQ, unit intents), which was
deleted that day. The axioms of combat and movement live on in [../COMBAT_MOVEMENT.md](../COMBAT_MOVEMENT.md); command is
[../ARCHITECTURE_6.md](../ARCHITECTURE_6.md).

## 1. The spine

```
HQ            war aims          who is the enemy, attack or defend, force budget (home, rear, line, reserve, strike)
  |  down: Aim (posture, main effort, budget)              ^ up: operation reports, threat records, supply picture
Operation     the battle plan   kind, objective, phases, forces by mission, supply plan, abort and culmination rules
  |  down: Mission (kind, area or route, force, stance, tempo, limits)   ^ up: forming / ready / active / blocked(why) / done / failed, losses, supply forecast
Mission       front / sector / party    decides how: assemble, fire and manoeuvre, hold, delay, withdraw
  |  down: UnitIntent (goal, success radius, stance, aggression, may-halt, hold-until)   ^ up: arrived / cannot reach / pinned / broken / out of supply
Unit          reflexes          one ladder for every unit; then fight from a position; then move on the intent
  |  request: stand point, route, crossing pass            ^ verdict: ok / moved N m / unreachable / wait (who is before me)
Movement      contracts         where a unit may stand, how it gets there, who goes first
```
Beside the spine, read by every level and written by none of them: the **supply network**
(`SUPPLY_DESIGN.md`: links, depots, the supply trace, the three states) and the **estimates** of axiom 4.

Each level decides only its own level. Intent goes down as typed data with one owner; status comes back
up; nothing fails silently.

### 1.1 Command priority (the one table; `src/sim/orderPriority.ts`, switch `ORDER_AB.on`)

Every question of "who goes first" is answered by ONE comparison, in this order: **band, then level, then the
older command keeps what it has.** No other module ranks commands; other documents refer here.

**Bands** (who gives the command; `unitIntent.OWNER_PRIORITY`). A higher band takes a unit at once, the loser is
told (`onRelease`). A level never lifts a command over a higher band.

| Band | Number | Who |
|---|---|---|
| front | 0 | the unit's own front (nobody's mission) |
| detach | 30 | garrisons, occupations, raids, hunts, screens, rear guards, spearheads (claimants) |
| sector | 40 | a stretch of the line |
| reserve | 50 | a reserve of the defender's ladder |
| works | 55 | an engineer on a works job |
| fire | 58 | the artillery group |
| axis | 60 | an arm of an HQ operation |
| crossing | 65 | an engineer on a crossing errand (charges, pontoon, breach, repair) |
| counter | 70 | a counter-stroke |
| home | 80 | the defence of the capital |
| arrow | 90 | the player's drawn attack arrow |
| player | 100 | the player's direct order to a unit |

**Levels**: low, normal, high, urgent. The player's commands start at normal and he changes them with one click
(command `setPriority`: an arrow, a defence line, a barrage; `drawAttackArrow` may carry a level). The HQ sets its
own (`hqLevel`): relief of a pocket, a break-out and a counter-stroke urgent; a main effort and the reopening of a
supply line high; a holding attack and a shoulder normal; a probe low.

| Rule | As built |
|---|---|
| Same band, higher level | takes the unit (before: the same band never took) |
| Same band, same level | the older command keeps the unit |
| Tenure (old structure only: a battle group's task needs none, `ARCHITECTURE_6.md` 3.2) | against a same-band command that wins by its level a unit stays 45 s with the mission that just got it, unless the taker is urgent. A higher band is never delayed; a mission re-dealing its own units is never delayed |
| Units the player names for a new arrow | come from another arrow of the same or a lower level (naming them is his newer word); they stay on an arrow of a higher level |
| The capital's last guard (a garrison of the own capital, `homeguard.toGuard`) | not taken by a drawn command under high; a direct order takes it as before |
| Handover | from owner to owner in one call; the unit records since when and from whom (`UnitIntent.since`, `.from`) |

**Scarce means** use the same level after their own kind order: a waiting fire mission gets a battery by kind,
then level, then age (`fireMission.deal`); engineers' jobs by kind, then the drawn line's level, then age
(`engineerJobs`); the next truck goes to the party whose command has the higher level (score x 0.7 / 1 / 1.3 /
1.7, `convoy.pickMission`). NOT yet on the comparison: crossing slots (`crossingArbiter`), pontoon and demolition
orders, the reserve's next commitment, direct unit orders' level.

**Reflexes**: one slot per unit (`reflex(u, kind, now)`). A reflex suspends the command and never changes the
owner; it lasts at least its time; a lower or equal reflex cannot take the slot from one that runs (so two cannot
alternate); a higher one takes it at once; the command resumes when the slot is free.

| Reflex | Rank | Least time s | Wired at |
|---|---|---|---|
| rout / surrender | 100 | 0 | (the morale machine; not wired) |
| recallHome | 80 | 10 | `homeguardUnit.fallBackHome` |
| fallBack | 70 | 8 | `behavior.fallingBack` |
| shellfire | 60 | 8 | `tacticsCrew.crewReact` |
| breakContact | 50 | 8 | not wired (the ladder keeps its own cool-down) |
| sightLine | 30 | 6 | not wired |
| rearm | 20 | 10 | not wired |
| hotSpot | 10 | 8 | `behaviorCrew.thinkCrewWeapon` (`crewai.crewPost`) |

The player sees it: the level button in the drawing panel's lists; in the unit panel "current order: who, level,
since, taken from whom" (three numbers a unit in the snapshot).

**Operation kinds** (one type, `Operation { id, kind, objective, phase, missions[], supply, startedAt,
limits }`):

| Kind | Phases | Missions it owns |
|---|---|---|
| hold line | man, thicken, fall back in order | sector missions, local reserves |
| axis (single thrust) | plan, assemble, prepare, break in, exploit, consolidate | attack mission, flank guards, route-open (engineers), supply point |
| pincer | as axis for two arms, then close, then reduce the pocket | two attack missions with one closing point, blocking mission at the junction |
| breakthrough and exploit | break in (infantry, guns), pass through (armour), exploit | attack mission, exploitation mission, shoulders |
| counter-stroke | wait, commit, strike the neck or the base, hand back | operational reserve, attack mission |
| withdrawal | rearguard, march, occupy the new line, demolitions | delay mission, march missions, demolition jobs |
| relief / break-out | fix, strike toward the pocket from both sides | attack mission outside, attack mission inside |
| siege (capital or fortress) | invest, prepare, storm, reduce | investment and exit-block missions, assembly, storm waves |
| raid | infiltrate, strike, return | one party; target from the supply network |
| secure rear, garrison | standing | occupation parties, garrisons, guards on supply links |

The operation decides **where, with what, when and in which phases**. The mission decides **how**. An
operation is planned once against four checks, and fails at planning with a reason rather than in the
field: force ratio (`strengthAt`), route (reachable for every class in the force), crossing capacity
(axiom 10) and supply (axiom 9).

**Typed data at each boundary** (to do unless marked):

- `Mission { id, operationId, kind: hold | screen | delay | attack | exploit | block | occupy | reserve |
  escort | build, area or route, force, stance, tempo: deliberate | fast, mayWithdraw, holdUntil, limits }`.
- `UnitIntent { goal, successM, stance: march | advance | assault | hold | delay | withdraw, aggression,
  mayHalt: free | bounds | never, holdUntil, facing }`. As built (`unitIntent.ts`, P1): `Unit.intent` with
  owner, missionId, goal, successM, stance, mayHalt, holdUntil, facing, tempo, set by sectors, reserves and
  the parties of AI axes and counter-strokes. Detachments (garrison, occupy, raid, hunt, screen, rearguard,
  siege, manoeuvre, spearhead) still carry `opRole` / `opTarget` and no intent; engineers' jobs and duties
  are a registry of their own (section 7, review); the player's drawn axis still gives `manual` legs.
- Status up from a unit: `goalState` (as built), squad combat state (as built), supply state (stage D).
- Status up from a mission and an operation: the task states (as built for `occupy`, `axis`, `sector`)
  with a reason. `noSupply`, `culminated`, `cutOff` are set by `supplyState.judgeParties` (stage D: an HQ's party
  halts and holds, the player's arrow is only warned); `noCrossing` is still a lab counter of the route contract.

### 1.2 The player's drawn commands and the battle groups (`src/sim/groups/playerOrders.ts`, only with `COMMAND6_AB.on`)

The command stays what the player drew (the arrow is a record on the task board, the line a `DrawnLine`:
lists, ink, level button and recall work on those). Who obeys is new: battle groups, each with a task of
the player's (`byPlayer`), which the force plan leaves alone.

| Command | Groups | Task |
|---|---|---|
| attack arrow | no units named: the nearest groups that are free for it (not tasked by the player, or on a command of his of a lower level), until they are worth 2 x the enemy known within 600 m of its tip, at least one (`forcePlanInput.sizeArrow`); units named: their groups (a group goes as a whole), where no command of his of a higher level holds them | `attack`, axis = the arrow, `opId` = the arrow's id, echelon 0 = nearest the tail |
| defence line (not wire alone) | one infantry group per 900 m (squads of the establishment x `lineSeatM`), the nearest first, at least the nearest one | `hold` on its own part of the line, facing the side it was drawn for |
| task in the groups panel | that group | as given; it ends a binding to an arrow or line |
| recall / cancel | the command's groups | task taken away; the force plan plans them again |

Two commands of the player want the same group: the one of the higher level keeps it; at the same level the
newer one gets it. The level button changes the level of the tasks (same task, new revision). An arrow is
done when all its groups report `done`, failed (`gone`) when it has no group left, `blocked` when all of
them are blocked, spent or cut. The directive is stored and read by the force plan: its kind (defend, fortify, contract: no operation is
begun), and the point or line named with it (`PlanInput.prefer`, `groups/directiveInput.ts`): for offensive
and advance the offered operation whose way in passes nearest the point is begun first; for the others the
stretches at the point or along the line are held in full before risk is taken elsewhere.
Engineers named to a line are recorded on it and the groups' works (`groups/groupWorks.ts`) build it; no
command of the old structure is refused any more. An arrow that names nobody takes groups up to 2:1 at its
tip and never more than half of the side's infantry and armoured groups (`ARROW6.maxShare`); its record carries
the ratio it has there (own worth : the enemy known within 600 m), shown on its plate with a warning under 1.6.

## 2. Axioms

1. **One owner per unit.** A unit belongs to exactly one mission; a mission to one operation; the HQ
   reserve is a mission. One function, `transfer(unit, mission, reason)`, is the only writer of the
   ownership fields (`frontId`, `opRole`, `taskId`, `spearhead`, sector membership, engineer duty, an
   AI order in `manual`); the loser is told. Priority between claimants is one table read by `transfer`,
   never the order in which planners run. `Unit.manual` is the player's direct order only.
2. **A goal is a contract.** It is validated when issued (reachable for that unit class, inside the
   order's success radius), it reports `ok / moved / unreachable / blocked`, and the issuer must handle
   the failure. A failed goal is never re-issued unchanged. The same holds one level up: an operation is
   validated when planned.
3. **One reflex ladder.** Every foot unit, crew and tank runs the same ladder whatever its mission. A
   mission supplies an intent, never its own reflexes, and no order bypasses the ladder.
4. **One estimate of each thing.** One strength estimate (units + works + terrain + supply), one place
   value, one protection table, one reachability service, one crossing model, one supply state. No second
   copy with its own constants.
5. **Hysteresis by construction.** *Withdrawn for the new command structure (`COMMAND6_AB`): there a decision is dropped by an
   event, never by a time (`ARCHITECTURE_6.md` 3.5 and section 5, rule 3).* In the old one: every switch has an enter and a leave value; commit thresholds differ
   from abort thresholds; operations, missions and group goals have a minimum life and change on an event.
6. **Suppression buys movement.** In contact nobody walks at an unsuppressed enemy; movement is fire and
   manoeuvre, and it ends in close assault or in one side breaking.
7. **What is simulated is what is drawn.** Squad combat state, supply state, pockets and supply lines
   live in the sim and the renderer shows that state.
8. **Numbers in tables, mechanisms behind switches,** shared names for shared meanings. A switch that
   has been off for a release is deleted with its code.
9. **An operation is planned with its supply.** It names the depot that feeds it and the route from
   there, it starts only when that route can carry what its force will use, it carries its supply point
   and its engineers forward, and it stops (culminates) when delivered / used falls below 1. Targets are
   valued by what they cut as well as by what they are.
10. **One movement arbiter.** A group move is one request: a route per unit class, the crossings on it,
    and passes at each crossing from one queue for all traffic in priority order (assault, reinforcement,
    engineers for that crossing first of all, supply, rear). A plan that needs more crossing capacity than
    exists in its time is refused or split before it is issued.
11. **Encirclement is connectivity.** Units are free; there is no hex to surround. A unit, a front or
    an arm is in supply when a trace exists from a source to it over ground the enemy does not deny. No
    trace is a pocket. The trace has three grades (open, interdicted, cut), is computed per area, never
    per unit, and is the only definition of "surrounded" and "rear cut" (`SUPPLY_DESIGN.md` section 5).

## 3. Operations and command

**As built.** The HQ think (`command.thinkHighCommand`, 5 s) runs in this order: home defence
(`homeguard.ts`), axes and operations (`sectorAxis.ts`), engineer road jobs, SECURE-REAR
(`rearTask.ts`), garrisons and occupations, stale units, directive, theatre (`theatre.ts`: one order per
front). Then every tick `drawnAxis.stepAxisTasks`, `roamHunt`, `exitBlock`, and every 2 s
`fronts.thinkFronts` (sectors and budget: their one caller since P1; rear guards and raids, economic and
rail raids, the doctrine pincer only where the HQ plans no operations, the parties of the axes, then per
front: recall, doctrine operation, spearhead, slots). The task board (`tasks.ts`) carries
`secureRear`, `occupy`, `axis`, `sector` (and, in progress, `reserve` and `operation`).

**To do.**
- **The task board becomes the operation list.** Everything that takes units is a mission under an
  operation. States: proposed, forming, ready, active, blocked, done, failed, with a reason.
- **Force budget.** One table splits the army into home, rear and economy, line (screens and local
  reserves), operational reserve and strike force, with floors and ceilings. Planners draw from their
  share, not from "whatever line squads are free". As built for the line only (`sectors.budget`,
  `attackForce`).
- **One chooser of objectives.** The HQ's operation planner chooses every attack objective. Fronts stop
  choosing their own (`fronts.nextTarget`, the theatre's attack orders, `sectorAxis.pickAxis` and the
  doctrine pincer are four choosers today).
- **The front is the executor of an attack mission.** An axis is not a list of per-unit orders: its force
  is a party with the front machinery (assembly and waves, mass on the axis, armour block, spearhead,
  crossing staging, supply point, commander). The operation gives it the phase line to reach; the party
  reports. See section 7.
- **Standing operations.** SECURE-REAR (as built), SCREEN-REAR (one picture of rear threat: raiders,
  infiltrators, roaming bodies, threats to supply links), DEFEND-CAPITAL.
- **The defender's ladder** (`defenceTable.ts`, in progress: detect, thicken, operational reserve,
  shoulders, counter-attack, trade space) is the phase logic of the hold-line and counter-stroke
  operations. Two additions: the counter-stroke aims at the **neck** of the enemy's corridor, read from
  the supply trace, and "trade space" also triggers when the trace of our own sectors is about to be cut.
- **Value and strength.** `placeValue(place)` = income + population + position + buildings + depot value
  + what holding it cuts. `strengthAt` = known units + works + terrain + supply state. Used by all.
- **Capture is part of the mission** (as built, `frontCapture.ts`, `captureTask.ts`).
- **Graded, not binary.** A sighting near a place raises the need of its mission; it does not turn it
  into one that sends nobody.

## 4. Combat

**Reflex ladder** (first that applies wins; identical for every mission; as built in `squadLadder.ts`
for foot and crews, except where section 7 says an order bypasses it):
1. survive: rout, break contact when broken
2. binding intent, inside survival limits (`mayHalt: never` on a deck; `holdUntil` on a post)
3. react to fire: nearest cover within reach, else go to ground; leave a beaten zone
4. react to armour: get out of the open, stand off, use close ground
5. fight from a position
6. move on the intent

**How the intent bends the ladder** (target. As built for units with an intent: `squadLadder.roleOf` takes the
row from the stance (assault: spearhead row; advance: line row; every other stance, march included: hold row);
`withdrawing`, `byBounds`, `standsFast`, `hurries` read may-halt, hold-until and tempo; the tank and fire columns
still come from the front or party through `frontref.assaultBound`. Units without an intent: `opRole` and posture):

| Stance | Presses | Tank and fire reflexes | Halts to fire | Leaves its place |
|---|---|---|---|---|
| march | no | cover, then on | no; breaks contact | freely |
| advance | yes, by fire groups | cover within the leash | by bounds | forward only |
| assault (arm of a pincer, storm wave) | yes | goes on while its own AT is near | bounds; never on a deck | forward only; a stalled group reports `blocked` |
| hold (screen, post, shoulder) | no | stays in its work; out of the open only | yes | never before `holdUntil`, except rung 1 |
| delay (rearguard) | no | as hold | yes | back one bound when the mission says, in turn |
| withdraw | no | as march | return fire only | to the new line |

**Squad combat state** (as built): `march, advance, fire, bound, assault, pinned, withdraw, broken`.

**Fire and manoeuvre** (as built, `fireGroups.ts`). Squads in contact with the same enemy form a fire
group of 3-4 with its MG: a base of fire and an assault element. The group commits together: the assault
element bounds only while the target is suppressed; it assaults inside about 30 m; the base shifts fire.
Timed bounds by unit id are replaced (they survive in `fireHalt.ts` for units outside the ladder).

**Positions, not slots.** Once in contact a squad's slot is only the anchor of a search for the best
position within tens of metres by cover and field of fire.

**Suppression, morale, close assault** (as built). A suppressed squad loses much of its output; a pinned
one almost all. Squads break at about half strength or under flanking fire, and withdraw. A close
assault inside about 30 m of a suppressed defender decides it.

**Supply state** (stage D, as built): the army's aggression falls with its share of STRETCHED and CUT units, a
front with half its units cut off starts no push, a party that culminates or loses its route halts and holds; rout,
fall-back and the walk home go to `supplyState.rearOf` (the pocket's middle when cut off). Not built: per-unit
stances (all-round hold when CUT, no `presses` when STRETCHED) and a `mayWithdraw` fall-back toward supply.

**Direction counts for everyone.** Flank and enfilade fire on foot troops is worth more; trench and
works protection is directional. **One protection table** (`protection.ts`, as built).

**Arms triangle** (targets for the balance pass at equal cost): infantry loses to tanks in the open and
beats them in close ground; a prepared AT gun beats a tank frontally and loses when flanked; artillery
suppresses hard and kills the dug-in slowly; an infantry attack fails at 1:1, succeeds at 2:1 with a
base of fire against field cover, and needs 3:1 or artillery against a trench.

## 5. Movement

- **One reachability service** (as built, `standPoint.ts`): `standPoint(unit, wanted, opts) -> { point,
  verdict, movedM }`. Every producer of slots and goals and `moveTo` itself use it. Bare
  `nearestPassable` is not a goal validator.
- **Goal status** (as built, `goalState.ts`): `moving | arrived | blocked | unreachable` with the reason.
- **Route choice by unit class through cost weights**; march or deployed is a property of the order.
- **Commitment.** Approach points, lane vias, flank waypoints and group slots change only on a real change.
- **One crossing model, one arbiter** (built, stage E; axiom 10; `crossingArbiter.ts`). A deck (bridge, pontoon
  or ford lane) has an approach, lanes (`ARBITER.lanes`: two on a bridge or a ford, one on a pontoon), a capacity
  from `crossingTable.ts` and **one queue** per bank with rows: player's order, falling back, an operation's party
  in its order, supply, the rest. `pass(unit, deck)` is `arbiterTick`, asked by the movement step for every unit
  whatever ordered it. The five deciders of 5.1 became: `crossingGate.ts` deleted (its hold areas live in the
  arbiter); `stormGate.ts` only says who is storming (the cap and clock are a row of `ARBITER.cap`);
  `crossingTraffic.ts` keeps the truck passes by need and asks the arbiter for the deck; `corridor.chooseBridge`
  reads the arbiter's queue; `column.ts` asks `mouthStop`. Planners read `crossingStatus`, `queueLength`,
  `capacityOf`. Still to do: `routePlan(group, dest) -> { routes by class, decks, timeToPassS, verdict }` when a
  mission is issued (today a party's order over the deck comes from its units' intents at the door).
- **Group moves.** An operation's assembly area, start line, route and march order are part of the
  attack mission. Order of march over a crossing: engineers for that crossing, assault infantry, armour,
  guns, supply. The plan is refused when `timeToPassS` exceeds the phase's time, or split over decks.
- **Waits time out.** Any wait (gate, column, halt) is visible to the owner and ends in `blocked`.

## 6. Where every planner goes

Keep = stays as it is. Mission = becomes a mission kind or its executor under an operation. Order: the
work package of section 8.

| Module | Today | Place in the spine | Order |
|---|---|---|---|
| `command.ts` thinkHighCommand, `directive.ts`, `strategyai.ts`, `warFocus.ts`, `press.ts` | HQ think, mood, directive, whom to press | HQ: war aims and budget. Keep; it stops dealing units itself | P2 |
| `tasks.ts` | task board | the operation and mission list | P1 |
| `sectors.ts`, `sectorTable.ts`, `sectorContact.ts`, `sectorLine.ts`, `squadFrontage.ts` | line, budget, posts | hold-line operation; sector = mission `screen`/`hold`. Keep; posts set the unit intent | P1 |
| `defenceTable.ts`, `defence.ts` (built) | threat ladder, reserve (core + lent rest), counter-attack | phases of hold line; counter-stroke operation | P1 |
| `sectorAxis.ts`, `hqOps.ts`, `pocketCommand.ts`, `drawnAxis.ts` | AI axes, pincer arms, shoulders, counter-strokes, holding attacks, probes, the relief and the pocket's party: parties with intents (P1, done); the budget of operations (`HQ_OPS`); the player's drawn axis is a party too (`DRAWN_AB.arrowParty`) | operation planner (where, what, when) + attack mission run by a party | P1 |
| `drawnLines.ts`, `drawnOrders.ts` | drawn defence line | player-made hold mission and build mission. Keep | - |
| `theatre.ts`, `theatreq.ts`, `frontops.ts`, `frontresponse.ts`, `compliance.ts` | fronts opened per axis, one order each, answers to the directive | fronts become parties of operations; target choice moves to the operation planner; compliance becomes the mission's `blocked(reason)` | P2 |
| `fronts.ts` planFront, `frontslots.ts`, `frontLineHold.ts`, `frontTiers.ts`, `armour.ts`, `pickets.ts` | slots, push or hold by local ratio, armour block | executor of attack and hold missions (the "how"). Keep; `nextTarget` and the push decision's own strength sums go | P2 |
| `frontAssembly.ts`, `frontSpear.ts` | assembly line and waves; spearhead | phases assemble and exploit of an attack mission. Keep as executors; any attack mission may use them | P2 |
| `doctrine.ts`, `doctrineai.ts`, `flankGoal.ts` | flank, pincer, infiltrate, siege per front | flank = a how of the attack mission; pincer merges into the pincer operation; infiltrate = raid; siege = siege operation | P2 |
| `storm.ts`, `stormGate.ts`, `duelStorm.ts` | capital siege and storm | siege operation (invest, prepare, storm, reduce); its strength forecast merges into `strengthAt`; the gate into the arbiter | P3 |
| `encircle.ts`, `exitBlock.ts` | settlements round the capital; exit posts | investment and block missions of the siege operation; targets come from the supply trace | P3 |
| `duelSweep.ts`, `rearTask.ts`, `captureTask.ts`, `rearSet.ts` | occupation parties | secure-rear and occupation operation. Keep; merge the sweep into it | P3 |
| `roam.ts`, `roamHunt.ts`, `infiltration.ts`, `zoc.ts` | hunts, rear screen, zone of control | SCREEN-REAR operation with one threat picture; `zoc.ts` keeps and feeds the denial field | P3 |
| `operations.ts`, `econwar.ts`, `railraid.ts` | rear guards on the convoy route, raids | guard-supply mission and raid operation; targets from `supplyNet` (not done in stage D: the API is there, `enemyFeedRoute`, `lossIfClosed`; `feedThreats` has its consumer, `sectorAxis.reopens`, which reopens OUR cut route) | E |
| `homeguard.ts`, `home*.ts`, `capitalGates.ts` | forecast (screened by the manned line), recall, home ring | DEFEND-CAPITAL operation. Keep; the guard is taken through `claim(u, 'home')` and marked by its role (no intent of its own yet); whole-front recall is still a front order | P2 |
| `cityai.ts` balanceReserves, `liftRide.ts`, `muster.ts` | reinforcements by need | HQ budget: reinforcement mission to an operation; none into a pocket | P2, D |
| `behavior.ts` decide, `squadLadder.ts`, `squadMind.ts`, `fireGroups.ts`, `closeAssault.ts`, `tactics*.ts`, `crewai.ts` | the ladder and the roles | Unit level. Keep; `runManual` goes under the ladder; role rows become stances | P1 |
| `fireHalt.ts` timed bounds, `roleFire.ts`, the `!LADDER_AB.on` branches | 5.1 rules beside the ladder; not retired in P1, and `fireHalt` now holds two readers of the intent (`byBounds`, `hurries`) | Retire after those readers move into the ladder | P2 |
| `movement.ts`, `nav*.ts`, `standPoint.ts`, `goalState.ts`, `reach*.ts`, `groupOrder.ts`, `formation.ts`, `march.ts` | movement | Keep | - |
| `crossingArbiter.ts` (was `crossingGate.ts`), `stormGate.ts`, `crossingTraffic.ts`, `corridor.ts` chooseBridge, `column.ts` | the one crossing arbiter and its callers | done (stage E): one door per deck, table `ARBITER`; `crossingTable.ts` stays the capacity table; `routePlan` for a group still to do | P3 |
| `convoy.ts`, `supply.ts`, `settlements.ts`, `capitalCutOff.ts` | trucks by need per front; stocks | Supply network (stage D, built: `supplyField`, `supplyNet`, `supplyMission`, `supplyState`, `supplyBudget`). Supply point per mission, along the route; `supply.rebuildSupply` and the per-front convoy code deleted; capital cut-off is the trace ORed with the 5.1 band rule (SUPPLY_DESIGN 5.10) | D done |
| `engineering.ts`, `engineerJobs.ts`, `engineerDuty.ts`, `breach.ts`, `pontoon.ts`, `demolition.ts`, `bridgeRepair.ts`, `transportjobs.ts` | one ranked job list | build and route-open missions; jobs of an operation rank above rear work. Keep the list | P1, D |
| `tankDesant.ts`, `transport*.ts`, `rail*.ts` | lifts | movement services. Keep | - |

## 7. As built: where the layers do not fit (audit of 2026-12-23)

1. **An axis order bypasses the ladder.** The axis gives each unit `manual` move and attack-move legs
   (`drawnAxis.assemble`, `advance`). `behavior.decide` returns at `runManual` before retreat, rearm,
   muster, engineer duty and `climb`. So an axis force has no fire groups, no close assault, no tank or
   shell reflex, never falls back to recover or to rearm, and resumes its leg alone after a rout. Foot
   advance by the 5.1 timed bounds. Its engineers can never breach (`breach.fit` wants `!u.manual`).
2. **Two attack machines.** The front planner still attacks with the rest (`fronts.planFront`: push by
   local ratio, assembly, spearhead, storm), toward an objective chosen elsewhere, and counts the axis
   units in its own strength (`strengthOf(units)`).
3. **Ownership is a convention.** Fifteen modules write `opRole`; six write `spearhead`; sector membership
   is two WeakSets; an axis is found by comparing destinations. Others must remember `!u.manual`,
   `!onScreen(u)`. Reserves are `onSector` but not `onScreen`, so hunts, raids, spearheads and the home
   guard may take them. `sectors.leaveSector` has no caller.
4. **The sector's intent does not reach the squad.** `squadLadder.roleOf` reads the front's posture: a
   screen squad of a pushing front `presses` and bounds forward off its post; a sector that falls back
   in order moves the post, and a squad in contact stands and fights where it is.
5. **No operation checks its route or its crossings.** `pickAxis` scores straight-line distance and
   known strength; `openAxisTask` validates with `nearestPassable`; a blocked axis is noticed after
   120 s without progress and recalled at 180 s.
6. **Supply and operations exchanged almost nothing** (list in `SUPPLY_DESIGN.md` section 5.1; what stage D
   changed is in its 5.10). The seams now: `supplyLines.ts` (routes on the network), `supplyState` (`supplyVerdict`,
   `supplyGivesUp`, `feedHit`, `feedThreats`, `rearOf`, `cutAt`), `supplyField.pocketsOf`.

**State after package P1 (2026-12-24).** Items 1, 3 and 4 are closed (intents under the ladder; `transfer` /
`takeable` / `claim` with one priority table, `leaveSector` called from the release hook, an audit counter asserted
0 in `tests/ops60.test.ts`; every intent field has a reader). Item 2: the axis force is now a party planned by
`fronts.planFront` itself (`drawnAxis.planParties`, `fronts.planParty`) and is not counted in its home front's
strength; fronts do not attack while an operation is alive (`sectorAxis.frontMayAttack`), but when none is alive the
old choosers (`theatre.attackNext`, `fronts.nextTarget`) still pick objectives, and sieges, the finish offensive and
counter-strikes stay with the front machinery. Item 5: `sectorAxis.routeContract` (route per unit class, crossing
capacity, arrival time) refuses or shrinks a plan when it is made. Item 6 is unchanged but for `neck.ts` (one
corridor function for both sides) and `supplyLines.feedLossAt`. Not measured: the effect of the one chooser on whole
games (only the command lab was run).

**Compatibility review before stage D (2026-12-24, read of the code; nothing was run).** Confirmed: every writer
that *takes* a unit (`opRole`, `spearhead`, a task) asks `claim` first; no AI path writes `Unit.manual`; the party
is off the roll and out of its home front's strength. Open, in the order they matter to stage D:
1. **Engineers are outside the door.** Works jobs (`structures.assignJob`) and duties (`engineerDuty.ts`:
   demolition, pontoon, breach) are two registries `takeable` does not see. Raids (engineers first), garrisons,
   occupations, spearheads, axes and the home guard can take an engineer on a duty, and the duty hook
   (`behavior.decide`, before the ladder) then keeps it, so the taker is one short and is not told;
   `demolition.fit` / `pontoon.fit` take any engineer within 2,200 / 2,600 m whatever mission or role it has.
2. **A party is supplied as its home front.** (Closed in stage D: a party, a reserve, a detachment and a battery
   are missions of their own with a supply point on their feed route; `convoy.needs` and `supplyPoint` are deleted.)
3. **The route contract sees standing crossings only.** A vehicle class with no way is left out before the axis
   exists; `pontoon.planAxisPontoons` then sees a foot-only force and orders no bridge. Capacity is one deck's
   squad flow whatever the crossing (a fordable stretch has a deck every 80 m); shoulders and counter-strokes are
   opened without the contract. Tracked long routes run on the 15 degree shared grid (`march.ts`), the contract
   measures on the class's own grid.
4. **Parties are not counted round a capital.** `pickAxis` may aim a party at an enemy capital;
   `encircle` (`maxAssaultFronts`), `press.massesOn` and `stormGate` count `f.fronts` and the unit's home front.
5. **Second owners left.** `command.assignGarrisons` garrisons a threatened town a sector already holds;
   `homeguard` values a front by `frontId` (sector and party units it cannot recall included); the reserve marks
   its roll by direct writes of the sector sets (`defence.ts`); the player's engineer orders (drawn line,
   charges, pontoon) do not call `playerTakes`.
6. **Demolition and own operations.** `attackOver` tests the straight axis within 500 m, not the route the
   contract chose; `onlySupplyRoute` reads the trucks' current paths and places within 1,200 m, not `supplyLines`.
7. **Report.** Collapse deaths are booked (`collapse`); a sunk pontoon credits no side; units removed when a side
   is eliminated are not booked; there is no prisoner or surrender cause.
8. **Wire.** The reachability service has no wire or minefield test; a drawn line of template `wire` is manned
   (`man: true`), so its sector stands on the wire itself.

**After the review (2026-12-24, same day).** 1: closed (`holdWorks`; engineers at work are `works` / `crossing` in
the priority table; bridge repair and road jobs take free engineers only). 3: closed but for one thing: shoulders,
the pinning party, exploitation and counter-strokes go through `routeContract`; a ford is priced by its decks; a
vehicle class with no way is phased behind an ordered pontoon (`keepContract`, `followUp`); the tracked long-route
grid takes its slope from the unit table (`march.longRouteSlopeDeg`). Open: the deck's time is a table number
(`AXES.deckS`) reported with the contract, not the engineers' real travel and building time, and it is not added to
`arriveMaxS` for the waiting vehicles (they are given up after `AXES.deckMaxS`). 4: closed by not
aiming HQ axes at capitals (`AXES.capitalClearM`). 5: garrisons skip a town a manned sector holds
(`sectors.sectorHolds`); the home guard does not count mission units in a front's value; the player's engineer
orders call `playerTakes`; open: the reserve still marks its roll by direct writes of the sector sets. 6: closed
(`attackOver` reads `Task.route`; `onlySupplyRoute` reads `supplyLines.feedRoute` on maps with roads). 8: closed
(`standPoint.inOwnObstacle`; a drawn `wire` line is not manned); trench bays are not checked against wire. Item 1
of the list at the top of this section is closed for the player's arrow too (`DRAWN_AB.arrowParty`). 2 and 7 are
stage D's. Tests: `tests/ops60.test.ts`, `tests/ops60b.test.ts`.

**After the operations-budget round and the stage D review (2026-12-24).** Axiom 1 (one owner): the free force of
a holding front is no longer outside the door: it is the reserve's rest (`reserveLent`), a sector's support, or an
operation's; `OWN_COUNT.takenWithoutTransfer` is asserted 0 in the new tests. The reserve no longer writes the sector
sets (only `transfer` does) and neither `defence.ts` nor `sectors.ts` keeps a module flag for its own writes (the
release reason says so: `reserve`, `sector`, `struck`). `Task.defensive` has one writer (`tasks.setHold`). The works
clock is set by `sim.step`. Axiom 2 (one chooser): holding attacks, probes and the relief are opened by
`thinkAxes` only; the fronts still choose between two operations of the HQ (`frontMayAttack`), which is the open
part of P2. Contracts: holding attacks, probes, the relief and grown shoulders go through `routeContract`. Open:
the home guard is a claimant with a role, not a mission with an intent; a pushing front's units have no mission
record; counter-strokes still form at far tails; the party planner fights what stands in its way (an arm does not
pass a body to close behind it); no operation reopens a cut feed route (built in the round after: `sectorAxis.reopens`). Tests: `tests/ops60c.test.ts`.

**After the ground-taking round (2026-12-24, later).** Closed from the list above: the party planner fought what
stood in its way (now `frontai.partyAnchor`: the contact on its way only, and `sectorAxis.bypasses`: a waypoint round
a body under the plan-time contract, a screen left on it; `bypassTable.ts`), and no operation reopened a cut feed
route (now `sectorAxis.reopens`, the one consumer of `supplyState.feedThreats`). Axiom 2 (one chooser): the bypass,
the screen, the carry-on of a main effort, its re-aiming and the reopen party are all opened by `thinkAxes`; none
of them takes a unit except through `transfer` (the screen's units are released by their arm first, because one
mission does not take from another of its own rank). Axiom 7 (contracts): the waypoint, the carry-on and the
re-aimed axis go through `routeContract`. A fix to a rule that was never written down: the front planner writes a
party's `mode` only in contact, so a party kept `hold` after its contact was gone; `planParties` now sets it before
each plan (`advance` when there is no contact). Still open: the home guard is a claimant with a role; a pushing
front's units have no mission record; counter-strokes form at far tails; the trailer of a duel has no operation of
its own by default (see docs/LABS.md for the numbers). Tests: `tests/ops60d.test.ts`.

**After the pace round (2026-12-24, last).** Axiom 3 (a decision holds until something changes): three writers
changed a party's decision every few seconds with nothing changed on the ground. The neck's reader measured to a
planned point and so undid the push it had just allowed (now to the body: `sectorAxis.bodyHead`); the party's slots
followed the control map's contact segment (now a block with kept places: `frontslots.partyBlock`); a support
weapon lost its sector whenever its front's planner read `push` and its seat was its rank by id (now tenure and kept
seats: `supportPosts.keeps`, `SectorBoard.supSeats`); a held reserve laid all its posts again whenever its roll
changed (`HQ_OPS.reserveKeepsPosts`). Axiom 8 (one table): what holds an assault back reads one figure
(`hqOps.BOLD`). Axiom 7 (contracts): the contract's classes are the navigation's own (`riverProfile.wadesFords`,
`tow.ts`), and an `ok` route that stops short is not a way. Stage E 4.3 is built (`supportPosts.ts`). Whole-war round
(2026-12-24): what stops a side's own attacks is weighed against its whole army (`defenceTable.pressLevel`, the
fronts read it too; `HQ_OPS.homeAlarmShare`), an AT gun has one holder at a time across sectors and axes
(`SUPPORT.oneHolder`), the grand envelopment is a first version (`envelop.ts`; V6_DESIGN 3.5). Where a
crew stands has one owner: the mission gives the post, the crew its own place near it (`crewHold.crewStand`). Still
open: `homeguard.ts` adds a refused unit to its guards; the grand envelopment. Tests:
`tests/support60.test.ts`, `tests/review60.test.ts`.

## 8. Order of work

Round 5.2 part 1 (done): reachability service and goal status; slots on reachable ground; occupy and
front missions as contracts; SECURE-REAR with its own force; the single ladder for errand squads and
crews; squad combat state; fire groups; suppression, break and close assault; direction lanes on decks.
6.0 stages A-C (done or in progress): crossing table and truck traffic; sectors, budget, axes, drawn
orders; rivers, pontoons, demolition, engineers' job list; the defender's ladder.

| Package | Content | When |
|---|---|---|
| P1 | `transfer` and the owner field (axiom 1); `UnitIntent` with stance, may-halt, hold-until; axis force under the ladder (no AI use of `manual`); sector and reserve intents reach the ladder; operation type on the task board with plan checks for route and crossing time (done 2026-12-24). Not done: retiring the code beside the ladder; engineers through the door (review item 1) | before stage D |
| D | supply network, trace and states; the query API; supply point per mission; pockets (built: `SUPPLY_DESIGN.md` 5.7 to 5.10). NOT built in stage D: operations planned AGAINST the enemy's supply and guard-supply missions (the API exists; the one consumer so far is `sectorAxis.reopens`, which reopens our own cut route), fuel and throughput (step 2) | stage D; the rest stage E |
| P2 | one chooser of objectives; fronts as parties of operations; force budget for every planner; one strength estimate everywhere (the copies listed in `V6_DESIGN.md` 3.1) | with stage D, after its step 1 |
| P3 | the one movement arbiter; siege operation from storm, duel storm, encircle and exit block; SCREEN-REAR from hunts and infiltration | stage E |
