# Lab results of 6.0

> Historical: finished experiments and what was decided from them. How to run the labs: [../LABS.md](../LABS.md).

## do the plan's groups ride? (`liftRide.GROUP_LIFT_AB`, 6.0 battle groups)

Six generated maps (seeds 3, 5, 7, 11, 13, 17), 600 s, 4 sides, new command structure on. Places held by all sides, summed over the seeds:

| | 100 s | 200 s | 300 s | 400 s | 600 s | changes of hands |
|---|---|---|---|---|---|---|
| on | 377 | 611 | 710 | 756 | 801 | 94 |
| off | 381 | 617 | 709 | 752 | 801 | 82 |

Equal, so the default is **off**. A slower opening, seen with two seeds, does not hold over six. Two sides, same seeds: 394 on, 373 off at
200 s; 359 on, 337 off at 600 s. What rides either way: fresh units from the capital, a group on the player's order.

## where the losses of the new structure are missing (6.0 battle groups)

4 sides, 600 s, seeds 3, 7, 11, 13, one frozen tree, sums over the seeds. Old structure / new structure.

| window (s) | 0-100 | 100-200 | 200-300 | 300-400 | 400-500 | 500-600 |
|---|---|---|---|---|---|---|
| units lost | 0 / 0 | 6 / 27 | 44 / 42 | 118 / 59 | 193 / 84 | 230 / 125 |
| walking, over 450 m from the ordered place (% of unit-time) | 53 / 73 | 43 / 62 | 34 / 55 | 30 / 49 | 28 / 45 | 27 / 42 |
| an enemy within own weapon range (%) | 0 / 0.4 | 2.0 / 5.1 | 7.2 / 6.4 | 13.8 / 9.0 | 17.1 / 9.9 | 16.4 / 10.7 |

Kills by class, 300-600 s: howitzer 138 / 14, mortar 51 / 10, infantry 124 / 49, light tank 106 / 80, MG 44 / 16, medium tank 29 / 31,
AT gun 16 / 8. Fights with both sides firing: 68 / 34, lasting 70 / 83 s, 7.1 / 7.7 shooters at the most. Damage per second of firing is
equal class by class. So: fewer contacts, not shorter ones and not weaker fire; and a third of the howitzer time (54k / 16k unit-seconds), of
which 78 / 41 % has an enemy in range.

## the go waits for the guns, and howitzers that stay on tow (6.0 battle groups)

2 sides, 900 s, seeds 3, 7, 11, 13, sums. Base = the tree before both. "On tow" = a howitzer on its way to a battery's post keeps its
truck until an enemy is 170 m near (else 450 m).

| | kills | howitzer kills | mortar kills | share of both | gun-seconds firing |
|---|---|---|---|---|---|
| base | 438 | 111 | 2 | 25.8 % | 695 |
| on tow + wait | 372 | 70 | 8 | 21.0 % | 448 |
| on tow, no wait | 432 | 56 | 5 | 14.1 % | 367 |
| neither (kept) | 387 | 112 | 0 | 28.9 % | 665 |

On tow cost howitzer kills in every seed (15 / 37, 9 / 13, 4 / 15, 28 / 47): the guns drive past what they could fire at. Taken out.
The wait was deleted: no preparation opened in any war (no target in sight and in range when the attack stood ready; it forms up 500-1000 m
from its objective, a howitzer reaches 560 m), attacks only went later. It was not measured without "on tow". The totals of one seed
move a lot between forms (seed 7: 96 / 54 kills), so differences in all kills prove nothing here.

## guns that stop where they have work, and posts with a view (6.0 battle groups)

4 sides, 600 s, seeds 3, 7, 11, 13, sums; each pair from one tree. "Firing" = share of unit-time with a shot in the last 12 s, 400-600 s, range over the seeds.

| tree, form | kills | howitzer | mortar | share of both | howitzers firing (%) | mortars firing (%) |
|---|---|---|---|---|---|---|
| A, base | 382 | 33 | 1 | 8.9 % | 4-28 | 0-10 |
| A, mortars and howitzers halt on the road for work | 440 | 25 | 14 | 8.9 % | 3-23 | 5-23 |
| B (new production), base | 523 | 44 | 13 | 10.9 % | 13-29 | 0-8 |
| B, mortars halt; post kept, heights, idle battery moves (kept) | 505 | 37 | 17 | 10.7 % | 14-32 | 6-22 |
| C (one gun per 6 tanks), kept form | 485 | 45 | 28 | 15.1 % | 15-28 | 14-19 |
| C, kept form, 2 sides, seeds 3 and 7 | 76 | 7 | 2 | 12 % | 9-18 | 7-14 |

All on map "generated". On four_cities the shares are higher (one seed of tree B: 45 %): name the map with every share. C has no base of its own.

Artillery share by map, kept for the balance round (tree of 25 December after 8c2118e, 600 s, spectate, "medium"; share in minutes 5-10):
- 1v1 greystone_pinecreek, seeds 3, 7, 11, 13: 45 of 175, 22 of 105, 57 of 141, 32 of 91 kills = 30 %; minutes 5-10: 26, 21, 44, 48 %.
- 4 sides four_cities, seeds 3, 7: 68 of 253, 65 of 243 = 27 %; minutes 5-10: 34, 31 %. 4 sides generated (a later tree, seeds 3, 7, 11, 13): 56 of 613 = 9 %.
- The number of howitzers is much the same (1.4-1.9 a side on greystone, 2.5-2.7 a side on generated). On greystone a howitzer fires 4.6 shells a minute at 459 damage each, on generated 0.55 at 228 (seeds 11, 13).
- On greystone the front stands (nearest enemy of a fighter: 32 % at 300-500 m, 8 % beyond) and men stand in crowds (44 % with three or more beside them); on generated 64 % are on the move in the open, 48 % alone.

Batteries for held lines (`gunsDeal.ts`), one pair on one tree: generated, 4 sides, seed 11, 600 s, without / with the rule. One seed: it shows how the rule behaves, not how much it is worth.
- Held group in contact with 4 or more enemies near: a howitzer fires at them in 4.8 / 7.7 % of the samples (one in range 53 / 49 %). Attack gone in and in contact: 14.1 / 15.8 %.
- Time of the batteries with the rule: 84 % for attacks, 16 % for lines; 12 changes of place among all batteries in the war. Guns lost 2 / 0 of 16; time with an enemy within 200 m 5.2 / 0.9 %.
- Operations begun 10 / 11, gone in 9 / 11, ended `reached` 5 / 5; places lost 19 / 18.
- A first version put threatened lines before the attack: in two wars (seeds 3, 7) the attack then had no gun at all, since some stretch is threatened nearly always and a side has mostly one battery.
Seen targets deeper behind the front are not hidden by near ones: every enemy seen in range is weighed by itself. When a howitzer had a target, one 100 m deeper and worth over 1.2 x more was there in 7 % (greystone_pinecreek, 4 wars) and 16 % (four_cities, 2 wars) of the samples.

Why howitzers were on the road (`groupFires.ts`, `tow.ts`; journal of each gun, every second; before / after, one tree, 1v1, HQ on both sides):
| | greystone_pinecreek seed 3, 600 s | seed 11, first 500 s after, 600 s before | generated seed 11, 500 s |
|---|---|---|---|
| set and firing | 38 / 87 % | 72 / 90 % | 15 / 12 % |
| walking by hand | 52 / 1 % | 18 / 2 % | 9 / 9 % |
| guns that arrived at a post, of marches begun | 2 of 28 / 2 of 16 | 2 / 1 | 0 of 21 / 3 of 18 |
| not at its post, but the supported ground and work in reach | 100 / 91 % | 63 / 72 % | 1 / 8 % |
Causes: (1) a post laid forward for an enemy battery out of range made all guns leave as if in danger: they passed targets on foot for a minute and were called back (19 times in the three wars, never there). (2) The rule that a battery's guns stay on the truck until an enemy is within 170 m had gone with the old command structure (450 m since). (3) A gun with work and its task's ground in reach still counted as away.
On generated the marches are long (1000 m, 85 s on the truck). Before, the guns stopped 250 m short, out of reach of the attack; after, they are in reach of it. With 4 sides and 300 s (four_cities, seed 3) both runs are the same: the first howitzer comes at 270 s.

Also tried on B, seeds 3 and 7: howitzers go to their post first, past targets. Howitzer kills 27 / 7. Near the front the truck is
refused, so the gun is pushed by hand for minutes with the enemy in range. Taken out.
What the kept form does: guns and mortars fire more of their time. It does not make more kills; differences of this size lie within the
scatter between seeds. Where the rest is (tree A, all units seen in range of a howitzer that does not fire): own troops too near 59-63 %,
a single unit on the move 16-17 %, a single vehicle 11 %. So a better post cannot give much more: the enemy in sight is mostly the one our
own men are fighting.

## a lone tank in a defended capital (6.0)

Case: the owner's war (four sides, fog, seed 11), t 1370-1566: tanks without foot in side 1's capital, the last one alone and never hit. With a tank
in range the anti-tank guns there had 845 gun-seconds: about 300 pushed past it by hand, 200 set up without a line of sight, 80 on the way to a post, 50
able to fire. On average 6.7 squads with a loaded launcher stood within 300 m of a tank, 0.16 within the launcher's reach.

Scene: the same capital, the recorded defenders within 230 m, the tank told to stay where it stood at t 1490, 1510 and 1535 until 30 % of its
strength is left (where a tank turns back by itself); 150 s.

| | runs | down to 30 % within 60 s | within 150 s |
|---|---|---|---|
| before | 9 | 0 | 0 |
| only: who is in contact (`contactDistance`) | 6 | 0 | 0 |
| all but the hunt (`HUNT_AB.on` off) | 9 | 0 | 3 |
| all | 12 | 7 (median 58 s) | 12 (slowest 146 s) |

Not measured: a tank that drives on, one with foot beside it (left to the guns), a whole siege.
The rules are in ARCHITECTURE_6 (突进来的单辆坦克); the test is `tests/loneTank60.test.ts`.

## a known tank is the group's business (6.0)

Case: 7-11 % of the foot of a superior side stood before a known tank, each squad by itself. Whole wars of 1800 s, one each, before -> after:

| | two sides, seed 3 | four sides, seed 7 | four sides, seed 11 |
|---|---|---|---|
| share of foot in tankAlert, mean of the sides | 10 -> 5 % | 8.5 -> 8 % | 6 -> 4 % |
| worth lost: foot | 35.4k -> 36.9k | 58.6k -> 65.6k | 78.7k -> 83.7k |
| crew weapons | 30.9k -> 28.5k | 48.5k -> 60.7k | 53.1k -> 64.5k |
| vehicles | 49.0k -> 50.4k | 66.5k -> 49.4k | 64.2k -> 51.8k |
| nobody can deal with it, the odds ours (of the group-tank-seconds) | 6 % | 29 % | 9 % |

All of them together lose about as much as before (+0 to +2 %); more of it is foot, in the wars of four sides also crews, less vehicles. One war
each: the wars part ways early, so no single row is proof. In seed 7 one losing side stood with 37-39 % of its foot from t 600 to 1200.
Before the named gun rode until an enemy can fire at it, 85-90 % of the squads that stood waited for a gun that came by hand.

Drill, 12 seeds, paired: `bt-e4` (1:1) ground held +159 m (+-36), attacker's losses -1.6 (+-1.0). `bt-e4-2to1`: +163 m (+-65), attacker's losses
+1.5 (+-1.2), defender's +2.8 (+-1.2). `bt-e3`, `bt-e3-2to1` (6 seeds): identical. Switch: `DEAL_AB.on`; test `tests/tankDeal60.test.ts`.

## guns that were named for a tank and did not fire (6.0)

Four sides, fog, to t 900, one war each, before -> after. Group-tank-seconds with the odds ours:

| | seed 7 | seed 11 |
|---|---|---|
| under fire | 4355 -> 15655 | 2483 -> 10466 |
| a gun named only | 31527 -> 14676 | 34277 -> 19556 |
| nobody | 5598 -> 3244 | 5902 -> 6296 |
| longest a gun was named without fire | 162 -> 79 s | 245 -> 126 s |
| foot standing before a tank | 3.2 -> 1.5 % | 2.0 -> 1.7 % |
| anti-tank guns lost | 69 -> 59 | 68 -> 53 |

Causes: our tanks were never counted as firing (they keep `setup` "packed"); 65-73 % of the gun-seconds went to a tank while the gun was on
its way to another; a gun ran after a moving tank; a gun was named with no place to fire from, or stood before a plate it cannot pierce.
"Nobody" that is left: mostly guns of neighbours on the march, which are not taken.

## batteries sent onto the enemy's ground (6.0)

Case: seed 11, four sides, fog, to t 450. Counted once a second for the guns of the battery groups.

| | before | after |
|---|---|---|
| gun-seconds counted | 679 | 706 |
| on enemy ground | 159 | 0 |
| within 150 m of it | 244 | 9 |
| areas given within 150 m of it | 198 of 339 | 0 of 339 |
| guns lost | 2 | 0 |
| rounds fired | 0 | 2 |

On a later base, to t 900, before -> after:

| | seed 11 | seed 3 |
|---|---|---|
| gun-seconds within 150 m of enemy ground | 300 of 5222 -> 215 of 5276 | 1378 of 5008 -> 169 of 5346 |
| areas given within 150 m of it | 999 of 2198 -> 79 of 2198 | 1210 of 2098 -> 42 of 2100 |
| guns lost | 3 -> 1 | 3 -> 2 |
| rounds fired | 98 -> 83 | 129 -> 119 |

What is left: ground that changes hands under a battery that is there already. Tests: `tests/groupFires60.test.ts` (on ground of ours),
`tests/gunsDeal60.test.ts`, `tests/forcePlan60.test.ts` (it stays under one task).
