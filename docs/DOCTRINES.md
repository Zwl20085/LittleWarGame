# AI doctrines — 作战风格 (3.0, V30_SPEC §1)

Every faction has a **doctrine**. An AI supreme HQ's doctrine scales the levers the existing AI
already reads; there is no second AI. The player's faction also draws a doctrine (the music and
spectate use it; a custom game lets the player pick it, 玩家作风 / Your doctrine). 3.0.1: while
**Auto HQ** (`Faction.autoCommand`, HQ card; command `setAutoCommand`) is on — the default — the
doctrine AI chooses the player's directive and auto research follows its upgrade order; a manual
directive other than Advance pauses it for `command.auto_resume_s` (600 s). 
The command levers act on the force plan (`groups/doctrineInput.ts`; `CUTOVER_6.md` section 8).
While Auto HQ is on and no directive of the player stands, `attack_ratio`, `main_share` and the raids of the player's
doctrine steer that side too; the production mix stays the player's own.

| id | zh | in one line |
|---|---|---|
| `builder` | 优先发育·抢占地盘 | invests early and heavily, occupies every free town, defends / contracts when outmatched, converts a late lead into a large army |
| `blitz` | 优先军事·一波直捣黄龙 | armour + motorized mix, masses, then one deep offensive on an enemy capital when the force ratio is met; re-arms and tries again |
| `attrition` | 稳扎稳打·掐断部署 | guns / MG / AT / engineers, damaged units pull back, fortifies when outmatched, raids convoys and economic sites |
| `maneuver` | 寻机决战·大兵团歼灭 | mechanized + artillery main body (large main-effort share), offensive on an isolated enemy front at 1.5:1 |

## Data — rules.json `doctrines`

`enabled` (A/B switch; `DOCTRINE_AB.on` in code as well), `reveal_s` (an enemy doctrine shows on
the faction card after the first battle with it or after this long), and `profiles.<id>`:

| field | lever | read in |
|---|---|---|
| `personality`, `production`, `caps` | production flavour, unit weight / cap multipliers (the weights within `PRODUCTION6.bounds` of the defaults) | `sim.makeFaction`, `cityai.thinkCity` |
| `invest` | investment appetite × (buildings) and zone investment style | `econai.thinkInvestment` → `econZoneAi.setInvestStyle` |
| `defend_below`, `defend_exit`, `defend_kind`, `contract_below` | directive when outmatched (army ÷ strongest known) | `directive.chooseDirective` → `doctrineai.doctrineChoice` |
| `attack_ratio`, `offensive{mode, after_s, min_fullness, max_s, break_share, cooldown_s, force_after_s, force_ratio, between}` | the doctrine offensive: `late` / `strike` (enemy capital) / `battle` (isolated enemy front) | `doctrineai.ts` |
| `retreat_hp` | HP share at which a damaged unit leaves the line (capital guards keep the rules default) | `behavior.needsRetreat` → `doctrines.retreatHpOf` |
| `raid_share` | the share of the fast groups the plan has over during an effort that goes raiding beside the first raiding group (0 to 1) | `groups/raidInput.ts` (`howMany`) |
| `raid_targets{econ, convoy, rail, zone}` | what the side's raiding group goes for: the weight of each target kind (0 = never) | `groups/raidInput.ts` |
| `main_share` | what the force plan may commit: ÷ the share it keeps in reserve | `groups/doctrineInput.ts` |
| `upgrades` | AI upgrade purchase order (upgrade ids; = the doctrine row of `upgrades.UPGRADE_PRIORITY`) | `upgrades.nextWanted` (doctrines on only) |

The AI finisher (command.ts) still comes before the doctrine: wars must end.

## Assignment

`MatchConfig.doctrines?: (DoctrineId | 'random')[]` per slot. `doctrines.assignDoctrines(seed, n, choices)`:
explicit choices stand, every other slot draws from a seed-shuffled deck of the doctrines not chosen
(all four different in a 4-FFA). Quick Battle and Spectate: all random. Custom game: a selector per
AI side (随机 / Random + the four), stored with the setup.

## UI and music

- Faction card (top bar): `?` until discovered, then the short name; the tooltip reads "作风：优先发育·抢占地盘".
  Discovery: the first hit between the two factions (`events.noteHit` → `Faction.contactAt`) or `reveal_s`.
- `src/ui/musicCues.ts` (main thread): `setDoctrineTheme(strongest enemy's doctrine)` at the start
  (nearest enemy capital) and every minute; spectate: the doctrine of the player slot.
  `musicEvent('offensiveLaunched')` on an accepted player offensive, `'capitalLost'` when the player
  falls, `'quiet'` once after 60 s without the player's units firing or being hit.

## Seams left

- **strike route**: blitz offensives use the directive axis; the transport layer (`thinkTransport`)
  decides rail / road movement on its own.

## Lab

`npx tsx scripts/lab30/doctrine.ts [--seeds 7,11,13] [--minutes 45] [--jobs 8] [--suite duel,ffa]
[--only blitz] [--set "doctrines.profiles.blitz.attack_ratio=1.2"] [--off] [--tag t]` — see
docs/archive/STRATEGY_LAB.md "3.0 doctrines" for the results.
