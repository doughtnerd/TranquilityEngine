# shadows3d: the reference harness's shadow fixture

A project for the reference harness (`tools/render-core-frame/`, task H1) whose shadow maps on Babylon's path use only
what the core frame draws at CM2: one cascaded sun, one spot light and one point light that cast, built-in meshes with
lit opaque and cutout materials. Its maps are compared layer by layer (`--sets shadows`); the lit picture beside them
shows the sun's shadows only. Every file here but this README is made by `node
tools/render-core-frame/fixtures/shadows3d.mjs`; change the script and run it again, never the files. `node --test
tools/render-core-frame/` checks that the files are the script's and that the layout holds (`layoutProblems`: every
object meant to be seen is in the frame at `scene` and `yaw15`, every other one out of it; the pillar's shadow falls in
the frame; the local lights' reach stays out of the view; each cascade holds a caster and each boundary is straddled;
no sun caster is under the small-caster rule).

## Running the harness on it

```sh
npm run build                      # the player in dist/player/, if it is not current
npm run export -- tools/render-core-frame/fixtures/shadows3d --out test-results/shadows3d-export   # --out must be empty or new
node tools/render-core-frame/run.mjs --project shadows3d   # --sets shadows,colour --sequence drawn,enter,restore,restore,restore,next,still,settled: its entry in fixtures/index.mjs
```

The shadows set runs on the harness's shadow tier, `HarnessShadows` (`project.mjs`: the harness tier with shadows
medium, 4 cascades, 4 cascaded lights, a 40 m shadow distance, no soft, contact or virtual shadows; maps of 1024 for
the cascades, 512 for the spot light, 256 a point face). Each capture is one armed engine frame, and every layer is
read after it, as that frame left it. Both renderers store a map's rows the same way, so neither is turned; a pair
that reads better mirrored is noted.

A layer is named by its light: `shadow.cascades/Sun/cascade<k>`, `shadow.spot/Spot`, `shadow.point/Bulb/face<k>(<dir>)`
(layer k of both cubes, the direction Babylon draws it looking along: +x, -x, -y, +y, +z, -z). The core's cascade array
has room for the tier's 4 cascaded lights; a slot the World's lights don't fill is `slot<s>`, and a layer no captured
frame touched that Babylon has no pair for is counted in one line, not listed (`shadows/lib.mjs` head: how a slot is
mapped to a light, and what the harness can't see).

After the stations, the cache sequence runs at the first station in each load (`--sequence`, default
`drawn,enter,restore,settled`; `--sequence none` skips it; a step may be named again, its later stations
`scene@restore#2`…): `drawn` (every layer drawn), `enter` (the movers start: the layers they are in redrawn), `restore`
(they move again: those layers restored from their caches with the movers drawn over them), `next` (as `restore`, on
the next frame the harness reaches), `still` (nothing moves, the movers inside their settle frames) and `settled` (still
again: kept). Afterwards the movers go back and the World settles, so a set run after it holds the stations' scene. The
report gives, per layer and step, what each side did to it (redrawn, restored, drawn over, left) and its passes in
order; per step and side, the engine frames since the previous step, the pipelines and shaders `Graphics.frameStats`
says were made, and the `[myco]` warnings logged meanwhile (nothing public says whether pipelines are still compiling);
and each side's `[myco]` warnings once each. Add `--keep-targets` to keep every capture's layers.

## The plain set

`--sets plain` runs the same captures and cache sequence on the harness's plain tier, `HarnessPlain` (`project.mjs`: the
shadow tier with one cascade, its map sizes unchanged). A tier of one cascade cascades no light, so the sun has a plain
map of its own: on the core's side layer 0 of `shadow.cascades` (layer `cascade layers + k` where lights are cascaded),
on Babylon's its own `ShadowGenerator`'s depth. It is named `shadow.plain/Sun` and paired by name; the spot and point
maps are the shadow set's. Both sides draw a plain map every frame, so every step reads `redrawn`.

```sh
node tools/render-core-frame/run.mjs --project shadows3d --sets plain --out test-results/render-core-frame-shadows3d-plain
```

(`--sets shadows,plain` runs both in one load; each set's layers are rows of their own.)

## The scene

The camera stands as basic3d's: 2.5 m up at z −8, looking along +Z, 12° down; +X is the screen's right (left-handed:
instances3d.mjs `viewAt`). The sun comes from the camera's upper right (it travels left, down and away), intensity 1.4, PCF shadows; an ambient light of 0.3.
The spot light (`Spot`, at 2.5, 4, −16, pointing down, 90°, range 7) and the point light (`Bulb`, at −2.5, 1.5, −16,
range 3.5) stand in a bay 8 m behind the camera with their casters: both cast and their maps are compared, but their
light never reaches the view (the core draws local lights' light at CM4, ruling R78), so the lit picture holds the
sun's shadows alone. Cascade boundaries, by Babylon's split (lambda 0.8 from the camera's near 0.1 to 40 m): 2.37,
5.61, 13.16 m of view depth. Groups are Transform-only nodes at the origin.

| Object | Group | Casts | Receives | What it tests |
|---|---|---|---|---|
| `floor` | — | no | yes | a 40 × 40 m receiver that casts nothing: in no map, every map's shadows land on it (behind the camera too: the local lights') |
| `near-caster` | cascades | yes | yes | cascade 0: a small cube floating 1.4 m from the camera |
| `straddle-0-1` | cascades | yes | yes | a bar along the view across the boundary of cascades 0 and 1 (2.37 m): drawn into both layers |
| `mid-caster` | cascades | yes | yes | cascade 1: a sphere |
| `straddle-1-2` | cascades | yes | yes | a bar across the boundary of cascades 1 and 2 (5.61 m) |
| `mover-sun` | cascades | yes | yes | cascade 2: the cube the cache sequence moves: redrawn without it when it starts to move, restored with it drawn over while it moves, kept again once it settles |
| `cutout-caster` | cascades | yes | yes | cascade 2: a two-sided card cut at alpha 0.5 (basic3d's disc, mips off): the alpha-tested depth, a round shadow |
| `two-sided-caster` | cascades | yes | yes | cascade 2: an opaque two-sided card turned away from the camera and the sun: only its back face meets the sun, so it casts only because it is two-sided |
| `mirrored-caster` | cascades | yes | yes | cascade 2: a cube scaled −1 in x: its winding turned round, its depth the same as unmirrored |
| `straddle-2-3` | cascades | yes | yes | a block across the boundary of cascades 2 and 3 (13.16 m) |
| `far-caster` | cascades | yes | yes | cascade 3: a 2 m cube 21 m out |
| `far-caster-2` | cascades | yes | yes | cascade 3: a 4 m sphere 31 m out, near the shadow distance |
| `offscreen-pillar` | cascades | yes | yes | a 10 m pillar beyond the frame's right edge whose shadow falls into the view: a caster outside the camera's view kept in the cascades it shadows |
| `non-caster` | cascades | no | no | a cube that neither casts nor receives: in no map |
| `receiver-wall` | cascades | no | yes | a wall at the back that receives and casts nothing |
| `spot-caster` | local-bay | yes | yes | the spot light's map: a cube under it |
| `spot-caster-2` | local-bay | yes | yes | the spot light's map: a sphere off its axis |
| `point-caster-px` | local-bay | yes | yes | the point light's +X face |
| `point-caster-nx` | local-bay | yes | yes | the point light's −X face |
| `point-caster-py` | local-bay | yes | yes | the point light's +Y face |
| `point-caster-pz` | local-bay | yes | yes | the point light's +Z face: a cutout cube (the alpha-tested distance) |
| `point-caster-nz` | local-bay | yes | yes | the point light's −Z face: a mirrored cube; the −Y face holds nothing (the floor casts nothing): a cleared face |
| `mover-local` | local-bay | yes | yes | the cube the cache sequence moves, in the point light's +X face and the spot light's cone: its face restored from the cache while it moves, the spot map (PCF, not split) drawn whole |

The cache sequence moves the nodes whose names start with `mover` (`shadows/lib.mjs` `MOVERS`), by 0.15 m in x and
0.1 m in z a step, through the public API (`Transform.position`); for `drawn` it first moves the camera 60 m back and
the local lights 30 m up for 10 frames, so every layer's caster boxes change and every layer is drawn again.

## The scene reference (H6, ruling R107)

Babylon is not a reference where it is wrong: its point map is not the same from one restore step to the next, and its
spot and point maps are empty at a first load (`reference/notReference.mjs` holds the one table of such targets,
printed at the head of every report). For those targets the harness compares the core's captured layer with the depth
each texel must hold, worked out in Node from this folder's scene (`reference/`):

- **Views** (`reference/views.mjs`, `matrix.mjs`): each map's view and projection as the core states them, ported
  line by line from `native/render/src/render_plan/` (`views.rs`, `babylon.rs`, `mod.rs`; each function cites its
  lines), in f32 as the core stores them. The port matches the core's own test vectors
  (`native/render/testdata/shadows/vectors.txt`) bit for bit for the cascades, the spot view and the six point faces
  (`views.test.mjs`). The cascades' kept views follow `cache.rs`: a capture's cascades are placed capture by capture
  in the order the run made them, with the `drawn` step's away pose put in, so a kept cascade is the one the core holds.
  A capture holds what the reference needs (the camera, the canvas, every caster's pose after the armed frame, the
  tier); nothing more is asked of it.
- **Rays** (`reference/rays.mjs`): one ray a texel centre through every caster triangle of the built-in shapes
  (`src/engine/scene/builtinMeshes.ts`), its vertices moved by the normal bias as the caster shaders move them
  (`caster.wgsl`, `local_caster.wgsl`), back faces culled unless two-sided, a cutout's texels discarded under its
  cutoff. Stored row r is clip y `(r + 0.5)·2/H − 1` (FLIP_Y). Encodings: a cascade `clamp(z + 1.5·bias, 0, 1)`
  (depth clamp), a plain or spot map `z/w + 0.5·bias` (clipped), a point face's red channel
  `half((|p − L| + near)/(near + far) + bias)`, near 0.05 m.
- **Judgement** (`reference/judge.mjs`): equal within 2⁻¹⁶ (a point face: one half-float step at the value), and at a
  silhouette (a 3×3 window holding more than one caster) equal to any value of the window: one texel of tolerance.
  The verdict is "equal to the scene" or "N texel(s) off", with the casters the texels belong to, the ones missing and
  the ones extra, and how many would be off with the rows reversed (an orientation check).
- **Proof**: on the sun's cascades and plain map, where the two renderers agree, both must be equal to the scene; a
  Babylon layer off there makes the run fail ("the scene reference is not proven"). Every shadow row says how each
  renderer stands against the scene; a not-the-reference row drops its core-against-Babylon figures and takes the
  core's verdict.
- **Cascade 3 (R113, R113a)**: the local bays' casters (`spot-caster`, `spot-caster-2`, `point-caster-*`) fall
  inside cascade 3's box but outside the sun's shadowed sides. A kept layer holds every caster its box holds that
  is big enough for the layer (radius against the tier's threshold times the cascade's near split), whatever drew
  the layer, so the reference expects one map. Babylon's list of every caster leaves casters out by the camera's
  sides (not the reference there).

What the engines do for cached local shadow maps, which the core follows (the map is a pure function of the light and
its casters, redrawn when either changes, and identical when neither has):

- Unreal, [Virtual Shadow Maps](https://dev.epicgames.com/documentation/en-us/unreal-engine/virtual-shadow-maps-in-unreal-engine)
  (caching): moving or rotating a light drops all its cached pages; a caster moved, added or removed invalidates the
  pages its bounds overlap; static and dynamic depth are kept apart and composited, so a cached page is the same depth
  as a redrawn one.
- Unity HDRP, [Shadow update mode](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@16.0/manual/shadow-update-mode.html)
  and [Shadows in HDRP](https://docs.unity3d.com/Packages/com.unity.render-pipelines.high-definition@15.0/manual/Shadows-in-HDRP)
  (mixed cached shadow maps): a punctual light's map is cached in an atlas and redrawn on enable, on request, or when
  the light moves past a threshold; with mixed caching the static casters are cached and the dynamic ones drawn over
  them every frame.
- Godot, `servers/rendering/renderer_scene_cull.cpp` (master at 1d0a6fe97e): a light's transform change
  (`make_shadow_dirty`, line 1656) or a shadow-casting geometry's move (line 1746) marks its shadow dirty; an omni or
  spot light's atlas slot is redrawn only when its version changed (`shadow_atlas_update_light`, lines 3652–3686),
  and a light past the per-frame update cap stays dirty until drawn.

## No image-based light, no post effects

As basic3d (its README cites the lines): an `Environment` with no map, intensity 0 and no skybox turns the studio
room's light off; `PostProcessing` at its defaults, and the shadows set's `post: "flat"` turns the rest off.

## What is left out, and why

Left out because the core frame does not draw them at CM2: soft (PCSS), contact and virtual shadows, a directional
light's plain map on the shadow tier (every sun there is cascaded; the plain set has it), area lights, cookies, transparent casters, skinned meshes, particles,
sprites, terrain and LOD groups. The project has no `bootstrap` and no `graphics`: the harness starts the default World
paused and adds its tiers.

## Differences from Babylon by ruling

- **R159:** Babylon gives the ambient light a highlight about straight up; the core adds it to the irradiance, with
  none. So the core is a little darker where a surface mirrors the sky above it: by about a hundredth on a rough
  dielectric, by up to the ambient light's own colour times the metal's on a smooth metal's upper side. Everywhere else
  the ambient light is the same. Occlusion, which the colour set turns off, darkens it in the core.
