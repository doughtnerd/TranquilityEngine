// The clusters3d fixture's kind (fixtures/clusters3d/README.md; core-frame tasks D8b′ and D8b″): cluster meshes, their
// pages streamed by need (`render/clusters/streaming.ts`; the core's by the marks its cuts wrote, `frame/clusterRows.ts`),
// so the first frames draw coarser clusters until the wanted pages land. No public counter says pages are in flight
// (`ClusterStreamingStats` is the renderer's own); the harness takes the cut as settled when the frame's cluster counters
// (`Graphics.frameStats`, two or three frames late) have not moved for 30 frames, after each change of tier and station.
// Babylon must draw clusters; the core's counters are recorded.
//
// The two phases (D8b″). A view's clusters are culled twice a frame: against the frame before's depth pyramid before the
// geometry pass, and what that hid against this frame's pyramid after it, drawn by a second geometry pass. A still
// capture cannot tell the phases apart: what it can show is a hole, where the early cull hid a cluster and the late one
// did not bring it back. The station `low` is for that: the camera on `ridge-near`'s axis, 0.75 m up and nearly level,
// so the strip's crests (to 0.625 m) stand in front of the troughs and crests behind them, and `ridge-near` hides
// clusters of its own. Its captures are judged like any station's; a hole is a difference there.
//
// The shadow sets. A cluster mesh casts by its plain mesh's levels on the core until its casters cull by layer
// (D8b″ part 4, not built), so a shadow map's silhouette is the classic level's the caster stage picked, not the cut's:
// a difference in the shadow sets is read with that in mind.
//
// Where Babylon is not the reference for this kind (R107; reference/notReference.mjs has the entries): which clusters
// are culled. Babylon tests against a 512 × 256 pyramid of linear depth (`render/clusters/index.ts` 116) and walks its
// queues level by level; the core tests against a pyramid of the view's own size, reversed depth, and walks both
// phases' queues whole. Both draw every visible cluster, so the images agree; the counters (`frame.clusters`,
// `frame.clusterTriangles`) count what each cull kept and need not.
export const KIND = Object.freeze({
  fixture: "clusters3d",
  what: "cluster meshes",
  stations: Object.freeze({
    low: Object.freeze({
      move: Object.freeze([1.4, -1.75, 0]),
      pitch: -10,
      says: "on ridge-near's axis, 0.75 m up and 2° down: its crests hide its own clusters behind them (the two culls of a frame must leave no hole)",
    }),
  }),
  idle: Object.freeze({
    stable: ["frame.clusters", "frame.clusterTriangles", "frame.clusterInstances"],
    require: [{ key: "frame.clusterTriangles", op: ">", value: 0, arms: ["babylon"] }],
    frames: 30,
    bound: 600,
  }),
  expect: Object.freeze([
    { key: "frame.clusterTriangles", op: ">", value: 0 },
    { key: "frame.clusters", op: ">", value: 0 },
    { key: "frame.clusterInstances", op: ">=", value: 2, says: "ridge-near and ridge-far" },
  ]),
  dither: null,
  fade: null,
});
