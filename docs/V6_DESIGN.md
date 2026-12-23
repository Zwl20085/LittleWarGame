# 6.0 design: the front, combined arms, the wider battlefield

Status: decisions taken 2026-12-23 (section 8); stage A in progress. Written from the owner's request list of 2026-12-23 and the
screenshot of a truck jam at a bridgehead. It builds on `AI_DESIGN.md` (spine and axioms) and
`SUPPLY_DESIGN.md` (Plan B); where this document adds a mechanism, it must fit those axioms.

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
  design phase 2 in `AI_DESIGN.md`.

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
- **Slopes:** a slope limit also exists (`max_slope_deg` in `units.csv`, enforced in
  `src/sim/nav.ts`). Stage C retunes it: higher limits for tanks plus a speed penalty by gradient
  (the new part), so tanks climb slowly instead of refusing hills; the reachability service takes
  the same table (axiom 4).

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
  aircraft**. Unobserved fire is allowed but scatters widely.
- Recon aircraft: an HQ asset flying an orbit over a chosen sector, lifts fog there, can be shot
  down by anti-aircraft fire. Automatic orbit over the most active sector; player may place it.

### 4.5 Engineers
Engineers become the unit that changes the map:
- build works along drawn lines: trench levels, wire, AT obstacles, MG nests, gun pits, turret groups;
- build pontoon bridges at fordable stretches and repair blown bridges;
- **blow bridges** (animation of the span collapsing; the wreck is cleared by rebuilding);
- clear wire and wrecks during an attack.

### 4.6 Buildings and cities
- Infantry can garrison buildings (cover like a trench level 2, with firing arcs).
- Buildings have hit points, collapse to rubble under artillery, and rubble is still light cover.
- Cities grow; **streets three times wider** so units can fight inside; city blocks become sectors
  of their own.

## 5. Battlefield

### 5.1 Rivers
- Two classes along one river: **wide** (impassable except by bridge or pontoon) and **narrow**
  (fordable by infantry slowly and exposed; vehicles need a pontoon).
- Even the narrowest river is much wider than today.
- Effect: fighting spreads along the river instead of stacking on bridges; with 3.3 this is the
  answer to the crossing jams.

### 5.2 Sea
- Maps with a coast. Battleships (and at least one smaller escort class) are produced at a port,
  move on water only, and bombard land targets inside range with observation rules as 4.4.
- Detailed models and recorded gun sound are part of the item, not an afterthought.
- Counterplay: coastal guns (an engineer work), aircraft, and range limits inland.

### 5.3 Air: recommendation
Recommended: **yes, but as HQ assets, not as units the player flies.** Three items only:
recon aircraft (4.4), a ground-attack sortie (called on a target, limited sorties, rearm at an
airfield), and an **anti-aircraft unit** that denies an area. No fighters and no dogfights in 6.0:
they cost a great deal and add little to the land front.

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

## 9. Risks

- Size: this is several times 5.1. Without stages it cannot be tested under the no-long-runs rule.
- Performance: buildings with hit points, wide cities and ships raise the draw and sim load; the
  startup stutter and the 48-voice sound cap seen in 5.1 are not yet solved.
- Map generation changes (rivers, cities, coast) invalidate existing saved maps and many tests.
- The AI must use every new tool, or the player wins by using what the AI ignores.
