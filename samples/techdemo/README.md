# Golden Hour Harbour (the Myco Engine tech demo)

A coastal village at golden hour that shows the engine's features at their highest quality settings: a procedural sky
with volumetric clouds, volumetric fog, a Gerstner sea with surf and wakes, terrain with scanned cliffs, a village with
parallax materials and clustered lights, physics, particles, townsfolk on a navmesh, a lit tavern, a 2D arcade game on
an in-world screen, a networked regatta, interactive music, localised UI and subtitles, and a fly-through that ends
with the credits.

The design is in [docs/design/techdemo/plan.md](../../docs/design/techdemo/plan.md). What each milestone built, what
was found, and what still needs a look in a browser is in
[docs/design/techdemo/build-log.md](../../docs/design/techdemo/build-log.md).

## Opening it

- **In the editor:** `npm run dev`, then open `http://localhost:3000/editor.html?sample=techdemo` (or choose
  **Golden Hour Harbour (tech demo)** on the editor's start screen). The sample opens read-only; make a copy from the
  start screen to edit it. Press **Play**. Play type-checks the sample's scripts first, which takes a few seconds.
- **As a game:** `npm run build` once (it builds the player into `dist/player/`), then
  `npm run export -- samples/techdemo --out <folder> --target web` and, in that folder, `node serve.mjs`. Open the
  address it prints. `--target desktop` makes a Tauri app instead (it needs a Rust toolchain).

The game starts with a loading screen, then the title: **Watch the tour**, **Explore**, **Settings**, **Credits**.

## Controls

| Where | Keyboard and mouse | Gamepad |
|---|---|---|
| Menus | Arrow keys or Tab to move, Enter to choose, Escape to go back; or the mouse | D-pad or stick, South to choose, East to go back |
| Tour (fly-through) | Escape skips to free roam, Space pauses and plays | East skips, Start pauses and plays |
| Free roam (a free-flying camera) | W A S D or the arrow keys move, Q and E go down and up, right-drag (or I J K L) looks around, Shift is faster, the mouse wheel changes the speed. Escape opens the pause menu (resume, teleport to a station, settings, back to the title) | Start opens the pause menu |
| Stats overlay | F3 (frame time, fps, tier, current station) | View (Select) |
| Cargo yard (station 5) | F throws a crate from the camera, G reverses the crane's motor | West throws, North reverses the crane |
| Arcade cabinet (station 8, in the tavern) | Fly up to the screen (within about 2 m) and press Enter to play; the arrow keys or A/D run, Space or Up jumps, Down + jump drops through planks; Escape or Backspace leaves | Start plays; stick or D-pad runs, South jumps, D-pad down + South drops; East leaves |
| Regatta board (station 12, outside the harbour master's office) | L switches the latency (20 ↔ 220 ms), P switches packet loss (0 ↔ 10 %), B rebinds the latency key | D-pad left, right and up |

Settings > Controls rebinds the tour's and the cargo yard's actions. Free roam is a flying camera, not a walker (the
plan's character-controller walker isn't built yet).

## Stations

The fly-through visits the stations that have a plaque (1–7, 10, 11), then plays the finale (13). In free roam, the
pause menu's station list teleports to them; fly to 8 (the tavern's north-west corner), 9 (the north headland) and 12
(the beach south of the cargo yard) yourself. A station's caption shows its name, what it
shows and its decision records (`docs/decisions/`).

| # | Station | What it shows | ADRs |
|---|---|---|---|
| 0 | The bay from above (title) | sky, clouds and water behind the Svelte title screen; the screen stack; load progress; the Exterior music | 0112, 0423, 0343 |
| 1 | Bay overview | procedural golden-hour sky, volumetric clouds, the sun's cascaded shadows, height and volumetric fog, terrain, LOD and occlusion of the far village, automatic exposure | 0112, 0689, 0542, 0543, 0079 |
| 2 | Boats on the water | Gerstner water, shoreline surf from the depth map, GPU wakes with hull footprints, buoyancy, impact spray | 0072, 0459, 0663, 0665 |
| 3 | The pier | instanced modular pier, ropes and bunting as lines, decals, clustered lantern lights, gull trails, spatial audio | 0396, 0395, 0688, 0347 |
| 4 | The character study | a MakeHuman head and shoulders (CC0): skin (subsurface scattering, translucent ears, baked curvature and thickness, pore normals), eyes (refraction, iris depth, limbal ring), eyebrows, eyelashes and a hair cap on the `hair` shader; a fill area light in front, the sun behind | 0691, 0688, 0685 |
| 5 | Cargo yard | rigid bodies, hinge, rope, ball, slider and spring joints, a ragdoll that gets up, trigger events, camera shake | 0092, 0375, 0336 |
| 6 | Market square | particles (smoke, sparks with collisions and trails, mist, feathers), townsfolk on the navmesh with Animator graphs and look-at, crowd ambience, barks with subtitles in English, French and German | 0057, 0671, 0065, 0355, 0357 |
| 7 | The tavern | light probe volume, reflection probe, area window lights, an IES lamp, candles, volumetric light shafts, SSR on the polished floor, SSGI, reverb and occlusion, diegetic music | 0687, 0688, 0079, 0347 |
| 8 | The arcade cabinet (tavern corner) | "Harbour Runner", a 2D game drawn by a second camera into a render texture on a hand-written CRT shader: normal-mapped sprites, an LDtk level, animated tiles, parallax, 2D lights and shadows, 2D physics, a `Skeleton2D` gull, a pixel-perfect camera, sound generators | 0109, 0106, 0108, 0438, 0437, 0399, 0413, 0360 |
| 9 | The lighthouse (north headland) | volumetric spot beams sweeping with a turning Fresnel lens (transmission and iridescence on a looping tween), PCSS shadows, a fog volume, spindrift, camera shake in the wind | 0052, 0424, 0057, 0688 |
| 10 | Clifftop meadow | terrain splat layers and triplanar cliffs, instanced trees with LOD crossfade, occlusion behind the headland | 0689, 0542, 0543 |
| 11 | Curio shop window | material gallery: clear coat, sheen, transmission, iridescence, anisotropy, parallax occlusion with and without, a reflection probe | 0043, 0052, 0118, 0691 |
| 12 | Harbour master's office | a regatta raced in a server World and watched through a client World over a loopback link (predicted and interpolated boats, interest management, switchable latency and loss), a world-space UI board, input rebinding, the debug-link instructions | 0032, 0033, 0121, 0337, 0376 |
| 13 | Finale | a timeline pulls back at dusk: lantern groups light in sequence, the sun dims, the Finale music plays, then the credits open | 0371, 0343 |

## Quality tiers

`project.json` has the engine's four tiers (Low, Medium, High, Ultra) and a **Cinematic** tier above Ultra for
screenshots and recordings (render scale 1.5, longer shadows, ultra AO, SSGI high, 64 parallax steps). The game starts
on its platform's default: **Cinematic** on desktop builds, **Ultra** on the web (and in the editor), **High** on
mobile; automatic detection is off. Settings > Graphics changes the tier and turns single effects off (an effect the
tier has off stays off). The choice is saved. Low (render scale 0.75, no post-processing, AO,
SSR or SSGI, offset parallax, no subsurface scattering, low shadows) is the fallback that must still run.

The demo is heavy: every effect is on at once. Check the frame time with F3 and lower the tier if it's slow.

## Connecting the editor to an exported build (debug link)

The debug link lets the editor and the Audio Studio inspect a running build: the editor's animation debugger reads the
build's Animators (the townsfolk, the ragdoll villager) and edits their parameters; the Studio follows its live audio
profile, records takes and changes its mix. Records: [0376](../../docs/decisions/0376-a-debug-link-connects-running-builds-to-the-editor-and-the-studio.md),
[0379](../../docs/decisions/0379-the-desktop-editor-listens-for-the-debug-link-through-a-native-websocket-server.md),
[0403](../../docs/decisions/0403-debug-link-pairing-reaches-every-native-and-browser-endpoint-on-one-network.md);
the full guide is [docs/wiki/guide/debug-link.md](../../docs/wiki/guide/debug-link.md). A release export (no
debugging flag) holds none of the link's code.

**A web build, paired by room code** (works with the browser editor too):

1. Export with debugging on: `npm run export -- samples/techdemo --out <folder> --target web --debug-listen --debug-lan`.
   The folder gets `serve.mjs` and `rendezvous.mjs`.
2. In that folder: `node serve.mjs 7790`. It prints the game's addresses and the rendezvous it hosts.
3. Open the game by its network address, `http://<this machine's LAN address>:7790/`. A box in a corner shows a room
   code (`XXXXX-XXXXX`); F8 shows or hides it. (Opened from `localhost`, the code pairs only with tools on the same
   machine.)
4. In the editor (the desktop editor, or the browser editor from `npm run dev`), open the builds menu in the status bar
   and choose **Connect to a build…**. Type the code and press Connect. The code box in the game hides.
5. Choose the build in the builds menu ("None (debug Play mode)" goes back to the editor's own Play). Open an
   Animator's graph (`graphs/townsfolk.animgraph.json`) to see the build's live state. In the Audio Studio, connect
   the same way, then **Follow build** in its Profiler.

**The desktop editor on the same machine** (no code): the desktop editor listens on `ws://localhost:7790/myco-debug`.
Export with `--debug-link 7790` instead of the listening flags, serve and open the build on the same machine, and it
connects to the editor by itself and appears in the builds menu. The browser editor can't listen, so it needs the room
code above.

The game's own F3 overlay (frame time, tier, station) works in every build, with or without the link.

## Regenerating the assets

Everything in the sample is written by the tools in `tools/`, run by hand (none is part of the build). Each one owns
its own scene nodes (an id prefix) and its own block of `LICENSES.md`, so re-running one doesn't clobber the others'
work. From the repository root, in this order:

1. `node samples/techdemo/tools/prepare-assets.mjs [--src DIR] [--only name,name] [--skip-download]`: downloads the
   Poly Haven, ambientCG and Khronos sources (plain curl; `tools/sources.json` lists them), decimates and compresses the
   models, re-encodes textures to WebP, writes the import sidecars, the height maps and the third-party table of
   `LICENSES.md`. `--only makehuman` builds station 4's head from MakeHuman's CC0 base mesh and system assets
   (`tools/makehuman.mjs`; each file's CC0 statement is checked).
2. `node samples/techdemo/tools/terrain.mjs`: the heightmap, splat map, terrain asset and the sea's shore map
   (overwrites hand sculpting).
3. `node samples/techdemo/tools/scene.mjs`: the M1 outdoor layout and the scan prefabs. **A starting point only:** it
   rewrites `scenes/main.scene.json`, so don't re-run it over a scene that later tools and hand edits have filled.
4. `node samples/techdemo/tools/village.mjs`: village, pier, boats, cargo yard, curio shop (nodes `v-`).
5. `node samples/techdemo/tools/life.mjs` (nodes `l-`), then `npm run nav:bake -- samples/techdemo` for the market's
   navmesh (`scenes/main.nav.bin`).
6. `node samples/techdemo/tools/tavern.mjs` (nodes `t-`).
7. `node samples/techdemo/tools/arcade.mjs` (nodes `a-`; after tavern.mjs).
8. `node samples/techdemo/tools/lighthouse.mjs` (nodes `lh-`) and `node samples/techdemo/tools/office.mjs` (nodes
   `h-`), in either order.
9. `node samples/techdemo/tools/materials.mjs` (nodes `c-`; parallax materials, tiers, station 4 and its skin bakes
   from the MakeHuman head; after prepare-assets.mjs).
10. `node samples/techdemo/tools/ui.mjs` (nodes `u-`; screens, plaques, music, timelines, and the credits through
    `tools/credits.mjs`; last, because it reads the stations the others placed).

`tools/lib.mjs`, `tools/scenekit.mjs`, `tools/meshkit.mjs` and `tools/bay.mjs` are shared helpers. The tests in
`src/engine/tests/techdemo*.test.ts` check what the tools wrote (`npx vitest run src/engine/tests/techdemo`).

## Credits

Every file's origin and licence is in [LICENSES.md](LICENSES.md); [CREDITS.md](CREDITS.md) and the Credits screen list
the third-party art from it (both written by `tools/credits.mjs`).

- **Rigged Figure** (`models/RiggedFigure.glb`, the cargo yard's ragdoll villager, the townsfolk and the fiddler) is
  the Khronos glTF sample model *Rigged Figure*, © 2017 Cesium, licensed under
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) (attribution required), from
  [KhronosGroup/glTF-Sample-Assets](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/RiggedFigure),
  copied unchanged.
- Models from [Poly Haven](https://polyhaven.com) (their authors are named in LICENSES.md) and materials from
  [ambientCG](https://ambientcg.com), CC0 1.0: no attribution is required, they are credited anyway.
- Station 4's head: the [MakeHuman](http://www.makehumancommunity.org) base mesh, macro targets and system assets
  (eyes, eyebrows, eyelashes, hair, skin texture) by the MakeHuman Team, released as CC0; cropped, fitted and re-cut
  by `tools/makehuman.mjs`.
- Everything else (scenes, prefabs, materials, generated textures, sound, music, the arcade's pixel art, UI, scripts)
  was made for this sample, CC0 1.0, by the Myco Engine contributors.
