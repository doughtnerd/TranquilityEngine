// The clusters3d fixture's kind (fixtures/clusters3d/README.md; core-frame task D8b′): cluster meshes, their pages
// streamed by need (`render/clusters/streaming.ts`), so the first frames draw coarser clusters until the wanted pages
// land. No public counter says pages are in flight (`ClusterStreamingStats` is the renderer's own); the harness takes the
// cut as settled when the frame's cluster counters (`Graphics.frameStats`, two or three frames late) have not moved for
// 30 frames, after each change of tier and station. Babylon must draw clusters; the core's counters are recorded.
export const KIND = Object.freeze({
  fixture: "clusters3d",
  what: "cluster meshes",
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
