# Visual overhaul 5.0: status and next steps

Snapshot taken 2026-12-10. The plan itself is in [VISUAL_OVERHAUL_ROADMAP.md](VISUAL_OVERHAUL_ROADMAP.md).

## Where it stands

- Branch `visual/5.0-phase0`. **Nothing is committed**: about 280 changed or new paths sit in the working tree.
- Type-check is clean and the full test suite passes (183 files, 1,465 tests, 3 skipped) as of this snapshot.
- Playable build: `npx vite preview --outDir .probe/perceptual/dist-gateL --port 4300`. This is a frozen build from the previous evening and does not include the latest buildings and units edits. `npm run dev` runs the current tree.
- Reference hardware: Ryzen 7 3800X, RTX 2070 SUPER 8 GB, target 60 fps at 2560x1440.
- The integrated timing run on a fresh build (1x and 8x, mid and overview) has **not** been done, so there is no final frame-rate figure for the whole overhaul.

## Done, by area

| Area | State |
|---|---|
| Camera, season | Perspective camera; summer is the default season. |
| Ground | Photo-based ground shader with a per-field far body that matches the near look; far switch-over at 0.45 m/px (`?gfar=0.55` to compare). Scar passes compiled at load; fine scar target allocated only on the top tier. |
| Start-up | Start overlay holds the sim and audio until shaders are warm (0 ticks lost; playable in about 25 s against 28 to 32 s before). |
| Quality steps | Automatic quality changes no longer stall: shadow suppression on the lowest tier, pre-warmed shadows-off variant on higher tiers. |
| Buildings | Modular buildings with shells, roof cards and dormers, low ruin modules, 0.3 s time fade between detail levels (`?bfade=band` restores the old behaviour). |
| Vegetation | Rebuild gate rewritten: 198 rebuilds down to 18 over a 300-frame pan, no visible difference. |
| Units, FX, water, trains, map overlays | Reworked in earlier phases; old particle, shell-trail, impact and town-fire modules replaced. |
| Sim (approved items only) | Bridge damage and blocking, navigation refresh fix, route-recompute cap, rail routing clear of road bridges and the map border, straight approach into river crossings. |

Stills and strips are under `docs/media/visual-baseline/`.

## Open defects

1. Ruin shells at the second detail level render near-black.
2. Mansard roofs are lighter at the second detail level; faint eave lines on that roof.
3. Thin dark diagonal lines on hillsides, cause unknown.
4. Far meadows are 2 to 3 levels (of 255) off the near colour.
5. A rail line can run through a town building.
6. Occasional 370 to 440 ms frames, probably video-memory pressure when other apps hold several GB.
7. Prop shadow program still links after warm-up (`propArt.ts`, `buildingArt.ts`), a possible mid-game hitch.
8. Window flames in burning towns not checked on screen.

## Unfinished work

- **Buildings**: time-fade zoom strips and winter crops; then switch the detail hand-over to 10 px/m (measured 1.04 ms GPU saving up close; ruins stay at 6). Degenerate landmark draws in `settlements.ts`. Snow on buildings.
- **Units**: per-frame sync cost (about 1.9 ms, target 0.7 ms less), incremental counter aggregation, instanced counter layer. Status of the edits started in the last hours was not reviewed.
- **Vegetation**: cost of the wider tree band (0 vs 0.1 margin) not timed.
- **Perceptual**: paced-pan acceptance needs a clean re-run with video memory below 6 GB; about 30 to 38 scene objects have no known owner.
- **Ground**: winter patch table not re-run after the last trim; scar warm-up and lazy fine target not verified in a browser.
- **Video memory** (game uses about 2.2 GB): single-channel roughness maps (about 100 MB); GPU-compressed textures (about 400 to 500 MB).

## Decisions waiting for the owner

1. Install a texture-compression encoder (KTX tools or Basis Universal) for the compressed-texture saving?
2. Should towns keep buildings off rail lines (fixes defect 5)? This is a sim change.
3. Rail router: keep decks straight on 6-faction, 4-faction and medium maps; merge water crossings closer than 12 m?
4. Any objection to the far ground switch-over at 0.45 m/px or to the start overlay?
5. Rebuild bridge wrecks from sim records?

Not approved and not done: squad stand-ins for soldiers, any change to soldier motion at the two closest zoom levels, repair-cost changes, snapshot format changes.

## Suggested order for the next session

1. Review the last buildings and units edits, then run the integrated timing on a fresh build.
2. Flip the building hand-over to 10 px/m once the zoom strips look right.
3. Fix defects 1, 2 and 7.
4. Commit in reviewable pieces (ground, buildings, units, perceptual, sim), each with tests green.
5. Video-memory work, then the remaining roadmap phases.

## Working notes for whoever continues

- Timing lane rules are in `.perf.queue/RULES.txt`: check for `.perf.lock.d` before running the type-check or tests, and run nothing heavy during a timing hold.
- Timing method: paused frozen frame, seed 7, 2560x1440, four A/B pairs; a difference counts only if it shows in all pairs.
- Scratch builds, probes and backups are in `.probe/` (not for commit).
