# 0537. The kernel program format and its KSL lowering are apart from the compiler and the dialect glue

- **Status:** Accepted
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0094, 0126, 0250, 0251, 0325

## Context

Wave 13 surveyed four large files: `render/particles/gpu/kernelShader.ts` (1102 lines),
`render/shaderSource/kslJs.ts` (1085), `scene/particleKernel.ts` (1002) and
`plugins/tilemaps/editor/import/nativeWriter.ts` (972).

- `particleKernel.ts` held two jobs. One is the kernel program's format: the state layout (`KERNEL_FLOATS`, `ATTR`),
  the uniform header (`U`), the expression and statement forms (`KExpr`, `KStmt`, `widthOf`), the system description
  (`KernelSystem`), the executor choice and the per-frame binding (`bakeLuts`, `writeBindings`). The other is the
  compiler from the particle graph (`compileParticleKernels`, on particle blocks and nodes). Eleven render files (the
  executors, the Babylon draw) read only the format, but they imported the compiler's module and so its graph,
  block and node dependencies.
- `kernelShader.ts` held two jobs too: lowering a kernel to dialect-neutral KSL (the `Emitter`, the stage functions,
  `k_run`, the ring and event spawning, the output stage) and wrapping that KSL in each dialect's entry points,
  bindings and draw code.
- The steps and the operators each have a KSL and a JavaScript copy, held together by `kernelSteps.test.ts` and
  `kernelOps.test.ts` (ADR 0251, 0325). Nothing held the rest of the lowering to the JavaScript executor: the
  expression forms, stage order, spawning, death, events and the output stage were written twice, once in
  `kernelShader.ts` and once in `kernelJs.ts`, with nothing checking that they agreed. Checking them found a
  disagreement: Particle Speed read while initialising was 0 on the GPU (the speed modifier was never set at spawn,
  so it was a zeroed GPU global) and, on the JavaScript executor, depended on whichever particle had last run an
  update.
- `kslJs.ts` is one pipeline: preprocessor, tokenizer, parser, type check and closure compiler. Its only importer is
  `shaderSource.ts`, which turns the same text into WGSL and GLSL with regular expressions. The only knowledge both
  hold is the list of eight type names. `nativeWriter.ts` is one writer from the import model to Myco files; its
  Tiled and LDtk halves share its `Writer` (tilesets, sidecar slices, unique names) and a dozen private helpers.

## Decision

We will split the two files that mix jobs and leave the two that don't.

- **`scene/particleKernelProgram.ts`** is the kernel program's format and runtime binding: `KERNEL_FLOATS`,
  `LUT_SAMPLES`, `HEADER_VEC4`, `ATTR`, `U`, `KLocal`, `LOCAL_WIDTH`, `KOp`, `KExpr`, `widthOf`, `resultWidth`,
  `KTarget`, `KBuiltin`, `KStmt`, `KUniform`, `KLut`, `KernelOutput`, `KernelEvent`, `KernelSystem`, `KernelProgram`,
  `KernelExecutor`, `chooseBackend`, `bakeLutRow`, `bakeLuts`, `writeBindings`, `eulerMatrix`, `toLinearRGBA`. It
  knows no graph. **`scene/particleKernel.ts`** keeps the compiler (`compileParticleKernels`, `AUTO_KERNEL_CAPACITY`,
  `MAX_TRAIL_POINTS`, `linearColor`). Names are unchanged; importers import each from the module that owns it.
- **`render/particles/gpu/kernelKsl.ts`** is a kernel lowered to KSL: `kernelSimulationKsl(kernel)` (globals, prelude,
  steps, shape, init and update, `k_run(spawnHere)`, `k_spawnRing()` or `k_spawnEvent()`; the dialect provides
  `k_lutAt`, and with an event `k_par` and `k_srcLife`, with depth `k_depthAt`) and `kernelOutputKsl(output)`
  (`k_outputStage()`). **`kernelShader.ts`** keeps the dialect glue and its exports (`wgslSimulation`,
  `glslSimulation`, `glslDraw`, `wgslDraw`, `materialVertexCode`, …) unchanged.
- **One rule for the speed modifier at spawn:** a newborn's speed modifier is 1, so Particle Speed read while
  initialising is the velocity's length, on every executor (`k_run`'s spawn path and both of `JsKernel`'s spawn paths).
- **Whole-kernel parity test:** `kernelParity.test.ts` plays compiled graphs (the templates, the samples, every update
  block with every shape in both spaces, operators and Set Attribute in each stage, GPU events of each trigger) through
  `KernelEffect` on two `KernelRun`s, the JavaScript executor and a run executing `kernelSimulationKsl` through the
  shader source module's JavaScript output slot by slot (as the WebGL2 texture simulation does, globals zeroed per
  slot as on the GPU), and compares the state every frame and each output's drawn values through `kernelOutputKsl`.

## Alternatives considered

- **Export the private KSL builders from `kernelShader.ts` for the test** — a test-only export (CLAUDE.md). The lowering
  is a job of its own, so it gets its own module that `kernelShader.ts` imports.
- **Split `kslJs.ts` into parser and compiler** — one pipeline with one importer; a split would add an interface used
  once and need no fewer collaborators.
- **Split `nativeWriter.ts` by source format** — both formats write through the same tileset writer and helpers; a
  split would export those helpers between three files for no fewer dependencies.

## Consequences

**Positive**
- The executors and the Babylon draw depend on the format, not on the graph compiler.
- The KSL lowering is held to the JavaScript executor as a whole, not only step by step.
- Particle Speed in Initialize reads the same on every executor.

**Negative / costs**
- The parity test runs the dead-list (WebGPU) spawn pass's order only through the shared `k_run`; the atomics that
  pick free slots are not emulated, and depth collision (GPU only) is left out of it.
- Generated simulation shaders change by one line (`k_speedMod = 1.0;` in `k_run`'s spawn path).

## Deprecates

Nothing.

## Open questions

- `kslJs.ts` gives 0 for an unsigned integer divided by 0, where WGSL gives the dividend (GLSL leaves it undefined), and
  it accepts float `%`, which GLSL ES lacks. Neither is used by any KSL in the engine today.

## References

- `src/engine/tests/kernelParity.test.ts`, `src/engine/tests/particleKernel.test.ts` ("gives a newborn's Particle Speed …").

## As built

- Moved: the format half of `src/engine/scene/particleKernel.ts` → `src/engine/scene/particleKernelProgram.ts`; the
  KSL lowering of `src/engine/render/particles/gpu/kernelShader.ts` → `src/engine/render/particles/gpu/kernelKsl.ts`.
- Lines: `kernelShader.ts` 1102 → 848, `kernelKsl.ts` 263; `particleKernel.ts` 1002 → 659, `particleKernelProgram.ts` 376.
- Before the speed fix, the generated WGSL and GLSL (simulation with and without the dead list, both draws, material
  vertex code) were byte-identical to the old module's for the templates and samples.
