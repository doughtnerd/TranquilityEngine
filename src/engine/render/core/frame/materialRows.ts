/**
 * @internal The core frame's material rows, host half (ADR 0834; `docs/design/0827-render-core/core-frame.md` §5.2, task
 * C15): the surface columns of layout revision 8's material table (`MeshWriter.writeMaterialSurface`: base colour,
 * metal, roughness, normal scale, emissive, the four textures and their samplers, the texture transform, surface flags,
 * reactive, the F0 factor) for the basic materials, from the engine's material assets and model surfaces, without
 * Babylon.
 *
 * **Whose rows.** The World's rows (`worldRows.ts`, task F3) make the material rows: one a surface of a model mesh as a
 * renderer resolves its slots (a "run"), with their surface kind, flags and cutoff (`MeshWriter.writeMaterial`). This
 * file is the one that resolves a surface: the World's rows ask it, through the port {@link MaterialRuns}
 * ({@link materialRunsOf}), what kind, flags and cutoff a row of a surface drawn with a path has (`rowState`: the
 * asset's when the path names one, so a blending asset on an opaque model surface is a blended row in a blended batch)
 * and resolve again when its `version` moves (a material file loaded or changed: a run of another kind is made and the
 * old one freed). They tell it of each run made and freed: this file then fills the surface columns of those rows and
 * keeps them fresh. It never makes nor frees a material row.
 *
 * **What a row holds**, read from Babylon's backend as the oracle of this file's tests (each rule with its file and line):
 * - a material asset (`*.material.json`, a surface's path) of the `lit` shader (`render/babylon/builtinMaterials.ts`):
 *   - the base colour's rgb in linear space, each channel to the power 2.2 (155: `linearColor3`, `linearColor.ts` 27,
 *     Babylon's `toLinearSpace`), and its alpha as the opacity only where the surface blends, 1 otherwise (161 to 163:
 *     `resolveSurface(materialAssetRule(settings), { alpha })`);
 *   - metal and roughness as authored (173, 174); the emission in linear space times `emissionIntensity` (175);
 *   - the normal map's strength, `normalScale` (226: `tex.level`); the F0 factor 1 (Babylon's `metallicF0Factor`
 *     default; the physical shader's is its `specularIntensity`, `pbrLayers.ts` 144);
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
 *     texture has. A tiled material repeats whatever the image says (`liveTextureTransforms.ts` 95);
 *   - `reactive` and the transparent depth prepass from the surface it resolves to (`materialSurface.ts` 14);
 *   - the normal map's convention from its import settings (`normalMapGreen: "down"` sets `NORMAL_MAP_GREEN_DOWN`).
 *     Babylon's 3D materials ignore that setting (only `materials2D.ts` 262 reads it): this is the column's meaning.
 * - a model's own surface (path `""`; `render/babylon/modelMaterials.ts`): the colour as it is, already linear (102), its
 *   opacity where it blends (116, by `modelSurfaceRule`, 90 to 93), metal and roughness (103, 104), emissive as it is
 *   (124), the normal scale (128, default 1), its four textures (`map`, `normalMap`, `metalRoughMap`, `emissiveMap`),
 *   read trilinear and repeated (73: Babylon's texture defaults), no transform, `VERTEX_COLOR` when it says so.
 * - a path that names no material (missing, not a material file): the default surface, as Babylon draws its default:
 *   white, dielectric (metal 0), roughness 0.5, nothing emitted, no texture (`scene/material.ts`'s defaults).
 *
 * **Kinds the core frame has no surface for** draw with what it can and warn once through `cannotDraw`: a shader
 * graph or shader asset draws the default surface (`graphMaterials`, task D6); the physical shader's layers
 * (`physicalMaterials`, D4); hair, skin, eye and subsurface (`hairSkinEyeMaterials`, D18′) and unlit surfaces
 * (`unlitMaterials`, F5: no column says "unlit") draw their base values as lit. A surface that resolves to
 * transparent (blended, with or without a depth prepass) is written in full, but neither scene pass plans a transparent
 * row (`render-core`'s `passes/scene.rs` plans opaque and cutout rows only), so it is said once
 * (`transparentMaterials`, CM5); so is the physical shader's glass, transmissive on Babylon's path, which
 * `assetSurface` still resolves as opaque. Every row is written `CORE_COMPOSES`.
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
 * **Cost.** A steady frame compares two numbers (`Assets._version`, the texture source's `version`) and writes nothing.
 * When the assets moved, each material path in use is read once (`Assets.json`, compared by identity, and its textures'
 * import settings): a path whose file changed rewrites its rows, and nothing else does. A run made or freed allocates
 * (its rows are listed); a frame does not.
 *
 * Imports nothing of Babylon and nothing under `render/babylon/` (`src/engine/tests/coreFramePath.test.ts`).
 */
import { Assets } from "../../../scene/Assets";
import { normalizeAssetPath } from "../../../scene/assetPath";
import { defaultMaterialSettings, isUnlitShader, materialGraph, parseMaterial, type MaterialSettings } from "../../../scene/material";
import type { SurfaceInfo, TextureInfo } from "../../../scene/models";
import { isShaderAssetPath } from "../../../scene/shaderAsset";
import { isShaderGraphPath } from "../../../scene/shaderGraph";
import type { TextureUsage } from "../../feature/services";
import { GEOMETRY_FLAG_RECEIVES_DECALS } from "../../geometryFlags";
import { materialAssetIsGlass, materialAssetRule } from "../../materialSurface";
import { readAsset, samplingOf, samplingSource } from "../../materialResolution";
import { resolveSurface, surfaceRule } from "../../surfaceRules";
import type { Surface } from "../../renderQueue";
import {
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
  SURFACE_FLAGS,
} from "../abi";
import type { CoreHost } from "../CoreHost";
import type { MaterialSurface } from "../MeshWriter";
import type { CoreFrameContext, RowWriter, RowWriterFactory } from "./hooks";
import { materialTextures } from "./materialTextures";

/** A texture a material reads: an image's project path (a material asset's), or a model's own texture. */
export type MaterialTextureRef = string | TextureInfo;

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
  /**
   * The frame's step, first in the writer's: what the source does each frame (`materialTextures.ts` offers the core
   * again the levels it has not taken). Nothing to do: nothing done, nothing allocated.
   */
  step?(): void;
}

/** A source's maker, given the surface's context. */
export type MaterialTextureSourceFactory = (context: CoreFrameContext) => MaterialTextureSource;

/**
 * What a material row's draw columns hold (`MeshWriter.writeMaterial`'s surface kind, flags and cutoff), as the
 * material it draws with resolves (see {@link MaterialRuns.rowState}).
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
 * The port the World's rows (`worldRows.ts`, F3) call: what a material row's draw columns hold, and the material rows
 * they made and freed. `handles` are the rows' handles, one a surface; `surfaces` the model mesh's surfaces as
 * resolved; `paths` the material path each surface draws with (`""`: the surface's own). The arrays are read during
 * `runMade` and kept by reference, as handed (the caller does not change them while the run lives).
 */
export interface MaterialRuns {
  /**
   * Fills `out` with the kind, flags and cutoff of a row of model surface `surface` drawn with material path `path`
   * (`""`: the surface's own): the asset's surface where the path names a material asset (its alpha mode, hair always
   * cut out, its double-sidedness and cutoff), the default material's where it names none or is not loaded yet, the
   * model surface's own otherwise. The one rule for the row's draw columns, its surface columns' alpha, and whether a
   * batch drawing it is blended. Allocates nothing for a path already in use.
   */
  rowState(surface: SurfaceInfo, path: string, out: MaterialRowState): void;
  /**
   * Moves when what {@link rowState} answers for a path may have changed (its file was read anew: loaded, changed or
   * gone). The World's rows resolve their runs again then; a steady frame compares this one number.
   */
  readonly version: number;
  /** A run's rows were made and written (`writeMaterial`): their surface columns are filled now, in the write window. */
  runMade(handles: readonly number[], surfaces: readonly SurfaceInfo[], paths: readonly string[]): void;
  /** A run's rows were freed (or are about to be): they are forgotten. */
  runFreed(handles: readonly number[]): void;
}

/**
 * The port of a core with no material writer ({@link materialRunsOf}): fills no row, and resolves every row from its
 * model surface (a path is not read).
 */
const NO_RUNS: MaterialRuns = {
  version: 0,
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

/** The kinds this file reads a path as. */
const KIND_DEFAULT = 0;
const KIND_ASSET = 1;
const KIND_GRAPH = 2;

/** One material path in use: what its file held when last read, and the rows drawn with it. */
interface PathEntry {
  readonly path: string;
  /** The file's JSON as last read (compared by identity), undefined for none. */
  raw: unknown;
  kind: number;
  settings: MaterialSettings | null;
  /** The four textures' image paths (normalized; "" none), and the import settings each was sampled from. */
  readonly images: string[];
  readonly sidecars: unknown[];
  readonly rows: Row[];
}

/** One material row this writer fills. */
interface Row {
  readonly handle: number;
  readonly surface: SurfaceInfo;
  /** Its path's entry, null for the surface's own material. */
  readonly entry: PathEntry | null;
  /** A texture it names had no handle when last written. */
  waiting: boolean;
  /** The textures it holds a reference to, one a slot (null: none), as last written. */
  readonly held: (MaterialTextureRef | null)[];
}

const TEXTURE_SLOTS = [MATERIAL_TEXTURE_BASE_COLOR, MATERIAL_TEXTURE_NORMAL, MATERIAL_TEXTURE_METAL_ROUGH, MATERIAL_TEXTURE_EMISSIVE] as const;
/** How each texture slot is read: colour or data. */
const USAGE: readonly TextureUsage[] = ["color", "data", "data", "color"];

/** Babylon's `toLinearSpace`: a 2.2 power (`linearColor.ts` 27). */
const linear = (c: number): number => Math.pow(c, 2.2);

/** The surface rule a model surface authors (`modelMaterials.ts` 90 to 93). */
function modelMode(s: SurfaceInfo): "auto" | "opaque" | "cutout" | "blend" {
  return s.alphaMode ?? (s.transparent && (s.opacity < 1 || !!s.map) ? "blend" : "auto");
}

/** The surface a model surface resolves to (`modelMaterials.ts` 90 to 116). */
function modelSurface(s: SurfaceInfo): Surface {
  return resolveSurface(surfaceRule(modelMode(s), "alpha", false, 0, s.backThenFront ?? false), { alpha: s.opacity });
}

/** The surface a material asset resolves to (`builtinMaterials.ts` 159 to 161: hair always cut out). */
function assetSurface(s: MaterialSettings): Surface {
  // Thin glass blends whatever its alpha, as Babylon's builtin material resolves it (builtinMaterials.ts 185).
  return resolveSurface(materialAssetRule(s), { alpha: s.color.a, glass: materialAssetIsGlass(s) });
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

/** See the file's header. */
class MaterialRows implements RowWriter, MaterialRuns {
  private readonly textures: MaterialTextureSource;
  private readonly byHandle = new Map<number, Row>();
  private readonly byPath = new Map<string, PathEntry>();
  /** Rows that waited for a texture when last written. */
  private waiting = 0;
  private assets = -1;
  private texturesSeen: number;
  /** The one surface every write fills. */
  private readonly out: MaterialSurface = {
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
  };
  /** The textures the row being written takes, one a slot (null: none): its `held` once written. */
  private readonly taking: (MaterialTextureRef | null)[] = [null, null, null, null];
  private readonly defaults = defaultMaterialSettings();

  constructor(
    private readonly context: CoreFrameContext,
    textures: MaterialTextureSourceFactory,
  ) {
    this.textures = textures(context);
    this.texturesSeen = this.textures.version;
    writers.set(context.host, this);
  }

  // --- The port (F3) ------------------------------------------------------------------------------------------------

  version = 0;

  rowState(surface: SurfaceInfo, path: string, out: MaterialRowState): void {
    const entry = path === "" ? null : this.entryOf(path);
    if (entry === null) rowStateOf(modelSurface(surface), surface.doubleSided, surface.alphaCutoff ?? 0.5, out);
    else {
      // A graph, a shader asset or a path that names no material draws the default surface (see the header).
      const s = entry.kind === KIND_ASSET ? entry.settings! : this.defaults;
      rowStateOf(assetSurface(s), s.doubleSided, s.alphaCutoff, out);
    }
  }

  runMade(handles: readonly number[], surfaces: readonly SurfaceInfo[], paths: readonly string[]): void {
    if (writers.get(this.context.host) !== this) return;
    for (let j = 0; j < handles.length; j++) {
      const handle = handles[j]!;
      if (handle === 0) continue;
      const old = this.byHandle.get(handle);
      if (old !== undefined) this.forget(old);
      const path = paths[j] ?? "";
      const row: Row = { handle, surface: surfaces[j]!, entry: path === "" ? null : this.entryOf(path), waiting: false, held: [null, null, null, null] };
      this.byHandle.set(handle, row);
      row.entry?.rows.push(row);
      this.writeRow(row);
    }
  }

  runFreed(handles: readonly number[]): void {
    for (let j = 0; j < handles.length; j++) {
      const row = this.byHandle.get(handles[j]!);
      if (row !== undefined) this.forget(row);
    }
  }

  // --- The row writer -----------------------------------------------------------------------------------------------

  sync(): void {}

  /** The frame's step: the rows of the material files that changed, and of the textures that arrived. */
  write(): void {
    if (writers.get(this.context.host) !== this) return;
    this.textures.step?.();
    const assets = Assets._version;
    if (assets !== this.assets) {
      this.assets = assets;
      for (const entry of this.byPath.values()) {
        // A path asked about (`rowState`) whose run was never made: read again when asked again.
        if (entry.rows.length === 0) {
          this.byPath.delete(entry.path);
          continue;
        }
        const raw = entry.raw;
        if (!this.read(entry)) continue;
        if (entry.raw !== raw) this.version++; // what `rowState` answers may have changed: the World's rows ask again
        for (let i = 0; i < entry.rows.length; i++) this.writeRow(entry.rows[i]!);
      }
    }
    const version = this.textures.version;
    if (version !== this.texturesSeen) {
      this.texturesSeen = version;
      if (this.waiting > 0) for (const r of this.byHandle.values()) if (r.waiting) this.writeRow(r);
    }
  }

  releaseWorld(): void {
    for (const row of this.byHandle.values()) this.releaseHeld(row);
    this.byHandle.clear();
    this.byPath.clear();
    this.waiting = 0;
  }

  dispose(): void {
    this.releaseWorld();
    if (writers.get(this.context.host) === this) writers.delete(this.context.host);
  }

  // --- Paths --------------------------------------------------------------------------------------------------------

  /** The entry of `path`, read now when new. */
  private entryOf(path: string): PathEntry {
    let entry = this.byPath.get(path);
    if (entry === undefined) {
      entry = { path, raw: null, kind: KIND_DEFAULT, settings: null, images: ["", "", "", ""], sidecars: [undefined, undefined, undefined, undefined], rows: [] };
      this.byPath.set(path, entry);
      this.read(entry);
    }
    return entry;
  }

  /** Reads `entry`'s file and its textures' import settings again; true when anything a row holds may have changed. */
  private read(entry: PathEntry): boolean {
    const path = entry.path;
    const raw = isShaderGraphPath(path) || isShaderAssetPath(path) ? path : readAsset(path);
    let changed = raw !== entry.raw;
    if (changed) {
      entry.raw = raw;
      entry.settings = null;
      entry.kind = KIND_DEFAULT;
      if (typeof raw === "string") entry.kind = KIND_GRAPH;
      else if (raw !== undefined) {
        try {
          const settings = parseMaterial(raw, path).settings;
          entry.settings = settings;
          entry.kind = materialGraph(settings) !== null ? KIND_GRAPH : KIND_ASSET;
        } catch {
          entry.kind = KIND_DEFAULT; // not a material: Babylon draws its default
        }
      }
      const s = entry.settings, unlit = s !== null && isUnlitShader(s.shader);
      entry.images[0] = s !== null && entry.kind === KIND_ASSET ? normalizeAssetPath(s.texture) : "";
      entry.images[1] = s !== null && entry.kind === KIND_ASSET && !unlit ? normalizeAssetPath(s.normalMap) : "";
      entry.images[2] = s !== null && entry.kind === KIND_ASSET && !unlit ? normalizeAssetPath(s.metalRoughMap) : "";
      entry.images[3] = s !== null && entry.kind === KIND_ASSET && !unlit ? normalizeAssetPath(s.emissionMap) : "";
    }
    for (let t = 0; t < 4; t++) {
      const image = entry.images[t]!;
      const sidecar = image === "" ? undefined : samplingSource(image);
      if (sidecar !== entry.sidecars[t]) {
        entry.sidecars[t] = sidecar;
        changed = true;
      }
    }
    return changed;
  }

  // --- Writing ------------------------------------------------------------------------------------------------------

  /** Fills `row`'s surface columns from its path's material, or its surface's own. */
  private writeRow(row: Row): void {
    const out = this.out, entry = row.entry;
    const wasWaiting = row.waiting;
    let waiting = false;
    if (entry === null) waiting = this.fromSurface(row.surface);
    else if (entry.kind === KIND_ASSET) waiting = this.fromAsset(entry);
    else {
      if (entry.kind === KIND_GRAPH) this.context.cannotDraw.warnOnce("graphMaterials");
      this.fromSettings(this.defaults, null);
    }
    row.waiting = waiting;
    if (waiting !== wasWaiting) this.waiting += waiting ? 1 : -1;
    // The new references are taken (above); the old ones are given back now, so a texture both hold is never freed.
    const held = row.held, taking = this.taking;
    for (let t = 0; t < 4; t++) {
      const old = held[t]!;
      if (old !== null) this.textures.release(old, USAGE[t]!);
      held[t] = taking[t]!;
      taking[t] = null;
    }
    this.context.host.meshes.writeMaterialSurface(row.handle, out);
  }

  /** Gives back every texture reference `row` holds. */
  private releaseHeld(row: Row): void {
    const held = row.held;
    for (let t = 0; t < 4; t++) {
      const old = held[t]!;
      if (old !== null) this.textures.release(old, USAGE[t]!);
      held[t] = null;
    }
  }

  /** The default surface's values, or a material asset's (`entry` names its textures): see the header. */
  private fromSettings(s: MaterialSettings, entry: PathEntry | null): boolean {
    const out = this.out, said = this.context.cannotDraw;
    const shader = s.shader;
    const unlit = isUnlitShader(shader);
    if (unlit) said.warnOnce("unlitMaterials");
    else if (shader === "physical") said.warnOnce("physicalMaterials");
    else if (shader === "hair" || shader === "skin" || shader === "eye" || shader === "subsurface") said.warnOnce("hairSkinEyeMaterials");
    const surface = assetSurface(s);
    const blended = surface.kind === "transparent";
    // Glass blends and is transmissive on Babylon's path (`builtinMaterials.ts` 185: `materialAssetSurface`'s rule); this
    // writer's rows resolve it without the glass input, as opaque (`assetSurface`), so it is said whatever kind it has.
    if (blended || materialAssetIsGlass(s)) said.warnOnce("transparentMaterials");
    const c = s.color, base = out.baseColor as Float32Array, emissive = out.emissive as Float32Array;
    base[0] = linear(c.r);
    base[1] = linear(c.g);
    base[2] = linear(c.b);
    base[3] = blended ? c.a : 1;
    out.metallic = s.metalness;
    out.roughness = s.roughness;
    out.normalScale = s.normalScale;
    const e = s.emission, k = unlit ? 0 : s.emissionIntensity;
    emissive[0] = linear(e.r) * k;
    emissive[1] = linear(e.g) * k;
    emissive[2] = linear(e.b) * k;
    out.f0Factor = shader === "physical" || shader === "skin" || shader === "eye" || shader === "subsurface" ? s.specularIntensity : 1;
    out.reactive = surface.reactive;
    out.geometryFlags = geometryFlagsOf(surface);
    out.uvRotation = 0; // builtinMaterials.ts sets no `wAng`: a material asset has tiling only (liveTextureTransforms.ts 89 to 97)
    let flags = SURFACE_FLAGS.CORE_COMPOSES;
    if (blended && surface.depthPrepass) flags |= SURFACE_FLAGS.DEPTH_PREPASS_TRANSPARENT;
    const uv = out.uvTransform as Float32Array, tiled = s.tiling[0] !== 1 || s.tiling[1] !== 1;
    uv[0] = s.tiling[0];
    uv[1] = s.tiling[1];
    uv[2] = 0;
    uv[3] = 0;
    let sampler = 0, waiting = false;
    for (let t = 0; t < 4; t++) {
      const image = entry === null ? "" : entry.images[t]!;
      let id = 0;
      if (image !== "") {
        id = this.textures.textureId(image, USAGE[t]!);
        this.taking[t] = image;
        if (id === 0) waiting = true;
        const settings = Assets.importSettings(image);
        const sampling = samplingOf(settings, "surface");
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
    return waiting;
  }

  private fromAsset(entry: PathEntry): boolean {
    return this.fromSettings(entry.settings!, entry);
  }

  /** A model surface's own values: see the header. */
  private fromSurface(s: SurfaceInfo): boolean {
    const out = this.out, said = this.context.cannotDraw;
    if (s.unlit) said.warnOnce("unlitMaterials");
    if (s.physical) said.warnOnce("physicalMaterials");
    const surface = modelSurface(s);
    if (surface.kind === "transparent") said.warnOnce("transparentMaterials");
    const base = out.baseColor as Float32Array, emissive = out.emissive as Float32Array;
    base[0] = s.color[0];
    base[1] = s.color[1];
    base[2] = s.color[2];
    base[3] = surface.kind === "transparent" ? s.opacity : 1;
    out.metallic = s.metalness;
    out.roughness = s.roughness;
    out.normalScale = s.normalScale ?? 1;
    const e = s.emissive;
    emissive[0] = e ? e[0] : 0;
    emissive[1] = e ? e[1] : 0;
    emissive[2] = e ? e[2] : 0;
    out.f0Factor = s.physical ? s.physical.specularIntensity : 1;
    out.reactive = 0;
    out.geometryFlags = geometryFlagsOf(surface);
    out.surfaceFlags = SURFACE_FLAGS.CORE_COMPOSES | (s.vertexColors ? SURFACE_FLAGS.VERTEX_COLOR : 0);
    const uv = out.uvTransform as Float32Array, live = s.animatedTextureTransform;
    if (live === undefined) {
      uv[0] = 1;
      uv[1] = 1;
      uv[2] = 0;
      uv[3] = 0;
      out.uvRotation = 0;
    } else {
      // A transform an animation drives is live on Babylon's textures (`modelMaterials.ts` 139): `babylonUv`
      // (`babylon/textureTransform.ts` 40 to 52; not imported: nothing under `render/babylon/`), unflipped (a
      // compressed image, whose flip is in its matrix, is the fallback here), with `wAng` the rotation (50, set at
      // `liveTextureTransforms.ts` 57, centre 0). Babylon's matrix then rotates about the UV origin, scales and
      // offsets, which the geometry template's `transform_uv` does with these columns (`uvRotation` as its cosine and
      // sine, `native/render/shaders/geometry.wgsl`):
      //   u' = uScale * (cos * u - sin * v) + uOffset,   v' = vScale * (sin * u + cos * v) + vOffset.
      const c = Math.cos(live.rotation), sn = Math.sin(live.rotation), sx = live.scale[0], sy = live.scale[1];
      uv[0] = sx;
      uv[1] = sy;
      uv[2] = sx * sn + live.offset[0];
      uv[3] = 1 - sy * c - live.offset[1];
      out.uvRotation = live.rotation;
    }
    out.sampler = 0;
    let waiting = false;
    for (let t = 0; t < 4; t++) {
      const info = t === 0 ? s.map : t === 1 ? s.normalMap : t === 2 ? s.metalRoughMap : s.emissiveMap;
      let id = 0;
      if (info) {
        id = this.textures.textureId(info, USAGE[t]!);
        this.taking[t] = info;
        if (id === 0) waiting = true;
      }
      this.setTexture(t, id);
    }
    return waiting;
  }

  private setTexture(t: number, id: number): void {
    const out = this.out;
    if (t === 0) out.baseColorTexture = id;
    else if (t === 1) out.normalTexture = id;
    else if (t === 2) out.metalRoughTexture = id;
    else out.emissiveTexture = id;
  }

  /** Forgets `row` (its handle is freed by its maker). */
  private forget(row: Row): void {
    this.releaseHeld(row);
    this.byHandle.delete(row.handle);
    if (row.waiting) this.waiting--;
    const entry = row.entry;
    if (entry === null) return;
    const i = entry.rows.indexOf(row);
    if (i >= 0) entry.rows.splice(i, 1);
    if (entry.rows.length === 0) this.byPath.delete(entry.path);
  }
}

/** The material writer with textures from `textures` (the engine's: {@link materialRows}). */
export function materialRowsWith(textures: MaterialTextureSourceFactory): RowWriterFactory {
  return (context) => new MaterialRows(context, textures);
}

/** The row writer for the material rows' surface columns (registered in `parts.ts`), with the engine's texture source. */
export const materialRows: RowWriterFactory = materialRowsWith(materialTextures);
