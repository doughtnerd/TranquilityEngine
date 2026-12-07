# Tech demo: asset licences

Every file of the sample except its code (`scripts/`, `tools/`) and settings (`project.json`, `sample.json`) is listed
here with where it came from (plan §4, §5.1). `src/engine/tests/techdemoSample.test.ts` fails when one is missing.

## Made for this sample (CC0 1.0, Myco Engine contributors)

| File | Made by | Notes |
|---|---|---|
| `scenes/main.scene.json` | `tools/scene.mjs`, then by hand | the outdoor base (stations 1 and 10) |
| `scenes/main.water/sea.waterdepth` | `tools/terrain.mjs` | the sea's shore map, from the bay's height function |
| `terrain/bay.terrain.json` | `tools/terrain.mjs` | terrain asset: size, height range, splat layers |
| `terrain/bay.heightmap.png` | `tools/terrain.mjs` | 513² 16-bit heights (seeded noise, no source data) |
| `terrain/bay.splat.png` | `tools/terrain.mjs` | splat weights from height, slope and noise |
| `skies/golden-hour.sky.json` | by hand | procedural sky settings |
| `prefabs/nature/coastal_cliff_01.prefab.json` | `tools/scene.mjs` | references a Poly Haven model below |
| `prefabs/nature/coastal_cliff_02.prefab.json` | `tools/scene.mjs` | references a Poly Haven model below |
| `prefabs/nature/coast_rocks_01.prefab.json` | `tools/scene.mjs` | references a Poly Haven model below |
| `prefabs/nature/coast_rocks_02.prefab.json` | `tools/scene.mjs` | references a Poly Haven model below |
| `prefabs/nature/coast_land_rocks_02.prefab.json` | `tools/scene.mjs` | references a Poly Haven model below |
| `prefabs/nature/sand_rocks_small_01.prefab.json` | `tools/scene.mjs` | references a Poly Haven model below |
| `prefabs/nature/island_tree_01.prefab.json` | `tools/scene.mjs` | references a Poly Haven model below |

## Third-party art (written by `tools/prepare-assets.mjs`; don't edit by hand)

Models are decimated, compressed (meshopt) and re-encoded (WebP textures) from the sources named; the licence of
every source is CC0 1.0 (public domain dedication), so no attribution is required. Credited anyway.

<!-- prepare-assets:begin -->
| File | Source | Author | Licence | Notes |
|---|---|---|---|---|
| `models/coastal_cliff_01.glb` | [Coastal Cliff 01](https://polyhaven.com/a/coastal_cliff_01) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | LOD0 119999 triangles (from 461824), textures WebP ≤ 1024px |
| `models/coastal_cliff_01.glb.meta.json` | [Coastal Cliff 01](https://polyhaven.com/a/coastal_cliff_01) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | import settings |
| `models/coastal_cliff_02.glb` | [Coastal Cliff 02](https://polyhaven.com/a/coastal_cliff_02) (Poly Haven) | Rob Tuytel | CC0 1.0 | LOD0 120000 triangles (from 943284), textures WebP ≤ 1024px |
| `models/coastal_cliff_02.glb.meta.json` | [Coastal Cliff 02](https://polyhaven.com/a/coastal_cliff_02) (Poly Haven) | Rob Tuytel | CC0 1.0 | import settings |
| `models/coast_rocks_01.glb` | [Coast Rocks 01](https://polyhaven.com/a/coast_rocks_01) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | LOD0 89999 triangles (from 679936), textures WebP ≤ 1024px |
| `models/coast_rocks_01.glb.meta.json` | [Coast Rocks 01](https://polyhaven.com/a/coast_rocks_01) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | import settings |
| `models/coast_rocks_02.glb` | [Coast Rocks 02](https://polyhaven.com/a/coast_rocks_02) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | LOD0 59999 triangles (from 1260423), textures WebP ≤ 1024px |
| `models/coast_rocks_02.glb.meta.json` | [Coast Rocks 02](https://polyhaven.com/a/coast_rocks_02) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | import settings |
| `models/coast_land_rocks_02.glb` | [Coast Land Rocks 02](https://polyhaven.com/a/coast_land_rocks_02) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | LOD0 49999 triangles (from 1291146), textures WebP ≤ 1024px |
| `models/coast_land_rocks_02.glb.meta.json` | [Coast Land Rocks 02](https://polyhaven.com/a/coast_land_rocks_02) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | import settings |
| `models/sand_rocks_small_01.glb` | [Sand Rocks Small 01](https://polyhaven.com/a/sand_rocks_small_01) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | LOD0 16000 triangles (from 739469), textures WebP ≤ 512px |
| `models/sand_rocks_small_01.glb.meta.json` | [Sand Rocks Small 01](https://polyhaven.com/a/sand_rocks_small_01) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | import settings |
| `models/island_tree_01.glb` | [Island Tree 01](https://polyhaven.com/a/island_tree_01) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | LOD0 86930 triangles (from 1599403), textures WebP ≤ 1024px |
| `models/island_tree_01.glb.meta.json` | [Island Tree 01](https://polyhaven.com/a/island_tree_01) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | import settings |
| `models/dutch_ship_medium.glb` | [Dutch Ship Medium](https://polyhaven.com/a/dutch_ship_medium) (Poly Haven) | James Ray Cock, Rico Cilliers, Nicolò Zubbini | CC0 1.0 | LOD0 59997 triangles (from 69162), textures WebP ≤ 1024px |
| `models/dutch_ship_medium.glb.meta.json` | [Dutch Ship Medium](https://polyhaven.com/a/dutch_ship_medium) (Poly Haven) | James Ray Cock, Rico Cilliers, Nicolò Zubbini | CC0 1.0 | import settings |
| `models/ship_pinnace.glb` | [Ship Pinnace](https://polyhaven.com/a/ship_pinnace) (Poly Haven) | James Ray Cock, Rico Cilliers, Nicolò Zubbini, Yann Kervran | CC0 1.0 | LOD0 69993 triangles (from 168317), textures WebP ≤ 512px |
| `models/ship_pinnace.glb.meta.json` | [Ship Pinnace](https://polyhaven.com/a/ship_pinnace) (Poly Haven) | James Ray Cock, Rico Cilliers, Nicolò Zubbini, Yann Kervran | CC0 1.0 | import settings |
| `models/modular_wooden_pier.glb` | [Modular Wooden Pier](https://polyhaven.com/a/modular_wooden_pier) (Poly Haven) | Rico Cilliers | CC0 1.0 | LOD0 49986 triangles (from 84780), textures WebP ≤ 1024px |
| `models/modular_wooden_pier.glb.meta.json` | [Modular Wooden Pier](https://polyhaven.com/a/modular_wooden_pier) (Poly Haven) | Rico Cilliers | CC0 1.0 | import settings |
| `models/Barrel_01.glb` | [Barrel_01](https://polyhaven.com/a/Barrel_01) (Poly Haven) | Jorge Camacho | CC0 1.0 | LOD0 2682 triangles (from 2682), textures WebP ≤ 512px |
| `models/Barrel_01.glb.meta.json` | [Barrel_01](https://polyhaven.com/a/Barrel_01) (Poly Haven) | Jorge Camacho | CC0 1.0 | import settings |
| `models/wooden_barrels_01.glb` | [Wooden Barrels 01](https://polyhaven.com/a/wooden_barrels_01) (Poly Haven) | James Ray Cock | CC0 1.0 | LOD0 12095 triangles (from 33142), textures WebP ≤ 512px |
| `models/wooden_barrels_01.glb.meta.json` | [Wooden Barrels 01](https://polyhaven.com/a/wooden_barrels_01) (Poly Haven) | James Ray Cock | CC0 1.0 | import settings |
| `models/wooden_crate_01.glb` | [Wooden Crate 01](https://polyhaven.com/a/wooden_crate_01) (Poly Haven) | James Ray Cock | CC0 1.0 | LOD0 6576 triangles (from 6576), textures WebP ≤ 512px |
| `models/wooden_crate_01.glb.meta.json` | [Wooden Crate 01](https://polyhaven.com/a/wooden_crate_01) (Poly Haven) | James Ray Cock | CC0 1.0 | import settings |
| `models/Lantern_01.glb` | [Lantern 01](https://polyhaven.com/a/Lantern_01) (Poly Haven) | Rajil Jose Macatangay | CC0 1.0 | LOD0 7999 triangles (from 33902), textures WebP ≤ 512px |
| `models/Lantern_01.glb.meta.json` | [Lantern 01](https://polyhaven.com/a/Lantern_01) (Poly Haven) | Rajil Jose Macatangay | CC0 1.0 | import settings |
| `models/street_lamp_01.glb` | [Street Lamp 01](https://polyhaven.com/a/street_lamp_01) (Poly Haven) | Josh Dean | CC0 1.0 | LOD0 11995 triangles (from 30610), textures WebP ≤ 512px |
| `models/street_lamp_01.glb.meta.json` | [Street Lamp 01](https://polyhaven.com/a/street_lamp_01) (Poly Haven) | Josh Dean | CC0 1.0 | import settings |
| `models/ocean_buoy.glb` | [Ocean Buoy](https://polyhaven.com/a/ocean_buoy) (Poly Haven) | Mateusz Sadek | CC0 1.0 | LOD0 7999 triangles (from 12240), textures WebP ≤ 512px |
| `models/ocean_buoy.glb.meta.json` | [Ocean Buoy](https://polyhaven.com/a/ocean_buoy) (Poly Haven) | Mateusz Sadek | CC0 1.0 | import settings |
| `models/lateral_sea_marker.glb` | [Lateral Sea Marker](https://polyhaven.com/a/lateral_sea_marker) (Poly Haven) | James Ray Cock, Kuutti Siitonen | CC0 1.0 | LOD0 8000 triangles (from 13014), textures WebP ≤ 512px |
| `models/lateral_sea_marker.glb.meta.json` | [Lateral Sea Marker](https://polyhaven.com/a/lateral_sea_marker) (Poly Haven) | James Ray Cock, Kuutti Siitonen | CC0 1.0 | import settings |
| `models/lifebuoy.glb` | [Lifebuoy](https://polyhaven.com/a/lifebuoy) (Poly Haven) | Hank Kaamura | CC0 1.0 | LOD0 5999 triangles (from 10728), textures WebP ≤ 512px |
| `models/lifebuoy.glb.meta.json` | [Lifebuoy](https://polyhaven.com/a/lifebuoy) (Poly Haven) | Hank Kaamura | CC0 1.0 | import settings |
| `models/fishermans_hat.glb` | [Fishermans Hat](https://polyhaven.com/a/fishermans_hat) (Poly Haven) | PierreB3D | CC0 1.0 | LOD0 6000 triangles (from 10304), textures WebP ≤ 512px |
| `models/fishermans_hat.glb.meta.json` | [Fishermans Hat](https://polyhaven.com/a/fishermans_hat) (Poly Haven) | PierreB3D | CC0 1.0 | import settings |
| `models/wicker_basket_01.glb` | [Wicker Basket 01](https://polyhaven.com/a/wicker_basket_01) (Poly Haven) | Kuutti Siitonen | CC0 1.0 | LOD0 7994 triangles (from 22276), textures WebP ≤ 512px |
| `models/wicker_basket_01.glb.meta.json` | [Wicker Basket 01](https://polyhaven.com/a/wicker_basket_01) (Poly Haven) | Kuutti Siitonen | CC0 1.0 | import settings |
| `models/food_apple_01.glb` | [Food Apple 01](https://polyhaven.com/a/food_apple_01) (Poly Haven) | Oliver Harries | CC0 1.0 | LOD0 3000 triangles (from 7012), textures WebP ≤ 512px |
| `models/food_apple_01.glb.meta.json` | [Food Apple 01](https://polyhaven.com/a/food_apple_01) (Poly Haven) | Oliver Harries | CC0 1.0 | import settings |
| `models/lemon.glb` | [Lemon](https://polyhaven.com/a/lemon) (Poly Haven) | Kuutti Siitonen | CC0 1.0 | LOD0 2000 triangles (from 4012), textures WebP ≤ 512px |
| `models/lemon.glb.meta.json` | [Lemon](https://polyhaven.com/a/lemon) (Poly Haven) | Kuutti Siitonen | CC0 1.0 | import settings |
| `models/marble_bust_01.glb` | [Marble Bust 01](https://polyhaven.com/a/marble_bust_01) (Poly Haven) | Rico Cilliers | CC0 1.0 | LOD0 17456 triangles (from 17456), textures WebP ≤ 1024px |
| `models/marble_bust_01.glb.meta.json` | [Marble Bust 01](https://polyhaven.com/a/marble_bust_01) (Poly Haven) | Rico Cilliers | CC0 1.0 | import settings |
| `textures/terrain/Ground054_color.jpg` | [Ground054](https://ambientcg.com/view?id=Ground054) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | terrain layer (sand), 1k JPG |
| `textures/terrain/Ground054_normal.jpg` | [Ground054](https://ambientcg.com/view?id=Ground054) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | terrain layer (sand), 1k JPG |
| `textures/terrain/Ground054_height.jpg` | [Ground054](https://ambientcg.com/view?id=Ground054) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | terrain layer (sand), 1k JPG |
| `textures/terrain/Grass004_color.jpg` | [Grass004](https://ambientcg.com/view?id=Grass004) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | terrain layer (grass), 1k JPG |
| `textures/terrain/Grass004_normal.jpg` | [Grass004](https://ambientcg.com/view?id=Grass004) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | terrain layer (grass), 1k JPG |
| `textures/terrain/Grass004_height.jpg` | [Grass004](https://ambientcg.com/view?id=Grass004) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | terrain layer (grass), 1k JPG |
| `textures/terrain/Rock064_color.jpg` | [Rock064](https://ambientcg.com/view?id=Rock064) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | terrain layer (cliff rock), 1k JPG |
| `textures/terrain/Rock064_normal.jpg` | [Rock064](https://ambientcg.com/view?id=Rock064) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | terrain layer (cliff rock), 1k JPG |
| `textures/terrain/Rock064_height.jpg` | [Rock064](https://ambientcg.com/view?id=Rock064) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | terrain layer (cliff rock), 1k JPG |
| `textures/terrain/Ground037_color.jpg` | [Ground037](https://ambientcg.com/view?id=Ground037) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | terrain layer (mossy ground), 1k JPG |
| `textures/terrain/Ground037_normal.jpg` | [Ground037](https://ambientcg.com/view?id=Ground037) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | terrain layer (mossy ground), 1k JPG |
| `textures/terrain/Ground037_height.jpg` | [Ground037](https://ambientcg.com/view?id=Ground037) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | terrain layer (mossy ground), 1k JPG |
<!-- prepare-assets:end -->
