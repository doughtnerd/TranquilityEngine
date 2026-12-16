# 0770. Models bake octahedral impostors as their last LOD level

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0080, 0130, 0250, 0396, 0542 (amended), 0760, 0761, 0769

## Context

ADR 0542 gives a model simplified mesh levels and an `engine.LODGroup` that picks one per camera and crossfades. Past the
last level the object is culled. A distant tree or rock still costs its simplest mesh, and the meshoptimizer levels of
foliage fall apart well before the object is small: leaves are cards, and simplifying them removes the canopy. 0542
lists impostors as an open question ("the usual last level in Unity and Unreal forests"), and 0761 lists billboards for
terrain plants beyond their mesh distance.

Unreal's answer is the **Impostor Baker** (Ryan Brucks, shipped as an engine plugin): the mesh is captured from a grid
of directions laid out on an octahedron (or the upper half of one), each capture a frame of an atlas holding base colour
with opacity and normal with depth. The last LOD is a single card that turns to the camera; its material finds the three
frames nearest the view direction, projects the pixel into each frame's plane, and blends them by their weights, so the
object turns smoothly and is lit like the mesh. Unity has no built-in octahedral impostor (SpeedTree billboards, and
Amplify Impostors as a third-party tool, which copies Unreal's method).

Nothing in Myco renders a model from many directions into a texture, and a LOD level can't yet have its own material.

## Decision

Myco follows Unreal's Impostor Baker.

**1. An import setting.** A model's import settings get `impostor: ImpostorSettings | null` (`scene/importSettings.ts`):

| Field | Default | Unreal's |
|---|---|---|
| `layout` | `"hemisphere"` (`"sphere"` also) | Upper Hemisphere / Full Sphere |
| `frames` | 16 (frames per side, 4–32) | Frames XY |
| `resolution` | 2048 (atlas side, 256–4096) | Resolution |

The Inspector's model import settings show a **Generate impostor** section with these fields and a **Bake** button;
applying settings that turn it on, or change it, bakes.

**2. The bake (editor only), on the GPU.** `render/babylon/previews/impostorBaker.ts`, reached through
`engine/editor/impostors.ts` as the thumbnails are, on the thumbnail stage's offscreen engine (WebGPU or WebGL2):

- The model is drawn as its thumbnail is (every mesh at LOD0, its node poses, its slot materials), each material a copy
  carrying a capture plugin that replaces the final colour with what the pass captures: **base colour** (the
  material's `surfaceAlbedo`, sRGB, with coverage in alpha) or **normal and depth** (model-space normal, and depth
  through the bounding sphere along the frame's direction). Cutouts are tested as usual, so leaves keep their holes;
  shader graphs and other material plugins have already set albedo and normal by then. As Unreal's capture with
  buffer-visualisation materials.
- Frame `(i, j)` looks along `-d`, `d` the octahedral (or hemi-octahedral) direction at grid point
  `(i, j) / (frames - 1)`, through an orthographic camera fitted to the model's bounding sphere.
- Each frame renders into a render target the size of a frame and is read back; the frames are assembled into two
  atlases, each frame's transparent texels take their neighbours' colour (`render/textures/dilate.ts`, ADR 0766), and
  the atlases are written as PNGs.
- Roughness and metallic are not baked: the impostor takes constants from its description, as Unreal's impostor
  material does unless extra maps are baked. The bake writes 0.8 and 0 (a matte, non-metal prop); the description can
  be edited by hand.
- Each frame renders at up to 4× its size (at most 1024 px) and is averaged down, so thin cutouts keep their share
  of a texel as coverage; surfaces whose alpha is under one half (cutouts, blended leaves) are left out of the bake.
- The baker runs on the editor's thumbnail renderer (`render/babylon/previews/impostorBaker.ts`); the capture replaces
  each slot material's final colour with a define-selected record (albedo in sRGB, or normal and depth), so no uniform
  changes between frames. The import panel's "Generate impostor" rows hold the settings and a Bake Impostor button
  (`assets.bakeImpostor` in the editor SDK writes the three files).

**3. Where it is stored.** Beside the model, as its lightmap UVs are: `<model>.impostor.json` (layout, frames,
bounding sphere, roughness, metallic) and
`<model>.impostor.color.png`, `<model>.impostor.normal.png`. They are project files, exported with the model. A model
whose settings ask for an impostor that isn't baked, or was baked with other settings (layout, frames, resolution),
draws without one, with a warning. A changed model doesn't mark its impostor stale yet (open question). A new
description loads the model again.

**4. The impostor is the model's last LOD level.** Loading a model with a baked impostor attaches it to its LOD data
(`ModelLods.impostor`, `scene/lod/types.ts`); a model without generated levels gets LOD0 as its only mesh level. The
level after the last mesh level is the impostor; the cull height stays last. Automatic heights put the impostor where
the object is about a frame's size on a 1080-line screen (`frames` px per frame side ⇒ height `resolution / frames /
1080`), as Unreal's impostor LOD takes its screen size: a mesh level that would start below that height is skipped,
so the impostor's screen size wins over finer mesh levels. `LODGroup.levels` sets it by hand like any level. The LOD editor preview, `forceLevel`, the level report
and the debug colouring count it as a level.

At the impostor level a renderer draws one card for its whole model, not its meshes: a draw key with the card mesh and
the impostor material (ADR 0542's draw keys already hold the material, so it batches and instances as levels do), at
the renderer's matrix. The impostor's level is one past the most mesh levels any of the model's meshes has. A single
part of a model drawn on its own (`model.glb#Part`) has no impostor (the card is the whole model's). The crossfade
between the last mesh level and the card is the same dither (`lodFade.ts`). Casting: at the impostor level a renderer
casts with its last mesh level, not the card: a card turned to the camera would cast a flat, wrongly turned shape
(a light-facing card is an open question).

**5. The card and its material.** The card is four vertices (two more, unreferenced, make its bounds the sphere's box)
on the impostor's material: a PBR material with `MycoImpostorPlugin` (`render/babylon/impostorMaterial.ts`), its maths
written once in KSL (`render/impostorShading.ts`, ADR 0250) for WGSL, GLSL and the tests:

- **Vertex:** the card is centred on the sphere's centre and turned to the camera drawing it, in world space, as ribbons
  are (ADR 0396); it passes the camera and the pixel in model space to the fragment.
- **Fragment:** the view direction in model space picks the grid cell and its three frames with barycentric weights
  (Unreal's "frame blending"); the pixel's ray is intersected with each frame's plane to find its texel, offset once
  by that frame's depth (Unreal's parallax); colour, coverage and normal are blended by weight; the pixel is discarded where
  the coverage is under a dither threshold (interleaved gradient noise moved each frame: Unreal's DitherTemporalAA
  opacity mask), so a canopy covering part of a texel draws that share of its pixels and TAA blends them; a fixed
  half cutoff closed far canopies up (their mips average to more than half) and kept-coverage mips did too; the normal goes to world space and replaces `normalW`. Then Babylon lights it as any PBR surface (sun,
  shadows, clustered lights, probes, fog).

## Alternatives considered

- **Classic billboards** (one or a ring of camera-facing images, SpeedTree's and Unity's `BillboardRenderer`): cheaper
  to bake but they pop or swim as the view turns, and can't be seen from above. Unreal's octahedral layout covers every
  direction with blending.
- **Bake through Babylon's G-buffer (the frame graph's geometry task, as `geometryPasses.ts` uses):** the same outputs,
  but it needs a frame graph on the bake stage and its formats and spaces (view-space normals) differ by backend.
  A capture plugin on the model's own materials is one code path for every material.
- **Bake on the CPU in the import worker:** materials (shader graphs, cutouts, plugins) would need a second renderer.
- **Per-pixel depth offset** (Unreal's optional pixel depth offset, for intersections with the ground): needs depth
  writes from the fragment shader, which turns off early depth testing for every impostor. Left open.

## Consequences

- **Positive:** distant trees and rocks cost one card each, keep their silhouette and lighting from every direction, and
  crossfade from the mesh; any model gets one from a checkbox. Terrain plants can use them later.
- **Negative / costs:** two atlases per model (2048² RGBA each by default, about 32 MB of GPU memory with mips); the bake
  takes seconds and needs the editor; a non-uniformly scaled object's impostor is slightly wrong (the card assumes
  uniform scale, as Unreal's); animated (skinned) models are baked in their rest pose.

## Deprecates

Nothing. ADR 0542's open question "Impostors" is answered here.

## Open questions

- Extra maps (roughness, metallic, subsurface for leaves), as Unreal's optional ones.
- Pixel depth offset.
- Terrain plants drawn as impostors beyond their mesh distance (0761).
- Rebaking automatically when the model or its materials change (today: Bake, or applying the settings).

## References

- Ryan Brucks, "Octahedral Impostors" (shiny pixels, 2018) and Unreal's Impostor Baker plugin.
- `src/engine/scene/lod/types.ts`, `render/visibility/select.ts`, `render/babylon/meshes.ts`, `lodFade.ts`,
  `ribbonPlugin.ts`, `previews/thumbnailScenes.ts`.
