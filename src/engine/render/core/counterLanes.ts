/**
 * Which lane of a `Counters` record's `values` holds which counter (ADR 0827; `api-and-models.md` section 3.6).
 *
 * **The layout names none.** `Counters` is a kind and eight `u32` lanes, and `counters_kind` names four sets, but no
 * constant says what lane 0 of the many-lights set is. Revision 6 is frozen, so this module chooses the lanes for the
 * counters `FrameStats` needs, and the core's writers of those records (the many-lights and clusters passes, stage (c)
 * and after) have to fill them in this order. Revision 7 should give them as constants (`COUNTERS_LANE_*`) and this
 * module should read those instead.
 *
 * A lane is an unsigned count unless it is said to be a float: a float's 32 bits are the lane (`getFloat32`).
 *
 * Internal to the render core: never part of the public API.
 */

/** `COUNTERS_KIND_MANY_LIGHTS`: the many-lights pass (ADR 0783), for `FrameStats.sampledLights` and the five after it. */
export const MANY_LIGHTS_LANE = {
  /** Local lights sampled per pixel this frame (rows of the light table). */
  lights: 0,
  /** Light indices the grid stored, summed over the frame's views. */
  gridIndices: 1,
  /** Virtual shadow map pages the sampled lights' rays requested, summed over the views. */
  pagesRequested: 2,
  /** A float: the mean luminance of the sampled lights' lighting, summed over the views. */
  energy: 3,
  /** Frames the reference mode has accumulated on a still camera (0 out of it). */
  referenceFrames: 4,
} as const;

/**
 * `COUNTERS_KIND_CLUSTERS`: the clusters (ADR 0788), for `FrameStats.clusterInstances`, `clusters` and
 * `clusterTriangles`. The cameras' views alone (`clusters_late.rs`): of the shadow views the core reads back the
 * instances and the layers, and no clusters or triangles (`Results.ts`' `clusterShadowInstances`, `clusterShadowLayers`),
 * so they are not added to one of the three (K56).
 */
export const CLUSTERS_LANE = {
  /** Cluster mesh instances with at least one cluster drawn, summed over the cameras' views. */
  instances: 0,
  /** Clusters drawn, over the cameras' views. */
  clusters: 1,
  /** Triangles drawn through clusters, over the cameras' views. */
  triangles: 2,
} as const;
