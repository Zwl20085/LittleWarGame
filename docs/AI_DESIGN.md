# AI design: command, combat, movement (5.2)

One logic for the three layers. Written from four read-only audits of 5.1.0 (`.probe/5.2/audit/`): the
layers worked as many separate rules that arbitrate by run order. This document is the rule to design
against; where code and document disagree, the code is to be brought to the document or the document
changed on purpose.

## 1. The spine

```
HQ            tasks            what is worth doing, with how much, until when
  |  intent down: task (kind, target, force, limit)        ^ status up: forming / active / blocked / done / failed
Front / party missions         a sector or an errand; decides how: assemble, fire and manoeuvre, hold, withdraw
  |  intent down: unit intent (goal, success radius, aggression, may-halt)   ^ status up: arrived / cannot reach / pinned / broken
Unit          reflexes         one ladder for every unit; then fight from a position; then move on the task
  |  request: stand point, route                           ^ verdict: ok / moved N m / unreachable
Movement      contracts        where a unit may stand and how it gets there
```

Each level decides only its own level. Intent goes down as typed data with one owner; status comes back
up; nothing fails silently.

## 2. Axioms (all three layers)

1. **One owner per unit.** A unit belongs to exactly one task (a front is a long-lived task). Only the
   owner changes its role; taking a unit is a transfer the loser is told about.
2. **A goal is a contract.** It is validated when issued (reachable for that unit class, inside the
   order's success radius), it reports `ok / moved / unreachable / blocked`, and the issuer must handle
   the failure. A failed goal is never re-issued unchanged.
3. **One reflex ladder.** Every foot unit, crew and tank runs the same ladder whatever its role. A role
   supplies only a goal and an aggression level, never its own reflexes.
4. **One estimate of each thing.** One strength estimate (units + works + terrain + supply), one place
   value, one protection table, one reachability service, one crossing model. No second copy with its
   own constants.
5. **Hysteresis by construction.** Every switch has an enter and a leave value; commit thresholds differ
   from abort thresholds; tasks and group goals have a minimum life and change only on an event.
6. **Suppression buys movement.** In contact nobody walks at an unsuppressed enemy; movement is fire and
   manoeuvre, and it ends in close assault or in one side breaking.
7. **What is simulated is what is drawn.** The squad's combat state lives in the sim and the renderer
   shows that state.
8. **Numbers in tables, mechanisms behind switches,** shared names for shared meanings.

## 3. Command

- **Task list at HQ, persistent.** `Task { id, kind, target, value, need (force), risk, state, owner,
  issuedAt, reviewAt }`. Everything that takes units goes through it. States: proposed, forming, en route,
  active, blocked, done, failed. A blocked or failed task says why (no force, cannot reach, outmatched,
  no supply).
- **Force budget.** HQ splits the army into home, rear and economy, fronts, reserve, with floors and
  ceilings from one table. Planners draw from their budget, not from "whatever line squads are free".
- **Standing tasks.** SECURE-REAR (take and retake every settlement behind the own front line; its own
  small force fed from new production; never cut by finisher, duel or home-guard draws; replaces losses;
  retries by another route or reports), SCREEN-REAR (raiders, infiltrators, convoys: one picture of rear
  threat), DEFEND-CAPITAL.
- **Sector tasks.** ADVANCE, ASSAULT (fortified place or line: needs mass, artillery and supply against
  belt strength), HOLD / FORTIFY, WITHDRAW, RAID, GARRISON, BUILD, SUPPLY-PREPARE.
- **Value and strength.** `placeValue(place)` = income + population + position + buildings; `strengthAt
  (place or line)` = known units + works (belt level) + terrain + supply state. Used by HQ, theatre and
  fronts alike. A safe neutral place is a task with small need, not a competitor of a contested town for
  one cap.
- **Capture is part of the mission.** Whoever holds a mission on an unowned place puts an eligible
  infantry squad inside the capture radius; that is a slot rule, not luck.
- **Graded, not binary.** A sighting near a place raises the need of its task; it does not turn the task
  into one that sends nobody.

## 4. Combat

**Reflex ladder** (first that applies wins; identical for line squads, errand squads and crews):
1. survive: rout, break contact when broken
2. binding order, inside survival limits
3. react to fire: nearest cover within reach, else go to ground; leave a beaten zone
4. react to armour: get out of the open, stand off, use close ground
5. fight from a position
6. move on the task

**Squad combat state** (in the sim, in the snapshot, sent to the renderer): `march, advance, fire, bound,
assault, pinned, withdraw, broken`.

**Fire and manoeuvre.** Squads of one front in contact with the same enemy form a fire group of 3-4 with
its MG: a base of fire (stays, longest range, suppresses) and an assault element (moves by covered ground,
to a flank when there is one). The group commits together: the assault element bounds only while the
target is suppressed; it assaults inside about 30 m; the base shifts fire. Timed bounds by unit id are
replaced.

**Positions, not slots.** Once in contact a squad's slot is only the anchor of a search: it takes the
best position within tens of metres by cover and field of fire, and men are placed on the cover object.

**Suppression, morale, close assault.** A suppressed squad loses much of its output; a pinned one almost
all. Squads break at about half strength or under flanking fire, and withdraw. Inside about 30 m of a
suppressed defender a short close assault (grenades largely ignore trench and house protection) decides
it: the defender is destroyed or driven out. No surrender mechanic this round.

**Direction counts for everyone.** Flank and enfilade fire on foot troops is worth more; trench and
works protection is directional.

**One protection table**: level -> hit, damage, suppression, blast, used by terrain, works and buildings.

**Arms triangle** (targets for the balance pass, tuned in the lab at equal cost): infantry loses to tanks
in the open and beats them in close ground; a prepared AT gun beats a tank frontally and loses when
flanked or located; artillery suppresses hard and kills the dug-in slowly; an infantry attack fails at
1:1, succeeds at 2:1 with a base of fire against field cover, and needs 3:1 or artillery against a
trench; each trench level raises that price.

## 5. Movement

- **One reachability service.** `standPoint(unit, wanted, opts) -> { point, verdict: 'ok' | 'moved' |
  'unreachable', movedM }`: the nearest point the unit can stand on and reach (its class's connected
  ground, not in a house, not on a trench band for vehicles, on the deck axis when on a deck), within
  `opts.withinM` of `wanted` (e.g. the capture radius). Every producer of slots and goals and `moveTo`
  itself use it, once, after all other adjustments. Bare `nearestPassable` is not a goal validator.
- **Goal status.** `goalState(unit) -> 'moving' | 'arrived' | 'blocked' | 'unreachable'` with the reason;
  issuers read it; `status` text is display only and never the carrier of state.
- **Route choice by unit class through cost weights**: roads as preference for wheels and tracks (and
  for motorised infantry while mounted), fords, trench bands; march or deployed is a property of the
  order with hysteresis, not a per-plan sight test.
- **Commitment.** Approach points, lane vias, flank waypoints and group slots change only on a real
  change (enter / leave thresholds); a group shares one route and one via.
- **One crossing model.** A deck (bridge or ford) has an approach, one lane per direction, a capacity
  and a queue; column, files, lane choice and gate all read that one object. Opposing traffic keeps to
  its side.
- **Waits time out.** Any wait (gate, column, halt) is visible to the owner and ends in `blocked`.

## 6. Order of work

Round 5.2, part 1 (in progress as of 2026-12-23): reachability service and goal status; infantry slots on reachable ground;
occupy and front missions as contracts; SECURE-REAR with its own force; the single reflex ladder for
errand squads and crews; squad combat state and renderer posture; fire groups with base of fire and
assault element; suppression, break and close assault; hysteresis on the known flip-flops; direction
lanes on decks.
Part 2: the HQ task list for every planner and the force budget; one rear-threat picture; belt strength
in every strength test; supply as an input to command; the single movement arbiter; fewer special modes.
The supply model is chosen: Plan B (`SUPPLY_DESIGN.md`; owner, 2026-12-23). Balance of the arms triangle
with resources and supply follows it, at stages D and E of `V6_DESIGN.md` section 7.
