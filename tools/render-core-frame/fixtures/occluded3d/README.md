# occluded3d: the reference harness's occlusion fixture

A project for the reference harness (`tools/render-core-frame/`) that serves the core-frame task **F25**: instances
culled on the GPU against the depth of the frame before. A wall stands 8 m in front of the camera; one thin-instanced
group of crates stands around it, most of them wholly behind it. Every file here but this README is made by `node
tools/render-core-frame/fixtures/occluded3d.mjs`; change the script and run it again, never the files. `node --test
tools/render-core-frame/fixtures/occluded3d.test.mjs` checks that the files are the script's, and that the layout holds.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/occluded3d --out test-results/occluded3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project occluded3d   # the rest from its entry in fixtures/index.mjs
```

The stations are `scene` and `yaw15` (the authored camera, and the same camera turned 15° to its right). The sets are
`geometry` and `colour`. The run is on the project's own tier, `Occluded` (the entry's `tier`): the harness tier
(`project.mjs` `HARNESS_TIER_VALUES`) with `occlusionBuffer: "low"`, because the harness tier keeps no occlusion buffer
and a view is culled on the GPU only on a tier that keeps one (`src/engine/render/core/frame/viewRows.ts`).

## The scene

The camera, the sun, the ambient light and the empty `Environment` are instances3d's (2.5 m up at z −8, looking along
+Z, 12° down, 55° field of view). Nothing casts or receives a shadow. `floor` is an 80 × 80 m plane. `wall` is one
`builtin:cube`, 8 m wide, 3.2 m high and 0.4 m thick, standing on the floor at z 0. The crates are children of the
Transform-only node `crates`: `builtin:cube` renderers of the material `crate` (`"instancing": "thin"`, ADR 0108), so
one thin-instance buffer, which the core's host flags `GPU_CULLED` (opaque), and a second draw for the mirrored one.
They are named `crate-000`… by the order the script makes them, from a seeded generator.

Every renderer's `occlusion` is `"occludee"`: it is hidden when covered and hides nothing. So the CPU's occlusion stage
(task O1) has no occluder and hides nothing here, on either path; what is left out is left out by the GPU's test. That
matters since task F25c (ruling R147): an instance the CPU's occlusion hides is listed in no view and never reaches
the GPU's test, so a wall that occluded on the CPU would hide the 42 crates itself and the GPU's count would be 0.

| Kind | Crates | Where | What must happen |
|---|---|---|---|
| `hidden` | 42 (`crate-000` to `crate-041`) | seven rows of six behind the wall, 10 m to 19 m from the camera, 0.3 to 0.5 m a side, each turned about the vertical | left out by the GPU's test at both stations |
| `over` | 3 | behind the wall, 4.4 m tall: the top 1.2 m stands above it | drawn |
| `front` | 6, one of them `crate-mirrored` (`scale.x < 0`) | before the wall | drawn; the mirrored one by the group's other draw |
| `side` | 6 | left and right of what the wall covers, as far away as the hidden rows | drawn |

The layout check (`layoutProblems`) holds each crate to its kind by the kernel's own rule
(`native/render/crates/render-core/src/instance_cull/twin.rs` `hidden`). A crate is surely hidden at a station when its
box is wholly in the frame and the rectangle it covers on screen, widened on every side by twice its longer side and
four pixels (as far as the pyramid texels the test reads can reach), shows nothing but the wall and the floor before
it, each nearer than the crate's nearest corner by the test's margin (0.2 % and 5 cm). A crate is surely seen when a
point of it is covered by nothing nearer. A crate that is neither is refused, and so is a `hidden` crate that is not
hidden at both stations.

## What the report must show

The harness draws the scene on Babylon's path and on the core's and compares the pictures. At both stations:

1. **The pictures agree** in the `geometry` and `colour` sets, within the harness's tolerances. A crate left out that
   should be drawn is a hole the size of a crate in the core's picture: any of the 15 `over`, `front` and `side` crates
   missing fails the run. A hidden crate that is drawn changes no pixel (it is behind the wall), so the pictures alone
   do not show that the cull ran; the counts do.
2. **The cull ran.** The host's switch is on since task F25b (`GPU_CULL` in `viewRows.ts`: the scene passes bind a
   culled draw's records from its region's first record; `docs/design/0827-render-core/layouts.md` §19), so on this
   fixture's tier the core's `frame.triangles` at a held station is lower by **1008** than the same build's on the
   harness tier (`node tools/render-core-frame/run.mjs --project occluded3d --tier harness`: no occlusion buffer, so
   no view is culled and every crate is drawn): the 42 hidden crates' 12 triangles each, in each of the two scene
   passes that draw the group (`trianglesLeftOut()`). The count is read back a few frames late; a station is held long
   past that. `frame.drawCalls` is the same on both tiers (a culled range is as many draws as it was).
   Babylon's counts are its own on either tier and are not part of this point.
3. The frame's results carry the count (`Diagnostics.gpu_culled_instances`, read as
   `Results.diagnostics().gpuCulledInstances`; no key of `Graphics.frameStats` shows it). The harness prints it in the
   core's `counters:` line of each station, and on this fixture's tier waits for it to be above 0 before it captures
   (`kinds/occluded3d.mjs`): **42** culled instances at a held station, and 0 in
   the first frame after the page loads and in the frame after a resize (no pyramid of that view at that size: nothing
   is tested). Turning to a station does not stop the test: in the frame of the turn a crate whose box crosses the old
   picture's edge is drawn, the others are tested as before.

Task F25c changed none of the three numbers on this fixture (1008, the same draw calls, 42): no renderer occludes on
the CPU, so the lists hold what they held. What it changed is when: after the page loads the picture comes as early as
on the harness tier (the cull's two kernels and the pyramid's twelve are made once every pipeline of the picture is,
two a frame), so the count starts some frames later than it did, long before a station's hold ends; and the turn to
`yaw15` asks the device for a bind group only for a region that starts where none started before.

On the harness tier (`--tier harness`) the fixture is a plain instancing scene: every crate is drawn, and point 1 is
what that run checks.

## What is left out, and why

Nothing the core frame does not draw at this milestone: no transparency, no cutout, no textures, no shadows, no post
effects, no particles, no sky, no water, no UI, no local lights. No renderer occludes on the CPU, so the two cullers'
shares are not mixed. No crate moves: an instance that moved since the frame before is never tested (`layouts.md` §19),
which a fixture held still cannot show; `native/render/crates/render-core/tests/instance_cull_frame.rs` does.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
