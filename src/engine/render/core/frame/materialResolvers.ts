/**
 * @internal The port through which a material kind the core frame's material rows do not resolve themselves delivers
 * its resolver (task D21′, `docs/design/0827-render-core/core-frame.md` §5's row D21′): the shader graph and shader
 * assets (D6), plugin shader contributions (D5a), hair, skin, eye and subsurface (D18′). Each registers once with
 * {@link registerMaterialResolver}; the material writer (`materialRows.ts`) asks it, and no later task edits that file.
 *
 * **The contract.**
 * 1. **What a resolver is shown.** For each material a slot draws, the writer resolves the library's policy first
 *    (`materialResolution.ts`: slot sources, the asset, the shared script Material, a Material instance, the
 *    renderer's overrides) into a {@link MaterialSource}: the path drawn, its kind, the settings with the built-in
 *    values applied (`materialValues.ts`), a graph's path, the values a graph's properties take, and the slot's own
 *    overrides. A source is the writer's and lives as long as rows draw it: read it, never keep or change it.
 * 2. **Claiming.** {@link MaterialResolver.claims} is asked when a source is resolved (a material file read anew, a
 *    script value or an override changed, a resolver registered or removed, a resolver's `version` moved), never in a
 *    steady frame. The first resolver registered that claims a source draws it; none claiming, the writer draws it
 *    as its header says (the default surface for a graph, the built-in surface otherwise) and warns once through
 *    `cannotDraw` for a kind it has no surface for. A claimed source is not warned of: the resolver draws it.
 * 3. **The draw columns.** {@link MaterialResolver.rowState} may change the row's surface kind, flags and cutoff from
 *    what the writer resolved (filled in `out` before the call). It must answer the same for the same source and
 *    surface until its `version` moves: the World's rows key their runs by it.
 * 4. **The surface columns.** {@link MaterialResolver.write} is called with `out` filled as the writer would write the
 *    row (the built-in surface, the slot overrides applied, `shadingModel` from the shader, `shadingParams` zero,
 *    revision 12's shader words, values and further textures zero: the built-in `lit`) and
 *    sets what its kind holds. Textures are taken through `textures.take`, one a slot (`MATERIAL_TEXTURE_*`): the row
 *    then holds that texture and gives it back when it is rewritten or freed; a slot not taken holds what the writer
 *    took for it. It returns true while a texture it named has no handle yet (0): the row is written again when the
 *    texture source's version moves. Called when a row is made or rewritten, never in a steady frame.
 * 5. **Its version.** `version`, when present, moves whenever what it answers for a source may have changed (a graph
 *    recompiled): every source is resolved again and asked again. A steady frame reads it once.
 * 6. **Costs.** Nothing a frame: a resolver is asked only as above, and allocates only when it is.
 *
 * Imports nothing of Babylon and nothing under `render/babylon/` (`src/engine/tests/coreFramePath.test.ts`).
 */
import type { MaterialSettings } from "../../../scene/material";
import type { SurfaceInfo, TextureInfo } from "../../../scene/models";
import type { GraphValue } from "../../../scene/shaderGraph";
import type { TextureUsage } from "../../feature/services";
import type { MaterialPropertyValue } from "../../meshRenderer";
import type { MaterialSurface } from "../MeshWriter";

/** A texture a material reads: an image's project path (a material asset's), or a model's own texture. */
export type MaterialTextureRef = string | TextureInfo;

/**
 * What a material row's draw columns hold (`MeshWriter.writeMaterial`'s surface kind, flags and cutoff), as the
 * material it draws with resolves.
 */
export interface MaterialRowState {
  /** `MATERIAL_SURFACE_OPAQUE`, `_CUTOUT` or `_TRANSPARENT`. */
  kind: number;
  /** `MATERIAL_FLAGS` bits: `DOUBLE_SIDED`, `DEPTH_PREPASS`, `CASTS`. */
  flags: number;
  /** The alpha test's threshold: a cutout's, and a blended surface's with a depth prepass; 0 otherwise. */
  alphaCutoff: number;
}

/**
 * What a slot draws, as the library resolves it: `asset` a built-in material asset (lit, unlit, physical, hair, skin,
 * eye, subsurface: `settings.shader` says which); `graph` a shader graph or shader asset (named directly, or a
 * material's `shader`); `default` the default material (a path that names no material, or a Material instance of no
 * asset); `surface` the model surface's own material.
 */
export type MaterialSourceKind = "asset" | "graph" | "default" | "surface";

/** A material as a slot draws it (see the file's header, point 1). */
export interface MaterialSource {
  readonly kind: MaterialSourceKind;
  /** The material asset, shader graph or shader asset drawn ("" for the default and the model's own). */
  readonly path: string;
  /**
   * The settings it draws with: the asset's with the shared script Material's, a Material instance's and the
   * renderer's built-in values applied (`asset`, `default`); a graph material's file as authored (`graph`; null for a
   * graph or shader named directly); null for `surface`.
   */
  readonly settings: MaterialSettings | null;
  /** The shader graph or shader asset (`graph`), else null. */
  readonly graph: string | null;
  /** The script Material's and the renderer's values over the asset's `properties`, as material-file data (`graph`); null when none. */
  readonly values: Readonly<Record<string, GraphValue>> | null;
  /** The renderer's overrides of this slot (`setMaterialProperty(name, value, slot)`: linear colours), or null. */
  readonly slotValues: ReadonlyMap<string, MaterialPropertyValue> | null;
}

/**
 * A material row's columns as a resolver sets them: the surface columns, revision 11's shading model, and revision
 * 12's words of the row's pipelines (CM3 seam S0g). The core draws a row with the shader its `shader`, `keywords`,
 * `features` and `shadingModel` compose, in all four passes: a shader, a keyword or a feature nobody registered with
 * the core has no pipeline, and the row's draws are skipped and counted.
 */
export interface MaterialColumns extends MaterialSurface {
  /** One of `SHADING_MODEL_*` (revision 11). */
  shadingModel: number;
  /** The shading model's two vec4 of values (revision 11's `shading_params`); zero unless set. */
  readonly shadingParams: Float32Array;
  /**
   * The material's shader (revision 12's `shader`): 0, the built-in `lit`, unless set; from 9 on the id a shader
   * graph or a shader asset was registered with (tasks D6, D22).
   */
  shader: number;
  /** The shader's keywords the material turns on (revision 12's `keywords`): 64 bits, the low word first, bit `i` the shader's keyword `i`; zero unless set. */
  readonly keywords: Uint32Array;
  /** The frame's features the material turns on (revision 12's `features`; task D5a): 64 bits, the low word first; zero unless set. */
  readonly features: Uint32Array;
  /**
   * Where the material's own values are (revision 12's `values`; reserved for task D6, the first with such a block):
   * a host buffer's handle, the byte offset of this material's block, its bytes, and a word that stays zero. Zero
   * unless set.
   */
  readonly values: Uint32Array;
  /**
   * The textures beyond the surface's four (revision 12's `textures`): slot `MATERIAL_TEXTURE_OCCLUSION` (4) and the
   * seven after it, at lanes 0 to 7. Set through `textures.take`, which holds each for the row; read-only here.
   */
  readonly textures: Uint32Array;
  /** The samplers of `textures` (revision 12's `texture_samplers`): `MATERIAL_SAMPLER` bits, four a texture, slot `4 + t` at bits `4t`; 0 unless set. */
  textureSamplers: number;
}

/** How a resolver takes the textures a row reads (see the header, point 4). */
export interface MaterialResolverTextures {
  /**
   * The core's `TextureId` of `texture` read as `usage`, held by the row in slot `slot`: one of the surface's four
   * (`MATERIAL_TEXTURE_*`, 0 to 3) or of revision 12's eight more (4, `MATERIAL_TEXTURE_OCCLUSION`, to 11). 0 while
   * it has none, and for a slot a row does not have.
   */
  take(slot: number, texture: MaterialTextureRef, usage: TextureUsage): number;
}

/** A material kind's resolver (see the header). */
export interface MaterialResolver {
  /** For messages: the task or plugin it comes from. */
  readonly name: string;
  /** Moves when its answers may have changed (point 5). */
  readonly version?: number;
  /** Whether it draws `source` (point 2). */
  claims(source: MaterialSource): boolean;
  /** Changes the draw columns resolved into `out` (point 3). */
  rowState?(source: MaterialSource, surface: SurfaceInfo, out: MaterialRowState): void;
  /** Sets the surface columns of a row of `surface` drawn with `source` (point 4); true while a texture is not there yet. */
  write(source: MaterialSource, surface: SurfaceInfo, out: MaterialColumns, textures: MaterialResolverTextures): boolean;
}

const resolvers: MaterialResolver[] = [];
/** Each resolver's `version` when last read, by index. */
const seen: number[] = [];
/** Counts registrations, removals and moves of a resolver's `version`: only ever grows. */
let changes = 0;

/** Registers `resolver` after those registered before it; returns its removal. Every source is resolved again. */
export function registerMaterialResolver(resolver: MaterialResolver): () => void {
  resolvers.push(resolver);
  seen.push(resolver.version ?? 0);
  changes++;
  return () => {
    const i = resolvers.indexOf(resolver);
    if (i < 0) return;
    resolvers.splice(i, 1);
    seen.splice(i, 1);
    changes++;
  };
}

/** Moves when a resolver is registered or removed, or a resolver's own `version` moves. Allocates nothing. */
export function materialResolversVersion(): number {
  for (let i = 0; i < resolvers.length; i++) {
    const v = resolvers[i]!.version ?? 0;
    if (seen[i] !== v) {
      seen[i] = v;
      changes++;
    }
  }
  return changes;
}

/** The first registered resolver that claims `source`, or null. */
export function materialResolverFor(source: MaterialSource): MaterialResolver | null {
  for (let i = 0; i < resolvers.length; i++) if (resolvers[i]!.claims(source)) return resolvers[i]!;
  return null;
}
