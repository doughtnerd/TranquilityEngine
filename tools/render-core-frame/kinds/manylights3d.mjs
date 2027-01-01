// The manylights3d fixture's kind (fixtures/manylights3d/README.md; core-frame task D8c2): 64 lights that a pass samples.
// Its public counters (`Graphics.frameStats`): the lights the table holds, and the indices the grid of them stored, which
// the GPU counts and which lag some frames. They hold on both renderers, on the tier with the pass alone.
export const KIND = Object.freeze({
  fixture: "manylights3d",
  what: "64 lights sampled by a pass",
  idle: Object.freeze({
    stable: [],
    require: [
      { key: "frame.sampledLights", op: "==", value: 64, tier: "ManyLights" },
      { key: "frame.lightGridIndices", op: ">", value: 0, tier: "ManyLights" },
    ],
    frames: 60,
    bound: 900,
  }),
  expect: Object.freeze([]),
  dither: null,
  fade: null,
});
