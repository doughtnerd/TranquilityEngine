/**
 * @internal The neutral services a render feature is built from (ADR 0827, `api-and-models.md` §2.2): the flat render
 * scene's write API (drawables, meshes, materials, textures), the lighting rig's contributions, the probe lookup and the
 * screen layers, each in handles and plain data. The tables they write are §3.3's.
 */
import type { MaterialValue } from "../Material";
import type { BlendBox } from "../probeBoxes";
import type { DrawableId, LodGroupId, MaterialId, MeshId, TextureId } from "./ids";
import type { SurfaceHandle } from "./surfaceHandle";

export { DRAWABLE_FLAGS } from "../core/abi.generated";

// ---------------------------------------------------------------------------------------------------------------------
// Drawables

/**
 * A new drawable's first row (§3.3's drawable table). Bits of `flags` are `DRAWABLE_FLAGS` (`LIVE` is the core's: set
 * by `create`). Matrices are 16 numbers, column-major, left-handed, +Y up, +Z forward (ADR 0164).
 */
export interface DrawableDesc {
  readonly mesh: MeshId;
  /** One material per submesh slot. */
  readonly materials: readonly MaterialId[];
  /** `DRAWABLE_FLAGS` bits: visible, castShadow, receiveShadow, static, perObject, pickable, … */
  readonly flags: number;
  /** The world matrix, in world units (64-bit or 32-bit); the host makes the origin-relative f32 row (ADR 0786). */
  readonly world?: Float32Array | Float64Array;
  /** The camera layers it draws in (ADR 0129); default every layer. */
  readonly layerMask?: number;
  readonly renderLayer?: number;
  /** `MeshRenderer.sortingOffset` (ADR 0779): read for transparent drawables only. */
  readonly sortOffset?: number;
  readonly lodGroup?: LodGroupId | null;
  readonly lodBias?: number;
  /** The ECS entity it draws, returned by picking and queries. */
  readonly owner: number;
}

/** The flat scene's write API (§3): rows written in place, picked up by the core at its next `plan()`. */
export interface DrawableHost {
  /**
   * Takes a reserved handle, else `table_try_alloc` (A0: succeeds while reserved capacity remains); never grows memory
   * (§3.2, §4.4). Null when the reserve is exhausted: counted (`createRefused`) and warned once, a loader's missing reserve.
   */
  create(desc: DrawableDesc): DrawableId | null;
  /** The world matrix at `offset` (16 numbers); the origin-relative f32 is made here. */
  setMatrix(d: DrawableId, world: Float32Array | Float64Array, offset?: number): void;
  setMesh(d: DrawableId, m: MeshId): void;
  setMaterials(d: DrawableId, slots: readonly MaterialId[]): void;
  /** Set then clear `DRAWABLE_FLAGS` bits. */
  setFlags(d: DrawableId, set: number, clear: number): void;
  /** Per-instance data, four vec4s: 0 lightmap scale-offset, 1 tint, 2 fade, 3 user data. */
  setParams(d: DrawableId, i: 0 | 1 | 2 | 3, v: readonly [number, number, number, number]): void;
  setLod(d: DrawableId, group: LodGroupId | null): void;
  /** Applied at the next `plan()`; a write to a freed (stale) handle is ignored and counted. */
  free(d: DrawableId): void;
}

// ---------------------------------------------------------------------------------------------------------------------
// Meshes

/** A submesh: an index range drawn with one material slot (ADR 0088's index groups). */
export interface SubmeshDesc {
  readonly firstIndex: number;
  readonly indexCount: number;
  readonly materialSlot: number;
}

/** What the core keeps of a mesh's bytes on the CPU after upload (§5.4, R12). */
export type MeshResidency = "gpuOnly" | "keptForPicking" | "keptGenerated";

/** A mesh asset (§3.3's mesh table), from the model pipeline's decoded bytes. */
export interface MeshDesc {
  /** Index into the generated vertex layout table. */
  readonly vertexLayout: number;
  readonly vertexCount: number;
  /** Interleaved vertex bytes in `vertexLayout`'s order, copied into the core once. */
  readonly vertices: ArrayBufferView;
  readonly indices: Uint16Array | Uint32Array;
  /** Local bounds: min x, y, z, max x, y, z. */
  readonly bounds: readonly [number, number, number, number, number, number];
  readonly submeshes: readonly SubmeshDesc[];
  /** The mesh of each coarser LOD level, finest first (at most 8). */
  readonly lodLevels?: readonly MeshId[];
  readonly residency?: MeshResidency;
  /** A debug label (R24). */
  readonly label?: string;
}

/** A byte range of a mesh's vertex or index buffer. */
export interface ByteRange {
  readonly buffer: "vertex" | "index";
  readonly offset: number;
  readonly length: number;
}

export interface MeshHost {
  /** Vertex and index bytes are copied into the core once. */
  create(desc: MeshDesc): MeshId;
  /** Rewrite `range` with `data` (a dynamic mesh's ribbon, a terrain patch). */
  update(m: MeshId, range: ByteRange, data: ArrayBufferView): void;
  free(m: MeshId): void;
}

// ---------------------------------------------------------------------------------------------------------------------
// Materials

/**
 * A material as the library finds it (ADR 0127): a material asset's path, or a copy of one made for a single user (a
 * soft particle's, ADR 0126) when `copy` names it.
 */
export interface MaterialRef {
  readonly path: string;
  readonly copy?: string;
}

export interface MaterialHost {
  /** The library's lookup (ADR 0127): same shaders, same overrides. */
  resolve(ref: MaterialRef): MaterialId;
  /** `name` maps to an offset through the shader's reflected layout. */
  setValue(m: MaterialId, name: string, v: MaterialValue): void;
  setTexture(m: MaterialId, name: string, t: TextureId | null): void;
}

// ---------------------------------------------------------------------------------------------------------------------
// Textures

/** How a texture's texels are read: colour (sRGB-decoded) or data (linear: normals, masks, graph data). */
export type TextureUsage = "color" | "data";

/** A texture's shape (§6.2's `dim` names). */
export type TextureDimension = "2d" | "3d" | "cube" | "2darray";

/** A new texture: one loaded from a texture asset, or one a feature fills (`TextureHost.upload`). */
export type TextureDesc =
  | { readonly kind: "asset"; readonly path: string; readonly usage: TextureUsage }
  | {
      readonly kind: TextureDimension;
      readonly width: number;
      readonly height: number;
      /** Depth of a 3D texture, layers of an array; default 1. */
      readonly depth?: number;
      readonly mips?: number;
      /** A WebGPU texture format name. */
      readonly format: string;
      readonly usage: TextureUsage;
      readonly label?: string;
    };

/** What fills a texture: texels, a decoded image, a canvas (web only), or a KTX2 or HDR file's bytes. */
export type TextureSource =
  | { readonly kind: "pixels"; readonly data: ArrayBufferView; readonly width: number; readonly height: number; readonly bytesPerRow: number; readonly layer?: number }
  | { readonly kind: "image"; readonly image: ImageBitmap }
  | { readonly kind: "canvas"; readonly canvas: SurfaceHandle }
  | { readonly kind: "ktx2" | "hdr"; readonly bytes: Uint8Array };

export interface TextureHost {
  create(desc: TextureDesc): TextureId;
  upload(t: TextureId, source: TextureSource): void;
  free(t: TextureId): void;
}

// ---------------------------------------------------------------------------------------------------------------------
// Lighting

/** A light as data (§3.3's light table, the fields a feature contributes): the sun the sky drives (ADR 0114). */
export interface LightDesc {
  /** A unit direction towards the light. */
  readonly direction: readonly number[];
  /** Linear colour. */
  readonly color: readonly number[];
  readonly intensity: number;
  /** ADR 0723: the clouds' shadow map, which shadows the sun per surface; null for none. */
  readonly cloudShadow?: TextureId | null;
}

/**
 * What a render feature contributes to the lighting rig in one frame (ADR 0252). Each field left out keeps what another
 * feature contributed this frame; a field nobody contributes this frame is off at the rig's next resolve. When two
 * features contribute the same field, the later one wins.
 */
export interface LightingContribution {
  /** Drive the main directional light (and the default sun) with this sun; null leaves the Lights as authored. */
  sun?: LightDesc | null;
  /** A procedural sky's baked environment (ADR 0112): lights the scene when the Environment's map is a sky. */
  skyEnvironment?: TextureId | null;
  /** How much the World's fog covers the sky, 0 to 1 (ADR 0071). */
  skyFog?: number;
}

/** What a render feature sees of the lighting rig: it contributes, it never sets. */
export interface LightingHost {
  /** The contribution is read during the call: a feature may reuse one object every frame. */
  contribute(c: LightingContribution): void;
}

// ---------------------------------------------------------------------------------------------------------------------
// Probes

/** The reflection probe nearest a point (ADR 0130), and near its faces a neighbour to fade towards (ADR 0110). */
export interface ProbeHit {
  readonly texture: TextureId;
  readonly intensity: number;
  readonly blend: { readonly texture: TextureId; readonly intensity: number; readonly weight: number; readonly box: BlendBox | null } | null;
}

/** Reflection probes: whether any exist, the lookup, and counting drawables drawn with one's reflection this frame. */
export interface ProbeLookup {
  readonly any: boolean;
  /** Grows when `lookup` may answer differently. */
  readonly version: number;
  lookup(x: number, y: number, z: number): ProbeHit | null;
  /** `count` drawables drew with a probe this frame (diagnostics). */
  reflected(count: number): void;
}

// ---------------------------------------------------------------------------------------------------------------------
// Screen layers

/** One layer the frame draws over the screen views: a texture over the whole canvas or, for a UI layer, in its rectangle. */
export interface ScreenLayer {
  readonly texture: TextureId;
  /** Where on the canvas it draws, as fractions of the canvas (x and width from the left, y and height from the top); null: all of it. */
  readonly viewport: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null;
}

/** The hook the frame calls each frame for the screen UI's layers, bottom first. */
export type ScreenLayersHook = () => readonly ScreenLayer[];
