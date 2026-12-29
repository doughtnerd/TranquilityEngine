/**
 * @internal What the Terrain plugin hands the backend's terrain drawer, and what the drawer hands it back (ADR 0827 §2.3,
 * `BuiltinFeatures["terrain"]`, task A6), with no backend type. The plugin keeps what is its own: the terrain's data, which
 * patches to draw (`PatchSelection`), what to upload when, which detail cells to build (`DetailField`). The backend keeps
 * what draws: `TerrainDrawingPort` (one terrain's heights, splat maps, layers and patch meshes) and `TerrainDetailsPort` (its
 * grass and plants), made by the host the plugin's feature is built over (`TerrainDrawingHost`).
 *
 * The shapes are the ones `render/babylon/terrain/{terrainDrawing,detailDrawing}.ts` take, so the Babylon objects are the
 * ports as they are.
 */
import type { LightmapSlot } from "../lightmaps/worldLightmaps";
import type { DrawableId } from "./ids";
import type { Sink } from "./view";

/** One layer as the drawing takes it: texture references, its tiling and its linear tint. */
export interface TerrainDrawLayer {
  readonly albedo: string;
  readonly normal: string;
  readonly mask: string;
  readonly tiling: number;
  readonly tint: readonly [number, number, number];
}

/** The patches to draw, as `PatchSelection` keeps them: `count` entries of node level, position and stitch mask. */
export interface TerrainDrawPatches {
  readonly count: number;
  readonly level: ArrayLike<number>;
  readonly ix: ArrayLike<number>;
  readonly iz: ArrayLike<number>;
  readonly stitch: ArrayLike<number>;
  /** Its lowest and highest sample, 0–1 of the height range. */
  readonly low: ArrayLike<number>;
  readonly high: ArrayLike<number>;
}

/** The patch geometry every terrain shares (`patchIndices.ts`): positions, and an index buffer per stitch mask. */
export interface TerrainPatchGeometry {
  readonly positions: Float32Array;
  indices(mask: number): Uint16Array;
}

/** The generated grass clump's geometry (`builtin:grass`, ADR 0761 §4): x, y, z / normal / linear rgba per vertex. */
export interface TerrainGrassGeometry {
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly colors: Float32Array;
  readonly indices: Uint32Array;
  /** Metres from its root to its tallest tip. */
  readonly height: number;
}

/** A view's place and projection, as the terrain's patch selection reads it. */
export interface TerrainCameraInfo {
  readonly eye: Float64Array;
  fovY: number;
  orthographic: boolean;
  orthoHalfHeight: number;
  heightPx: number;
}

/** What the terrain drawing asks of one terrain's backend objects. */
export interface TerrainDrawingPort {
  setShape(sizeX: number, sizeZ: number, height: number, minY: number, maxY: number): void;
  setHeights(resolution: number, data: Uint16Array, z0?: number, z1?: number): void;
  setSplat(resolution: number, maps: readonly Uint8Array[]): void;
  setLayers(layers: readonly TerrainDrawLayer[], triplanarAngleDeg: number): void;
  /** The terrain node's world matrix (column-major at `offset`; null: identity): its place, turn and scale. */
  setMatrix(m: ArrayLike<number> | null, offset?: number): void;
  /** ADR 0808: the baked lightmap it draws with, or none. */
  setLightmap(slot: LightmapSlot | null): void;
  setPatches(patches: TerrainDrawPatches, cells: number, skirt: (level: number) => number): void;
  setVisible(visible: boolean): void;
  setCastShadows(on: boolean): void;
  /** Appends the drawables that cast now. */
  casters(out: Sink<DrawableId>): void;
  loaded(): boolean;
  dispose(): void;
}

/** One detail kind as the backend draws it: its mesh and material, and what its shader reads. */
export interface TerrainDetailKind {
  /** `builtin:grass` or a mesh reference. */
  readonly mesh: string;
  /** A material asset, or "" for the mesh's own. */
  readonly material: string;
  /** Local metres from the camera where it ends (faded over the last fifth). */
  readonly distance: number;
  /** The share of its instances drawn near the camera (the tier's `detailDensity`); fewer with distance. */
  readonly density: number;
  /** Linear rgb tints, healthy and dry. */
  readonly healthy: readonly [number, number, number];
  readonly dry: readonly [number, number, number];
  readonly castShadows: boolean;
  /** 0–1. */
  readonly wind: number;
  /** The largest instance scale it places (bounds). */
  readonly maxScale: number;
}

/** A chunk's box in the terrain's local space: x, z extents and the instance origins' heights. */
export interface DetailChunkBox {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
  minY: number;
  maxY: number;
}

/** What the detail shaders read each frame, in world space. */
export interface DetailFrame {
  eyeX: number;
  eyeY: number;
  eyeZ: number;
  /** The wind's horizontal direction, unit length (x, z). */
  windX: number;
  windZ: number;
  /** Metres per second (0: still), 0–1, hertz. */
  windStrength: number;
  windTurbulence: number;
  windPulse: number;
  time: number;
  /** The render origin's x and z (ADR 0786 §3.2): the eye is in render space, the gusts are read at render + origin. */
  originX: number;
  originZ: number;
}

/** What the details ask of a terrain's backend objects. */
export interface TerrainDetailsPort {
  /** The kinds to draw from now on; every chunk drawn before is dropped. */
  setKinds(kinds: readonly TerrainDetailKind[]): void;
  /**
   * Kind `kind`'s instances in chunk `chunk`: `count` of them (0 drops it), 16 matrix floats and 4 param floats each. The
   * arrays stay the drawing's until the next call for the same chunk and kind, which may pass the same arrays rewritten.
   */
  setChunk(chunk: number, kind: number, count: number, matrices: Float32Array, params: Float32Array, box: Readonly<DetailChunkBox>): void;
  /** The terrain node's world matrix (column-major at `offset`; null: identity). */
  setMatrix(m: ArrayLike<number> | null, offset?: number): void;
  /** Once a frame: the main camera and the wind in world space, and the time in seconds. */
  setFrame(frame: Readonly<DetailFrame>): void;
  setVisible(visible: boolean): void;
  /** Appends the drawables that cast now. */
  casters(out: Sink<DrawableId>): void;
  dispose(): void;
}

/** What the backend gives the plugin's terrain feature to draw with (`TerrainBuiltinOptions.feature`). */
export interface TerrainDrawingHost {
  /** A new terrain's backend objects. */
  create(name: string): TerrainDrawingPort;
  /**
   * A new terrain's details' backend objects (ADR 0761): the details of `terrain`, a port this host's {@link create}
   * made. A backend whose details stand on the terrain's own rows reads which terrain here; one whose details draw by
   * themselves needs nothing of it.
   */
  createDetails(name: string, terrain: TerrainDrawingPort): TerrainDetailsPort;
  /** The frame's main view into `out`; false when there is none. */
  view(out: TerrainCameraInfo): boolean;
}
