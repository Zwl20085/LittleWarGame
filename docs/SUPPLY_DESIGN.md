# Supply design: resources, supply network, the arms and the AI (5.2 and after)

Status: settled (owner, 2026-12-23: Plan B, defaults as in section 6; numbers to be tuned in the lab).
Implementation starts at stage D of `V6_DESIGN.md` section 7; stage A's traffic table is read by step 2.

Written against commit 194baea (movement goals, on top of release 5.1.0 at 5db401f). Other 5.2 work was
uncommitted in the tree while this was written (command tasks, trench levels, battle lab), so citations
name a file and a symbol where the file was changing. Background and evidence: `.probe/5.2/audit/economy.md`.

Every number is marked: **(R)** read from the code or tables, **(A)** arithmetic from them,
**(P)** proposal, a starting value for the lab.

## 1. Purpose and fixed decisions

The owner, after playing 5.1.0: the resource and supply system needs a full upgrade, and the relation
between tanks, artillery and infantry needs a numeric adjustment that takes resources and supply into
account. The owner chose option B of the audit: a supply network with depot heads.

The design makes three things true that are not true now:
- where a unit is, relative to roads and towns it holds, changes how it fights;
- shells and fuel cost something, so a bombardment or an armoured drive competes with new units;
- tanks, artillery and infantry differ in upkeep, not only in price.

Kept from earlier decisions:
- All land units come out of the capital. Truck lifts are allowed. No forward production of land
  units; ships are produced at ports and aircraft are based at airfields (`V6_DESIGN.md` section 5).
- No time limit and no collapse rule. A war ends when one side holds every capital.
- The unit cap stays tied to performance.
- War is driven by territory. Losses matter, resources are scarce.
- Town stocks and production places, economy buildings, engineer-built zones, roads and rail all stay.
- Armoured assault must stay worth doing (3.0.2 made tank ammunition cheap for this).
- The player can do nothing and watch: every part of this has an automatic mode.
- Orders stay at the level of one directive and an axis.

## 2. The model

```
 settlements, buildings, zones          capital labour (P, M, L sliders)
        |  P, M income                          |
        v                                       v
   faction stock P, M  --- M pays for ---> SUPPLY intake (SP) at the capital
        |                                       |
        |  units, works, upgrades               |  road / rail links, open or cut
        v                                       v
   production at the capital           DEPOTS: linked towns and cities (stock in SP)
                                                |
                              depot radius      |      trucks
                                                v
                                   units and works: ammo (step 1), fuel (step 2)
                                   state: FULL / STRETCHED / CUT
```

### 2.1 Resources

| Resource | Comes from | Buys | Source |
|---|---|---|---|
| P manpower | capital, settlements, recruit offices, zones | units, works, repair of squads | R `sim.ts` economySecond |
| M munitions | capital, settlements, factories, zones | units, works, upgrades, repair, **supply (new)** | R, P |
| SP supply | bought with M as it enters a stock | ammunition and fuel | P |

1 SP is today's cargo unit: a full load of a unit is its `supply_demand` in SP (R `units.csv`).

**Settlements are the resource points.** A village, town or city pays P and M while owned, uncontested
and on connected ground; towns and cities also hold stock and can be depots (R `settlements.ts` initPlaces).

**Industry and manpower types.** Generated maps mark settlements alternately `industry` or `manpower`
(R `mapgen.ts:427`), and territory mode discards the result (R `sim.ts` economySecond, `nodeBonus`). Give the mark an effect:

| Type | P income | M income |
|---|---|---|
| industry | x0.85 (P) | x1.30 (P) |
| manpower | x1.30 (P) | x0.85 (P) |

The map label shows the mark. The unused `economy.node_*` values and `nodeBonus` stay only for maps
without settlement kinds.

### 2.2 Intake: how SP enters the network

Per faction, per minute, at scale 36:

| Part | Amount | Paid | Mark |
|---|---|---|---|
| Base | 108 (`logistics_base` 6 -> 3, x 36; 216 today) | free | R, P |
| Labour share L | 1,080 x L-share (216 at 20 %) | M | A |
| Each depot building | +72 (`fill_per_min_k` 6 -> 2) | M | P |

- Price: **0.5 M per SP** (P), taken once, when SP enters a stock. Nothing is paid on drawing.
- Paid intake never takes more than 30 % of the current M income (P), and never digs into the reserve of a
  protected production order (`availableM`, R `production.ts`).
- With no M, intake falls to the free base. Nothing else happens.
- The free base exists so that a side with no M cannot lock itself out of the war.
- An encircled capital keeps today's rule: intake at 40 % (R `capitalCutOff.ts`). On a small map the ring of its exits is at most a third of the way to the nearest hostile capital, and the rule ends when somebody of the side stands on an open exit.
- Stock caps stay: capital 1,440, city 720, town 360 SP, depot building +504 (A, R `stock_cap_k`).

### 2.3 Links and depots

The network is `world.transport.roads` (R `roadnet.ts` RoadNet: settlement, junction and bridge nodes,
edges with length) plus the rail lines (R `transportstate.ts` RailLine).

A road edge is **open** for faction F when all of these hold, re-checked every 2 s:

| Test | Rule | Mark |
|---|---|---|
| ground | no 40 m run of hostile-owned ground along it, sampled every 20 m | replaced by the trace of stage D (`supplyTable.ts`, `SUPPLY_NET`; 5.2). The two old keys are gone from `rules.json` |
| blocker | no hostile armed squad within 30 m of the road for 10 s with no friendly within 60 m | P |
| bridge | no destroyed bridge node on it (`RoadNet.isBlocked`) | R |

A rail line is open when it is not `cut` and its `owner` is F (R `rail.ts` railSecond).

A **depot** is the capital, or an own uncontested town or city reachable from the capital over open edges.
An unlinked town is not a depot: it takes no intake, but the stock left in it can still be drawn.
Intake is shared between depots as `stockSecond` does now (capital x2, distance efficiency, burst limit;
R `settlements.ts`). A captured town's stock is lost, as now.

A front's **railhead** is the depot nearest the front's anchor. It is what the AI plans around and what the
overlay highlights.

### 2.4 Delivery

Two ways, both existing: standing inside a depot's draw radius (200 / 130 / 100 m, R `draw_radius_m`), or
a truck within 80 m (R `truck_handover_radius_m`). Trucks load only at depots. A unit walks back to refill
only if a depot is within 600 m (P, today 2,200 m); farther out it waits for a truck.

### 2.5 The three states

`d` = straight-line distance to the nearest depot that has a supply trace to the unit's ground (section 5.2;
this replaces the first draft's straight-line pocket test).

| State | Enter | Leave | Mark |
|---|---|---|---|
| FULL | d < 550 m, or a loaded truck from a depot within 180 m | d > 650 m and no such truck | P |
| STRETCHED | neither FULL nor CUT | | |
| CUT | d > 1,300 m, or no depot passes the pocket test | a depot within 1,150 m passes it | P |

- A change needs its condition to hold for 10 s (P). CUT penalties start after a further 30 s of grace (P).
- Scale check: generated maps are about 3.4 x 2.2 km to 3.6 x 3.6 km, with towns and cities roughly 560 m
  apart (A `mapgen.ts`). A front one town ahead of its depot is FULL, two ahead is STRETCHED.

| Effect | FULL | STRETCHED | CUT (after grace) | Mark |
|---|---|---|---|---|
| refill rate | x1 | x0.5 | none | P |
| fire interval, foot, MG, AT, tanks | x1 | x1 | x1.25 | P |
| fire interval, mortar | x1 | x1.25 | x1.5 | P |
| fire interval, howitzer | x1 | x1.5 | x2 | P |
| move speed, foot and towed | x1 | x1 | x0.85 | P |
| move speed, vehicles | x1 | x1 | x0.7 | P |
| morale regain away from the capital | yes | yes | none | R today's rule, P mapping |
| squad and vehicle repair by truck | yes | yes | none | R, P |

- The state multiplier and the existing low-ammunition multiplier (x1.25 / x1.6, R `supply.low_*`) do not
  stack: take the larger.
- Empty is empty: no firing (R `combat.ts`). From step 2 a vehicle without fuel cannot move; it still fires.
- No attrition and no surrender (surrender in a closed pocket is open question (e), section 6).
- The state speed factor replaces today's x0.7 for a vehicle without ammunition; they do not stack.
- **Infantry, MG and engineers live off towns:** inside an own settlement they regain 0.4 % of a load per
  second up to 40 % of a load, in any state (P).
- `u.supplyRatio` carries the state (FULL 1, STRETCHED 0.5, CUT 0). The morale test becomes `>= 0.5`.

### 2.6 Works and trench levels

Built-in works (MG nest, casemate, cupola, gun fort; `beltWorks.ts`) have fixed crews. Fixed units regain
1.2 % of a load per second from nothing (R `supply.ts` supplyTick). Under continuous fire that holds a nest
MG to about a third of its rate (A: 0.012 / 0.035 per 1 s shot). Replace it:

- A built-in work has a magazine of 6 unit loads (P) and the state of the ground it stands on.
- FULL: refills from its depot's stock as fast as it fires. STRETCHED: half that. CUT: magazine only, fire
  interval x2.2 (R `belts.crew.unsupplied_interval_mul`), then silent.
- `beltTable.beltSupplied` is already the single place that decides this: its body becomes "state != CUT".
- Squads garrisoned in works never walk to refill (R `settlements.ts` rearmDuty), so they use the same rule.

So a fortified zone near its own depot is a wall of fire, and one that is cut off falls silent in minutes.

### 2.7 Step 2: fuel and throughput

**Fuel.** Tanks get a second gauge, `fuel` 0..1, filled from the same SP and by the same delivery. It burns
by distance driven. Trucks, trains, lift trucks, towed guns and foot use none, so supply cannot deadlock.

| Tank | SP per km | full tank (4 km) | driving per full tank | Mark |
|---|---|---|---|---|
| light | 0.5 | 2.0 SP | about 2.7 min | P, A |
| medium | 0.8 | 3.2 SP | about 3.3 min | P, A |
| heavy | 1.3 | 5.2 SP | about 4.6 min | P, A |

Times use road speed `speed_mps` x 3.0 x 1.8 (R `move_speed_scale`, `tempo_move_multiplier`).

**Throughput**, SP per minute at scale 36. Map roads have no road classes, so there is one value for them.

| Link | Capacity | Mark |
|---|---|---|
| map road edge | 600 | P |
| engineer-built road edge | 300 | P |
| through a bridge node | 400 | P |
| rail line | 1,200 | P |

Rule: build the widest-path tree from the capital. Each depot asks for its intake. An edge whose downstream
requests exceed its capacity scales all of them by capacity / requests. Today's rail stock transfer (108
SP/min per line, R `stockTransfer`) is then dropped.

## 3. The arms

SP per minute. Idle use is zero for every arm. "Now" is today's arithmetic (R tables, x2.5
`ammo_cost_multiplier`); "new" is the proposal (P). Fuel applies from step 2 only.

| Unit | moving | firing now -> new | load (SP) | firing time new | table change (P) |
|---|---|---|---|---|---|
| infantry | 0 | 0.75 -> 0.5 | 1 | 120 s | rifle `ammo_cost` .010 -> .0067 |
| engineer | 0 | 0.90 -> 0.6 | 1.2 | 120 s | engineer_rifle .010 -> .0067 |
| MG | 0 | 2.63 -> 2.0 | 1.5 | 45 s | mg .014 -> .0107 |
| AT gun | 0 | 1.5 -> 1.5 | 2 | 80 s | none |
| mortar | 0 | 2.0 -> 3.0 | 2 -> 3 | 60 s | `supply_demand` |
| howitzer | 0 | 2.67 -> 5.0 | 4 -> 6 | 72 s | `supply_demand`, shell .040 -> .050 |
| light tank | fuel 0.73 | 0.64 | 3 | 283 s | none in step 1 |
| medium tank | fuel 0.98 | 0.75 | 4 | 319 s | none in step 1 |
| heavy tank | fuel 1.14 | 1.1 | 6 | 327 s | none in step 1 |
| supply truck | 0 | 0 | carries about 51 | - | none |
| nest MG, cupola | - | 3.15 (A) | magazine 9 | about 3 min | new: magazine |
| casemate, gun fort gun | - | 1.5 (A) | magazine 12 | 8 min | new: magazine |

| Unit | STRETCHED | CUT |
|---|---|---|
| infantry, engineer | slower refill only | slower fire and march; lives off towns |
| MG | runs dry between trucks | as foot; 45 s of fire in hand |
| AT gun | slower refill only | slower fire; cannot reposition quickly |
| mortar | fire x1.25 | fire x1.5 |
| howitzer | fire x1.5: it wants a prepared road or rail head | fire x2, then silent in about two minutes |
| tanks | slower refill; step 2: the drive home costs the fuel | slower; step 2: stops dry and stands as a gun |
| truck | - | cannot load; flees as now |
| works, levels 2-4 | half refill | magazine only, then silent |

Intended character: **infantry** is cheap to keep, holds ground and takes over when armour outruns supply.
**Tanks** break through and are limited by reach. **Artillery** decides fights and is hungry, so it moves
up with the railhead.

Demand check (A, P): 300 rifle squads firing = 150 SP/min; 14 howitzers = 70; 100 medium tanks driving and
firing = 173. Together 393 SP/min in step 2. The free base covers 108, so 285 are paid: about 140 M/min.
A mid-game M income is of the order of 1,200/min (A: capital, 8 towns, 2 cities), so supply takes about 12 %.
In step 1 (no fuel) the same army asks 295 SP/min, about 95 M/min or 8 %. Intake at a 20 % labour share is
324 SP/min before depot buildings, so a fight this size needs depots or a larger share.

## 4. Economy fixes that come with it

| Problem (audit) | Fix | Mark |
|---|---|---|
| Buildings pay at scale 36 and cost at scale 1: a factory repays in about 80 s | multiply building cost by army scale x income factor x `econ.cost_scale_mul` 0.4: factory about 290 P + 780 M, repaid in about 6 min | A, P |
| Same for zones | `econ_zones.cost_scale_mul` 0.25: level 1 repays in about 6 min, all three levels together in about 8 min | A, P |
| Upgrades, works, units | unchanged in this design; the balance pass owns unit prices | |
| `supply.rebuildSupply` has no caller | delete. It meant relay chains of trucks, hostile cuts and priority for the main front and large fronts. Its cut test and `allocateSupply` move into the new network | R |
| Front tier `supply_weight` does nothing | use it to rank truck destinations and depot draw | R, P |
| Node types overwritten | section 2.1 | |
| Damaged buildings and zones never heal | own, uncontested, no enemy within 150 m for 30 s: +1 % of max hp per second; a full repair costs half the M price; a ruin is rebuilt as now | P |
| Demand forecast counts 72 / 36 / 36 slots | count the slots the faction really has (`slotsFor`) | R `sim.ts:231` |
| A recovering unit accepts a truck without an engineer and then does not heal | one test for "repair point", used by both | R `behavior.ts:42`, `supply.ts` |

**Rear settlements.** The command layer is building a SECURE-REAR task with real squads
(`docs/archive/AI_DESIGN.md` section 3; since 2026-12-25 `groups/rearAnswer.ts`). This design relies on it and adds nothing:
a place pays once it is taken. An alternative is in section 6, question (d). It is not approved.

## 5. How command, combat and movement use it

Front, operations and supply are one coupled system (`docs/COMBAT_MOVEMENT.md` axioms 9 and 11). `supplyField.ts`
owns the denial field, the trace and the pockets (one field per subject and viewer, rebuilt every 2 s), `supplyNet.ts`
the routes read off it, `supplyMission.ts` the bodies that are fed, `supplyState.ts` the state of units and works; everyone reads them and
nobody keeps a second copy. This section was rewritten on 2026-12-23 after an audit of the tree at stage C.

### 5.1 As built: what supply and the planners exchange today

How supply reaches a front: `convoy.ts` sends trucks by outstanding need **per Front** (`pickDestination`),
to a supply point 110 m behind `Front.front` on the straight line to the capital (`supplyPoint`), kept
clear of crossing mouths; units also draw inside a stock's radius (`settlements.drawSecond`) and walk back
to rearm (`rearmDuty`). Being cut off means: a capital whose ring exits or encirclement band are lost
refills at 40 % (`capitalCutOff.ts`); a place off own ground takes no intake (`sim.inSupply`, a test of
the one point); a unit no truck reached for 90 s has `supplyRatio` 0 and regains no morale in the field
(`convoy.ts`, `morale.ts`). `pocket.ts` is about closed yards between houses, not encirclement. A broken
squad that steady hostile foot gets to surrenders and counts as prisoners (`squadMorale.caughtBroken`, reach:
`routTactics.captorOf`; with `ROUT_AB.surrender` off it is cut down); so does a sealed pocket (`supplyState.ts`).

**Corrections of 2026-12-24 (stage D, steps 1 and 2 built).** Three statements of the table below were false when
written and are struck here: (1) an axis force DOES rearm (the "returns before `rearmDuty`" row: AI parties do go
back to a truck or stock); (2) `tasks.TaskReason` HAS `noSupply`, `culminated` and `cutOff` (`supplyState.judgeParties`
sets them since step 3); (3) own-feed checks partly exist (`supplyLines.feedLossAt`, `distToRoute` on `enemyFeedRoute` in
`sectorAxis.ts`, `defence.ts`). And rows that steps 1 and 2 changed: convoy destinations are now MISSIONS (front,
sector group, party, reserve: section 5.7); `sim.inSupply` is the trace (a town inside a pocket takes no intake);
there is one writer of `supplied`.

| Where the two should exchange data | Today |
|---|---|
| Convoy destinations | per Front only; a sector, a reserve or an axis force is not a destination, and an axis force keeps its old front's supply point up to 1,300 m behind it |
| Rearming of an axis force | never: its order returns before `rearmDuty` (`behavior.decide`) |
| Choice of an attack objective (`sectorAxis.pickAxis`, `fronts.nextTarget`, `theatre.ts`) | distance and known strength; no feed, no reach, no depot value |
| Operation states | no reason `noSupply` or `culminated` in `tasks.TaskReason`; an axis is `blocked` only by lack of progress |
| `strength.strengthAt`, sector threat and desired strength | no supply term |
| Enemy supply | `encircle.ts` takes settlements round a capital; `railraid.ts`, `econwar.ts` and `operations.ts` raid by their own target lists; nothing asks what a cut would starve; a field army is never cut off on purpose |
| Own supply lines | `operations.ts` posts rear guards on the convoy route; no sector or rear task knows which bridge or junction feeds it |
| Defender's demolitions (`defenceTable.threatAsksDemolition`) | a bridge near a threatened sector is prepared; nobody asks whether it is our own feed |
| Fall-back lines (sectors, the ladder's "trade space") | scored by bays, river and places; not by which depot feeds the new line |
| Engineers (`engineerJobs.ts`, `transportjobs.ts`) | ranked by kind of job, not by the front or axis that needs the link |
| Reinforcements (`cityai.balanceReserves`, `liftRide.ts`) | by need; also into a cut-off front |
| Rout (`tacticsFallback.routPoint`) | toward the capital, through whatever stands between |
| Stock intake of a town inside a pocket | still filled: the test is the town's own cell |
| `compliance.ts` `ammo_risk` | the one planner input that reads ammunition |

### 5.2 The supply trace: how free units are surrounded

Units are free, so "surrounded" and "rear cut" cannot be adjacency. They are **connectivity**: is there a
way from a source to this ground that the enemy does not deny?

**Denial field**, per faction F, on the 32 m holdings grid (`sectorLine.placeMap`, about 12,600 cells on
the largest map), rebuilt every 2 s, factions staggered over ticks. Each cell is one of:

| Grade | Rule | Mark |
|---|---|---|
| denied | impassable for foot; or owned by a hostile side in the control field (`frontline.ts`); or within `zoc_m` of a known hostile unit that holds ground (`zoc.holdsLine`) | R, P |
| under fire | within 0.8 x weapon range (rifle about 90 m, MG more) of a known hostile armed unit, or inside a hostile sector's stand line reach | P |
| free | the rest | |

Only known enemy units are stamped (`world.knows`), so fog matters. Cost: one stamp of a few cells per
known hostile unit, about 40,000 cell writes for 1,250 units.

**Two traces from the same field**, both from the sources (the capital and every depot that holds stock):

- **Ground trace** (foot, tracked): a widest-path flood over cells that are not denied. First a chamfer
  distance to the nearest denied cell, then a maximin flood from the sources. Per cell it leaves
  `neckM` (twice the smallest clearance on the best way to it: the width of the neck of its corridor),
  `neckAt` (where that is), `viaFire` (the best way passes under fire) and the source reached. Two passes
  and one flood over the grid per faction per 2 s.
- **Road trace** (trucks): the open-edge test of section 2.3 on the road graph, with one more edge state:
  `interdicted` when any sample of the edge is under fire. A truck route is the widest open path in
  section 2.7's tree.

**Three grades**, for an area (a sector, a front, an axis corridor, a place), never computed per unit;
a unit's value is one array read at its cell:

| Trace | Rule | Effect |
|---|---|---|
| open | ground `neckM` >= 250 m (one sector, P) and a road route with no interdicted edge | none |
| interdicted | a route exists, but the neck is narrower than 250 m, or the only road route has an edge under fire | link capacity x0.5 (P); trucks cross only with a pass and fall back when shot at (as now); the area cannot be better than STRETCHED |
| cut | no ground route, or no road route and no depot inside | CUT (section 2.5) for everything in the area; the area is a **pocket** |

This replaces the straight-line pocket test of section 2.5 (`d` stays the distance to the nearest depot
**with a trace**), so a river or an enemy sector between a unit and a depot counts. The capital cut-off
rule becomes the case "the capital's component has no other depot". A town in a pocket is a depot of the
pocket only: it takes no intake and its stock runs down.

**Pocket** = a connected component of F's non-denied ground that holds F's units and no linked source.
`Pocket { id, outline, units, strength, stockSp, minutesOfFire, since, sealQuality, gapAt, reliefFrom }`.
**Seal quality** = share of the component's boundary that is denied (not merely under fire). A ring of
free units leaks, and the game says so: with a seal below 1 the ground trace is `interdicted` rather
than `cut`, foot units may still walk out through `gapAt`, trucks may not, and the pocket shows its gap.

**A spearhead** is the same thing seen early: the corridor behind an attack mission has a `neckM`. The
attacker must guard its shoulders or the neck narrows; a counter-stroke that denies the neck turns the
arm into a pocket. No separate rule is needed for "an attacking force with its rear cut".

**What makes it felt** (all through section 2.5's states; nothing here adds a second penalty table):
- ammunition, and from step 2 fuel, run down on a clock: trucks cannot load for a pocket, vehicles stop;
- no reinforcements, lifts or returns to duty enter a cut area; repair by truck stops (section 2.5);
- missions in the area turn to all-round hold; squads face outward; no `presses`;
- a routing unit runs toward the source of its trace; in a pocket it rallies at the pocket's middle and
  is cut down when reached, as now. **Surrender** (a broken squad in a pocket lays down its arms and is
  counted as prisoners in the battle report) fits here but contradicts settled default (a) of section 6;
  it is put to the owner as question (e) and is not part of step 1;
- the HQ plans a break-out or a relief (5.4), or writes the pocket off.

**What the player sees**: the pocket outline; the supply line of every front and axis drawn and coloured
open / interdicted / cut; the neck width on an axis card; the unit mark of section 5.6; alerts "axis
corridor narrow", "front cut off", "pocket closed (seal 85 %)".

### 5.3 Query API (`supplyField.ts` trace and pockets, `supplyNet.ts` routes; all read-only; answers live with the field they were read from: a new field every 2 s per faction, new answers)

```ts
type Trace = 'open' | 'interdicted' | 'cut';
interface Vuln { kind: 'bridge' | 'pontoon' | 'ford' | 'junction' | 'rail' | 'depot' | 'neck'; pos: V2; linkIds: number[];
                 cutsSpMin: number;      // flow lost if it goes, after the best detour
                 fedValue: number; }     // strength.unitValue of the units that flow feeds
interface Feed { trace: Trace; railhead: number /* depot id */; routeM: number; links: number[];
                 capacitySpMin: number;  // min over links; crossings from crossingTable.truckFlowPerMin x deckShare
                 liftSpMin: number;      // trucks assigned x load / round trip
                 neckM: number; neckAt: V2; vulnerable: Vuln[]; }

feedOf(f, area: V2 | SectorId | FrontId | TaskId): Feed            // who feeds this, by which way, how much, where it can be cut
traceAt(f, pos): { trace: Trace; neckM: number; state: 'FULL' | 'STRETCHED' | 'CUT' }   // one array read
reach(f, from: V2, to: V2, force: UnitId[]): { feedAtObjective: Feed; demandSpMin: number; deliveredSpMin: number;
                 ratio: number; minutesOfFire: number; culminatesInS: number | null; nextDepot: PlaceId | null }
corridorOf(f, taskId): { neckM: number; neckAt: V2; trace: Trace; shouldersNeeded: number }
pocketsOf(f): Pocket[]                                             // own pockets
enemyFeed(f, enemy, area: V2): Feed                                // the same from what f knows: the map's roads, known ownership, known bridges
enemyPocketIf(f, enemy, cuts: V2[]): { units: number; value: number; stockSp: number; sealQuality: number } | null
cutValue(f, enemy, v: Vuln): number                                // cutsSpMin x fedValue, 0 when a detour carries it
```

**The seam exists already** (stage C, `supplyLines.ts`): `feedRoute(f, point)`, `enemyFeedRoute(f, enemy, point)`,
`routeCapacity(route)`, `vulnerablePoints(route)`, `distToRoute(route, p)`, read by `sectorAxis.ts` (the pincer's
junction) and `defence.ts`. Stage D keeps that file as the planners' only door and replaces its inside. What it
lacks against the API above: the source is the capital only (no depots, so no railhead and no reach); one road route
with no detour (so no `cutsSpMin`, every point on the route looks equally fatal); no denial field (a route through
enemy-held ground is still a route, so there is no trace, no neck and no pocket); nothing about demand, lift or
culmination. `feedOf` returns today's `FeedRoute` fields plus the new ones, so the callers do not change.

`demandSpMin` = sum over the force of section 3's "firing" and "moving" rows x a duty factor (0.35 in
contact, P). `deliveredSpMin` = min(`capacitySpMin`, `liftSpMin`, the railhead's intake share). In step 1
there is no link throughput, so `capacitySpMin` is the crossing rows only and `liftSpMin` is the binding
term. `enemyFeed` never reads enemy stocks or orders: it runs the same road graph with ownership as F
knows it and assumes section 2.2's intake.

### 5.4 Operations planned with supply

| Step of an operation | Rule | Mark |
|---|---|---|
| choose the objective | `reach()` from the assembly area. An objective whose `feedAtObjective` would be CUT (more than 1,300 m from a depot with a trace) is not a one-phase objective: the plan gets an intermediate objective that becomes a depot (a town or city on the way), or it is refused with `noSupply` | P |
| value the objective | `placeValue` + depot value + `cutValue` of what holding it cuts | P |
| size the force | by `strengthAt` and by `deliveredSpMin`: no more units than the feed keeps at ratio >= 1 in contact; the rest stays in reserve | P |
| prepare (SUPPLY-PREPARE) | done when the mission's supply point is set up within 600 m of the assembly area, mean ammunition >= 0.8 and the railhead holds 4 minutes of the force's fire; after 240 s `blocked: noSupply` | P |
| advance | the **supply point belongs to the mission**, not to a Front: it moves along the feed's route (not the straight line home) to 110-200 m behind the mission's rear units, on the home bank of a contested crossing (`convoy.clearOfCrossing`, R) | R, P |
| keep the route open | the operation owns a route-open mission: engineers repair or bridge the feed's crossings, lay a pontoon when `capacitySpMin` < `demandSpMin`, and rank above rear work | P |
| guard the corridor | `corridorOf().shouldersNeeded` flank missions (hold) as the arm deepens: one per 250 m of corridor side whose `neckM` would fall under 250 m. The force this costs is what limits the depth of a thrust | P |
| culminate | `ratio` < 1 for 60 s, or mean ammunition < 0.3, or more than 40 % of the force STRETCHED-and-low or CUT: the operation goes to `consolidate` (hold what it has, hand over to the line) with reason `culminated`. It is not recalled across the map | P |
| abort | `corridorOf().trace` = cut and no relief planned: break-out toward `neckAt` | P |

HQ artillery and the howitzers move up with the railhead (section 3): a prepared attack waits for them.

### 5.5 Operations against supply, and the defence of our own

| Use | Rule | Mark |
|---|---|---|
| Pincer | the closing point is chosen by `enemyPocketIf`: the two arms meet on the enemy segment's feed (its railhead, or the junction or bridge with the highest `cutValue`) so that the segment loses its trace. The arms' heads are that point, not the nearest place. After closing: blocking missions on the pocket's side, a holding mission outward, then reduce when `minutesOfFire` is spent | P |
| Single axis | a bridge, junction or depot scores `cutValue` beside `placeValue`; an axis that interdicts a feed (fire on the road) already halves it | P |
| Raids (`econwar.ts`, `railraid.ts`, `operations.ts` become one raid operation) | targets in order of `cutValue`: railhead depot, rail line, bridge (with an engineer: demolition), road junction, trucks, buildings | P |
| Siege | invest = cut every feed of the capital (`encircle.ts` targets become the capital's `Vuln` list); storm when its stock is down | P |
| Counter-stroke (defender) | aims at `neckAt` of the enemy's corridor (`enemyFeed` at the enemy lead), from the shoulder nearer to it; worth it when `enemyPocketIf` value > the reserve's | P |
| Guard our feeds | SCREEN-REAR posts guards on the `Vuln` points of every front's feed, most `cutsSpMin` first (today: `operations.ts` rear guards on the convoy route, R); a threat record near a `Vuln` raises that sector's desired strength | R, P |
| Demolition by the defender | a bridge is blown ahead of a threat only when it is not on the feed of own units beyond it, or those units have a `withdraw` mission and are across | P |
| Withdraw before being cut | a sector or front whose `neckM` falls under 250 m with the enemy still closing (the ladder's `closing`), and no relief within `commitReachM`, goes back to the line whose feed is open: "trade space" gets this trigger and scores candidate lines by their feed | P |
| Relief and break-out | for every own pocket with `value` above a floor: a relief mission toward `gapAt` from outside and a break-out mission inside, timed together; else the pocket holds until dry | P |

### 5.6 Readers of the state

| Reader | Rule | Mark |
|---|---|---|
| `strengthAt` | a unit counts x1 FULL, x0.85 STRETCHED, x0.6 CUT, x0.2 CUT and empty. For the enemy, only units the side knows, with `enemyFeed`'s trace | P |
| Mission -> unit intent | STRETCHED: aggression one step down, no `presses` outside an assault mission, guns fire only at worthwhile targets (`ARTY.lowAmmo`, R). CUT: stance hold, all-round; `mayWithdraw` missions fall back toward the trace's source | R, P |
| Front / party | starts no advance or assault with more than 30 % of its units CUT; declines with `noSupply` (replaces `compliance.ammo_risk`) | P |
| HQ budget | no reinforcement mission into an area whose trace is cut; a front whose feed is interdicted gets the engineers first | P |
| Protection | escorts as now; rear guard posts are the `Vuln` points (5.5) | R, P |
| Engineers | jobs on the feed of an operation, then of a STRETCHED front, rank above rear work | P |
| Movement | applies the speed factors; a dry tank keeps its place and its goal status reads `blocked: fuel`; supply traffic takes crossing passes after combat traffic from the one queue (`COMBAT_MOVEMENT.md` axiom 10) | P |

**What the player sees**
- Supply layer (existing toggle): links open, interdicted or cut; depots with stock; each front's and
  axis's supply line; pockets with outline, seal and minutes of fire; from step 2 link load.
- A small mark on units that are STRETCHED or CUT, and on empty units, at medium zoom.
- Front and axis cards: share of units FULL / STRETCHED / CUT, the railhead's stock, delivered / used,
  the neck width, and "culminates in about N min" when the ratio is below 1.
- Alerts: front cut off; pocket closed; corridor narrow; link to a town cut; no M for supply.
- Economy panel: M spent on supply per minute, intake and demand in SP. This replaces the top bar's
  "logistics / demand" ratio, which compares a rate with a capacity (R `topbar.ts`).

**What the player can do.** Nothing is required. The directive's axis raises that front's supply priority.
There are no manual depots in step 1.

### 5.7 As built: steps 1 and 2 (2026-12-24)

Files: `supplyTable.ts` (switches `SUPPLY_AB`, numbers `SUPPLY_NET`, `SUPPLY_FEED`), `supplyField.ts` (denial
field, trace, pockets), `supplyNet.ts` (routes, alternatives, closure, `reach`, `corridorOf`), `supplyLines.ts`
(the planners' door, same exports, answered by the network), `supplyMission.ts` (feeding by mission),
`supplyDumps.ts` (forward dumps, tally). (`supplyState.ts` came with step 3: section 5.8.)

**Step 1, field and trace.** On the 32 m holdings grid, per faction, every `SUPPLY_NET.periodS` (2 s; one
faction per slot, `sim.step` -> `supplyFieldTick`; a reader of a stale field rebuilds it). Known armed hostile
units stamp `denied` within clamp(range x 0.5, 48, 110) m and `under fire` within min(range x 0.8, 260) m
(ballistic weapons no fire stamp; a unit with no ammunition denies nothing); own armed units keep their own cell
passable. Trace of a cell: `cut` = no way to the capital over ground that is not denied; `interdicted` = the way
is narrower than `openNeckM` (= `NECK.minWidthM`, 240 m) somewhere, or trucks reach it only under fire, or it is
a leaky pocket; else `open`. Deviations from 5.2 as designed: ground that is linked on foot but has no truck route
is `interdicted`, not `cut`; a screen thinner than its denial radius does not seal. Pockets: `pocketsOf(world, f)`,
`pocketOf(world, u)`, `enemyPocketsOf` with id, since, sealed, seal quality, cells, outline, units, centre, stock
inside, `gapAt`, `reliefFrom`, captor. `sim.inSupply` = `linkedAt` (switch `SUPPLY_AB.inSupply`);
`capitalCutOff.ts` is unchanged and fed by it. `neck.ts` was NOT replaced: `supplyNet.corridorOf` feeds it the
field's walls and the same table width, so there is one corridor model.

**Step 2, feeding by mission.** `supplyMission.ts` groups the field units once a second: a party (units whose
intent is owned by `axis`, `counter` or `arrow`: key `p<task>`), a reserve (`r<task>`), a group of
`sectorGroup` neighbouring sectors (`<front>s<n>`), else the front; bodies under `minUnits` go with their front.
Per mission: need, count, middle, use (fall of ammunition + what it was handed, mean over `useWindowS`), trace,
and the supply point: the truck route from the nearest stocked source to its middle, walked back `standoffM`
(110 m) behind its rear, further while the ground is under fire; `quietStandoffM` (50 m, inside hand-over reach)
when no enemy is known within `quietEnemyM`. `convoy.ts` sends trucks by mission (`pickMission`): cargo out for a
mission <= need + reserve + use x (look-ahead + trip time); nothing to a mission without a truck route or beyond
denied ground from the truck, half over a route under fire; a truck on the way to ground that became cut turns
back. A party's point moves in steps of `dumpEveryM` / 2; trucks there unload onto the ground (a forward dump,
`supplyDumps.ts`) and turn round; the dump hands over as a truck does and is lost to an enemy standing on it.
Hand-over: the crowd factor no longer divides a truck's hand-over (it capped it at about 0.08 loads a second for
any number of takers); it stays at stocks. `supply.rebuildSupply` (no caller) is deleted; `convoy.convoySecond`
is the one writer of `supplied`.

What the lab showed about "delivered / used below 1": neither the dispatch cap nor the crowd factor was the main
cause. Trucks stood 110 m behind a line whose hand-over reach is 80 m, so only units that had fallen to
`rearm_below` and walked back were fed, and the level sank to the rearm band (8 to 45 %). With the quiet standoff
the same fights end at 78 to 94 % mean ammunition; with an enemy near the standoff stays 110 m and the level is
the rearm band, as before.

(Steps 3 to 5 were built after this was written: sections 5.8 to 5.10. Then not built: states that change behaviour, surrender, rout toward a source, the economy side, the
overlay). No truck is lost "by rule" on an interdicted link: fire does that.

### 5.8 As built: steps 3, 4 and 5 (2026-12-24)

Files: `supplyState.ts` (unit states, surrender, retreat, the verdict on parties), `supplyView.ts` (the overlay's
data), `SUPPLY_STATE` and `SUPPLY_ECON` tables; switches `SUPPLY_AB.states`, `.surrender`, `.culmination`,
`.retreat`, `.carriers`, `.leadDump`, `.economy` (all on).

**Step 3.** A unit is FULL / STRETCHED / CUT by the trace of its ground (open / interdicted / cut), held 10 s; CUT's
penalties start 30 s later: fire interval x1.25 (mortar x1.5, howitzer x2; STRETCHED mortar x1.25, howitzer x1.5),
never stacked with low ammunition; move x0.85 on foot, x0.7 vehicles; a vehicle cut off 240 s in a pocket with no
stock stands (there is no fuel stock yet: step 2 of section 2.7 is not built, the clock stands for it); no morale
regained in the field (`supplyRatio` 1 / 0.5 / 0, written by the one writer). NO attrition. A squad that breaks in
a SEALED pocket with a captor does not rally: 8 s routed with morale under 45 it surrenders, is booked through
`stats.recordRemoval` (cause `surrendered`; the captor books the kill and `prisonersTaken`). The same door books
the units of an eliminated side that leave the map (`evacuated`); a sunk pontoon's victims are credited to whoever
shelled it. A rout goes 320 m back along the line of communication from the capital (round denied ground), in a
sealed pocket to the pocket's middle. Nobody is shifted or lifted into cut ground (`cityai.ts`, `liftRide.ts`).
A party (axis task) is `blocked` with reason `culminated` (mean ammunition under 25 % for 40 s while it is handed
less than it uses), `noSupply` (no truck route for 45 s) or `cutOff` (sealed pocket): it halts and holds
(`Task.defensive`), goes on when fed (45 %); after 180 s `supplyGivesUp` lets `sectorAxis.ts` recall it.
Feeding a body in contact: carriers hand over within 240 m at half the rate to squads that are not held down, and a
unit in contact that nobody hit for 12 s draws in full. A moving party's point is laid up to 260 m toward its goal.
(Built since, section 5.9: lowered intents per front, refill x0.5 when STRETCHED, works drawing from stocks, a `defence.ts` reader.)

**Step 4.** `settlements.stockSecond`: half of `logistics_base` is free; the rest of the intake is bought at 0.5 M
per SP as it enters a stock, with at most 30 % of the M income and never a protected order's reserve; a depot
building's fill x1/3, bought too. Rocket, air and ship ammunition are rows of `SUPPLY_ECON.heavySp` only. Not
built: industry / manpower marks, building cost scaling, healing of buildings, the forecast's slot count, works
consuming supply (the rest of sections 2 to 4).

**Step 5.** The "supply" layer button now also draws `match.supplyViews` (in the snapshot with the supply nodes):
feed routes per mission (green open, amber dashed interdicted, red dashed cut; stronger with more trucks out),
depots, forward dumps, pocket outlines (ours red, the enemy's green; dashed while leaky, stronger with the seal),
the neck of a pressed way home, a red ring on each unit that is cut off, and faintly the known enemy feed routes
with their bridges and junctions. Alerts zh + en; battle report columns "prisoners taken / lost" and "supply
delivered / lost". There is no match save / load in the tree (`snapshot.ts` is the sim-to-render transport): dumps,
the truck-to-mission map and use rates live in the sim's memory like every planner's state.

### 5.9 As built: the remainder of stage D (2026-12-24)

New files: `supplyBudget.ts` (what supply costs, for the stewards), `render/supplyFlows.ts` (resupply made visible).
New switches, all on: `SUPPLY_AB.budget`, `.posture`, `.works`.

**The stewards know the price.** `supplyBudgetSecond` keeps a 30 s mean of the M paid for supply. Every automatic
spender leaves 60 s of it in the treasury: `econai.ts` (reserve), `econZoneAi.ts` (reserve), `upgrades.ts`
(reserve), `production.ts` (the scheduler's reserve; a player's own order is not touched). Supply BINDS when the
army's mean ammunition is under 50 % and the stocks under 25 % of their caps for 20 s: the investor then builds a
depot where the place has none, else a factory (paid intake is a share of the M income), and the scheduler orders
no MG until it stops (guns are never put off: 5.10). `paidShareOfIncome` was tried at 0.2 here and is back at 0.3 (5.10 has the evidence). Lab `economy-supply` as first run
(command family, production on, real supply, 5 minutes, equal armies of 88 in contact): supply 46.7 M a minute of
254 = 18 % of the M income (0.3: 25 %; 0.12: 10 %; price 1 M: 27 %), 101 units produced and mean ammunition 85 % in
every variant, 485 M left against 543 with free supply. (Re-run on the finished tree: 39 M of 258 = 15 %,
107 produced, ammunition 85 %, 234 M left against 267: the share moves a few points with the rest of the tree.) Not touched: `cityai.ts`, `doctrineai.ts`,
`homeForecast.ts` (they spend no M themselves).

**Posture.** `command.ts`: the army's aggression x (1 - 0.5 x share STRETCHED - share CUT), floor 0.25.
`frontSpear.ts`: a front with half its armed units cut off starts no push (a bound order still counts).
`convoy.handOver`: a STRETCHED unit is handed ammunition at half its rate. `defence.ts` (threat level): an enemy
body whose head stands within 260 m of a feed route of ours that the field calls interdicted or cut is a serious
threat (level 2) whatever its size, so the ladder commits the operational reserve against it (`feedHit`).
Not built: per-unit stance changes (hold all-round when CUT, guns firing only at worthwhile targets when
STRETCHED): `unitIntent.ts` belongs to the operations work and one posture per front was enough to see an effect.

**Works.** A fixed unit regained 1.2 % of a load a second from nothing. Now by its ground: FULL 1.2 % drawn from
the nearest own stock within 900 m (none in reach: 0.6 %), STRETCHED 0.6 %, CUT nothing (`worksRefill`). (First built
at 2.4 %: a buff nobody could test, the combat lab has no stocks; taken back in 5.10.) The magazine of 6
loads of section 2.6 is not built (it needs a unit field); a cut-off work has the one load it holds.

**The real HQ and an arm that runs dry** (command lab `axis-runs-dry`: no ammunition is put back, 32 % of a load at
the start, no trucks): the axis task is blocked by supply for 93 of 240 s (it halts and holds); it is not ended
inside the run (`giveUpS` 180). (2026-12-24, review round: in the working tree of that day the lab's arm stays `forming`
for the whole run, with every supply switch off as well, so it never fights and the column reads 0: the forming gate
is the operations layer's and was being rewritten. The halt itself is covered by `tests/supply60.test.ts`.)

**Depots.** "Automatic depots" are what steps 1 and 2 already do: every own, uncontested, linked town is a depot
(intake, truck loading, the mission's `railhead`), and forward dumps are laid by the trucks. Nothing was added.

**Section 4.** Done earlier: `rebuildSupply` deleted. Not done, with reasons: building and zone cost scaling
(it changes every payback time: it needs the ledger check of section 7 step 0 and belongs to the balance pass);
healing of buildings; the forecast's slot count; one "repair point" test; `supply_weight`; industry / manpower marks.

**The eye.** `convoy.supplyFlowsOf`: the hand-overs of the last second (from, unit, SP, owner; the 64 strongest), in
every snapshot; nothing in the sim reads it. `render/supplyFlows.ts` draws on the 2D screen overlay (no mesh, no
allocation per frame): brass chevrons running from the truck or dump to the squad (more and larger with more SP),
a crate that pops over the squad for 1.5 s, a crate stack at each forward dump; stronger with the supply layer on;
16 flows on the low tier, hidden below 0.35 px per metre. Unit counters carry a pip: amber STRETCHED, red CUT.
Feed routes are wider with more trucks out; the minimap draws routes, dumps and pocket outlines with the layer on;
a pocket that is gone is reported as relieved (half or more of its units live) or destroyed.

**Finding (lab `supply-guns-in-contact`, 40 MG, 24 mortars, 10 howitzers and 30 squads in a fight that goes on,
20 trucks, 4.5 minutes).** The guns starve and the rifles do not: lowest mean ammunition, mortars and howitzers
24 %, MG 47 %, rifles 75 % (carriers off: 7 / 42 / 72 %); p10 of all units 70 % with carriers, 26 % without;
delivered over used 1.20 against 0.83. The fleet is not the limit (10 of 20 trucks out): the hand-over rate per
unit is, for the arms that use most.

### 5.10 As built: the review round (2026-12-24). The state of stage D

**What the table of 5.1 reads now.** Convoy destinations: missions (front, sector group, party, reserve, detachment,
BATTERY). Rearming of an axis force: yes. Operation states: `culminated` / `noSupply` / `cutOff` are set by
`supplyState.judgeParties` (an HQ's party halts and holds through `tasks.setHold(t, 'supply')`; the player's own
arrow is told and goes on). Reinforcements: not into cut ground (`cutAt`). Rout, fall-back bounds, the hurt unit's
walk home, a crew's rear, the walk to a stock: all ask `supplyState.rearOf` / `sameGround` (below). Stock intake of a
town in a pocket: none (`sim.inSupply` is the trace). Still as the table says: the choice of objectives, `strengthAt`,
fall-back lines, engineers' ranking, the defender's demolitions (stage E / P2 of `archive/AI_DESIGN.md`).

**B2. The rear of a cut-off unit.** `rearOf(world, u)`: null on linked ground (the old rules are right there); on
ground with no way home the middle of the unit's pocket, with no pocket on record the nearest own source on its own
ground, else where it stands. Callers, one line each: `behaviorUtil.homeFor` (every fall-back bound: `squadLadder`,
`tacticsFallback`, `tacticsUnit`, `bayHold`), `behavior.ts` (the hurt unit's retreat zone), `crewai.ts` (the gun's
rear). `settlements.rearmDuty` skips a stock on other ground (`nearestStock(..., ok)` with `sameGround`).

**B3. The player.** His arrow (`Task.manual`) is never halted by supply: the verdict is a warning. A vehicle with
no fuel stands with status `status.noFuel`, its owner is told once and again for each new destination
(`noFuelStop`, asked by `movement.moveStep` before the stuck watchdog, which no longer drops the order). A move order
to a cut-off squad on foot is obeyed at the cut-off speed (test). `supplyHoldsFront` never overrides a bound order.

**B4. One definition of cut off.** `Unit.supplyRatio` is the supply STATE of the unit's ground (FULL 1, STRETCHED
0.5, CUT 0) whatever trucks did; `supplied` (a truck or stock reached it within 90 s) is kept for the ammunition
text. `Unit.supplyMark` (for the eye): bits 0-1 the state, bit 2 DRY (ammunition under 30 % and nothing reached it, or
cut). The snapshot's flag word is full (24 bits of a float32), so the mark rides in the tens of the `supplyRatio`
field. The counter's dot (amber / red), the empty-magazine pip (DRY), the selection panel ("in supply / stretched /
cut off", "no convoy lately") and the morale rule all read these.

**Batteries (`SUPPLY_AB.batteries`, `.byBurn`).** Cause of "the guns starve and the rifles do not", by lab sweep
(`supply-guns-in-contact`, 8 minutes, 44 enemy squads every minute, mortars 60 m and howitzers 200 m behind the line;
lowest mean / mean of the last 120 s, guns | MG; delivered over used):

| | guns | MG | deliv./used |
|---|---|---|---|
| before (both off, 2 seeds) | 27 / 50 % | 43 / 77 % | 0.98 |
| + `byBurn` (2 seeds) | 37 / 65 % | 70 / 93 % | 1.01 |
| + `batteries` too (4 seeds) | 54 / 80 % | 67 / 95 % | 1.04 |
| `byBurn` off, `batteries` on (4 seeds) | 36 / 55 % | 44 / 77 % | 0.99 |
| `burnMul` 1 / 2 (2 seeds) | 44 / 84 %, 69 / 82 % | 61 / 96 %, 72 / 96 % | 1.03 / 1.04 |

Rifles 69 to 75 % in every row. The cause was the flat hand-over rate: every unit was handed 1.2 % of a load a second
(`logistics.rearm_per_second`; half of it through carriers), and continuous fire uses 1.25 % (rifle), 2.9 % (MG),
1.7 % (mortar), 1.1 % (howitzer): an MG could never be kept up, a mortar not either, a howitzer only when a truck
stood beside it, and the guns stand 150 to 300 m behind the supply point of their front. Not the cause: the fleet
(14 of 20 trucks out), the area cap (21.6 SP a second per 200 m cell), the truck's unload rate (4 SP a second).
Built: (1) a unit is handed `burnMul` 1.3 x what its weapon uses (`ammoCost / interval` from the weapon table, so a
gun that is given a higher rate of fire is fed for it: the margin is 1.3 x its maximum burn, whatever that becomes),
never less than the flat rate; (2) the units with the fewest seconds of fire left are served first; (3) mortars and
howitzers of a front are a mission of their own (`<front>g`, kind `battery`): trucks drive to the battery (30 m
behind its middle), unload a dump there, and the crews draw in full, not the carriers' half. Guns in a party stay with
the party. `supplyBudget` puts off only MGs when supply binds, never guns.

**`feedThreats(world, f)`** (`supplyState.ts`, read-only, cached for the second): where our lines of communication
are hit now, worst first: `{ at, lengthM, state 1 interdicted | 2 cut, enemies[] (known hostile armed unit ids within
300 m), strength (strength.unitValue), by (faction), missions[] (keys whose line runs through it), unfed[] (those
with no truck route left), units }`. The line of a mission is its capital route over the bare map; the stretches on
denied ground or under fire are the hits (not the last 260 m before the mission's own body); hits within 220 m are
one record. It covers the case `feedHit` does not: an enemy on a route with no threat record. Its consumer is the operations layer: `sectorAxis.reopens` (switch `HQ_OPS.reopen`) sends one party against the worst hit that no party is on, sized against `strength` (docs/V6_DESIGN.md 3.5, "Reopen the route").

**Smaller ones.** No rally only where a unit could surrender (sealed pocket with a captor): a body cut off by a blown
bridge rallies. Surrender and evacuation go through `damage.removeUnit` (stats, resolve and loss count for a
surrender, work / building slot, a truck's cargo, the friends' morale: the same code as a death; a dead carrier's
riders are handled by the rules that watch for a dead carrier; no visual effect is played). Denial outlasts sight:
`supplyField.denierAt` stamps a hostile unit where it was last seen for `denyMemoryS` 20 s (a fixed weapon or
garrison 90 s); the one function stage E's observation rework replaces. `feedHit` ignores the last 160 m of a route.
`supplyViews` are built for those who look only (the player, or all when spectating); pocket outlines are sent with
cell sides in one line merged. Detour floods: 4 a tick at most (`floodsPerTick`; the capital's line is one flood per
field, a closing test one per point: counted in `supplyNet.NET_FLOODS`, never refused, because their answer must
not depend on who asked first). A truck that found no mission it can reach does not search again for 4 s.
DELETED: the per-front convoy code (`needs`, `supplyPoint`, `truckLimit`, `frontNeed`) with the `byMission` switch,
and `supplyLines.legacyRoute` with the `network` switch; with `SUPPLY_AB.field` off the network answers over the bare
map and missions are built without the trace. So "all switches off = the build before stage D" no longer holds.

**Economy numbers.** `paidShareOfIncome` 0.3. Evidence (`economy-supply`, stores FULL at the start so that the
spend is use and not filling, 2.5 minutes, 2 seeds): M income 246 a minute; supply 32.3 M = 13.2 % at 0.3, 23.8 M =
9.7 % at 0.2, 34.4 M = 14.0 % at 0.5 (what the army's use asks for when nothing caps it); ammunition 71 % and 87
units produced in every row. So at 0.5 M per SP the steady cost of this army is 13 to 14 % of the M income, just
under the 15 to 25 % aimed at; the cap of 0.2 bought a third less than was used and saved 9 M a minute; while stores
fill (the first run of 5.9) the spend sits at the cap, 24 %. The price is the owner's number; 0.75 gave 14.5 % (the
cap binds). Works A/B (`SUPPLY_AB.works`) in `combined-v-fortified` and `infantry-v-fortified`: identical (those
arenas have no stocks: nothing to measure), hence the rate taken back to today's. Posture A/B
(`SUPPLY_AB.posture`) in `line-equal-war` and `line-2to1-blobs`: identical (nobody is stretched or cut there).

**Older estimates that still live beside the trace**, each with why:

| Where | What it estimates | Why it stays for now |
|---|---|---|
| `capitalCutOff.ts` `bandTaken` (ORed with the trace) | a capital whose band of settlements is hostile is "cut off" though roads are open | a rule of tempo from 5.1 (a capital that lost its region refills at 40 %), not a statement about the trace; to be renamed "invested" with the siege operation (P3) |
| `sim.ts` 900 s pocketed-capital income rule | income of a capital pocketed for long | economy tempo; reads `capitalCutOff`; goes with it |
| `econZones.ts` second `linkedAt` (used by `econZoneAi.ts`) | is a zone linked to its capital over own ground | answers on the front grid (16 m, ownership), not on denial; unify with `supplyField.linkedAt` when zones move to the network (section 4) |
| `operations.ts` rear guards on straight lines depot -> truck destination | where convoys pass | should read `Mission.route`; left for the operations layer (their file) |
| `econwar.ts`, `railraid.ts`, `roamHunt.ts` targets | what to raid | own target lists; `supplyNet` has `enemyFeedRoute`, `lossIfClosed`, `vulnerablePoints` for them (stage E, archive/AI_DESIGN row D) |
| three truck "safe" rules: `walkBack` (not on denied ground), `safeRear` 170 m, `fleeRadius` 130 m | where a truck may stand / when it runs | three questions (where the point is planned, where a truck parks, when a truck in motion turns back); the numbers differ on purpose; one table would be tidier |
| `nearestStock` per unit per second in `supplyMission.build` | is a unit standing at a stock | 20 places x units: about 40,000 distance tests a second at 2,000 units; measured small beside the field; left |

### 5.11 Supply per battle group (2026-12-24)

With the command structure of battle groups (docs/ARCHITECTURE_6.md) the group IS the supply mission
(`supplyMission.groupMissions`): one key, `g<groupId>`, in the place of the front / sectors / party / reserve /
battery keys that were read from the old command's marks.

| Group | Fed as | What follows |
|---|---|---|
| artillery | `battery` | the battery standoff and hand-over, the forward dump |
| infantry or armour with an `attack`, `exploit` or `breakout` task | `party` | the supply point leads toward the middle of the task area, dumps stay behind at each stand |
| every other group | `sectors` (a standing body) | the point behind its rear units on its feed route |

No group is folded into a front (the `minUnits` rule does not apply), and the old `Front.front` is not read.
A unit of no group (a commander) is fed with the group nearest to it. The share of trucks by the level of
the command (`convoy.partyShare`) reads the level of the group's task. Pocket and surrender stay per unit
(`supplyState`); the group reports them upward as its state `cut` (`command6.groupCut`: half its members cut
off). The culmination watch of the old axis tasks does not run for groups: `cut`, `spent` and `blocked` are
the group's states and the force plan answers them.

**One mission is the groups one supply point reaches** (`supplyMission.groupMissions`): groups fed the same way
(for a party: of the same operation) whose middles stand within `SUPPLY_FEED.carryM` (240 m) of the first of them
(the lowest id) are one mission, key `g<that id>`. With one mission per group every group of 11 on a massed front
got two trucks of its own, which stood full beside each other. The mission's level (the share of trucks,
`convoy.partyShare`) is that of the most urgent task among its groups.

What the labs showed, layer by layer (each was a cause of units left at 70 % beside full trucks):

| Layer | Fault | Rule now (missions of groups only) |
|---|---|---|
| register, first deal (`battleGroups.firstDeal`) | attached weapons went unit by unit to the largest gap: the last machine gun of a long line joined a group 510 m away, and that group's mission was 400 m wide | each weapon to the nearest group that lacks one of its sort, nearest pair first, every group its first before any its second |
| mission's point (`supplyMission`) | behind the rearmost units of a deep body | behind its middle, as a front's |
| trucks' lanes (`convoy.missionPoint`, `laneOf`) | across the last leg of the feed route, lane by truck number: four of six trucks on one spot | across the line capital - middle; the lane with the fewest trucks of the mission, kept while the truck has the mission |
| reserve (`convoy.pickMission`) | every mission, even of 9 squads, drew the whole reserve of 4 loads | at most `SUPPLY_PLAN.reserveFills` (2) refills of its units (`Mission.capacity`) |
| idle truck (`convoy.needyBeyond`) | stood full for good 80 to 130 m from squads at 70 %: beyond hand-over reach a unit takes only under `carryBelow`, and walks back only under `rearm_below` | an idle loaded truck goes beside the nearest unit of its mission that is short, out of contact and out of reach of every loaded truck, `safeM` from the known enemy |
| the same, at a crossing | `needyBeyond` put 4 trucks on a bridge's approach beside the squads there (`tests/supplyPlan60` with the switch on) | never a place within `SUPPLY_PLAN.parkClearM` of a crossing's mouth |
| point of a party that has arrived (`supplyMission`) | stayed behind its rearmost units: the squads at the far edge of the objective stood 240 to 320 m from the trucks, 8 % of the party at 0 % | a party of groups with no goal ahead is a standing body: point behind its middle |
| squad in a work (`settlements.rearmDuty`) | a unit in a work never goes to rearm ("draws where it stands"); with no truck near it stayed at 0 % for good | a member of a battle group in a work that cannot fire one round, out of contact, with no unloading truck, dump or stock within `SUPPLY_FEED.carryM`, goes to rearm like any other; its place sends it back |

Lab at the time (old structure : groups; the supply lab keeps the register itself, gives a party's
groups an `attack` task by hand and lets the real executor move them). The first two scenes have no fight and no
random draw: their runs are identical whatever the seed; supply-in-contact is the mean of 3 seeds.

| Scene | trucks out, mean | delivered | units at 80 %+ at the end | mean ammunition at the end |
|---|---|---|---|---|
| supply-two-fronts (300 squads, 16 trucks) | 10.8 : 11.8 | 149 : 165 | 82 % : 100 % | 95 % : 100 % |
| supply-sustained-mixed (212 units, 40 trucks) | 11.0 : 14.7 | 509 : 510 | 99 % : 100 % | 99 % : 100 % |
| supply-in-contact (110 units, 20 trucks, 3 seeds) | 6.2 : 6.0 | 83 : 69 | 96 % : 92 % | 98 % : 97 % |
| supply-arm-advance (a party of 120 squads, 24 trucks; one run, measured before the last three rules) | 6.8 : 6.1 | 156 : 173 | 0 % : 13 % | 50 % : 65 % |

Every group has a mission in all four. Open: in supply-arm-advance 8 % of the party's units stood at 0 % at the
end, 240 to 320 m ahead of the nearest truck and not going back (the unit layer under `order6`).

Test: tests/supply60.test.ts, "6.0 battle groups". Not measured in a war.

## 6. Owner questions

Settled 2026-12-23: the owner left these to the designer, so the defaults below stand ((a) slower fire
and movement with no attrition, (b) automatic with an overlay, (c) 0.5 M per SP, (d) real squads take
rear places). The free base supply is halved as a starting value. All of these numbers live in tables
and are to be tuned in the numbers lab.

| Question | Default (settled) | Other choices |
|---|---|---|
| (a) How hard is being cut off? | Slower fire and movement; vehicles stop only when their own fuel is gone; no attrition | fire only; or pockets lose men and surrender |
| (b) Who runs supply? | Automatic, with a readable overlay; no manual depots in step 1 | player places depots; player sets priorities per front |
| (c) Do shells compete with units for M? | Yes, at a low price (0.5 M per SP), flow limited by the network | free supply, limited only by the network |
| (d) Rear places claimed automatically? | No: real squads take them (SECURE-REAR) | a place with no known enemy within 600 m and a road to own ground is claimed after 60-120 s without a squad. It saves units and paths, and takes away a thing to watch and fight over |
| (e) Do broken squads in a closed pocket surrender? (new, 2026-12-23, **not settled**) | No, as (a): they rally in the pocket and are cut down when reached | a broken squad whose trace is cut and whose pocket's seal is above 0.8 surrenders: removed, counted as prisoners in the battle report. It makes closing a pocket pay at once; it changes (a) |

## 7. Implementation plan

New files: `supplyTable.ts` (all values and switches), `supplyNet.ts` (links, depots, throughput),
`supplyState.ts` (unit and work states). Each step keeps the round's rule: with its switches off the state
hash equals the build it started from.

| Step | Content | Files by area | Size | Switch |
|---|---|---|---|---|
| 0 | section 4 fixes, node types | economy: `econ.ts`, `econZones.ts`, `sim.ts`, `supply.ts`, `behavior.ts`; data: `rules.json`, `types.ts`, `loader.ts` | S | `ECON_FIX_AB` |
| 1 | network, states, delivery limits, priced supply, works magazines, overlay and marks | economy: `settlements.ts`, `convoy.ts`, `sim.ts`, new files; combat: `combat.ts` intervalMul; movement: `movement.ts` speed; works: `beltTable.ts`, `beltWorks.ts`; command: `compliance.ts`, `fronts.ts`, the HQ task list; UI: `ui/*`, `render` overlay; data: `units.csv`, `weapons.csv` | L | `SUPPLY_AB.{network, states, paid, works}` |
| 1t | tuning in the battle lab and the quick war | data only; lab: `scripts/lab/scenarios`, a `supply` key on a scenario side | M | - |
| 2 | fuel, throughput | economy: `supplyNet.ts`; movement: fuel burn and stop; command: reach in planning; UI: fuel gauge, link load | M | `FUEL_AB`, `SUPPLY_AB.throughput` |

Order inside step 1: network, denial field, the two traces and states read-only (overlay only, no effects;
`feedOf`, `traceAt`, `corridorOf`, `pocketsOf` of section 5.3) -> look at it on three seeds -> effects -> price
-> supply point per mission -> AI use (5.4, then 5.5: `reach`, `enemyFeed`, `enemyPocketIf`, `cutValue`).
Unit tests for the trace: a corridor that narrows, a ring with one gap, a river with one bridge. The HQ task list is part 2 of the AI design; SUPPLY-PREPARE waits for it.

**Snapshot.** Step 1: no new unit field (`supplyRatio` carries the state); links use `supplyNodes`
(R `snapshot.ts`); magazines of works need no field beyond the crew unit's ammo. Step 2: one new unit field
`fuel`, and a load value per link.

**Cost to the sim** (A, to be measured): edges x samples every 2 s per faction, and one pocket test per unit,
about 40,000 ground lookups per 2 s for 2,000 units. Stagger factions across ticks.

| Step | What could go wrong | Light check |
|---|---|---|
| 0 | AI economy too slow with real building prices | a ledger script without units: income and payback over 30 min |
| 1 | links flicker on the front grid; a whole front sits CUT; AI stalls in SUPPLY-PREPARE | unit tests of the state machine; three-seed map print of depots and states; cut one link and see it change; a 300 s smoke game |
| 1t | tank assault stops paying | lab scenarios below |
| 2 | dry tanks look like a pathfinding bug; wars stop ending | a mark on every dry tank; quick war |

**Lab scenarios** (equal cost, P + M + 0.5 x SP used):
1. tanks against infantry + AT in the open, attacker FULL, STRETCHED, CUT;
2. rifle + howitzer against a trench line, howitzer FULL and STRETCHED;
3. a level 3 belt FULL and CUT against the same assault;
4. one minute of continuous fire for each works weapon, to prove the magazine rule.

**Quick-war metrics** (short runs, no long campaigns): unit-time share FULL / STRETCHED / CUT (aim: CUT
under 10 %, STRETCHED 15-30 %); supply spend as a share of M income (aim 8-20 %); intake over demand
(aim 0.9-1.2); captures by 300 s; sides eliminated. Compare with the switches off on the same seeds.

## 8. The arms balance pass

Cost of a side in a matchup = P + M of its units + 0.5 x SP it used (the battle lab already reports
ammunition used in SP, `scripts/lab/battle/fight.ts`).

Targets, from `docs/COMBAT_MOVEMENT.md` section 4, with supply added:

| Matchup at equal cost | Target |
|---|---|
| infantry against tanks in the open | infantry loses |
| infantry against tanks in close ground | infantry wins |
| prepared AT gun against a tank frontally / flanked or located | AT wins / AT loses |
| artillery against dug-in troops | suppresses hard, kills slowly |
| infantry attack at 1:1, at 2:1 with a base of fire against field cover | fails, succeeds |
| infantry attack on a trench | needs 3:1 or artillery; each level raises the price |
| tank-led assault, FULL / STRETCHED / CUT (new, P) | wins / about even / loses |

Levers, in the order to try them: SP per shot, load size, state factors, price per SP, fuel per km, depot
distances, then unit price and only last damage and hit points.

## 9. Open points and risks

- **Ending wars.** Supply limits reach, which favours the defender. If eliminations fall: longer FULL
  distance, a kept share (30 %) of a captured stock (P), or cheaper fuel.
- **Snowballing** is not addressed beyond building prices. Supply helps the side with more towns.
- The supply trace (section 5.2) stamps only known enemy units: a hidden blocker does not cut. The road
  blocker rule of section 2.3 covers trucks; for foot this is intended (fog).
- A ring of free units leaks. The seal quality says how much; whether a leaky pocket should count as cut
  for foot is a tuning question (default: interdicted).
- Ground ownership is a smoothed grid: a small raid may not own a road. The 30 m blocker rule covers that,
  and needs tuning.
- 600 and 1,200 m rest on arithmetic about town spacing, not on a played map. Small maps may never leave FULL.
- Nothing here was measured. Demand in a real battle (how many units fire at once) is the least known number.
- Truck numbers may not carry the demand at STRETCHED distances (about 53 trucks of 51 SP, A).
- The price of 0.5 M makes shells cheap next to the gun (2.5 M per minute of howitzer fire against 270 to
  build). That follows default (c); raise it if artillery should be rationed.
- Player orders that send a unit where it will be CUT are obeyed; the unit mark is the only warning.
