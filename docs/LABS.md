# Labs: how numbers and behaviour are checked

Rule (owner, 2026-12-23; `V6_DESIGN.md` section 8, item 6): **no lab needs a long run.** A check that
takes minutes of wall time is not a lab. A long run exists only as the last check before a release.

This file describes the tools as they stand on 2026-12-23, while the lab is being restructured. The
code is the authority: `package.json` scripts, `scripts/lab/start.mjs` and `scripts/lab/main.ts`.

## Short tools (use these while working)

| Command | What it does |
|---|---|
| `npm run lab` | Runs short scenarios (`scripts/lab/main.ts run`). Arguments: scenario, group, family or a JSON file; `--n`, `--set`, `--ab`, `--jobs`, `--json`. |
| `npm run lab:sweep` | One key over several values on the same scenarios (`sweep KEY --values v1,v2`). |
| `npm run lab:list` | Lists the scenarios. |
| `npm run test:fast` | Unit tests without the files named in `tests/slowFiles.json`. |
| `npm run typecheck` | `tsc --noEmit`. |

`npm run quickwar` plays whole wars at reduced size (`scripts/quickwar`). It is not part of the lab
and is not needed for day-to-day work.

## Scenario families

A scenario is a short experiment that belongs to one **family** and has a wall-time budget
(`budgetS`, at most 30 s; `scripts/lab/core/family.ts`). The lab exits with an error when a scenario
runs over its budget or, on the shipped data, leaves its `expect` bands.

| Family | State on 2026-12-23 | Scenario files |
|---|---|---|
| combat | exists (`scripts/lab/battle/`) | `scripts/lab/scenarios/*.json` |
| movement | exists (`scripts/lab/movement/`) | `scripts/lab/scenarios/movement/` |
| command | planned | none yet |
| supply | planned (with stage D of `V6_DESIGN.md`) | none yet |

A new family is a folder with a `family.ts`, one line in `scripts/lab/families.ts` and scenario files
in `scripts/lab/scenarios/<name>/`.

## The one long run

`npm run release:check` is the only long run and is for the last check before a release. No lab
command starts it. Today it is the whole-war gate: quickwar preset `full`, five games as shipped,
each to 3000 s (`scripts/lab/start.mjs`, `scripts/quickwar/presets.ts`).

These older long-running scripts still exist as separate programs and are to be merged into
`release:check`: `scripts/soak.ts`, `scripts/lab30/anomaly.ts`, `scripts/challenge.ts`,
`scripts/perf.ts`. Do not use them as a working loop.

## Older lab documents

These record results of earlier rounds. The long runs they describe are pre-release only:

- [BALANCE_LAB.md](./BALANCE_LAB.md) (Chinese): balance rounds 1.0 to 2.2.
- [STRATEGY_LAB.md](./STRATEGY_LAB.md): operation statistics and AI rounds to 3.0.
- [CHALLENGE_LAB.md](./CHALLENGE_LAB.md): scripted strategies against the AI.
- [DEBUG_LAB.md](./DEBUG_LAB.md): anomaly detection in whole wars.
- [COMMAND_V2.md](./COMMAND_V2.md) section 6: verification by soak and strategy runs.

Several scripts those documents name were removed in 5.2 (for example `scripts/lab/war22.ts`); the
documents say so where they cite them.
