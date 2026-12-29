// The occluded3d fixture's kind (fixtures/occluded3d/README.md; core-frame tasks F25, F25b): instances culled on the GPU.
// On the fixture's own tier the core is idle once its cull's kernel left an instance out, as last read back
// (`counters.gpuCulledInstances`, the diagnostics' own, ruling R156: 42 at a held station). The cull's pipelines are made
// after the picture's, and a hidden crate drawn changes no pixel, so nothing in a picture says that the cull ran. On a
// tier with no occlusion buffer (`--tier harness`) no view is culled and the counter stays 0: nothing is waited for
// there. Babylon has no such counter.
export const KIND = Object.freeze({
  fixture: "occluded3d",
  what: "instances culled on the GPU",
  idle: Object.freeze({
    stable: [],
    require: [{ key: "counters.gpuCulledInstances", op: ">", value: 0, arms: ["core"], tier: "Occluded" }],
    frames: 1,
    bound: 900,
  }),
  expect: Object.freeze([]),
  dither: null,
  fade: null,
});
