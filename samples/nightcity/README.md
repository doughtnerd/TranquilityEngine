# Night City (the rendering benchmark)

A rainy, neon-lit street grid at night, built to load the renderer the way a dense open-world game does: hundreds of
lights, emissive signs that drive bloom, wet streets that need screen-space reflections, volumetric fog, thousands of
instanced props and a crowd of skinned walkers. It is the benchmark of
[ADR 0780](../../docs/decisions/0780-temporal-upscaling-dynamic-resolution-and-a-night-city-benchmark.md) (§3.1); the
benchmark's own scripts are in `scripts/bench/` (§3.2).

## Opening it

- **In the editor:** `npm run dev`, then open `http://localhost:3000/editor.html?sample=nightcity` (or choose
  **Night City (benchmark)** on the editor's start screen). The sample opens read-only; make a copy from the start
  screen to edit it. Press **Play**.
- **As a game:** `npm run build:player` once, then `npm run export -- samples/nightcity --out <folder> --target web`
  and, in that folder, `node serve.mjs`.

## Controls

The camera flies (`scripts/behaviors/FlyCamera.ts`): W A S D or the arrow keys move, Q and E go down and up,
right-drag (or I J K L) looks around, Shift is faster, the mouse wheel changes the speed.

## What's in it

Every count is a constant at the head of `tools/generate.mjs`.

| Stress | Content |
|---|---|
| Lights | 400 point lights (200 street lamps, 140 signs, 60 vending machines) and 120 spot lights (70 parked cars' headlights, 50 storefront downlights) without shadows, all range-limited; 16 shadow-casting floodlights round the plaza and along the boulevard; a moon with cascaded shadows |
| Emissive signs | 300 signs: 270 neon panels (blades, banners, emblems; some emblems backlit transmissive acrylic) and 30 transparent holograms. 100 animate (flicker, pulse, colour cycle) through their renderer's `emission` property (`scripts/behaviors/NeonSign.ts`) |
| Wet streets | ambientCG asphalt made wet by `tools/prepare-assets.mjs`: seeded puddles are mirror-smooth, darker and flat; damp concrete sidewalks; SSR, SSGI and bloom on the camera; a reflection probe per 2 × 2 blocks |
| Dense city | 8 × 8 blocks round a plaza: 616 buildings (window-grid facades with lit windows, made by the tool, four styles), 168 tower crowns, 616 glass storefronts over lit shops, about 6,200 props (street lamps, cars, bollards, bins, hydrants, benches, vending machines, bus shelters, rooftop AC units, water tanks, antennas, wall pipes). Every prop has an LODGroup that culls it when small; buildings are occluders |
| Game-ready models | Third-party glTF models with PBR texture sets and generated LOD levels (`tools/hifi.mjs`, `models/hifi/`): the 768 parked cars are Khronos's Car Concept (213k triangles, three paint variants and two generated paints); lantern street lamps, bins, hydrants, benches, downpipes, rubbish bags, utility boxes, kiosks, road barriers, roller shutters and wall lamps are Poly Haven's (CC0, 2k); the low tenement and neon buildings' street faces are built from Poly Haven's modular apartment and factory facade kits (3 m bays and storeys, one window design per building, about 40 % of the windows lit), whose LODGroup hands over to the generated facade behind them in the distance. Bollards, vending machines, bus shelters, rooftop clutter, floodlights, the towers and the signs stay generated |
| Volumetric fog | Exponential and height fog, volumetric, lit by the lamps and the moon; 40 steam vents and 24 back-court hazes as fog volumes |
| Crowd | 250 walkers (the Rigged Figure, four jackets) looping round their blocks' sidewalks, blending idle, walk and brisk walk by speed (`scripts/behaviors/SidewalkWalker.ts`) |
| Glass | Glass storefronts and bus shelters (thin transmission), acrylic emblems (transmission), holograms (alpha blended, emissive), rain (GPU particles following the camera) |
| Surfaces and light shapes ([ADR 0785](../../docs/decisions/0785-planar-reflections-cookies-area-shapes-lens-effects-diffusion-profiles-and-decals-that-modify-surfaces.md) §8) | Planar reflection probes on four shop windows of the wet avenue and a mirror behind a shop's glass on the sign wall's street (**Planar Probes**); a grille cookie on the 16 floodlights and a turning fan-blade cookie on 8 ceiling-fan spot lights over the boulevard's east sidewalk (**Fan Lights**, `scripts/behaviors/FanLight.ts`); 24 tube lights along the signs nearest the sign wall's street (**Sign Tubes**); 24 manhole covers down the boulevard whose decals change the road's colour, normal and smoothness (**Street Decals**). The bench's `planar=off`, `cookies=off`, `tubes=off` and `decals=off` turn each off for an A/B (`scripts/bench/benchFlags.ts`) |

## The benchmark's data

- **`BenchPath`** (a root node): its children, in name order (`Waypoint 00` …), are the Catmull-Rom control points of
  the fixed camera path: up the boulevard (x = 0) at eye height, into the plaza and round it, then up over the rooftops.
  Each waypoint's rotation looks toward the next.
- **`BenchPoses`**: eight fixed camera poses (boulevard, plaza, crowd, sign wall, wet street, back street, rooftops,
  overview) for slow machines.
- **The city's clock** (`scripts/cityClock.ts`): the walkers and the animated signs read it instead of `Time`. The
  `CityClock` behaviour on the City node advances it each frame by the frame's delta time, or by `cityClock.fixedStep`
  seconds when that is above 0. The benchmark sets `fixedStep = 1 / 60` so every run, at any frame rate, sees the same
  frames.

## The cluster station

The station of [ADR 0781](../../docs/decisions/0781-high-poly-meshes-draw-as-gpu-culled-clusters-with-a-continuous-lod-cut.md)
(§9, "The benchmark"): a dense district of 3 × 3 blocks at x = 900 m, far from the city (the node **Cluster Station**,
in its own scene, `scenes/station.scene.json`, which the bench loads for `?station=clusters`, so the city's scene and its stations are untouched).

- **Content:** 90 detailed buildings (a facade box with a pilaster at every bay and a ledge on every floor, 8 to 40
  floors, 10 meshes) and 711 props (street lamps, cars, benches, bins, bollards, hydrants, rooftop AC units; 14 part
  meshes): about 400,000 source triangles in 800 instances. No lights beyond the moon: the station
  measures geometry.
- **Cluster models:** **Clusters On**, under `models/station/on/`: each model's `.meta.json` has
  `"clusters": { "maxError": 0, "attributes": true, "minTriangles": 0 }` (every mesh qualifies) and `lod` levels (the
  classic fallback). Nothing baked is committed: the editor builds the clusters at import and the export bakes the
  `.mycoclusters` files beside the models, like every other baked output. The bench's A/B draws them with the public
  switch `Graphics.clusters` on and off (ADR 0788); the twin built without clusters that it used before is gone.
- **Views** (`ClusterPath`, `ClusterStill`, `ClusterTurn`): a camera path through the district's streets, then up over
  its rooftops; a still camera down the west street; and a fast turn, one full turn at the middle crossing in 90 frames
  (the worst case for occlusion).
- **Regenerating:** `tools/station.mjs`, called by `tools/generate.mjs` after the city (with a random source of its own,
  so the city's files don't change).

### Running it

One command, on the machine whose GPU is to be measured (Chrome or Edge, WebGPU on):

```
npm run bench:nightcity -- --station clusters
```

It builds the player when it is out of date, exports this sample, opens a browser window, runs the three views with
clusters on and off in 3 pairs (the side that goes first alternates), and prints each view's times as mean ± spread
over the pairs, then the gates, and a last line `[nightcity-bench] PASS` or `[nightcity-bench] FAIL` (exit 0, or 1;
2 when the report can't be compared with the baseline):

- the frame-time gate of ADR 0780 (CPU p50 ×1.25 in software, GPU p95 ×1.10 on a GPU) against
  `bench/nightcity/baseline-clusters-<machine>.json`, which `--update-baseline` records (skipped, with its reason, until
  there is one);
- clusters on is not slower than clusters off, per view, within the pairs' spread (GPU time; frame time where the adapter
  has no `timestamp-query`);
- the triangles drawn stay within ×1.5 from the emptiest view to the densest.

On WebGL2 (clusters are WebGPU's) the last two are skipped with a printed reason, not failed. Useful flags: `--pairs N`,
`--clusters on|off` (one side only), `--size WxH` (default 1920x1080), `--tier NAME`, `--headless`, `--software`,
`--serve` (print an address to open in any browser). `tools/nightcity-bench/run.mjs --help` lists them all.

## The shadow and many-lights stations

The stations of [ADR 0782](../../docs/decisions/0782-shadows-are-virtual-shadow-maps-paged-into-one-cached-pool-on-webgpu.md)
(§10) and [ADR 0783](../../docs/decisions/0783-local-lights-are-sampled-per-pixel-and-their-shadows-traced.md) (§11), in
the city's own scene: the node **BenchStations** holds a node per view, each with the camera's pose ("From") or its
start and end ("From", "To"). `scripts/bench/FeatureStation.ts` gives each its motion:

| View | Motion | Station |
|---|---|---|
| `plaza` | still on the plaza | both |
| `walk` | 1.5 m/s along the boulevard's sidewalk, through its walkers, 10 s | both |
| `car` | 15 m/s up the boulevard, 10 s | both |
| `turn` | 180° in half a second | both |
| `cut` | held on the boulevard, then cut to the rooftops | shadows |
| `moon` | still on the plaza, the moon turning 1°/s | shadows |
| `spots` | still, the 16 shadowed floodlights in view | shadows |
| `neon` | still on the sign wall, a third of its signs animated | lights |
| `avenue` | still down the **Light Avenue**: 1,000 small point lights along one street, inactive until this view | lights |
| `fog` | still in the street with the most steam vents | lights |

Each runs in pairs with its feature on and off through a public switch, on the same tier: `Graphics.virtualShadows`
(virtual shadow maps, or cascades) and `Graphics.manyLights` (the lights sampled with traced shadows, or clustered).
Both are WebGPU's: on WebGL2 the two sides draw alike. The street lamps', signs' and avenue's lights don't cast
shadows yet (`LOCAL_SHADOWS` in `tools/generate.mjs`): off the many-lights pass, every shadowed point light would be a
light of its own with a cube map, so the switch waits for the rig to cap them.

```
npm run bench:nightcity -- --station shadows
npm run bench:nightcity -- --station lights
```

It prints each view's times as mean ± spread over the pairs, then the gates (`tools/nightcity-bench/compare.mjs`,
`compareFeatureStation`) and `PASS` or `FAIL`: frame time against `bench/nightcity/baseline-<station>-<machine>.json`;
on a GPU, virtual shadows no worse than cascades at every view (GPU p95), or the sampled lights no slower than the
clustered ones at the avenue and the avenue within 15 % of the plaza. Gates that need counters or per-pass GPU times
the frame stats don't carry yet are skipped with their reason. `--shadows vsm|cascades` or `--lights
sampled|clustered` runs one side; on the path (`--bench path`) they set the run's, with a baseline of their own.

## The crowd station

The station of [ADR 0786](../../docs/decisions/0786-open-worlds-stream-as-editor-built-cells-with-hlod-proxies-render-from-a-snapped-origin-and-crowds-animate-on-the-gpu.md)
§4.10. The city has its 250 walkers twice: as entities (the **Crowd** group, the city as it always was) and as a
`Crowd` on the inactive **Crowd Agents** node (`crowd/walkers.crowdset.json`: the Rigged Figure in its four jackets,
its idle and walk clips; on `crowd/sidewalks.crowdlanes.json`). The walkers stay the city's crowd until the crowd draws
and its bake (Bake crowd on the crowd set) is committed; the station switches between the two for its A/B
(`scripts/bench/CrowdStation.ts`):

```
npm run bench:nightcity -- --station crowds
```

It measures the crowd at 1,000, 2,500 and 5,000 agents at pose 3, 60 s at 5,000 (pool misses and hero refusals), the
plaza from above, the street walk, then the 250 walkers against 250 agents, and gates them (`compareCrowdStation`).

## Regenerating

The tools are run by hand and their output is committed:

1. `node samples/nightcity/tools/prepare-assets.mjs` downloads the ambientCG textures (falls back to procedural ones
   offline), makes them wet, copies the Rigged Figure and its clips from the tech demo, and fetches the street's
   models into `models/hifi/` (Poly Haven at 2k, the Car Concept; files already there are kept).
2. `node samples/nightcity/tools/generate.mjs` writes everything else from a fixed seed: textures, meshes, materials,
   prefabs, the scene and LICENSES.md. It prints the content counts.

`src/engine/tests/nightcitySample.test.ts` checks that the scene loads headless without a warning, holds these
counts, that walkers and signs follow the city's clock, that every art file is licensed, and that the folder stays under
its 280 MB size tripwire. The tripwire was 20 MB while everything but the walkers was generated; the street's
third-party models (`models/hifi/`, 236 MB: glTF meshes of 6k–270k triangles with 2k PBR texture sets, which is what
game-ready assets weigh) took it to 280 MB on 2026-12-18, leaving room for regenerating but not for another model set
by accident.

## Licences

Generated content is CC0; the asphalt and concrete are ambientCG (CC0); the street's models are Poly Haven's (CC0) and
the Car Concept (CC BY 4.0, Eric Chadwick, © Darmstadt Graphics Group); the Rigged Figure is CC BY 4.0 (Cesium). See
[LICENSES.md](LICENSES.md) and [CREDITS.md](CREDITS.md).
