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
| Volumetric fog | Exponential and height fog, volumetric, lit by the lamps and the moon; 40 steam vents and 24 back-court hazes as fog volumes |
| Crowd | 250 walkers (the Rigged Figure, four jackets) looping round their blocks' sidewalks, blending idle, walk and brisk walk by speed (`scripts/behaviors/SidewalkWalker.ts`) |
| Glass | Glass storefronts and bus shelters (thin transmission), acrylic emblems (transmission), holograms (alpha blended, emissive), rain (GPU particles following the camera) |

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

## Regenerating

The tools are run by hand and their output is committed:

1. `node samples/nightcity/tools/prepare-assets.mjs` downloads the ambientCG textures (falls back to procedural ones
   offline), makes them wet, and copies the Rigged Figure and its clips from the tech demo.
2. `node samples/nightcity/tools/generate.mjs` writes everything else from a fixed seed: textures, meshes, materials,
   prefabs, the scene and LICENSES.md. It prints the content counts.

`src/engine/tests/nightcitySample.test.ts` checks that the scene loads headless without a warning, holds these
counts, that walkers and signs follow the city's clock, that every art file is licensed, and that the folder stays under
its 20 MB size tripwire.

## Licences

Generated content is CC0; the asphalt and concrete are ambientCG (CC0); the Rigged Figure is CC BY 4.0 (Cesium). See
[LICENSES.md](LICENSES.md) and [CREDITS.md](CREDITS.md).
