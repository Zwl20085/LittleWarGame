> Licences and origins of every third-party asset are recorded in `assets-src/LICENSES.md` (the single record); this file is kept for the build notes.

# Ground texture sources

Photographic layers of the 5.0 ground, all from Poly Haven, licence **CC0** (public domain).
Downloaded at 1K (JPG: diffuse, OpenGL normal, displacement, roughness) from
`https://dl.polyhaven.org/file/ph-assets/Textures/jpg/1k/<slug>/<file>`; asset pages at
`https://polyhaven.com/a/<slug>`. Baked into `public/assets/ground/photo/` by
`scripts/ground_photo_bake.py` with the layer map `photo_layers.json` (diffuse, normal and
displacement are used; roughness maps are kept but not shipped). grass, road, mud and churn are
drawn at about 1.5x their real size (`tile` in `photo_layers.json`) to cut visible repetition.

| Layer | Slug | Asset page | Resolution | Real size | Licence |
|---|---|---|---|---|---|
| grass | leafy_grass | https://polyhaven.com/a/leafy_grass | 1K | 2.0 m | CC0 |
| road | stony_dirt_path | https://polyhaven.com/a/stony_dirt_path | 1K | 2.17 m | CC0 |
| forest | forest_floor (was forest_leaves_02; see `photo_layers.json`) | https://polyhaven.com/a/forest_floor | 1K | 3.0 m | CC0 |
| gravel | gravel_ground_01 | https://polyhaven.com/a/gravel_ground_01 | 1K | 3.0 m | CC0 |
| mud | brown_mud_03 | https://polyhaven.com/a/brown_mud_03 | 1K | 1.3 m | CC0 |
| rock | rock_face_03 | https://polyhaven.com/a/rock_face_03 | 1K | 2.7 m | CC0 |
| churn (torn earth, crater interior) | brown_mud_dry | https://polyhaven.com/a/brown_mud_dry | 1K | 1.3 m | CC0 |
| stubble | procedural (`make_ground_textures.py`) | - | 1K | 6 m | self-made |
| plough | procedural (`make_ground_textures.py`) | - | 1K | 8 m | self-made |

Downloaded but not shipped (kept as alternatives, also CC0 from Poly Haven): dirt_floor, grass_path_2,
sparse_grass, forrest_ground_01, ganges_river_pebbles, farm_soil, burned_ground_01.
