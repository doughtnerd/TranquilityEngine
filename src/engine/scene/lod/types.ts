/**
 * Generated LOD levels of a model mesh (ADR 0542): the renderer-neutral shapes the import pipeline produces, the
 * `.mycomesh` baker stores and the visibility stage and the Babylon mesh feature read. Not public API.
 *
 * Contract stub written by the coordinator before wave 1 (docs/plans/2026-11-lod-occlusion-plan.md, "Contracts");
 * only the coordinator edits it.
 */
import type { ModelMesh } from "../models";

/** Model-space axis-aligned bounds: minX, minY, minZ, maxX, maxY, maxZ. */
export type Bounds6 = readonly [number, number, number, number, number, number];

/** One level of a mesh. Level 0 is the (welded, reordered) original; its `error` is 0. */
export interface ModelLodLevel {
  /**
   * The level as a mesh: a derived `ModelMesh` with LOD0's surfaces, skin and morph targets and a `data` that shares
   * LOD0's vertex arrays with its own `indices` and `groups`. Its identity is stable for the model's lifetime, so it can
   * key batches (`render/babylon/meshBatches.ts`).
   */
  readonly mesh: ModelMesh;
  /** Measured two-way sampled Hausdorff error against LOD0, as a fraction of LOD0's bounding-box diagonal. */
  readonly error: number;
  /**
   * The measured error 99 % of the level's surface stays within, as the same fraction: it derives the automatic heights
   * (ADR 0745). `error` is the furthest point's, which the occluder rules need.
   */
  readonly drawError: number;
  /** Triangles in the level. */
  readonly triangles: number;
}

/** An occluder stand-in (ADR 0543 §3): positions are LOD0's; only indices are its own. */
export interface OccluderStandIn {
  /** The kept triangles after import-time hole trimming (ADR 0543 §3), into LOD0's positions. */
  readonly indices: Uint32Array;
  /** Measured two-way sampled Hausdorff error of the whole stand-in against LOD0, as a fraction of the diagonal. */
  readonly error: number;
  /**
   * Per kept triangle: its own measured error, as a fraction of the diagonal, before the runtime doubles it (ADR 0543
   * §3). Empty until trimming runs (`vis-trim`'s `trim_standin`).
   */
  readonly triangleErrors: Float32Array;
  /** Per kept triangle, 3 edge neighbours (indices into the kept triangles; 0xFFFFFFFF = boundary): silhouette edges. */
  readonly neighbors: Uint32Array;
}

/** A model mesh's generated levels, its occluder stand-in and its bounds. */
export interface ModelLods {
  /** At least one entry (level 0). */
  readonly levels: readonly ModelLodLevel[];
  readonly occluder: OccluderStandIn | null;
  readonly bounds: Bounds6;
  /** The sidecar's `pixelError`, which derives automatic transition heights (ADR 0542 §2). */
  readonly pixelError: number;
  /**
   * ADR 0770: the model's baked impostor, the level after the last of `levels` (shared by every mesh of the model; a
   * renderer draws it once for the whole model). Absent: none.
   */
  readonly impostor?: ModelImpostor;
}

/** The impostor layouts (ADR 0770 §1): the whole sphere of view directions, or its upper half. */
export type ImpostorLayout = "sphere" | "hemisphere";

/** The sidecar's `impostor` (ADR 0770 §1; null in the sidecar: none). */
export interface ImpostorSettings {
  readonly layout: ImpostorLayout;
  /** Frames per side of the atlas, 4–32. */
  readonly frames: number;
  /** The atlas's side in pixels, 256–4096. */
  readonly resolution: number;
}

/** What the import panel's "Generate impostor" switch fills in (ADR 0770 §1), Unreal's Impostor Baker's. */
export const DEFAULT_IMPOSTOR_SETTINGS: ImpostorSettings = { layout: "hemisphere", frames: 16, resolution: 2048 };
/** The ranges of `ImpostorSettings.frames` and `.resolution`. */
export const IMPOSTOR_FRAMES_MIN = 4;
export const IMPOSTOR_FRAMES_MAX = 32;
export const IMPOSTOR_RESOLUTION_MIN = 256;
export const IMPOSTOR_RESOLUTION_MAX = 4096;

/** The suffix of an impostor's description beside its model (`<model>.impostor.json`, ADR 0770 §3). */
export const IMPOSTOR_SUFFIX = ".impostor.json";
/** Its base colour (sRGB, coverage in alpha) and normal-and-depth atlases beside the model. */
export const impostorColorPath = (model: string): string => `${model}.impostor.color.png`;
export const impostorNormalPath = (model: string): string => `${model}.impostor.normal.png`;

/** What `<model>.impostor.json` holds (ADR 0770 §3). */
export interface ImpostorDescription {
  readonly layout: ImpostorLayout;
  readonly frames: number;
  readonly resolution: number;
  /** The model-space bounding sphere the frames were fitted to. */
  readonly center: readonly [number, number, number];
  readonly radius: number;
  /** The model's surfaces' area-weighted means. */
  readonly roughness: number;
  readonly metallic: number;
  /** The settings and the model's bytes it was baked from (`impostorKey`): stale when they differ. */
  readonly key: string;
}

/** A model's baked impostor as loaded (ADR 0770 §4): its description, its atlases' asset paths and its card. */
export interface ModelImpostor extends ImpostorDescription {
  /** The atlases' asset paths. */
  readonly color: string;
  readonly normal: string;
  /**
   * The card: four corners (UV (0,0)…(1,1), positions the sphere's facing +Z) and two unused vertices that make its
   * bounds the sphere's box; the impostor material turns it to the camera.
   */
  readonly card: ModelMesh;
  /** The group level it draws from: one past the model's last mesh level (the most levels any of its meshes has). */
  readonly level: number;
}

/** One level's generation settings in the sidecar (ADR 0542 §1). */
export interface LodLevelSettings {
  /** Triangle target relative to LOD0, 0 < ratio < 1. */
  readonly ratio: number;
  /** Error limit as a fraction of the diagonal. */
  readonly error: number;
}

/** The sidecar's `lod` (null in the sidecar: no levels). */
export interface LodSettings {
  readonly levels: readonly LodLevelSettings[];
  /** Weight normals, UVs and vertex colours in simplification. */
  readonly attributes: boolean;
  /** Let hard edges and seams collapse. */
  readonly permissive: boolean;
  /** Keep open borders exactly. */
  readonly lockBorders: boolean;
  /** Screen error in pixels at 1080p that derives automatic transition heights. */
  readonly pixelError: number;
}

/** The sidecar's `occluder` (ADR 0543 §3), beside `lod`. */
export type OccluderSetting = "auto" | "lod" | "none";

/** The default levels the import panel's "Generate LODs" switch fills in (ADR 0542 §1). */
export const DEFAULT_LOD_SETTINGS: LodSettings = {
  levels: [
    { ratio: 0.5, error: 0.01 },
    { ratio: 0.25, error: 0.02 },
    { ratio: 0.125, error: 0.04 },
  ],
  attributes: true,
  permissive: false,
  lockBorders: false,
  pixelError: 1,
};
