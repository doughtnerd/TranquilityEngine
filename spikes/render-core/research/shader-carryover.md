# Shader carry-over to an engine-owned wgpu render core

Scope: what of the engine's shader text survives dropping Babylon 9.32 for a Rust/wgpu core (wasm now, native GPU later, WebGPU only). Repo state: worktree `scripting-gaps-a49e1a`, 2026-12-23. All counts are lines, from scripts in the session scratchpad (Python; no Node on this machine). "(est.)" = estimate, "[U]" = unchecked.

## 1. The engine's own shader text

**How I classified.** A scanner pulled every template literal of 2+ lines from non-test `src/`, `samples/`, `native/` (`.ts/.tsx/.js/.mjs`, 535 hits; audio, localisation, export, wiki-tool hits were false positives and dropped, leaving 522 literals, 18,193 lines). Markers:
- KSL: `/* KSL */` tag, or `FN(`, `UNIFORM(`, `TEXTURE2D(`, `VAR(K`, `KF/KV2-4/KU/KI/KB/KM3`.
- GLSL: `gl_FragColor|gl_Position|#version|precision highp|varying T n|void main(|uniform float/vec…`.
- WGSL: `@fragment|@vertex|@compute|fn x(|var<…>|vec3f|vec3<|textureSample|struct {|let x`.
- Babylon dialect: `uniform n: T;`, `varying n: T;`, `attribute`, `fragmentInputs`, `vertexOutputs`, `vertexInputs`, `fragmentOutputs`, `uniforms.`, `#include<`, `#define/#if/#ifdef/#endif`, `FragmentInputs`.
- A literal that is WGSL with an entry point and none of the dialect markers is "plain entry"; WGSL without an entry point and without markers is a "function library" (plain). "Injected" = literal in a file that defines a `MycoMaterialPlugin` or calls `getCustomCode`.

| Kind | Lines | Literals | Plain WGSL a device accepts as is | Babylon-dialect WGSL | Injected into a Babylon shader |
|---|---:|---:|---:|---:|---:|
| WGSL, plain entry (compute kernels, raw-device passes: gi, vsm, manyLights, distanceField, clusters, crowds, visibility, debug views) | 5,575 | 90 | 5,575 (see note A) | 0 | 0 |
| WGSL function libraries without entry (vsm receiver, viewLayout, distanceField, crowds, clusters) | 2,263 | 98 | 2,200 | 0 | 63 (graph helpers `wgslHelpers.ts` 119 incl. below, lowRes) |
| WGSL, Babylon dialect | 967 | 56 | 0 | 443 (post/pass shaders registered in `ShaderStore`: 202, other 69, free 172) | 524 (plugin files) |
| KSL sources (0250) | 8,399 | 210 | 0 as source; emits plain WGSL fns | 1,402 sit in files that register `ShadersStoreWGSL` (taa, upscaler, ssgi, bloom, sky…) | 264 in plugin files (heightFog, water, hair, cutout…) |
| GLSL twins (to drop) | 989 | 68 | – | – | 508 in plugin files |
| **Total** | **18,193** | **522** | | | |

Not counted by the literal scan: string arrays joined with `"\n"` (water 45, lights2DShaders 38, decals 20, ribbon 14, graphMaterial 13 …; ~148 lines [U]) and one-line snippets built from helper calls (most plugin `getCustomCode` bodies are 3–10 lines and delegate; 294 lines over 37 plugins). So per-plugin shader text below is a floor.

- KSL: 8,399 lines (6,084 in non-Babylon files: rule/math libraries concatenated into compute kernels or passes; 2,315 in Babylon-bound files). `shaderSource.ts` (182 lines) + `kslJs.ts` (1,091) translate KSL to WGSL, GLSL and JS (`.text("wgsl")` 81 call sites, `.text("glsl")` 28). Plain WGSL is the output; the only Babylon spelling is `UNI(x)` → `uniforms.x` and the `declarations: "omit"` option (`shaderSource.ts:19-40`). Dropping GLSL deletes one emitter and 28 call sites.
- 37 post/pass shaders are registered by hand in `ShaderStore.ShadersStoreWGSL[...]` across 22 files, wrapped as `varying vUV: vec2f;\n<KSL text>\n@fragment fn main(input: FragmentInputs)…` (e.g. `render/babylon/bloomPass.ts:30`). The glue is 1–3 lines each; the maths is KSL.
- Shader-graph node snippets: 65 `emit` sites in `shaderGraph/nodes.ts` (984 lines, ~61 node types [U]), single-line expressions; helper functions `wgslHelpers.ts` 162 lines. See section 5.
- Compute shaders: 55 files contain `@compute`; 205 `var<storage, read>`, 82 `read_write`, 37 `var<uniform>`, `@workgroup_size` 33×64, 33×`${WORKGROUP}`, 15×(8,8). They go straight to `device.createShaderModule` (`gpuKernels/webgpu.ts:56`), no Babylon processor.

**Note A (matters for native).** 57 of 90 plain-entry literals (4,572 of 5,575 lines) contain TypeScript `${…}` interpolation (workgroup size, array sizes such as `array<vec4f, ${MOST_RECTS}>`, bind slots). Those are "plain WGSL" only after TypeScript has run. A native build can't run that TS at load time; the expansion has to move to a build step or be ported.

**Tint vs naga: constructs in the plain WGSL that differ between compilers.** None checked against naga's tracker; all [U]. Counts are from the engine's non-test code.

| Construct | Engine use | Risk [U] |
|---|---|---|
| Uniformity analysis (implicit-LOD `textureSample`, derivatives in non-uniform control flow) | `textureSample(` in 16 files, `dpdx/dpdy/fwidth` 36 uses / 12 files; `discard` 101 / 37 files | Tint rejects with an error; naga's analysis is less complete, so naga probably accepts what Tint rejects. Write to Tint's rule. The repo already hit this: `babylonShaderFixes.ts:29` ("an implicit one isn't allowed after a return that depends on the pixel"). |
| `discard` semantics (terminate vs demote to helper) | 101 uses | Differs by version on either side [U]; matters only for derivatives after `discard`. |
| Storage textures | `texture_storage_2d/3d<…, write>` 30 uses (rgba16float 25, r8unorm 3, rgba8unorm 1, rg32uint 1); no `read_write` | Write-only is core; formats need device features on native [U]. |
| `workgroupUniformLoad`, `workgroupBarrier/storageBarrier/textureBarrier` | 10 / 5 files; 48 / 15 files; `var<workgroup>` | `textureBarrier` is a recent addition; naga support [U]. |
| `atomic<…>` | 34 / 22 files | Core in both. |
| `ptr<…>` params | 3 files (`vsm/project.ts`, `shaderAsset.ts`, `shaderAssets.ts`) | Pointer-parameter rules differ between versions [U]. |
| `@interpolate(flat)` | 10 / 4 files | Core. |
| `arrayLength`, `bitcast<>` (148), `pack/unpack*` (42), `textureSampleCompare` (4) | as counted | Core. |
| `f16`, subgroups, `@diagnostic`, `textureGather`, `@align/@size` | **none** | Good: nothing to port. |
| Uniform array layout (16-byte stride) | `array<vec4f, N>` style | Both validate; message text differs. |

Practical check I did not run: feed every plain WGSL (after expansion) to `naga` in CI.

## 2. Babylon's shaders the engine relies on

**Method.** For each root shader, followed `import … from "./ShadersInclude/…"` lines (Babylon's generated JS lists each shader's `#include`s as imports) transitively and counted lines of the shader string. Roots chosen from the engine's imports: `pbrBaseMaterial.pure.js`, `shadowGenerator.js`, `depthRenderer.js`, `geometryRendererTask.js` (10 imports), the frame-graph tasks the engine imports (ssao2, ssr, DoF, FXAA, chromatic aberration, motion blur, copy), `layer.js`, `hdrFiltering.js`, `rgbd*`. Not used: Babylon particles, sprites, GPU particles (engine has its own, `particles/gpu`), and `@babylonjs/gui` draws to a 2D canvas, no shader. Whole `ShadersWGSL` folder: 15,581 lines in 329 files, so the engine-relevant 10,008 is about two thirds.

| Group | Entry files (lines) | Include files (n) | Include lines | Total | Lines with `#` directives / `uniforms.` / `fragmentInputs` / `scene.` / `mesh.` |
|---|---|---:|---:|---:|---:|
| PBR | `pbr.vertex` 255, `pbr.fragment` 569 | 97 | 5,223 | **6,047** | 3,604 (60%) |
| Shadow map | `shadowMap.vertex` 67, `.fragment` 27, `depthBoxBlur` 5 | 23 | 592 | **691** | 540 (78%) |
| Depth + geometry (prepass, normals, velocity) | `depth.*` 97, `geometry.vertex` 212, `geometry.fragment` 304 | 33 | 1,328 | **1,941** | 1,360 (70%) |
| Post (SSAO2, SSR2 + blur + combiner, DoF CoC + merge, FXAA, chromatic, motion blur, pass, bilateral, `postprocess.vertex`) | 452 | 3 | 420 | **872** | 407 (47%) |
| Layer, rgbd encode/decode, hdrFiltering, copyTextureToTexture | 71 | 4 | 386 | **457** | 178 (39%) |
| **Engine-relevant total** | | | | **10,008** | **6,089 (61%)** |
| Not counted: gizmo/editor (`default.*`, `color.*`) | 576 | 64 | 2,452 | 3,028 | the new core draws gizmos itself |

Top PBR files by lines: `pbr.fragment` 569, `pbrBlockSubSurface` 423, `lightFragment` 387, `pbrBlockReflection` 311, `shadowsFragmentFunctions` 293, `pbr.vertex` 255, `pbrBlockClearcoat` 254, `pbrBlockSheen` 187, `vertexPullingDeclaration` 179, `pbrBRDFFunctions` 173, `pbrBlockReflectivity` 161.

Babylon-side shader processing, which the new core needs a replacement for (counted separately): `shaderProcessor.js` 471, `webgpuShaderProcessorsWGSL.pure.js` 716, `webgpuShaderProcessor.js` 287, `shaderDefineExpression.js` 141, `shaderCode*.js` 196 = ~1,810 lines, plus the engine's patch to them (`patches/@babylonjs+core+9.32.0.patch`, 1,426 lines, 18 files, six of them in the shader/pipeline path).

**What carries.** Babylon is Apache-2.0: copy with licence, version note, "changed" note, and its NOTICE in `THIRD_PARTY_NOTICES.md` (ADR 0545 stage 5).
- Nearly as is (the maths with no directives, uniform or varying references): about 10,008 − 6,089 = 3,919 lines (est.). That is mostly BRDF, sheen/clearcoat/subsurface functions, shadow filtering functions, SSR/SSAO maths.
- Entangled with Babylon's define and uniform system: the 6,089 lines. They need one mechanical pass (section 7) and a preprocessor that understands what is in section 4.
- Dead for us (est. [U]): iridescence, anisotropy-legacy, OpenPBR, glTF-extension branches the engine never turns on. The 313 defines in the PBR closure are not all reachable; not measured.

## 3. Injection points and plugins

`render/babylon/pbrInjection.ts` is 511 lines. `PBR_POINTS` has **33** named points (stage in brackets). It matches regular expressions on Babylon's include-expanded text, in WGSL and GLSL (the GLSL half goes away). Kinds: statement, after, argument, value, read, perLight, perLightAfter, perLightCondition, lighting (two entries), replace. "Plugins naming it" is a word search of each plugin file for the point's name, so it overcounts where the word is also prose [U].

| Point | Stage | Plugins naming it |
|---|---|---|
| worldPosition | V | graph, ribbon, water |
| previousPosition | V | wind (detailMaterial) |
| albedoBlock | F | graph, impostor, terrain, water |
| surfaceNormal | F | decalSurface |
| reflectivity | F | decalSurface, decals, graph, impostor, mipBias, water |
| clearcoatNormal | F | graph |
| reflectanceFactors | F | graph, skin |
| probeReflection | F | gi, planarReceiver, probeBlend |
| clearcoatRadiance | F | gi |
| lightShadow | F | cloudShadow, contactShadow, cookie, manyLights, skin |
| lightSkip, lightTotals | F | manyLights |
| areaLighting, areaSpecularFresnel | F | areaShape |
| geometryNormalAlpha, linearVelocityBlue | F | geometryFlags |
| irradiance | F | ambientOcclusion, gi, hair, lightmap, manyLights, mipBias, probeVolume, skin |
| translucencyFront, translucencyIrradiance | F | skin |
| directDiffuse | F | eye, hair, skin |
| directSpecular | F | hair, skin |
| finalDiffuse | F | ambientOcclusion, hair, lights2D, skin |
| alphaTestCutoff | F | cutout, hair |
| parallaxMaxSamples, parallaxIterations | F | parallax |
| clearcoatParams, sheenRoughness, subSurfaceIntensity, thicknessParam, refractionInfos, iridescenceParams | F | graph (sheenRoughness also mipBias) |
| sheenColor | F | graph, babylonShaderFixes |
| anisotropy | F | graph, hair, heightFog, manyLights, mipBias |

Babylon's own `CUSTOM_*` points are also used: `CUSTOM_FRAGMENT_DEFINITIONS` (about 30 plugins), `…MAIN_BEGIN`, `…BEFORE_LIGHTS`, `…BEFORE_FRAGCOLOR`, `…UPDATE_ALPHA`, `…MAIN_END`, `CUSTOM_VERTEX_DEFINITIONS`, `…UPDATE_POSITION`, `…UPDATE_WORLDPOS`, `…MAIN_END`.

**Lines injected per point are not measurable statically**: plugins hand code to the module through helpers (`getCustomCode` bodies are 294 lines over 37 plugins, mostly calls). The column below is the shader text found in literals of the plugin's file (WGSL + KSL, GLSL excluded; "–" = built from helpers, [U] floor).

| Plugin (file in `render/babylon/`) | Adds | Text |
|---|---|---:|
| ambientOcclusion | AO texture sample into irradiance and diffuse | 17 |
| areaShapes | LTC area-light lighting and Fresnel; KSL | 18 |
| babylonShaderFixes | regex fixes to Babylon's own bugs (sheen, iridescence, clamp, clustered skip, PCSS) | 6 |
| cloudShadow | cloud shadow term | 7 |
| clusterVertexPull, crowdVertexPull | vertex pulling, storage buffers | – |
| contactShadow | contact-shadow texture | 14 |
| cookie | light cookie atlas | 8 |
| cutout | hashed alpha cutout; KSL | 11 |
| decals, decalSurface | decal buffer, projected normal and albedo | 28, – |
| depthPrepassAlpha | alpha in the prepass | – |
| eye | eye shading | – (KSL in `eyeShading.ts` 87) |
| geometryFlags | normal-alpha and velocity outputs | – |
| gi | probe and screen GI into irradiance and reflection | 9 |
| graph | shader graph code (section 5) | 14 |
| hair | hair shading, hashed alpha tick | 9 (KSL in `hairShading.ts` 86) |
| heightFog | analytic and froxel fog; KSL | 143 |
| impostor | octahedral impostor sampling | – (KSL `impostorShading.ts` 90) |
| kernelMaterial | GPU particle vertex | – |
| layeredQuads (2 plugins) | quad mask, sprite UV | – |
| lightmap | lightmap irradiance, second UV | 28 |
| lights2D | 2D lights into final colour | – (KSL elsewhere 62) |
| lodFade | dither cross-fade | 18 |
| manyLights | many-lights loop, froxel lookup | 16 |
| mipBias | texture LOD bias on reads | – |
| overdraw | debug view | – |
| parallax | parallax occlusion | 39 |
| planarReceiver | planar reflection | 14 |
| impostorBaker (capture) | baking outputs | – |
| probeBlend | probe blending | 31 |
| probeVolume | probe volume irradiance | 34 |
| refraction | refraction sample | 6 |
| ribbon | ribbon vertices | – |
| shadowBudget | shadow count limit, no text | – |
| skin | SSS, translucency, shadow slots | 88 (KSL 8) |
| softParticles | depth fade | 16 |
| wind (detailMaterial) | vertex wind and previous position | 60 |
| terrain | splat albedo, vertex | 101 |
| water | waves, foam, reflection | 75 (KSL) |

That is 40 files, 42 plugin classes by `extends MycoMaterialPlugin` (ADR 0821 says 41: the extra is the abstract base or a count date difference [U]). Uniform, sampler and varying counts per plugin were not tabulated [U].

## 4. Defines and variants

- **How a variant is chosen today.** Babylon defines from the mesh and material state (313 distinct define names in the PBR closure, 1,355 `#if/#ifdef/#elif` lines, 569 `defined(`, 165 conditions with `&&`/`||`, 143 `#elif`, 13 `#include<x>[0..N]` loops, 8 `[0..` per-light includes) plus the engine's own: 116 distinct `MYCO_*` define names and 5 `KW_*` (ADR 0106: boolean keyword → `KW_NAME`, enum → one of `KW_NAME_VALUE`; `variants: "all"` warms every combination up to 16 per material). 38 non-test files implement `collectDefines/prepareDefines`. Source `#` lines in engine non-test code: 109 `#if`, 282 `#ifdef`, 19 `#ifndef`, 33 `#define`, 61 `#else`, 11 `#elif`. Per-pass variants: ADR 0816 (variants follow the renderer and the pass, never the view; orthographic and perspective are no longer a switch). Quality tier changes which defines and which passes exist (ADR 0698 §: conversion reads "every engine setting"; the cache key in `shaderCodeStore.ts` is that list plus the defines).
- **Numbers the ADRs state.** About 475 effects in the tech-demo load profile (ADR 0698, Context). A tier "makes 400 to 700 shaders at 55 to 100 kB" (ADR 0821, gap 16 passage near line 745); Low "388 shaders took 15.9 s to make (41 ms each) and 392 pipelines compiled"; Cinematic → Low showed 699 programs against Low's own 467 (gap 17, line 254). These are all passes, not only lit; the lit-only count is not stated [U].
- **A replacement preprocessor must support** (from Babylon's PBR text and the engine's own): `#define NAME` and `#define NAME value`; `#ifdef/#ifndef/#if/#elif/#else/#endif` with `defined()`, `!`, `&&`, `||`, integer comparisons; `#include<name>` and the `#include<name>[0..N]` unrolled-per-light form (13 uses; `{X}` index substitution, ADR 0222 "perLight"); defines with values; per-define cache keys; plugin injection at named points (or a better slot system). Not needed: function macros (0 `#define f(` in Babylon's PBR closure), `#undef` (0).
- **Cost today, and why it matters.** After the engine's patch (gap 6), a new variant costs 6 ms headless, 4.5 ms of it the conversion; 41 ms in the owner's load line. A Rust preprocessor can run once per variant off the main thread or at build time for the fixed variants; a store of converted code (gap 12, `shaderCodeStore.ts` 387 lines) becomes unnecessary if conversion is that fast.

## 5. The shader graph

- Compiler: `shaderGraph/compile.ts` 559 + `graphWalk.ts` 651 + `nodes.ts` 984 + `wgsl.ts` 83 + `wgslHelpers.ts` 162 + `shaderAsset.ts` 190 + `fogGraph.ts` 138 + `kslHelpers.ts` 151 + `subGraphs.ts` 35 = 2,953 lines. Pure TypeScript, no Babylon import (`compile.ts:2-8`).
- **Emits** WGSL **chunks**, not whole shaders: `CompiledShaderGraph` has `vertex.{declarations, body, offset, varyings}` and `fragment.{declarations, body, baseColor, alpha, metalness, roughness, emission, normal…}` (`compile.ts:29-60`). A plugin splices them into the PBR material at the points of section 3 (graph uses 13). Fog graphs compile to KSL for the froxel pass.
- **Targets** (12, `scene/shaderGraph.ts:40`): lit, unlit, physical, hair, skin, eye, subsurface, decal, sprite-lit, sprite-unlit, sprite-custom-lit, fog.
- **Tied to Babylon's structure.** Lines mentioning Babylon names (`fragmentInputs`, `vertexOutputs`, `uniforms.`, `scene.view`, `normalW`, `vPositionW`, `CUSTOM_`, `MYCO_`): compile 13, nodes 4, graphWalk 8, wgsl 31 of 83, wgslHelpers 9, shaderAsset 14, kslHelpers 7, fogGraph 1 = 87 lines. Specific: built-in expressions are `fragmentInputs.vMycoUv`, `fragmentInputs.vPositionW`, `scene.vEyePosition`, `scene.view` (`wgsl.ts:45-52`); uniforms are read as `uniforms.<name>` (`wgsl.ts:30`, `compile.ts:212`); varyings are declared into Babylon's 16-output budget (`wgsl.ts:24-27`); helper `mycoSampleBias` reads `uniforms.mycoMipBias` (`compile.ts:197`). The node library (984) and the walk (651) are renderer-independent. Estimate: about 90 lines of the emitter change; the rest carries (est.). The graph's "slots" are the real dependency: if the new core's lit shader offers the same 33 slots with the same names, the emitter needs only the 87 lines changed.

## 6. Uniform and binding model

- Shader text addresses Babylon's model as follows (counts over non-test `src/`): `uniforms.<x>` 354 uses in 62 files (the material and loose values), `fragmentInputs.` 190 / 56 files, `vertexOutputs.` 122 / 25, `vertexInputs.` 93 / 24, `fragmentOutputs.` 48 / 34, `scene.view` 19 + `scene.vEyePosition` 16 + `scene.projection` 5 (the scene UBO), `mesh.world` 1 (mesh UBO), `normalW` 71 / 20, `vPositionW` 97 / 27. Plain kernels use `@group(0) @binding(n)` (330 uses; groups 1 and 2: 9 and 6), their own layout, no Babylon.
- **Babylon's layout.** Scene, mesh and material UBOs plus one loose-uniform block (`uniforms`) per material, rewritten for every draw. The processor (`webgpuShaderProcessorsWGSL`) assigns bindings and builds one bind group per draw; texture and sampler pairs are separate bindings.
- **Engine layers on top.** `viewValues.ts` (278 lines) patches the processor so "view values" (a `VIEW_VALUES` regex of ~45 name families: fog, previous view-projection, TAA jitter, light matrices, cascade values, `myco*` values, `uMycoTime`, `uMycoMainLightDir`…) move into their own `ViewValues` block written once per view; `viewUniforms` var in the patched processor. ADR 0735 (kept material values), 0737 (played-back draws): `steadyDraws.ts` 338, `steadyMaterials.ts` 239, `replayedDraws.ts` 387, `drawStamps.ts` 535, `drawBundles.ts` 263 lines = 1,762 lines of TS that exist because Babylon rebinds everything every draw. Gap 27 itself says one layout of view values every lit shader declares, written once per pass, as Unreal's view uniform buffer, "would leave none" (`0821:894-899`).
- **What a new core must reproduce for text to carry over:** (1) `uniforms.<name>` access (a struct named `uniforms` in a bind group, field names as today; cheap); (2) `fragmentInputs/vertexOutputs/vertexInputs` struct names (cheap: a prelude per stage, or rewrite by script); (3) `scene.view`, `scene.vEyePosition`, `scene.projection`, `normalW`, `vPositionW`, light structs and their per-light arrays (needed by the copied Babylon PBR); (4) texture/sampler naming `name` + `nameSampler` and the 16-sampler limit (patch `MycoShareShadowSamplers` shares shadow samplers; the new core should share them by design).
- **Simpler to redesign (recommended).** One `View` uniform buffer (camera, jitter, fog, cascades, lights' matrices, the 45 value families) written once per pass; one `Material` buffer per material (the 40 plugins' values); instance data in storage buffers; bind groups by change rate (view / material / draw). That removes the need for 1,762 lines of draw-keeping glue and patch code, and makes ADR 0735/0737 largely moot. Cost: every `uniforms.<x>` for a view value in a plugin's text becomes `view.<x>` (a scripted rename; 354 reads over 62 files, of which the view ones are the 45 families above).

## 7. Carry-over estimate (est.)

Engine shader text, 18,343 lines = 18,193 counted literals + ~150 from string arrays [U].

| Class | Lines | Arithmetic | Note |
|---|---:|---|---|
| Carry unchanged: plain WGSL (compute, kernels, raw-device passes, libraries) | 7,662 | 5,575 + 2,200 − 113 (graph helpers) | Needs the TS `${}` expansion moved to build time (Note A); 4,572 + 1,324 of these lines are in interpolated literals. |
| Carry unchanged: KSL sources | 8,399 | as counted | Source unchanged; drop the GLSL emitter. |
| Mechanical rewrite: Babylon-dialect WGSL and injected fragments | 1,293 | 967 + 113 + 63 + ~150 | Script: `uniform n: T;` / `varying n: T;` lines → struct fields; `fragmentInputs.`/`vertexOutputs.`/`uniforms.` → the new core's names; `#include<>`/`#if` unchanged if our preprocessor keeps them. |
| Dropped: GLSL twins | 989 | counted | Plus the GLSL halves of `pbrInjection.ts` patterns and 28 `.text("glsl")` sites (not in this table's base). |
| Total engine text | 18,343 | 7,662 + 8,399 + 1,293 + 989 | check: 18,343 |
| **Carries unchanged or by script** | **17,354** | 7,662 + 8,399 + 1,293 | 95% of the engine's text (est.) |
| Hand rewrite (TS around the text, not in the base) | ~700 | `pbrInjection.ts` 511 + `wgsl.ts` 83 + other graph glue ~87 | The regex injection layer becomes the slot layer of the new PBR template; plugin glue (40 files, 294 `getCustomCode` lines plus uniforms/samplers lists) re-registers against the new material API. |
| Babylon lines to copy in, nearly as is | 3,919 | 10,008 − 6,089 | BRDF, filtering, SSR/SSAO maths (est.) |
| Babylon lines to copy and convert (directives/uniform refs) | 6,089 | counted | Script plus review; includes PBR 3,604, depth/geometry 1,360, shadow 540, post 407, misc 178. |
| Babylon shader total | 10,008 | 3,919 + 6,089 | |

Hand-rewritten shader code in the new core (est.): the PBR template and its slot layer (the structure of `pbr.fragment` 569 lines + `lightFragment` 387 + the 33 slots) ~1,500 lines (est.), view/material binding glue in Rust ~1,000–1,500 (est.), and a preprocessor ~600–1,000 (est., Rust). Not counted: Babylon's own `Effect`/pipeline caching, the frame-graph tasks (TS/Rust, not shader text).

## Three hardest carry-over problems

1. **The PBR ubershader as a slot template.** Babylon's lit shader is 6,047 lines driven by 313 defines and 1,355 conditionals, and 33 engine injection points are *regexes over its expanded text*. The new core must define the same slots as stable names (not regex), reproduce the unrolled per-light structure and clustered-light loop, and keep 40 plugins and the shader graph's 13 slots working. 60% of the copied lines are entangled.
2. **Binding model, and the kept-draw machinery that depends on it.** 1,762 lines of draw-keeping TS and a Babylon patch exist for Babylon's per-draw uniform writes; the new core should replace this with a view buffer. The shader text assumes `uniforms.`, `scene.`, `fragmentInputs` spelled Babylon's way (about 900 uses), so the rename must be scripted and the plugin value lists re-stated.
3. **One text, two compilers, two hosts.** 4,572 lines of plain compute WGSL are only plain after TS `${}` expansion; the TS KSL translator and plugin code-builders would also have to run (or be ported) for a native build; and Tint and naga differ in uniformity checking, `discard` and storage-texture details (section 1, all [U]). The text and its preprocessing must be producible without TypeScript at runtime.

## Recommendation

Move to plain WGSL with a module system, not Babylon's dialect with our own preprocessor. Reasons: (a) the new core must produce text both Tint and naga accept, and Babylon's dialect (`uniform x: T;`, `varying`, `fragmentInputs`) is accepted by neither without conversion; keeping it means our own converter forever; (b) a TypeScript preprocessor would have to run on native as well (at build time, or be ported), which is the wrong place for the compiler of a Rust renderer; (c) 95% of the engine's text is already plain or KSL, so the dialect is the minority we convert once with a script (1,293 lines of engine text plus the 6,089 entangled Babylon lines); (d) Bevy, the design reference in ADR 0545, uses naga-oil (`#import`, `#ifdef`, `#define`, shader defs) for exactly this; its feature fit with Babylon's `#include<x>[0..N]` loops and `defined()` expressions needs checking [U]. Write the preprocessor and module resolver in Rust (own code, or naga-oil behind a thin layer), run it at build time for fixed variants and at runtime in wasm for define-driven ones; keep KSL as the source language for shared maths. Convert Babylon's PBR once, by script plus review, into modules with named slots; the shader graph's chunks then fill those slots.
