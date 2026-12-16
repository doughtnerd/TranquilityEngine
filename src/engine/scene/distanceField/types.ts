/**
 * A model's distance-field import setting (ADR 0784 §1): whether each of its static meshes gets a mesh distance field
 * at import, which the global distance field merges (dynamic GI, traced reflections, 0783's off-screen shadow rays).
 * The sidecar's `distanceField`, beside `lod`, `lightmapUVs` and `clusters`. Unlike clusters it is **on by default**:
 * a mesh missing from the field is a hole light leaks through. Not public API apart from the sidecar key itself.
 *
 * Contract written by the M6 lead before wave 1 (ADR 0784, Build plan, "Contracts"). The ADR names
 * `models/distanceField/settings.ts`; the type sits here instead, beside `scene/clusters/types.ts`, so
 * `scene/importSettings.ts` reads it without the scene depending on the models domain (which depends on the scene).
 * T5 parses and writes it in `scene/importSettings.ts`.
 *
 * ```jsonc
 * "distanceField": { "resolution": 64, "twoSided": false }   // the default (absent from the sidecar)
 * "distanceField": "off"                                       // no mesh fields: the meshes are left out of the field
 * ```
 */

/** The sidecar's `distanceField`. */
export type DistanceFieldSetting = DistanceFieldBuild | "off";

/** How each mesh's field is built (`native/meshsdf`, `msdf-core`'s `Settings`). */
export interface DistanceFieldBuild {
  /**
   * Voxels along the mesh's longest side, padding included (a whole number, `DISTANCE_FIELD_RESOLUTION_MIN` to
   * `DISTANCE_FIELD_RESOLUTION_MAX`); the voxel never goes under 5 cm. Boxes and walls stay exact at any resolution
   * (the distance to a plane is linear); finer detail needs more.
   */
  readonly resolution: number;
  /** Every face is two-sided: a thin sheet a voxel thick, with no inside (leaves, cloth, signs). */
  readonly twoSided: boolean;
}

/** The default (ADR 0784 §1): on, 64 voxels, one-sided. */
export const DEFAULT_DISTANCE_FIELD: DistanceFieldBuild = Object.freeze({ resolution: 64, twoSided: false });

/** The range of `DistanceFieldBuild.resolution` (whole numbers; `msdf-core`'s `RESOLUTION_MIN` and `RESOLUTION_MAX`). */
export const DISTANCE_FIELD_RESOLUTION_MIN = 16;
export const DISTANCE_FIELD_RESOLUTION_MAX = 128;

/** The suffix of a model's stored mesh fields (ADR 0784 §1, `models/distanceField/format.ts`): `models/a.glb.sdf`. */
export const DISTANCE_FIELD_SUFFIX = ".sdf";
