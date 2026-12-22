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

<!-- village:begin -->
### Village and harbour (M2, M3; written by `tools/village.mjs`)

| File | Made by | Notes |
|---|---|---|
| `effects/bowspray.particles.json` | `tools/village.mjs` | copied from samples/pirates (King of Pirates' bow spray) |
| `graphs/villager.animgraph.json` | `tools/village.mjs` | the ragdoll villager's graph: reference pose, physical pose blend, get-up states |
| `input/techdemo.actions.json` | `tools/village.mjs` | the tech demo's action set (ADR 0433) |
| `input/yard.input.json` | `tools/village.mjs` | the cargo yard's input context (ADR 0336): F throws a crate, G swings the crane |
| `materials/awning_blue.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/awning_ochre.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/awning_red.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/bunting_line.material.json` | `tools/village.mjs` | material |
| `materials/chimney_brick.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/crane_wood.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/curio_riser.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/fender.material.json` | `tools/village.mjs` | material |
| `materials/gallery_brushed.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/gallery_carpaint.material.json` | `tools/village.mjs` | material |
| `materials/gallery_glass.material.json` | `tools/village.mjs` | material |
| `materials/gallery_gold.material.json` | `tools/village.mjs` | material |
| `materials/gallery_iridescent.material.json` | `tools/village.mjs` | material |
| `materials/gallery_pom.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/gallery_pom_flat.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/gallery_velvet.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/gate_planks.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/gull_body.material.json` | `tools/village.mjs` | material |
| `materials/gull_wing.material.json` | `tools/village.mjs` | material |
| `materials/house_a_gable.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/house_a_roof.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/house_a_walls.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/house_b_gable.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/house_b_roof.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/house_b_walls.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/house_c_gable.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/house_c_roof.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/house_c_walls.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/house_d_gable.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/house_d_roof.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/house_d_walls.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/house_shop_gable.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/house_shop_roof.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/house_shop_walls.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/iron.material.json` | `tools/village.mjs` | material |
| `materials/lamp_post.material.json` | `tools/village.mjs` | material |
| `materials/lantern_flame.material.json` | `tools/village.mjs` | material |
| `materials/lantern_post.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/paving_square.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/paving_yard.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/plinth_stone.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/quay_wall.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/retaining_wall.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/rope_line.material.json` | `tools/village.mjs` | material |
| `materials/rope.material.json` | `tools/village.mjs` | material |
| `materials/sack_net.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/shop_paint.material.json` | `tools/village.mjs` | material |
| `materials/shop_window.material.json` | `tools/village.mjs` | material |
| `materials/sign_board.material.json` | `tools/village.mjs` | material |
| `materials/street_lamp_bulb.material.json` | `tools/village.mjs` | material |
| `materials/street_lamp_glass.material.json` | `tools/village.mjs` | material |
| `materials/window_dark.material.json` | `tools/village.mjs` | material |
| `materials/window_lit.material.json` | `tools/village.mjs` | material |
| `materials/wood_beam.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/wood_door.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/wood_frame.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `materials/wood_shelf.material.json` | `tools/village.mjs` | material: ambientCG maps (see below) |
| `prefabs/boats/dutch_ship_medium.prefab.json` | `tools/village.mjs` | station 2: the moored Dutch ship (kinematic buoyancy, wake, footprint, disturber) |
| `prefabs/boats/ship_pinnace.prefab.json` | `tools/village.mjs` | station 2: the pinnace on its scripted course (kinematic buoyancy, wake, footprint, spray) |
| `prefabs/harbour/floating_crate.prefab.json` | `tools/village.mjs` | station 2: a crate adrift (physics buoyancy) |
| `prefabs/harbour/gull.prefab.json` | `tools/village.mjs` | a gull: built-in shapes, a TrailRenderer, the Glide script |
| `prefabs/harbour/lateral_sea_marker.prefab.json` | `tools/village.mjs` | station 2: lateral_sea_marker, floating on its tether (physics buoyancy, rope joint) |
| `prefabs/harbour/lifebuoy_floating.prefab.json` | `tools/village.mjs` | station 2: a lifebuoy riding the waves (kinematic buoyancy) |
| `prefabs/harbour/ocean_buoy.prefab.json` | `tools/village.mjs` | station 2: ocean_buoy, floating on its tether (physics buoyancy, rope joint) |
| `prefabs/market/stall_blue.prefab.json` | `tools/village.mjs` | market stall: wood frame, sheen awning |
| `prefabs/market/stall_ochre.prefab.json` | `tools/village.mjs` | market stall: wood frame, sheen awning |
| `prefabs/market/stall_red.prefab.json` | `tools/village.mjs` | market stall: wood frame, sheen awning |
| `prefabs/pier/pier_lantern.prefab.json` | `tools/village.mjs` | pier lantern post with a clustered point light |
| `prefabs/pier/pier_section_1.prefab.json` | `tools/village.mjs` | pier section (modular_wooden_pier), repeated through automatic instancing |
| `prefabs/pier/pier_section_2.prefab.json` | `tools/village.mjs` | pier section (modular_wooden_pier), repeated through automatic instancing |
| `prefabs/pier/pier_section_3.prefab.json` | `tools/village.mjs` | pier section (modular_wooden_pier), repeated through automatic instancing |
| `prefabs/props/Barrel_01.prefab.json` | `tools/village.mjs` | prop: Barrel_01 |
| `prefabs/props/food_apple_01.prefab.json` | `tools/village.mjs` | prop: food_apple_01 |
| `prefabs/props/lemon.prefab.json` | `tools/village.mjs` | prop: lemon |
| `prefabs/props/wicker_basket_01.prefab.json` | `tools/village.mjs` | prop: wicker_basket_01 |
| `prefabs/props/wooden_barrels_01.prefab.json` | `tools/village.mjs` | prop: wooden_barrels_01 |
| `prefabs/props/wooden_crate_01.prefab.json` | `tools/village.mjs` | prop: wooden_crate_01 |
| `prefabs/village/curio_shop.prefab.json` | `tools/village.mjs` | station 11: curio shop with the material gallery bay window |
| `prefabs/village/house_a.prefab.json` | `tools/village.mjs` | house blockout: built-in shapes, ambientCG materials, lantern light, dirt decals |
| `prefabs/village/house_b.prefab.json` | `tools/village.mjs` | house blockout: built-in shapes, ambientCG materials, lantern light, dirt decals |
| `prefabs/village/house_c.prefab.json` | `tools/village.mjs` | house blockout: built-in shapes, ambientCG materials, lantern light, dirt decals |
| `prefabs/village/house_d.prefab.json` | `tools/village.mjs` | house blockout: built-in shapes, ambientCG materials, lantern light, dirt decals |
| `prefabs/village/street_lamp.prefab.json` | `tools/village.mjs` | street_lamp_01 with its clustered point light |
| `prefabs/yard/barrel.prefab.json` | `tools/village.mjs` | station 5: a barrel with a rigid body and capsule collider |
| `prefabs/yard/crane.prefab.json` | `tools/village.mjs` | station 5: crane (hinge joint with motor, rope joints, rope lines) |
| `prefabs/yard/crate.prefab.json` | `tools/village.mjs` | station 5: a crate with a rigid body, collider and a collision camera-shake source |
| `prefabs/yard/fender.prefab.json` | `tools/village.mjs` | station 5: a fender hung on a spring joint |
| `prefabs/yard/gate.prefab.json` | `tools/village.mjs` | station 5: gate leaves on spring hinges |
| `prefabs/yard/net_bag.prefab.json` | `tools/village.mjs` | station 5: a net bag on a ball joint with swing limits and a drive |
| `prefabs/yard/shed.prefab.json` | `tools/village.mjs` | station 5: shed with a sliding door (slider joint with limits) |
| `prefabs/yard/thrown_crate.prefab.json` | `tools/village.mjs` | station 5: the crate thrown with F (rigid body, continuous collision, camera shake, water splash) |
| `prefabs/yard/villager_ragdoll.prefab.json` | `tools/village.mjs` | station 5: the ragdoll villager (RiggedFigure, Ragdoll, knock sensor) |
| `textures/generated/bunting.png` | `tools/village.mjs` | bunting flags for the LineRenderers (SVG) |
| `textures/generated/bunting.png.meta.json` | `tools/village.mjs` | import settings: repeats along a tiled line |
| `textures/generated/dutch_ship_footprint.png` | `tools/village.mjs` | hull footprint baked from the model (ADR 0665) |
| `textures/generated/poster_cat.png` | `tools/village.mjs` | poster decal (SVG drawn by tools/village.mjs) |
| `textures/generated/poster_fish.png` | `tools/village.mjs` | poster decal (SVG drawn by tools/village.mjs) |
| `textures/generated/poster_regatta.png` | `tools/village.mjs` | poster decal (SVG drawn by tools/village.mjs) |
| `textures/generated/rope.png` | `tools/village.mjs` | rope texture for LineRenderers (SVG) |
| `textures/decals/Leaking012A.webp.meta.json` | `tools/village.mjs` | import settings: repeats across a wide wall (DecalProjector uvScale) |
| `textures/generated/rope.png.meta.json` | `tools/village.mjs` | import settings: repeats along a tiled line |
| `textures/generated/ship_pinnace_footprint.png` | `tools/village.mjs` | hull footprint baked from the model (ADR 0665) |
| `textures/generated/sign_curiosities.png` | `tools/village.mjs` | the curio shop's sign (SVG) |
| `textures/generated/smoke.png` | `tools/village.mjs` | copied from samples/pirates (generated by its tools/textures.mjs) |
| `textures/generated/tar_stain.png` | `tools/village.mjs` | tar stain decal: noise blob |
| `textures/generated/wet_patch.png` | `tools/village.mjs` | wet patch decal: noise blob |
<!-- village:end -->

<!-- life:begin -->
### Market life (M4) (written by `tools/life.mjs`)

| File | Made by | Notes |
|---|---|---|
| `audio/lines/index.json` | `tools/life.mjs` | the line index (where the runtime finds line tables and dialogue files) |
| `audio/market/brazier_crackle.wav` | `tools/life.mjs` | brazier crackle loop (synthesised, tools/life.mjs) |
| `audio/market/crowd_murmur.wav` | `tools/life.mjs` | market crowd murmur loop (synthesised babble and clatter, tools/life.mjs) |
| `audio/vo/en/market/bark.fish.1.wav` | `tools/life.mjs` | bark voice (synthesised speech-like babble; the words are in the subtitles) |
| `audio/vo/en/market/bark.fish.2.wav` | `tools/life.mjs` | bark voice (synthesised speech-like babble; the words are in the subtitles) |
| `audio/vo/en/market/bark.fish.late.wav` | `tools/life.mjs` | bark voice (synthesised speech-like babble; the words are in the subtitles) |
| `audio/vo/en/market/bark.fruit.1.wav` | `tools/life.mjs` | bark voice (synthesised speech-like babble; the words are in the subtitles) |
| `audio/vo/en/market/bark.fruit.2.wav` | `tools/life.mjs` | bark voice (synthesised speech-like babble; the words are in the subtitles) |
| `audio/vo/en/market/bark.fruit.late.wav` | `tools/life.mjs` | bark voice (synthesised speech-like babble; the words are in the subtitles) |
| `audio/vo/en/market/bark.passer.1.wav` | `tools/life.mjs` | bark voice (synthesised speech-like babble; the words are in the subtitles) |
| `audio/vo/en/market/bark.passer.2.wav` | `tools/life.mjs` | bark voice (synthesised speech-like babble; the words are in the subtitles) |
| `audio/vo/en/market/bark.passer.3.wav` | `tools/life.mjs` | bark voice (synthesised speech-like babble; the words are in the subtitles) |
| `audio/vo/en/market/bark.passer.4.wav` | `tools/life.mjs` | bark voice (synthesised speech-like babble; the words are in the subtitles) |
| `audio/vo/market.dialogue.json` | `tools/life.mjs` | dialogue events: vendors' calls by topic, passers-by's greetings |
| `audio/vo/market.lines.json` | `tools/life.mjs` | the market barks' line table |
| `clips/townsfolk_idle.anim.json` | `tools/life.mjs` | townsfolk idle (authored for the Rigged Figure by tools/life.mjs): arms down, breathing, a slow weight shift |
| `clips/townsfolk_talk.anim.json` | `tools/life.mjs` | townsfolk talk gesture (authored for the Rigged Figure by tools/life.mjs): the right hand comes up, a nod |
| `clips/townsfolk_walk.anim.json` | `tools/life.mjs` | townsfolk walk cycle (authored for the Rigged Figure by tools/life.mjs): legs, knees, counter-swinging arms, pelvis bob |
| `effects/brazier_fire.particles.json` | `tools/life.mjs` | the brazier: additive flames, sparks colliding with colliders and leaving trails, smoke |
| `effects/chimney_smoke.particles.json` | `tools/life.mjs` | chimney smoke: ambient effect type, half resolution, soft, a volumetric fog output |
| `effects/gull_feathers.particles.json` | `tools/life.mjs` | gull feathers: bursts that tumble down and settle on the paving's collider |
| `effects/ice_mist.particles.json` | `tools/life.mjs` | the fish stall's ice mist: sinking, soft |
| `graphs/townsfolk.animgraph.json` | `tools/life.mjs` | the townsfolk's graph: locomotion blend space by speed, a talk state, look-at on the neck |
| `materials/awning_stripe.material.json` | `tools/life.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/brazier_iron.material.json` | `tools/life.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/coals.material.json` | `tools/life.mjs` | material |
| `materials/fish_dark.material.json` | `tools/life.mjs` | material |
| `materials/fish_scales.material.json` | `tools/life.mjs` | material |
| `materials/gull_beak.material.json` | `tools/life.mjs` | material |
| `materials/gull_perched_body.material.json` | `tools/life.mjs` | material |
| `materials/gull_perched_wing.material.json` | `tools/life.mjs` | material |
| `materials/ice_bed.material.json` | `tools/life.mjs` | material |
| `materials/stall_board.material.json` | `tools/life.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/stall_wood.material.json` | `tools/life.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/townsfolk_blue.material.json` | `tools/life.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/townsfolk_cream.material.json` | `tools/life.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/townsfolk_green.material.json` | `tools/life.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/townsfolk_grey.material.json` | `tools/life.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/townsfolk_ochre.material.json` | `tools/life.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/townsfolk_plum.material.json` | `tools/life.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/townsfolk_red.material.json` | `tools/life.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/townsfolk_teal.material.json` | `tools/life.mjs` | material: ambientCG maps (see Third-party art) |
| `prefabs/life/brazier.prefab.json` | `tools/life.mjs` | station 6: the brazier (fire, sparks, smoke, a flickering shadowed light, its crackle) |
| `prefabs/life/chimney_smoke.prefab.json` | `tools/life.mjs` | chimney smoke emitter |
| `prefabs/life/fish_stall.prefab.json` | `tools/life.mjs` | station 6: the fish stall (ice bed, fish, ice mist, a gull and its feathers) |
| `prefabs/life/townsfolk.prefab.json` | `tools/life.mjs` | station 6: a walker (Rigged Figure, Animator graph with look-at, NavAgent, speaker, barks) |
| `prefabs/life/vendor.prefab.json` | `tools/life.mjs` | station 6: a vendor behind a stall (Animator graph with look-at, speaker, barks) |
| `scenes/main.nav.bin` | `tools/life.mjs` | the square's navmesh, baked by `npm run nav:bake -- samples/techdemo` from the scene |
| `strings/barks.de.strings.json` | `tools/life.mjs` | subtitles of the market barks and speaker names (de) |
| `strings/barks.fr.strings.json` | `tools/life.mjs` | subtitles of the market barks and speaker names (fr) |
| `strings/barks.strings.json` | `tools/life.mjs` | subtitles of the market barks and speaker names |
| `strings/stations.de.strings.json` | `tools/life.mjs` | station captions (stations 6 and 7) (de) |
| `strings/stations.fr.strings.json` | `tools/life.mjs` | station captions (stations 6 and 7) (fr) |
| `strings/stations.strings.json` | `tools/life.mjs` | station captions (stations 6 and 7) |
| `textures/generated/feather.png` | `tools/life.mjs` | gull feather sprite (SVG drawn by tools/life.mjs) |
| `textures/generated/flame.png` | `tools/life.mjs` | flame sprite: a soft dot (tools/life.mjs) |
| `textures/generated/spark.png` | `tools/life.mjs` | spark sprite: a soft dot (tools/life.mjs) |
<!-- life:end -->

<!-- tavern:begin -->
### Tavern (M5) (written by `tools/tavern.mjs`)

| File | Made by | Notes |
|---|---|---|
| `audio/tavern/fiddle_jig.wav` | `tools/tavern.mjs` | sound: generated jig for fiddle, foot taps and drone (tools/tavern.mjs, no source data) |
| `audio/tavern/murmur.wav` | `tools/tavern.mjs` | sound: generated room murmur (speech-like babble, tools/tavern.mjs, no source data) |
| `lights/tavern_bar.ies` | `tools/tavern.mjs` | IES profile (LM-63, generated by tools/tavern.mjs) |
| `materials/candle_flame.material.json` | `tools/tavern.mjs` | material |
| `materials/candle_wax.material.json` | `tools/tavern.mjs` | material |
| `materials/lantern_glow.material.json` | `tools/tavern.mjs` | material |
| `materials/lantern_iron.material.json` | `tools/tavern.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/tavern_bar_top.material.json` | `tools/tavern.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/tavern_barrel.material.json` | `tools/tavern.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/tavern_beam.material.json` | `tools/tavern.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/tavern_bottle_amber.material.json` | `tools/tavern.mjs` | material |
| `materials/tavern_bottle.material.json` | `tools/tavern.mjs` | material |
| `materials/tavern_floor.material.json` | `tools/tavern.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/tavern_glass.material.json` | `tools/tavern.mjs` | material |
| `materials/tavern_plaster.material.json` | `tools/tavern.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/tavern_roof.material.json` | `tools/tavern.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/tavern_stone.material.json` | `tools/tavern.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/tavern_wood.material.json` | `tools/tavern.mjs` | material: ambientCG maps (see Third-party art) |
| `prefabs/tavern/candle.prefab.json` | `tools/tavern.mjs` | station 7: a candle (a flickering point light, bakeMode mixed) |
| `prefabs/tavern/fiddler.prefab.json` | `tools/tavern.mjs` | station 7: the fiddler (Animator idle with look-at; the jig is diegetic, a spatial source on the Music bus) |
| `prefabs/tavern/lantern.prefab.json` | `tools/tavern.mjs` | station 7: a hanging lantern (a steady point light, bakeMode baked) |
| `prefabs/tavern/tavern.prefab.json` | `tools/tavern.mjs` | station 7: the tavern room (shapes, probes, area/IES/point lights, fog shafts, audio occluders and reverb; lightmap-ready) |
<!-- tavern:end -->

<!-- arcade:begin -->
### The arcade (M6) (written by `tools/arcade.mjs`)

| File | Made by | Notes |
|---|---|---|
| `audio/arcade/coin.generator.json` | `tools/arcade.mjs` | sound generator (ADR 0360, blip preset "coin", seed 7): no samples, synthesised as it plays |
| `audio/arcade/hit.generator.json` | `tools/arcade.mjs` | sound generator (ADR 0360, blip preset "hit", seed 12): no samples, synthesised as it plays |
| `audio/arcade/jump.generator.json` | `tools/arcade.mjs` | sound generator (ADR 0360, blip preset "jump", seed 31): no samples, synthesised as it plays |
| `audio/arcade/land.generator.json` | `tools/arcade.mjs` | sound generator (ADR 0360, blip preset "blip", seed 41): no samples, synthesised as it plays |
| `audio/arcade/splash.generator.json` | `tools/arcade.mjs` | sound generator (ADR 0360, blip preset "explosion", seed 3): no samples, synthesised as it plays |
| `audio/arcade/start.generator.json` | `tools/arcade.mjs` | sound generator (ADR 0360, blip preset "powerUp", seed 5): no samples, synthesised as it plays |
| `clips/arcade_gull_flap.anim.json` | `tools/arcade.mjs` | the arcade gull's wing beat: rotation tracks on its 2D bones |
| `input/arcade.actions.json` | `tools/arcade.mjs` | the arcade's action set (ADR 0433) |
| `input/arcade.input.json` | `tools/arcade.mjs` | the Arcade input context (ADR 0336): on at the cabinet; Enter plays, Esc leaves, arrows/WASD run, Space jumps |
| `levels/harbour-runner.intgrid.tileset.json` | `tools/arcade.mjs` | tileset written by the LDtk import (ADR 0438) |
| `levels/harbour-runner.ldtk` | `tools/arcade.mjs` | the level, authored as an LDtk 1.5 project (IntGrid collision with baked auto-layer tiles, decor, entities) |
| `levels/harbour-runner/Quay.prefab.json` | `tools/arcade.mjs` | prefab written by the LDtk import (ADR 0438); sorting layers set by the tool |
| `levels/harbour-runner/World.world.prefab.json` | `tools/arcade.mjs` | prefab written by the LDtk import (ADR 0438); sorting layers set by the tool |
| `levels/harbour.tileset.json` | `tools/arcade.mjs` | the native harbour tileset: the sea terrain (neighbour patterns, animated waves, weighted variants), clouds and skyline |
| `levels/HarbourTiles.tileset.json` | `tools/arcade.mjs` | tileset written by the LDtk import (ADR 0438) |
| `materials/arcade_bezel.material.json` | `tools/arcade.mjs` | material |
| `materials/arcade_body.material.json` | `tools/arcade.mjs` | material |
| `materials/arcade_button_a.material.json` | `tools/arcade.mjs` | material |
| `materials/arcade_button_b.material.json` | `tools/arcade.mjs` | material |
| `materials/arcade_coin.material.json` | `tools/arcade.mjs` | material |
| `materials/arcade_crt.material.json` | `tools/arcade.mjs` | the cabinet screen: the CRT shader sampling the arcade's render texture |
| `materials/arcade_marquee.material.json` | `tools/arcade.mjs` | material |
| `materials/arcade_panel.material.json` | `tools/arcade.mjs` | material |
| `materials/arcade_side.material.json` | `tools/arcade.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/arcade_sprite_unlit.material.json` | `tools/arcade.mjs` | Sprite Unlit (ADR 0399): the backdrop, sky and text ignore the 2D lights |
| `materials/arcade_stick.material.json` | `tools/arcade.mjs` | material |
| `materials/arcade_trim.material.json` | `tools/arcade.mjs` | material |
| `prefabs/arcade/cabinet.prefab.json` | `tools/arcade.mjs` | station 8: the arcade cabinet (built-in shapes, CRT screen, marquee, the Arcade input context) |
| `prefabs/arcade/harbour_runner.prefab.json` | `tools/arcade.mjs` | station 8: the Harbour Runner mini-game (arcade camera into a render texture, tilemaps, 2D lights and shadows, 2D physics, Skeleton2D gulls, decals) |
| `shaders/crt.glsl` | `tools/arcade.mjs` | the CRT shader's GLSL ES 3.0 code (written by hand) |
| `shaders/crt.shader.json` | `tools/arcade.mjs` | the cabinet screen's hand-written CRT shader (ADR 0106) |
| `shaders/crt.wgsl` | `tools/arcade.mjs` | the CRT shader's WGSL code (written by hand) |
| `textures/arcade/arcade.rendertexture.json` | `tools/arcade.mjs` | the arcade camera's render texture (480 × 270, ADR 0109) |
| `textures/arcade/backdrop.png` | `tools/arcade.mjs` | the mini-game's full-frame dusk backdrop (it also hides the skybox from the arcade camera) |
| `textures/arcade/backdrop.png.meta.json` | `tools/arcade.mjs` | import settings (16 px a unit, point filter) |
| `textures/arcade/harbour_sprites_n.png` | `tools/arcade.mjs` | the sprite atlas's normal map (luminance and an alpha bevel) |
| `textures/arcade/harbour_sprites.png` | `tools/arcade.mjs` | Harbour Runner's sprite atlas: runner, crate, gull, splats (pixel art drawn by the tool) |
| `textures/arcade/harbour_sprites.png.meta.json` | `tools/arcade.mjs` | slices, outlines, the runner's flipbooks and the gull's 2D skin |
| `textures/arcade/harbour_tiles_n.png` | `tools/arcade.mjs` | the tile atlas's normal map (from its luminance) |
| `textures/arcade/harbour_tiles.png` | `tools/arcade.mjs` | Harbour Runner's tile atlas (pixel art drawn by the tool) |
| `textures/arcade/harbour_tiles.png.meta.json` | `tools/arcade.mjs` | slices of the tile atlas (the LDtk import reuses them), its normal map |
| `textures/arcade/lamp_cookie.png` | `tools/arcade.mjs` | the sprite light's shape: a lamp seen through a window frame |
| `textures/arcade/lamp_cookie.png.meta.json` | `tools/arcade.mjs` | import settings (16 px a unit, point filter) |
| `textures/arcade/marquee.png` | `tools/arcade.mjs` | the cabinet's marquee |
| `textures/arcade/marquee.png.meta.json` | `tools/arcade.mjs` | import settings (16 px a unit, point filter) |
| `textures/arcade/text.png` | `tools/arcade.mjs` | the title and the PRESS ENTER prompt (a 5×7 pixel font drawn by the tool) |
| `textures/arcade/text.png.meta.json` | `tools/arcade.mjs` | import settings (16 px a unit, point filter) |
<!-- arcade:end -->

<!-- ui:begin -->
### UI, music and cinematics (M7a) (written by `tools/ui.mjs`)

| File | Made by | Notes |
|---|---|---|
| `cinematics/finale.timeline.json` | `tools/ui.mjs` | the finale timeline: pull-back at dusk, lantern groups, the credits cue |
| `cinematics/flythrough.timeline.json` | `tools/ui.mjs` | the fly-through timeline: shots, cuts, DoF focus, caption cues, stingers |
| `CREDITS.md` | `tools/ui.mjs` | the sample's credits (through tools/credits.mjs) |
| `input/cinematic.input.json` | `tools/ui.mjs` | the Cinematic input context (ADR 0336): skip the tour, pause or play it |
| `input/freeroam.input.json` | `tools/ui.mjs` | free roam's input context: pause, the stats overlay |
| `input/tour.actions.json` | `tools/ui.mjs` | the tour's action set (pause, stats, skip, play/pause) |
| `materials/dusk_lantern_glow.material.json` | `tools/ui.mjs` | material |
| `materials/dusk_lantern_iron.material.json` | `tools/ui.mjs` | material |
| `materials/plaque_brass.material.json` | `tools/ui.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/plaque_post.material.json` | `tools/ui.mjs` | material: ambientCG maps (see Third-party art) |
| `music/chime.playlist.json` | `tools/ui.mjs` | the station stinger (a Clip playlist) |
| `music/ext_harp.wav` | `tools/ui.mjs` | music stem (generated: 100 bpm, 8 bars) |
| `music/ext_pad.wav` | `tools/ui.mjs` | music stem (generated: 100 bpm, 8 bars) |
| `music/fin_bells.wav` | `tools/ui.mjs` | music stem (generated: 100 bpm, 8 bars) |
| `music/fin_strings.wav` | `tools/ui.mjs` | music stem (generated: 100 bpm, 8 bars) |
| `music/harbour.playlist.json` | `tools/ui.mjs` | the interactive music: a Switch playlist on the Area parameter (ADR 0343) |
| `music/mkt_pulse.wav` | `tools/ui.mjs` | music stem (generated: 100 bpm, 8 bars) |
| `music/mkt_whistle.wav` | `tools/ui.mjs` | music stem (generated: 100 bpm, 8 bars) |
| `music/stinger_chime.wav` | `tools/ui.mjs` | stinger (generated): a bell arpeggio |
| `music/stinger_swell.wav` | `tools/ui.mjs` | stinger (generated): a string swell |
| `music/swell.playlist.json` | `tools/ui.mjs` | the finale stinger (a Clip playlist) |
| `music/tav_drone.wav` | `tools/ui.mjs` | music stem (generated: 100 bpm, 8 bars) |
| `prefabs/stations/dusk_lantern.prefab.json` | `tools/ui.mjs` | a finale lantern (emissive globe and point light) |
| `prefabs/stations/plaque.prefab.json` | `tools/ui.mjs` | a station's brass plaque (the plate behind its world-space view) |
| `strings/tour.de.strings.json` | `tools/ui.mjs` | station captions (stations 0, 1, 2, 3, 4, 5, 10, 11 and 13) (de) |
| `strings/tour.fr.strings.json` | `tools/ui.mjs` | station captions (stations 0, 1, 2, 3, 4, 5, 10, 11 and 13) (fr) |
| `strings/tour.strings.json` | `tools/ui.mjs` | station captions (stations 0, 1, 2, 3, 4, 5, 10, 11 and 13) |
| `strings/ui.de.strings.json` | `tools/ui.mjs` | the game UI's text (every screen) (de) |
| `strings/ui.fr.strings.json` | `tools/ui.mjs` | the game UI's text (every screen) (fr) |
| `strings/ui.strings.json` | `tools/ui.mjs` | the game UI's text (every screen) |
| `ui/creditList.ts` | `tools/ui.mjs` | the credits screen's list (through tools/credits.mjs) |
<!-- ui:end -->

<!-- lighthouse:begin -->
### Lighthouse (M7b) (written by `tools/lighthouse.mjs`)

| File | Made by | Notes |
|---|---|---|
| `effects/lighthouse_wind.particles.json` | `tools/lighthouse.mjs` | lighthouse spindrift: ambient effect type, stretched streaks blown east |
| `materials/lh_brass.material.json` | `tools/lighthouse.mjs` | material |
| `materials/lh_copper.material.json` | `tools/lighthouse.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/lh_glass.material.json` | `tools/lighthouse.mjs` | material |
| `materials/lh_iron.material.json` | `tools/lighthouse.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/lh_lamp.material.json` | `tools/lighthouse.mjs` | material |
| `materials/lh_lens.material.json` | `tools/lighthouse.mjs` | material |
| `materials/lh_plaster.material.json` | `tools/lighthouse.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/lh_prism.material.json` | `tools/lighthouse.mjs` | material |
| `materials/lh_red.material.json` | `tools/lighthouse.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/lh_roof.material.json` | `tools/lighthouse.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/lh_stone.material.json` | `tools/lighthouse.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/lh_window.material.json` | `tools/lighthouse.mjs` | material |
| `materials/lh_wood.material.json` | `tools/lighthouse.mjs` | material: ambientCG maps (see Third-party art) |
| `prefabs/lighthouse/lighthouse.prefab.json` | `tools/lighthouse.mjs` | station 9: the lighthouse (shapes, a turning Fresnel lens with transmission and iridescence, two volumetric spot beams, cliff mist, spindrift, the wind zone) |
| `strings/lighthouse.de.strings.json` | `tools/lighthouse.mjs` | lighthouse station captions (de) |
| `strings/lighthouse.fr.strings.json` | `tools/lighthouse.mjs` | lighthouse station captions (fr) |
| `strings/lighthouse.strings.json` | `tools/lighthouse.mjs` | lighthouse station captions |
<!-- lighthouse:end -->

<!-- office:begin -->
### Harbour master's office and regatta (M7b) (written by `tools/office.mjs`)

| File | Made by | Notes |
|---|---|---|
| `input/office.actions.json` | `tools/office.mjs` | station 12: the harbour board's action set |
| `input/office.input.json` | `tools/office.mjs` | station 12: the office's input context (L latency, P loss, B rebind) |
| `materials/office_flag_blue.material.json` | `tools/office.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/office_flag_red.material.json` | `tools/office.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/office_flag_yellow.material.json` | `tools/office.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/office_iron.material.json` | `tools/office.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/office_lamp_glow.material.json` | `tools/office.mjs` | material |
| `materials/office_plaster.material.json` | `tools/office.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/office_roof.material.json` | `tools/office.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/office_sign.material.json` | `tools/office.mjs` | material |
| `materials/office_stone.material.json` | `tools/office.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/office_window.material.json` | `tools/office.mjs` | material |
| `materials/office_wood.material.json` | `tools/office.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/regatta_deck.material.json` | `tools/office.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/regatta_hull_blue.material.json` | `tools/office.mjs` | material |
| `materials/regatta_hull_red.material.json` | `tools/office.mjs` | material |
| `materials/regatta_mark_lamp.material.json` | `tools/office.mjs` | material |
| `materials/regatta_mark.material.json` | `tools/office.mjs` | material |
| `materials/regatta_marker_blue.material.json` | `tools/office.mjs` | material |
| `materials/regatta_marker_red.material.json` | `tools/office.mjs` | material |
| `materials/regatta_sail.material.json` | `tools/office.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/regatta_spar.material.json` | `tools/office.mjs` | material: ambientCG maps (see Third-party art) |
| `prefabs/office/course_mark.prefab.json` | `tools/office.mjs` | station 12: a regatta course mark (shapes, kinematic Buoyancy) |
| `prefabs/office/office.prefab.json` | `tools/office.mjs` | station 12: the harbour master's office (shapes, sign, signal mast) and its world-space board (UIView world, input context) |
| `prefabs/office/sailboat_blue.prefab.json` | `tools/office.mjs` | station 12: the blue regatta sailboat on the bay (shapes, kinematic Buoyancy, WaterWake; posed from the client World) |
| `prefabs/office/sailboat_red.prefab.json` | `tools/office.mjs` | station 12: the red regatta sailboat on the bay (shapes, kinematic Buoyancy, WaterWake; posed from the client World) |
| `prefabs/office/server_marker_blue.prefab.json` | `tools/office.mjs` | station 12: where the server has the blue boat (a glowing marker, posed from the server World) |
| `prefabs/office/server_marker_red.prefab.json` | `tools/office.mjs` | station 12: where the server has the red boat (a glowing marker, posed from the server World) |
| `scenes/regatta.scene.json` | `tools/office.mjs` | station 12: the regatta scene both regatta Worlds load (Replicated sailboats and marks, interest) |
| `strings/office.de.strings.json` | `tools/office.mjs` | harbour master's office and board strings (de) |
| `strings/office.fr.strings.json` | `tools/office.mjs` | harbour master's office and board strings (fr) |
| `strings/office.strings.json` | `tools/office.mjs` | harbour master's office and board strings |
| `textures/generated/sign_harbour_master.png` | `tools/office.mjs` | the harbour master's sign (SVG drawn by tools/office.mjs) |
<!-- office:end -->

<!-- materials:begin -->
### Materials and the character study (M9, M9b) (written by `tools/materials.mjs`)

| File | Made by | Notes |
|---|---|---|
| `materials/c_eye.material.json` | `tools/materials.mjs` | material |
| `materials/c_eyebrows.material.json` | `tools/materials.mjs` | material |
| `materials/c_eyelashes.material.json` | `tools/materials.mjs` | material |
| `materials/c_hair.material.json` | `tools/materials.mjs` | material |
| `materials/c_plinth.material.json` | `tools/materials.mjs` | material: ambientCG maps (see Third-party art) |
| `materials/c_skin.material.json` | `tools/materials.mjs` | material |
| `prefabs/closeup/character_study.prefab.json` | `tools/materials.mjs` | station 4: the character study (a MakeHuman head and shoulders on a plinth: skin, eyes, eyebrows, eyelashes, hair; a fill area light) |
| `textures/closeup/skin_curvature.png` | `tools/materials.mjs` | station 4: skin curvature map (red), baked from models/makehuman_head.glb's mesh |
| `textures/closeup/skin_normal.webp` | `tools/materials.mjs` | station 4: skin pore normal map, from 3D noise over models/makehuman_head.glb's surface |
| `textures/closeup/skin_specular.png` | `tools/materials.mjs` | station 4: skin specular strength (red): oily patches and pores |
| `textures/closeup/skin_thickness.png` | `tools/materials.mjs` | station 4: skin thickness map (green), ray-cast through models/makehuman_head.glb's mesh |
<!-- materials:end -->
<!-- lightmaps:begin -->
### Baked lighting (written by `tools/bake-lightmaps.mjs`, the engine's lightmap baker, ADR 0690)

| File | Made by | Notes |
|---|---|---|
| `scenes/main.lightmaps/dir-0.png` | `tools/bake-lightmaps.mjs` | lightmap atlas: dominant light direction |
| `scenes/main.lightmaps/dir-1.png` | `tools/bake-lightmaps.mjs` | lightmap atlas: dominant light direction |
| `scenes/main.lightmaps/light-0.png` | `tools/bake-lightmaps.mjs` | lightmap atlas: irradiance, RGBD |
| `scenes/main.lightmaps/light-1.png` | `tools/bake-lightmaps.mjs` | lightmap atlas: irradiance, RGBD |
| `scenes/main.lightmaps/lightmaps.json` | `tools/bake-lightmaps.mjs` | which atlas and where each lightmapped renderer samples, the settings and input hash |
| `scenes/main.probes/probes.lpv` | `tools/bake-lightmaps.mjs` | light probe volume traced by the lightmap baker (L1 SH, validity) |
| `models/Barrel_01.glb.lightmapuv` | `tools/bake-lightmaps.mjs` | lightmap UVs of `models/Barrel_01.glb` (xatlas, ADR 0695) |
| `models/Lantern_01.glb.lightmapuv` | `tools/bake-lightmaps.mjs` | lightmap UVs of `models/Lantern_01.glb` (xatlas, ADR 0695) |
| `models/food_apple_01.glb.lightmapuv` | `tools/bake-lightmaps.mjs` | lightmap UVs of `models/food_apple_01.glb` (xatlas, ADR 0695) |
| `models/lemon.glb.lightmapuv` | `tools/bake-lightmaps.mjs` | lightmap UVs of `models/lemon.glb` (xatlas, ADR 0695) |
| `models/marble_bust_01.glb.lightmapuv` | `tools/bake-lightmaps.mjs` | lightmap UVs of `models/marble_bust_01.glb` (xatlas, ADR 0695) |
| `models/modular_wooden_pier.glb.lightmapuv` | `tools/bake-lightmaps.mjs` | lightmap UVs of `models/modular_wooden_pier.glb` (xatlas, ADR 0695) |
| `models/wicker_basket_01.glb.lightmapuv` | `tools/bake-lightmaps.mjs` | lightmap UVs of `models/wicker_basket_01.glb` (xatlas, ADR 0695) |
| `models/wooden_barrels_01.glb.lightmapuv` | `tools/bake-lightmaps.mjs` | lightmap UVs of `models/wooden_barrels_01.glb` (xatlas, ADR 0695) |
| `models/wooden_crate_01.glb.lightmapuv` | `tools/bake-lightmaps.mjs` | lightmap UVs of `models/wooden_crate_01.glb` (xatlas, ADR 0695) |
<!-- lightmaps:end -->

### Baked reflection probes (the editor's probe Bake, ADR 0110 and 0697)

| File | Made by | Notes |
|---|---|---|
| `scenes/main.probes/tavern.env` | the editor's ReflectionProbe Bake, at 512 | the tavern's reflection probe: a prefiltered capture of the scene, lightmaps loaded |
| `scenes/main.probes/curio_shop.env` | the editor's ReflectionProbe Bake, at 512 | the curio shop's bay-window reflection probe (station 11) |

<!-- mesh-fields:begin -->
### Mesh distance fields (written by `tools/build-mesh-fields.mjs`, the engine's mesh field builder, ADR 0784)

| File | Made by | Notes |
|---|---|---|
| `models/Barrel_01.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/Barrel_01.glb` (ADR 0784 §1) |
| `models/coast_land_rocks_02.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/coast_land_rocks_02.glb` (ADR 0784 §1) |
| `models/coast_rocks_01.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/coast_rocks_01.glb` (ADR 0784 §1) |
| `models/coast_rocks_02.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/coast_rocks_02.glb` (ADR 0784 §1) |
| `models/coastal_cliff_01.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/coastal_cliff_01.glb` (ADR 0784 §1) |
| `models/coastal_cliff_02.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/coastal_cliff_02.glb` (ADR 0784 §1) |
| `models/dutch_ship_medium.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/dutch_ship_medium.glb` (ADR 0784 §1) |
| `models/fern_02.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/fern_02.glb` (ADR 0784 §1) |
| `models/fishermans_hat.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/fishermans_hat.glb` (ADR 0784 §1) |
| `models/flower_gazania.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/flower_gazania.glb` (ADR 0784 §1) |
| `models/food_apple_01.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/food_apple_01.glb` (ADR 0784 §1) |
| `models/grass_medium_01.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/grass_medium_01.glb` (ADR 0784 §1) |
| `models/island_tree_01.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/island_tree_01.glb` (ADR 0784 §1) |
| `models/lateral_sea_marker.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/lateral_sea_marker.glb` (ADR 0784 §1) |
| `models/lemon.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/lemon.glb` (ADR 0784 §1) |
| `models/lifebuoy.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/lifebuoy.glb` (ADR 0784 §1) |
| `models/makehuman_eyebrows.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/makehuman_eyebrows.glb` (ADR 0784 §1) |
| `models/makehuman_eyelashes.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/makehuman_eyelashes.glb` (ADR 0784 §1) |
| `models/makehuman_eyes.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/makehuman_eyes.glb` (ADR 0784 §1) |
| `models/makehuman_hair.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/makehuman_hair.glb` (ADR 0784 §1) |
| `models/makehuman_head.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/makehuman_head.glb` (ADR 0784 §1) |
| `models/marble_bust_01.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/marble_bust_01.glb` (ADR 0784 §1) |
| `models/modular_wooden_pier.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/modular_wooden_pier.glb` (ADR 0784 §1) |
| `models/ocean_buoy.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/ocean_buoy.glb` (ADR 0784 §1) |
| `models/sand_rocks_small_01.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/sand_rocks_small_01.glb` (ADR 0784 §1) |
| `models/ship_pinnace.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/ship_pinnace.glb` (ADR 0784 §1) |
| `models/shrub_03.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/shrub_03.glb` (ADR 0784 §1) |
| `models/street_lamp_01.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/street_lamp_01.glb` (ADR 0784 §1) |
| `models/wicker_basket_01.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/wicker_basket_01.glb` (ADR 0784 §1) |
| `models/wooden_barrels_01.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/wooden_barrels_01.glb` (ADR 0784 §1) |
| `models/wooden_crate_01.glb.sdf` | `tools/build-mesh-fields.mjs` | mesh distance fields of `models/wooden_crate_01.glb` (ADR 0784 §1) |
<!-- mesh-fields:end -->

## Third-party art (written by `tools/prepare-assets.mjs`; don't edit by hand)

Poly Haven models are decimated, compressed (meshopt) and re-encoded (WebP textures) from the sources named;
ambientCG materials are resized to 1k and their roughness, occlusion and metalness packed into one ARM map. Those
sources are CC0 1.0 (public domain dedication), so no attribution is required; they are credited anyway.

**Attribution required:** `models/RiggedFigure.glb` is the Khronos glTF sample model *Rigged Figure*, (c) 2017 Cesium,
licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode); it is copied unchanged. The credits
screen (M7) must name it.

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
| `models/island_tree_01.glb` | [Island Tree 01](https://polyhaven.com/a/island_tree_01) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | LOD0 138063 triangles (from 1599403), textures WebP ≤ 1024px |
| `models/island_tree_01.glb.meta.json` | [Island Tree 01](https://polyhaven.com/a/island_tree_01) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | import settings |
| `models/island_tree_01.glb.impostor.json` | [Island Tree 01](https://polyhaven.com/a/island_tree_01) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | its octahedral impostor's description (baked in the editor, ADR 0770) |
| `models/island_tree_01.glb.impostor.color.png` | [Island Tree 01](https://polyhaven.com/a/island_tree_01) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | its impostor's base colour atlas, 16 × 16 views (ADR 0770) |
| `models/island_tree_01.glb.impostor.normal.png` | [Island Tree 01](https://polyhaven.com/a/island_tree_01) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | its impostor's normal and depth atlas (ADR 0770) |
| `models/grass_medium_01.glb` | [Grass Medium 01](https://polyhaven.com/a/grass_medium_01) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | LOD0 3002 triangles (from 24730), textures WebP ≤ 512px |
| `models/grass_medium_01.glb.meta.json` | [Grass Medium 01](https://polyhaven.com/a/grass_medium_01) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | import settings |
| `models/flower_gazania.glb` | [Flower Gazania](https://polyhaven.com/a/flower_gazania) (Poly Haven) | James Ray Cock, Jenelle van Heerden | CC0 1.0 | LOD0 3619 triangles (from 14340), textures WebP ≤ 512px |
| `models/flower_gazania.glb.meta.json` | [Flower Gazania](https://polyhaven.com/a/flower_gazania) (Poly Haven) | James Ray Cock, Jenelle van Heerden | CC0 1.0 | import settings |
| `models/fern_02.glb` | [Fern 02](https://polyhaven.com/a/fern_02) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | LOD0 1998 triangles (from 6232), textures WebP ≤ 512px |
| `models/fern_02.glb.meta.json` | [Fern 02](https://polyhaven.com/a/fern_02) (Poly Haven) | Rob Tuytel, Rico Cilliers | CC0 1.0 | import settings |
| `models/shrub_03.glb` | [Shrub 03](https://polyhaven.com/a/shrub_03) (Poly Haven) | Rico Cilliers | CC0 1.0 | LOD0 2997 triangles (from 8287), textures WebP ≤ 512px |
| `models/shrub_03.glb.meta.json` | [Shrub 03](https://polyhaven.com/a/shrub_03) (Poly Haven) | Rico Cilliers | CC0 1.0 | import settings |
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
| `models/RiggedFigure.glb` | [Rigged Figure](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/RiggedFigure) (Khronos glTF Sample Assets) | Cesium (© 2017 Cesium) | CC BY 4.0 (attribution required) | copied unchanged: the cargo yard's ragdoll villager (a stand-in until M4's characters) |
| `models/RiggedFigure.glb.meta.json` | [Rigged Figure](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/RiggedFigure) (Khronos glTF Sample Assets) | Cesium (© 2017 Cesium) | CC BY 4.0 (attribution required) | import settings |
| `textures/materials/Plaster001_color.jpg` | [Plaster001](https://ambientcg.com/view?id=Plaster001) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | house walls (lime plaster); color, 1k JPG |
| `textures/materials/Plaster001_normal.jpg` | [Plaster001](https://ambientcg.com/view?id=Plaster001) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | house walls (lime plaster); normal, 1k JPG |
| `textures/materials/Plaster001_arm.jpg` | [Plaster001](https://ambientcg.com/view?id=Plaster001) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | house walls (lime plaster); AO/roughness/metalness packed, 1k JPG |
| `textures/materials/Plaster001_height.webp` | [Plaster001](https://ambientcg.com/view?id=Plaster001) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | house walls (lime plaster); displacement (parallax occlusion height), 1k WebP |
| `textures/materials/PaintedPlaster017_color.jpg` | [PaintedPlaster017](https://ambientcg.com/view?id=PaintedPlaster017) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | house walls (painted plaster); color, 1k JPG |
| `textures/materials/PaintedPlaster017_normal.jpg` | [PaintedPlaster017](https://ambientcg.com/view?id=PaintedPlaster017) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | house walls (painted plaster); normal, 1k JPG |
| `textures/materials/PaintedPlaster017_arm.jpg` | [PaintedPlaster017](https://ambientcg.com/view?id=PaintedPlaster017) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | house walls (painted plaster); AO/roughness/metalness packed, 1k JPG |
| `textures/materials/PaintedPlaster017_height.webp` | [PaintedPlaster017](https://ambientcg.com/view?id=PaintedPlaster017) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | house walls (painted plaster); displacement (parallax occlusion height), 1k WebP |
| `textures/materials/Bricks105_color.jpg` | [Bricks105](https://ambientcg.com/view?id=Bricks105) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | house walls, plinths and chimneys (bricks); color, 1k JPG |
| `textures/materials/Bricks105_normal.jpg` | [Bricks105](https://ambientcg.com/view?id=Bricks105) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | house walls, plinths and chimneys (bricks); normal, 1k JPG |
| `textures/materials/Bricks105_arm.jpg` | [Bricks105](https://ambientcg.com/view?id=Bricks105) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | house walls, plinths and chimneys (bricks); AO/roughness/metalness packed, 1k JPG |
| `textures/materials/Bricks105_height.webp` | [Bricks105](https://ambientcg.com/view?id=Bricks105) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | house walls, plinths and chimneys (bricks); displacement (parallax occlusion height), 1k WebP |
| `textures/materials/RoofingTiles013A_color.jpg` | [RoofingTiles013A](https://ambientcg.com/view?id=RoofingTiles013A) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | roofs (clay tiles); color, 1k JPG |
| `textures/materials/RoofingTiles013A_normal.jpg` | [RoofingTiles013A](https://ambientcg.com/view?id=RoofingTiles013A) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | roofs (clay tiles); normal, 1k JPG |
| `textures/materials/RoofingTiles013A_arm.jpg` | [RoofingTiles013A](https://ambientcg.com/view?id=RoofingTiles013A) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | roofs (clay tiles); AO/roughness/metalness packed, 1k JPG |
| `textures/materials/RoofingTiles013A_height.webp` | [RoofingTiles013A](https://ambientcg.com/view?id=RoofingTiles013A) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | roofs (clay tiles); displacement (parallax occlusion height), 1k WebP |
| `textures/materials/Wood098_color.jpg` | [Wood098](https://ambientcg.com/view?id=Wood098) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | doors, shutters, beams, stall frames, shelves, crane; color, 1k JPG |
| `textures/materials/Wood098_normal.jpg` | [Wood098](https://ambientcg.com/view?id=Wood098) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | doors, shutters, beams, stall frames, shelves, crane; normal, 1k JPG |
| `textures/materials/Wood098_arm.jpg` | [Wood098](https://ambientcg.com/view?id=Wood098) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | doors, shutters, beams, stall frames, shelves, crane; AO/roughness/metalness packed, 1k JPG |
| `textures/materials/PavingStones151_color.jpg` | [PavingStones151](https://ambientcg.com/view?id=PavingStones151) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | market square and cargo yard paving; color, 1k JPG |
| `textures/materials/PavingStones151_normal.jpg` | [PavingStones151](https://ambientcg.com/view?id=PavingStones151) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | market square and cargo yard paving; normal, 1k JPG |
| `textures/materials/PavingStones151_arm.jpg` | [PavingStones151](https://ambientcg.com/view?id=PavingStones151) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | market square and cargo yard paving; AO/roughness/metalness packed, 1k JPG |
| `textures/materials/PavingStones151_height.webp` | [PavingStones151](https://ambientcg.com/view?id=PavingStones151) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | market square and cargo yard paving; displacement (parallax occlusion height), 1k WebP |
| `textures/materials/Planks037A_color.jpg` | [Planks037A](https://ambientcg.com/view?id=Planks037A) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | yard decking, gate and hatch planks, boat decks; color, 1k JPG |
| `textures/materials/Planks037A_normal.jpg` | [Planks037A](https://ambientcg.com/view?id=Planks037A) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | yard decking, gate and hatch planks, boat decks; normal, 1k JPG |
| `textures/materials/Planks037A_arm.jpg` | [Planks037A](https://ambientcg.com/view?id=Planks037A) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | yard decking, gate and hatch planks, boat decks; AO/roughness/metalness packed, 1k JPG |
| `textures/materials/Planks037A_height.webp` | [Planks037A](https://ambientcg.com/view?id=Planks037A) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | yard decking, gate and hatch planks, boat decks; displacement (parallax occlusion height), 1k WebP |
| `textures/materials/Fabric085_color.jpg` | [Fabric085](https://ambientcg.com/view?id=Fabric085) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | stall awnings and the curio shop's cushion (sheen cloth); color, 1k JPG |
| `textures/materials/Fabric085_normal.jpg` | [Fabric085](https://ambientcg.com/view?id=Fabric085) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | stall awnings and the curio shop's cushion (sheen cloth); normal, 1k JPG |
| `textures/materials/Fabric085_arm.jpg` | [Fabric085](https://ambientcg.com/view?id=Fabric085) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | stall awnings and the curio shop's cushion (sheen cloth); AO/roughness/metalness packed, 1k JPG |
| `textures/materials/Metal049A_color.jpg` | [Metal049A](https://ambientcg.com/view?id=Metal049A) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | the curio shop's brushed (anisotropic) metal; color, 1k JPG |
| `textures/materials/Metal049A_normal.jpg` | [Metal049A](https://ambientcg.com/view?id=Metal049A) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | the curio shop's brushed (anisotropic) metal; normal, 1k JPG |
| `textures/materials/Metal049A_arm.jpg` | [Metal049A](https://ambientcg.com/view?id=Metal049A) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | the curio shop's brushed (anisotropic) metal; AO/roughness/metalness packed, 1k JPG |
| `textures/decals/Leaking012A.webp` | [Leaking012A](https://ambientcg.com/view?id=Leaking012A) (ambientCG) | ambientCG (Lennart Demes) | CC0 1.0 | dirt and damp streaks under eaves and windows (DecalProjector); colour + opacity, WebP |
| `textures/models/modular_wooden_pier_planks_color.webp` | [Modular Wooden Pier](https://polyhaven.com/a/modular_wooden_pier) (Poly Haven) | Rico Cilliers | CC0 1.0 | the pier's deck planks: the model's own planks images copied out of its .glb, height derived from Poly Haven's planks_ao map, drawn with parallax occlusion |
| `textures/models/modular_wooden_pier_planks_normal.webp` | [Modular Wooden Pier](https://polyhaven.com/a/modular_wooden_pier) (Poly Haven) | Rico Cilliers | CC0 1.0 | the pier's deck planks: the model's own planks images copied out of its .glb, height derived from Poly Haven's planks_ao map, drawn with parallax occlusion |
| `textures/models/modular_wooden_pier_planks_mr.webp` | [Modular Wooden Pier](https://polyhaven.com/a/modular_wooden_pier) (Poly Haven) | Rico Cilliers | CC0 1.0 | the pier's deck planks: the model's own planks images copied out of its .glb, height derived from Poly Haven's planks_ao map, drawn with parallax occlusion |
| `textures/models/modular_wooden_pier_planks_height.webp` | [Modular Wooden Pier](https://polyhaven.com/a/modular_wooden_pier) (Poly Haven) | Rico Cilliers | CC0 1.0 | the pier's deck planks: the model's own planks images copied out of its .glb, height derived from Poly Haven's planks_ao map, drawn with parallax occlusion |
| `materials/pier_planks.material.json` | [Modular Wooden Pier](https://polyhaven.com/a/modular_wooden_pier) (Poly Haven) | Rico Cilliers | CC0 1.0 | the pier's deck planks: the model's own planks images copied out of its .glb, height derived from Poly Haven's planks_ao map, drawn with parallax occlusion |
| `textures/models/dutch_ship_medium_hull_color.webp` | [Dutch Ship Medium](https://polyhaven.com/a/dutch_ship_medium) (Poly Haven) | James Ray Cock, Rico Cilliers, Nicolò Zubbini | CC0 1.0 | the Dutch ship's hull and deck planks: the model's own hull images copied out of its .glb, height derived from Poly Haven's hull_arm map, drawn with parallax occlusion |
| `textures/models/dutch_ship_medium_hull_normal.webp` | [Dutch Ship Medium](https://polyhaven.com/a/dutch_ship_medium) (Poly Haven) | James Ray Cock, Rico Cilliers, Nicolò Zubbini | CC0 1.0 | the Dutch ship's hull and deck planks: the model's own hull images copied out of its .glb, height derived from Poly Haven's hull_arm map, drawn with parallax occlusion |
| `textures/models/dutch_ship_medium_hull_mr.webp` | [Dutch Ship Medium](https://polyhaven.com/a/dutch_ship_medium) (Poly Haven) | James Ray Cock, Rico Cilliers, Nicolò Zubbini | CC0 1.0 | the Dutch ship's hull and deck planks: the model's own hull images copied out of its .glb, height derived from Poly Haven's hull_arm map, drawn with parallax occlusion |
| `textures/models/dutch_ship_medium_hull_height.webp` | [Dutch Ship Medium](https://polyhaven.com/a/dutch_ship_medium) (Poly Haven) | James Ray Cock, Rico Cilliers, Nicolò Zubbini | CC0 1.0 | the Dutch ship's hull and deck planks: the model's own hull images copied out of its .glb, height derived from Poly Haven's hull_arm map, drawn with parallax occlusion |
| `materials/ship_hull.material.json` | [Dutch Ship Medium](https://polyhaven.com/a/dutch_ship_medium) (Poly Haven) | James Ray Cock, Rico Cilliers, Nicolò Zubbini | CC0 1.0 | the Dutch ship's hull and deck planks: the model's own hull images copied out of its .glb, height derived from Poly Haven's hull_arm map, drawn with parallax occlusion |
| `models/makehuman_head.glb` | [MakeHuman base mesh hm08 and macro targets](https://github.com/makehumancommunity/makehuman/tree/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier), originally Manuel Bastioni | CC0 1.0 | station 4's bust: hm08 with the young male macro targets, cropped to head, neck and shoulder tops (8980 of the body's 26756 triangles, no decimation needed), UVs repacked into the skin atlas |
| `models/makehuman_head.glb.meta.json` | [MakeHuman base mesh hm08 and macro targets](https://github.com/makehumancommunity/makehuman/tree/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier), originally Manuel Bastioni | CC0 1.0 | import settings |
| `models/makehuman_eyes.glb` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | the eyes: the eye shader's eyeball mesh (pupil at UV 0.5, 0.5; iris edge 25.6° from it) fitted to the boxes of the high-poly eye proxy's cornea shells |
| `models/makehuman_eyes.glb.meta.json` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | import settings |
| `models/makehuman_eyebrows.glb` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | the eyebrow001 proxy fitted to the bust (192 triangles) |
| `models/makehuman_eyebrows.glb.meta.json` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | import settings |
| `models/makehuman_eyelashes.glb` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | the eyelashes02 proxy fitted to the bust (368 triangles) |
| `models/makehuman_eyelashes.glb.meta.json` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | import settings |
| `models/makehuman_hair.glb` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | the short02 hair cap proxy fitted to the bust (3344 triangles) |
| `models/makehuman_hair.glb.meta.json` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | import settings |
| `textures/makehuman/skin_color.jpg` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | young_caucasian_male skin: the bust's UV islands cut from the 2048² texture and repacked at full resolution into 1536² (JPG) |
| `textures/makehuman/iris.png` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | brown eye: the iris disc cut from brown_eye.png (centred on the measured pupil, edge at the limbus) |
| `textures/makehuman/sclera.png` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | brown eye: brown_eye.png's painted eyeball re-projected into the eyeball mesh's UVs (azimuthal about the pupil) |
| `textures/makehuman/eyebrows.webp` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | eyebrow001: colour and alpha, 512² WebP |
| `textures/makehuman/eyebrows_flow.png` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | eyebrow001: flow map (strand direction from the texture's structure tensor, RG) |
| `textures/makehuman/eyelashes.webp` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | eyelashes02: colour and alpha, 512² WebP |
| `textures/makehuman/eyelashes_flow.png` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | eyelashes02: flow map (strand direction from the texture's structure tensor, RG) |
| `textures/makehuman/hair.webp` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | short02 hair: colour and alpha, 1024² WebP |
| `textures/makehuman/hair_flow.png` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | short02 hair: flow map (strand direction from the texture's structure tensor, RG) |
| `textures/makehuman/hair_normal.webp` | [MakeHuman system assets (eyes, eyebrows, eyelashes, hair, skin)](http://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html) (MakeHuman) | MakeHuman Team (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | short02 hair: normal map, 1024² WebP |
<!-- prepare-assets:end -->
