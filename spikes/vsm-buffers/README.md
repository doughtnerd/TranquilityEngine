# Spike: raw VSM pipelines over Babylon's own vertex and index buffers (ADR 0782 G0, M4 wave 2)

**Question** (left open by G0, M4 wave 1 log): can raw WebGPU pipelines that we encode in Babylon's command encoder
read Babylon's vertex and index `GPUBuffer`s (`underlyingResource`) per bin, and route each instance to a page of a
depth pool?

**Run:** `node spikes/vsm-buffers/run.cjs` from the repository root (headless Chromium, SwiftShader WebGPU; `CHROME=`
picks the browser). It bundles `spike.ts` with esbuild, serves it on localhost and prints the report.

**What it does** (`spike.ts`): a Babylon 9.32 `WebGPUEngine` (all features, max limits, as `createEngine.ts`), a box
(24 vertices, 16-bit indices) and a ground (90,601 vertices, 32-bit indices). In a frame, in `_renderEncoder` after
`_endCurrentRenderPass()`: a compute pass writes `drawIndexedIndirect` arguments; a render pass into a 256²
`depth32float` pool (2 × 2 pages of 128²) replays one `GPURenderBundle` recorded once: a clear, then per mesh one
indirect indexed draw whose instances are (caster, page) pairs, with the mesh's position `GPUBuffer` bound as a vertex
buffer (`effectiveByteStride`, `effectiveByteOffset`) and its index `GPUBuffer` as the index buffer. The fragment stage
discards outside the page (D34). The pool is read back and checked texel by texel; a second frame rewrites the
arguments and replays the same bundle; where the device has `clip-distances`, a variant without a fragment stage is
compared texel by texel.

**Result** (`result-swiftshader.json`, 2026-12-16, Chromium 1243, SwiftShader):

- Babylon's buffers are plain `GPUBuffer`s: vertex usage 168 (`VERTEX | COPY_DST | STORAGE`), index usage 152
  (`INDEX | COPY_DST | STORAGE`), both index widths.
- Every check passes, 0 wrong texels of 65,536; no validation error. The page that the box overspills by 4× keeps
  only its own rectangle (discard works), the empty page stays at the far depth.
- The bundle replays new GPU-written arguments without being recorded again.
- `clip-distances` is exposed on SwiftShader; the clipped variant differs from discard in 0 texels.

**So:** T13 builds on Babylon's own buffers (no copy into a shared buffer at load). Pipelines are cached per vertex
layout (stride, offset, format) and index format, as ADR 0782 §4 says. Since the buffers also carry `STORAGE`, pulling
vertices from storage stays possible if a layout ever needs it.

**Container note:** presenting to a canvas drops the WebGPU instance in this container's headless Chromium
("A valid external Instance reference no longer exists."), while work into plain textures runs. The spike gives Babylon
an offscreen texture as its swap chain. This only matters for running Babylon on WebGPU here.
