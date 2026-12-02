# 0670. Particle draws cost only what they show: cutout quads, live-only draws, bounds culling, camera fade and a screen-size cap

- **Status:** Accepted
- **Date:** 2026-12-02
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0057, 0060, 0094, 0096, 0126, 0153, 0185, 0251, 0663, 0671, 0673

## Context

A profile of the King of Pirates sample (2026-12-02, headless Chromium, WebGL2 on SwiftShader, so relative
numbers only) found that particles cost the frame through **fill**, not simulation or draw calls:

- Three ghost-ship fog clouds added **+64 ms a frame** (7.3 → 5.0 fps). Halving the particles' size took the
  cost to ~0; halving the spawn rate halved it; the same clouds with nothing alive cost ~0. Each cloud keeps
  ≈200 alpha quads of 7–13 m alive inside an 18 m disc: dozens of blended layers on every covered pixel.
- The cloud's `smoke.png` has visible alpha (> 4/255) on **34%** of its texels (bounds 86 × 79 of 128²): two
  thirds of every quad blends nothing.
- Main-thread JavaScript for all particles was < 1% of a frame; the scene drew 72 calls a frame.
- Pooled water-burst players (`waterBursts.ts`, ADR 0663) keep drawing after their burst dies: 11 impact players
  × 3 outputs = 33 draws a frame, each running every slot of its capacity through the vertex shader.

How kernel outputs draw today (`KernelDraw`, `gpuParticles.ts`): one instanced mesh per output, a full quad
(`[-0.5, 0.5]²`) per slot, `forcedInstanceCount = kernel.capacity`, `alwaysSelectAsActiveMesh = true` (never
frustum-culled); a dead slot collapses to a point off-screen in the vertex shader. Nothing limits how much of the
screen one particle may cover or fades particles that reach the camera.

Unreal (Niagara's sprite renderer "Cutout Texture" / Sub UV bounding geometry) and Unity (VFX Graph's Octagon
output with a crop factor, Indirect Draw, Compute Culling and bounds, the Camera Fade block, Shuriken's Max
Particle Size) all attack the same costs; the owner chose Niagara's design where the two differ.

## Decision

We will make each kernel output draw only what can show, in five parts. All are output or system settings in the
effect format (`myco.particles@2`, optional fields, no format bump) with Inspector fields in the Particle Graph's
output context, and all live in the existing modules (`particleGraph.ts`/`particleGraphFormat.ts` for settings,
`kernelShader.ts` for shader code, `gpuParticles.ts` `KernelDraw` for the draw).

**1. Cutout quads (Niagara's bounding geometry).** A quad output with a texture draws each particle as a convex
polygon fitted to the texture's opaque area instead of the full quad.
- Output settings `cutout: "auto" | "off"` (default `auto`, not written) and `cutoutVertices: 4 | 8` (default 8,
  not written) and `cutoutThreshold` (alpha 0–1, default 0.02, not written).
- The polygon comes from one pure, renderer-neutral library module, `engine/render/particles/cutout.ts`:
  alpha mask (`(rgba, width, height, threshold)`) → convex hull of the texels over the threshold → reduced to
  `cutoutVertices` by repeatedly removing the hull edge whose removal (extending its neighbours to meet) adds the
  least area, so the polygon always contains every opaque texel. Output is in the quad's UV space (0–1), with a
  fallback to the full quad when the polygon would not save at least 10% of its area.
- Flipbooks (`tiles` > 1×1): one polygon for the union of every frame's opaque area, in per-tile UV space
  (per-frame polygons are an open question). The vertex shader is unchanged: the polygon replaces the mesh's
  vertex positions (`uv − 0.5`) and UVs, so orientation, rotation, stretching and tiling apply as before.
- The texture's pixels are read once per texture path, threshold and vertex count through the effect resources'
  texture cache (`EffectResources`, `BaseTexture.readPixels`); until the polygon is known the output draws the
  full quad, then swaps the geometry in place (no rebuild of the simulation). The dot texture's polygon is a
  precomputed octagon.
- Not for meshes, trails, material-asset outputs (the material may not sample the texture's alpha), or 2D
  layered particles (ADR 0415's quads keep their geometry); those draw full quads.

**2. Live-only draws.** A kernel run reports the instances worth drawing.
- `KernelRun` gains `drawCount?: number | null`: the JavaScript executor returns one past its highest live slot
  (the dead list hands out the lowest free slots first, so it stays compact); GPU executors return null
  (capacity) until an indirect draw exists (open question).
- `KernelDraw.update()` sets `forcedInstanceCount` to `drawCount ?? capacity`, and hides the mesh
  (`isVisible = false`) when the run has nothing alive and its system isn't emitting (exact on JavaScript; on GPU
  executors when the spawn estimate is 0 and nothing spawned for longer than the longest lifetime the program can
  give, else drawn).
- The water bursts' idle players fall out of this: a finished burst has nothing alive and draws nothing.

**3. Bounds culling (Unity's bounds modes, Niagara's fixed bounds).** A system can be culled by the camera.
- System setting `bounds`: absent (default, `auto`) or `{ center: [x, y, z], size: [x, y, z] }` (fixed, in the
  system's space).
- `auto` on the JavaScript executor: the run's live positions' box, padded by the largest particle size, computed
  during the step it already does. `auto` on a GPU executor: not culled (as today), with a one-time development
  warning suggesting fixed bounds for systems over 1024 particles.
- With a box, `KernelDraw` drops `alwaysSelectAsActiveMesh`, sets the mesh's bounding info from the box (world or
  local space) and lets Babylon's frustum culling (and the frame graph's per-view culling, ADR 0542) skip it.

**4. Camera fade (VFX Graph's Camera Fade block, as an output setting).** Output setting `cameraFade: [near, far]`
in metres (absent: off). Per particle, in the vertex shader, alpha is multiplied by
`smoothstep(near, far, viewDistance)`; a particle faded to 0 collapses like a dead one, so it shades no pixels.

**5. Screen-size cap (Shuriken's Max Particle Size, Niagara's pixel coverage limits).** Output setting
`maxScreenSize`, a fraction of the viewport height (absent: off; e.g. 0.5). In the vertex shader the particle's
size is clamped so its projected height is at most that fraction. Limits the worst case of a camera inside smoke.

**Defaults stay as authored today** except cutout (on by default for textured quads, since it never changes the
look) and live-only draws (an internal change). The fog cloud and other built-in and sample effects set camera fade
and screen caps where they help.

## Alternatives considered

- **Octagon with a crop factor (VFX Graph)** — one number per output, texture-agnostic, tuned by hand. Fitted
  polygons are tighter and need no tuning; the owner preferred Niagara's design.
- **Per-frame flipbook polygons now** — tighter for flipbooks with changing shapes, but needs a frame-indexed
  vertex lookup in every shader dialect. The union polygon is a later step's starting point.
- **Alpha-test discard instead of cutouts** — `discard` still shades the fragment and costs blending bandwidth on
  many GPUs; cutouts skip the rasterisation.
- **Indirect draws on WebGPU now** — Babylon has no general indirect-draw path for meshes, and WebGL2 has none.
  Deferred; the JavaScript executor (most "auto" systems) gets exact counts today.

## Consequences

**Positive**
- Soft textures (smoke, fog, dust, sparks with a round dot) shade about a third to a half fewer pixels, with the
  same look.
- Finished, idle and off-screen systems cost nothing on the GPU, including the water's pooled bursts.
- Authors get two direct levers on the worst case (camera inside a cloud, huge near particles).

**Negative / costs**
- Eight vertices a particle instead of four (vertex work is cheap next to fill, and dead slots stop drawing).
- A texture read-back per textured quad output (once per texture, asynchronous).
- Fixed bounds that are too small cull visible particles: the Particle Graph should show the box (open question).

## Deprecates

Nothing. `forcedInstanceCount = capacity` and `alwaysSelectAsActiveMesh` remain the fallback for GPU executors
without fixed bounds.

## Open questions

- Per-frame cutout polygons for flipbooks.
- Indirect draws (alive count from the GPU) on WebGPU once Babylon supports them.
- Drawing a system's bounds box in the scene view and the Particle Graph preview.

## References

- Profile scripts and results: this session's scratchpad (`prof/fogab.cjs`, `prof/draws.cjs`).
- Unreal: Niagara sprite renderer, "Cutout Texture" / "Bounding Geometry"; Cascade "Sub UV cutout".
- Unity: VFX Graph Output Particle Octagon (Crop Factor), Indirect Draw, Compute Culling, bounds, Camera Fade;
  Shuriken Renderer module Max Particle Size.
- `src/engine/render/babylon/gpuParticles.ts` (`KernelDraw`), `src/engine/render/particles/gpu/kernelShader.ts`.
