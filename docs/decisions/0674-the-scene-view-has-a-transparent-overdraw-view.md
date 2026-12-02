# 0674. The scene view has a transparent overdraw view

- **Status:** Accepted
- **Date:** 2026-12-02
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0129, 0154, 0670, 0671, 0673

## Context

The King of Pirates fog clouds cost a third of the frame through overdraw (ADR 0670's context), and nothing in the
editor showed it: draw calls (72) and particle counts (≈200 a cloud) looked harmless. Finding it took a scripted A/B
profile. Unreal's Quad Overdraw and Shader Complexity view modes and Unity's Scene view Overdraw mode exist for this.

The scene view has no draw modes today. The editor's render policy (`render/renderPolicy.ts`, ADR 0129) is how the
editor tells the renderer what its views show.

## Decision

We will add an **overdraw view** to the scene view, for transparent draws, where fill problems come from.

- **The control.** The scene view's toolbar gains a "View" menu with *Shaded* (default) and *Transparent overdraw*;
  the choice is per scene tab and not saved in the scene.
- **The policy.** `RenderPolicy.debugView: "none" | "overdraw"` (scene views only; game views ignore it).
- **What it draws.** Opaque geometry darkened to greyscale at 25%, and every transparent draw (kernel particles,
  2D particles, sprites drawn as transparent, water and transparent materials) adding a constant to an overdraw
  counter instead of its colour, with blending forced additive and depth testing kept, so a pixel's value is the
  number of transparent layers over it. Cutout geometry, camera fade, culling and half-res outputs (ADRs 0670,
  0671, 0673) show as they draw, so the view shows the real cost.
- **The colour scale.** The finish pass maps the count through a fixed ramp: 1 layer dark blue, 4 green, 8 yellow,
  16 red, 32+ white, with a legend in the scene view's corner. It replaces grading and tone mapping in this mode.
- **How.** Kernel draw materials get an overdraw variant (a define switching their fragment output); PBR, standard
  and 2D materials get it through a material plugin (`render/babylon/overdrawView.ts`), compiled in only while the
  mode is on. Turning it on or off recompiles transparent materials once.

### As built

- **The control** is a "Draw mode" group (Shaded / Transparent overdraw) at the top of the scene toolbar's existing
  View popover (ADR 0543's), rather than a second menu also called View. The choice is the editor's
  `sceneDebugView` signal (`editor/sceneTools.ts`), which the scene tabs keep per tab (`sceneTabs.ts`: a new tab
  opens shaded) and `cameraPreview.ts` hands to `viewport(world).setDebugView`. The legend (`OverdrawLegend` in
  `SceneTools.tsx`) sits top-left of the scene view, hidden while playing.
- **The encoding** (`render/overdraw.ts`, KSL): opaque draws write `(0, grey, 0, 1)`, grey = luminance × 0.25;
  each transparent draw adds `(1/32, 0, 0, 0)` with `ALPHA_ONEONE`. Red holds the count on half-float and 8-bit
  targets alike (8-bit saturates at 32, the ramp's last stop). The editor's grid and axes (`EDITOR_LAYER_MASK`) are
  Babylon line meshes, whose built-in shader can't write the encoding, so the view leaves them out (an unconverted
  draw's red would read as layers). The finish pass rounds red back to a
  count and maps it through the ramp (linear between stops); uncovered pixels show their grey, the editor backdrop
  darkened the same way. `tone.w` of the finish pass's uniforms switches it on (`CameraView.overdraw`).
- **Which camera.** The define (`MYCO_OVERDRAW`) is scene-wide, so a uniform (`mycoOverdraw.x`) says per camera
  whether to write the encoding: only the scene view's camera does; the camera preview inset and reflection probe
  captures draw as authored. The renderer (`BabylonRenderer.render`) picks the scene view (the first canvas view
  while `sceneView`), drops its post effects for the frame (bloom, AO and the rest would smear the count), and calls
  `setOverdrawView(scene, camera)`; game views never do.
- **The blend** is forced in the plugin's `hardBindForSubMesh` (Babylon sets the material's blend just before
  binding it, on every draw) and in the ShaderMaterial hook's `onBind`, so no material's `alphaMode` is changed.
- **The sky** (`sky/BabylonSky.ts`, a ShaderMaterial) uses the hook as opaque, so its colour doesn't read as a count.
  Kernel draws use it as transparent (`kernelShader.ts` `DrawShaderOptions.overdraw`; the default text, and its
  snapshot, is byte-identical). Water, 2D quads (sprites, tiles, 2D particles), decals and material-asset particle
  draws are PBR or standard materials and get the plugin.

## Alternatives considered

- **Counting every draw, opaque included (Unity's Overdraw)** — useful for opaque sorting, but opaque overdraw is
  cheap with early depth testing; the expensive case is transparency, and mixing them hides it.
- **A per-system GPU time panel (Unity 6's VFX profiling)** — the most direct number, but GPU timestamp queries are
  optional in WebGPU and absent in WebGL2; an open question for ADR 0671's budget scaling too.
- **An estimated "pixels covered" statistic** — cheap, but an estimate; the view is exact and shows where.

## Consequences

**Positive**
- Fill problems become visible at a glance while authoring, before a profile is needed.

**Negative / costs**
- A recompile of transparent materials when switching (a moment's pause in large scenes).

## Deprecates

Nothing.

## Open questions

- A shader-complexity view (cost per pixel, not layers).
- The same view in play mode's game view.

## References

- Unreal Quad Overdraw / Shader Complexity view modes; Unity Scene view Overdraw draw mode.
- `src/engine/render/renderPolicy.ts`, `src/editor/ui/SceneTools.tsx`, `src/engine/render/babylon/finishShader.ts`.
