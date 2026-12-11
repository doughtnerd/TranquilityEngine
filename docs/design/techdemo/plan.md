# Tech demo sample: "Golden Hour Harbour" (plan)

- **Status:** Plan, for the owner's review (2026-12-07)
- **Brief (owner, 2026-12-07):** one sample scene that is the engine's tech demo and shows every engine feature at the highest quality. The setting is a coastal village at golden hour. Art is CC0 (or CC-BY with attribution); built-in shapes and shader graphs fill gaps.
- **Where:** `samples/techdemo/` (ADR 0031: data plus `scripts/` importing `"myco"`; never imported from `src/`). Script types the editor tests need go through `src/editor/sampleTypes.ts`.
- **Rules that shape it:**
  - Components live on prefabs and scene data; scripts only toggle and tune them.
  - Navigation code is frozen. The demo uses navigation as it is, and navigation bugs are reported, not fixed.
  - Licences are recorded per file.
  - ADRs 0690 (lightmaps) and 0691 (skin, hair, eyes, parallax) are being built now. The plan uses them, and section 5 says what can be built before they land.

Status words below: **done** = built and seen working (in a browser or a sample). **partial** = built with listed gaps. **GPU?** = built and unit-tested, never run on a GPU. **building** = 0690/0691, in progress.

---

## 1. Feature inventory

Sources: `docs/architecture/implementation-status.md`, the decision table in `docs/README.md`, the 22 `src/plugins/*/manifest.ts`, `src/engine/index.ts` + `src/myco.ts`, and the `extends Component` list.

### 1.1 Rendering core
| Feature | What to author | Status |
|---|---|---|
| Babylon backend: WebGPU with WebGL2 fallback, frame graph (0075, 0244, 0693) | nothing (always on) | done |
| Cameras, viewports, effects per camera (0056, 0274) | `Camera` (perspective; `depth`, `viewportPosition/Size`) | done |
| Render textures, scene depth (0109, 0558) | `*.rendertexture.json`, `Camera.targetTexture`, a material sampling it | done (WebGPU orientation not verified) |
| Clustered point/spot lights (0079) | about 60 lantern `Light`s (point, no shadow) | done |
| Cascaded shadows, several cascaded lights (0053, 0110) | sun `Light` flagged `sun` (0393), tier `shadowCascades 4`, `cascadedLights 4` | done |
| Pipeline warm-up, load progress (0080, 0616) | scene `settings.preload`; loading screen reads `LoadProgress` | partial |
| Instancing, auto batches (0108, 0544) | material `"instancing": "thin"` on props, rocks, trees, pier modules | done |
| LOD at import, `LODGroup`, crossfade (0542) | model sidecar `lod`, `LODGroup` on scans/trees/ships, tier `lodCrossfade` | partial |
| CPU occlusion culling (0543) | sidecar `occluder`, `MeshRenderer.occlusion` roles (cliffs, houses = occluders), `Camera.occlusionCulling` | partial |
| ECS render scene (0545) | nothing (internal, stage 1 of 5) | partial |
| Quality tiers, auto detection, per-platform defaults (0050, 0055, 0322) | `project.json` `graphics` (section 3) | partial (tier `anisotropy` not applied by the backend) |
| Physical camera / auto exposure, physical light units (0686) | `PostProcessing.exposureMode: "automatic"`, `Light.unit` (lux / lumen / candela), Sky `physicalUnits` | GPU? |
| Motion vectors, TAA, motion blur (0685) | tier `antialias: "taa"`, `motionBlur`; `PostProcessing.motionBlur*` | partial (TAA seen in editor; no temporal upscaling) |

### 1.2 Lighting and GI
| Feature | What to author | Status |
|---|---|---|
| Environment / IBL (0053, 0113) | `Environment` (map = the procedural sky asset; optional 1k `.hdr`) | done |
| Reflection probes, blending, baking (0054, 0110) | `ReflectionProbe` boxes (tavern bar, curio shop, pier cabin), `refresh: "baked"` | done (look not verified) |
| Light probe volumes (0687 §1) | `LightProbeVolume` (tavern, market, yard), Inspector **Bake light probes** → `.lpv` | GPU? |
| SSR, SSGI (0687 §2–3) | tier `ssr`, `ssgi` | GPU? |
| Area lights, IES, PCSS, contact shadows (0688) | `Light` type `area` (`width/height`), `iesProfile` (`ies` assets), `shadowQuality`, `lightSize`/`sourceRadius`, `contactShadows` | done |
| Lightmaps (0690) | `MeshRenderer.contributeGI`, `lightmapScale`; `Light.bakeMode`; scene Lightmapping settings; model sidecar `lightmapUVs`; `<scene>.lightmaps/` | partial (M8: the tavern and the market fronts baked headless by `tools/bake-lightmaps.mjs` through the panel's orchestration and committed; GPU?) |
| Volumetric light | `Light.volumetricIntensity` (0675) | partly done |

### 1.3 Materials and shaders
| Feature | What to author | Status |
|---|---|---|
| `lit` / `unlit` / `physical` (clear coat, sheen, transmission, iridescence, anisotropy) (0043, 0052, 0118) | `*.material.json` per surface | done |
| Material slots, variants, runtime properties, script material API (0089, 0049, 0107, 0118) | glTF slots; `MeshRenderer.setMaterialProperty` from scripts | done |
| Shader graphs, sub-graphs, custom functions, Quality Branch node (0046–0048, 0050) | `*.shadergraph.json` (wind sway, sail flutter, flag cloth, neon sign, lighthouse lens) | done / partial (0048) |
| Hand-written shaders, keywords, variants (0106) | one `*.shader` (the arcade screen's CRT scanline look) | partial |
| Parallax occlusion (0691 §1) | `heightMap`, `heightScale`, `parallax: "occlusion"` (cobbles, bricks, plaster, roof tiles, pier planks, ship hull, curio shop tiles) | GPU? (M9) |
| Skin, hair, eye (0691 §2–4) | `skin`, `hair`, `eye` materials (or graph targets) on the close-up character | GPU? (M9: on station 4's material study until the head is chosen) |
| glTF import (Draco, meshopt, KTX2, KHR material extensions) (0088) | Poly Haven / Khronos `.gltf` + sidecars | partial (skins and animations come through the animation import) |

### 1.4 Post-processing
| Feature | What to author | Status |
|---|---|---|
| Bloom, AO, DoF, tone mapping (AgX / ACES / neutral), LUTs, vignette, chromatic aberration (0051, 0111) | `PostProcessing` on each camera; a warm golden-hour `.cube` LUT made by a tool script | done |
| Auto exposure (0686), TAA / motion blur (0685) | see 1.1 | GPU? / partial |

### 1.5 Sky, fog, weather
| Feature | What to author | Status |
|---|---|---|
| Procedural sky, sun and moon, stars (0112, 0114, 0493, 0539) | `golden-hour.sky.json` (sun elevation about 11°, west), `Sky` | partial |
| Volumetric clouds (0689 §1) | sky cloud layers with `type: "volumetric"`, `bottom/top`, `cloudType`; tier `volumetricClouds` | GPU? (no per-pixel cloud shadow in PBR yet) |
| Height fog, fog volumes (0071, 0110, 0672) | `Fog` (exponential height), `FogVolume` (sea mist banks, tavern haze) | done |
| Volumetric fog (froxels), fog shader graphs, sampling (0675–0677) | `Fog` volumetric settings + a `fog` graph target (drifting noise); tier `volumetricFog` | partly done |
| Rain (pirates' `weather.ts` pattern) | not used: the sky stays clear for golden hour; distant squall FogVolume only | — |

### 1.6 Water
| Feature | What to author | Status |
|---|---|---|
| Gerstner surfaces, water shader graph (0072, 0664) | `WaterSurface` with the default ocean graph, tuned for a calm bay | done |
| Buoyancy (0072) | `Buoyancy` + `RigidBody` on buoys, floating crates, rowboat | done |
| Wakes: GPU wake field, hull footprints (0459, 0665) | `WaterWake` with `footprint` images baked in the Inspector | partial (no footprint images for `WaterDisturber`) |
| Water reacts: colliders press it, depth-map surf, impact spray (0663) | baked shoreline depth map, `WaterDisturber` (oars, diving gull, dropped crate) | done (bursts not checked by eye) |

### 1.7 Terrain
| Feature | What to author | Status |
|---|---|---|
| Terrain plugin: heightmap, quadtree LOD, 8-layer splat, triplanar, sculpt/paint tools (0689 §2) | `bay.terrain` (heightmap png made by `tools/terrain.mjs`, then hand-sculpted), `Terrain`, `TerrainCollider`; tier `terrainDetail` | partial |

### 1.8 Particles and VFX
| Feature | What to author | Status |
|---|---|---|
| Particle graphs, GPU kernels, sub-graphs, custom blocks (0057, 0060, 0094, 0095, 0251) | `*.particles.json` (chimney smoke, forge sparks, grill steam, sea spray, dust motes, gull feathers, fireflies at the finale) | partial |
| Soft particles, depth collisions, trails, sorting (0096, 0126) | sparks collide with cobbles and leave kernel trails | partial |
| Effect types: distance / visibility / instance culling (0671); half-resolution outputs (0673) | `ambient` effect type for smoke and dust; `halfRes` for the big smoke | done |
| Volumetric-fog particle output (0675) | a `volumetricFog` output on the chimney smoke | partly done (GPU copy pass not verified) |

### 1.9 Decals and lines
| Feature | What to author | Status |
|---|---|---|
| Decals (0395, 0662) | `DecalProjector` (puddles, tar, posters, chalk menu, moss) using ambientCG `Leaking*` and `Rust001`; the `Decals` pool for scorch marks spawned by the forge | done |
| Line and trail renderers (0396) | `LineRenderer` (mooring ropes, bunting, washing lines), `TrailRenderer` (gulls, the lighthouse keeper's thrown lantern) | done |

### 1.10 2D (shown on the arcade screen)
| Feature | What to author | Status |
|---|---|---|
| Sprites, batching, secondary textures (normal maps), outlines (0186, 0414, 0450) | `SpriteRenderer` with normal-map secondaries | done; M6 built (sheets with normal maps and outlines; the look unchecked on a GPU) |
| Tilemaps: tilesets, auto-tiling, animated tiles, variants, Y-sort, parallax layers (0103, 0136, 0400, 0437, 0440, 0441) | `harbour-runner.tilemap` with water tiles animated, a parallax sky layer | partial; M6 built (`levels/harbour.tileset.json`: the sea auto-tiled with animated, weighted variants; parallax sky and skyline layers; a Y-sorted actors layer) |
| Tiled / LDtk import (0438) | the level authored in LDtk and imported once (shows the importer) | done; M6 built (`levels/harbour-runner.ldtk` through `parseLdtkProject` + `writeNative`; sorting layers set afterwards, build log M6) |
| 2D lights and shadows (0399, 0413, 0415) | `Light2D` (global, point, freeform, sprite), `ShadowCaster2D`, `CompositeShadowCaster2D` on the tile walls | done; M6 built (the look unchecked on a GPU) |
| 2D physics, one-way platforms, `CharacterController2D` (0005, 0105, 0444) | the runner character and crates | done; M6 built, headless-tested |
| 2D skeletal animation, sprite flipbooks (0372 sprites) | `Skeleton2D` gull enemy; flipbook runner | partial; M6 built (wing beat and flipbook headless-tested; bone axes unchecked by eye) |
| Pixel-perfect camera (0108) | `Camera.pixelPerfect` on the mini-scene's orthographic camera | done; M6 built (480×270 render texture on a hand-written CRT shader; GPU?) |
| `Decal2D` | splat decals in the mini-game | done; M6 built (`Decal2D` in the prefab, `Decals.stamp` at run time) |

### 1.11 Game UI (Svelte on the UI core)
| Feature | What to author | Status |
|---|---|---|
| Svelte UI, screen stack, actions, focus navigation (0423, 0668, 0340) | `ui/Title.svelte`, `Pause.svelte`, `Settings.svelte`, `Caption.svelte`, `Credits.svelte`, `Loading.svelte`; `UIView` + `UIScreens` | done |
| Form controls, CSS filters / transforms / animation, SVG, video, `will-change` layers (0428, 0430, 0422, 0666) | settings sliders and selects; a blurred backdrop (`backdrop`/`filter`); an SVG compass; an intro video `UIVideo` (optional) | partial (M7a: sliders, selects, checkboxes, a frosted-glass backdrop, the SVG compass; no intro video) |
| World-space UI (`UIView` space `"world"`) | a brass plaque at each station | done (M7a: a plaque per built station; GPU?) |
| UI preferences (reduced motion, contrast) (0431) | Settings > Accessibility | built (M7a: Settings > Accessibility) |

### 1.12 Audio (engine-owned Rust core)
| Feature | What to author | Status |
|---|---|---|
| Audio core in an AudioWorklet, mixer buses, live mix (0157, 0097, 0171) | `audio.json` buses: Master > Music, Ambience, SFX, Voice, UI; a dialogue duck | partial (M1–M5 parts built; M7a: the Voice bus ducks Music and Ambience) |
| Spatial audio: HRTF, attenuation curves, zones, occluders, reverb zones (0162, 0347) | `AudioSource` (spatial), `AudioListener` on the camera, `AudioZone` (shoreline wash along the beach), `AudioOccluder` on tavern walls, `AudioReverbZone` (tavern, cellar, under the pier) | partial |
| Playlists: random/sequence, blends, fades (0343, 0350) | gull calls, footsteps per surface, crowd murmur | partly done |
| Interactive music: segments, transitions, stems, beat clock (0166) | `music/harbour.music.json`: Exterior, Market, Tavern (diegetic fiddle), Finale stems | M4 complete (owner, 2026-11-12); M7a: `music/harbour.playlist.json`, a Switch playlist (the `.music.json` file was retired by ADR 0343), generated stems |
| Sound generators (0360) | arcade bleeps synthesised live | partly done |
| Dynamic dialogue, localised VO (0355, 0354) | villager barks chosen by context ("player near stall", "it's late") | partly done |
| Per-platform encoding at export (0351) | sources as `.ogg`/`.flac`; export encodes | partly done |

### 1.13 Animation
| Feature | What to author | Status |
|---|---|---|
| Rust/wasm animation core, GPU skinning, compression (0370, 0371) | skinned villagers (glTF import → clips) | partial |
| Animator graphs: blend spaces, state machines, layers, masks, sync, slots (0372) | `villager.animgraph.json` (idle / walk / talk / wave), `fisherman.animgraph.json` (breathing, blink, glance) | partial |
| IK and aim nodes (`twoBoneIk`, `lookAt`, `aim`) | villagers look at the camera; the fisherman's hands on his pipe | partial |
| Retargeting (bone maps, `RetargetPanel`) | Quaternius clips retargeted onto the fisherman's rig | partial |
| Root motion, `BoneAttachment` (0638) | the fisherman's pipe and hat attached to bones | partial |
| Timelines (`TimelineDirector`: property, activation, audio, control, event, marker, subclip tracks) | `flythrough.timeline.json`, `finale.timeline.json` | partial (M7a: both timelines built; event keys aren't delivered yet, so caption cues are activation tracks) |
| Tweens (0424) | lighthouse beam rotation, UI cards | partial (M7b: the lens turns on a looping tween, headless-tested) |
| Morph targets | the fisherman's blink and jaw (if the chosen head has blend shapes) | partial |

### 1.14 Physics (Rapier)
| Feature | What to author | Status |
|---|---|---|
| 3D bodies, colliders (box, sphere, capsule, mesh, terrain), layers, queries, events (0045, 0093, 0464, 0571) | `RigidBody`, colliders, `TriggerEvents` (the yard bell) | partial |
| Joints: hinge, ball (swing, drive), fixed, slider, spring, rope, axis (0092, 0375) | the cargo crane (hinge + rope), a swinging net (ball), a gangplank (hinge), a sliding hatch (slider), fender springs | done |
| Character controller (0091) | the free-roam walker | done |
| Ragdoll and powered ragdoll, get-up (0375) | `Ragdoll` on a villager knocked over by the crane's net, who gets up | partial |

### 1.15 Navigation (frozen: used as it is)
| Feature | What to author | Status |
|---|---|---|
| Navmesh bake, agents, groups, avoidance, obstacles, gates, cost and modifier volumes, flow goals (0065, 0066, 0070) | `NavSurface` over the village, `NavAgent` villagers, `NavGroup` (a family walking together), `NavObstacle` (carts), `NavCostVolume` (avoid the wet pier), `NavGate` (the tavern door) | done |

### 1.16 Input
| Feature | What to author | Status |
|---|---|---|
| Action sets as assets, contexts, triggers, profiles, rebinding, glyphs, gamepads (0336–0340, 0433, 0335) | `input/techdemo.actions.json`; `InputContext` nodes: FreeRoam, Menu, Arcade, Cinematic; Settings > Controls rebinding; glyph prompts | done (M7a: the tour's action set, FreeRoam and Cinematic contexts, Settings > Controls rebinding; Arcade is M6) |
| Local players (0338) | optional split-screen in free roam (section 2, station 12) | done (M7b: split-screen not built, see the build log) |

### 1.17 Camera
| Feature | What to author | Status |
|---|---|---|
| Camera shake impulses and noise (0436) | `CameraShake` on the cameras, `ShakeImpulseSource` on the crane drop and the cannon salute | done |
| Cinematics | `TimelineDirector` driving camera transforms and cuts (activation tracks), DoF focus tracks | partial (M7a: built, headless-tested; GPU?) |
| Camera rays and screen points (0073) | picking stations, in-world "inspect" clicks | done |

### 1.18 Networking and lobby
| Feature | What to author | Status |
|---|---|---|
| Netcode: replication, prediction, interest, snapshots, in-page links (0033, 0100–0102, 0121) | **shown, small:** a "regatta" of two sailboats simulated in a server World and seen through a client World over an in-page link (0102). The harbour master's board toggles link conditions (latency, loss) so prediction and interpolation are visible | partial (M7b: built and headless-tested; no game-code call changes a running link's conditions, so the board recreates the client World) |
| Lobbies, matchmaking, room codes, dedicated server (0068, 0404, 0323) | **skipped, with reason:** they need a lobby or server process, and the demo must run as a static web build. King of Pirates already shows them; the station's plaque points to it | done (shown elsewhere) |

### 1.19 Localisation and subtitles
| Feature | What to author | Status |
|---|---|---|
| `Locale`, `t()`, string tables, plurals, fallbacks (0356, 0391) | `strings/en.json`, `strings/fr.json`, `strings/de.json`; every caption and UI string by key | partly done (M7a: every UI string and caption by key in en/fr/de) |
| Subtitles plugin (0357) | `SubtitleDisplay` on the UI root; playlist captions on barks and the fisherman's line | partly done |

### 1.20 Debug and profiling
| Feature | What to author | Status |
|---|---|---|
| Debug link: a running build connects to the editor's profiler (0376, 0379, 0403) | nothing in data. The README says how to connect an exported build | partial (M7b: the harbour board says how; README in M10) |
| Editor views: overdraw (0674), LOD colouring (0542), lightmap texel density (0690), navigation debug draw | used while authoring; listed on the "Under the hood" caption | done / building |
| In-demo stats overlay | `ui/Stats.svelte` (F3): frame time from `Time`, active tier from `Graphics.tier`, station features | built in M7a (GPU?) |
| Plugin "diagnostics" contribution point | not built (owner's direction, no accepted ADR) | — |

### 1.21 Scripting and core
| Feature | What to author | Status |
|---|---|---|
| `GameBehavior` scripts, `Waits`, messages (0018, 0303) | `scripts/behaviors/*.ts` (toggle and tune only) | done |
| Class systems, update groups, typed queries, `any`/`none`, data components, refs, world services (0678–0684, 0680) | `scripts/systems/stations.ts` (a `StationSystem` over `Station` data components), `scripts/systems/lanterns.ts` | done / partial (0680); M7a: `StationSystem`, music, stats and screen-cue systems |
| Worlds, bootstraps (0032, 0256) | `bootstrap.worlds`: Main; RegattaServer + RegattaClient (in-page) | partial (M7b: in `project.json` with four client templates, headless-tested) |
| Storage (0317) | settings and last station saved | done (M7a: settings and last station) |
| Game builds: web and desktop (0041, 0090) | `npm run export -- samples/techdemo --target web|desktop` | done |

---

## 2. Scene design

### 2.1 Layout
The bay opens to the **west**, so the setting sun sits over the open sea and lights the village's west-facing fronts. North-up plan, about 600 × 400 m, playable core about 200 × 150 m:

```
          N headland: lighthouse (9) ── clifftop meadow (10)
   ~~~~~~ \                                    village slope (houses, terrain)
 open sea  \  moored dutch_ship ~ wakes (2)     market square (6) ── curio shop (11)
  (sun) ~~~ \______ pier (3) ── fisherman (4)       │
 ~~~~~~~~~~~~ bay ~~~~~ |      cargo yard (5) ── tavern (7) + arcade (8)
   ~~~~~~ /  buoys,     beach / surf          harbour master's office (12)
          / sea markers
          S headland: coastal_cliff scans, sea stacks
```

- **Bay and cliffs:** terrain for the slopes, the beach and the seabed shelf, which feeds the water depth map. `coastal_cliff_01/02` and `coast_rocks_*` scans sit on the headlands and as sea stacks, because the terrain can't make overhangs.
- **Village:** about 12 houses blocked out from built-in shapes. They use ambientCG plaster, bricks and roofing-tile materials with POM, and each is an occluder. Lanterns and street lamps (`street_lamp_01`, `Lantern_01`) make the clustered light field.
- **Route:** stations 1–13 in order. The fly-through (about 3 min) follows the route. Free roam starts at the pier foot.

### 2.2 Stations
Each station is a prefab (`prefabs/stations/<name>.prefab.json`) holding its components, a world-space plaque and a `Station` data component (id, caption key, feature keys). The station system toggles the station's heavy parts by distance, such as particles, the regatta Worlds and the arcade camera.

| # | Place | Features shown | Components and settings |
|---|---|---|---|
| 0 | **Title** (high wide shot over the bay) | sky, clouds, water, UI, music | `UIView` Title screen, `UIScreens`, Exterior music segment, load progress |
| 1 | **Bay overview** | procedural sky at golden hour, volumetric clouds, sun + cascades, height and volumetric fog, aerial distance, terrain, LOD + occlusion of the far village, auto exposure | `Sky`, `Environment`, `Light` (sun, `unit: "lux"`), `Fog` (volumetric), `FogVolume` mist banks, `Terrain`, `LODGroup`s, `PostProcessing` (auto exposure, bloom, LUT) |
| 2 | **Boats on the water** | Gerstner water, shoreline surf from the depth map, GPU wakes with hull footprints, buoyancy, impact spray, sail and flag shader graphs | `WaterSurface`; `dutch_ship_medium` moored, `ship_pinnace` sailing a spline (scripted speed) with `WaterWake` (footprint baked); `Buoyancy` on `ocean_buoy`, `lateral_sea_marker`, `lifebuoy`, crates; `WaterDisturber` (gull dive); spray particles |
| 3 | **Pier** | instanced modular pier, ropes and bunting, decals, lanterns (clustered lights), trails, spatial audio | `modular_wooden_pier` (thin instancing), `LineRenderer` ropes, `DecalProjector` (tar, wet planks), `Light` points, `TrailRenderer` gulls, `AudioSource` creaks, `AudioReverbZone` under the pier |
| 4 | **Fisherman close-up** (pier's end, the sun behind him) | skin (scattering, translucent ears), hair cards (two highlights, backlit glow), eyes (refraction, limbal ring), DoF, PCSS, contact shadows, IK glance, subtitles + VO | character prefab: `SkinnedMeshRenderer` with `skin`/`hair`/`eye` materials, `Animator` (`lookAt` to the camera), `BoneAttachment` (`fishermans_hat`, pipe), a fill `Light` area, `contactShadows`; `PostProcessing.depthOfField` driven by a timeline track |
| 5 | **Cargo yard** | rigid bodies, every 3D joint, ragdoll get-up, trigger events, camera shake, character controller (free roam), mesh/terrain colliders | crates (`wooden_crate_01/02`), barrels (`Barrel_01`, `wooden_barrels_01`), crane (`HingeJoint`, `RopeJoint`), net (`BallJoint` with drive), gangplank (`HingeJoint`), hatch (`SliderJoint`), fenders (`SpringJoint`), `Ragdoll` villager, bell `TriggerEvents` + `AudioSource`, `ShakeImpulseSource` |
| 6 | **Market square** | particles (smoke, sparks with collisions and trails, steam, dust), decals, POM cobbles, sheen awnings, NPCs on navigation, Animator graphs + IK, crowd audio, dynamic-dialogue barks with subtitles in three languages | stalls (blocked out + `wicker_basket_01/02`, `food_apple_01`, `lemon`, `bananas`, `wooden_bowl_01`), `ParticleSystem` ×5 (effect types `ambient`/`burst`), `DecalProjector`s, cobbles (`PavingStones*` + POM), `NavSurface`/`NavAgent`/`NavGroup`/`NavObstacle`/`NavCostVolume`, `Animator`, `AudioZone` crowd, dialogue barks |
| 7 | **Tavern** (door → interior) | exposure adapting at the door, lightmaps (directional), light probe volume for moving things, reflection probe on the bar, area window light, IES wall lamps, god rays through the window (volumetric), SSR on the polished floor, SSGI, AO, occluded and reverberant audio, diegetic music | interior meshes with `contributeGI`, the sun `bakeMode: "mixed"`, lamps `baked`/`mixed`; `LightProbeVolume` (`refresh: "baked"`), `ReflectionProbe` (`baked`), `Light` area (window), `Light` spot + `iesProfile`, `FogVolume` haze, `AudioReverbZone`, `AudioOccluder` walls, the Tavern music segment, `NavGate` on the door; props `round_wooden_table_01`, `wooden_stool_01`, `wine_barrel_01`, `wine_bottles_01`, `lantern_chandelier_01`, `dartboard`, `wooden_bookshelf_worn` |
| 8 | **Arcade cabinet** (tavern back room) | a 2D mini-game ("Harbour Runner") drawn by a second camera into a render texture on the cabinet screen: sprites with normal maps, tilemap (LDtk import, animated water tiles, parallax), 2D lights + shadows, 2D physics, `Skeleton2D`, pixel-perfect camera, hand-written CRT shader, sound generators. Playable in free roam (the Arcade input context) | `arcade.rendertexture.json` (480 × 270); the mini-scene subtree (orthographic `Camera` with `targetTexture`, `pixelPerfect`), `Tilemap`, `SpriteRenderer`, `Light2D`, `ShadowCaster2D`, `CompositeShadowCaster2D`, `RigidBody2D`, `CharacterController2D`, `Skeleton2D`, `Decal2D`; cabinet screen material = `crt.shader` sampling the texture (emissive, so it lights the room through SSGI) |
| 9 | **Lighthouse** (north headland) | volumetric beam (spot with volumetric intensity), rotating lens (transmission + iridescence), fog volume at the cliff, wind particles, cloud shadows (when 0689 adds them) | `Light` spot (`volumetricIntensity`, `shadowQuality: "high"`), lens material `physical` (transmission, iridescence), tween rotation, `FogVolume`, `CameraShake` noise in the wind |
| 10 | **Clifftop meadow** | terrain splats + triplanar cliffs, instanced trees with LOD crossfade, occlusion behind the headland, wind shader graph | `Terrain` layers (`Grass004`, `Ground054`, `Rock064`, `Ground037`), `island_tree_01/02` (`LODGroup`, thin instancing), wind graph (Quality Branch: simpler sway on Low) |
| 11 | **Curio shop window** | material gallery: clear coat, sheen, transmission, iridescence, anisotropy, POM, shader graphs, Khronos sample models | Khronos glTF sample models (licence per model, section 4.3), `marble_bust_01`, `brass_vase_0*`, `seadogs_compass`, `treasure_chest`; `ReflectionProbe` |
| 12 | **Harbour master's office** | networking (in-page regatta with link-condition toggles), local split-screen (optional), input rebinding prompt, debug-link instructions, stats overlay | board UI (`UIView` world), RegattaServer/RegattaClient Worlds with `Replicated` sailboats, `Interest`; split-screen = two `Camera` viewports + `InputPlayers` |
| 13 | **Finale** | camera pull-back at dusk: lights come on in sequence, the lighthouse beam sweeps, fireflies, Finale music stem, credits | `finale.timeline.json` (activation tracks on lantern groups, audio track, marker → Credits screen) |

**One golden hour, not a day cycle.** Lightmaps bake for a fixed sun. The finale dims the sky a little (sun intensity and exposure compensation keys). It doesn't move the sun, so baked indirect light stays plausible. The sun is `mixed`, so direct light and shadows stay real-time.

### 2.3 Modes and flow
- **Fly-through:** `TimelineDirector` on `Cinematics` plays `flythrough.timeline.json`. It has camera transform tracks, cuts (activation of shot cameras), DoF focus, caption markers (event track → the caption card) and audio stingers. The Cinematic input context lets the player skip or pause.
- **Free roam:** `CharacterController` walker (first person, with a third-person toggle). Captions appear when the player is near a station's plaque. Teleport from the pause menu's station list.
- **UI:**
  - Screens: Title (Watch tour / Explore / Settings / Credits), Loading (progress), Pause (resume, stations, settings, quit).
  - Settings tabs: Graphics (tier select + per-effect toggles bound to tier fields), Audio (bus sliders), Language (en/fr/de), Controls (rebind), Accessibility (subtitles size and background, reduced motion).
  - Captions show the station's name, its feature list and its ADR numbers.
  - Subtitles go through `SubtitleDisplay`.
- **Audio:**
  - Ambience: sea wash as a beach `AudioZone`, gulls as a random playlist from spatial sources, wind on the headlands, a crowd in the market.
  - Interactive music changes segment by station (Exterior → Market → Tavern (diegetic, spatial) → Finale).
  - The Voice bus ducks Music and Ambience.
  - Reverb zones in the tavern and under the pier. Occluders on the tavern walls muffle the outside.

---

## 3. Quality settings

The demo ships the four default tiers and adds a **Cinematic** tier above Ultra. Settings in `project.json`: `graphics.defaultTier: "Ultra"`, `platformDefaults: { desktop: "Cinematic", web: "Ultra", mobile: "High" }`, `autoDetect: false`. The demo asks for the top tier; the settings menu lowers it.

| Field | Ultra (engine default) | Cinematic (demo) | Note |
|---|---|---|---|
| `renderScale` | 1 | 1 | native, as in Unreal's Epic and Cinematic scalability; supersampling at 1.25 and 1.5 cost 1.6× and 2.25× the pixels and dropped a 3440×1440 screen to 6 fps (build log 2026-12-11) |
| `antialias` | taa | taa | |
| `shadows` / `shadowCascades` / `cascadedLights` / `shadowDistance` | ultra / 4 / 4 / 120 | ultra / 4 / 4 / 250 | sun and lighthouse cascaded |
| `softShadows` / `contactShadows` | on / on | on / on | PCSS |
| `areaLights` | 16 | 16 | the tavern uses 4 |
| `anisotropy` | 16 | 16 | **gap:** not applied by the Babylon backend |
| `shaderLevel` | high | high | |
| `postProcessing` / `bloom` / `depthOfField` / `motionBlur` | on | on | |
| `ambientOcclusion` | high | ultra | |
| `ssr` / `ssgi` | high / medium | high / high | |
| `reflectionProbes` | high (512) | high | |
| `volumetricFog` / `volumetricClouds` | high / high | high / high | |
| `particles` / `halfResParticles` | high / off | high / off | |
| `water` / `terrainDetail` | high / high | high / high | |
| `lodBias` / `lodFirstLevel` / `lodCrossfade` | 1.5 / 0 / on | 2.0 / 0 / on | |
| `occlusionBuffer` / `occluderBudget` | high / 20000 | high / 40000 | |
| `lights2D` | high | high | arcade |
| `parallaxSteps` (0691) | 32 | 64 | set (M9); Low 0, Medium 8, High 16 |
| `subsurface` (0691; the plan's `sssSamples`) | high (32 samples) | high | set (M9); Low off, Medium low, High medium |

Per-scene and per-component settings at maximum:
- **PostProcessing:** `exposureMode: "automatic"` with tuned min/max EV and adaptation, AgX tone mapping, the golden-hour LUT, a light vignette.
- **Fog:** `volumetricSampling` at its best choice.
- **Lights:** `shadowQuality: "high"`.
- **Lightmapping:** `texelsPerUnit` 40 in the tavern (20 elsewhere), `samples` 1024, `bounces` 4, `directional` on, `denoise` on. *As built (M8):* 20 texels per metre with `lightmapScale` per renderer (tavern floor 1.5, ceiling 0.6, plinth and roof 0.5; houses 0.25, their plinths 0.15; the square 0.25), 256 samples, 4 bounces: the single-threaded wasm baker makes 1024 samples a multi-hour bake (build log, M8).
- **Probe volumes:** `bounces` 3.

**Measure before committing to Cinematic.** Ultra measured 26–33 FPS in Pirates' scenes (ADR 0665's table), and this scene is heavier. The plan targets 30 FPS at 1080p Ultra on the reference desktop GPU. Cinematic is a "screenshots and recordings" tier, labelled as such in Settings.

---

## 4. Assets

### 4.1 Per place (Poly Haven CC0 unless noted)
The 19 models marked † are already downloaded at 1k (in the session scratchpad, not in the repo). Names without † are suggested from Poly Haven's list (checked 2026-12-07).

| Place | Models | Textures (ambientCG CC0, 1k) |
|---|---|---|
| Bay, cliffs | coastal_cliff_01 †, coastal_cliff_02, coast_rocks_01 †, coast_land_rocks_02 †, coast_rocks_02/03, sand_rocks_small_01 | terrain layers Ground054 (sand), Rock064, Grass004, Ground037 (mossy) |
| Water | ocean_buoy †, lateral_sea_marker †, lifebuoy † | — |
| Boats | dutch_ship_medium †, ship_pinnace †, cannon_01 (salute) | — |
| Pier, yard | modular_wooden_pier †, wooden_crate_01 †, wooden_crate_02, Barrel_01 †, wooden_barrels_01 †, barrel_03, old_military_crate, wooden_bucket_01, ladder_sectioned_01, Lantern_01 † | Planks037A (POM deck), Rope001, Net002A |
| Fisherman | fishermans_hat †, the head (4.4) | — |
| Market | wicker_basket_01 †, wicker_basket_02, food_apple_01 †, lemon †, bananas, food_lime_01, wooden_bowl_01, carved_wooden_plate, jug_01, painted_wooden_bench, street_lamp_01 †, street_lamp_02 | PavingStones151 (POM cobbles), Fabric085 (sheen awnings), Leaking012A + Rust001 (decals) |
| Village houses | built-in shapes | Plaster001, PaintedPlaster017, Bricks105, RoofingTiles013A (POM), Wood098 (beams, doors) |
| Tavern | round_wooden_table_01, wooden_stool_01/02, wine_barrel_01, wine_bottles_01, lantern_chandelier_01, wooden_candlestick, dartboard, wooden_bookshelf_worn, mantel_clock_01, brass_candleholders, chess_set | WoodFloor043 (floor, SSR), Bricks113A (fireplace) |
| Arcade | built-in cabinet + shader graph; 2D sprites and tiles drawn by `tools/sprites.mjs` (seeded, no licence, as Pirates' generator does) | — |
| Lighthouse | built-in cylinder tower, `caged_hanging_light`, `signal_flashlight` | Plaster007, Metal049A |
| Meadow | island_tree_01 †, island_tree_02/03, tree_stump_01, flower_gazania, grass_medium_01 | — |
| Curio shop | marble_bust_01 †, brass_vase_01..04, seadogs_compass, treasure_chest, lambis_shell, bronze_whale_statue, ceramic_vase_01 | Marble012 |
| Harbour office | vintage_radio_transceiver, wall_clock, binder_notebook | — |
| Sky / IBL | procedural sky (no file). Optional 1k HDR for the curio shop's probe and the editor preview: `small_harbour_sunset` or `belfast_sunset_puresky` | — |

Built-in shapes and shader graphs fill the gaps: houses, lighthouse tower, stall frames, cabinet, sail and flag cloth.

### 4.2 People and animation
- **Villagers (NPCs, ragdoll):** Quaternius' CC0 animated characters with the Universal Animation Library (CC0). Confirm the licence on download.
- **Fallbacks:** Khronos `CesiumMan` (CC-BY 4.0) or `Fox` (model CC0, rig and animation CC-BY 4.0).
- **IES profiles:** made by `tools/ies.mjs` (LM-63 text, procedural), so no manufacturer licence applies.
- **Audio:**
  - Freesound CC0-only clips (sea wash, gulls, crowd, wood creak, rope, bell, forge), plus generated clips (`tools/audio.mjs`) where none fit.
  - Music: CC0 pieces with stems (OpenGameArt CC0 filter), or commissioned. Owner to choose.
  - Every source file's origin goes in `LICENSES.md`.

### 4.3 Khronos glTF sample models (curio shop)
Use only models whose `metadata` lists CC0 or CC-BY 4.0, and check each one in `glTF-Sample-Assets` at download. Candidates:
- `FlightHelmet` (CC0)
- `SheenChair`, `AnisotropyBarnLamp`, `IridescenceLamp`, `MosquitoInAmber` (transmission), `GlassVaseFlowers`, `DragonAttenuation`: licence per model, mostly CC-BY 4.0. Attribution goes in the credits screen and `LICENSES.md`.

### 4.4 The close-up head (chosen: B, MakeHuman)
**Status (2026-12-07, M9b):** the owner chose B. Station 4 shows a MakeHuman head and shoulders built from the CC0 hm08 base mesh, two macro targets and the system assets pack (eyes, eyebrows, eyelashes, the `short02` hair cap, the young caucasian male skin) by `tools/prepare-assets.mjs --only makehuman` (`tools/makehuman.mjs`); `tools/materials.mjs` bakes its curvature, thickness, specular and pore normal maps. The marble bust placeholder (D) is gone from station 4 (the curio shop keeps its `marble_bust_01`). Not rigged in the sample (a static bust). See the build log, M9b. The options as weighed:

| Option | Licence | Skin / hair / eyes | Effort | Notes |
|---|---|---|---|---|
| **A. Lee Perry-Smith head scan** (Infinite-Realities; the three.js example asset) | CC-BY 3.0 (attribution) | real pore-level normal map and diffuse; no separate eyeballs or hair | add eyeballs (built-in sphere + `eye` material) and hair cards (hand-made in a tool script or MakeHuman cards) | best skin; neutral expression, no rig: animate with bone-free head sway only |
| **B. MakeHuman / MPFB2 export** | CC0 (MakeHuman's licence for exported models) | full head with eyeballs, brows, lashes, hair-card proxies, rigged body | low: export, retarget clips | skin textures are less detailed; add a tiling ambientCG-style micro-normal. The only option that is complete and CC0 |
| **C. Stylised procedural head** (built-in shapes + shader graph) | none needed | stylised | medium | weakest showcase of 0691's realism |
| **D. `marble_bust_01` stand-in** (framed as a "living statue" art piece) | CC0, downloaded | skin material on a bust; painted eyes swapped for `eye` spheres; no hair | lowest | good placeholder for milestones before the choice |

**Recommendation:** B for the shipped demo (complete, CC0, rigged, hair and eyes included). Use D as the placeholder until then. Use A if the owner wants the best skin and accepts CC-BY.

Excluded:
- MetaHuman: its licence limits use to Unreal Engine.
- Digital Emily and the ICT heads: non-commercial licences.
- Mixamo characters: their licence doesn't allow redistributing them as files.

### 4.5 Size budget (whole sample ≤ about 60 MB)
The raw downloads are about 205 MB: about 144 MB of geometry and about 62 MB of 1k JPGs. The scans dominate (island_tree_01 59 MB, coast_land_rocks_02 36 MB, coast_rocks_01 19 MB, coastal_cliff_01 13 MB, as `.bin`).

| Group | Budget | How |
|---|---|---|
| Geometry | 10 MB | Decimate scans offline (cliffs and rocks 60–120k triangles, trees 40k). Compress with `EXT_meshopt_compression` (`gltfpack -cc -si`), which the importer decodes through three's meshopt decoder. Draco (`KHR_draco_mesh_compression`, `models/draco.ts`, pure-JS in-thread decoder) is the alternative; meshopt is preferred because it decodes faster and simplifies in the same tool. The import LOD (0542) builds the lower levels from the decimated LOD0 |
| Textures | 26 MB | Heroes (cliffs, ships, pier, character, tiling materials) at 1k JPG with packed ARM. Small props at 512. Share materials. KTX2 only where it ends up smaller |
| Audio | 8 MB | `.ogg` sources (music stems the largest part) |
| Lightmaps + probes | 5 MB | 1024 atlases, RGBD PNG + directional; `.lpv` volumes |
| Terrain | 2 MB | 513² 16-bit heightmap + splat PNGs |
| 2D, UI, fonts, LUT, IES, scripts | 4 MB | |
| Optional HDR | 1.5 MB | only if used |
| **Total** | **≈ 56 MB** (+ slack) | |

`tools/prepare-assets.mjs` runs by hand: download (Poly Haven / ambientCG APIs) → decimate → compress → resize → write sidecars. It uses `npx gltfpack` and `npx sharp-cli`, kept out of `package.json`. Its outputs are committed, and its README records the source, licence and settings of each asset.

**Owner decisions needed:**
1. Whether to commit about 60 MB of binaries to git, use Git LFS, or fetch on first open. The largest sample today is navigation at 13 MB.
2. Exported builds bake models to `.mycomesh` (0090). It stores float copies, not the compressed streams, so an export can be several times larger than the sample folder. The options are a compressed `.mycomesh` (a follow-up ADR) or relying on transport compression.

---

## 5. Build order

Milestones are each shippable (the sample opens and plays). Following the repo rules, agents run `npm run typecheck` and the related Vitest tests only. The coordinator runs e2e once at the end.

| M | Contents | Needs 0690/0691? |
|---|---|---|
| **M0 Skeleton and spikes** | `samples/techdemo/` (project.json with tiers and every first-party plugin, `sample.json`, empty `main.scene.json`), `tools/prepare-assets.mjs` + `LICENSES.md`. **Spike 1:** isolating the 2D mini-scene. Cameras have no culling mask, and render textures are per renderer, so a second World can't share one. Plan: the mini-scene lives in the same World, about 1 km below the seabed, with its own orthographic camera; check that the sky, fog and 3D lights don't bleed in. If they do, raise a camera-layer ADR. **Spike 2:** the golden-hour look and frame time on the reference GPU (sky + clouds + water + volumetric fog) | no |
| **M1 Outdoor base** | terrain, sea (`WaterSurface`, depth map), sky/clouds/fog, cliffs and rocks with LOD/occlusion, the post stack with auto exposure (stations 1, 10) | no |
| **M2 Village** | house blockouts with materials (normal maps first), props, lanterns (clustered), decals, lines, instancing (stations 3, 6 static part, 11) | no (POM later) |
| **M3 Sea life and yard** | boats with wakes and footprints, buoyancy, disturbers, spray; cargo yard joints, ragdoll, camera shake, the free-roam controller (stations 2, 5) | no |
| **M4 Market life** | particles, NPCs on the navmesh, Animator graphs + IK, crowd audio, barks, subtitles, localisation tables (station 6) | no |
| **M5 Tavern, real-time** | interior with probe volume (0687 cube bake), reflection probe, area + IES lights, volumetric haze, SSR/SSGI, reverb and occlusion, diegetic music (station 7) | no |
| **M6 Arcade** | the 2D mini-game, render texture, CRT shader, Arcade input context (station 8) | no |
| **M7 UI, audio, cinematics** | Title/Loading/Pause/Settings/Credits, captions, plaques, rebinding, interactive music, fly-through and finale timelines, lighthouse, harbour office, regatta Worlds (stations 0, 9, 12, 13) | M7b built (stations 9, 12; headless only) |
| **M8 Lightmaps** | UV2 import on interior and market meshes, `contributeGI`/`bakeMode`, a bake of the tavern and the market fronts, probe volumes re-baked by the tracer — **built 2026-12-07** (build log, M8; GPU look unchecked) | **0690** |
| **M9 Materials** | POM on cobbles, bricks, roofs and deck; the close-up character with skin/hair/eye after the owner picks the head (marble bust placeholder before that) | **0691** (built: POM, tiers, station 4's material study; M9b: the MakeHuman head, option B of §4.4) |
| **M10 Polish** | perf pass per tier (Low must still run), size budget check, web and desktop exports, README (controls, the debug-link how-to, credits) | — |

**Before 0690/0691 land:** M0–M7, about 80% of the demo. Stations 4 and 7 run on placeholders until then:
- Station 4: the marble bust with `lit`/`physical` (replaced by the MakeHuman head in M9b).
- Station 7: the probe-volume-only tavern.

Switching later is data only: set `contributeGI` and bake, and change the material shader to `skin`/`hair`/`eye`/POM fields.

### 5.1 Tests
- **Headless Vitest** (`src/engine/tests/techdemoSample.test.ts`, through the scene loader as callers use it):
  - every scene and prefab parses with no problems, and every asset reference resolves
  - every station prefab carries the components its row in 2.2 lists
  - every file under `samples/techdemo/` (outside `scripts/`, `ui/` and `strings/`) appears in `LICENSES.md`
  - the sample folder stays under its size tripwire (60 MB; raise it with a reason in the build log, per CLAUDE.md)
  - every caption key exists in en/fr/de
- **e2e smoke** (`tests/e2e/techdemo-sample.spec.ts`, imports from `fixtures.ts`):
  - **fast test** (not `@slow`): `openEditor(page, { sample: "techdemo" })`, Play, the loading screen finishes, the game view keeps changing (`captureView`/`pixelsChanged`) for 10 s, `Graphics.tier.name` reads the platform default through the public `myco` API, no `pageerror` or console errors.
  - **`@slow` test:** the whole fly-through. Wait for the `TimelineDirector`'s public end state (or the Credits screen it opens), then set `Graphics.quality = "Low"`, play 10 s and check again that nothing errors. This covers the fallback paths. Run with `--project=chromium-slow`.
  - Specs use only the public API, the editor UI and captures, never internals by property name.
- **Export check (manual in M10):** `npm run export -- samples/techdemo --target web`, `node serve.mjs`, then run the fly-through.

### 5.2 Risks
- **The cost of every effect at once.** SSGI, SSR, volumetric fog and clouds, TAA, POM and skin together are unmeasured. Several are "not run on a GPU" (0686, 0687, 0689 §1), so M1 doubles as their first GPU check. Their bugs become engine tickets, not sample workarounds.
- **2D isolation.** If spike 1 fails, a camera layer mask needs an ADR.
- **Asset licences.** Khronos models are per-model; Quaternius and Freesound need confirming at download.
- **Repository and export size.** Owner decisions 4.5 (1) and (2).
