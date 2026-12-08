# 0700. LOD fades warm with the load, blurred backdrops draw shrunk, and parked lights keep their shadow maps

- **Status:** Accepted
- **Date:** 2026-12-08
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0080, 0432, 0542, 0697, 0698, 0699

## Context

ADRs 0698 and 0699 left four gaps:

- **The LOD crossfade variant warms late.** ADR 0698 §4 draws a mesh's fade variant (`MYCO_LOD_FADE`, ADR 0542 §4)
  with the background variants. After Play's load, the tech demo's tour still logged one miss: `coast_land_rocks_02`'s
  fade variant, which the background warm-up hadn't reached in 120 s under software GL.
- **WebGL2 was thought to stall on a missed variant.** ADR 0698 §5 makes WebGPU skip a draw whose pipeline is still
  compiling. On WebGL2, Babylon already does this: with `KHR_parallel_shader_compile` (Edge exposes it, checked) it links
  programs without waiting and `Mesh.render` skips a submesh until `isReadyForSubMesh` passes. The variant warning still
  said the frame waited.
- **A backdrop filter blurs on the CPU.** ADR 0697 §6 moved the UI's backdrop canvases to the CPU. Measured in Edge, a
  full-screen `blur(10px) saturate(1.3)` takes 6.2 ms per redraw at 1280×800 and 12–14 ms at 1920×1080. The tech demo's
  frosted panels use it (`ui/Theme.svelte`); the pirates sample uses no backdrop filter.
- **A shadow-casting light that's spawned adds a variant** (ADR 0699, open question). When a point or spot light
  went away, its parked Babylon light dropped its shadow map, so the next one recompiled every material it lit.

Unreal and Unity:

- **LOD fades:** Unreal compiles dithered LOD transitions into the material. Unity keeps `LOD_FADE_CROSSFADE` as a
  keyword and warms it with the scene's variants.
- **Backdrop blur:** Unreal's Slate blur (`FSlatePostProcessor::BlurRect`) shrinks the image by its kernel's size before
  blurring.
- **Shadowed lights:** Unity's URP gives each shadowed additional light a slot in a shared shadow atlas, and its
  shadow keyword is global per quality level.

## Decision

**1. A mesh's own fade variant warms with the load.** A mesh with levels, on a tier that crossfades, is drawn with
the fade of the material the scene draws it with in its first, load-speed batch. Only the fades of its extra copies
(blend, keyword, probe) wait for the background batches. This is Unity's approach: the variant is warmed, not compiled
into every LOD mesh's main shader. Unreal's way would put a `discard` in every LOD mesh's shader, and with no depth
prepass those meshes would lose early depth testing on every pixel.

**2. WebGL2 needs no change.** Babylon's parallel linking already behaves like ADR 0698 §5 there: a mesh whose shader
is still linking appears late and the frame doesn't wait. A browser without `KHR_parallel_shader_compile` still
waits; WebGL has no other asynchronous path. The variant warning now says so.

**3. A blurred backdrop is drawn shrunk.** `filterShrink` (in `ui/draw/filterSteps.ts`) picks a power of two up to 4:
the largest that leaves the strongest blur's radius at 2 texture pixels or more. A chain without a blur, or with a drop
shadow (which draws the unblurred image over its shadow), isn't shrunk. `Drawn.drawBackdrop` copies the area behind
the control at that fraction of its size (with the browser's averaging filter), filters it with the lengths divided
by the same factor, and draws it back scaled up.
- **Measured** (Edge, 1280×800, `blur(10px) saturate(1.3)`): 2.6 ms at a quarter size, against 6.2 ms at full size (5.2 against 13.7 ms at 1920×1080).
  Scaling back up is 1.9 ms of that.
- **Not on the GPU:** our UI is drawn into one 2D canvas, so moving the blur to the GPU would mean splitting the UI
  into layers.

**4. A parked point or spot light keeps its shadow map.** A point or spot light that casts keeps its last
`ShadowRequest` on its entry (`LightEntry.shadow`). When its Light goes away (`release`), the parked Babylon light keeps
`shadowEnabled`, and `syncLights` keeps asking for its map, undrawn (`drawn: false`). Unparking matches shadow
state: a Light that casts takes a parked light with a map first, and one that doesn't takes one without. A spawned
shadow-casting light then takes a slot and recompiles nothing, as in Unity's slot model. The slots grow only to the
most such lights alive at once. No slots are reserved ahead of time: Babylon allocates each point light's cube map at
full size (about 150 MB at High's 2048: 6 faces of 16-bit colour plus depth), resizing a map rebuilds the frame graph,
and no sample spawns shadow-casting lights. Directional lights still drop their maps when parked (their cascades follow
the camera).

## Alternatives considered

- **Compile the fade into every LOD mesh's main shader (Unreal).** Removes the variant, but costs early depth testing on
  every LOD mesh's pixels.
- **Warm every fade with the load.** Also warms the fades of keyword, blend and probe copies, most of which are never
  drawn fading.
- **Blur the backdrop on the GPU (Unreal's BackgroundBlur).** Needs the UI split into layers below and above each
  backdrop control.
- **Reserve shadowed slots for each tier (Unity's fixed count).** Each reserved point slot costs a full-size cube map,
  with nothing in the samples needing it yet.

## Consequences

**Positive**
- The first LOD transition after a load draws without a compile.
- A backdrop blur costs less than half as much per redraw.
- A shadow-casting point or spot light that despawns and respawns (a brazier, a lantern) recompiles nothing.

**Negative / costs**
- **Load:** one more variant per mesh with levels, compiled behind the loading screen.
- **Blur detail:** a blur under 4 texture pixels isn't shrunk. Above that, very fine detail under the blur is averaged
  before blurring, which a blur that strong hides.
- **Memory:** a parked shadow-casting light keeps its map's memory until a Light takes it or the tier drops shadows.
- **First spawn:** the first shadow-casting light of a type spawned past the most alive at once still adds a variant.

## Deprecates

Nothing. It amends ADR 0698 §4 (a mesh's own fade moves to the load) and corrects §5 (WebGL2 already skips; the open
question is answered). It amends ADR 0432 (backdrops are drawn shrunk) and answers ADR 0699's open question in part.

## Open questions

- Reserving shadowed slots ahead of time would need smaller maps for parked lights (an atlas, as Unity's). Babylon
  gives each generator its own texture.

## References

- `render/babylon/warmUp.ts` (`PipelineWarmer.build`), `render/babylon/warmUp.test.ts`
- `ui/draw/filterSteps.ts` (`filterShrink`), `render/babylon/uiDrawnControl.ts` (`drawBackdrop`, `applyBackdrop`),
  `tests/uiFilters.test.ts`, `tests/babylonUI.test.ts`
- `render/babylon/lighting.ts` (`LightEntry.shadow`, `syncLights`, `unpark`, `release`), `tests/babylonLighting.test.ts`
- Babylon: `thinEngine.functions.js` (`isParallelCompiled`, `_isRenderingStateCompiled`), `mesh.pure.js` (`render`
  skips a submesh that isn't ready)
- Unreal: dithered LOD transitions, `FSlatePostProcessor::BlurRect`. Unity: `LOD_FADE_CROSSFADE`, URP's
  additional-lights shadow atlas
