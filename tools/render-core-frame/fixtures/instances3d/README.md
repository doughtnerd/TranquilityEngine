# instances3d: the reference harness's instancing fixture

A project for the reference harness (`tools/render-core-frame/`, task S0d-1) whose picture on Babylon's path uses only
what the core frame draws at this milestone: one cascaded sun that casts, a plain ground that receives, built-in meshes
with lit opaque materials, and two groups of renderers that the engine draws as instances. It serves the core-frame
tasks **D24** (instanced draws: one mesh, many matrices, the mirrored batch) and **F25** (the instance buffers and the
culling of instances in and out of the view). Every file here but this README is made by `node
tools/render-core-frame/fixtures/instances3d.mjs`; change the script and run it again, never the files. `node --test
tools/render-core-frame/` checks that the files are the script's, and that the layout holds.

## How instances are authored

There is no instancing component. Renderers of one mesh, one drawn material and one set of shadow settings **are** the
instances (ADR 0108, `src/engine/render/babylon/meshBatches.ts`): the engine draws each such group as instances of one
hidden source mesh, and the material file's `"instancing"` field (`src/engine/scene/material.ts`) picks how: `auto` (the
default) a Babylon `InstancedMesh` each, culled and picked each; `thin` one thin-instance matrix buffer, culled as one
box, a mirrored instance (negative determinant) in a second batch of its key (ruling R54, `mirroredSources.ts`). So the
fixture's scene is a few hundred `MeshRenderer` nodes, each with a Transform.

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/instances3d --out test-results/instances3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project instances3d   # the rest from its entry in fixtures/index.mjs
```

The stations are `scene` and `yaw15` (the authored camera, and the same camera turned 15° to its right). The shadows set
runs on the harness's shadow tier (`HarnessShadows`, `project.mjs`: 4 cascades over 40 m, PCF).

## The scene

The camera stands as basic3d's: 2.5 m up at z −8, looking along +Z, 12° down; +X is the screen's right (the engine is
left-handed: `viewAt`, pinned against the engine's view matrix by the test). The sun comes from the camera's upper
right (it travels left, down and away), intensity 1.4, PCF shadows, cascaded; an ambient light
of 0.3; no image-based light (an `Environment` with no map and intensity 0). `floor` is an 80 × 80 m plane that receives
and casts nothing. The two groups are Transform-only parents at the origin: `instances-a` and `instances-b`. Instances
are named `crate-000`… and `orb-000`…, by the order the script makes them; every position, turn and scale comes from a
seeded generator (`random`, mulberry32), so the same script always makes the same scene. A candidate in view is kept only
if every corner is in the frame at **both** stations (with a margin); one meant to be outside only if no corner is in
the frame at either, so each instance is seen at both stations or at neither.

| Group | Mesh | Material | Batch | Instances | What it tests |
|---|---|---|---|---|---|
| `instances-a` | `builtin:cube` | `crate` (`"instancing": "thin"`) | one thin-instance buffer (and a second batch for the mirrored one) | 307 | 270 in view on a jittered grid of 22 × 16, each turned about the vertical (0–360°) and scaled on each axis (0.4–0.8 m wide, 0.4–1.7 m tall), about one in eight tipped 15–40°; 12 tall pillars (6.5–9.2 m, 0.7 m wide) beyond the frame's right edge whose shadows run into the view; 24 behind the camera and beyond its left edge; `crate-mirrored`, scaled −0.9 in x |
| `instances-b` | `builtin:sphere` | `orb` (default, `auto`) | one Babylon `InstancedMesh` each | 38 | 25 in view on a loose grid in front of the field, stretched on each axis; 6 ellipsoid pillars and 6 spheres behind the camera, outside the view; `orb-mirrored`, scaled −0.8 in x |

Counts are printed by the test of the same name; the layout check (`layoutProblems`) refuses a layout in which an
instance meant to be seen leaves the frame at either station, one meant to be out of view enters it, fewer than four
pillars' shadows fall in the frame, two instances overlap on the ground, or a group stops being one mesh, one material
with a mirrored, a turned, a non-uniformly scaled, a seen and an unseen member.

`crate-mirrored` and `orb-mirrored` are the mirrored instances (`scale.x < 0`): the winding turned round, so the drawing needs the
other face culling; the thin group holds the first apart in a second batch. The pillars outside the view stay in the
cascades they shadow (a caster outside the camera's view); the field's instances fill every cascade.

## What is left out, and why

Nothing the core frame does not draw at this milestone: no transparency, no cutout, no textures, no post effects, no
particles, no sky, no water, no UI, no local lights. The project has no `bootstrap` and no `graphics`: the harness starts
the default World paused and adds its tiers. Instances of `auto` that Babylon sorts by distance may draw in another
order than the core's; opaque draws don't show it.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
