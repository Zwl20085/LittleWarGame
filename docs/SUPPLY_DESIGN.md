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
- An encircled capital keeps today's rule: intake at 40 % (R `capitalCutOff.ts`).
- Stock caps stay: capital 1,440, city 720, town 360 SP, depot building +504 (A, R `stock_cap_k`).

### 2.3 Links and depots

The network is `world.transport.roads` (R `roadnet.ts` RoadNet: settlement, junction and bridge nodes,
edges with length) plus the rail lines (R `transportstate.ts` RailLine).

A road edge is **open** for faction F when all of these hold, re-checked every 2 s:

| Test | Rule | Mark |
|---|---|---|
| ground | no 40 m run of hostile-owned ground along it, sampled every 20 m | R `supply.continuous_hostile_cut_length_m`, `path_sample_m` |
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

`d` = straight-line distance to the nearest depot whose straight line to the unit does not cross a 40 m run
of hostile ground (the pocket test).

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
- No attrition and no surrender.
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
(`docs/AI_DESIGN.md` section 3; `rearSet.ts`, `rearTable.ts`). This design relies on it and adds nothing:
a place pays once it is taken. An alternative is in section 6, question (d). It is not approved.

## 5. How command, combat and movement use it

One estimate, as `docs/AI_DESIGN.md` requires. `supplyState.ts` owns the state; everyone reads it.

| Reader | Rule | Mark |
|---|---|---|
| `strengthAt` | a unit counts x1 FULL, x0.85 STRETCHED, x0.6 CUT, x0.2 CUT and empty. For the enemy, only units the side knows | P |
| `placeValue` | adds the value of a depot: the SP it can hold and the front it serves | P |
| HQ task SUPPLY-PREPARE | done when a depot or parked trucks are within 600 m of the assembly area, mean ammo >= 0.8, and the stock holds 4 minutes of the force's fire. After 240 s it ends `blocked: no supply` | P |
| HQ task ASSAULT | starts only after SUPPLY-PREPARE; breaks off if mean ammo < 0.3 or more than 40 % of the force is CUT | P |
| Front | starts no advance or assault with more than 30 % of its units CUT; an objective that would leave it CUT is declined with that reason (the compliance score already has `ammo_risk`) | P |
| Raids | targets in order: railhead depot, rail line, bridge, road link, trucks, buildings | P |
| Protection | escorts and rear guard as now; rear guard posts move to the links into each railhead | R, P |
| Engineers | road and rail jobs toward a front that is STRETCHED rank above rear work | P |
| Movement | applies the speed factors; a dry tank keeps its place and its goal status reads `blocked: fuel` | P |

**What the player sees**
- Supply layer (existing toggle): links, open or cut; depots with stock; from step 2 link load.
- A small mark on units that are STRETCHED or CUT, and on empty units, at medium zoom.
- Front card: share of units FULL / STRETCHED / CUT and the railhead's stock.
- Alerts: front cut off; link to a town cut; no M for supply.
- Economy panel: M spent on supply per minute, intake and demand in SP. This replaces the top bar's
  "logistics / demand" ratio, which compares a rate with a capacity (R `topbar.ts`).

**What the player can do.** Nothing is required. The directive's axis raises that front's supply priority.
There are no manual depots in step 1.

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

Order inside step 1: network and states read-only (overlay only, no effects) -> look at it on three seeds ->
effects -> price -> AI use. The HQ task list is part 2 of the AI design; SUPPLY-PREPARE waits for it.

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

Targets, from `docs/AI_DESIGN.md` section 4, with supply added:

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
- The pocket test uses a straight line, so a river or a mountain between a unit and a depot is ignored.
  A path test would be better and dearer.
- Ground ownership is a smoothed grid: a small raid may not own a road. The 30 m blocker rule covers that,
  and needs tuning.
- 600 and 1,200 m rest on arithmetic about town spacing, not on a played map. Small maps may never leave FULL.
- Nothing here was measured. Demand in a real battle (how many units fire at once) is the least known number.
- Truck numbers may not carry the demand at STRETCHED distances (about 53 trucks of 51 SP, A).
- The price of 0.5 M makes shells cheap next to the gun (2.5 M per minute of howitzer fire against 270 to
  build). That follows default (c); raise it if artillery should be rationed.
- Player orders that send a unit where it will be CUT are obeyed; the unit mark is the only warning.
