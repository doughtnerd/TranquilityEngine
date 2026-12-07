# 0694. Babylon materials split into focused modules, with built-in shaders as one table

- **Status:** Accepted
- **Date:** 2026-12-07
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0127, 0225, 0566, 0690, 0691

## Context

`src/engine/render/babylon/materials.ts` (764 lines) did five unrelated jobs behind one import:

- model meshes' shared vertex buffers (ADR 0542 §1): `acquireVertices`/`releaseVertices`, computed normals, `meshOf`,
  `modelSubMeshes`;
- imported models' own materials (0089, 0118): `surfaceTexture` with the KTX2 loader, `surfaceMaterial`,
  `applyLayerExtras`, `variantSurface`, `modelBaseMaterial`;
- built-in material assets (0043, 0052): `pbr`, the engine's light falloff and tangent frame, `applyBuiltinSettings`,
  `builtinTextureSlots`, `setMaterialMap`, `setPhysicalExtras`;
- renderer copies' overrides (0049, 0371): `applyBuiltinOverrides`, `applySlotOverrides`;
- live texture transforms (0371 T24): `setTextureTransform`, `hasLiveTextureTransform`, `tiledTexture`, and the module
  state saying which materials and textures carry one.

Twenty-five files imported it, most for one of those jobs. Knowledge was copied inside it and next to it: the sRGB
texture slots were a hand-written set beside `MATERIAL_MAPS`' own `srgb` flags; the physical layers' values were set
twice (model surfaces and material assets) with the same dozen lines; a model surface's emission, metal/rough and
occlusion maps repeated `setMaterialMap`'s cases; the iridescence thickness defaults (100, 400) were repeated from
`defaultMaterialSettings`; the numeric overrides a slot hands on (`SLOT_NUMBERS`) were a second list of the names
`applyBuiltinOverrides` handled one by one; and the sRGB-to-linear rule for material colours lived here while
`linearColor.ts` owned it for vertex colours.

ADR 0691 adds `skin`, `hair` and `eye` built-in shaders and parallax to material assets, and 0690 a lightmap plugin on
the same PBR materials. With the built-in path spread through `if (settings.shader === "physical")` branches in two
functions, each new shader would have added branches to both.

## Decision

We split `materials.ts` into focused modules and delete it; callers import the module that owns what they use (no
re-export shim):

| Module | Owns |
|---|---|
| `enginePbr.ts` | `pbr()`, the engine's PBR base (tangent frame, 8 lights, `useEngineLightFalloff`) |
| `modelVertices.ts` | `meshOf`, `modelSubMeshes`, the shared vertex buffers and computed normals |
| `modelMaterials.ts` | `modelBaseMaterial`, `SlotAdjust`, model surfaces as PBR, their textures and the KTX2 loader |
| `pbrLayers.ts` | `setMaterialMap`, `setPhysicalLayers`, `setPhysicalExtras`, `isSrgbMap` (from `MATERIAL_MAPS`) |
| `builtinMaterials.ts` | `applyBuiltinSettings`, `builtinTextureSlots`, and `BUILTIN_SHADER_DRAWS` |
| `materialOverrides.ts` | `applyBuiltinOverrides`, `applySlotOverrides`, one `NUMBER_OVERRIDES` table |
| `liveTextureTransforms.ts` | which materials and textures carry a live transform, `tiledTexture` |

Rules that follow:

- **A built-in shader is one entry.** `BUILTIN_SHADER_DRAWS: Record<BuiltinShader, BuiltinShaderDraw>` is keyed by
  `BUILTIN_SHADERS` from `scene/material.ts`; each entry names the `MATERIAL_MAPS` groups it samples and an optional
  `apply(m, settings)` for its own settings. Adding `skin` to `BUILTIN_SHADERS` makes the compiler ask for its entry;
  the shared settings (colour, sides, alpha, lit values) and the texture slot walk stay in one place. A shader that
  isn't built in draws as `lit`, as before. Whether a shader is unlit stays `isUnlitShader`'s.
- **Model surfaces and material assets share the PBR setters.** Both go through `pbrLayers.ts` for texture slots, the
  physical layers' values and the volume/iridescence extras; which slots are colour comes only from `MATERIAL_MAPS`.
- **Material colours go linear through `linearColor.ts`** (`linearColor3`, `setLinearColor3`), the owner of the rule.
- **Live texture transform state stays private** to `liveTextureTransforms.ts`: `modelMaterials` marks flipped
  textures (`flipInMatrix`) and live materials (`keepTextureTransformLive`); `materialOverrides` reads and moves them
  (`liveTextureTransform`, `setCopyTextureTransform`).
- No behaviour changes. Babylon stays imported module by module (`babylonImports.test.ts`).

## Alternatives considered

- **Keep one file and add the new shaders as branches.** Least churn now, but 0691 adds three shaders and parallax and
  0690 a plugin; the file would pass 1,000 lines with every caller still importing all of it.
- **One handler class per built-in shader.** More ceremony than the shaders need: today only `physical` has settings of
  its own, and the entries are data plus one function. A class can replace an entry later if one needs state.
- **A barrel `materials.ts` re-exporting the new modules.** Hides which module a caller needs and keeps the fan-in on
  one name; the architecture rules ask callers to import the owner.

## Consequences

**Positive**
- The largest new module is under 200 lines; each caller imports only the part it uses (previews and batches need only
  `modelVertices`, water and graph materials only `enginePbr`).
- 0691's shaders are one `BUILTIN_SHADER_DRAWS` entry each (plus their `MATERIAL_MAPS` rows and plugins); 0690's
  lightmap plugin attaches beside `pbr()` without touching model or override code.
- Copies removed: the sRGB slot set, the physical layer setters, three map cases, the iridescence defaults, the slot
  numbers list, and the material sRGB-to-linear helpers.

**Negative / costs**
- Seven files where there was one; a reader following a model's material from mesh to override crosses three.
- `docs/architecture/implementation-status.md` rows for 0052, 0075, 0088 and 0118 name `materials.ts`; their paths
  are now the modules above.

## Deprecates

`src/engine/render/babylon/materials.ts` (removed). `useEngineTangentFrame` and `linear` are no longer exported
(nothing outside used them); `linear` and the private `setLinear` became `linearColor3` and `setLinearColor3`.

## Open questions

- The backend's other material colours (fog, lights, 2D materials, water) still call `toLinearSpace` inline; they could
  use `linearColor.ts`'s helpers too.
- `MATERIAL_MAPS`' `shader` field is `"lit" | "physical"`; 0691's maps (height, skin specular) will widen it.

## References

- `src/engine/render/babylon/builtinMaterials.ts`, `pbrLayers.ts`, `modelMaterials.ts`, `modelVertices.ts`,
  `materialOverrides.ts`, `liveTextureTransforms.ts`, `enginePbr.ts`, `linearColor.ts`
- `.claude/skills/architecture/SKILL.md`
