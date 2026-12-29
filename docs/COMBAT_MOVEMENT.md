# Combat and movement: the axioms (5.2, 6.0)

The rules a unit fights and moves by. Who commands what is in [ARCHITECTURE_6.md](./ARCHITECTURE_6.md); supply is in
[SUPPLY_DESIGN.md](./SUPPLY_DESIGN.md). This page was cut out of `AI_DESIGN.md` when that was archived with the old
command structure; the numbers of its axioms and sections are kept, because comments in the code cite them. Where code
and page disagree, one of them is to be corrected on purpose.

## 2. Axioms

1. **One owner per unit.** Every field unit is in exactly one battle group (`groups/battleGroups.ts`) and has at most
   one order (`Unit.order6`), written by one function (`groups/groupExec.ts`). `Unit.manual` is the player's direct
   order only.
2. **A goal is a contract.** It is validated when issued (reachable for that unit class, inside the
   order's success radius), it reports `ok / moved / unreachable / blocked`, and the issuer must handle
   the failure. A failed goal is never re-issued unchanged. The same holds one level up: an operation is
   validated when planned.
3. **One reflex ladder.** Every foot unit, crew and tank chooses its action by the same order of proposers whatever
   its mission. A mission supplies an area and a purpose, never its own reflexes, and no order bypasses it.
4. **One estimate of each thing.** One strength estimate (units + works + terrain + supply), one place
   value, one protection table, one reachability service, one crossing model, one supply state. No second
   copy with its own constants.
5. *Withdrawn.* (It was "hysteresis by construction".) A decision is dropped by an event, never by a time
   (`ARCHITECTURE_6.md` 3.5 and section 5, rule 3).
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

## 4. Combat

**One action per unit** (as built, `groups/unitAction.ts`, `groups/propose*.ts`). Every foot squad, crew and tank asks
the same proposers, in the order of `contracts.ACTION_ORDER`: first what keeps it alive (rout, break contact, leave a
beaten zone, get out of a tank's way), then the fight from a position, then its place in the order's area, then duties
and work. One action is chosen and it alone moves the unit; it goes on until one of the events it `endsOn`.

**How the order bends the ladder.** The purpose of the unit's order (`UnitTask.purpose`) picks the row of
`squadTable.ROLES`: `take` presses, bears worse odds before it breaks contact and may take a position further from its
place; every other purpose does not press. A squad on a crossing never halts on the deck.

**Squad combat state** (as built): `march, advance, fire, bound, assault, pinned, withdraw, broken`.

**Fire and manoeuvre** (as built, `fireGroups.ts`). Squads in contact with the same enemy form a fire
group of 3-4 with its MG: a base of fire and an assault element. The group commits together: the assault
element bounds only while the target is suppressed; it assaults inside about 30 m; the base shifts fire.

**Positions, not slots.** Once in contact a squad's slot is only the anchor of a search for the best
position within tens of metres by cover and field of fire.

**Suppression, morale, close assault** (as built). A suppressed squad loses much of its output; a pinned
one almost all. Squads break at about half strength or under flanking fire, and withdraw. A close
assault inside about 30 m of a suppressed defender decides it.

**Direction counts for everyone.** Flank and enfilade fire on foot troops is worth more; trench and
works protection is directional. **One protection table** (`protection.ts`, as built).

**Arms triangle** (targets for the balance pass at equal cost): infantry loses to tanks in the open and
beats them in close ground; a prepared AT gun beats a tank frontally and loses when flanked; artillery
suppresses hard and kills the dug-in slowly; an infantry attack fails at 1:1, succeeds at 2:1 with a
base of fire against field cover, and needs 3:1 or artillery against a trench.

## 5. Movement

- **One reachability service** (as built, `standPoint.ts`): `standPoint(unit, wanted, opts) -> { point,
  verdict, movedM }`. Every producer of slots and goals and `moveTo` itself use it. Bare
  `nearestPassable` is not a goal validator. No standing place lies on a bridge or in its mouths (`deckGeom.onWay`);
  only engineers at work there ask for one (`onDeck`).
- **Goal status** (as built, `goalState.ts`): `moving | arrived | blocked | unreachable` with the reason.
- **Route choice by unit class through cost weights**; march or deployed is a property of the order.
- **Commitment.** Approach points, lane vias, flank waypoints and group slots change only on a real change.
- **One crossing model, one arbiter** (built, stage E; axiom 10; `crossingArbiter.ts`). A deck (bridge, pontoon
  or ford lane) has an approach, lanes (`ARBITER.lanes`: two on a bridge or a ford, one on a pontoon), a capacity
  from `crossingTable.ts` and **one queue** per bank with rows: player's order, falling back, an operation's party
  in its order, supply, the rest. `pass(unit, deck)` is `arbiterTick`, asked by the movement step for every unit
  whatever ordered it. Planners read `crossingStatus`, `capacityOf`.
- **Waits time out.** Any wait (gate, column, halt) is visible to the owner and ends in `blocked`.
