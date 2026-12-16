# 0777. World canvases draw with a depth bias in depth steps, so they stay in front of their board at any distance

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0076 (world-space UI), 0718 (world canvases' material, amended), 0766 (world canvases' mips), 0080 (warm-up)

## Context

The tech demo's station plaques still flickered at a distance after 0766 fixed their mips: from across the bay, the
face of a plaque flashed between its dark bronze canvas and the bright brass of the plate behind it.

A plaque (`samples/techdemo/tools/ui.mjs`) is a world canvas (`UIView` mode "world", a blended, unlit plane at the
station node's origin) on a brass plate, a 4 cm cube centred 3 cm behind it, so the plate's front face is **1 cm**
behind the canvas. The view depth is a standard (not reversed) 32-bit float buffer, near plane 0.3 m, far 6000 m. Its
value near 1 has a resolution of about 2⁻²⁴, and d(depth)/dz ≈ n/z², so one depth step is about n⁻¹·z²·2⁻²⁴ in the
world: 2 mm at 100 m, 8 mm at 200 m, 1.8 cm at 300 m. Past ~150–200 m the 1 cm gap is one depth step or less; the
canvas and the plate's face round to the same depth or either way, and TAA's jitter moves which wins from frame to
frame. That is z-fighting, distant-only, between an overlay and the surface it sits on. Every world canvas placed on a
prop (signs, boards) has it at some distance; a larger gap only pushes the distance out.

Unity draws decals and overlays with `Offset -1, -1` (a polygon offset: one depth step plus the face's depth slope);
GL's `polygonOffset` and WebGPU's `depthBias`/`depthBiasSlopeScale` do the same. A bias in depth steps grows as the steps
do (with z²), so it holds at every distance where a fixed world gap does not.

## Decision

- A world canvas's material (`canvasMaterial`, `render/babylon/uiWorldCanvas.ts`) draws with a depth bias towards the
  camera: `zOffsetUnits = -4` (four depth steps) and `zOffset = -1` (one times the plane's depth slope across a pixel,
  for grazing views). Babylon passes them as `polygonOffset` on WebGL2 and as the pipeline's `depthBias` and
  `depthBiasSlopeScale` on WebGPU, and flips their sign if the depth buffer is reversed.
- The warm-up's canvas plane is made by the same `worldCanvasPlane`, so it compiles the biased pipeline the canvases use.
- Content keeps its small gap (the plaque's 1 cm): the bias is added to it, not a replacement for placing the canvas in
  front.

In world terms four steps are about 8 mm at 100 m and 7 cm at 300 m: a canvas shows through something less than that in
front of it, far under a pixel at those distances.

## Alternatives considered

- **A larger gap in the content** (the plate further back) — moves the distance where it fights out (5 cm holds to
  ~250 m) but never removes it, and every sign has to know the depth buffer's precision.
- **Reversed-Z depth** (Unreal's default) — the right long-term fix for depth precision everywhere, but every pass that
  reads or reconstructs view depth (SSAO, SSR, SSGI, fog, water, decals, TAA) assumes the current convention; a separate
  decision, not a fix for one overlay.
- **Draw the canvas into the plate's material** — no separate depth at all, but world canvases are engine UI over any
  mesh (or none); it would tie the UI to the mesh's material.

## Consequences

**Positive**
- Signs and plaques keep their face at every distance on both backends.

**Negative / costs**
- A world canvas wins against geometry within its bias in front of it (millimetres near, centimetres at a few hundred
  metres); a canvas meant to be hidden behind something that close would show.

## Deprecates

Nothing.

## Open questions

- Reversed-Z for the whole renderer (see Alternatives).

## References

- Unity ShaderLab, `Offset` command ("useful for rendering polygons that are on top of other polygons, e.g. decals").
- WebGPU, `GPUDepthStencilState.depthBias` and `depthBiasSlopeScale`; OpenGL ES 3.0 §3.6.5, polygon offset.
