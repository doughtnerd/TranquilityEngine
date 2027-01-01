/**
 * @internal The port through which a material kind the core frame's material rows do not resolve themselves delivers
 * its resolver (task D21′, `docs/design/0827-render-core/core-frame.md` §5's row D21′): the shader graph and shader
 * assets (D6), plugin shader contributions (D5a), hair, skin and eye (D18′). Each registers once with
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
 * 7. **The core it writes for** (CM3 seam S0h). {@link MaterialResolver.write}'s last argument is the `CoreHost`
 *    whose material table the row is in: a resolver that registers a shader for the row (`shaderRegistry(host)`,
 *    `shaderRegistry.ts`: the id it sets in `out.shader`, its keywords' bits) does so there. One resolver serves every
 *    surface's core.
 *
 * **Features and keywords laid over a material** (seam S0h; {@link registerMaterialFeatures}). Only the first
 * claimant resolves a material; a plugin whose shader code belongs on materials it does not resolve (a decal's
 * surface code on every lit material, a lightmap's on those a baked renderer draws) registers a **layer** instead:
 * 1. {@link MaterialFeatures.claims} is asked as a resolver's is (point 2), of every material a row draws, **whoever
 *    resolves it**, and of the model surface's own material too (a source of kind `surface`, which no resolver is
 *    shown). Every layer that claims a source is laid, in registration order.
 * 2. After the row's resolver (or the writer) has set the row's columns, each claiming layer's `features` are turned
 *    on in the row's `features` (each name's bit is the core's, `ShaderRegistry.featureBit`; a name the core refuses
 *    a bit is left out, warned once by the registry) and its `keywords` in the row's `keywords` (each the bit the
 *    row's registered shader gives the keyword; a keyword the row's shader does not have is no keyword of that
 *    material and turns nothing on, as a material's keyword its shader does not declare does nothing).
 * 3. A layer turns bits on and fills its plugin's own values and textures (point 5): it never clears what the resolver
 *    set, and changes no other column. A row no layer claims holds exactly what its resolver wrote.
 * 4. Its `version`, when present, moves when what it claims may have changed: every row is written again, as when a
 *    layer is registered or removed. Nothing a frame.
 * 5. **Its plugin's code, values and textures** (task D5a). A layer that names a `plugin` (a `SlotContribution`) needs
 *    register nothing itself: the writer registers it with each core at the first row it is laid over
 *    (`ShaderRegistry.pluginPlace`), turns its code on in the claimed rows (and the contribution's own `features`),
 *    and calls the layer's `write` with the row's `out`, which holds the plugin's range of the material's block, all
 *    zero, and its texture slots, all white. A value is set by the name the contribution declares it under; a texture
 *    is taken as a resolver takes one (held by the row, read by its image, 0 and written again until it is there).
 * 6. **One block a row**, whose bytes and buffers are the writer's: a resolver whose shader has values registers them
 *    with it (`MaterialShader.uniforms`), writes them into `out.block` from byte 0 and says how many in
 *    `out.blockBytes`, and a plugin's are laid after them, at its own place: so do the eye and every shader graph. A
 *    row whose block the core has no buffer for is said by the material's path and waits for one: a graph's draws the
 *    default surface until then, any other its own with the values zero. Where a plugin finds its place taken (the
 *    material's values reach into it, a texture of the material's is in its slot, the material keeps its values in a
 *    buffer of its own, or its shader's text declares the binding by hand) **the plugin is left off that material**,
 *    warned once by name, and the material draws without it.
 *
 * Imports nothing of Babylon and nothing under `render/babylon/` (`src/engine/tests/coreFramePath.test.ts`).
 */
import type { MaterialSettings } from "../../../scene/material";
import type { SurfaceInfo, TextureInfo } from "../../../scene/models";
import type { TextureUsage } from "../../feature/services";
import type { SlotContribution } from "../../feature/slots";
import type { Material } from "../../Material";
import type { MaterialPropertyValue } from "../../meshRenderer";
import type { CoreHost } from "../CoreHost";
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
  /**
   * The script Material's and the renderer's values, over the asset's `properties` for a `graph`; null when none. A
   * property of the asset is material-file data (a colour a hex text), a value as the script set it (a `Color` or a list
   * of sRGB numbers, a vector): its colour draws as a file's does, 0 to 1 in 8 bits (`materialValues.ts`' `fileColor`).
   * A name whose value is undefined has none.
   */
  readonly values: Readonly<Record<string, MaterialPropertyValue | undefined>> | null;
  /**
   * The script Material whose values are in `settings` or `values` (the asset's shared one, a renderer's instance), or
   * null: for what it sets beside them, its keywords, which lie over the file's (`settings.keywords`) in a `graph`.
   */
  readonly material?: Material | null;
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
   * The resolver wrote the frame's main light into {@link block} (`mainLight.ts`): the writer writes the row again
   * when that moves. Unset unless set.
   */
  mainLight?: boolean;
  /**
   * The material's own values (task D5a): `MATERIAL_BLOCK_BYTES` bytes, zero unless set, whose first
   * {@link blockBytes} a resolver filled from byte 0, as `uniformLayout` lays its shader's `uniforms` out
   * (little-endian). The writer keeps them on the core's device and names them in `values`: a resolver that has no
   * reason for a buffer of its own writes here.
   */
  readonly block: Uint8Array;
  /** {@link block}'s memory as 32-bit floats: number `i` at byte `4i`. */
  readonly blockNumbers: Float32Array;
  /** How many bytes of {@link block} hold the shader's values: its layout's `bytes`; 0 unless set. */
  blockBytes: number;
  /**
   * Where the material's own values are (revision 12's `values`): a host buffer's handle, the byte offset of this
   * material's block, its bytes, and a word that stays zero. Zero unless set, and the writer's when there is a
   * {@link block}. A resolver sets it only to keep the values in a buffer of its own (shared by many rows, written by
   * the GPU): `block` is then not read, and no plugin with values is laid over the row.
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
  /**
   * Sets the surface columns of a row of `surface` drawn with `source` (point 4); true while a texture is not there
   * yet. `host` is the core the row is in (point 7).
   */
  write(source: MaterialSource, surface: SurfaceInfo, out: MaterialColumns, textures: MaterialResolverTextures, host: CoreHost): boolean;
}

/** A plugin's own values and textures in the row being written (see the header, layers' point 5). Used during `write` only. */
export interface PluginColumns {
  /** Sets the value the contribution declares as `name`: a number, or its type's numbers in order. A name or a value that does not fit is left out, warned once. */
  set(name: string, value: number | ArrayLike<number>): void;
  /**
   * Puts `texture`, read as `usage` with `sampler` (`MATERIAL_SAMPLER` bits; 0: repeated, linear, with mips), in the
   * slot of the texture the contribution declares as `name`, held by the row. Its `TextureId`, 0 while it has none.
   */
  texture(name: string, texture: MaterialTextureRef, usage: TextureUsage, sampler?: number): number;
}

/** Features, keywords and a plugin's code laid over the materials it claims, whoever resolves them (see the header). */
export interface MaterialFeatures {
  /** For messages: the task or plugin it comes from. */
  readonly name: string;
  /** Moves when what it claims may have changed. */
  readonly version?: number;
  /** Whether its features and keywords are laid over `source`. */
  claims(source: MaterialSource): boolean;
  /** The frame's features turned on in the rows of a material it claims, by name (`ShaderRegistry.featureBit`). */
  readonly features?: readonly string[];
  /** The keywords turned on in those rows, by name (`KW_*`): each in the rows whose registered shader has it. */
  readonly keywords?: readonly string[];
  /** The plugin whose code the rows it claims draw with (point 5): the same object from one read to the next. */
  readonly plugin?: SlotContribution;
  /** Fills `plugin`'s values and takes its textures for a row drawn with `source` (point 5); all zero and white without it. */
  write?(source: MaterialSource, out: PluginColumns): void;
}

const resolvers: MaterialResolver[] = [];
/** Each resolver's `version` when last read, by index. */
const seen: number[] = [];
const layers: MaterialFeatures[] = [];
/** Each layer's `version` when last read, by index. */
const layersSeen: number[] = [];
/** Counts registrations, removals and moves of a resolver's or a layer's `version`: only ever grows. */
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

/**
 * Registers `layer` after those registered before it; returns its removal. Every material is asked again and its
 * rows written again.
 */
export function registerMaterialFeatures(layer: MaterialFeatures): () => void {
  layers.push(layer);
  layersSeen.push(layer.version ?? 0);
  changes++;
  return () => {
    const i = layers.indexOf(layer);
    if (i < 0) return;
    layers.splice(i, 1);
    layersSeen.splice(i, 1);
    changes++;
  };
}

/**
 * Moves when a resolver or a layer of features is registered or removed, or one's own `version` moves. Allocates
 * nothing.
 */
export function materialResolversVersion(): number {
  for (let i = 0; i < resolvers.length; i++) {
    const v = resolvers[i]!.version ?? 0;
    if (seen[i] !== v) {
      seen[i] = v;
      changes++;
    }
  }
  for (let i = 0; i < layers.length; i++) {
    const v = layers[i]!.version ?? 0;
    if (layersSeen[i] !== v) {
      layersSeen[i] = v;
      changes++;
    }
  }
  return changes;
}

/** How many layers of features are registered. */
export function materialFeaturesCount(): number {
  return layers.length;
}

/** The registered layers that claim `source`, in registration order, into `out` in place of what it held; how many. */
export function materialFeaturesFor(source: MaterialSource, out: MaterialFeatures[]): number {
  let n = 0;
  for (let i = 0; i < layers.length; i++) if (layers[i]!.claims(source)) out[n++] = layers[i]!;
  if (out.length !== n) out.length = n; // (emptied first, the list would make its elements again at every call)
  return n;
}

/** The first registered resolver that claims `source`, or null. */
export function materialResolverFor(source: MaterialSource): MaterialResolver | null {
  for (let i = 0; i < resolvers.length; i++) if (resolvers[i]!.claims(source)) return resolvers[i]!;
  return null;
}
