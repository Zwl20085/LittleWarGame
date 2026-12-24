# Stage E specification: ammunition, grenades, rocket launchers, towed guns, artillery, observation, headcount

Status: specification with notes **as built**. Built: sections 1 to 3 (rounds, grenades, rocket launchers), 4.1 to 4.3 and 4.5
(towed guns, placement, role flag), 5 (fire missions: the player's barrage; the HQ's own are built but off) and the switch of 6.3 (off). Not built: 4.4, the rest of 6, 7. Written 2026-12-24 against the working tree on top of `2fd560a`.
It covers the rest of stage E of `V6_DESIGN.md`. Tank facings are being built separately
(`src/sim/armourFacing.ts`, table `ARMOUR_FACING`).

**How to read it.**
- "Now" is what the code does, with `file:line`. Everything else is a proposal.
- **[moving]** marks a file that another engineer was editing when this was written (supply, operations,
  crossings, facings). Its line numbers will drift: search for the named function.
- Every number is a starting value for the lab. It goes in a table, and every mechanism gets an A/B switch
  (`AI_DESIGN.md` axiom 8). Nothing here was measured.
- Everything is automatic by default. The player may override.

**Facts the numbers rest on.** `docs/data/weapons.csv` ammunition costs are multiplied by 2.5 at load
(`src/data/loader.ts:118`). A full load is therefore 10 howitzer shells, 13 mortar bombs or 13 AT rounds. Applied damage is
multiplied by 1.8 (`tempo_damage_multiplier`). Shells also have `arty_damage_scale` 1.5 and
`arty_splash_scale` 1.5. The army scale is 36. The default information mode is **open**, not fog
(`rules.json` `information.default_mode`, `src/ui/menu/setupState.ts:38`); section 6 depends on this.

---

## 1. Ammunition: a small round counter beside the scalar

### 1.1 Now

`Unit.ammo` is one number, 0 to 1. Primary weapon, secondary weapon and grenades all spend it
(`combat.ts` `fire`, line 312; `closeAssault.ts` `volley`; `upgradekit.ts` `throwGrenade`). These read it:

| Reader | Where | What it decides |
|---|---|---|
| `canEngage`, `selectTarget`, `intervalMul` | `combat.ts:64, 113, 152, 230` [moving] | may fire; howitzer thrift; slow fire when low |
| `deniesGround` | `supplyField.ts:287` [moving] | a dry unit denies no ground to enemy supply |
| `rearmDuty` | `settlements.ts:377` [moving] | leaves the line below 8 %, returns at 45 % |
| `drawSecond` | `settlements.ts:247` [moving] | draws at a town |
| `ammoNeed`, `handOver`, "meets needy" | `convoy.ts:113, 645, 789` [moving] | what a truck or dump gives, to whom |
| mission need and use rate | `supplyMission.ts:206-216` [moving] | trucks sent; use = fall of `ammo` + what was given |
| `fireSpPerMin`, reach | `supplyNet.ts:294, 332` [moving] | how far an operation can go |
| `worksRefill` | `supplyState.ts:353` [moving] | refill of fixed weapons |
| mean ammunition | `supplyBudget.ts:50-60` | whether supply binds |
| muster | `muster.ts:234, 275-293` | a new unit draws before it marches |

### 1.2 Rule

**The scalar stays the main weapon's and none of these readers changes.** Few-round weapons get their own
integer counters. So a squad out of rockets does not leave the line, does not stop denying ground and does
not look needy to a truck.

New module `src/sim/rounds.ts`:

```ts
export const ROUNDS = {
  grenades: { max: 6, sp: 0.05, perS: 0.5, from: ['truck', 'dump', 'town'] },
  rockets:  { max: 2, sp: 1.5,  perS: 0.1, from: ['town'] },
} as const;
export const ROUNDS_AB = { on: true, grenades: true, rockets: true };
```

- Unit fields: `nades: number`, `rockets: number`, `launcher: boolean` (all in `types.ts`, set in
  `world.spawnUnit`). `max` is per unit; `roundsMax(u, kind)` returns 0 for a unit that does not carry the kind.
- `sp` is supply per round. `perS` is rounds handed over a second. A fractional remainder is kept in a
  `WeakMap`, not on the unit.
- `max` counts throws by the squad (volleys), not single grenades.
- One writer per direction: `spendRound(u, kind)` and `giveRounds(world, u, kind, source, budgetSp, seconds)`,
  which returns the SP taken. Nobody else changes the counters.

### 1.3 Sources

| Source | Grenades | Rockets | Call site |
|---|---|---|---|
| Capital muster field | yes | yes | `muster.ts:275-293`, after the scalar |
| Own town or city stock (draw radius) | yes | yes | `settlements.drawSecond`, beside `refitAtTown` (line 260) |
| Truck at the front | yes | no | `convoy.handOver`, last in the budget |
| Forward dump | yes | no | same call (dumps use `handOver`, `convoy.ts:746`) |
| Works refill | no | no | |

- "Town" means a place that already serves as a depot: own, uncontested, linked (`SUPPLY_DESIGN.md` 5.9).
  This matches `V6_DESIGN.md` 4.1, "resupplied only at a depot".
- **Order inside a budget:** the scalar first, for every unit in reach; what is left goes to grenades. A
  grenade must never delay a shell.
- `handOver` filters on units whose scalar is not full. Widen the filter to
  `ammoNeed(u) > 0 || roundsNeed(u, 'truck') > 0` **only** there. Do not touch `meetsNeedy`, mission need or
  `rearmDuty`: grenades alone never send a truck.
- SP given as grenades must go through the same `noteFlow` / `noteGiven` accounting, or the lab's "delivered / used" drifts.
  Mission use must not count it, because use is computed from the scalar: pass the two parts separately.
- **Fetching rockets.** A carrier with 0 rockets goes to a town only when all of these hold: its owner is
  `reserve` or its front (never a sector screen, an axis or a detachment), a depot lies within 560 m in a
  straight line (about 700 m by the road; as built), no confirmed threat record touches its block, and fewer than 1 in 4 of that front's carriers are
  already away. It is a branch at the end of `rearmDuty`, status `status.fetchRockets`, given up after 120 s.
- A new unit starts with 0, as the scalar does (`production.ts:464`), and fills at the muster field. Units
  placed at match start and fixed crews start full; fixed crews carry neither kind.

### 1.4 Snapshot and UI

- `snapshot.ts:50`: `STRIDE` 33 -> **34**, field `rounds: 33`, packed as
  `nades + 16 * rockets + 256 * (launcher ? 1 : 0)`. It fits a float exactly. Update pack (line 163) and
  apply (line 273) together. `scripts/simhash.ts` must include the field.
- Unit card (`ui/selection.ts:53, 75`): pips under the ammunition bar, one per round, hollow when spent.
  Rocket pips only for carriers. Add the field to the card's change signature. Several units selected: sums.
- Unit counters on the map show nothing new. Strings: `sel.grenades`, `sel.rockets`, `status.fetchRockets` (Chinese and
  English, `ui/i18n.ts`).

---

**As built (`src/sim/rounds.ts`, table `ROUNDS`, switches `ROUNDS_AB`; `tests/rounds60`).** Counters `nades`, `rockets`, `launcher`,
`holdRockets` on the unit; one packed number in the snapshot record (`packRounds`, hold = bit 512). A truck fills magazines first and
grenades from what is left; towns and the capital fill both kinds. Both are cargo handed over; only ammunition is told to the supply mission.

## 2. Grenades

### 2.1 Now

Two mechanisms exist. The design text reads as if none did.

1. **Close assault**, `closeAssault.ts` with table `ASSAULT` (`squadTable.ts`): starts within 32 m of a
   suppressed defender, throws from 13 m every 1.3 s, damage 105, suppression 30, 80 % of the protection
   ignored. It costs .01 of the scalar, so the number of throws is in effect unlimited. Attackers only.
2. **AP grenades**, `upgradekit.ts`: a researched upgrade (`rules.json` `ap_grenades`), range 35 m, against
   vehicles only.

Works built into a trench line are worn down by `beltWorks.closeCombat` (line 122) alone:
`hp_per_second` 110 within 14 m.

### 2.2 Rule

| | Value |
|---|---|
| Carriers | `infantry`, `motor_inf`: 6 throws; `engineer`: 4. No crews, commander or recon |
| Range | 28 m (`throwM`; was 13); the assault starts at 40 m (`startM`; was 32) |
| Interval | 2.5 s (was 1.3: a squad now has 6 throws, not 12) |
| Damage, suppression, morale | 105 / 30 / 14 up to 15 m, falling linearly to 60 % at 28 m |
| Minimum distance to own foot | 12 m from the target; else hold the throw |

Extend `ASSAULT`; do not add a second table. `volley` spends `nades` instead of the scalar, and one module
(`closeAssault.ts`) stays the only one that throws at foot troops.

**Effect by cover** uses what is there: `kept = garrisonBlastMul ?? insideBlastMul ?? protectionAgainst().blast`,
then `grenadeShare(kept)`. `through` becomes a row per cover kind:

| Target in | `through` (share of protection ignored) |
|---|---|
| open, field cover, trench bay | 0.8 |
| house | 0.7 |
| pillbox, bunker (garrisoned structure) | 0.5, and only from within 15 m |

### 2.3 Automatic use

1. **Assault** (ladder rung 4, `squadLadder.ts`): as now, with the counter. At 0 grenades `canAssault` is
   still true, but the squad closes to 13 m and fights with its rifles at `chargeDamage`; it does not stop
   28 m away with nothing to throw.
2. **Trench works**: in `closeCombat`, a squad with grenades gives the full `hp_per_second` and spends one
   throw every 5 s; one without gives half. There stays exactly one resolver.
3. **Close defence** (new): a squad with rung `position`, `cover` or in a bay, not pinned or routing, throws
   at a **known** foot enemy within 28 m. Limits: at most one throw per 4 s, only at a target that is
   assaulting, bounding or within 20 m, and it keeps the last 2 throws for targets within 15 m. Call it from
   `combat.updateWeapons` where `kitFire` is called (line 287), after a cheap test on `nades > 0` and time,
   with one owner-filtered query a second per squad in contact.
4. **AP grenades** stay a research item. The throw costs one `nades` instead of .01 of the scalar. Nothing
   else about it changes; section 3 supplies the ordinary anti-tank tool.

### 2.4 Seen and heard

- Reuse the `explosion` event, radius 2, kind `he` (scale about 0.27 in `render/fx/ordnance.ts`). Emit it
  from the deferred resolution, not from the throw, so that what is drawn is what was resolved (axiom 7).
- No thrown mesh and no new animation: at game zoom it is not visible, and the soldier art has no throw clip.
- Sound: the small-blast recipe that the event already selects. At most 4 grenade sounds per 200 ms within
  one screen area, because of the voice cap (`V6_DESIGN.md` section 9).
- Battle report: the weapon id `grenade` keeps its cause (`stats.ts`, `CAUSE_OF`).

---

**As built (`closeAssault.ts`, table `ASSAULT`).** Throws from 28 m at most (weaker beyond `fullM`), an assault starts at 40 m.
`closeDefence`: a squad in position throws back every 5 s at 0.6 of the effect, keeps its last two for the very near, and while it lies
in ambush for a tank throws only at men who are upon it. Lab: `nade-trench`, 4 squads against 3 dug in: 77 % of the defenders suppressed
against 4 % without (48 seeds); `nade-defence`: +17 % for the defender (48). The cap on grenade sounds is the one of the
small-burst category (`audio/battleCats.ts` `expSmall`): one start per 0.1 to 0.2 s, four voices at most (test in `audio-shots.test.ts`).

## 3. Rocket launchers

### 3.1 Attachment, not a unit

**Recommendation: a one-man launcher attached to every third rifle squad.**

| | Attachment | Separate small unit |
|---|---|---|
| Unit count | none added | 1 per 3 squads adds roughly 10 % more units to every think, slot, lift truck and post (target 2,500 units) |
| Control | moves, digs and takes cover with its squad | needs its own ladder role, posts, escort, sector quota and reserve rules |
| Survival | the squad is its cover | one or two men die to any burst |
| Player | nothing to manage | one more kind to find and select |
| Tuning | share, rounds and weapon row: three numbers | the same plus price, build time, population, mix |
| Loses | cannot be massed by hand | could be massed |

The last row is the one real cost. It is covered by raising the share, not by a second mechanism.

### 3.2 Who carries one

- Table `ROCKET` in a new `src/sim/rocketTeam.ts`: `share: 1/3`, `unlockS: 240` (medium tanks unlock at 240),
  `types: ['infantry', 'motor_inf']`.
- `launcher` is **issued** at the muster field or at a town draw, when the side's carriers are fewer than
  `share` x its rifle squads. Squads are visited in id order, so it is deterministic. This also equips the
  starting army after 240 s and makes up losses, with no production queue.
- The launcher is lost with the squad, or when 2 or fewer men are left. It has no price of its own: rockets are paid for as
  supply (1.5 SP = 0.75 M each at `SUPPLY_ECON.mPerSp`).

### 3.3 Weapon

New row in `weapons.csv`: `rocket_launcher`, `direct_projectile`, range **80**, minimum 10, interval 8 s,
damage 420, penetration **100**, accuracy 0.55, blast 3, suppression 12, not while moving, `ammo_cost` 0,
muzzle speed 90.

Resolved by the existing path (`fireDirect`, `resolveDirectHit`, `hitOn`), so facing works as for any gun:
chance = (penetration at range - plate + 30) / 60, held to .05-.95, and penetration falls by 20 % at full range
(`armourFacing.ts:79-89`). That gives:

| Target | Front | Side | Rear |
|---|---|---|---|
| Light (45/25/15), 40 m | .95 | .95 | .95 |
| Medium (95/60/35), 40 m / 80 m | .42 / .25 | .95 / .83 | .95 / .95 |
| Heavy (140/90/55), 40 m / 80 m | .05 / .05 | .50 / .33 | .95 / .92 |

One defeating hit takes 756 of a medium tank's 2,730 HP, 945 on the rear. A squad has two rounds, so one
carrier never kills a medium tank alone; two or three from the flank do. That is the intended size.

- It fires at vehicles only. Exception: a garrisoned pillbox or bunker within 60 m when no plated vehicle is
  known within 200 m, at half damage. Never at foot in the open.
- It needs its own path, `rocketFire(world, u)`, called next to `kitFire`: the secondary-weapon picker skips
  vehicles (`combat.ts:290`), and `Unit.secondary` would make every unit of that type a carrier.
- One man fires: full damage while the launcher exists, no `firepowerScale`.
- `lastFiredAt` is set (concealment is lost for 6 s, as for any shot).

### 3.4 When it fires (automatic)

In order, for a carrier with a round, halted, not pinned, not routing:

1. Candidates: known plated vehicles within 80 m with a line of sight.
2. **Good shot:** `chanceFrom(w, pos, t) >= 0.5` -> fire. The best is chance x damage; one already hit wins a tie.
3. **Close defence:** the tank is within 35 m and chance >= 0.2 -> fire.
4. Otherwise wait and keep the squad's rifles silent toward that tank's infantry **only** while the squad is
   concealed (forest, house, bay) and has not been fired on; at most 20 s for a target. This is the ambush.
5. At most two carriers fire at one tank in the same second (use the over-kill tally, `tacticsFire.commitFire`).

Ladder change: rung 3 `tank` (`squadLadder.ts`) says "a tank it cannot hurt". A squad with a rocket and a
target within 120 m **can** hurt it: it takes cover in place and does not fall back. It never moves toward a
tank by itself. `tacticsSense.hasAntiTank` counts a carrier with a round as anti-tank within 80 m only, and
`dangersTo` (`armourFacing.ts`, reads the primary weapon only) must include it, so that hulls turn
toward it and unescorted tanks are wary.

**`ARMOUR_FACING_AB.waitSide`** (the facing table refers to this spec):

- Rockets use rule 2 above, always on, whatever that switch says.
- AT guns: use `waitSide` only for a gun that is set, concealed and not under fire. Keep the switch **off**
  until the lab shows a gain (section 9, step 4).
- Tanks: never. A tank that waits is a tank that stands still. Restrict `waitsForSide` to `kind === 'crew'`.

### 3.5 AI and player

- AI: `cityai.ts` needs no change. When known enemy armour is above 20 % of what is known (the test it already
  makes for AT guns), `share` rises to 1/2.
- Sector dealing: of two squads equally near, a sector with known enemy armour opposite takes the carrier.
- Player: automatic. One new option on the unit card, "hold rockets" (a toggle per unit; command
  `holdRockets { unitIds, on }`). `focus` on a tank makes carriers fire at chance >= 0.2.

### 3.6 Seen and heard

- One soldier of a carrier squad has a launcher in his kit (`render/units/kits.ts` is the place; medium tier:
  the same instanced soldier with one more prop, only at the zoom where props are drawn).
- Flight: the AP projectile with a smoke trail look of its own in `fxRouter.ts`; back-blast by the `muzzle` event with
  `weapon: 'rocket_launcher'`. Sound: one new recipe in `audio/recipesGuns.ts`.
- `stats.ts`: new cause `rocket` in `REPORT_CAUSES` and `CAUSE_OF`; strings in `i18n-report.ts`.

---

**As built (`rocketTeam.ts`, table `ROCKET`, switches `ROCKET_AB`; `tests/rounds60`).**
- Lab `rocket-medium-side`: 52 % destroyed, 85 % at 20 % strength or less; heavy tank front 0 %, rear 54 %. `tri-rifle-at-v-medium`
  went from +0.44 to +0.28 to +0.07 (24 seeds); the AT gun's loss of penetration over range is unchanged.
- Fetching: a depot within 560 m in a straight line; the squad may be its front's, a reserve's, or a sector's that keeps at least
  `Sector.required` squads without it. It leaves the sector through `transfer`, and the budget does not deal it until it is back.
- A focus order on a plated target brings a squad with a loaded launcher to 0.9 x 80 m, not to rifle range.
- The enemy counts a launcher once he has seen the squad (`armourFacing.launcherSeen`); he does not know its rockets or the hold.
- The rocket leaves a smoke trail (`fxRouter.TRAIL_ROCKET`, the shell trails' ribbon pool). `ARMOUR_FACING_AB.waitSide` is on.
- The third man of a carrier squad has the launcher in his hands (kit bit 512, `kits.LAUNCHER_MAN`; `assets-src/units/add_launcher.py`
  adds it to the shipped soldier without a new bake). A squad down to two men no longer shows it.
- Not built: its own sound recipe (it uses the mortar tube's), dealing carriers to sectors by threat.

## 4. Truck-towed anti-tank gun

### 4.1 The tow truck is a state of the gun, not a unit

**Recommendation: no second unit.** A towed gun gets the state *limbered*: gun and truck are one unit, drawn
as a truck pulling a gun. A separate truck would double the unit count of guns, need hitching rules, orders
and a retreat of its own, and could be mistaken for a supply truck by 94 tests in `src/sim` (4.5).

The machinery exists. `Unit.mounted` already means "in a truck": cannot fire (`combat.ts:260`), denies no
ground (`supplyField.ts:288`), does not wade (`riverProfile.ts:94`), rides at `motorSpeed`, takes more
damage, travels in the snapshot as flag bit 64. `movement.handleMount` (line 288) runs it.

### 4.2 Rules

Table `TOW` in a new `src/sim/tow.ts`:

| Key | AT gun | Howitzer |
|---|---|---|
| Hitch / unhitch (s), after packing / before setting up | 4 / 4 | 8 / 8 |
| Pack / set up (s), as now (`units.csv`) | 4 / 5 | 6 / 6 |
| Towed speed, share of `MOTOR.speed` (5.2) | 0.85 | 0.7 |
| By hand (m/s), as now | 0.9 | 0.7 |
| Limber for a trip longer than (m) | 120 | 180 |
| Unlimber when a known enemy is within (m) | 300 | 450 |
| Damage while limbered | x1.4 | x1.4 |

- `isMotorized(u)` (`upgradestats.ts:192`) must stay false for guns: lifts, upgrades and unit cards read it.
  Add `ridesTruck(u) = isMotorized(u) || tows(u)` and use it in `handleMount` and `march.ts:82`.
  `handleMount` reads its constants from the row of the unit (`MOTOR` or `TOW`).
- Order of states: set -> packing -> packed -> hitching -> limbered -> unhitching -> packed -> setting -> set.
  Packing is already handled before mounting (`movement.ts:377`).
- **Under fire:** a limbered gun hit within the last 3 s unhitches where it stands if a tank is known within
  150 m, else drives on to the next cover. A set gun does not limber while a known enemy is within 120 m.
- **Truck loss:** none modelled. The truck is part of the gun's 360 HP.
- **Grid:** a limbered gun uses the wheeled grid at slope 22 (`world.nav(true, 22, true)`). `navFor` caches by
  unit type (`world.ts`, `navOfDef`), so the limbered test must come **before** that cache. Its path is
  dropped and asked again at every hitch and unhitch.
- **Last stretch:** if the goal is not on the wheeled grid, the truck stops at the nearest wheeled point and the
  crew pushes the gun the rest (foot grid without fords), at most 80 m. The placement (4.3) must respect that.
- **Fords:** `FORD_RULES.towed` stays: neither state wades. A gun never unhitches within 25 m of a deck.

**Built (step 2, first part; `src/sim/tow.ts`, `tests/tow60`, lab `tow-move`, `tow-howitzers`):** the limbered state on
`Unit.mounted` (`movement.handleMount` -> `tow.towStep`), table `TOW`, switch `TOW_AB`, the truck's grid in `world.navFor`,
the towed speed, hitch before set-up. As built:
- A gun limbers only where a truck can stand where it is, and at the goal or within `TOW.pushMaxM` (80 m) of it. The
  truck then stops at the nearest ground it stands on, the gun unhitches and the crew pushes it the last stretch
  (`movement.handleMount`, `tow.notePush`); it does not limber again for that goal.
- One radius both ways: it neither limbers nor stays limbered with a known enemy within `unlimberEnemyM` (the
  separate 120 m rule is inside it).
- Damage x1.4 limbered (`damage.ts` asks `tow.towDamageMul`).
- After the compatibility review (tests `towReview60`): only an armed fighting unit counts as the enemy near (not a
  truck or a staff car). A gun that falls back (rout, retreat, evacuation, a withdraw stance) stays limbered whatever
  is near and limbers under fire to get away. Held at a crossing, or let through and not yet over the deck, it
  neither hitches nor unhitches unless an enemy is near (`crossingArbiter.atDoor`, switch `TOW_AB.door`); the door
  reads what a unit is (vehicle or not) again when it releases it. A mounted unit is slowed when suppressed (x0.7),
  pinned (x0.25) or cut off (`supplyMoveMul`), as one on foot is. The player may forbid the tow per gun: command
  `holdTow` (`Unit.noTow`, in the snapshot beside the rounds).
- Status on the unit's card: `status.hitching`, `status.towed`, `status.unhitching`. The player's move order limbers
  the gun by the same rule.
- Drawn as the troop truck with the gun on a tow bar behind it, barrel to the rear, lowered (`render/unitViews.drawTow`,
  `units/convoy.stepTow`): the gun follows the truck through turns; hitching, the truck backs up 3 m to the gun and
  the gun swings onto the bar; the crew ride. `.probe/6.0/visual/stageE-tow.png`.
- Lab: six anti-tank guns over 1,200 m of road in 87 s against 431 s by hand.

**Open:** cost (4.4). Placement by sectors: built, see 4.3.

### 4.3 Placement by sectors

Now `sectors.support` [moving] gives a manned sector up to `supportLine` (2) direct-fire crews 18 m
behind its stand line and `supportDeep` (1) indirect one, by distance alone. MGs and AT guns share the quota.

1. **Separate quotas:** `supportMg` 2, `supportAt` 1, `supportDeep` 1. `supportAt` is 2 where known enemy armour
   stands opposite, 0 where no ground in front is passable for tanks.
2. **Tank ground:** sample 5 bearings (facing -50, -25, 0, 25, 50 degrees) at 50, 100, 150 and 200 m from a
   candidate. A sample counts if it is passable on the medium tank's grid (`world.nav(true, 31)`) and in line
   of sight. Cache per sector; recompute when the sector is cut again.
3. **Candidates:** along the sector at -80, -40, 0, 40, 80 m, set back 15, 40 and 70 m. Score:
   - share of samples that count (weight 1);
   - +0.3 for a trench bay, forest edge or house wall within 15 m;
   - +0.3 when the gun looks **along** the line: the angle between its bearing to the sector's middle front and
     the enemy's way in is at least 45 degrees (it will see sides);
   - +0.2 for the reverse of a crest that still has 100 m of field;
   - no candidate with a wheeled point farther than 80 m away, or a crossing mouth within 40 m.
4. **Hysteresis:** a set gun moves only for a score better by 0.4, and not within 60 s of its last shot. After
   3 shots from one place it may shift to the second-best candidate, by hand.
5. On an axis, guns follow the party limbered, 250 m behind its head, and unlimber on the objective or when the
   party's planner holds. Free guns with no sector stand limbered with the operational reserve, as the
   anti-tank reserve. This changes the "no crews in the reserve" rule (`defence.ts:465`) for `at_gun` only.

**Built (`src/sim/supportPosts.ts`, table `SUPPORT`, switch `SUPPORT.on`; `sectors.support`, `sectorAxis.axisGuns`,
`defence.ts`; `tests/support60`, lab `at-placement`):**
- **Quotas (1):** a manned sector takes `mg` 2 machine guns, `at` AT guns and `SECTORS.supportDeep` 1 indirect weapon.
  `at` is 1; 2 (`atArmour`) with enemy armour the side knows of within 700 m in front of the sector; 0 where none of
  the 20 samples in front of its middle is passable for a medium tank (`atQuota`).
- **Tank ground (2):** as specified (`tankGround`: 5 bearings x 4 distances, the medium tank's grid, line of sight from
  1.2 m). Cached per sector until its middle moves 20 m or it turns.
- **Candidates (3):** 5 x 3 as specified (`atCandidates`, `atScore`). Cover bonus: `terrain.coverAt` > 0 at the place
  (forest, town, house wall), not a search within 15 m; a trench bay is not looked for. Along the line: the bearing
  from the place to the ground 60 m before the sector's middle is at least 45 degrees off the facing. Crest: the
  ground 25 m ahead is 1.5 m higher and two of the five 100 m samples are still seen. Refused: no truck ground within
  `TOW.pushMaxM` (80 m), a crossing mouth within 40 m. The second gun of a sector takes the best place at least 60 m
  from the first. With no candidate the gun gets the old post 18 m behind the line.
- **Hysteresis (4):** a set gun moves only for a place better by 0.4 (`atPost`), and no support weapon (MG, mortar,
  gun) is given a new post within `tenureS` 90 s of taking its seat or within `quietS` 60 s of its last shot, unless
  the stand line moved more than `moveM` 150 m (`keeps`). **Not built:** the shift to the second-best place after 3 shots.
- **On an axis (5):** up to `axisGuns` 2 free AT guns within 900 m of the tail follow a main effort of the HQ (not a
  shoulder, a holding attack, a counter-stroke or the player's arrow): their place is 250 m behind the body's head on
  the line back to the tail and is laid again when the head has moved 150 m, so each move is a trip long enough to be
  towed (`tow.ts` limbers by its own rule; nothing here forces the state). When the party's planner holds or its line
  is within 90 m of the objective they get the best AT place at the head and stand (`hold`). They are released when
  the arm ends. Their intent is the axis's; they are not on its roll.
- **One holder at a time (`SUPPORT.oneHolder`, `supportPosts.gunTaken / gunFree`).** Planning only (which post): an axis takes a gun that has had a holder only within `axisNearM`
  300 m of its tail (a first take: 900 m); an axis that ends hands its guns straight to the nearest manned sector
  short of its quota (`sectors.adoptGun`, counted `supportJoined:fromAxis`), which lays the post at its next look.
  The tenure half (not taken by the other holder for `tenureS`) is built but OFF (`SUPPORT.holderTenure`): whether a
  unit may leave a command is the command priority mechanism's (`unitIntent.transfer`).
  Before (crew trace): sector -> axis -> none -> sector within 16 s, goals 400 - 900 m apart. Tested by unit only
  (`tests/pace60`); not yet measured on `at-placement`.
- **`SUPPORT.atPlace`** (true): `false` keeps the quotas and seats and gives the old place behind the stand line.
- **The anti-tank reserve (5):** `defence.fitReserve` lets a free `at_gun` into the operational reserve (the other crew
  weapons stay out). It ranks last, is never of the core and goes on no counter-stroke. The sectors' support is dealt
  first; a sector that later comes short of its AT quota draws a gun from a held reserve. The guns stand at the
  reserve's posts; they are not kept limbered (a towed gun unhitches when it arrives).

**Measured (`at-placement`, one seed, 240 s; not a result yet):** in neither variant does an AT gun fire. With
`SUPPORT.on` the guns move 85 % of their time, set up 7 %, have an enemy in range 16 % and fire 0 %; five of six are
lost to tanks. With it off: 64 % moving, 9 % setting up, in range 8 %, 0 % firing, three lost; 23 % of their time
they stand with no enemy near. The separate quota sends a gun to every sector with tank ground instead of the two
nearest, by hand (a trip under 120 m is not towed), and the line falls back under the tanks before the guns are set.
What keeps a set gun from firing with an enemy in range is on the crew side (`behaviorCrew`, `crewHold`), not in the
placement. Settled since: a crew's own place (a sight line, out of shellfire) is kept while its mission keeps the
post it was taken from (`crewHold.crewStand`, `CREW_HOLD_AB.stand`), and an exposed gun no longer waits for a flank.

### 4.4 Production and cost

- AT gun: P 90 -> **100**, M 70 -> **85** (the truck). Population 3, build 30 s, unlock 45 s: unchanged.
- Howitzer: unchanged price; it already costs 100 / 170 and gains the truck to make the HQ group possible.
- Weight 10 and cap 6 stay; `cityai` already multiplies the weight by 1.6 against armour.
- Renderer: model `troop_truck` exists and `gun:<type>` exists; draw the gun 4 m behind the truck, on its track.
  LOD entries from `lodTable.ts:34-37`. Sound: the truck loop.

### 4.5 The role flag

Now 94 lines in 64 files of `src/sim` test for the id `supply_truck`. No new truck unit is added, so nothing breaks
today. The flag is still worth it: stage F adds a rocket truck and an anti-aircraft unit.

`UnitDef.role: 'combat' | 'supply' | 'command' | 'transport'`, a new column in `units.csv`, checked by the loader. Two helpers
in `formulas.ts`: `isSupplyTruck(def)` (role `supply`) and `isCombatant(def)` (role `combat`).

**Built (step 0; `tests/roleFlag60`):** column `role` in `units.csv` (`supply_truck` supply, `commander` command, `train`
transport, the rest combat), required by the loader; `formulas.isSupplyTruck(def)`, `isCombatant(def)`. In `src/sim`
every test of the id became `isSupplyTruck`; where the truck and the commander were shut out side by side it became
`isCombatant` (31 sites). Sites that shut out the truck only still do (`!isSupplyTruck`): there the commander counts
today, and `isCombatant` would change behaviour. The id is still named in `scale.ts` and `formationTable.ts` (tables
keyed by id) and where a truck is spawned or looked up. No effect: lab `bridge-mixed-56`, `supply-in-contact`,
`pincer-vs-counter` identical on the same seeds, `simhash` identical for 3 game minutes on seeds 7 and 11.

**A. Means "the logistics vehicle" -> `isSupplyTruck`:**
`behavior.ts` 55, 61, 160, 172 · `behaviorOps.ts` 53, 179 · `cityai.ts` 20, 24 (weights by id: stay) ·
`combat.ts` 135 · `config.ts` 25, 86 (tables by id: stay) · `convoy.ts` 654 · `crossingTraffic.ts` 117 ·
`damage.ts` 92, 111 · `demolition.ts` 362 · `formationTable.ts` 198 (table: stays) · `formulas.ts` 73 ·
`goalCounters.ts` 29 · `liftRide.ts` 165 · `opening.ts` 146 · `operations.ts` 92, 102 · `rail.ts` 183, 231 ·
`scale.ts` 29 · `settlements.ts` 313 · `sim.ts` 395 · `supply.ts` 63 · `supplyNet.ts` 291, 340 ·
`upgradestats.ts` 41 (table: stays) · `world.ts` 296.

**B. Means "not a fighting unit" -> `isCombatant`:**
`behaviorOps.ts` 74 · `cityai.ts` 164 · `command.ts` 141, 152, 383 · `convoy.ts` 287, 758, 764 ·
`corridor.ts` 71, 254 · `defence.ts` 465 · `demolition.ts` 325 · `directive.ts` 49 ·
`doctrineai.ts` 78, 179 · `doctrines.ts` 118 · `drawnAxis.ts` 109 · `duelStorm.ts` 80, 123 · `econ.ts` 143 ·
`econai.ts` 68 · `econwar.ts` 94 · `encircle.ts` 34 · `events.ts` 422 · `exitBlock.ts` 127 ·
`frontAssembly.ts` 262 · `frontLineHold.ts` 103 · `frontSpear.ts` 154 · `frontTiers.ts` 29 · `frontops.ts` 24 ·
`fronts.ts` 188, 220 · `homeguard.ts` 260, 457, 483, 550 · `infiltration.ts` 84, 437, 468 · `muster.ts` 100 ·
`operations.ts` 146 · `pocketCommand.ts` 56 · `production.ts` 348, 464 · `roam.ts` 40 · `roamHunt.ts` 127 ·
`sectorContact.ts` 31 · `sectors.ts` 196, 1220 · `settlements.ts` 236 · `storm.ts` 264, 277 ·
`supplyBudget.ts` 52 · `supplyField.ts` 289, 594 · `supplyMission.ts` 164 · `supplyState.ts` 109, 226, 304 ·
`tacticsFallback.ts` 37 · `tacticsSense.ts` 78 · `theatre.ts` 742 · `theatreHold.ts` 60 · `theatreq.ts` 17 · `zoc.ts` 26.

**C. Pictures and sound, by id, stay:** `ui/battleReport.ts` 9 · `ui/i18n.ts` 378, 385 · `ui/icons.ts` 22, 58, 74 ·
`ui/menu/items.ts` 28 · `ui/menu/lockup.ts` 12 · `ui/musicCues.ts` 71 · `render/icons.ts` 116 ·
`render/supplyFlows.ts` 164 · `render/unitCounters.ts` 19 · `render/unitModels.ts` 110 ·
`render/units/{labLineup 15, labScenes 31, lodTable 34}.ts` · `audio/vehicles.ts` 18, 84 · `audio/offline/scene.ts` 107, 108, 145.

**D. Scripts (28 lines) and tests (43 lines)** stay: they name the unit they place.

Rules for the change: B sites that also exclude the commander keep doing so (role `command` makes `isCombatant` false; check each
site that today **includes** the commander). It must be a change with no effect: `scripts/simhash.ts` gives the
same hash before and after. A test greps `src/sim` for `def.id === 'supply_truck'` and expects 0 outside tables.
The list shows line numbers of this day; the four engineers' files will have moved.

---

## 5. Barrage and the HQ artillery group

### 5.1 Now

- Every shell is aimed at a **unit** (`combat.ts` `fireIndirect`, line 455). Nothing can fire at a place.
- Guns choose for themselves; those of a tiered front prefer the densest enemy cluster (`frontTiers.barragePoint`,
  line 55, and `barrageBonus`).
- Counter-battery is a score bonus (`combat.ts:565`) for a gun near a sound-ranged fix. The enemy gun must still
  be known or recently seen.
- `drawnAxis.ts` (comment at `AXIS`): "There is no HQ artillery group yet (stage E)".

### 5.2 Fire at a place

Split `fireIndirect` into the aiming part and `fireAt(world, u, w, point, sigma): boolean` (arc, clearance, projectile). The
unit version calls it. `updateWeapons` takes `u.fireOrder` (a place) before `targetId` when set. The projectile
has `targetId: null` already, so resolution, damage and effects need no change.

### 5.3 The group

- **Members:** howitzers only. Mortars stay with sectors and parties.
- **Size:** `round(0.6 x howitzers)`, from 3 guns up; below 3 there is no group and all stay as now. A side has at
  most 14 howitzers (production cap 0.4 x 36), 21 with two doctrines, so the group has at most 8 (table `groupMax`).
- **Batteries:** 3-4 guns, standing 40 m apart. One battery up to 5 guns, two from 6.
- **Position:** one per battery, on wheeled ground, 200-350 m behind the stand line of the most important sectors (main
  effort first: `SectorBoard.mainSector`, then the highest threat), within 60 m of a road if there is one, in own
  supplied ground (`cutAt` false), not within 250 m of the other battery. It moves only when its
  main task is out of range (560 m, minimum 120), at most every 120 s, one battery at a time. It moves **limbered**;
  at 0.7 m/s by hand the group could not exist.
- Scoot as now after 6 salvos, but inside a mission only between missions, unless shells land within 100 m.

### 5.4 Ownership

- `unitIntent.ts` [moving]: `MissionOwner` gains `'fire'`; `OWNER_PRIORITY.fire = 58`: above sector 40, reserve 50
  and works 55, below axis 60. NOT_ASSAULT already keeps howitzers off axes. The home guard (80) and the
  player (100) can take guns.
- A standing task `kind: 'fire'`, target `fire:group`, holds the guns. `transfer` with stance `hold`, goal =
  the gun's place. `onRelease('fire', ...)` strikes a lost gun off. The audit counter `takenWithoutTransfer` must stay 0.
- The fire planner runs in the HQ think after `thinkAxes` (`command.ts:273`). The sectors' budget and `support` run
  elsewhere, in every front think, so there is no fixed order between the two. None is needed: `fire` outranks `sector`,
  and `support` lets go of a unit whose intent is another mission's (it already does).
- `behaviorCrew.thinkArtillery`: a gun with owner `fire` goes to its place, sets up and obeys `fireOrder`; without
  an order it selects targets as now, so an idle group is not silent.

### 5.5 Fire missions

New `src/sim/fireMission.ts` (state machine, table `FIRE`) and `src/sim/fireTable.ts`.

```ts
interface FireMission {
  id: number; kind: 'player' | 'defensive' | 'preparation' | 'rolling' | 'counterBattery' | 'interdiction';
  shape: { a: V2; b: V2; halfW: number };          // a line with a width; a box or a point is a special case
  rounds: number; fired: number; notBefore: number; until: number;
  state: 'waiting' | 'firing' | 'done' | 'cancelled'; reason: string;
  guns: number[]; observed: boolean; taskId?: number;
}
```

One mission a battery at a time. Aim points are spread evenly over the shape, taken in turn by gun and salvo
number (no random choice of point; scatter comes from `rngScatter`). Missions are kept on `HighCommand.fire`, so they travel in the
snapshot with the rest of the command (every 4th snapshot).

| Kind | Trigger | Shape | Rounds a gun | Priority |
|---|---|---|---|---|
| `player` | drawn by the player | as drawn | as drawn, default 6 | 100 |
| `defensive` | threat record level >= 2, or level 1 closing within 300 m of the stand line | 120 x 40 m across the way of the mass, centred on its `leadPos` (else `pos`) moved ahead by flight time x closing speed | 4, repeated while the record stands | 80 |
| `rolling` | a main effort is `active` and its prep was fired | line 120 m wide ahead of the party (5.6) | 1 a step | 70 |
| `preparation` | a main effort is `forming` and ready | up to 3 known enemy clusters or works within 150 m of the entry and the head | 6 | 60 |
| `counterBattery` | a fix in `batteryReveals` within range, younger than 20 s | circle of 60 m (the fix's own error, `OPS.batteryRevealError`) | 3 | 50 |
| `interdiction` | nothing else for 20 s, ammunition above 60 % | a point of `vulnerablePoints(enemyFeedRoute(...))` (`supplyLines.ts:204, 251`): bridges first, then junctions | 1 every 25 s, 90 s | 20 |

- A higher kind interrupts a lower one after the salvo in the air. `preparation` keeps its battery from 20 s before
  H-hour unless the threat level is 3.
- No defensive mission within `howitzerSafeM` (70 m) + 2.45 sigma of own troops (`friendlyRisk` generalised to a
  place). The aim moves away from them, at most 60 m, else the mission is refused (`tooClose`).
- Interdiction asks the feed route at most every 30 s per enemy, from the cached network. Fire at a bridge
  damages it (`noteBridgeHit`): skip a bridge that a planned axis of ours has on its `route`.

### 5.6 Preparation, H-hour, rolling barrage

- **H-hour** is when a task leaves `forming`: `drawnAxis.stepTask` [moving], `ready && !t.hold` (line 392). Add
  `Task.prepUntil?: number`; the condition becomes `ready && !t.hold && now >= (t.prepUntil ?? 0)`.
- When a main effort's task (not `holding`, not a shoulder, not the player's arrow unless a battery is idle)
  reports 60 % present, the fire planner opens the preparation and sets `prepUntil = now + 45`
  (6 rounds at 9 s = 54 s; the last shells land as the party crosses its own line). It may never be more than 60 s
  after `ready`: no guns in range, no shells or no observer means no preparation, and the attack does not wait.
- For a pincer, prep goes to the main arm. The feint is not prepared: its fire would show nothing new.
- **Rolling:** the line stands `leadM` ahead of the party's foremost squad along the current leg and moves with it, never back.
  `leadM` = 110 m observed, 150 m map fire (blast 27 m + 2.45 sigma + margin). It ends 80 m before the objective's
  far side, when the party halts for 30 s, or when the gun's rounds are down to 3. One salvo of the battery every
  12 s. Its task is suppression, so lateral spacing is 30 m.
- The party reads one thing back: `Task.fireLift` (time of the last planned salvo), so that `fireGroups`' "go" may wait up
  to 8 s for it. Nothing else depends on the guns.

### 5.7 Dispersion

`DISPERSION` (`config.ts:54`): howitzer sigma = 6 + .012 per metre. Multipliers, one of the first three, then the rest:

| Case | Now | Proposed |
|---|---|---|
| Observed now | x1 | x1 |
| Seen within the memory (stale) | x1.8 | **x1.4** |
| Never seen: map fire (interdiction, unseen sector) | x1.5 | **x2.2** |
| Spotter (commander, gun optics) | x.7 | x.7 |
| Observer on height, tower or manned work | x.85 | x.85 |
| Repeated fire on one place, observed: salvo 2, 3 and later | none | x.85, x.7 |

**As built:** the rows "stale" and "never seen" are gone from `DISPERSION`: guns choose only seen targets (6.3). Map fire (the player's
barrage) has `FIRE.mapSigma`.

The present order is backwards: a target seen five seconds ago scatters more than one never seen
(`combat.ts:413`). The memory's position must also be used: today a stale target is aimed at its **true** place (`leadPoint` reads `t.pos`;
section 6.3).

### 5.8 Cost

- Shells come out of the gun's load and are paid as all supply is. Nothing is charged twice.
- `SUPPLY_ECON.heavySp` (`supplyTable.ts:154` [moving], "rows only") gains `howitzerRound: 0.4` and
  `mortarRound: 0.15`. They are the **planning price**: demand 4 x 0.10 and demand 2 x 0.075. A test
  asserts that the rows equal `supply_demand x ammoCost`, so the table cannot drift.
- A mission asks for `rounds x guns x price`. Preparation and rolling open only when every gun's load covers its rounds
  plus a reserve of 3, and the battery's supply trace is not cut. A prepared attack asks the battery's supply mission
  (`<front>g`, `SUPPLY_AB.batteries` [moving]) to fill the guns first.
- Ceiling: `FIRE.spPerMin` = 16 for the group (six guns in steady fire: 6 x 6.7 x .4). When supply binds
  (`supplyBudget`), only `player` and `defensive` missions open.
- The rows are for shells of existing guns only; `rocketSalvo` stays for stage F.

### 5.9 The player

- Tool **M** "Barrage" in `ui/drawTools.ts` beside L and T (`DRAW_KEYS`; B is the contract directive, `ui/input.ts:15`): click = a circle of 40 m;
  drag = a line 40 m wide; Shift+drag = a box. The preview shows guns in range, rounds, SP and dispersion as a second outline.
- Commands: `orderBarrage { a, b, halfW, rounds? }`, `cancelBarrage { missionId }`, `setAutoArtillery { on }`.
  Handlers in `commands/drawn.ts`, validated by `fireMission.openMission` as the AI's are.
- Failure reasons: `NO_GUNS`, `OUT_OF_RANGE`, `TOO_CLOSE`, `NO_AMMO`. Out of range with a group: the battery moves there, and the
  order waits up to 180 s.
- **Automatic while nobody commands it.** After a player's mission the group stays under the player for 60 s, then returns to
  automatic. `setAutoArtillery off` means only the player's missions are fired (for the group; sector guns
  and mortars go on). A gun the player orders by hand leaves the group while the order stands.
- The map shows active missions (own only): the shape hatched, a count of rounds left, Delete cancels. Reuse the
  drawn-order ink. The warning that enemy shells fall is the existing alert.

### 5.11 At the scale of the war, and what follows (2026-12-24)

Scenario `guns-wide`: 150 units a side with 16 howitzers and 4 mortars, 300 s, guns firing only at what is seen (6.3). One side has
the HQ's artillery group, the other has not, and the reverse (`FIRE_LAB.sides`); a run's units lost, with the group less without:

| | units lost | lost to howitzers | howitzers lost |
|---|---|---|---|
| group, forward counter-battery, all missions (16 seeds) | -1.2 +-1.4 | -2.4 +-0.9 | -1.7 +-0.4 |
| group and its posts only, no missions (16 other seeds, a later tree) | -2.4 +-2.6 | -2.7 +-1.3 | +1.9 +-1.0 |

- **The missions hardly fire.** With 8 seeds: at most one round a run. A howitzer mission keeps about 96 m from own troops (70 m and 2.45
  sigma) and a squad sees 100 m, so a squad can observe only from a ring 4 m wide. Batteries stand 300 m and more behind their line:
  counter-battery was refused as unseen 65 to 460 times a run. It has no eyes before recon aircraft exist.
- **Nor would eyes alone make them pay.** With a perfect observer (`FIRE_LAB.eyes`, 8 seeds, one side) counter-battery fired 58 rounds a run and the
  enemy lost no more howitzers for it (+0.6 +-1.3).
- `FIRE_AB.hq` stays **off**. The forward battery (`fireCounter.ts`) is not developed further.

**Its successor is the artillery battle group** (`groups/groupFires.ts`, with `COMMAND6_AB.on`): each artillery group is one battery and
supports one other group (`GroupTask.supports`). Preparation on that group's objective from `ready` until its `go`; defensive fire before the
ground it holds; counter-battery for the side; the player's barrage as before. The HQ gives the guns' area with `firingArea` and asks
`preparationOf` before it sets `go`. The sight rule and its geometry are the same, so the missions stay rare until something sees farther.

---

### 5.10 As built

**Shipped: the player's barrage (tool M). Built but OFF (`FIRE_AB.hq`): the standing group and everything the HQ opens by itself.**
Reason, lab 2026-12-24 after the artillery retune (8 seeds, `FIRE_AB` with `hq` on against off): `axis-prepared` 64.3 +-2.8 % of kills by
mortars and howitzers against 60.4 +-3.0, but with 7 missions and 9 rounds a run: they neither harm nor help, they hardly fire. No
preparation opened (once the body is gathered no mass is known on its way), counter-battery is refused as out of range about 200 times a
run (batteries stand 200 to 320 m behind each line, the range is 560 m). `fires-hq-late`, `-full` and `-opening` have too few howitzers
for a group (5) and cannot show anything. Before this the missions fired more, held guns from better targets and cost the howitzers a
quarter to a third of their share. To pass, the HQ needs targets it knows of (section 6) and a battery placed forward for counter-battery.

`fireTable.ts` (table `FIRE`, switches `FIRE_AB`), `fireMission.ts` (group, batteries, missions), `firePlan.ts` (what the HQ opens, H-hour),
`combat.fireAtPlace`, tool M in `drawTools.ts`; `tests/fireMission60`, lab `axis-prepared`, `defensive-fire`. Differences:
- **What is worth a mission** (`FIRE.massWorth`, `pointWorth`): the guns' own rules, `artilleryAim.steadyWorth`: broken squads 0, moving ones
  a half, vehicles 0. The player may shell what he likes.
- **Player's barrage**, 4 guns, 12 rounds, 4 squads (60 runs): 2840 +-51 damage where it is seen, 2118 +-80 by the map (x1.34; wanted 1.6).
- **Counter-battery**, 4 guns at 3, 40 missions in range: 6 rounds a gun in 30 m kill 0.50 of a gun and take 36 % of their strength.
- **The group** needs 5 howitzers (0.6 x 5 = 3). With fewer, the player's barrage calls up to 4 of the free ones.
- **Clock:** one call a second at the head of `thinkHighCommand`, not in the 5 s think: a preparation must see the body gather.
- **First post** is where its guns stand; it moves for a task out of reach (the ground 200 m before the tail of our largest main effort,
  else the main sector), and only after 20 s without a target. A gun that reaches the task stays where it is.
- **Defensive** missions open only at a mass somebody sees or remembers. Below level 3 an unseen place is repeated after 45 s, not at
  once: a standing contact kept the group from everything else. Below level 3 a preparation takes the battery of an unseen one.
- **Preparation** opens at 45 % within 200 m of the tail (the axis now leaves at 60 % within 160 m).
- **H-hour** is `firePlan.prepHolds(world, f, t)`: at most 60 s after the body is ready, never for the player's arrow, a holding, reopening
  or relief party. `drawnAxis.stepTask` must ask it: `if (ready && !t.hold && !prepHolds(world, f, t))`.
- **Rolling** opens only with a known enemy within 150 m of its line, once a task.
- **Safety:** aim points inside 70 m + 2.45 sigma of own troops are skipped round by round; 10 s without one ends the mission. No HQ round
  within 40 m of a bridge on any `Task.route` or axis of our own. Enemies are taken where they are seen or remembered (`placeOf`).
- **Not built:** `Task.fireLift`; the supply mission that fills a battery first; Delete is there, a warning to the victim is the old alert.

## 6. Observation

### 6.1 Now

- `sim.updateVisibility` (line 165, every 0.5 s) fills `visibleTo` and `lastSeen` in both information modes.
- `World.knows` (line 232) returns **true for everything in open mode**, which is the default. So today guns may
  aim at any enemy in range, at its true place, seen or not; only the scatter changes.
- Memory is 15 s (`enemy_memory_seconds`). The supply field has its own: 20 s, and 90 s for fixed units
  (`denierAt`, `supplyField.ts:541` [moving], whose comment says "observation rework replaces this body").
- Vision: rifle, MG, mortar 100 m; AT gun 110; tanks 125-130; commander 170. Height, towers, manned works and gun
  optics add to it. `recon` is not producible, so the commander is the only spotter.

### 6.2 One memory

New `src/sim/observation.ts`, the one place that answers "what does side f know of unit u":

```ts
type Knowledge = { pos: V2; ageS: number; quality: 'seen' | 'remembered' | 'none' };
export function knowledgeOf(world, f, u): Knowledge;
export const OBSERVE = { memoryS: 15, memorySetS: 45, memoryFixedS: 90, movedM: 60 };
```

- Memory by posture: moving 15 s, set guns and dug-in squads 45 s, fixed works 90 s.
- A remembered place is dropped at once when one's own unit sees the place and nothing is there.
- `lastSeen` must be kept for the longest of these; readers apply their own row. Check the readers of
  `enemy_memory_seconds` (`sim.ts:166`, `combat.ts:80`).
- Sound-ranged guns (`batteryReveals`) are a **place**, not a unit: they never make a unit known.

### 6.3 What artillery may fire at

In **both** information modes (this uses `visibleTo` and `lastSeen`, not `knows`):

| Knowledge | Aimed fire at a unit | Fire missions |
|---|---|---|
| Seen | yes | yes |
| Remembered | yes, at the **remembered** place, no lead | yes |
| Sound fix | no | `counterBattery` only |
| Nothing | **no** | `interdiction` on map points, `player` anywhere |

So `selectTarget`'s test for indirect weapons (`combat.ts:~145`) becomes `quality !== 'none'`, and `leadPoint` gets
the remembered place. Direct fire, planners and strength estimates keep using `knows`: changing the planners in
open mode is a different, much larger step and is not part of stage E.

**This weakens guns in open mode, which is the owner's default.** It is what makes observers, heights and forward posts
matter. It is owner question 6, and it has its own switch `OBSERVE_AB.guns`.

**As built: stricter than the table (the owner's answer to question 6, 2026-12-24: only fire at what is seen).** `OBSERVE_AB.guns` is on.
A gun fires by itself only at an enemy that somebody of its side sees now (`observation.shellable`, one look into `world.visibleTo`, the
fog-of-war set: units, and the watch of held settlements and the capital), in every information mode. `combat.canEngage` asks when it
picks the target and before every round, so the gun stops when sight is lost; a round in the air flies on. The HQ's missions,
counter-battery and preparation included, need somebody to see the place at every round (`eyesNeeded`). The player's barrage goes by the
map with its wider scatter, and the panel says so. "Remembered" is for planning only: the variant that
fired from memory is removed. The sight memory itself lasts `enemy_memory_seconds` (15 s) for every unit.

### 6.4 Observers and spotting ranges

- **Observers:** any own unit that is not routing, with its present vision. For guns within 500 m of it, a set mortar or
  howitzer crew counts as an observer through its optics, as now.
- **Forward observer:** each front's commander (170 m) as now. In addition a squad in a manned work, or standing 8 m
  above its surroundings, counts as a spotter (x.7) at half the effect: x.85, which is `highObserverSigmaMul`. No new unit in
  stage E; the recon aircraft is stage F.
- **Seen from how far**, by the target's posture. Multiplies the observer's vision:

| Target | Factor |
|---|---|
| Vehicle moving / halted | 1.3 / 1.0 |
| Foot moving in the open | 1.0 |
| Foot halted in the open | 0.85 |
| In a trench bay or field cover, silent | 0.6 |
| Set gun, silent | 0.6 |
| Fired within 6 s (`revealAfterFiringS`) | 1.3 |
| Forest or house, silent | as now: 60 m foot, 110 m vehicle |

  The query radius becomes vision x 1.3 for all observers. That is the main cost of this section. The "clear zone"
  shortcut (`sim.ts:186-203`) compares radii: it must use the widened radius, or it will skip observers wrongly.

### 6.5 Effect on supply denial

- `denierAt` calls `knowledgeOf`. Its two constants (`denyMemoryS` 20, `denyMemoryFixedS` 90) move to `OBSERVE`.
- `knownTo` uses `knows`: in open mode everything denies, always. **Keep that** in stage E, so the supply work now
  being tuned does not change under it. In fog mode the memory table applies.
- Artillery denies 48 m round itself and stamps no fire (`denyRadii`). An active interdiction or barrage mission adds a
  "beaten" stamp over its shape at level 1 (dear, not shut) while it fires and 20 s after: **only for its victim, who has seen the
  shells**. This is what makes interdiction delay trucks and not just hit them.

---

## 7. Squad headcount 8 -> 12

A change of data, made **last**, in one commit, with no other change in it. Principle: **one man stays the same man**
(100 HP, the same price and firepower), a squad has more of them, and the army has the same number of men in fewer units.

### 7.1 Numbers that move

| Number | Now | At 12 | Where |
|---|---|---|---|
| `member_count` | 8 | 12 | `units.csv` infantry, motor_inf |
| `max_hp` | 800 | 1200 | same |
| `cost_p` / `cost_m` | 70 / 10 | 105 / 15 | same (motor_inf 120 / 45) |
| `population` | 2 | 3 | same (motor_inf 3 -> 4) |
| `supply_demand` | 1 | 1.5 | same |
| `build_seconds` | 18 | 27 | same |
| rifle `damage`, `suppression` | 36, 5 | 54, 7.5 | `weapons.csv` `rifle` only |
| Production cap `infantry` | 24 | 16 | `rules.json` |
| `FRONTAGE.teams`, `frontageM` | 3, 100 m | 4, 133 m | `sectorTable.ts:57` [moving] |
| Sector length (derived) | 250 m | 283 m | follows |
| Grenades per squad | 6 | 9 | `ROUNDS` (per unit type) |
| Launcher `share` | 1/3 | 1/2 | `ROCKET` |

The rifle row is shared by nothing else (engineers and recon have rows of their own).

### 7.2 What follows and must be checked

- `firepowerScale` and `aliveMembers` (`formulas.ts:79-90`) divide by `memberCount`: they follow.
- Morale and break thresholds use the share of HP lost: they follow, so a squad breaks after 6-7 dead, not 4-5.
- **Unscaled against squads, so weaker by a third:** MG, tank guns, artillery, mines, grenades (105), `beltWorks` close
  combat per squad. Per point of population this is neutral; per squad it is not. Decide in the lab, first with no change. If
  artillery falls short, raise `heTargetMul` for foot (now 1, `formulas.ts:66`) rather than each weapon.
- Unit-count rules: `AXES.minUnits`, `HQ_OPS` [moving], front tiers (12 / 24 / 40), `units_per_front`,
  `DEFENCE` reserves, `SECTORS.minScreenSquads`, fire group size, `CROSSING.squad.stormApproachCap`. A side has about a quarter fewer units, so
  scale these by 0.75 where they count rifle squads; leave those that count time.
- Places that hold one squad: trench bay, house (`SHELTER.maxCapacity` 2), pillbox, lift truck, train. Capacity counts squads:
  unchanged, so denser.
- Crossings: `squad.releaseS` 5 s per squad -> 7 s (more men on the deck). `capacityOf` reads it.
- Renderer: `unitViews.ts:203-213` sizes its buffers from `memberCount`. Squad layout, bay layout, truck convoy seats
  and corpse limits were written for 8: look at each with 12. The number of drawn soldiers stays about the same, because units fall as men rise.
- Prices of upgrades and initial forces are per army scale, not per unit: starting squads x 2/3.

### 7.3 Lab runs to retune (each within the 30 s budget)

1. `infantry` and `triangle` groups: equal **population** a side, 24 runs. Rifle against rifle must stay 45-55 %.
2. `artillery`, `armour`, `combined`: the exchange per population within 10 % of the values recorded just before.
3. `facing` with rocket carriers.
4. `line-equal-*`, `axis-vs-line`, `axis-2to1`: cover of the front, no gap longer than now.
5. `movement`: columns through the bridge and the junction.
6. `supply-sustained-*`, `supply-guns-in-contact`: delivered / used no lower.

---

## 8. What stage E needs from the crossing arbiter

`src/sim/crossingArbiter.ts` is being built and was **not in the tree** when this was written; its interface is not known here.
`AI_DESIGN.md` still describes five deciders and places the arbiter in package P3. Stage E needs four things:

1. **Class by state, not by type.** A pass request names a load class: `foot`, `wheeled`, `tracked`, `gunByHand`. A limbered
   gun is `wheeled`; the same gun pushed by its crew is `gunByHand`; a rocket carrier is an ordinary `foot` squad. The
   class is read at the request, because hitching changes it.
2. **Deck time.** A limbered gun takes one truck slot and a half (truck and gun): `CROSSING.towed.passMul` 1.5. By hand it
   takes 3 squad slots, and the arbiter should advise "hitch first".
3. **Order.** Guns of an attack go after its assault infantry and first armour and before ordinary supply. Batteries of the HQ
   group go after supply for a party in contact. A gun never holds a pass while hitching or unhitching: it does so 40 m
   from the mouth, off the lane.
4. **No fords** for either gun state (`wadesFords`), and an answer "no way for this class" that the route contract
   can use to leave guns behind instead of refusing the whole attack.

Artillery also needs to know which crossings our own plans use (5.5, bridges not to shell): `Task.route` is enough.

---

## 9. Order of work

### 9.1 Steps, owners of files, checks

Files not listed are not touched. A file appears in one running step at a time. Steps on the same line of the plan below run in parallel.

```
Round 1:  0 role flag  ->  then  1 rounds + grenades   |  2 towed guns       |  3 observation
Round 2:                         4 rockets             |  5 fire missions    |
Round 3:                         6 automatic artillery + rolling barrage
Round 4:                         7 headcount 12
```

Start only when the four engineers' work is committed. Step 0 touches 64 files and must be alone.

| Step | Files it owns | Lab scenarios (new ones in italics) and acceptance |
|---|---|---|
| **0** Role flag | `units.csv`, `data/types.ts`, `loader.ts`, `formulas.ts`, the A and B sites | No effect: same `simhash` before and after on 3 seeds; the grep test |
| **1** Rounds, grenades | new `rounds.ts`; `closeAssault.ts`, `upgradekit.ts`, `squadTable.ts`, `beltWorks.ts`, `settlements.ts`, `convoy.ts`, `muster.ts`, `snapshot.ts`, `types.ts`, `ui/selection.ts` | *`nade-trench`* (3 squads assault 1 in a level-1 trench after suppression): attacker wins 55-80 %; with `ROUNDS_AB.grenades=off` at least 15 points fewer. *`nade-defence`*: close defence costs the attacker 10-30 % more. `supply-sustained-mixed`: delivered / used within 3 %, mean ammunition within 2 points of off |
| **2** Towed guns | new `tow.ts`; `movement.ts`, `march.ts`, `world.ts` (navFor), `riverProfile.ts`, `sectors.ts` (`support`), `sectorTable.ts`, `behaviorCrew.ts`, `crewai.ts`, `defence.ts`, `render/unitViews.ts`, `units/convoy.ts` | *`tow-move`* (movement: 6 guns, 1,200 m of road): 4 times faster than by hand or more, none stuck. *`at-placement`* (command, line with a tank lane): 80 % of set guns see tank ground at 100 m or more. `gun-*` and `heavy-v-guns-*` of `facing` keep their bands |
| **3** Observation | new `observation.ts`; `sim.ts` (updateVisibility), `terrainrules.ts`, `combat.ts` (indirect target test, sigma), `config.ts`, `supplyField.ts` (`denierAt` only) | *`guns-blind`*: no observer, no aimed shell. *`guns-observer`*: with one squad in sight, shells land within 1.3 of today's mean miss. `artillery` group: guns' share of kills not below 70 % of now. `supply-*` unchanged in open mode |
| **4** Rockets | new `rocketTeam.ts`; `weapons.csv`, `combat.ts` (one call), `squadLadder.ts`, `tacticsSense.ts`, `armourFacing.ts` (`dangersTo`, `waitsForSide`), `stats.ts`, `kits.ts`, `fxRouter.ts`, audio recipe | *`rocket-medium-side`* (3 carriers, 40 m): kills 40-70 %. *`rocket-heavy-front`*: at most 10 %. *`rocket-ambush`* against tanks with and without infantry: escort halves the loss or better. `waitSide` A/B on `gun-*`: turn on for guns only if exchange improves by 10 % |
| **5** Fire missions, player tool | new `fireMission.ts`, `fireTable.ts`; `unitIntent.ts`, `tasks.ts`, `combat.ts` (`fireAt`), `behaviorCrew.ts`, `supplyTable.ts` (rows), `commands.ts`, `commands/drawn.ts`, `ui/drawTools.ts`, `i18n-drawn.ts`, drawn-order ink | *`barrage-map`* / *`barrage-observed`*: 24 shells on a box with 4 squads; observed does 1.6 times the damage or more. Safety: 0 shells of a mission with own troops inside its safe distance at opening. `takenWithoutTransfer` = 0 |
| **6** Automatic artillery | `fireMission.ts` (planner part, new `firePlan.ts`), `command.ts` (one call), `drawnAxis.ts` (`prepUntil`), `fireGroups.ts`, `supplyField.ts` (beaten stamp) | *`axis-prepared`* (axis-vs-line with 6 howitzers a side) A/B `FIRE_AB.preparation`: attacker's losses down 10 % or more, H-hour delayed 60 s at most. *`defensive-fire`*: penetration no deeper than off. *`guns-duel`*: counter-battery kills or moves a firing battery in 90 s in half the runs. *`interdict-bridge`* (supply): trucks delivered down 15-40 % |
| **7** Headcount | `units.csv`, `weapons.csv`, `rules.json`, tables named in 7.1; renderer layouts | 7.3 |

Conflicts to respect: `combat.ts` is touched by 3, 4 and 5. Step 3 must be merged before round 2; in round 2, step 5 owns
`combat.ts` and step 4 asks it for the one call. `behaviorCrew.ts` goes from step 2 to 5. `supplyField.ts` goes from 3 to 6. `sectors.ts` belongs to
step 2 only. `armourFacing.ts` must be finished by its present owner before 4.

New scenario files: `scenarios/grenades.json`, `rockets.json`, `barrage.json`, `movement/tow.json`; additions to `command/axis.json` and
`supply/network.json`. The combat family has no command layer, so *`axis-prepared`* and *`defensive-fire`* are command scenarios. That
family puts every unit's ammunition back each second (`LABS.md`): cost is checked in the supply family only. All runs stay in the
budgets (combat 5 s, command 15-18 s, supply 15 s).

### 9.2 Cost per tick (estimates, to be measured by the short perf probe)

| Step | Cost | Limit it by |
|---|---|---|
| 1 | one integer test a unit; one query a second per squad in contact | skip unless a contact is known |
| 2 | fewer path requests in total (faster trips), one more path per hitch; placement: 15 candidates x 20 samples a sector, cached | recompute on a new cut only, one sector a think |
| 3 | **the largest:** query area x1.7 at radius x1.3 in `updateVisibility`; more sight lines | the clear-zone shortcut; test distance by posture before the sight line; measure at 2,500 units before and after, limit +15 % of that pass |
| 4 | one query a second per halted carrier with a round, and only with a known vehicle in the area | `f.enemyArmour` seen flag |
| 5, 6 | one planner a side every 5 s over at most 10 missions; feed route asked every 30 s from the cache | |
| 7 | fewer units: every pass gets cheaper; drawn soldiers about equal | |

Drawing on the medium tier: one truck and one gun instance per limbered gun (at most about 40 a side), one hatch per own mission,
rocket trails from the existing ribbon pool. No new shader and no new light.

### 9.3 Risks

- **Close assault gets weaker** when throws are counted, and trench lines may become unbreakable. The acceptance number of step 1 guards it;
  the lever is `max`, then the interval.
- **Guns starve already** (`SUPPLY_DESIGN.md` 5.9: lowest mean 24 % for mortars and howitzers). `SUPPLY_AB.batteries` and
  `.byBurn` [moving] answer this and are not yet in that document. If their result is poor, step 6 must wait: a barrage of
  six rounds is more than half a load.
- **Open mode loses blind fire** (6.3). It may shift the balance toward the defender, whose guns see from trenches and heights.
- **Late attacks:** preparation adds up to 60 s to each main effort.
- **Files in motion:** `sectors.support` (written this round) and `hqOps.ts` are the base for 4.3 and 5.6. Read them again first.
- **Headcount** moves nearly every measured number. Whatever is tuned before it is tuned again: keep the tuning before step 7 coarse.

### 9.4 Owner questions

If no answer comes, the default is built.

| # | Question | Default |
|---|---|---|
| 1 | Are rocket launchers part of the rifle squad (one man in every third squad), or a unit of their own that can be selected and massed? | Part of the squad |
| 2 | Where are rockets replaced: only at own towns, or by trucks at the front too? | Only at towns and the capital; 2 rounds a carrier |
| 3 | Is the tow truck part of the gun (drawn, but one unit), or a truck that can be shot and lost separately? | Part of the gun |
| 4 | Do howitzers get tow trucks as well? The HQ group cannot move to the main effort without them. | Yes |
| 5 | May the HQ hold an attack back for a preparation of up to 60 s? | Yes, for main efforts only; the player's own arrow is not delayed |
| 6 | In open information mode, may guns still aim at enemies nobody sees? | **Decided by the owner, 2026-12-24: "只打看得见的" (only fire at what is seen).** Strict, in every mode: no fire from memory either; the HQ's missions too. The player's own barrage may go by the map |
| 7 | May the HQ shell bridges on enemy supply roads, even one we may want later? | Yes, except bridges on the route of a planned attack |
| 8 | After the player fires a barrage, when does the HQ take the guns back? | After 60 s without a new order; a switch turns the automation off |
| 9 | Squads of 12: same number of men in fewer squads, or the same number of squads with more men (a bigger army, more to draw)? | Fewer squads, same men |
| 10 | Do AP grenades stay a research item once launchers exist? | Yes, unchanged except that they use up a grenade |
