# Visual Overhaul Roadmap (5.0 "Scorched Ground")

Status: proposal, 2026-12-05. Nothing in this document is implemented yet.

## 1. Verdict

Do not remake the renderer from scratch. Keep the simulation, the worker snapshot boundary, the
instancing architecture and the 2D counter overlay. Replace what is drawn and how the frame is
finished:

1. a real frame pipeline (HDR, shadows, ambient occlusion, bloom, depth of field, colour grade);
2. a persistent ground-scar system that never runs out;
3. lit flipbook smoke and a staged explosion lifecycle;
4. an asset pipeline (Blender to glTF/KTX2), which the project does not have today;
5. authored units, buildings and props with levels of detail.

The first three need no art assets and deliver most of the reference look. They come first.

## 2. What the reference does

Source: a 30 s capture of a store trailer (about 26 s of real footage), winter battlefield,
perspective camera at roughly 55-60 degrees pitch. We take techniques and the quality bar, not
its art, units or UI. Ranked by contribution to the impression:

| # | Contributor | Technique behind it |
|---|---|---|
| 1 | Low sun, long crisp shadows on bright ground | Sun at about 20-30 degrees, every unit and prop casts a shadow |
| 2 | Persistent scarring | Hundreds of craters per view (est. 250-350), soot, track arcs, footprints, bodies, wrecks that never fade |
| 3 | Smoke and explosions that look volumetric | Sun-lit puffs living 4 s or more, black oil columns, tan dust; impact = flash, spiky plume, column, dispersing puffs |
| 4 | Disciplined palette | Cool desaturated grade, fire as the only warm accent |
| 5 | Tilt-shift depth of field and falling snow | Strong in close shots, absent in wide shots |
| 6 | Detailed, animated units | Run, crouch, blast launch, prone death poses; team-colour patches |
| 7 | Dense props at close zoom | Hedgehogs, wire, poles, sandbags, trench planking, frosted trees |
| 8 | Building damage states | Torn-open roofs, rubble shards |

Limits of this analysis: the capture is compressed, so ambient occlusion, bloom and shadow
filtering are inferred. No water, night or fog shots appeared. A second capture taken at 12:24:45
in the same folder was not analysed.

## 3. Where we are

| Area | Today (v4.0.1) |
|---|---|
| Engine | Three.js r169, `WebGLRenderer`, no `EffectComposer`; one optional tilt-shift pass, off by default |
| Assets | None. Every model, texture and sound is procedural. No loaders, no `public/` |
| Camera | Orthographic, 35-70 degrees elevation, zoom by pixels per metre |
| Light | Hemisphere + fill + one sun with a single 2048 shadow map; ACES tone mapping; linear haze |
| Terrain | 4 m heightfield, one material with injected GLSL, vertex colours, no texture files |
| Units | Instanced primitives; about 150 triangles per soldier; 3 tank classes; rebuilt every frame |
| Effects | 3,500 additive + 8,000 alpha quads with canvas textures; shell ribbons; tracers |
| Persistence | Crater decals in a ring buffer of 1,200; corpses capped at 4,000; wrecks; no track marks |
| Buildings | Instanced boxes with a window-band shader; no damage states |
| Sim boundary | Worker snapshot of 30 floats per unit into a mirrored `World`; one-way, clean |

## 4. The load problem

The reference shows roughly 5-15 vehicles and 30 infantry per shot. We field about 2,500 live
units by default (army scale 60, up to 1,200 infantry units per faction cap), on a 3.6 km map,
at up to 8x speed. So reference detail cannot be applied uniformly. It is applied by zoom band.

| Band (pixels per metre) | Units | Ground | Effects |
|---|---|---|---|
| Close (> 3) | Authored model, animated, per-soldier shadow | Crater geometry, parallax scars, props | Full flipbook smoke, dynamic fire light, depth of field |
| Mid (0.9-3) | Reduced model (about today's triangle count), blob shadow | Scar texture only | Reduced particle count, half-resolution buffer |
| Far (< 0.9) | Counters only, as today | Scar texture reads as a burnt front | Smoke columns as a few large sprites |

Proposed budgets, to be validated in Phase 0 (these are targets, not measurements):

| Item | Budget (high tier, 1600x900, 2,500 units) |
|---|---|
| `renderer.frame` CPU | <= 8 ms (existing budget, kept) |
| GPU frame | 60 fps on a mid-range discrete GPU; 30 fps on integrated at medium tier |
| Draw calls | <= 350 |
| Triangles | <= 2.0 M |
| Particle overdraw | <= 3 full-screen layers equivalent, enforced by half-resolution rendering |
| Texture memory | <= 512 MB |
| Shipped assets | <= 150 MB (matters for signed hot-update bundles) |

Phase 0 measured the v4.0.1 baseline (full tables in `docs/PERFORMANCE.md`, "4.0.1 visual
baseline"): about 2,200 live units, 1600x900, high tier, reference machine.

| Band | `renderer.frame` avg / p95 | GPU frame avg | Draw calls avg / max | Triangles avg / max |
|---|---|---|---|---|
| Overview | 8.2-8.7 / 10.6-11.6 ms | 9.3-9.6 ms | 311-315 / 502 | 3.5 M / 5.7 M |
| Mid | 6.2-6.9 / 7.5-9.1 ms | 7.7-8.1 ms | 237-249 / 253 | 2.8-2.9 M |
| Close | 5.2-5.6 / 6.5-7.9 ms | 6.1-6.3 ms | 196-205 / 209 | 2.3-2.4 M |

Consequences for the plan:

- The triangle budget of 2.0 M above was wrong: the game already draws 2.3-3.5 M. Revised
  budget: <= 3.5 M average in every band, with the new unit and prop detail paid for by
  cutting what the overview draws today.
- The overview is the worst band, not the close one, and it already misses the 8 ms CPU
  budget at p95. The 2D counters and labels cost 2.2-2.9 ms there, and shadow-refresh frames
  reach 5.7 M triangles. Phase 1 therefore starts with an overview diet (far-band vegetation
  and town levels of detail, shadow caster culling, counter batching) before adding post.
- The GPU is already the larger cost. GPU budget: <= 12 ms at 1600x900 high tier, which
  leaves about 3-5 ms for the whole post chain and lit smoke.
- 8x speed reaches only 3.9-5.5x in the browser at this scale; that is a simulation limit and
  outside this roadmap.

The three load risks, in order:

1. **Smoke overdraw.** Long-lived lit smoke across a front line is fill-rate bound. Mitigation:
   half-resolution particle buffer with depth-aware upsample, per-band particle caps, merging
   old puffs into a few large sprites.
2. **Scar persistence.** A ring buffer cannot hold a 40-minute war. Mitigation: scars are
   written into terrain-space textures, so cost is fixed regardless of count (Phase 2).
3. **Animated soldiers.** Skeletal animation does not instance. Mitigation: vertex-animation
   textures, so thousands of soldiers stay in a few draw calls.

## 5. Phases

Each phase ships on its own, behind the existing quality tiers, with a pass/fail gate.

### Phase 0. Baseline and guardrails
- Record `renderer.frame`, `gl.render`, draw calls and triangles at 2,500 units, three zoom
  bands, 1x and 8x (extend `scripts/perf-browser.mjs`).
- Golden screenshots at fixed seeds and cameras (`scripts/review-shots.mjs`) for before/after.
- Add an in-game stats overlay (none exists).
- Spike the camera decision (section 7).
- Gate: baseline table committed to `docs/PERFORMANCE.md`.

Phase 0 result (2026-12-05): baseline recorded; F3 stats overlay added; the perspective camera
is the default with `?cam=ortho` restoring the old projection. In a same-sitting comparison the
perspective camera costs about +0.2 ms CPU at the overview and nothing measurable elsewhere,
but its shadow pass is up to 38 % larger at some view angles; Phase 1a caps it.

### Phase 1a. Overview diet
- Attribute triangles and draw calls by source, then cut: far-band vegetation and town levels
  of detail, shadow caster culling, shadow box cap and texel snapping, cheaper counters.
- Gate: overview `renderer.frame` p95 <= 8 ms, triangles <= 2.2 M average, no visible loss.

Phase 1a result (2026-12-05, details in `docs/PERFORMANCE.md`, "Phase 1a overview diet"): all
cuts sit behind `?diet=off` (`src/render/diet.ts`). Triangles: overview 3.5 M → 2.1 M average
(shadow-refresh frames 5.6 M → 3.0 M), mid 2.8 → 2.2 M, close 2.4 → 1.6 M, start view 2.8 →
1.7 M; GPU frame down 0.4-0.7 ms at the overview, unchanged elsewhere; no visible loss in the
golden shots. The CPU gate is not met: overview `renderer.frame` about 8.3 ms average live
(-0.6 ms), the 2D overlay 1.5-1.8 ms (from 2.4-3.1); what is left is `units.sync`, about 300
draw calls and the overlay's per-counter blits, not triangles.

Decision (2026-12-05): Phase 1a is closed on the triangle and GPU results. The overview CPU
gate moves to Phase 4, where `unitViews.ts` is split and rewritten for the new unit assets
anyway: a far path for `units.sync` when soldiers are hidden, and counters as one instanced
sprite layer instead of per-counter canvas blits. Until then the measured overview figure
(about 8.3 ms average, 11 ms p95 live) is the reference that later phases must not worsen.

### Phase 1. Frame pipeline and light
- HDR render target, depth texture, post chain: ambient occlusion (close band only), bloom,
  depth of field replacing the current tilt-shift, colour-grade lookup table, optional vignette.
- Shadows: view-fitted map with texel snapping, sharper filtering, 4096 on high tier; every
  unit casts at close band.
- Lighting presets with a low-sun default; day cycle retuned around long shadows.
- Fire and explosion light: a small pool of dynamic lights at close band, additive at others.
- Gate: golden shots visibly better with no new art; <= +1.5 ms GPU at high tier.

Phase 1 result (2026-12-05, details in `docs/PERFORMANCE.md`, "Phase 1 frame pipeline"):
everything sits behind `?post=off` (`src/render/post/`, `lightPresets.ts`, `fireLights.ts`). The
scene renders into a 4x multisampled packed-float HDR target with a depth texture; half-resolution
ambient occlusion (mid and close), bloom above an HDR threshold, depth of field from the depth
buffer around the camera target (none at the overview, the middle ~58 % of the screen always
sharp), then one composite pass (grade, ACES, sRGB, vignette) that also restores the depth so the
map ink is drawn after it, sharp and tone-mapped exactly as before. Low-sun summer preset (17-30
degrees), 4096 PCF shadows with every soldier casting from the close band, four fire / blast
point lights at the close band only. Golden shots in `docs/media/visual-baseline/phase1/`, motion
clips in `phase1/clips/`. Cost: the first same-sitting A/B measured +0.9 to +1.4 ms GPU (overview
over the +1.0 ms budget); the two fixes found by attribution (packed HDR target, light pool hidden
outside the close band) were confirmed only by a paused probe, and the live A/B was not re-run.
The explosion look itself moves to the effects rewrite.

### Phase 2. Ground truth
- **Scar map**: lazily allocated terrain-space textures per 800 m tile (about 1024 square,
  0.8 m per texel), channels for scorch, track wear, crater depth and cover removal. Shells,
  tracks, fires and footprints stamp into it. The terrain shader reads it for colour,
  roughness and normal. Persistence is unlimited at fixed cost; scars survive save and replay
  because they derive from sim events.
- Close-band crater geometry (terrain vertex displacement from the depth channel) and rims.
- Track marks and footprints (none exist today).
- Terrain materials: real texture sets with anti-tiling, driven by the existing vertex
  attributes; mud, ploughed field, packed road, grass, snow.
- Seasons as a map option (summer, mud season, winter).
- Gate: a 40-minute soak shows every shell hole still present; scar cost < 0.5 ms.

**Result (ground rewrite, 5.0).** Phase 2 is complete except photographic ground textures (pending the owner's answer on downloads). `src/render/ground/`, measurements in
`docs/PERFORMANCE.md`, "Ground rewrite"; `?ground=off` restores the 4.x ground.

- Scar map: a coarse terrain-space target over the whole map plus a toroidal window of fine tiles
  (0.25 m) around the camera, rebuilt from a mark log when tiles enter. Craters (bowl, pale rim,
  thrown-subsoil apron thinning into specks, centre soot), tracked and wheeled ruts at the drawn
  models' gauge, scorch under wrecks and trampled paths. Marks come from sim events and sim
  snapshot positions, not from the camera. Overlapping craters stay separate bowls (MIN / MAX
  blending of height). The 40-minute soak keeps every crater.
- Materials: nine tiling layers (grass, stubble, plough, road, forest floor, gravel, mud, rock,
  torn soil) chosen per pixel from crisp, noise-broken masks, height-blended, with detail normals;
  detail fades to the layer mean by pixel footprint so nothing tiles or aliases at a distance.
  Textures are procedural (Blender script); photographic CC0 sets await the owner's approval.
- Tiers: high (coarse 4096, fine 4 x 4, stacks 1024), medium (2048, 2 x 2, 512), low (2048, no
  fine level, no trampling).
- Static plan: field patchwork, hedge distances and ground-type pairs baked once at load (2600²,
  1.4 m texels); the shader reads two texels instead of evaluating them per pixel.
- Ground cover: 3D hedgerows (varied bushes, gateways, hedgerow trees, blown away by shells with
  a few stumps), crater clods, grass tufts close in; crop rows and furrows as relief close in.
- Cost at 2560x1440 (round 5): live +0.36 to +0.5 ms GPU at 1x; paused overview -0.5, mid +0.6,
  close +1.46 against the +1.0 gate (missed by ~0.45 ms; ground shader +1.0, hedgerows +0.4).
  Accepted debt: close band paused +1.46 ms against +1.0 at 2560x1440 (CPU +0.5 ms close), until the
  vegetation phase replaces the placeholder hedge meshes and re-budgets them.

### Phase 3. Effects
- Flipbook smoke atlases with normal data, lit by the sun, soft against geometry, receiving a
  cheap shadow term. Baked in Blender.
- Staged impact: flash, directional dirt plume, column, dispersing puffs, falling debris,
  stamp into the scar map.
- Persistent black oil columns from wrecks, tan dust from movement, muzzle blast puffs.
- Fire with embers; building fires.
- Half-resolution particle buffer; particle budgets per zoom band.
- Weather particles: snow, rain, drifting ground fog.
- Gate: a 200-shell barrage at close band holds 60 fps on the reference GPU.

**Result (effects rewrite, 5.0).** Done, as a replacement of the 4.x particle system rather than
a tuning of it (`src/render/fx/`, measurements in `docs/PERFORMANCE.md`, "Effects rewrite"):

- Spawn-only GPU particles: four pools (lit smoke, emissive fire, streaks, mesh debris) whose
  motion is solved in the vertex shader; ring-allocated slots split into short and long lifetime
  bands; recipes as data with ordnance scaling and a deterministic seed per sim event.
- Staged impact: flash, a crown of lit earth fingers (chained, motion-stretched smoke puffs that
  swell into the plume), shaped fireball with tongues, rooted plume and dust skirt, clods, sticks
  and flecks that land and stay a while, settling dust 8-12 s, haze 25-30 s, a cast shadow blob,
  and a radial scorch decal (the `ScarSink` call the Phase 2 scar map is to take over).
- Lit flipbook smoke from Blender (six-way light map, two variants), fire flipbooks (fireballs,
  tall flame tongues, flash stars), scorch splats: `assets-src/fx/make_fx_atlases.py`, 7.4 MB.
- Half-resolution smoke buffer with a depth-aware upsample; fire and sparks at full resolution;
  everything soft against the scene depth; merged before bloom.
- Vehicle kill (cook-off, pressure ring, thrown plates) and burning wrecks (12 s roiling blaze,
  steady fire, a black column that widens and drifts for 75 s); muzzle blasts stretched along the
  barrel; tracers; shell smoke trails; building hits and collapses; water spray; town fires;
  battlefield haze merged from many hits into a few large puffs.
- Effects lab: `?lab=fx` (`render/fx/fxLab.ts`); clips with `FX_LAB=1` / `FX_GAME=1`
  `scripts/visual-clips.mjs`; cost with `scripts/perf-fx.mjs`.

Left: weather particles; the scar map itself (Phase 2); fog on effect sprites at the overview;
smoke drawn behind the fire is not depth-sorted against it (accepted); the 200-shell gate was
measured with the war's own barrages, not a scripted 200-shell salvo.

**Phase 4 request: simulation event fields.** The renderer infers what the sim does not say. These
`FxEvent` fields would make the effects exact (no sim change was made in Phase 3):
- `weapon` on `explosion` (calibre is inferred from the blast radius and projectile kind);
- `surface` on `explosion` (soil, road, masonry, armour, water; today water and buildings come
  from the terrain grid and vehicle hits from a vehicle within 3.5 m of an AP burst);
- `target` id on hits, and `penetrated` on `death` (a knocked-out tank vs a brewed-up one);
- `hull` position and heading on vehicle `death` (the wreck fire sits on the hull, not the sim point).

### Phase 4. Asset pipeline and units
- `assets-src/` (Blender files and export scripts) to `public/assets/` (glTF with meshopt,
  KTX2 textures); a loader with progress and a fallback to today's procedural models.
- Tanks, guns, trucks, trains: authored models, three levels of detail, faction tint mask,
  separate turret and tracks, authored wreck variants.
- Soldiers: authored model with vertex-animation textures for walk, run, crouch, prone, fire,
  several death poses; blast-launch on shell death.
- Corpses and wrecks tied into the scar map (blood, oil, scorch).
- Gate: 2,500 units within the triangle and draw-call budgets; update bundle within size.

**Result, stage 1 (pipeline and vertical slice, 2026-12-06, look checkpoint pending).** Details
and raw lines in `docs/PERFORMANCE.md`, "Units, stage 1"; `?units=old` restores the 4.x units.

- Pipeline: `assets-src/units/` (Blender 5.1 headless, `blender -b -P <script> -- <repo>`; all
  geometry, paint, animation and bakes are script-made and reproducible) to `public/assets/units/`
  (plain GLB with custom vertex attributes, WebP / PNG textures, a VAT `.bin`; no meshopt or KTX2:
  neither encoder is in the repo). A manifest and one JSON per asset describe rigs, levels, clips;
  `src/render/units/` validates them, loads in the background with progress, and keeps the
  procedural model for any type whose asset is missing or malformed. Licences in
  `assets-src/LICENSES.md` (all self-made).
- Medium tank: one articulated mesh per level (6.6k / 2.1k / 0.7k triangles against 1.2k for the
  4.x model); turret traverse, gun elevation and recoil, wheels turning about their axles, belts
  scrolling at each side's own speed (the inner track slows in a turn), suspension pitch and heave
  from acceleration, braking, ground roughness and the shot; baked albedo x AO; faction colour
  through a mask (turret band, hull-side patches) plus a light overall tint. An authored burnt
  wreck (turret knocked off its ring, gun drooping, left track thrown, one bogie gone, 3 levels)
  replaces the model on death, where the existing kill effects, wreck column and scar-map scorch
  already land.
- Rifle squad soldier: authored low-poly figure, rigid-segment rig with two-bone IK arms on the
  weapon, eleven clips (idle, walk, run, stand / kneel / prone, each with a firing loop, three
  deaths including a blast throw) sampled into vertex-animation textures (half-float positions,
  byte normals). Leader (field cap, binoculars), light-MG gunner and riflemen share one mesh and
  one draw call through kit bits. Walk and run play at the ground speed, clips cross-fade, loops are
  desynchronised per soldier, casualties play a death clip (blast deaths near big shells) and lie.
  Levels 0.8k / 0.25k / 0.1k triangles (all kits); counters below that as before.
- Instancing: one InstancedMesh per level, per-instance level by on-screen scale (perspective-aware,
  with hysteresis), depth materials run the same vertex code so shadows are posed, and the most
  detailed level casts its shadow through a level-1 proxy on a shadow-only layer.
- Units lab `?lab=units` (`render/units/unitLab.ts`), clips with `UNITS_LAB=1`
  `scripts/visual-clips.mjs`, A/B with `UNITS=old` / `UNITS_AB=N` in the perf scripts.
- Cost at 2560x1440, paused, same-session A/B (rifle squads and medium tanks only): GPU overview
  about +0.1 ms (noise level), mid +0.2, close +0.4 (gate +0.5 met); `renderer.frame` overview
  about 0, mid +0.35 to +0.5, close +0.35 to +0.6 against the +0.3 gate (missed: the per-soldier
  animation bookkeeping, see PERFORMANCE.md).

**Result, stage 2 (look pass on the same two assets, 2026-12-06, checkpoint pending).** Details in
`docs/PERFORMANCE.md`, "Units, stage 2"; media in `docs/media/visual-baseline/units/stage2/`.

- Soldier: one connected, smooth-skinned body (skin modifier on a stick skeleton, linear blend
  skinning across every joint) with rigid kit (helmet or field cap, webbing, pouches, pack and
  bedroll, boots, rifle or light MG, binoculars), a baked 512 atlas (skin and face, wrapped
  gaiters, boots, cloth folds, wood and metal, AO; the uniform painted light grey and multiplied by
  the faction colour through the atlas alpha). Animation with weight: hips drop and turn, shoulders
  counter-rotate, the weapon lags the body, a `stop` clip carries the momentum over before idling,
  deaths bounce and settle. VAT quantized to 16-bit positions in the asset bounds and octahedral
  normals: 3.63 MB (was 9.2).
- Tank: weathering pass (mottling, rain streaks, exhaust soot, mud splashed up the lower hull, dust
  on top, worn edges) baked to albedo, roughness and a normal map (welds, bolt rows, deck joints,
  cast-armour pitting); stowage (tarp, crates, rope, spare links, bedrolls, jerry cans), exhausts
  and mud flaps, top-run track sag; faction tint 0.25 overall plus large hull-side and glacis
  panels and a wider turret band. The wreck gets the same in burnt form. Upgrade parts (skirts, gun
  extension) are drawn on the new model.
- Clip clocks run in the VAT shader (time uniform, per-instance clock start and rate); corpses
  (180 s) and wrecks (all battle, cap 600) are persistent fields that cost nothing per frame while
  the camera is still.
- Cost at 2560x1440, paused, same-session A/B: GPU overview +0.02, mid +0.05, close +0.33;
  `renderer.frame` overview -0.10, mid +0.29, close +0.20 (all gates met, mid CPU at the edge).

**Result, stage 3 (closed short after the stage-2 look was approved, 2026-12-06).** Landed: the
hero zoom limit (`camera.ts` HERO_ZOOM 13, about 35 px/m), the VAT pose computed once per vertex,
the clip clock rebased every 1024 s (float32 precision), three idle stances and per-soldier
variety (pace, facing, shade, dirt, height, build), death speed variation, a dirt map, per-clip
sample rates, and corpses kept all battle (level 2 after 180 s, no shadows, cap 4000 with the
oldest sinking). Dropped: the modelled soldier base mesh, the tank detail and wreck palette
passes. Its cost is inside the stage-4 A/B.

**Result, stage 4 (full roster, 2026-12-06, checkpoint pending).** Details in
`docs/PERFORMANCE.md`, "Units, stage 4"; media in `docs/media/visual-baseline/units/stage4/`.

- Vehicles on the medium tank's pipeline (`assets-src/units/vehiclekit.py`): light and heavy tank
  (`make_tanks.py`), supply and troop truck (`make_trucks.py`, one 6x4 chassis, the troop truck
  with a seated section), each with three levels and an authored wreck. Footprints within 5 % of
  the 4.x models, so muzzle offsets, contact blobs and convoy spacing still fit. The mounted
  motorised column draws two troop trucks through the art (`units/convoy.ts`, split out of
  `unitViews.ts`). Wrecks vary per type and per instance (soot / rust share, burn pattern angle).
- Crew-served guns (`make_guns.py`): MG on a tripod, AT gun, mortar, howitzer. Trails (tripod
  legs) open by the sim's setup state, a packed howitzer travels with its tube level, recoil
  travel per gun. Crews come from the soldier family: a crew kit (no rifle), a loader carrying a
  round, `serve` and `load` clips (`crew_clips.py`); the loader works the round after every shot.
- Infantry variants on the same mesh, atlas and VAT: engineer (shovel, demolition satchel),
  recon (side cap, binoculars, no pack); motorised infantry dismounted as riflemen. VAT 3.45 ->
  4.87 MB (new kit columns 0.81 MB, crew clips 0.61 MB).
- Not built (proposal in the stage-4 report): trains and fixed bunkers / pillboxes.
- Normal and ORM maps packed to WebP (`pack_maps.py`); unit payload about 20 MB.
- Cost at 2560x1440, paused, same-session A/B against the 4.x units (clean runs): GPU within the
  gate (overview +0.08 to +0.20, mid +0.02 to +0.30, close +0.08 to +0.35); CPU over it
  (`units.sync` +0.2 to +0.3 overview, +0.6 mid, +0.4 close). Two later runs were contaminated by
  another process on the GPU.

**Result, stage 5 (CPU pass and look fixes, 2026-12-06, checkpoint pending).** Details in
`docs/PERFORMANCE.md`, "Units, stage 5"; media in `docs/media/visual-baseline/units/stage5/`.

- `unitViews.ts` split (squads to `units/squadView.ts`, tanks / guns / crews to
  `units/gunView.ts`, the shared surface in `units/viewHost.ts`); behaviour unchanged.
- Parked vehicles are frozen (`units/tankFreeze.ts`): an unchanged tank, truck or gun under the
  same camera re-appends last frame's instance; any move, traverse, shot, slope, setup, colour or
  camera change wakes it the same frame; standing vehicles skip the wheel and spring step.
- Howitzer redesigned as its own class: big spoked wheels, tall box carriage, short fat tube at
  high angle on a long sled, low half-shield, long trails, crew 1.45x wider; its muzzle flash comes
  from the asset (`rig.muzzle`).
- Kneel: sitting back on the heel, compact (was a lunge); all kneeling clips.
- Commander: command post prop (`staff_post`: map table, radio, telephone, pennant) with four
  figures from the soldier family.
- Upgrade parts authored into the tank meshes (skirts, turret plates, gun sleeves and brakes) and
  shown by an instance mask; the 4.x parts stay for assets without them.
- Shadow proxies fixed: three r169's shadow pass tests object layers against the main camera, so
  the stage 2-4 proxies on their own layer cast nothing (level-0 units had no shadow). They are now
  on the default layer with a colour material that clips every vertex.
- Cost (same-session A/B, 3 runs): `units.sync` +0.59 overview, +0.68 mid, +0.47 close (gate +0.1 /
  +0.3 / +0.3: not met); what remains is per-unit overhead of re-appending frozen blocks every frame.

**Result, stage 6 (persistent slots and staff kit, 2026-12-07, checkpoint pending).** Details in
`docs/PERFORMANCE.md`, "Units, stage 6"; media in `docs/media/visual-baseline/units/stage6/`.

- Frozen squads, gun crews, staff groups and parked vehicles keep persistent instance slots
  (`units/slotRegion.ts`): written once, then only marked drawn. The kept region is compacted by
  swap-remove, so it never fragments. Uploads use one update range, and an unchanged frame
  uploads nothing. Every wake condition takes effect the same frame. Still one draw call per
  layer.
- Staff kit: the officer has no rifle (holster, binoculars, map in hand) and leans over the map
  table or points. The radio operator wears a headset. The runner has his rifle slung. VAT
  4.87 -> 5.93 MB.
- Cost, paused war, 3 runs, after the lead's paused-shake fix (`units.sync`, mean and spread):
  - overview +0.21 (+0.11 .. +0.26)
  - mid +0.38 (+0.33 .. +0.42)
  - close +0.31 (+0.28 .. +0.35)
  - Gate +0.1 / +0.3 / +0.3: close at the edge, mid and overview over.
- Live war at 8x (one run): mid +3.1 ms and close +1.8 ms `units.sync`. Moving soldiers are
  animated and written one by one each frame, and persistent slots do not help them. This is now
  the largest open cost of the authored units.

**Result, stage 7 (live-war CPU, 2026-12-07, checkpoint pending).** Details in
`docs/PERFORMANCE.md`, "Units, stage 7".

- Slot fixes:
  - `settle` reports a slot refilled after the last kept slot was freed, so there is no
    one-frame ghost.
  - `release` is O(1), with the same layout as stage 6.
  - Groups and vehicles are kept only on a repeated draw, so nothing is kept and released
    every frame.
- Per-soldier path: the clip choice is skipped while a soldier's inputs hold (identical clocks,
  tested). Squads with anyone walking skip the keep bookkeeping.
- Live war at 8x (`units.sync`, mean of 3):
  - overview +0.72, mid +2.02, close +1.07
  - gate +0.3 / +1.0 / +0.8: not met
  - mid was +3.1 at stage 6
- Paused war (mean of 3, clean):
  - overview +0.18, mid +0.26, close +0.20
  - gate +0.1 / +0.3 / +0.3: mid and close met, overview not

**Result, stage 8 (live-war attribution, warm-up, corpse field, 2026-12-07, checkpoint pending).**
Details in `docs/PERFORMANCE.md`, "Units, stage 8".

- Attribution, live 8x mid: authored squads 59 %, guns and vehicles 17 %, corpse / wreck fields
  10 %. At close the corpse field was 32 % (rebuilt every 6 frames past the cap).
- Unit programs and textures are warmed right after the assets attach (`units/warmUp.ts`:
  asynchronous compiles into the scene's render target, both fire-light variants, then one draw
  of zero-scale stand-ins).
  - Late unit program links in a live session went from 14 to 1.
  - Time to first frame is unchanged; the worst frame during the warm-up was 69 ms.
- The corpse field fades past the cap in place and drops sunk bodies in batches.
- Live war 8x (`units.sync`, mean of 3 clean runs):
  - overview +0.72, mid +2.05, close +1.05
  - gate +1.3 mid, +0.8 close: not met
  - GPU at mid +2.13
  - Getting under the gate needs a reduced update rate far away or per-squad impostors (not
    built).

### Phase 5. World dressing
- Buildings: modular kits with intact, damaged and ruined states driven by sim damage; rubble.
- Field works: planked trenches, sandbags, wire, hedgehogs, dugouts at close band.
- Vegetation: alpha-cut trees with seasonal variants, wind, shell-stripped trunks.
- Props: poles and wires, fences, carts, haystacks.
- Water: reflection of the sky and banks, ice in winter.
- Gate: town detail and props within budget at close band.

**Result, buildings stage 1 (vertical slice, 2026-12-06; awaiting the look checkpoint).** A
Blender-scripted building pipeline (`assets-src/buildings/`: modules built from code, one
procedural node material per surface baked to albedo x AO, tangent normal and a mask with the
render / paint tint weights and roughness; facade cards baked from the modules for the far
shells; 2.47 MB shipped) and the slice drawn from it in `src/render/buildings/`: a rendered
two-storey town house (render over brick with patches, plinth, string courses, recessed casement
windows with sills, heads and open or closed shutters, door with fanlight and steps, eaves with
fascia, soffit and gutter, clay or slate roof with moss, chimney with pots), a five- to
seven-storey apartment block (rusticated shop-front ground floor, arched entrance, architraves,
balconettes, cornice, dormers) and a brick workshop (pilastered bays, segmental-arched steel
windows, loading door, north-light sawtooth roof, tall chimney where the 4.x smoke rises). Each
building is assembled from 31 modules scaled to the footprint the sim uses (bays per face,
storeys per wall height, eaves at the 4.x height), with palette, shutter, balcony and damage
variety from a position seed; three levels (modules above 6 px/m capped at 160 buildings, a
detailed facade shell, a simple one); damaged (shell holes, blown windows, broken roof sections,
soot) and ruined (wall stubs, rubble, exposed floor, a fallen truss) states from a render-side
ledger of the explosions the sim already sends (collapse exact, by the sim's collapse
signature). Churches, towers and barns keep the 4.x drawing; `?buildings=old` keeps it for all.
Cost at 2560x1440, paused, same-session A/B: GPU overview -2.1 (fewer triangles: 53k against
304k), mid -0.06 / +0.46 with an outlier segment, close +0.33, town close -0.03; `renderer.frame`
overview -1.5, close -0.10, town close +0.34 (the 19 extra draw calls; the building code itself
0.01 ms on a still view). Cost and media: PERFORMANCE.md "Buildings, stage 1",
docs/media/visual-baseline/buildings/stage1/.

**Result, buildings stage 2 (full set, 2026-12-06; awaiting the look checkpoint).** Every town
kind is on the new art and the 4.x boxes are gone with `buildings=new`: towers (tall blocks with
windows on all faces, flat terrace or hipped crown), churches (nave bays, west tower, belfry with
louvres and clocks, octagonal spire), barns (boarded bays, cart door, half-hips), and blocks with
the 4.x share of flat roofs behind parapets (28 %). Roof forms come from the seed: gables, hips
(pyramids on narrow houses), mansards with dormers, flat with parapet, cross gables on wide
houses; copper on half the towers and churches. Ruins are planned from a smooth survival profile
(no periodic teeth): large surviving corners with quoins (a wider core up to 0.55 of the wall
height on tall blocks and towers; churches keep the tower stump and nave walls), full, mid and low
wall runs, a first-floor slab remnant, a flat, lumpy rubble field at true scale (tilted floor
slabs, wall chunks, charred beams, brick scatter; its volume follows the wall height that fell)
with a debris apron past the walls, 2-4 heaps spilling onto the street, and a burnt patch in the
ground scar map where a building collapses.
Damaged buildings show lit interiors (back wall, floor, beams) through shell holes and blown
windows, roof sections with exposed rafters, and soot heavier on the side of the last hit. The
three levels cross-fade with an ordered dither in a 10 % band around each threshold. Materials
fold in nine CC0 Poly Haven photo sets (plaster, brick, brick under plaster, factory brick, clay
and slate tiles, corrugated iron, debris, interior plaster; assets-src/buildings/SOURCES.md),
flattened and box-projected in the Blender bakes, plus eave dirt and tone noise in the shaders.
Medium and low quality reduce the building levels (medium: modules above 9 px/m, at most 70
buildings; low: no modules). Render patches on intact walls are fewer and larger (damaged walls lose far
more). 4.27 MB shipped. Cost at 2560x1440, paused, same-session A/B: GPU
within +0.23 ms and `renderer.frame` within +0.29 ms in every view (PERFORMANCE.md "Buildings,
stage 2"; measured before the ruin rework); media in docs/media/visual-baseline/buildings/stage2/. Not done: L-shaped plans (the
sim footprints are rectangles; cross gables break the silhouettes instead).

**Result, buildings stage 3 (2026-12-07; partly done).** Progressive battle damage from the
render-side ledger, no sim change: every HE burst on or beside a footprint and every small-arms
round whose path meets a wall leaves a mark (six slots per building, merged and recycled; chips
never push blasts out) that the shaders draw as soot, round shrapnel pocks, flaked plaster, a
breach with a brick rim, missing roof tiles over the rafters and blown windows; a collapse burns
the ground in the scar map. Baked render patches are gone from intact modules. Roofs follow
140 m districts (68 % of them take the district's red, brown or slate family) for the town-mid
read. Camera moves are incremental (cell culling, persistent instance slots, a level-0 budget per
frame): a pan costs about 0.5 ms mean, 1.4 ms worst, against 1.5 / 3.8 before. The paused camera
shake now decays on real time (`fx/shake.ts`). Not done: authored town props as instanced layers;
chimney smoke. On the 10-minute battle the marked village still reads mostly intact at
battle-town-close: its marks are few and small (95 marks on 22 buildings, most of them chips).
Cost and media: PERFORMANCE.md "Buildings, stage 3", docs/media/visual-baseline/buildings/stage3/.

**Result, buildings stage 4 (2026-12-07; partly done).** More sources feed the marks (rounds
crossing a footprint, rounds and shooters next to walls, deaths beside walls, dead vehicles) and
marks wear a building into its damaged look before the sim's step (render-side only); hit walls
leave debris in the ground scar map. The village of the 10-minute battle shows more soot and some
damaged houses but still does not read as fought over at a glance: only about 0.5 fx events a
frame reach the renderer, so most houses near the fighting collect few marks. Town garden and yard
trees now go to the vegetation's town-tree hook (4.x trees hidden while it draws them); chimney
pots of level-0 and level-1 buildings are listed for the smoke. A pan costs 0.43 ms mean, 0.7 ms
p95, 1.0 ms worst. Not done: authored town props as instanced layers. Cost and media:
PERFORMANCE.md "Buildings, stage 4", docs/media/visual-baseline/buildings/stage4/.

**Result, buildings stage 5 (2026-12-07; partly measured).** Authored town props: a 14-type
kit (picket and rail fences, low walls, gates, lamps, wells, carts, ricks, woodpiles, benches,
washing lines, market stalls, crates and barrels, signposts) placed from the 4.x prop functions
as records, drawn as instanced layers with fade and knocked over beside ruins and blasts; the 4.x
props and town trees hide while the authored ones draw (garden and yard trees go to the
vegetation). Tracers are read as squad volleys, so the fighting side of a village shows pocked,
sooted walls and broken windows after ten minutes. A shared geometry between two module layers
caused the bufferSubData warnings and wrong instance data; fixed. Cost and media: PERFORMANCE.md
"Buildings, stage 5", docs/media/visual-baseline/buildings/stage5/.

Damage ledger limits (documented, not solved): the ledger lives in the renderer and reads the
explosion events of each rendered frame. A fast-forward (`game.fastForward`: menu warm-up, labs,
perf scripts) steps the sim in the worker and drops its events, so damage and collapses in that
span are never seen: a building the sim collapsed during a fast-forward stands intact afterwards.
There is no match save today; when one comes, a loaded game would show every building intact
until hit again. Both want the sim's building ledger (`sim/buildings.ts`) in the snapshot, a sim
change left for later.

**Result, trains and fortifications stage 1 (2026-12-06; awaiting the look checkpoint).** Same
pipeline as the units (headless Blender 5.1 scripts in `assets-src/trains/` and
`assets-src/structures/`, GLB + WebP atlas + JSON, maps packed by `assets-src/structures/pack.py`;
6.3 MB shipped). Trains (`src/render/trains/`): one generic period goods consist, a 2-6-0 tender
engine (spoked drivers with counterweights, outside cylinders, slide bars, crosshead, main and
coupling rods quartered left and right, boiler with smokebox, chimney, dome, sand box, cab), its
tender with coal, a braced covered van and a flat wagon whose tarpaulined load shows while troops
ride; 8.9k triangles a train at level 0, three levels per car chosen per car from the camera;
cars strung along the rail line under the head so they bend through curves; wheels, rods and
crossheads posed in the vertex shader from the distance run (`kinematics.ts`, tested against the
shader's formulas); smoke from the chimney through the existing effect; burnt wrecks (engine on
its side with the tender, van burnt to its frame, flat slewed) on `RailField.noteTrainDeath`,
which nothing calls yet: the sim never destroys a train. Track: ballast bed strip with sloped
shoulders and a procedural ballast / sleeper / rail shader everywhere, modelled I-profile rails
from 1.6 px/m and sleepers at 0.72 m pitch from 3.6 px/m. Structures (`src/render/fortArt/`):
board-marked concrete pillbox (embrasures, roof slab, blast wall, sandbag apron, earth bank),
earth-covered bunker (casemate front with wing walls, mound with turf and logs, revetted
entrance trench), brick factory with sawtooth roof and chimney, rendered recruiting office with
tile roof and portico, timber depot with yard; each with a construction site (formwork, rebar,
props or scaffolds), the build stages drawn by clipping the finished model at a rising height,
soot and spalling by damage step, and an authored ruin. `?trains=old` / `?forts=old` keep the
4.x art; strongpoints, fortresses, AT emplacements, minefields and economic zones keep it too.
Cost at 2560x1440, paused, same-session A/B: trains and track GPU overview -0.25, rail close
+0.06, `renderer.frame` -0.03 / +0.09; structures GPU overview +0.30 (one outlier segment; -0.01
without it), fort close -0.14, `renderer.frame` +0.03 / +0.14. Details: PERFORMANCE.md "Trains
and fortifications, stage 1"; media in docs/media/visual-baseline/structures/stage1/.

**Result, water stage 1 (2026-12-06; awaiting the look checkpoint).** `src/render/water/`: the
river sheet keeps its one mesh and draw call but is lit by the scene's own lights (hemisphere sky
reflection with Fresnel, a GGX sun glint in the sun's shadow, so both follow the light preset and
the hour), coloured and made transparent by depth (premultiplied: the bed shows through the
shallows), rippled by a 256² slope texture made at load and advected along the river's
centreline in two cross-faded phases (downstream by the river's fall, faster mid-channel and over
fords), with darker bank reflections near the shore and foam along the waterline, over fords and
in trails behind piers. The ground gets a shore term (a small listed hunk in
`ground/groundMaterial.ts`): a contour-following band of pebbles and sandy mud from the per-vertex
nearest water level that also replaces the plan's 1.4 m mud / gravel chequer on bank cells, a wet
glossy line, and the bed tinted under the water. Bridges are authored in Blender
(`assets-src/water/`, 13 modules, one 2048x1664 baked atlas, 1.3 MB shipped): stone segmental
arches with cutwaters, a steel Pratt through truss, a timber trestle for short local roads and a
deck plate girder with stone piers under the rail crossings, chosen per crossing and instanced
for the whole map. Small-arms misses into a river splash instead of throwing dirt; shells use the
existing water burst, now only over open water. Winter: an opaque ice sheet with cracks and
snow toward the banks (`?season=winter`, water only). No damage states: the sim has no bridge
state. `?water=old` keeps the 4.x water. Cost at 2560x1440, paused, same-session A/B: GPU overview
+0.02, river-mid +0.18, river-close +0.34; `renderer.frame` +0.03 / +0.08 / -0.09. Details:
PERFORMANCE.md "Water, stage 1"; media in docs/media/visual-baseline/water/stage1/.

**Result, water stage 2 (2026-12-06; awaiting the look checkpoint).** Banks: a per-vertex shore
field (sub-cell waterline distance, band width from the bank slope) replaces the plan's bank
chequer: pebbles at the water, muddy sand above, a soft undercut lip, at most 5 m from the water
and nothing in the fields; reeds and bank stones instanced along the shores (3 px/m and closer).
Bridges rebaked with the CC0 stone, cobble and concrete sets as bake detail: warm coursed rubble
with dressed voussoirs and keystones, cambered cobbled decks with kerbs, coped wing walls, pointed
cutwaters with stepped caps and pilasters, parapet piers; darker riveted steel; wheel strakes on
the timber decks; road approaches ramped onto the decks. Damage from the sim's per-crossing
record (`bridgeSites.ts` / `bridgeDamage.ts`): light scarring from `wear`, damaged spans (shell
holes, broken parapets, soot, a buckled truss diagonal, a torn girder), destroyed spans dropped
into the river with debris and foam, a timber repair span growing with `repair` (or whole while
destroyed bridges do not block movement). Water: refraction and per-colour absorption of the bed,
soft edges from the real water thickness and screen-space reflections of banks, trees and
bridges, from one blit of the opaque scene (high and medium tiers, 1.6 px/m and closer). Rail
bridges are built from railField's crossing list and carry its bed width; its side girders are
turned off. The quality tier reaches the water at run time. Details: PERFORMANCE.md "Water,
stage 2"; media in docs/media/visual-baseline/water/stage2/.

**Result, water stage 3 (2026-12-07; awaiting the look checkpoint).** Rail bridges rebaked as
through plate girders (girders beside the track, floor beams, knee braces), with damaged (holed
web, buckled flange), destroyed and repair states; the deck sits under railField's sleepers.
railField's crossing state is driven from the bridge-state poll (`railCrossingState.ts`): broken
track only over the fallen span (both intact spans keep theirs), relaid across the gap with the
timber span during repair. Gentle banks get a wider sand and pebble strand that varies along
the river, and bends get point bars just below the water. Cost at 2560x1440, paused, two
same-session A/B x6 runs: overview GPU -0.03 (-0.09..+0.03), river-mid -0.08, river-close +0.06;
`renderer.frame` -0.13 / +0.17 / +0.22. Details: PERFORMANCE.md "Water, stage 3"; media in
docs/media/visual-baseline/water/stage3/.

**Result, water stage 4 (2026-12-07; awaiting the look checkpoint).** Bridges at close zoom: a
destroyed rail span is now the same girder span collapsed (still on its pier bearings, buckled,
twisted, its torn end in the river, sleepers and rails hanging), with steel debris; road wrecks
leave debris of their own kind (arch stones and sett-topped deck slabs, concrete slabs with
rebar, timber). Rail girders carry riveted flange angles, cover plates, angle stiffeners, a
walkway and handrail, rust runs and scorch; piers and abutments are coursed ashlar with quoins,
seat copings, bed stones and bearings, wing walls step down to terminal piers; truss abutments
are board-marked concrete with drain stains. During a repair an engineers' timber yard stands
behind the near abutment. River-close GPU +0.08 ms (median -0.17, p95 +0.22); payload +0.77 MB.
Details: PERFORMANCE.md "Water, stage 4"; media in docs/media/visual-baseline/water/stage4/.

**Result, vegetation stage 1 (2026-12-06; awaiting the look checkpoint).** A Blender-scripted
vegetation pipeline (`assets-src/vegetation/`: numpy-painted leaf clusters, needle sprays, fern
fronds, a dense-leaf mass and eight bark strips in one 2048 atlas with alpha, tangent normal and a
per-leaf variation channel; branch skeletons as tapered tubes, crowns as an opaque lumpy hull drawn
first plus alpha-cut leaf cards with crown-spherized normals; 1.55 MB shipped) and its runtime in
`src/render/vegetation/`: oak, beech, birch, spruce, fir, pine, fruit tree, two hedge bushes and a
fern; three levels (mesh, low mesh, and an impostor rendered from the mesh at load in 8 azimuths,
alive and burnt, one draw call for every tree on the map); levels per 50 m cell from the
perspective ppm at the cell's nearest point, rebuilt only on a camera move. Forests keep every sim
tree and the 4.x infill, now in stands (conifers on high ground, birch at the edges); bushes on both
sides of the forest line and under the canopy, ferns on the floor, orchards beside villages, the
ground cover's hedge points drawn as hedgerows (half the bushes below the close band, as before).
Wind in the vertex shader (gusts travelling across the map, limb sway, leaf flutter); shells strip
and burn trees near an impact and blow those at its centre down to a ragged stump, bushes and ferns
are blown away (render-side ledger of the explosion events; no sim change). Trees cast their shadow
through the impostor quad. `?season=autumn|winter|spring` recolours or strips the foliage (snow on
evergreens in winter; the ground has no snow yet). The forest-floor ground layer is tinted to leaf
litter (`ground/groundLayers.ts`, the only ground change). `?veg=old` keeps the 4.x vegetation.
Cost at 2560x1440, paused, same-session A/B (x6): GPU overview -0.08, mid -0.40, close -0.32;
`renderer.frame` -1.58 / -1.28 / -0.90 (-204 / -77 / -47 draw calls): gates met. The forest worst
case misses the GPU gate: forest-mid +1.93, forest-close +3.81 ms (`renderer.frame` -1.68 / -0.87).
Details: PERFORMANCE.md "Vegetation, stage 1"; media in docs/media/visual-baseline/vegetation/stage1/.

**Result, trains and fortifications stage 2 (2026-12-06; in progress).** Trains and track at the
vehicles' 1.75x (render only; gauge 2.52 m, ballast top 2.9 m half width inside the 3 m rail
deck), a three-car consist (engine, tender, and the loaded flat wagon while troops ride or else
the van; 48 m), cars following the line that meets theirs at a junction and sliding onto the
rails at a terminus; rails and sleepers out of the shadow pass. Every fort and economy kind drawn
from an asset: + strongpoint, fortress, AT emplacement, minefield (stretched to the rules' size),
economic zones 1-3, the squad's field cover and the MG nest (moved from the renderer's 4.x fort
models), and an authored faction pennant. Structures culled per instance against the view. API
for the rail bridge art: `TRACK_SPEC`, `railField.railCrossings()`, `railField.setGirdersVisible`.
Cost and media: PERFORMANCE.md "Trains and fortifications, stage 2".

**Result, vegetation stage 2 (2026-12-07; look checkpoint pending, forest GPU gate missed).** Forests
made readable: brighter foliage with per-plant value and warm / cool hue, sky and scattered-sun glow
in the crowns, photo bark (CC0), the impostor shadow quad moved behind its crown (crowns were shaded by
their own quad), sun gaps in the stand shadow. Crowns are clumps of opaque sub-crowns with a few fringe
cards (level 1 without the normal-map frame); level changes switch each plant at its own point in a
±12 % band (no pop, no stipple); interior trees go coarse sooner; cells are drawn front to back. A
canopy reveal thins foliage above head height over infantry so squads in a wood stay visible. Forest
floor: `forest_floor` ground layer (CC0), denser ferns, fallen logs and stumps; medium / low tiers drop
the floor detail and level 0. Hedge points come from the ground cover (no second plan scan). Cost
(paused A/B, 2560x1440): overview / mid / close within about ±1 ms of the 4.x vegetation, with
`renderer.frame` 0.5-1.3 ms lower in every view; forest-mid +1.4 to +2.7 ms and forest-close +3.5 to
+4.3 ms GPU against gates of +0.5 / +0.8 (missed): ~2,500 low-mesh trees in view and the impostor
shadow layer. Details: PERFORMANCE.md "Vegetation, stage 2"; media in
docs/media/visual-baseline/vegetation/stage2/.

**Result, vegetation stages 3 and 4 (2026-12-07; accepted).** Level-1 trees are 2-3 opaque
sub-crowns with no alpha cards (conifers: stacked blue-green needle masses); interior trees use
impostors from the close band down; only trees in the near part of the shadow box cast. The canopy
reveal now removes whole crowns (no stipple) in 6 m discs over every unit, vehicles and guns
included, and 6 m toward the camera, and revealed trees cast no shadow, so a squad in a wood stands
in a sunlit clearing and can be counted at mid and close zoom. The forest floor is lighter
(`#7d6a4b`) so trunks, logs and ferns read inside stands. Stage 4 replaced the 4.x scatter
icosahedra with authored field stones (boulders, standing stones, fractured blocks in groups of
2-4, none in or beside water). Cost (paused A/B, 2560x1440, shipped assets): mid / close +0.2 GPU,
forest-mid +0.76 mean / +0.63 median, forest-close +1.26 / +0.99, with `renderer.frame` lower in
every view; the forest gates (+0.5 / +0.8) were relaxed by the Lead for the high tier. Details:
PERFORMANCE.md "Vegetation, stage 3" and "stage 4"; media in docs/media/visual-baseline/vegetation/stage3/
and stage4/.

**Result, vegetation stages 5 and 6 (2026-12-07).** Stage 5: a town-tree hook for the buildings
(`setTownTrees` / `clearTownTreesNear` / `townTreesActive`) and a tighter stone level band. Stage 6:
winter dress (bare twig crowns drawn see-through, snow on boughs, crowns and stone caps, drifts at
trunk bases, dead bracken) and calmer summer crowns (light tops, shaded undersides, less leaf
speckle at mid zoom, impostors baked through the same colour path), plus a poplar for hedgerows and
streets. The ground itself carries no snow yet (ground owner). Cost within noise of stage 5.

**Result, winter ground (2026-12-07).** `?season=winter` (the vegetation's own season query,
`groundSeason()` in `ground/groundSnow.ts`; no second flag) now covers the ground: a snow pass
compiled into the ground shader only in winter (`ground/groundSnowShader.ts`; the summer program
text is unchanged byte for byte, so summer costs nothing). The undisturbed cover is baked once at
load into a 2.5 m map-space texture that holds the CPU accessor itself (`ground/groundSnowMap.ts`),
so shader and accessor agree by construction: deep on open meadow, about half under forest canopy,
trampled in towns, wind-scoured on steep and windward slopes, drifted in hollows and on lee faces,
roads packed thin with a ploughed berm beside them, field parcels by crop (green crop deep,
stubble and plough thinner, varied per field), drifts a metre or two off hedgerows and thin snow
under them, bare at the waterline. Per pixel only: packed grey-brown road snow with darker wheel
ruts, furrows and stubble rows through the snow close in, a pale lip on river banks, thin snow
breaking into feathered patches with a wet rim over dead straw and litter, soft swells and tone
over ~50 m, grain close in, sun side warm and shade cool, and craters, churn, wear and soot from
the scar map cutting through to the earth with a rim of trodden slush. A first per-pixel version
cost +1 to +3 ms (register pressure from a long fragment); the bake replaced it. One summer change,
in woods only: the rock share (`groundBlend.ts` `rockWeight`) now starts at 38 instead of 14 degrees
under full canopy, so 25-44 degree slopes inside forests stay forest floor instead of grey scree
patches. Snow albedo is kept at or below about 0.85. Ground cover: straw tufts, most crater
clods under the snow, bare dark placeholder hedges. Shared accessor for other art owners:
`groundSnowAt(field, x, z)` / `TerrainView.snowAt(x, z)` (0..1, 0 in summer; the shader's mean cover
of the undisturbed ground). Media: `docs/media/visual-baseline/ground/winter/`; cost: PERFORMANCE.md
"Winter ground".

**Result, winter ground round 2 (2026-12-08).** The thaw is now caused, not printed: cover of ~0.85
and more never breaks (open ground is unbroken snow), and thinner cover breaks in the shape of its
cause: soft canopy patches of two sizes under forest, sparse fall-line streaks on the steepest
windward faces (rock keeps its grey), irregular furrow-top lines along field rows close in, fine
ragged patches elsewhere; edges soft over 1-3 m, a wet rim only close in. Towns are baked into the
snow map (now RG: cover and packed share, `groundPackedAt`): streets trodden to grey-white packed
snow with wheel lines and slush at junctions, yards snowed, ground around buildings trampled. War:
crater bowls bare with a dark damp centre and a lighter thrown rim, trails bare, thrown soil and soot
mixed linearly over the snow (the hard spikes of round 1 were the coarse scar texels under a hard
threshold). The per-pixel swell normal is gone (wind form is tone only); the `?ground=off` 4.x path
takes the same forest rock rule (`terrainColor.ts`). Media: `docs/media/visual-baseline/ground/winter2/`
(`pair-winter-*.jpg`: round 1 left, round 2 right).

### Phase 6. Polish and release
- Quality tiers remapped to all new features; the auto governor learns to step back up.
- Battle camera retuned for the new depth of field and hard cuts between scales.
- Full performance round, new README figures, new trailer.

Dependencies: 0 before everything. 1, 2 and 3 can overlap after the depth texture from 1
exists. 4 is independent of 2 and 3 and can start once the pipeline skeleton is in. 5 needs 4.

## 6. Asset production

- **Blender** drives modelling, flipbook baking and export, scripted so every asset is
  reproducible. The Blender connector is installed for Blender 4.5 but was not reachable when
  this was written; Blender must be open with the add-on's server connected.
- **Textures**: CC0 libraries (for example Poly Haven) for ground and material sets.
- **Models**: authored in-house by script for a consistent style. Text-to-3D generation is
  possible through the connector but may cost credits and gives uneven topology; use only for
  props if at all.
- Licence rule: CC0 or self-made only, recorded per asset in `assets-src/LICENSES.md`.
- Naming stays historical, as in the rest of the project.

## 7. Decisions

Decided by the owner on 2026-12-05: camera, art direction and engine as recommended below;
summer is the default season; text-to-3D generators are approved; the reference hardware is
the owner's development machine.

Reference machine: AMD Ryzen 7 3800X (8 cores / 16 threads), NVIDIA GeForce RTX 2070 SUPER
(8 GB), 32 GB RAM, 3840x2160 at 60 Hz. Tier targets derived from it:

| Tier | Target |
|---|---|
| High | 60 fps at 2560x1440 on the reference machine with every feature on; 3840x2160 through a render-scale setting |
| Medium | 60 fps at 1920x1080 on roughly half that GPU: no ambient occlusion, half-resolution effects, 2048 shadows |
| Low | Runs on integrated graphics at 30 fps: today's feature level plus the scar map |

| Decision | Recommendation | Why |
|---|---|---|
| Camera projection | Narrow-angle perspective (about 20-25 degrees) at close and mid zoom, keep orthographic at overview | Parallax and depth of field read far better; cost is that pixels-per-metre level of detail and picking need rework. Spike in Phase 0 |
| Art direction | Keep the "matte miniature diorama" of `VISUAL_UX.md`, raise realism of light, ground and smoke | The reference itself is a tilt-shift diorama look; no conflict |
| Engine | Stay on WebGL and Three.js; upgrade Three in Phase 1; no WebGPU port now | All custom shaders are GLSL injected into built-in materials; a port buys nothing visible |
| Default season | Summer default, winter and mud as options | Winter flatters the scar system most; summer matches existing maps |
| Paid generators | Approved; use for props first, hero units stay scripted | Cost and consistency |
| Hardware | Reference machine above | Sets the tiers |

## 8. Working method

Model tiering as usual: the lead owns the frame budget, shader and data-format design, and
reads every critical diff; Opus writes all renderer code; Sonnet drafts asset scripts and
documentation from complete specs; Haiku does lookups and measurement tabulation. Every phase
ends with a measured table in `docs/PERFORMANCE.md` and golden-shot comparisons.
