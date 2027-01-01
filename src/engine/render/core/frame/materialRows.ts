/**
 * @internal The core frame's material rows, host half (ADR 0834; `docs/design/0827-render-core/core-frame.md` §5.2,
 * tasks C15 and D21′): the surface columns of the material table (`MeshWriter.writeMaterialSurface`: base colour,
 * metal, roughness, normal scale, emissive, the four textures and their samplers, the texture transform, surface flags,
 * reactive, the F0 factor; revision 11's shading model) for every material a slot of a mesh renderer draws, as the
 * engine's material library resolves it (`materialResolution.ts`, the renderer-neutral policy Babylon's
 * `render/babylon/materialLibrary.ts` adapts), without Babylon.
 *
 * **Whose rows.** The World's rows (`worldRows.ts`, task F3) make the material rows: one a surface of a model mesh as a
 * renderer resolves its slots (a "run"), with their surface kind, flags and cutoff (`MeshWriter.writeMaterial`). This
 * file resolves a slot, through the port {@link MaterialRuns} ({@link materialRunsOf}): which material a renderer's
 * slot draws (`slotPath`: the key a run's row is made under), what kind, flags and cutoff a row drawn with it has
 * (`rowState`), and, when its `version` moves, that the World's rows must resolve again. They tell it of each run made
 * and freed: this file then fills the surface columns of those rows and keeps them fresh. It never makes nor frees a
 * material row.
 *
 * **Slot resolution** (`slotPath`; `materialLibrary.ts` 257 to 266, 454 to 466; `materialResolution.ts` 252 to 292):
 * a slot draws the first of its sources that gives a material: its own `materials[i]` (its script Material instance,
 * else the asset with the asset's shared Material's values), then the renderer-wide material (slot 0's instance when
 * slot 0 has no entry of its own, else `material`; with the renderer's property overrides), then the material asset
 * the model's import settings map the surface's name to, then the model surface's own material. A source whose path
 * names no material (missing, not loaded yet, not a material) gives none, and the next is asked. Then the renderer's
 * overrides of that slot (`setMaterialProperty(name, value, slot)`) apply to whatever it draws. A slot that draws an
 * asset as it is answers the asset's path, shared by every renderer drawing it; a slot with a Material instance, the
 * renderer's overrides or its own overrides answers a key of its own (`"\u0001<renderer>:<slot>"`): its rows are its
 * own, as Babylon's copies are (`rendererCopies.ts`, `scriptMaterials.ts`).
 *
 * **What a row holds**, read from Babylon's backend as the oracle of this file's tests (each rule with its file and line;
 * `src/engine/render/babylon/coreMaterialRowsOracle.test.ts` compares the rows with the library's built materials):
 * - a material asset (`*.material.json`) of the `lit` shader (`render/babylon/builtinMaterials.ts`):
 *   - the base colour's rgb in linear space, by the sRGB curve (`core/colorSpace.ts`), as the GPU decodes a texel and a
 *     graph its colours: one hex is one colour whichever way it is authored (ruling R131; Babylon raises each channel to
 *     2.2, 155), and its alpha as the opacity only where the surface blends, 1 otherwise (161 to 163:
 *     `resolveSurface(materialAssetRule(settings), { alpha })`);
 *   - metal and roughness as authored (173, 174); the emission in linear space times `emissionIntensity` (175);
 *   - the normal map's strength, `normalScale` (226: `tex.level`); the F0 factor 1 (Babylon's `metallicF0Factor`
 *     default; the physical, skin, eye and subsurface shaders' is their `specularIntensity`, `pbrLayers.ts` 144);
 *   - the textures: `texture` (sRGB colour), `normalMap` (data), `emissionMap` (colour), `metalRoughMap` (data:
 *     roughness in green, metal in blue, `pbrLayers.ts` 52 to 56) (216 to 235); an unlit shader reads `texture` only (222);
 *   - the texture transform: `tiling` as the scale, offset 0 (`liveTextureTransforms.ts` 89 to 96: `uScale`, `vScale`);
 *   - each texture's sampler from its image's import settings, as a 3D surface reads it (`materialTextures.ts` 145 to
 *     152: `samplingOf(Assets.importSettings(path), "surface")`), Babylon's `samplingMode` and `WRAP` (28 to 33) as
 *     the core's sampler bits (`render-core/src/gpu/textures.rs`' table gives the sampler each makes):
 *
 *     | Sampling                 | Babylon                                  | Bits                 |
 *     |--------------------------|------------------------------------------|----------------------|
 *     | linear, mips linear      | `TRILINEAR_SAMPLINGMODE`                 | none                 |
 *     | linear, no mips          | `BILINEAR_SAMPLINGMODE`, `noMipmap`      | none, one level      |
 *     | point, mips nearest      | `NEAREST_NEAREST_MIPNEAREST`             | `NEAREST`            |
 *     | point, no mips           | `NEAREST_SAMPLINGMODE`, `noMipmap`       | `NEAREST`, one level |
 *     | wrap `repeat`            | `WRAP_ADDRESSMODE`                       | none                 |
 *     | wrap `clamp`             | `CLAMP_ADDRESSMODE`                      | `CLAMP_U \| CLAMP_V` |
 *     | wrap `mirror`            | `MIRROR_ADDRESSMODE`                     | `MIRROR`             |
 *
 *     "One level": `materialTextures.ts` makes an image whose mips are off with one level, as Babylon's `noMipmap`
 *     texture has. A tiled material repeats whatever the image says (`liveTextureTransforms.ts` 95). Colour textures
 *     keep the core's exact decode (sRGB formats, filtered in linear light: the owner's decision);
 *   - `reactive` and the transparent depth prepass from the surface it resolves to (`materialSurface.ts` 14);
 *   - the normal map's convention from its import settings (`normalMapGreen: "down"` sets `NORMAL_MAP_GREEN_DOWN`).
 *     Babylon's 3D materials ignore that setting (only `materials2D.ts` 262 reads it): this is the column's meaning;
 *   - revision 11's shading model from the shader (`SHADING_MODEL_UNLIT` for unlit, `_HAIR`, `_SKIN`, `_EYE`,
 *     `_SUBSURFACE`; the built-in surface otherwise), its values zero (D18′'s resolver fills them).
 * - **values over it** (`materialValues.ts`, the one model of them): the asset's shared script Material's values
 *   (ADR 0107: `materialLibrary.ts` 169 to 180, every renderer drawing the asset), a Material instance's (its asset's
 *   settings, then its values: `scriptMaterials.ts` 108 to 121; an instance of no asset copies the default material),
 *   the renderer's property overrides over what its renderer-wide material draws (`rendererCopies.ts` 81 to 124), in
 *   that order; each as `applyBuiltinOverrides` sets a built-in material (sRGB colours; a colour's alpha blends only an
 *   `auto` surface; `transmission` makes thin glass; `texture` the base colour's image, sampled by its own import
 *   settings and read with the material's tiling). Then the slot's own overrides (`applySlotOverrides`,
 *   `materialOverrides.ts` 283 to 346: linear colours, the cutoff, the normal map's strength where it has one, a live
 *   texture transform's offset, scale and rotation).
 * - a model's own surface (path `""`; `render/babylon/modelMaterials.ts`): the colour as it is, already linear (102), its
 *   opacity where it blends (116, by `modelSurfaceRule`, 90 to 93), metal and roughness (103, 104), emissive as it is
 *   (124), the normal scale (128, default 1), its four textures (`map`, `normalMap`, `metalRoughMap`, `emissiveMap`),
 *   read trilinear and repeated (73: Babylon's texture defaults), no transform, `VERTEX_COLOR` when it says so.
 * - a path that names no material (missing, not a material file), asked of `rowState` directly: the default surface,
 *   as Babylon draws its default: white, dielectric (metal 0), roughness 0.5, nothing emitted, no texture.
 * - a reflection probe's copy (`probeCopies.ts`) holds its base's values with another reflection map: its rows are its
 *   base's (the probe's map is the environment's binding, D13), so a renderer inside a probe draws the same rows.
 *
 * **Kinds this file has no surface for** are delivered by later tasks through the resolver port
 * (`materialResolvers.ts`: D6 graphs, D5a plugin shaders, D18′ hair, skin and eye). Until one claims a material, it
 * draws with what it can and warns once through `cannotDraw`: a shader graph or shader asset draws the default surface
 * (`graphMaterials`, D6); the physical shader's layers, or a value switching one on (`physicalMaterials`, D4);
 * subsurface (`subsurfaceMaterials`, CM4) and unlit surfaces (`unlitMaterials`, F5: the shading model says unlit, the
 * template does not read it yet) draw their base values as lit. Hair, skin and eye are said once whoever draws them
 * (`hairSkinEyeMaterials`, CM4: their lights are the built-in surface's until then). A surface that resolves to
 * transparent (blended, with or without a depth prepass, or thin glass) is written in full, but neither scene pass
 * plans a transparent row (`render-core`'s `passes/scene.rs`), so it is said once (`transparentMaterials`, CM5).
 * Every row is written `CORE_COMPOSES`.
 *
 * **Features laid over a row** (CM3 seam S0h). Once a row's columns are set (by its resolver or by this file), the
 * layers of features that claim its material (`registerMaterialFeatures`, `materialResolvers.ts`: asked of every
 * material, the model surface's own too) turn their features and keywords on in it, and so do the features on in
 * every material (`ShaderRegistry.everywhere`: the contributions registered through `RenderHost.slots`). Bits are
 * only turned on; a row nothing is laid over holds what was written. Each name's bit is the core's
 * (`shaderRegistry.ts`): asked once a name, when a row is written, never in a steady frame.
 *
 * **A row's own values** (task D5a; `materialResolvers.ts`, layers' point 6). One block a row, on the core's device, is
 * the only place a material's own values are, whoever writes them: its resolver from byte 0 (`MaterialColumns.block`),
 * then each plugin laid over it at the plugin's own place. This file owns the blocks (`materialBlocks.ts`: carved out
 * of few shared buffers): taken when a row first has values, given back when it has none or is forgotten, all taken
 * and written again when the core's device was replaced. A plugin whose place is taken is left off the row, warned
 * once by name. A row whose block the core has no buffer for is warned of once by its material's path and waits as one
 * whose texture is not there: a graph's draws the default surface, any other its own with the values zero.
 *
 * **Textures.** A column holds the core's `TextureId` (its texture table, `texture_alloc`), which a
 * {@link MaterialTextureSource} answers; 0 while a texture is not there yet, which the template reads as "no texture":
 * for the base colour, the metal and roughness and the emissive texture that is a white one (the factor alone), for the
 * normal map a flat one, so 0 is the fallback's handle. When the source's `version` moves, the rows still waiting for a
 * texture are written again. Each `textureId` is a reference a row holds (`Row.held`): a row rewritten takes its new
 * textures before giving back the old ones (a texture both name is neither freed nor sent again), and a row forgotten
 * (`runFreed`, the World let go, the writer disposed) gives back all it holds; the source frees a texture with its
 * last reference (`materialTextures.ts`).
 *
 * **Geometry flags** as Babylon's path writes them for a mesh at its defaults ({@link geometryFlagsOf}); the base
 * texture's rotation (`uvRotation`) where Babylon sets `wAng`: a model surface's animated transform.
 *
 * **Cost.** A steady frame compares numbers (`Assets._version`, the texture source's `version`, the resolvers'
 * version, how many shared Materials exist) and, for each material drawn with a script Material, that Material's
 * `_version`; it writes nothing and allocates nothing. A material that changed rewrites its own rows, and nothing
 * else does; when a row's kind, flags or cutoff changed (a colour fading to blend), `version` moves and the World's
 * rows key their runs again. A slot is resolved again when the World's rows ask (`slotPath`, a renderer changed),
 * once a frame. A run made or freed allocates (its rows are listed); a frame does not, nor does a value that changes in
 * it: a script's values are laid on records the entry keeps (`Entry.own`, `Entry.copy`), and the row rewritten makes
 * no object (`materialRows.allocation.test.ts`).
 *
 * Imports nothing of Babylon and nothing under `render/babylon/` (`src/engine/tests/coreFramePath.test.ts`).
 */
import { srgbToLinear } from "../../../core/colorSpace";
import { Assets } from "../../../scene/Assets";
import type { ImportSettings } from "../../../scene/importSettings";
import { normalizeAssetPath } from "../../../scene/assetPath";
import { defaultMaterialSettings, isUnlitShader, materialGraph, parseMaterial, type MaterialSettings } from "../../../scene/material";
import type { SurfaceInfo } from "../../../scene/models";
import { isShaderAssetPath } from "../../../scene/shaderAsset";
import { isShaderGraphPath } from "../../../scene/shaderGraph";
import type { TextureUsage } from "../../feature/services";
import { GEOMETRY_FLAG_RECEIVES_DECALS } from "../../geometryFlags";
import { Material as ScriptMaterial } from "../../Material";
import { materialAssetIsGlass, materialAssetRule } from "../../materialSurface";
import { modelMaterialMap, readAsset, samplingOf, samplingSource, type Sampling } from "../../materialResolution";
import type { MaterialPropertyValue, MeshRenderer } from "../../meshRenderer";
import { resolveSurface, surfaceRule, type SurfaceRule } from "../../surfaceRules";
import type { Surface } from "../../renderQueue";
import {
  MATERIAL,
  MATERIAL_FLAGS,
  MATERIAL_SAMPLER,
  MATERIAL_SAMPLER_BITS,
  MATERIAL_SURFACE_CUTOUT,
  MATERIAL_SURFACE_OPAQUE,
  MATERIAL_SURFACE_TRANSPARENT,
  MATERIAL_TEXTURE_BASE_COLOR,
  MATERIAL_TEXTURE_EMISSIVE,
  MATERIAL_TEXTURE_METAL_ROUGH,
  MATERIAL_TEXTURE_NORMAL,
  SHADING_MODEL_DEFAULT,
  SHADING_MODEL_EYE,
  SHADING_MODEL_HAIR,
  SHADING_MODEL_SKIN,
  SHADING_MODEL_SUBSURFACE,
  SHADING_MODEL_UNLIT,
  SURFACE_FLAGS,
} from "../abi";
import type { CoreHost } from "../CoreHost";
import { HANDLE_GENERATION_SHIFT, HANDLE_INDEX_MASK } from "../MeshWriter";
import type { CoreFrameContext, RowWriter, RowWriterFactory } from "./hooks";
import {
  materialFeaturesCount,
  materialFeaturesFor,
  materialResolverFor,
  materialResolversVersion,
  type MaterialColumns,
  type MaterialFeatures,
  type MaterialResolver,
  type MaterialResolverTextures,
  type MaterialRowState,
  type MaterialSource,
  type MaterialSourceKind,
  type MaterialTextureRef,
  type PluginColumns,
} from "./materialResolvers";
import { coreBuffers } from "../coreBuffers";
import { nameMaterialRows } from "../errorWords";
import { mainLightOf } from "./mainLight";
import { MaterialBlocks } from "./materialBlocks";
import { materialTextures } from "./materialTextures";
import { SettingsCopy, SLOT_PARTS, slotLayers, slotNumber, slotValue } from "./materialValues";
import { shaderRegistry, type PluginPlace, type ShaderRegistry } from "./shaderRegistry";
import { MATERIAL_BLOCK_BYTES, writeUniform } from "./uniformBlock";

export type { MaterialRowState, MaterialTextureRef } from "./materialResolvers";

/**
 * Where the material rows get their textures' handles: the core's texture table. One per surface, made by the
 * writer's factory with the surface's context.
 */
export interface MaterialTextureSource {
  /**
   * The core's `TextureId` of `texture` read as `usage`, asking for it if nobody did (its load starts); 0 while it has
   * none (loading, failed, or no table). Called when a row is written, never in a steady frame.
   */
  textureId(texture: MaterialTextureRef, usage: TextureUsage): number;
  /**
   * Gives back one reference {@link textureId} gave for `texture` read as `usage`; the last frees the core's texture.
   * Each `textureId` a row took is given back once, when the row is rewritten (after the new ones are taken) or forgotten.
   */
  release(texture: MaterialTextureRef, usage: TextureUsage): void;
  /** Moves whenever a texture this source was asked for gets (or loses) its handle. */
  readonly version: number;
  /** Moves, with {@link version}, when a texture that had a handle is given another: every row that holds one is written again. */
  readonly remade?: number;
  /**
   * The frame's step, first in the writer's: what the source does each frame (`materialTextures.ts` offers the core
   * again the levels it has not taken). Nothing to do: nothing done, nothing allocated.
   */
  step?(): void;
}

/** A source's maker, given the surface's context. */
export type MaterialTextureSourceFactory = (context: CoreFrameContext) => MaterialTextureSource;

/**
 * The port the World's rows (`worldRows.ts`, F3) call: which material a slot draws, what a material row's draw columns
 * hold, and the material rows they made and freed. `handles` are the rows' handles, one a surface; `surfaces` the
 * model mesh's surfaces as resolved; `paths` the key each surface draws with, as {@link slotPath} answered (`""`: the
 * surface's own). The arrays are read during `runMade` and kept by reference, as handed (the caller does not change
 * them while the run lives).
 */
export interface MaterialRuns {
  /**
   * The key slot `slot` of `renderer` draws its surface `surface` with (see the file's header, "Slot resolution"):
   * a material asset's path, `""` for the model surface's own material, or a key of the renderer's own. Asked when
   * the renderer changed (`MeshRenderer._changes`) or `version` moved, never in a steady frame; allocates only the
   * first time a renderer's slot has a key of its own.
   */
  slotPath(renderer: MeshRenderer, slot: number, surface: SurfaceInfo): string;
  /**
   * Fills `out` with the kind, flags and cutoff of a row of model surface `surface` drawn with key `path` (as
   * {@link slotPath} answered; `""`: the surface's own): the material's surface (its alpha mode, hair always cut out,
   * thin glass blended, its double-sidedness and cutoff, the values over it), the default material's where a path
   * names none or is not loaded yet, the model surface's own otherwise. The one rule for the row's draw columns, its
   * surface columns' alpha, and whether a batch drawing it is blended. Allocates nothing for a key already in use.
   */
  rowState(surface: SurfaceInfo, path: string, out: MaterialRowState): void;
  /**
   * Moves when what {@link slotPath} or {@link rowState} answers may have changed (a file read anew, a value making a
   * row blend). The World's rows resolve their runs again then; a steady frame compares this one number.
   */
  readonly version: number;
  /** A run's rows were made and written (`writeMaterial`): their surface columns are filled now, in the write window. */
  runMade(handles: readonly number[], surfaces: readonly SurfaceInfo[], paths: readonly string[]): void;
  /** A run's rows were freed (or are about to be): they are forgotten. */
  runFreed(handles: readonly number[]): void;
}

/**
 * The port of a core with no material writer ({@link materialRunsOf}): fills no row, answers a slot's asset path as
 * `worldRows.ts` read it before D21′, and resolves every row from its model surface (a path is not read).
 */
const NO_RUNS: MaterialRuns = {
  version: 0,
  slotPath(renderer, slot) {
    return renderer.materials[slot] || renderer.material || "";
  },
  rowState(surface, _path, out) {
    rowStateOf(modelSurface(surface), surface.doubleSided, surface.alphaCutoff ?? 0.5, out);
  },
  runMade() {},
  runFreed() {},
};

/** The material writer of each core: the last one made for it. */
const writers = new WeakMap<CoreHost, MaterialRows>();

/** The port the World's rows of core `host` tell their material runs through (inert when no material writer runs). */
export function materialRunsOf(host: CoreHost): MaterialRuns {
  return writers.get(host) ?? NO_RUNS;
}

/** The texture slot `slot` of the material row `handle` of core `host` draws with (`MATERIAL_TEXTURE_*`); null: none, or a row this file does not fill. */
export function materialTextureOf(host: CoreHost, handle: number, slot: number): MaterialTextureRef | null {
  return writers.get(host)?.textureOf(handle, slot) ?? null;
}

/** The first character of a key of a renderer's own (never the first of a project path). */
const OWN_KEY = "\u0001";

/** The model surface's own material as a layer of features is shown it: a row with no entry draws it. */
const SURFACE_SOURCE: MaterialSource = { kind: "surface", path: "", settings: null, graph: null, values: null, slotValues: null };

/**
 * One material a key draws: a path's (shared by every row drawn with it) or a renderer's slot's (its own rows). It is
 * the {@link MaterialSource} the resolvers are shown.
 */
interface Entry extends MaterialSource {
  readonly key: string;
  /** A slot's own key: the renderer and slot (null for a path's). */
  readonly renderer: MeshRenderer | null;
  readonly slot: number;
  /** The slot's surface (a renderer's slot), whose name the model's import settings map. */
  surface: SurfaceInfo | null;
  kind: MaterialSourceKind;
  path: string;
  settings: MaterialSettings | null;
  graph: string | null;
  values: MaterialSource["values"];
  slotValues: ReadonlyMap<string, MaterialPropertyValue> | null;
  /**
   * `values` and `settings` while script values lie over the file's: this entry's own, filled again each time it is
   * resolved (a value may change each frame). A name set once and not since is undefined.
   */
  readonly own: Record<string, MaterialPropertyValue | undefined>;
  copy: SettingsCopy | null;
  /** The file read last for the material it draws (its path's, or its base asset's), compared by identity. */
  raw: unknown;
  /** The script Material whose values it took (shared or an instance), and its `_version` then. */
  material: ScriptMaterial | null;
  materialVersion: number;
  /** In {@link MaterialRows.withMaterial}. */
  listed: boolean;
  /** The renderer's override versions it was resolved at. */
  overrides: number;
  slotOverrides: number;
  /** The thin glass's transmission it draws with, and whether a value switched a physical layer on. */
  transmission: number;
  layers: boolean;
  /** The four textures' image paths (normalized; "" none), and the import settings each was sampled from. */
  readonly images: string[];
  readonly sidecars: unknown[];
  resolver: MaterialResolver | null;
  /** The layers of features that claim it (`materialResolvers.ts`), in registration order; empty: none. */
  readonly laid: MaterialFeatures[];
  readonly rows: Row[];
  /** The frame it was last resolved in (a renderer's slot: once a frame however many rows ask). */
  frame: number;
}

/** One material row this writer fills. */
interface Row {
  readonly handle: number;
  readonly surface: SurfaceInfo;
  /** Its key's entry, null for the surface's own material. */
  readonly entry: Entry | null;
  /** A texture it names had no handle when last written. */
  waiting: boolean;
  /** Its block holds the main light as last written, and it is in {@link MaterialRows.lit}. */
  lit: boolean;
  listed: boolean;
  /** It has values of its own, and their block (`materialBlocks.ts`; 0: none, or the core gave it none). */
  valued: boolean;
  block: number;
  /** The textures it holds a reference to, one a slot (null: none), as last written, and how each is read. */
  readonly held: (MaterialTextureRef | null)[];
  readonly heldUsage: TextureUsage[];
  /** Its draw columns as last written (`rowState`'s answer then). */
  kind: number;
  flags: number;
  cutoff: number;
}

const TEXTURE_SLOTS = [MATERIAL_TEXTURE_BASE_COLOR, MATERIAL_TEXTURE_NORMAL, MATERIAL_TEXTURE_METAL_ROUGH, MATERIAL_TEXTURE_EMISSIVE] as const;
/** The surface's own texture slots: the four this file fills. */
const OWN_SLOTS = TEXTURE_SLOTS.length;
/**
 * The texture slots a row holds: the surface's four, then layout revision 12's `Material.textures` (slot
 * `MATERIAL_TEXTURE_OCCLUSION`, 4, and the seven after it), which only a resolver takes.
 */
const SLOTS = OWN_SLOTS + MATERIAL.columns[MATERIAL.column.textures]!.lanes;
/** How each texture slot is read, until a resolver takes it another way: colour or data. */
const USAGE: readonly TextureUsage[] = Array.from({ length: SLOTS }, (_, t): TextureUsage => (t === 0 || t === 3 ? "color" : "data"));
/** How a mesh samples an image of each import settings, made once: a row is written again at every value that changes. */
const samplings = new WeakMap<ImportSettings, Sampling>();
/** A row's slots, none taken. */
const noTextures = (): (MaterialTextureRef | null)[] => new Array<MaterialTextureRef | null>(SLOTS).fill(null);
const isHeld = (texture: MaterialTextureRef | null): boolean => texture !== null;

/** The surface rule a model surface authors (`modelMaterials.ts` 90 to 93). */
function modelMode(s: SurfaceInfo): "auto" | "opaque" | "cutout" | "blend" {
  return s.alphaMode ?? (s.transparent && (s.opacity < 1 || !!s.map) ? "blend" : "auto");
}

/** The rule a model surface resolves by (`modelMaterials.ts` 90 to 116). */
function modelRule(s: SurfaceInfo): SurfaceRule {
  return surfaceRule(modelMode(s), "alpha", false, 0, s.backThenFront ?? false);
}

/** The surface a model surface resolves to as authored. */
function modelSurface(s: SurfaceInfo): Surface {
  return resolveSurface(modelRule(s), { alpha: s.opacity });
}

/**
 * A row's draw columns from its resolved surface, as Babylon draws it: double-sided as authored, or a blended surface
 * drawn back faces then front (`queues.ts` 97 to 103 turns culling off); casts when opaque or cut out, or blended with a
 * depth prepass (`shadowPasses.ts` 60, ADR 0779 §4); the cutoff tests a cutout, and a blended surface's depth prepass
 * (`builtinMaterials.ts` 166).
 */
function rowStateOf(surface: Surface, doubleSided: boolean, cutoff: number, out: MaterialRowState): void {
  const kind = surface.kind === "cutout" ? MATERIAL_SURFACE_CUTOUT : surface.kind === "transparent" ? MATERIAL_SURFACE_TRANSPARENT : MATERIAL_SURFACE_OPAQUE;
  const blended = kind === MATERIAL_SURFACE_TRANSPARENT, prepass = blended && surface.depthPrepass;
  let flags = 0;
  if (doubleSided || (blended && surface.backThenFront)) flags |= MATERIAL_FLAGS.DOUBLE_SIDED;
  if (prepass) flags |= MATERIAL_FLAGS.DEPTH_PREPASS;
  if (!blended || prepass) flags |= MATERIAL_FLAGS.CASTS;
  out.kind = kind;
  out.flags = flags;
  out.alphaCutoff = kind === MATERIAL_SURFACE_CUTOUT || prepass ? cutoff : 0;
}

/**
 * The geometry flags a draw of a material resolving to `surface` writes on a mesh that leaves them at their default,
 * as Babylon's path writes them (`babylon/geometryFlags.ts` 74 to 79, `geometryFlagsOf`): the mesh's flags (receives
 * decals unless `MeshRenderer.receiveDecals` turns it off: 51, `flagsOfMesh`; the planar receiver's bit off) through the
 * material's mask (only water refuses decals, and water is not a material row: `refuseGeometryFlags` has no product
 * caller), and a transparent surface never receives decals (77: the DBuffer is read by the opaque queues only). The
 * mesh's own part (`receiveDecals`, the planar receiver) has no drawable column yet.
 */
function geometryFlagsOf(surface: Surface): number {
  return surface.kind === "transparent" ? 0 : GEOMETRY_FLAG_RECEIVES_DECALS;
}

/** Revision 11's shading model a built-in shader draws with. */
function shadingModelOf(shader: string): number {
  if (isUnlitShader(shader)) return SHADING_MODEL_UNLIT;
  if (shader === "hair") return SHADING_MODEL_HAIR;
  if (shader === "skin") return SHADING_MODEL_SKIN;
  if (shader === "eye") return SHADING_MODEL_EYE;
  if (shader === "subsurface") return SHADING_MODEL_SUBSURFACE;
  return SHADING_MODEL_DEFAULT;
}

/**
 * A material file as read: its kind, settings and graph. Parsed once a file's JSON (kept by identity). Its settings are
 * a {@link SettingsCopy}'s, as every settings a row is written from: colours of one shape, whose numbers V8 reads unboxed.
 */
interface FileMaterial {
  readonly kind: MaterialSourceKind;
  readonly settings: MaterialSettings | null;
  readonly graph: string | null;
}

const NO_FILE: FileMaterial = { kind: "default", settings: null, graph: null };
const parsed = new WeakMap<object, FileMaterial>();

/** `raw` (a file's JSON, or a graph's path named directly) at `path` as a material. */
function fileMaterial(path: string, raw: unknown): FileMaterial {
  if (typeof raw === "string") return { kind: "graph", settings: null, graph: path };
  if (raw === undefined || raw === null || typeof raw !== "object") return NO_FILE;
  let file = parsed.get(raw);
  if (file === undefined) {
    try {
      const settings = new SettingsCopy(parseMaterial(raw, path).settings).settings;
      const graph = materialGraph(settings);
      file = { kind: graph !== null ? "graph" : "asset", settings, graph };
    } catch {
      file = NO_FILE; // not a material: Babylon draws its default
    }
    parsed.set(raw, file);
  }
  return file;
}

/** Whether each path asked about is a graph's or a shader asset's (told from its lower-case text, a string each time it is made). */
const shaderPaths = new Map<string, boolean>();
const SHADER_PATHS_MOST = 4096;

/** The file at `path` as the library reads it (`materialResolution.ts` 44, 96 to 100). */
function readFile(path: string): unknown {
  let shader = shaderPaths.get(path);
  if (shader === undefined) {
    if (shaderPaths.size >= SHADER_PATHS_MOST) shaderPaths.clear();
    shaderPaths.set(path, (shader = isShaderGraphPath(path) || isShaderAssetPath(path)));
  }
  return shader ? path : readAsset(path);
}

/** See the file's header. */
class MaterialRows implements RowWriter, MaterialRuns {
  private readonly textures: MaterialTextureSource;
  private readonly byHandle = new Map<number, Row>();
  /** Every entry in use, by key: paths, and renderers' slots. */
  private readonly entries = new Map<string, Entry>();
  /** Each renderer's slot entries, by slot (kept so a slot's key is made once). */
  private slotEntries = new WeakMap<MeshRenderer, Entry[]>();
  private readonly rendererIds = new WeakMap<MeshRenderer, number>();
  private nextRendererId = 1;
  /** The entries that took a script Material's values: their Material's version is compared each frame. */
  private readonly withMaterial: Entry[] = [];
  /** Renderers' slots resolved again since the last write, the first `dirtied` of the list: their rows are written again in it. */
  private readonly dirty: (Entry | null)[] = [];
  private dirtied = 0;
  /** Entries whose last row went this frame: forgotten at the end of the write unless a run took them again. */
  private readonly orphans: Entry[] = [];
  /** Rows that waited for a texture when last written. */
  private waiting = 0;
  /** The rows whose block holds the main light, and its version they were last written at. */
  private readonly lit: Row[] = [];
  private mainLightSeen = 0;
  private assets = -1;
  private texturesSeen: number;
  private remadeSeen = 0;
  private resolversSeen: number;
  private sharedSeen: number;
  /** The core's shader registry (seam S0h): the features' bits, and the features on in every material. */
  private readonly shaders: ShaderRegistry;
  private shadersSeen: number;
  /** The layers of features that claim the model surface's own material (a row with no entry). */
  private readonly surfaceLaid: MaterialFeatures[] = [];
  /** The rows' own values on the core's device, and the device they were written on (`CoreHost.deviceAttaches`). */
  private readonly blocks: MaterialBlocks;
  private attaches: number;
  /** What was said once: a plugin left off a material, a value or texture it does not declare, a block refused. */
  private readonly said = new Set<string>();
  /** The built-in materials, by path, whose script Material's keywords were said to be none of theirs: asked before the words are made. */
  private readonly keyworded = new Set<string>();
  private frame = 0;
  /** The values of the row being written: `out.block`'s memory. */
  private readonly blockNumbers = new Float32Array(MATERIAL_BLOCK_BYTES / 4);
  /** The one surface every write fills. */
  private readonly out: MaterialColumns = {
    baseColor: new Float32Array(4),
    metallic: 0,
    roughness: 0,
    normalScale: 1,
    emissive: new Float32Array(3),
    baseColorTexture: 0,
    normalTexture: 0,
    metalRoughTexture: 0,
    emissiveTexture: 0,
    uvTransform: new Float32Array(4),
    sampler: 0,
    surfaceFlags: 0,
    geometryFlags: 0,
    reactive: 0,
    f0Factor: 1,
    uvRotation: 0,
    shadingModel: 0,
    shadingParams: new Float32Array(8),
    shader: 0,
    keywords: new Uint32Array(2),
    features: new Uint32Array(2),
    block: new Uint8Array(this.blockNumbers.buffer),
    blockNumbers: this.blockNumbers,
    blockBytes: 0,
    values: new Uint32Array(4),
    textures: new Uint32Array(SLOTS - OWN_SLOTS),
    textureSamplers: 0,
  };
  /** The textures the row being written takes, one a slot (null: none), and how each is read: its `held` once written. */
  private readonly taking: (MaterialTextureRef | null)[] = noTextures();
  private readonly takingUsage: TextureUsage[] = USAGE.slice();
  /** Whether a texture the row being written takes has no handle yet. */
  private takingWaits = false;
  /** The bytes of `out.block` the row being written fills: past the last value of its shader's and its plugins'. */
  private blockEnd = 0;
  private readonly defaults = new SettingsCopy(defaultMaterialSettings()).settings;
  private readonly state: MaterialRowState = { kind: 0, flags: 0, alphaCutoff: 0 };
  private readonly inputs = { alpha: 1, glass: false };
  /** The alpha the row being written resolved its surface with. */
  private alpha = 1;
  /** The textures a resolver takes, into the row being written. */
  private readonly take: MaterialResolverTextures = {
    take: (slot, texture, usage) => {
      // a slot is its own number: the surface's four, then revision 12's eight more
      const t = Number.isInteger(slot) && slot >= 0 && slot < SLOTS ? slot : -1;
      if (t < 0) return 0;
      const id = this.textures.textureId(texture, usage);
      const before = this.taking[t]!;
      if (before !== null) this.textures.release(before, this.takingUsage[t]!); // the writer's own, replaced
      this.taking[t] = texture;
      this.takingUsage[t] = usage;
      if (id === 0) this.takingWaits = true;
      this.setTexture(t, id);
      return id;
    },
  };

  /** `out.block` as its values are written, and the plugin a layer's `write` is filling: its name and place. */
  private readonly blockView = new DataView(this.out.block.buffer);
  private filling = "";
  private place: PluginPlace | null = null;
  private readonly plugin: PluginColumns = {
    set: (name, value) => {
      const field = this.place!.layout.at.get(name);
      if (field === undefined) this.sayOnce(`plugin "${this.filling}" sets the value "${name}", which its contribution does not declare; it is left out`);
      else if (!writeUniform(this.blockView, this.place!.offset + field.offset, field.type, value)) {
        this.sayOnce(`plugin "${this.filling}" gives one number for its value "${name}", which is a ${field.type}; it is left out`);
      }
    },
    texture: (name, texture, usage, sampler = 0) => {
      const slot = this.place!.slots.get(name);
      if (slot === undefined) {
        this.sayOnce(`plugin "${this.filling}" takes the texture "${name}", which its contribution does not declare; it is left out`);
        return 0;
      }
      const shift = (slot - OWN_SLOTS) * MATERIAL_SAMPLER_BITS, mask = (1 << MATERIAL_SAMPLER_BITS) - 1;
      this.out.textureSamplers = ((this.out.textureSamplers & ~(mask << shift)) | ((sampler & mask) << shift)) >>> 0;
      return this.take.take(slot, texture, usage);
    },
  };

  constructor(
    private readonly context: CoreFrameContext,
    textures: MaterialTextureSourceFactory,
  ) {
    this.blocks = new MaterialBlocks(coreBuffers(context.host));
    this.attaches = context.host.deviceAttaches;
    this.textures = textures(context);
    this.texturesSeen = this.textures.version;
    this.resolversSeen = materialResolversVersion();
    this.sharedSeen = ScriptMaterial._sharedCount;
    this.shaders = shaderRegistry(context.host);
    this.shadersSeen = this.shaders.version;
    materialFeaturesFor(SURFACE_SOURCE, this.surfaceLaid);
    writers.set(context.host, this);
    nameMaterialRows(context.host.memory, (row) => this.nameOf(row));
  }

  /** The material row `index` of the table was last written for, in words, for the core's errors (`errorWords.ts`); null for a row this writer has none of. */
  private nameOf(index: number): string | null {
    if (index === 0) return "the default material";
    for (const [handle, row] of this.byHandle) {
      if ((handle & HANDLE_INDEX_MASK) === index) return row.entry?.path ? `material "${normalizeAssetPath(row.entry.path)}"` : "a model's own material";
    }
    return null;
  }

  // --- The port (F3) ------------------------------------------------------------------------------------------------

  version = 0;

  slotPath(renderer: MeshRenderer, slot: number, surface: SurfaceInfo): string {
    const slotProps = renderer._slotMaterialProperties;
    let own = slotProps.size > 0 && slotProps.has(slot);
    if (!own) {
      const path = renderer.materials[slot];
      let decided = false;
      if (path) {
        const m = renderer._drawMaterial(slot);
        if (m !== null && m.isInstance) {
          if (this.instanceGives(m)) own = decided = true;
        } else if (this.gives(path)) return path;
      }
      if (!decided) {
        const slot0 = renderer.materials[0] ? null : renderer._drawMaterial(0);
        if (slot0 !== null && slot0.isInstance) {
          if (this.instanceGives(slot0)) own = true;
        } else if (this.gives(renderer.material)) {
          if (renderer._materialProperties.size === 0) return renderer.material;
          own = true;
        }
      }
      if (!own) {
        const mapped = modelMaterialMap(renderer.mesh)?.[surface.name];
        return mapped && this.gives(mapped) ? mapped : "";
      }
    }
    const entry = this.slotEntry(renderer, slot, surface);
    if (entry.frame !== this.frame) {
      entry.frame = this.frame;
      this.resolveSlot(entry);
      this.dirty[this.dirtied++] = entry; // (a list emptied by its length makes its elements again)
    }
    return entry.key;
  }

  rowState(surface: SurfaceInfo, path: string, out: MaterialRowState): void {
    this.stateOf(this.entryOfKey(path), surface, out);
  }

  runMade(handles: readonly number[], surfaces: readonly SurfaceInfo[], paths: readonly string[]): void {
    if (writers.get(this.context.host) !== this) return;
    this.followDevice();
    for (let j = 0; j < handles.length; j++) {
      const handle = handles[j]!;
      if (handle === 0) continue;
      const old = this.byHandle.get(handle);
      if (old !== undefined) this.forget(old);
      const row: Row = {
        handle,
        surface: surfaces[j]!,
        entry: this.entryOfKey(paths[j] ?? ""),
        waiting: false,
        lit: false,
        listed: false,
        valued: false,
        block: 0,
        held: noTextures(),
        heldUsage: USAGE.slice(),
        kind: 0,
        flags: 0,
        cutoff: 0,
      };
      this.byHandle.set(handle, row);
      row.entry?.rows.push(row);
      this.writeRow(row);
    }
  }

  /** The texture slot `slot` of row `handle` draws with. */
  textureOf(handle: number, slot: number): MaterialTextureRef | null {
    return this.byHandle.get(handle)?.held[slot] ?? null;
  }

  runFreed(handles: readonly number[]): void {
    for (let j = 0; j < handles.length; j++) {
      const row = this.byHandle.get(handles[j]!);
      if (row !== undefined) this.forget(row);
    }
  }

  // --- The row writer -----------------------------------------------------------------------------------------------

  sync(): void {
    this.frame++;
  }

  /** Writes the rows that hold the main light again when it moved, and drops those that no longer do. */
  private followMainLight(): void {
    const version = mainLightOf(this.context.host).version;
    if (version === this.mainLightSeen) return;
    this.mainLightSeen = version;
    const list = this.lit;
    let kept = 0;
    for (let i = 0; i < list.length; i++) {
      const row = list[i]!;
      if (row.lit) this.writeRow(row);
      if (row.lit) list[kept++] = row;
      else row.listed = false;
    }
    list.length = kept;
  }

  /** The frame's step: the rows of the materials that changed, and of the textures that arrived. */
  write(): void {
    if (writers.get(this.context.host) !== this) return;
    this.textures.step?.();
    this.followDevice();
    const assets = Assets._version, resolvers = materialResolversVersion(), shared = ScriptMaterial._sharedCount, everywhere = this.shaders.version;
    if (assets !== this.assets || resolvers !== this.resolversSeen || shared !== this.sharedSeen || everywhere !== this.shadersSeen) {
      // Files read anew, a resolver or a layer of features registered, a script touched a shared Material for the
      // first time, or the features on in every material changed: every entry resolved again; one whose material
      // changed writes its rows.
      const claims = resolvers !== this.resolversSeen, laid = everywhere !== this.shadersSeen;
      const all = claims || laid || shared !== this.sharedSeen;
      this.assets = assets;
      this.resolversSeen = resolvers;
      this.sharedSeen = shared;
      this.shadersSeen = everywhere;
      // The model surface's own material, which has no entry: its rows are written again when what is laid over them
      // may have changed.
      let own = laid;
      if (claims) {
        const before = this.surfaceLaid.length;
        if (materialFeaturesFor(SURFACE_SOURCE, this.surfaceLaid) + before !== 0) own = true;
      }
      for (const entry of this.entries.values()) {
        // A renderer's slot's entry is claimed each time it is resolved (`refresh`); a path's only when its file is
        // read anew, so it is claimed here when the claimants changed (a resolver or a layer registered or removed
        // after the file was read is asked too).
        if (claims && entry.renderer === null) this.claim(entry);
        this.refresh(entry, all);
      }
      if (own) for (const row of this.byHandle.values()) if (row.entry === null) this.writeRow(row);
    } else {
      const list = this.withMaterial;
      let kept = 0;
      for (let i = 0; i < list.length; i++) {
        const e = list[i]!;
        if (e.material === null || this.entries.get(e.key) !== e) {
          e.listed = false;
          continue;
        }
        list[kept++] = e;
        if (e.material._version !== e.materialVersion) this.refresh(e, true);
      }
      list.length = kept;
    }
    // Renderers' slots resolved again this frame (`slotPath`): their rows hold what they draw now.
    const dirty = this.dirty;
    for (let i = 0; i < this.dirtied; i++) {
      const entry = dirty[i]!;
      dirty[i] = null;
      if (this.entries.get(entry.key) === entry) this.rewrite(entry);
    }
    this.dirtied = 0;
    this.followMainLight();
    const version = this.textures.version;
    if (version !== this.texturesSeen) {
      this.texturesSeen = version;
      const remade = this.textures.remade ?? 0, another = remade !== this.remadeSeen;
      this.remadeSeen = remade;
      if (another || this.waiting > 0) for (const r of this.byHandle.values()) if (r.waiting || (another && r.held.some(isHeld))) this.writeRow(r);
    }
    const orphans = this.orphans;
    for (let i = 0; i < orphans.length; i++) {
      const e = orphans[i]!;
      if (e.rows.length === 0 && this.entries.get(e.key) === e) this.entries.delete(e.key);
    }
    orphans.length = 0;
  }

  /** On the core's first device, and on each that replaces one: the blocks went with the one before, so every row with values is written again. */
  private followDevice(): void {
    const attaches = this.context.host.deviceAttaches;
    if (attaches === this.attaches) return;
    this.attaches = attaches;
    this.blocks.reset();
    for (const row of this.byHandle.values()) row.block = 0;
    for (const row of this.byHandle.values()) if (row.valued) this.writeRow(row);
  }

  releaseWorld(): void {
    for (const row of this.byHandle.values()) {
      this.releaseHeld(row);
      this.blocks.give(row.block);
    }
    this.byHandle.clear();
    this.entries.clear();
    this.slotEntries = new WeakMap();
    this.withMaterial.length = 0;
    this.lit.length = 0;
    this.dirty.length = this.dirtied = 0;
    this.orphans.length = 0;
    this.waiting = 0;
  }

  dispose(): void {
    this.releaseWorld();
    if (this.context.host.deviceAttaches === this.attaches) this.blocks.dispose();
    if (writers.get(this.context.host) === this) writers.delete(this.context.host);
  }

  // --- Entries ------------------------------------------------------------------------------------------------------

  private newEntry(key: string, renderer: MeshRenderer | null, slot: number, surface: SurfaceInfo | null): Entry {
    return {
      key,
      renderer,
      slot,
      surface,
      kind: "default",
      path: renderer === null ? key : "",
      settings: this.defaults,
      graph: null,
      values: null,
      slotValues: null,
      own: {},
      copy: null,
      raw: null,
      material: null,
      materialVersion: -1,
      listed: false,
      overrides: -1,
      slotOverrides: -1,
      transmission: 0,
      layers: false,
      images: ["", "", "", ""],
      sidecars: [undefined, undefined, undefined, undefined],
      resolver: null,
      laid: [],
      rows: [],
      frame: -1,
    };
  }

  /** The entry a key names (null: the surface's own), a path's read now when new. */
  private entryOfKey(key: string): Entry | null {
    if (key === "") return null;
    if (key.charCodeAt(0) === 1) return this.entries.get(key) ?? null; // made by `slotPath` just before
    return this.entryOf(key);
  }

  /** The entry of material path `path`, read now when new. */
  private entryOf(path: string): Entry {
    let entry = this.entries.get(path);
    if (entry === undefined) {
      entry = this.newEntry(path, null, 0, null);
      this.entries.set(path, entry);
      this.resolvePath(entry); // its `raw` is null, which no read gives: read now
    }
    return entry;
  }

  /** Whether material path `path` gives a material (a material asset, graph or shader), its entry kept to watch it load. */
  private gives(path: string): boolean {
    return path !== "" && this.entryOf(path).kind !== "default";
  }

  /** Whether a Material instance gives a material (`scriptMaterials.ts` 55: its asset's, or the default's). */
  private instanceGives(m: ScriptMaterial): boolean {
    return m.asset === "" || this.gives(m.asset);
  }

  /** Renderer `r`'s entry for slot `slot` (its key made the first time). */
  private slotEntry(r: MeshRenderer, slot: number, surface: SurfaceInfo): Entry {
    let list = this.slotEntries.get(r);
    if (list === undefined) this.slotEntries.set(r, (list = []));
    let entry = list[slot];
    if (entry === undefined) {
      let id = this.rendererIds.get(r);
      if (id === undefined) this.rendererIds.set(r, (id = this.nextRendererId++));
      list[slot] = entry = this.newEntry(`${OWN_KEY}${id}:${slot}`, r, slot, surface);
    }
    entry.surface = surface;
    if (this.entries.get(entry.key) !== entry) this.entries.set(entry.key, entry);
    return entry;
  }

  /**
   * Resolves `entry` again and, where what it draws changed, writes its rows (and moves `version` where a row's kind,
   * flags or cutoff changed, or whether a path gives a material). `force`: write them whatever the files say.
   */
  private refresh(entry: Entry, force: boolean): void {
    const raw = entry.raw, kind = entry.kind, path = entry.path, material = entry.material, materialVersion = entry.materialVersion;
    let changed: boolean;
    if (entry.renderer === null) {
      changed = this.resolvePath(entry);
      // Whether the path gives a material decides which source a slot draws (`slotPath`): the World's rows ask again.
      if ((kind === "default") !== (entry.kind === "default")) this.version++;
    } else {
      changed = this.resolveSlot(entry);
      entry.frame = this.frame;
      // The slot draws another source now: whether it still needs a key of its own is asked again.
      if (kind !== entry.kind || path !== entry.path) this.version++;
    }
    if (!force && !changed && raw === entry.raw && material === entry.material && materialVersion === entry.materialVersion) return;
    if (entry.rows.length === 0) {
      if (raw !== entry.raw && entry.renderer === null) {
        // A path asked about whose run was never made: what it answers may have changed; asked again when needed.
        this.version++;
        this.entries.delete(entry.key);
      }
      return;
    }
    this.rewrite(entry);
  }

  /** Writes `entry`'s rows again; `version` moves when a row's draw columns changed. */
  private rewrite(entry: Entry): void {
    const rows = entry.rows;
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!, kind = row.kind, flags = row.flags, cutoff = row.cutoff;
      this.writeRow(row);
      if (row.kind !== kind || row.flags !== flags || row.cutoff !== cutoff) this.version++;
    }
  }

  /** Reads path entry `entry`'s file and its shared Material again; true when anything its rows hold may have changed. */
  private resolvePath(entry: Entry): boolean {
    const path = entry.key;
    const raw = readFile(path);
    const shared = ScriptMaterial._sharedIfAny(path) ?? null;
    let changed = raw !== entry.raw || shared !== entry.material || (shared !== null && shared._version !== entry.materialVersion);
    if (changed) {
      entry.raw = raw;
      this.reset(entry);
      const file = fileMaterial(path, raw);
      entry.path = path;
      this.layerFile(entry, file, path);
      if (shared !== null && file.kind !== "default") this.layerMaterial(entry, shared, true);
      this.claim(entry);
    }
    if (this.sample(entry)) changed = true;
    return changed;
  }

  /**
   * Resolves renderer slot entry `entry` by its slot's sources (see the file's header); true when what its rows hold
   * may have changed (always, but for a slot whose sources, files and values are as they were).
   */
  private resolveSlot(entry: Entry): boolean {
    const r = entry.renderer!, slot = entry.slot, surface = entry.surface!;
    const before = entry.raw, beforePath = entry.path, beforeKind = entry.kind, beforeMaterial = entry.material, beforeVersion = entry.materialVersion;
    const overrides = r._materialPropertiesVersion, slotOverrides = r._slotMaterialPropertiesVersion;
    this.reset(entry);
    let done = false;
    const own = r.materials[slot];
    if (own) {
      const m = r._drawMaterial(slot);
      done = m !== null && m.isInstance ? this.layerInstance(entry, m) : this.layerAsset(entry, own);
    }
    if (!done) {
      const slot0 = r.materials[0] ? null : r._drawMaterial(0);
      done = slot0 !== null && slot0.isInstance ? this.layerInstance(entry, slot0) : this.layerAsset(entry, r.material);
      // The renderer's overrides, over its renderer-wide material (`rendererCopies.ts` 81 to 124; none without one).
      if (done && r._materialProperties.size > 0) this.layerValues(entry, r._materialProperties);
    }
    if (!done) {
      const mapped = modelMaterialMap(r.mesh)?.[surface.name];
      if (mapped) done = this.layerAsset(entry, mapped);
    }
    if (!done) {
      entry.kind = "surface";
      entry.settings = null;
      entry.raw = undefined;
    }
    entry.slotValues = r._slotMaterialProperties.get(slot) ?? null;
    entry.overrides = overrides;
    entry.slotOverrides = slotOverrides;
    this.claim(entry);
    const sampled = this.sample(entry);
    return sampled || entry.slotValues !== null || r._materialProperties.size > 0 || before !== entry.raw || beforePath !== entry.path || beforeKind !== entry.kind || beforeMaterial !== entry.material || beforeVersion !== entry.materialVersion;
  }

  /** What an entry draws, cleared before it is resolved. */
  private reset(entry: Entry): void {
    entry.kind = "default";
    entry.path = entry.renderer === null ? entry.key : "";
    entry.settings = this.defaults;
    entry.graph = null;
    entry.values = null;
    entry.slotValues = null;
    entry.material = null;
    entry.materialVersion = -1;
    entry.transmission = 0;
    entry.layers = false;
  }

  /** `entry` draws material file `file` at `path` as authored. */
  private layerFile(entry: Entry, file: FileMaterial, path: string): void {
    entry.kind = file.kind;
    entry.path = path;
    entry.graph = file.graph;
    entry.settings = file.kind === "default" ? this.defaults : file.settings;
    if (file.kind === "graph") entry.values = file.settings?.properties ?? null;
    const s = entry.settings;
    entry.transmission = s !== null && file.kind === "asset" && materialAssetIsGlass(s) ? s.transmission : 0;
  }

  /** `entry` draws material asset `path` with its shared Material's values; false when the path gives no material. */
  private layerAsset(entry: Entry, path: string): boolean {
    if (!path) return false;
    const raw = readFile(path);
    const file = fileMaterial(path, raw);
    if (file.kind === "default") return false;
    entry.raw = raw;
    this.layerFile(entry, file, path);
    const shared = ScriptMaterial._sharedIfAny(path);
    if (shared !== undefined) this.layerMaterial(entry, shared, true);
    return true;
  }

  /** `entry` draws Material instance `m`: its asset's settings, then its values (`scriptMaterials.ts` 108 to 121). */
  private layerInstance(entry: Entry, m: ScriptMaterial): boolean {
    if (m.asset === "") {
      entry.kind = "default";
      entry.path = "";
      entry.raw = undefined;
      entry.settings = this.defaults;
    } else {
      const raw = readFile(m.asset);
      const file = fileMaterial(m.asset, raw);
      if (file.kind === "default") return false;
      entry.raw = raw;
      this.layerFile(entry, file, m.asset);
    }
    this.layerMaterial(entry, m, false);
    return true;
  }

  /** A script Material's values over what `entry` draws (a shared one that sets nothing draws the asset as it is). */
  private layerMaterial(entry: Entry, m: ScriptMaterial, shared: boolean): void {
    entry.material = m;
    entry.materialVersion = m._version;
    if (!entry.listed) {
      entry.listed = true;
      this.withMaterial.push(entry);
    }
    if (shared && m._empty) return;
    if (entry.kind !== "graph" && m._keywords.size > 0 && !this.keyworded.has(entry.path)) {
      this.keyworded.add(entry.path);
      this.sayOnce(`${entry.path ? normalizeAssetPath(entry.path) : "the default material"} is a built-in material; it has no keywords (shader graphs and shader assets do, ADR 0106).`);
    }
    if (m._values.size > 0) this.layerValues(entry, m._values);
  }

  /** Values over what `entry` draws: a built-in material's settings, a graph's property values. */
  private layerValues(entry: Entry, values: ReadonlyMap<string, MaterialPropertyValue>): void {
    if (entry.kind === "surface") return;
    if (entry.values !== entry.own) this.ownValues(entry);
    this.laying = entry;
    values.forEach(this.layValue);
    this.laying = null;
  }

  /** `entry`'s own record and settings, holding what the file's do (which are shared, and never changed). */
  private ownValues(entry: Entry): void {
    const own = entry.own, from = entry.values;
    for (const name in own) if (own[name] !== undefined) own[name] = undefined;
    if (from !== null) for (const name in from) own[name] = from[name];
    entry.values = own;
    if (entry.kind === "graph") return;
    if (entry.copy === null || entry.copy.of !== entry.settings) entry.copy = new SettingsCopy(entry.settings!);
    entry.settings = entry.copy.reset();
  }

  /** The entry {@link layerValues} fills, and what it does with each value (one function: a map's `forEach` makes no iterator). */
  private laying: Entry | null = null;
  private readonly layValue = (value: MaterialPropertyValue, name: string): void => {
    const entry = this.laying!;
    entry.own[name] = value;
    if (entry.kind !== "graph") entry.copy!.set(name, value, entry);
  };

  /** The first resolver that claims `entry` and the layers of features that claim it, kept on it. */
  private claim(entry: Entry): void {
    entry.resolver = materialResolverFor(entry);
    if (entry.laid.length !== 0 || materialFeaturesCount() !== 0) materialFeaturesFor(entry, entry.laid);
  }

  /**
   * Turns on, in the row being written, the features and keywords of the layers `laid` (those that claim its
   * material, `source`), their plugins' code with its values and textures, and the features on in every material. Only
   * turns bits on and fills the plugins' own places (see the file's header).
   */
  private lay(laid: readonly MaterialFeatures[], source: MaterialSource): void {
    const out = this.out, shaders = this.shaders;
    for (let i = 0; i < laid.length; i++) {
      const features = laid[i]!.features, keywords = laid[i]!.keywords;
      if (laid[i]!.plugin !== undefined) this.layPlugin(laid[i]!, source);
      if (features) for (let f = 0; f < features.length; f++) this.turnOn(features[f]!);
      // A keyword is its shader's: the built-in shaders (ids below a registered shader's) have none.
      if (keywords && out.shader !== 0) {
        for (let k = 0; k < keywords.length; k++) {
          const bit = shaders.keywordBit(out.shader, keywords[k]!);
          if (bit >= 0) out.keywords[bit >> 5]! |= 1 << (bit & 31);
        }
      }
    }
    out.features[0]! |= shaders.everywhere[0]!;
    out.features[1]! |= shaders.everywhere[1]!;
  }

  /** Turns the feature named `name` on in the row being written (a name the core refuses a bit is left out). */
  private turnOn(name: string): void {
    const bit = this.shaders.featureBit(name);
    if (bit >= 0) this.out.features[bit >> 5]! |= 1 << (bit & 31);
  }

  /** Lays `layer`'s plugin over the row being written: its code on, its values and textures filled by the layer. */
  private layPlugin(layer: MaterialFeatures, source: MaterialSource): void {
    const contribution = layer.plugin!, out = this.out;
    const place = this.shaders.pluginPlace(contribution);
    if (place === null) return; // refused, and said, by the registry
    const taken = this.placeTaken(place);
    if (taken !== null) {
      this.sayOnce(`plugin "${contribution.owner}" is left off material "${source.path || "a model's own"}": ${taken}`);
      return;
    }
    this.turnOn(place.feature);
    const features = contribution.features;
    if (features) for (let f = 0; f < features.length; f++) this.turnOn(features[f]!);
    // (not `Math.max`, whose number V8 boxes for the field)
    const end = place.offset + place.layout.bytes;
    if (place.layout.bytes !== 0 && end > this.blockEnd) this.blockEnd = end;
    if (layer.write === undefined) return;
    this.filling = contribution.owner;
    this.place = place;
    try {
      layer.write(source, this.plugin);
    } finally {
      this.place = null;
    }
  }

  /** What of the row being written already has a part of `place`, in words; null when the plugin has it all. */
  private placeTaken(place: PluginPlace): string | null {
    const out = this.out, bytes = place.layout.bytes;
    if (bytes !== 0 && out.values[0] !== 0) return "the material keeps its own values in a buffer of its own";
    if (bytes !== 0 && out.blockBytes > place.offset) return `the material's own values take ${out.blockBytes} bytes, and the plugin's begin at byte ${place.offset}`;
    for (let t = 0; t < place.taken.length; t++) {
      const slot = place.taken[t]!;
      if (this.taking[slot] !== null) return `the material has a texture of its own in slot ${slot}, the plugin's`;
    }
    if (this.shaders.declares(out.shader, place)) return "its shader's text declares by hand a binding the plugin's place needs (declare the shader's `uniforms` and `textures` instead)";
    return this.shaders.ownTaken(out.shader, out.features[0]!, out.features[1]!, out.shadingModel, place);
  }

  private sayOnce(message: string): void {
    if (this.said.has(message)) return;
    this.said.add(message);
    console.warn(`[myco] ${message}`);
  }

  /** The images `entry` reads and their import settings, again; true when they changed. */
  private sample(entry: Entry): boolean {
    const s = entry.settings, drawn = s !== null && (entry.kind === "asset" || entry.kind === "default");
    const unlit = drawn && isUnlitShader(s.shader);
    let changed = false;
    for (let t = 0; t < 4; t++) {
      const field = t === 0 ? s?.texture : t === 1 ? s?.normalMap : t === 2 ? s?.metalRoughMap : s?.emissionMap;
      const image = drawn && (t === 0 || !unlit) && field ? normalizeAssetPath(field) : "";
      if (image !== entry.images[t]) {
        entry.images[t] = image;
        changed = true;
      }
      const sidecar = image === "" ? undefined : samplingSource(image);
      if (sidecar !== entry.sidecars[t]) {
        entry.sidecars[t] = sidecar;
        changed = true;
      }
    }
    return changed;
  }

  // --- Writing ------------------------------------------------------------------------------------------------------

  /**
   * The draw columns of a row of `surface` drawn with `entry` (null: the surface's own) into `out`, and the surface it
   * resolves to; {@link alpha} is the alpha it resolved with.
   */
  private stateOf(entry: Entry | null, surface: SurfaceInfo, out: MaterialRowState): Surface {
    let rule: SurfaceRule, alpha: number, glass: boolean, doubleSided: boolean, cutoff: number, hair = false;
    if (entry === null || entry.kind === "surface") {
      rule = modelRule(surface);
      alpha = surface.opacity;
      glass = false;
      doubleSided = surface.doubleSided;
      cutoff = +(surface.alphaCutoff ?? 0.5); // (`+`, here and below: V8 boxes a number where it joins one that may be undefined)
    } else {
      // A graph or shader asset draws the default surface until its resolver says otherwise (see the header).
      const s = entry.kind === "graph" ? this.defaults : entry.settings!;
      rule = materialAssetRule(s);
      alpha = s.color.a;
      glass = entry.kind !== "graph" && entry.transmission > 0;
      doubleSided = s.doubleSided;
      cutoff = s.alphaCutoff;
      hair = s.shader === "hair";
    }
    const slot = entry?.slotValues;
    if (slot) {
      // `applySlotOverrides` (`materialOverrides.ts` 300 to 318): a colour's alpha, the glass, the cutoff.
      if (slotValue(slot, "color") > 3) alpha = SLOT_PARTS[3]!;
      const t = slotNumber(slot, "transmission");
      if (t !== undefined && !hair) glass = t > 0;
      const c = slotNumber(slot, "alphaCutoff");
      if (c !== undefined) cutoff = +c;
    }
    const inputs = this.inputs;
    inputs.alpha = alpha;
    inputs.glass = glass;
    const resolved = resolveSurface(rule, inputs);
    rowStateOf(resolved, doubleSided, cutoff, out);
    if (entry?.resolver?.rowState) entry.resolver.rowState(entry, surface, out);
    this.alpha = alpha;
    return resolved;
  }

  /** Fills `row`'s columns from what its key draws: see the file's header. */
  private writeRow(row: Row): void {
    const out = this.out, entry = row.entry, surface = row.surface, said = this.context.cannotDraw;
    const state = this.state;
    const resolved = this.stateOf(entry, surface, state);
    row.kind = state.kind;
    row.flags = state.flags;
    row.cutoff = state.alphaCutoff;
    const resolver = entry?.resolver ?? null;
    const wasWaiting = row.waiting;
    this.takingWaits = false;
    out.shadingParams.fill(0);
    // Revision 12's words of the row's pipelines, its values and its further textures: the built-in `lit`, none,
    // until a resolver sets them (D6, D5a, D22; the occlusion map, D24b).
    out.shader = 0;
    out.keywords.fill(0);
    out.features.fill(0);
    out.block.fill(0);
    out.blockBytes = 0;
    out.values.fill(0);
    out.textures.fill(0);
    out.textureSamplers = 0;
    if (entry === null || entry.kind === "surface") this.fromSurface(surface, resolver !== null);
    else if (entry.kind === "graph") {
      if (resolver === null) said.warnOnce("graphMaterials");
      this.fromSettings(this.defaults, null, true);
    } else this.fromSettings(entry.settings!, entry, resolver !== null);
    // What the resolved surface says (with the slot's overrides): the opacity, decals, reactive, the prepass.
    // (blended as the writer resolved it, or as the row's resolver made it: `state` is what the row draws as)
    const blended = resolved.kind === "transparent" || state.kind === MATERIAL_SURFACE_TRANSPARENT;
    if (blended) said.warnOnce("transparentMaterials");
    (out.baseColor as Float32Array)[3] = blended ? this.alpha : 1;
    out.geometryFlags = geometryFlagsOf(resolved);
    out.reactive = resolved.reactive;
    if (blended && resolved.depthPrepass) out.surfaceFlags |= SURFACE_FLAGS.DEPTH_PREPASS_TRANSPARENT;
    if (entry !== null && resolver === null && entry.layers) said.warnOnce("physicalMaterials");
    if (entry !== null && entry.slotValues !== null) this.applySlot(entry, surface, resolver !== null);
    let waiting = this.takingWaits;
    out.mainLight = false;
    if (resolver !== null && resolver.write(entry!, surface, out, this.take, this.context.host)) waiting = true;
    row.lit = Boolean(out.mainLight);
    if (row.lit && !row.listed) {
      row.listed = true;
      this.lit.push(row);
    }
    this.blockEnd = Math.min(out.blockBytes, MATERIAL_BLOCK_BYTES);
    this.takingWaits = false;
    this.lay(entry !== null ? entry.laid : this.surfaceLaid, entry ?? SURFACE_SOURCE);
    if (this.takingWaits) waiting = true;
    if (!this.writeBlock(row)) waiting = true;
    row.waiting = waiting;
    if (waiting !== wasWaiting) this.waiting += waiting ? 1 : -1;
    // The new references are taken (above); the old ones are given back now, so a texture both hold is never freed.
    const held = row.held, taking = this.taking;
    for (let t = 0; t < SLOTS; t++) {
      const old = held[t]!;
      if (old !== null) this.textures.release(old, row.heldUsage[t]!);
      held[t] = taking[t]!;
      row.heldUsage[t] = this.takingUsage[t]!;
      taking[t] = null;
      this.takingUsage[t] = USAGE[t]!;
    }
    const host = this.context.host;
    host.meshes.writeMaterialSurface(row.handle, out);
    // Revision 11's shading model and revision 12's columns, on the row the write just marked (`MeshWriter` writes
    // the rest). The handle is a row of the material table: tested against that table's generations, not the
    // drawables' (`MeshWriter.rowOf`), which left these columns unwritten past the drawables' rows.
    const t = host.table(MATERIAL), at = row.handle & HANDLE_INDEX_MASK;
    if (at !== 0 && t.gen[at] === row.handle >>> HANDLE_GENERATION_SHIFT) {
      t.shadingModel[at] = out.shadingModel;
      t.shadingParams.set(out.shadingParams, at * 8);
      t.shader[at] = out.shader;
      t.keywords.set(out.keywords, at * 2);
      t.features.set(out.features, at * 2);
      t.values.set(out.values, at * 4);
      t.textures.set(out.textures, at * out.textures.length);
      t.textureSamplers[at] = out.textureSamplers;
    }
  }

  /**
   * Writes the values in `out.block` into `row`'s block and names it in `out.values`; gives the block back when the row
   * has none. False when the core has no buffer for them (said once by the material's path): the row waits for one.
   */
  private writeBlock(row: Row): boolean {
    const out = this.out, blocks = this.blocks;
    // (a resolver that keeps its values in a buffer of its own: `placeTaken` let no plugin's in)
    const bytes = out.values[0] !== 0 ? 0 : Math.ceil(this.blockEnd / 16) * 16;
    row.valued = bytes !== 0;
    if (bytes === 0) {
      blocks.give(row.block);
      row.block = 0;
      return true;
    }
    if (row.block === 0) row.block = blocks.take();
    // (no device yet: written when there is one, `followDevice`)
    if (blocks.write(row.block, out.block, bytes, out.values) || this.attaches === 0) return true;
    const path = row.entry?.path ? normalizeAssetPath(row.entry.path) : "a model's own material";
    if (row.entry?.kind === "graph" && out.blockBytes !== 0) {
      // A graph with its properties zero may be black, or nothing: the default surface, which its other columns hold.
      out.shader = 0;
      out.keywords.fill(0);
      out.shadingModel = shadingModelOf(this.defaults.shader);
      out.surfaceFlags &= ~SURFACE_FLAGS.VERTEX_COLOR;
      this.sayOnce(`${path}: the render core has no buffer left for its shader graph's values; it draws the default surface until there is one`);
    } else this.sayOnce(`${path}: the render core has no buffer left for its own values; they read zero until there is one`);
    return false;
  }

  /** Gives back every texture reference `row` holds. */
  private releaseHeld(row: Row): void {
    const held = row.held;
    for (let t = 0; t < SLOTS; t++) {
      const old = held[t]!;
      if (old !== null) this.textures.release(old, row.heldUsage[t]!);
      held[t] = null;
    }
  }

  /**
   * The default surface's values, or a material's settings (`entry` names its textures): see the header. `claimed`: a
   * resolver draws it (nothing is warned of its shader, but of the lights hair, skin and eye wait for).
   */
  private fromSettings(s: MaterialSettings, entry: Entry | null, claimed: boolean): void {
    const out = this.out, said = this.context.cannotDraw;
    const shader = s.shader;
    const unlit = isUnlitShader(shader);
    // claimed or not: D18′'s resolver draws their surfaces, and their lights are the built-in surface's until CM4
    if (shader === "hair" || shader === "skin" || shader === "eye") said.warnOnce("hairSkinEyeMaterials");
    if (!claimed) {
      if (unlit) said.warnOnce("unlitMaterials");
      else if (shader === "physical") said.warnOnce("physicalMaterials");
      else if (shader === "subsurface") said.warnOnce("subsurfaceMaterials");
    }
    const c = s.color, base = out.baseColor as Float32Array, emissive = out.emissive as Float32Array;
    base[0] = srgbToLinear(c.r);
    base[1] = srgbToLinear(c.g);
    base[2] = srgbToLinear(c.b);
    out.metallic = s.metalness;
    out.roughness = s.roughness;
    out.normalScale = s.normalScale;
    const e = s.emission, k = unlit ? 0 : s.emissionIntensity;
    emissive[0] = srgbToLinear(e.r) * k;
    emissive[1] = srgbToLinear(e.g) * k;
    emissive[2] = srgbToLinear(e.b) * k;
    out.f0Factor = shader === "physical" || shader === "skin" || shader === "eye" || shader === "subsurface" ? s.specularIntensity : 1;
    out.uvRotation = 0; // builtinMaterials.ts sets no `wAng`: a material asset has tiling only (liveTextureTransforms.ts 89 to 97)
    out.shadingModel = shadingModelOf(shader);
    let flags = SURFACE_FLAGS.CORE_COMPOSES;
    const uv = out.uvTransform as Float32Array, tiled = s.tiling[0] !== 1 || s.tiling[1] !== 1;
    uv[0] = s.tiling[0];
    uv[1] = s.tiling[1];
    uv[2] = 0;
    uv[3] = 0;
    let sampler = 0;
    for (let t = 0; t < 4; t++) {
      const image = entry === null ? "" : entry.images[t]!;
      let id = 0;
      if (image !== "") {
        id = this.textures.textureId(image, USAGE[t]!);
        this.taking[t] = image;
        if (id === 0) this.takingWaits = true;
        const settings = Assets.importSettings(image);
        let sampling = samplings.get(settings);
        if (sampling === undefined) samplings.set(settings, (sampling = samplingOf(settings, "surface")));
        let bits = 0;
        // the header's table; a tiled texture repeats (`liveTextureTransforms.ts` 95)
        if (sampling.wrap === "clamp" && !tiled) bits |= MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V;
        if (sampling.wrap === "mirror" && !tiled) bits |= MATERIAL_SAMPLER.MIRROR;
        if (sampling.filter === "nearest") bits |= MATERIAL_SAMPLER.NEAREST;
        sampler |= bits << (TEXTURE_SLOTS[t]! * MATERIAL_SAMPLER_BITS);
        if (t === 1 && settings.normalMapGreen === "down") flags |= SURFACE_FLAGS.NORMAL_MAP_GREEN_DOWN;
      }
      this.setTexture(t, id);
    }
    out.sampler = sampler;
    out.surfaceFlags = flags;
  }

  /** A model surface's own values: see the header. `claimed`: a resolver draws it. */
  private fromSurface(s: SurfaceInfo, claimed: boolean): void {
    const out = this.out, said = this.context.cannotDraw;
    if (!claimed) {
      if (s.unlit) said.warnOnce("unlitMaterials");
      if (s.physical) said.warnOnce("physicalMaterials");
    }
    const base = out.baseColor as Float32Array, emissive = out.emissive as Float32Array;
    base[0] = s.color[0];
    base[1] = s.color[1];
    base[2] = s.color[2];
    out.metallic = s.metalness;
    out.roughness = s.roughness;
    out.normalScale = s.normalScale ?? 1;
    const e = s.emissive;
    emissive[0] = e ? e[0] : 0;
    emissive[1] = e ? e[1] : 0;
    emissive[2] = e ? e[2] : 0;
    out.f0Factor = s.physical ? s.physical.specularIntensity : 1;
    out.shadingModel = s.unlit ? SHADING_MODEL_UNLIT : SHADING_MODEL_DEFAULT;
    // (an HLOD proxy's baked normal atlas holds object-space normals: `hlodRows.ts`)
    out.surfaceFlags = SURFACE_FLAGS.CORE_COMPOSES | (s.vertexColors ? SURFACE_FLAGS.VERTEX_COLOR : 0) | (s.normalMapSpace === "object" ? SURFACE_FLAGS.NORMAL_MAP_OBJECT_SPACE : 0);
    const live = s.animatedTextureTransform;
    if (live === undefined) {
      const uv = out.uvTransform as Float32Array;
      uv[0] = 1;
      uv[1] = 1;
      uv[2] = 0;
      uv[3] = 0;
      out.uvRotation = 0;
    } else this.liveTransform(live.offset[0], live.offset[1], live.scale[0], live.scale[1], live.rotation);
    out.sampler = 0;
    for (let t = 0; t < 4; t++) {
      const info = t === 0 ? s.map : t === 1 ? s.normalMap : t === 2 ? s.metalRoughMap : s.emissiveMap;
      let id = 0;
      if (info) {
        id = this.textures.textureId(info, USAGE[t]!);
        this.taking[t] = info;
        if (id === 0) this.takingWaits = true;
      }
      this.setTexture(t, id);
    }
  }

  /**
   * A live texture transform as Babylon's (`modelMaterials.ts` 139): `babylonUv` (`babylon/textureTransform.ts` 40 to
   * 52; not imported: nothing under `render/babylon/`), unflipped (a compressed image, whose flip is in its matrix, is
   * the fallback here), with `wAng` the rotation (50, set at `liveTextureTransforms.ts` 57, centre 0). Babylon's matrix
   * then rotates about the UV origin, scales and offsets, which the geometry template's `transform_uv` does with these
   * columns (`uvRotation` as its cosine and sine, `native/render/shaders/geometry.wgsl`):
   *   u' = uScale * (cos * u - sin * v) + uOffset,   v' = vScale * (sin * u + cos * v) + vOffset.
   */
  private liveTransform(ox: number, oy: number, sx: number, sy: number, rotation: number): void {
    const uv = this.out.uvTransform as Float32Array;
    const c = Math.cos(rotation), sn = Math.sin(rotation);
    uv[0] = sx;
    uv[1] = sy;
    uv[2] = sx * sn + ox;
    uv[3] = 1 - sy * c - oy;
    this.out.uvRotation = rotation;
  }

  /**
   * A slot's own overrides over the row written (`applySlotOverrides`, `materialOverrides.ts` 283 to 346; linear
   * colours, as a model surface holds them): colour, emission, the numbers with a column, the normal map's strength
   * where the row reads one, a live texture transform's parts. The alpha, glass and cutoff went into `stateOf`.
   */
  private applySlot(entry: Entry, surface: SurfaceInfo, claimed: boolean): void {
    const out = this.out, values = entry.slotValues!;
    const base = out.baseColor as Float32Array, emissive = out.emissive as Float32Array;
    if (slotValue(values, "color") >= 3) {
      base[0] = SLOT_PARTS[0]!;
      base[1] = SLOT_PARTS[1]!;
      base[2] = SLOT_PARTS[2]!;
    }
    if (slotValue(values, "emission") >= 3) {
      emissive[0] = SLOT_PARTS[0]!;
      emissive[1] = SLOT_PARTS[1]!;
      emissive[2] = SLOT_PARTS[2]!;
    }
    let n = slotNumber(values, "metalness");
    if (n !== undefined) out.metallic = n;
    if ((n = slotNumber(values, "roughness")) !== undefined) out.roughness = n;
    if ((n = slotNumber(values, "specularIntensity")) !== undefined) out.f0Factor = n;
    // 320: only where the copy and its base have a normal map.
    if ((n = slotNumber(values, "normalScale")) !== undefined && this.taking[1] !== null) out.normalScale = n;
    if (!claimed && slotLayers(values)) this.context.cannotDraw.warnOnce("physicalMaterials");
    // 332 to 343: a live transform's parts (only a model surface's: a material asset keeps none live).
    const live = entry.kind === "surface" ? surface.animatedTextureTransform : undefined;
    if (live !== undefined) {
      const offset = slotValue(values, "textureTransform.offset") >= 2;
      const ox = offset ? SLOT_PARTS[0]! : live.offset[0], oy = offset ? SLOT_PARTS[1]! : live.offset[1];
      const scaled = slotValue(values, "textureTransform.scale") >= 2;
      const sx = scaled ? SLOT_PARTS[0]! : live.scale[0], sy = scaled ? SLOT_PARTS[1]! : live.scale[1];
      this.liveTransform(ox, oy, sx, sy, slotNumber(values, "textureTransform.rotation") ?? live.rotation);
    }
  }

  private setTexture(t: number, id: number): void {
    const out = this.out;
    if (t === 0) out.baseColorTexture = id;
    else if (t === 1) out.normalTexture = id;
    else if (t === 2) out.metalRoughTexture = id;
    else if (t === 3) out.emissiveTexture = id;
    else out.textures[t - OWN_SLOTS] = id;
  }

  /** Forgets `row` (its handle is freed by its maker). */
  private forget(row: Row): void {
    this.releaseHeld(row);
    this.blocks.give(row.block);
    this.byHandle.delete(row.handle);
    // (while the light stands still nothing else goes through the list)
    if (row.listed) this.lit.splice(this.lit.indexOf(row), 1);
    if (row.waiting) this.waiting--;
    const entry = row.entry;
    if (entry === null) return;
    const i = entry.rows.indexOf(row);
    if (i >= 0) entry.rows.splice(i, 1);
    // Forgotten at the end of the write, if no run took it again meanwhile: the World's rows free a renderer's old run
    // (prepare) before they make its new one under the same key (write).
    if (entry.rows.length === 0) this.orphans.push(entry);
  }
}

/** The material writer with textures from `textures` (the engine's: {@link materialRows}). */
export function materialRowsWith(textures: MaterialTextureSourceFactory): RowWriterFactory {
  return (context) => new MaterialRows(context, textures);
}

/** The row writer for the material rows' surface columns (registered in `parts.ts`), with the engine's texture source. */
export const materialRows: RowWriterFactory = materialRowsWith(materialTextures);
