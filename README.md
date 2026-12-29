<div align="center">

**English** · [简体中文](README.zh-CN.md)

<img src="docs/media/hero.webp" width="100%" alt="Scenes from one war: the front from above, tanks on the march, a rocket salvo and where it lands, a battleship broadside, a bomber raid, a black hole held in a broken ring, a ballistic missile and its strike, then the title screen" />

# LITTLE WAR

**A WWII real-time battle diorama.** Plan a nation's war effort, then watch thousands of soldiers fight along a living front on a procedurally generated map: rivers, mountain passes, villages, towns and cities that are worth dying for.

[![Download for Windows](https://img.shields.io/badge/Download-Windows%20x64-8a6a2c?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/Zwl20085/LittleWarGame/releases/latest)
&nbsp;
[![Release](https://img.shields.io/github/v/release/Zwl20085/LittleWarGame?style=for-the-badge&color=3a3326)](https://github.com/Zwl20085/LittleWarGame/releases)

![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178c6?logo=typescript&logoColor=white)
![Three.js](https://img.shields.io/badge/Three.js-r169-000000?logo=threedotjs&logoColor=white)
![Rust](https://img.shields.io/badge/Rust-WebAssembly%20core-b7410e?logo=rust&logoColor=white)
![Tauri](https://img.shields.io/badge/Tauri-2-24c8d8?logo=tauri&logoColor=white)
![Simulation](https://img.shields.io/badge/sim-deterministic%2020%20Hz-6b7a3a)
![License](https://img.shields.io/badge/license-MIT-blue)

[What's new](#whats-new-in-6x) · [Features](#features) · [Download](#download-and-play) · [How a war plays](#how-a-war-plays) · [Controls](#controls) · [Under the hood](#under-the-hood) · [Roadmap](#roadmap) · [Build from source](#build-from-source)

</div>

---

## What's new in 6.x

> [!NOTE]
> 6.0 to 6.4 are playtest versions. The latest release to download is [5.1](https://github.com/Zwl20085/LittleWarGame/releases/latest); 6.x is played from source until it is released. Earlier versions: [CHANGELOG](docs/CHANGELOG.md).

**6.4 — railway guns, landings and an air force.** Railways, the sea and the sky become ways to attack.
- **Railways grow with the front.** Engineers no longer dig trenches or lay wire and mines; they lay track. A line runs from one of your stations to a town or to a railhead in open ground, up to 1,500 m at a time, and finds its own way round slopes, water and houses. Cut lines are mended where they broke.
- **Railway guns in three sizes:** 203 mm (range 1,300 m, from minute 8), 280 mm (2,200 m, minute 14) and one 800 mm giant a side (3,000 m, minute 19), whose shell is deadly within 120 m. They run on your own lines only, take up a position on a spur beside the track, fire a volley and move on before the enemy answers.
- **Landings.** Troop ships carry whole battle groups across the sea, and landing craft put them on the beach. Destroyers escort them and battleships shell the shore.
- **An air force with airfields.** Aircraft fly in squadrons that you can select and order. Fighters (new, from minute 12) meet enemy aircraft, guard bombers and patrol, and air combat is really flown: they turn in behind the enemy and fire. Aircraft that are hit smoke, burn and fall. Every capital has an airfield, towns can build up to three more a side, and an airfield can be bombed, shelled and captured.
- **A navy that fights together.** Battleships, carriers and destroyers sail in squadrons behind a flagship. Battleships shell targets up to 1,200 m away and send up their own spotter plane. Destroyers and submarines fire torpedoes, carriers bring a small airfield along. Every side starts with a battleship and three destroyers. Ships have way on them now: they gather speed slowly and turn in arcs. A side that has lost the sea keeps a small fleet under the guns of its home port and rebuilds it there.
- **Artillery opens the way.** Before an attack a reconnaissance aircraft looks at the place, the staff marks up to six circles by the enemy it finds there, and howitzers, rockets, tactical missiles, railway guns and attack aircraft share them out. The number of guns grows with the army, and the usual limit is 72 howitzers a side instead of 43.
- **Fewer stand-offs late in the war.** Infantry walks into a town as soon as nobody is left in it, and troops with no enemy before them move forward beside the main effort.
- **Rocket artillery** reaches 1,300 m instead of 950 m, fires more often, and the staff builds up to five batteries a side.
- **Tactical missiles,** a smaller and cheaper kind (from minute 13): two on a truck, range 1,700 m, up to twelve trucks a side built by the staff, each with a target of its own. They strike warships too: escorts shoot some down, so several trucks fire together.
- **Missiles come without warning.** The enemy learns nothing of a launch. They are spent on troops that crowd together, never on one or two units; the big ones have a reconnaissance aircraft look for such a crowd.
- **The army answers its enemy:** many enemy tanks bring more anti-tank guns, few bring more mortars. A main effort with massed guns attacks at lower odds.
- **Gone with the trenches:** the directive *Fortify and hold* and the fortified zones. Capitals keep their pillboxes and strongpoints, which mend themselves. A drawn defence line is an order to hold it.

**6.3 — firepower.** Heavy weapons kill faster than the factories build, so a front can be broken.
- **Rocket artillery** puts 36 rockets from each launcher on one place. **Ballistic missiles** (from minute 16) rise from their truck and kill troops in the open within 85 m and flatten the houses within about 60 m.
- **Bombers** (from minute 20) fly six in formation and bomb two or three enemy towns on one way. Attack aircraft come at minute 15, reconnaissance aircraft at minute 10. Anti-aircraft guns answer them.
- **Howitzers** hit twice as hard, reach 840 m instead of 560 m, and there are more of them.
- **Attacks keep their momentum:** an attack that has broken in is not called off at the first setback, infantry rides trucks on long marches and through the gap, a cut-off group fights its way out, and troops holding the line attack when they are stronger. A side that outweighs its strongest enemy presses along the whole front. Forward supply dumps can be destroyed.
- **One tactical template** replaces the four doctrines. Every side commands by the same parameters; four setups and small random differences give each its own way of fighting.
- **The navy matters on land:** battleships fire nine shells a salvo over 880 m, two destroyers can silence a coastal battery, and merchant ships bring income to every port. Eight heavy guns protect the home port, so the side that loses the sea keeps a fleet.
- **Maps:** a mountain map with a road up to an obelisk on the main peak, and one giant landmark on the plains maps: a dragon's bones, a broken ring round a black hole, a temple and two colossal buildings. Roads run into the streets of the towns, and tank tracks show from far away.
- **Telegrams from the front** scroll by on the right: the troops report what is happening to them.
- **War report:** six curves for all sides, during the war and after it. **Pacts** are asked for on a card, and only against a side that is clearly stronger.
- **New infantry models,** and music that follows the war. Economic zones are gone; factories make more munitions instead.
- **A faster core.** The simulation runs as Rust, compiled from the same rules; a tick of a four-sided war takes about 0.6 times as long as before. The desktop app is built with Tauri instead of Electron, which makes the installer about half as large (130 instead of 239 MiB).

**6.2 — the sea.** Every map is an island with ports. Supply ships carry stocks and trucks to ports that are cut off by land, destroyers escort and intercept, battleships shell the coast. The fleet runs by itself, or you command it.

**6.1 — rockets and aircraft.** The first rocket batteries, reconnaissance and attack aircraft and anti-aircraft guns. Streets 36 m wide in the cities, houses with a front and a back, and ruins; mountains with ridges and gullies.

**6.0 — the front becomes real.**
- **Battle groups under one force plan** replace the old fronts. Each group has one task; the list on the left shows task, state and reason. The HQ holds the whole line first and attacks with what is left.
- **Operations you can follow:** breakthroughs, pincers, limited attacks, sieges and counter-attacks are drawn on the map and end when something happens, with the reason given.
- **Take over whenever you like:** the war runs by itself until you give a group a task or draw an attack arrow, a defence line or a barrage.
- **Guns fire only at what is seen.** Anti-tank guns are towed, some rifle squads carry a rocket launcher, and tanks are weak from the side and the rear.
- **A supply network,** raiding groups that cut it, engineers who bridge rivers and blow bridges, capitals with four ring roads, and pacts of the weak against the strongest.

**Known issues.** The 6.x versions are tested mostly without a graphics card; frame rates and the new sounds still need play on real machines. A war of four sides with about 1,200 units may not reach 3× speed. Pincers rarely close.

## Features

<div align="center">
<img src="docs/media/war-room.webp" width="100%" alt="The war room: a player presses Attack and points at a place; the order comes into force while guns fire along the front and telegrams from the troops arrive on the right" />
<br/><sub><b>One directive for the whole army.</b> Pick a directive and, if you like, click its direction on the map; the battle groups on the left take their tasks from it, each with its state and reason. On the right the troops wire home what happens to them. Do nothing at all, and your staff runs the war.</sub>
</div>
<br/>

<table>
  <tr>
    <td width="50%"><img src="docs/media/railway-guns.webp" width="100%" alt="Railway guns of three sizes fire from beside the track, then a shell of the largest strikes" /></td>
    <td width="50%"><img src="docs/media/landing.webp" width="100%" alt="Landing craft run up on a beach and a battle group goes ashore" /></td>
  </tr>
  <tr>
    <td><b>Railway guns.</b> 203, 280 and 800 mm on your own lines. A gun rolls up from the rear, takes up a position on a spur, fires a volley and is gone. The largest reaches 3 km, and there is one to a side.</td>
    <td><b>Landings.</b> A troop ship brings a battle group across the sea, landing craft run it up on the beach, and it goes for the nearest town or port. The staff looks for weak coasts by itself; you can point at a beach.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/railway.webp" width="100%" alt="Engineers lay new railway track across open country, shown many times faster" /></td>
    <td width="50%"><img src="docs/media/squadron.webp" width="100%" alt="A squadron under way at sea, then torpedoes strike an enemy ship" /></td>
  </tr>
  <tr>
    <td><b>Railways that follow the front.</b> Engineers lay track to towns and railheads and mend it where it was cut. Troops, shells and railway guns travel on it. (Shown many times faster.)</td>
    <td><b>Squadrons.</b> Battleships and carriers sail in line behind the flagship with destroyers around them. Torpedoes run straight, leave a wake and may miss.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/rockets.webp" width="100%" alt="Rocket launchers fire a full salvo, then the rockets cover the target area with explosions" /></td>
    <td width="50%"><img src="docs/media/missile.webp" width="100%" alt="A tactical missile and a ballistic missile stand up on their trucks, launch, and strike their targets" /></td>
  </tr>
  <tr>
    <td><b>Rocket artillery.</b> A battery of three launchers empties its rails on one place, 36 rockets each, then drives back to the capital or a city for the next load. Nothing in the open survives it, so troops that crowd together pay for it.</td>
    <td><b>Ballistic missiles.</b> The truck stops, raises its missile and fires. About half a minute later it kills troops in the open within 85 m of the aim and flattens the houses within about 60 m. The smaller <i>tactical missiles</i> come two on a truck and many trucks to a side. The enemy is not warned: do not crowd together, or find the trucks first.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/airfield.webp" width="100%" alt="Aircraft taxi from their stands to the runway of an airfield and take off one after the other" /></td>
    <td width="50%"><img src="docs/media/dogfight.webp" width="100%" alt="Fighters turn in behind enemy aircraft and fire; one that is hit trails smoke and falls" /></td>
  </tr>
  <tr>
    <td><b>Airfields.</b> Aircraft stand, taxi, take off and land there. The capital has 16 stands, a forward airfield at a town has 8. A cratered runway keeps them on the ground, and a town that falls takes its airfield along.</td>
    <td><b>Air combat.</b> Four fighters to a squadron meet the enemy, escort or patrol. They have to turn in behind their target and come within about 100 m. A raid without escort loses two or three of its six bombers to one squadron.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/bombers.webp" width="100%" alt="A formation of heavy bombers flies over a town and its bombs fall all across it" /></td>
    <td width="50%"><img src="docs/media/battleships.webp" width="100%" alt="Battleships at sea fire their main guns, then the shells land" /></td>
  </tr>
  <tr>
    <td><b>Bombers.</b> Six in formation bomb two or three towns or airfields on one way, and wait for fighters to go with them. Attack aircraft go for troops, guns, dumps and ships from low down. Fighters and anti-aircraft guns bring them down.</td>
    <td><b>War at sea.</b> Squadrons of battleships, carriers and destroyers fight for the sea and shell the troops ashore, submarines hunt merchant ships, and supply ships feed ports that are cut off by land. The army can take a port, the navy can close it. Eight heavy guns keep every home port safe.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/assault.webp" width="100%" alt="Infantry squads and enemy defenders exchange fire at close range" /></td>
    <td width="50%"><img src="docs/media/armour.webp" width="100%" alt="Tanks leave a ruined town and advance across the fields" /></td>
  </tr>
  <tr>
    <td><b>Infantry takes the ground.</b> Squads halt to fire, go forward by bounds, shelter behind houses and shoot from their windows. Grenades and rocket launchers decide the last metres. Walls stop bullets, shells and sight until high explosive brings them down.</td>
    <td><b>Armour goes through the gap.</b> Tanks attack in groups of six at the pace of the riflemen beside them, then exploit the gap. Their front is hard and their side and rear are not. Anti-tank guns wait behind the infantry line.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/mountains.webp" width="100%" alt="The mountain map: a giant obelisk on the highest peak above valleys and towns" /></td>
    <td width="50%"><img src="docs/media/wonder.webp" width="100%" alt="Two landmarks: a broken ring with a black hole inside it, and the half-buried skeleton of a dragon" /></td>
  </tr>
  <tr>
    <td><b>Mountain maps.</b> Towns, roads and railways lie in valleys joined by passes, and a road winds up the main peak to an obelisk 354 m high. Choose <i>Land: Mountains</i> in a custom game.</td>
    <td><b>Every map is new.</b> A seed makes an island with ranges, rivers, forests, fields, villages, cities, ports and a capital for each side, and one giant landmark. Landmarks give no bonus, but they stop shells and sight.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/media/overview.webp" width="100%" alt="A whole two-sided war from above: the units of both sides, attack arrows, cities and the coast around the land" /></td>
    <td width="50%"><img src="docs/media/howitzers.webp" width="100%" alt="A howitzer battery fires, then a prepared bombardment by several kinds of guns covers the enemy position" /></td>
  </tr>
  <tr>
    <td><b>A real front.</b> Who holds the ground follows from where the troops stand. The force plan holds every stretch of the line and attacks where it is stronger; its operations are drawn on the map as arrows.</td>
    <td><b>Artillery you can follow.</b> Shells fly real arcs over ridges and roofs. The guns lead moving targets, fire at what somebody sees, and move after a few salvos because the enemy finds them by sound. Before an attack they share out the enemy positions with rockets, missiles and railway guns.</td>
  </tr>
</table>
<br/>

<div align="center">
<img src="docs/media/report.jpg" width="100%" alt="The war report, with a curve for every side and the pointer reading one moment" />
<br/><sub><b>The war in six curves.</b> Settlements, army value, units, income, losses and kills of every side. Point at a moment and all six charts read it out. <kbd>J</kbd> opens the report during the war.</sub>
</div>
<br/>

### Operations

An attack is an **operation**: it is drawn on the map, announced in the log with its ratio of forces, and ends when it reaches its objective or when an event ends it (stopped, outweighed, recalled), with the reason given.

| Operation | What the battle groups do |
|---|---|
| **Breakthrough** | The first wave breaks in on a narrow stretch, together. Others pin the enemy on both sides, and the second wave goes through the gap to the objective behind the line. |
| **Pincer** | Two arms break in left and right of an enemy force, meet behind it and close the ring; the pocket is then reduced. |
| **Limited attack** | Where no deep objective is in reach: take the enemy's position in front and stay there. |
| **Siege** | Against an enemy capital: the attack goes in waves over the ground before it while other groups block the roads out; the last task is the command post itself. |
| **Counter-attack** | Reserves strike an enemy force that has broken in, when they are the stronger there. |

### Also inside

- **Territory is the economy.** Villages supply recruits (manpower), towns and cities supply industry (munitions), production slots and supply stocks. Factories, recruiting offices and depots add to it, and every squad not built pays for one.
- **Supply you can see and cut.** Every held town keeps a stock; trucks load there and carry ammunition to the line. Light tanks raid supply roads, guns, buildings, railways and forward dumps. A force that is cut off runs dry.
- **Engineers change the map.** They lay railways and roads, mend cut lines and broken bridges, throw pontoon bridges and prepare bridges for demolition.
- **Capitals are fortresses:** four ring roads with suburbs between them, pillboxes, and strongpoints that only armour can storm.
- **Battle-group commanders.** Three officers a side each lead one group, which fights better under them; one who falls is replaced after 90 seconds.
- **Roads and railways.** Off the road everything slows down, so battles gather at junctions and bridges. Troops sent far ride trucks or the train, and the line you extend today carries a railway gun tomorrow.
- **Twelve upgrades:** AP grenades, motorization, tank armour and tank guns in three steps each, artillery range, truck capacity, engineer tools and staff work.
- **Pacts and coalitions.** The weaker sides of a three- or four-sided war may unite against the strongest; a custom game also offers a fixed 2v2.
- **Cameras for watching:** <kbd>K</kbd> cuts to the hottest fight, <kbd>F</kbd> follows a unit or group, <kbd>O</kbd> orbits, <kbd>Tab</kbd> shows the whole map.
- **Recorded sound and music.** Every shot in view is heard; long battles bring on battle music ([credits](public/assets/audio/CREDITS.md)).
- **Chinese and English,** switched with one click.

## Download and play

| | |
|---|---|
| **Windows (recommended)** | Download from **[Releases](https://github.com/Zwl20085/LittleWarGame/releases/latest)**. `LittleWar-<version>-portable.exe` is a single file with nothing to install. `LittleWar-<version>-setup.exe` is an installer with Start-menu and desktop shortcuts. |
| **Any OS, from source** | Needs Rust ([rustup](https://rustup.rs)). `npm install` then `npm run dev` and open http://localhost:5173, or `npm run app` for the desktop window. |

> [!NOTE]
> The Windows build is not code-signed, so SmartScreen may warn on first launch. Choose **More info → Run anyway**. You need a GPU with WebGL2 (any graphics card from the last ~8 years). Press **F11** for fullscreen.

**Updating.** The installed app updates itself: it downloads the new installer, checks it against the public key built into the app, and runs it when you choose **Restart now**. A portable copy only tells you that there is a new release. Desktop apps from 5.1 up to 6.3.1 save the new installer to your Downloads folder instead, for you to run once. **Coming from 2.2.x?** That version can only point you at the release page, so download and install the current release by hand once. Desktop apps from 3.0 to 5.0 cannot load an update of this size either and also need one install by hand. How it works and how it is secured: [docs/UPDATER.md](docs/UPDATER.md).

## How a war plays

```mermaid
flowchart LR
  A[Capital and held towns<br/>income · supply stock · build slots · economic buildings] --> B[Production<br/>each town builds in its own queue]
  H[You: supreme HQ<br/>one directive · optional direction, arrow or line] --> C
  B --> C[Force plan and battle groups<br/>one task each: attack · pin · hold · reserve · support]
  C --> D{Front line}
  G[Capital<br/>pillboxes · strongpoints] --> D
  D -- capture towns --> A
  D -- take every enemy capital --> V[Victory]
  A -- stocks --> S[Supply convoys]
  S --> C
  D -- raids --> S
  D -- raids --> A
```

1. **Mobilise.** Your capital, cities and towns build units according to the weights in the bottom bar, each in its own queue, and invest in factories, recruiting offices and depots. A steward balances mobilisation, industry and logistics, or you take over. New units join a battle group that lacks them, but first pick up ammunition at the nearest stock or truck; the main effort gets first call on replacements.
2. **Command.** You are the supreme HQ. Give the army one directive: **general offensive** (optionally toward a place), **steady advance**, **general defence** (optionally of a threatened place), or **strategic contraction** to the nearest line of your own towns. The force plan gives every battle group one task accordingly (attack, pin, hold, block, reserve, support ...), and the list on the left shows each group's task, state and reason. You can take a group yourself: select it, choose a task and click the place; it stays yours (★) until you release it. You can also draw an attack arrow or a defence line, or give single units direct orders.
3. **Hold the capital.** Pillboxes and a ring of strongpoints stand around every capital and mend themselves while no enemy is near. When a known enemy is near it or on the way to it, the capital becomes a stretch the force plan has to man, and the group there puts a squad on the command post.
4. **Fight for ground.** Every one of the 100+ settlements can be captured. Each one you take feeds your economy and starves the enemy's, and a captured town keeps its economic buildings, damaged, for the new owner.
5. **Win.** A side is eliminated when enemy infantry capture its **capital**, and the war ends only when one side holds every capital. No resolve meter, no time limit and no territory rule: you can lose half your land and still fight back.

## Controls

**Supreme HQ directive** (the main way to play)

| Input | Action |
|---|---|
| <kbd>Z</kbd> <kbd>X</kbd> <kbd>C</kbd> <kbd>B</kbd> or the HQ card's palette | Issue the directive: General offensive · Steady advance · General defence · Strategic contraction |
| Left click on the map (after Offensive or Defence) | Optional: set the axis of the main effort, or the threatened place that gets the reserves |
| <kbd>Shift</kbd> while placing | Keep the directive armed for another click |
| Right click or <kbd>Esc</kbd> | Skip the optional click (the directive stands) |
| **Force** on the HQ card | An offensive directive with a direction is binding: the HQ begins the operation there even at a bad ratio (shown as a warning) and does not call it off when the enemy reinforces; the capital's guard stays |
| <kbd>1</kbd>–<kbd>8</kbd> or click a group in the list | Select a battle group; choose a task (hold, attack, support ...), then click its place on the map. The group is yours (★) until you press **Release** |
| <kbd>L</kbd> <kbd>T</kbd> <kbd>M</kbd> | Draw a defence line, an attack arrow or a barrage (by howitzers, railway guns, a rocket battery or missiles); click a drawn line or arrow to select it, <kbd>Delete</kbd> cancels it |
| Raiding groups on the HQ card (**−** / **+**) | How many groups of light tanks go raiding; the button in the middle gives the number back to the HQ |
| Rocket batteries, missile trucks and fleet on the HQ card | Set how many are built, or hand them back to the staff |
| Air force on the HQ card | Raise squadrons and select them. On the squadron's card, **Return** calls it home, **Stay down** keeps it on the ground, and **To the staff** hands it back |
| Click a town or city on the map | Town panel: supply stock, local production queue (queue a unit here), economic buildings and an airfield (build or rebuild); in a port also ships and supply routes |

New units form battle groups by themselves: infantry (9 rifle squads with machine guns, AT guns, mortars and engineers), armour (6 tanks), artillery (4 howitzers) and rocket batteries (3 launchers). Fixed weapons and garrisons form guard groups, which only hold where they stand.

**Engineering, economy and research**

| Input | Action |
|---|---|
| <kbd>I</kbd> or **Engineering** on the economy panel | Engineering popover: **Build road** (click two points, or drag), **Repair rail** (a cut line you hold at both ends), **Extend rail** (an own station, then an own town or open ground) |
| <kbd>P</kbd> <kbd>N</kbd> | Pontoon bridge at a narrow stretch of river · prepare a bridge for demolition, then blow it when you like |
| <kbd>Y</kbd> or **Upgrades** | Upgrade panel: research one item at a time at the capital, see the timer, cancel for a partial refund |
| **Auto-invest** / **Auto-research** (economy panel), **Auto-engineering** (Engineering), **Auto HQ** (HQ card) | On by default: the HQ staff invest, research, build roads, lay and repair rail and pick the directive for you; switch one off to take it over (a directive you issue pauses Auto HQ until you issue Advance or 10 min pass) |

**Custom game:** choose map size, land (*Plains* or *Mountains*), two to four sides, free-for-all or 2v2, pacts, fog, the difficulty, and a tactical setup (*1* to *4* or *Random*) for every side. Yours is what Auto HQ, Auto-invest and Auto-research go by.

**Units** (optional direct control)

| Input | Action |
|---|---|
| Left click / drag | Select units (<kbd>Shift</kbd> adds) |
| Right click ground / enemy | Move / focus fire (<kbd>Ctrl</kbd>: move and hold, <kbd>Shift</kbd>: queue) |
| Right click with ships | On the sea: sail there; on an enemy ship: chase it; on the coast: warships shell the place, supply ships enter the port, troop ships land the nearest free infantry group |
| **Land from the sea** with infantry selected | Click the coast to land on: the group goes to a port, boards and lands there |
| Right click near a railway with a railway gun | It runs to the nearest place beside the line, takes up its position and stays there |
| Right click with a squadron | A place or an enemy: scout, patrol, attack or bomb it, by the kind of aircraft; with fighters an enemy aircraft: intercept it, one of yours: escort it; an own airfield: move there |
| <kbd>A</kbd> <kbd>H</kbd> <kbd>R</kbd> <kbd>G</kbd> | Attack-move · hold · retreat · rejoin the battle group |

**Camera and game**

| Input | Action |
|---|---|
| <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> or middle-drag, <kbd>Q</kbd>/<kbd>E</kbd>, wheel | Pan · rotate · zoom |
| <kbd>[</kbd> / <kbd>]</kbd>, <kbd>PgDn</kbd>/<kbd>PgUp</kbd> or <kbd>Ctrl</kbd>+wheel | Camera tilt |
| <kbd>O</kbd> · <kbd>K</kbd> | Orbit · battle cam (frames the hottest fight you can see, cuts every 12–20 s) |
| <kbd>F</kbd>, or double-click a group in the list | Follow the selected battle group, else the selected unit |
| <kbd>Tab</kbd> | Overview; press again to fly back |
| <kbd>J</kbd> | War report |
| Click the head of a telegram | Go to the troops that sent it |
| Camera strip on the HUD | Free · Orbit · Follow · Battle · Overview |
| <kbd>Space</kbd> <kbd>U</kbd> <kbd>Esc</kbd> | Pause · hide HUD · back to the free camera / cancel / menu |
| <kbd>F11</kbd> · <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>I</kbd> | Fullscreen · developer console (desktop app) |

Game speed: 1× / 2× / 3×. If the simulation can't keep up, the game slows down and shows a notice. It never skips ticks.

**Graphics quality** (Settings, on the title screen or in the Esc menu): *auto* (default), *high*, *medium* or *low*. Auto starts at a tier guessed from your graphics card. When frames stay slow, *high* goes to *medium*, and *medium* lowers resolution, then smoke, before it goes to *low*; the game tells you when it does.

**Quick Battle** is fought under fog of war; a Custom game has its own fog toggle, and Spectate shows everything. **Updates:** the title screen looks for a newer release on start (Settings → *Check for updates on start* turns it off). In the desktop app a newer release downloads and verifies itself in the background and the title screen offers **Restart now**; Settings → *Auto-download updates* turns that off and leaves only the notice with a link to the release page. The browser build always runs the latest version.

## Under the hood

```mermaid
flowchart LR
  subgraph Worker[Web Worker: deterministic simulation, 20 Hz]
    MG[Map generator] --> T[Terrain · buildings · navigation]
    T --> AI[Supreme HQ with its tactical template → battle groups → units]
    AI --> CB[Combat · morale · supply · economy · roads and rail · ships · aircraft]
  end
  subgraph Staff[Second worker: the staff]
    FP[Force plan of every side]
  end
  AI -- what each side knows --> FP
  FP -- tasks --> AI
  Worker -- packed snapshots --> Main
  subgraph Main[Main thread]
    R[Three.js diorama<br/>instancing · soldier motion · effects · order lines · camera modes · time of day] --- UI[War-room HUD · telegrams · i18n]
    AU[Recorded sound and music · mixer]
  end
  subgraph Shell[Tauri shell]
    UP[Updater: signed releases]
  end
  UI -- commands --> Worker
  Shell -- built-in page --> Main
```

- **Deterministic simulation.** Fixed 20 Hz ticks with seeded random numbers: the same seed and the same commands give the same war, and a test checks it. The simulation runs in a Web Worker; the main thread only draws.
- **Rules in TypeScript, run as Rust.** The build turns `src/sim` into Rust and compiles it to WebAssembly for the two workers; a check compares both and they give the same war bit for bit. A tick of a four-sided war takes about 0.6 times as long as before ([CORE](docs/CORE.md), Chinese).
- **One command structure for everyone,** the player's side included. The *force plan* looks at the whole line and gives every battle group one task. A *battle group* turns its task into posts and turns for its units: who fires, who moves, when the assault goes. A *unit* weighs its possible actions and does one until it is done or an event replaces it. Your directive, arrows, lines and group tasks go into the same plan as orders it has to respect ([ARCHITECTURE_6](docs/ARCHITECTURE_6.md), Chinese).
- **The staff thinks in a second worker.** The force plan is made on a copy of the battlefield and handed over a fixed number of ticks later, so a slow machine fights the same war as a fast one.
- **One tactical template.** Production, investment, the odds for an attack, the odds for staying in it, raids and research are parameters in [rules.json](docs/data/rules.json). A setup changes some of them; there is no second AI ([TACTICAL_TEMPLATE](docs/TACTICAL_TEMPLATE.md), Chinese).
- **Movement knows the ground.** Speed and route cost depend on the kind of unit and on road, street, slope and forest. Flow fields are shared by goal; bridges and fords carry a limited number of units at a time.
- **Ships and aircraft are kept apart from the army,** each in a roster of its own, so land systems never meet a unit that is not on land ([NAVAL_DESIGN](docs/NAVAL_DESIGN.md), [AIR_DESIGN](docs/AIR_DESIGN.md), Chinese).
- **Drawn in instances.** Soldiers, vehicles, trees and houses are instanced and have a model for each distance. Three quality tiers set shadows, resolution and detail, and *auto* follows the frame time.
- **Tested in headless wars.** `npm run quickwar` plays a war without a picture and reports it, the labs under `scripts/lab/` try one question at a time, `scripts/challenge.ts` attacks the AI with scripted strategies, and `scripts/soak.ts` plays whole wars and looks for units that are stuck ([LABS](docs/LABS.md), [PERFORMANCE](docs/PERFORMANCE.md)).

## Roadmap

> [!NOTE]
> Everything past 6.4 is a plan, not a promise. Stops may move, merge or drop out as playtesting shows what matters.

| Version | Content | Status |
|---|---|---|
| 0.4 – 5.1 | From the first diorama to detailed units, photographic ground and recorded sound: [CHANGELOG](docs/CHANGELOG.md) | released |
| 6.0 | Battle groups and force plan, a manned front, supply network, engineers, four-ring capitals, pacts | playtest |
| 6.1 | Rocket artillery, aircraft, anti-aircraft guns, wide streets, mountains with ridges | playtest |
| 6.2 | The sea: ports, supply ships, destroyers, battleships | playtest |
| 6.3 | Firepower: missiles, bombers, stronger artillery and navy; mountain map, landmarks, telegrams, war report | playtest |
| 6.4 | Railways that grow, railway guns, landings, torpedoes, submarines and aircraft carriers, prepared bombardments, tactical missiles, fighters and airfields | playtest |
| next | Archipelago map, long steel bridges | planned |
| later | Larger battles, save and replay | planned |

Designs, in Chinese: [RAIL_GUNS](docs/RAIL_GUNS.md), [AIR_DESIGN](docs/AIR_DESIGN.md), [NAVAL_DESIGN](docs/NAVAL_DESIGN.md), [ARCHIPELAGO_DESIGN](docs/ARCHIPELAGO_DESIGN.md).

## Build from source

Requires Node.js 18+ and Rust with cargo ([rustup](https://rustup.rs)).

```bash
npm install
npm run dev          # browser: http://localhost:5173
npm run app          # desktop window (Tauri)
npm run dist:win     # Windows installer and portable .exe → release/ (also needs NSIS; on Linux mingw-w64 too)
```

<details>
<summary><b>Releasing with the updater</b></summary>

```bash
npm run dist:win         # both packages
npm run pack:update      # with the signing key: game-<ver>.json (names, sizes, hashes) and its signature → release/
```

Upload both packages, `game-<ver>.json` and `game-<ver>.json.sig` to the GitHub release tagged `v<ver>`. The key was made once with `npm run release:keygen` and never goes into the repository ([docs/UPDATER.md](docs/UPDATER.md)).
</details>

<details>
<summary><b>Development commands</b></summary>

```bash
npm test                                          # unit, rule, map and AI smoke tests (vitest)
npm run typecheck
LONGRUN=1 npx vitest run tests/longrun.test.ts    # full-length AI wars

# Balance and AI
npx tsx scripts/balance.ts 15 7                   # unit ledger, kill matrix, economy (minutes, seeds)
npx tsx scripts/lab.ts --seeds 7,11 --minutes 30 --ab --set unit.infantry.cost_p=90  # balance lab A/B
npx tsx scripts/challenge.ts --all --seeds 7,11,13 --minutes 40 --jobs 6  # challenge lab: scripted strategies vs the AI
npx tsx scripts/soak.ts 45 7,11,13                # whole wars: outcome, anomalies, tick cost (minutes, seeds)

# 3.0 labs (reports → media/stats/lab30/)
npx tsx scripts/lab30/anomaly.ts --seeds 7,11,13 --maps medium,large --minutes 45 --jobs 6   # debug lab
npx tsx scripts/lab30/transport.ts --seeds 7,11 --minutes 30              # rail vs road crossing, road share, junction fights
npx tsx scripts/lab30/upgrade.ts --parts value,rich,motor --seeds 7,11,13 # upgrade value, rich vs poor, motorization
npx tsx scripts/challenge.ts --suite diversity --seeds 7,11,13 --minutes 40 --jobs 9 --experience  # challenge + experience metrics

# Performance
npx tsx scripts/perf.ts generated 600 7           # headless ms/tick (mean, p99), stuck units, supply health
node scripts/profile.mjs                          # V8 CPU profile of the same run, hottest functions
node scripts/perf-browser.mjs                     # real game in headless Edge at 8×: fps, renderer phases

# Media
node scripts/capture.mjs                          # footage of the trailer → media/clips
node scripts/readme-clips.mjs                     # after npm run build: film the README's clips from real wars → docs/media
node scripts/readme-clips.mjs rockets --stills    # look at three frames of a clip first
```

URL shortcuts: `?quick&map=gen&seed=42`, `&factions=2`, `&size=large`, `&land=mountains`, `&fog`, `&spectate`; `?quick` alone is a hand-made test map without a sea. Unlike the menu's Quick Battle, `?quick` stays all-seeing unless `&fog` is given (the capture and perf scripts rely on that).

Trailer: `cd trailer && npm i && npx remotion studio` to preview. `npx remotion render src/index.ts Trailer ../media/trailer.mp4` exports it.
</details>

<details>
<summary><b>Project layout</b></summary>

```
src/sim/      deterministic simulation: map generator, terrain and buildings, navigation,
              economy, production, combat, structures, morale, supply convoys, front analysis,
              AI (tactical template, force plan, battle groups, cities, units; groups/ holds the command structure),
              ships and ports (naval/), aircraft and airfields, heavy ammunition, roads, rail and railway guns,
              pacts, unit upgrades, stats ledger
src/render/   Three.js diorama: instanced units, soldier motion, terrain, water, settlements,
              structures, order lines, impact and artillery FX, rail and trains, upgrade models,
              camera modes, time of day, quality tiers
src/ui/       war-room HUD, title screen, supreme-HQ card and battle group list, telegrams (wire/), war report,
              engineering, port and upgrade panels, camera strip, settings, i18n (zh / en)
src/update/   renderer side of the updater (status, notice states)
src/audio/    recorded sounds, playlist that follows the war, mixer
scripts/      labs (lab/, lab30/), headless wars (quickwar/), challenge lab, soak test, perf and
              profiling tools, capture scripts, release tools (release/: key, packages, signed manifest)
core/         turns src/sim into Rust and compiles it to WebAssembly
src-tauri/    desktop shell (Tauri), its updater and the installer script
docs/         design documents (mostly Chinese) and docs/data/*.csv|json: unit, weapon and rule data
tests/        rule, terrain, map-generation, determinism, structure and AI smoke tests
trailer/      Remotion project for the promo trailer
```

Design docs: [docs/README.md](docs/README.md). Implementation-time decisions are listed in `docs/GAME_DESIGN.md` §2.1.1.
</details>

## Status

**6.4, playtest.** The latest release is [5.1.0](https://github.com/Zwl20085/LittleWarGame/releases/latest). Single player only; the Windows build is not code-signed.

## License

MIT. See [LICENSE](LICENSE). The trailer is built with [Remotion](https://www.remotion.dev/), which is free for individuals and teams of up to 3.
