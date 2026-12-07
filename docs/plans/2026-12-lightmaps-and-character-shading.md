# Lightmaps (ADR 0690), skin/hair/eye and parallax (ADR 0691), then the tech demo

Owner's brief (2026-12-07): an architecture pass, then build 0690 and 0691 overnight, merging each milestone to
master once its checks pass; then start a coastal-village tech demo sample showing every engine feature at the
highest settings (CC0 art where reachable, 2D on an in-world render-texture screen).

Rules as usual: CLAUDE.md, `.claude/skills/architecture/SKILL.md` (wave process, at most 4 worktree agents, agents run
typecheck and `test:quick -- related` only, the coordinator runs affected e2e once per milestone), ADRs updated when
the build changes them, implementation-status rows per record.

## M0 — architecture pass

| Task | ADR | Owner files |
|---|---|---|
| `phaseRun` into the core (scene → render cycle and SDP violation) | 0692 | `core/phaseRun.ts`, `SceneManager.ts`, `pipelineReadiness.ts` |
| Split `render/babylon/frameGraph.ts` (1,411 lines) before 0691's subsurface pass | 0693 | `frameGraph*.ts` |
| Split `render/babylon/materials.ts` (built-in shaders as one table) before 0691's shaders | 0694 | `materials.ts` and callers |

## M1 — lightmaps (0690)

| Task | Depends on | Files |
|---|---|---|
| L1 Rust bake core: BVH, texel rasterisation, path tracer, À-trous denoise, dilation, seams; wasm build; Tauri command | — | `native/lightbake/`, `src/plugins/lightmaps/editor/wasm/`, `src-tauri/` |
| L2 UV2 at import (xatlas), `lightmapUVs` import setting, `.mycomesh` v6, built-in shape UV2 | — | `src/engine/models/lightmapUv/`, `models/bakedModel.ts`, import settings |
| L3 renderer-neutral rules: `myco.lightmaps@1`, atlas packing, input hash, directional encode/decode, bake input assembly | L1 interface | `src/engine/render/lightmaps/` |
| L4 runtime: `MeshRenderer.contributeGI`/`lightmapScale`, `Light.bakeMode`, lightmap material plugin at `irradiance`, per-instance scale-offset in batches, baked-light exclusion, warm-up key | M0 (0694) | `render/components.ts`, `render/babylon/lightmapPlugin.ts`, `meshBatches.ts`, `lighting.ts` |
| L5 plugin `myco.lightmaps`: Lighting panel, bake orchestration, RGBD files, probe volumes from the tracer, debug view, out of date | L1–L4 | `src/plugins/lightmaps/` |

## M2 — skin, hair, eyes, parallax (0691)

| Task | Depends on | Files |
|---|---|---|
| S1 parallax: fields, height packed into normal alpha, tier steps, graph node | M0 (0694) | `scene/material.ts`, `render/babylon/parallax.ts` |
| S2 new PBR points `directDiffuse`, `directSpecular`, `finalDiffuse`, pinned by tests | — | `pbrInjection.ts` |
| S3 skin: fields, Burley profile maths, diffuse split, `subsurface` pass, pre-integrated fallback, translucency, dual-lobe specular | S2, M0 (0693) | `render/subsurface.ts`, `render/babylon/skinMaterial.ts`, `subsurfacePasses.ts` |
| S4 hair | S2 | `render/hairShading.ts`, `render/babylon/hairMaterial.ts` |
| S5 eye | S2, S3 | `render/eyeShading.ts`, `render/babylon/eyeMaterial.ts` |
| S6 graph targets `skin`, `hair`, `eye` | S3–S5 | `render/shaderGraph/` |

## M3 — tech demo sample

`samples/techdemo/` (coastal village). Started once M1 and M2 are merged, or earlier on the parts that don't need them.
