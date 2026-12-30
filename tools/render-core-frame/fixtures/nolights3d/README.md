# nolights3d: the reference harness's scene with no light of its own

No Light and no Environment: what is seen is the engine's default rig (ADR 0277), for the core's default lights and
studio room (CM4 tasks LT and LE). Every file here but this README is made by `node
tools/render-core-frame/fixtures/nolights3d.mjs`; change the script and run it again, never the files (`--check`
compares them). `node --test tools/render-core-frame/fixtures/nolights3d.test.mjs` works out what the rig shows, from
the rig's numbers in `defaultRig.ts` and the room's own function in `studioRoom.ts`.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/nolights3d --out test-results/nolights3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project nolights3d   # --sets colour, on the harness tier: its entry in fixtures/index.mjs
```

**What its report must show:** `scene_colour`, `finish` and `canvas` within the set's tolerance of Babylon's at both
stations. The background is the camera's clear colour: a World with no Environment draws no sky.

## The scene

Four metal balls in front and four painted ones behind and above them, roughness 0.05, 0.3, 0.6 and 1 from the left, a
grey floor, and a painted block turned so one side meets the sun and one does not. The rig is an ambient light of
0.35, a sun of 1 along (−4, −10, 6), and the studio room at 0.4.

## What the tests prove

The World holds no Light and no Environment. The smoothest metal ball mirrors a lamp of the room at over 0.8 and its
walls at under 0.2, ten times apart at the ends; over a hundred sampled pixels of paint are in the sun and over fifty turned from it, on the block both.

## Differences from Babylon by ruling

- **R159:** Babylon gives the rig's ambient light a highlight about straight up; the core adds it to the irradiance,
  with none. So the core is darker on the upper side of the metal balls, and by about a hundredth on rough paint seen
  from above. Everywhere else the ambient light is the same. Occlusion, which the colour set turns off, darkens it in
  the core: occlusion3d is the scene for that.

**Not verified without a GPU:** the pictures, and the studio room's prefiltered cube.
