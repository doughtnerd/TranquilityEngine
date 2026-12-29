// The skinned3d fixture's kind (fixtures/skinned3d/README.md; core-frame tasks D14, D14b): skinned and morphed meshes
// held still. The core is idle once its skin kernel deformed what the last frame drew (`counters.skinnedVertices`, the
// diagnostics' own, ruling R156): before that a skinned mesh is not drawn, and two captures without it are as steady as
// two with it. The kernel runs every frame, a still pose's too, so the counter stays above 0. Babylon has no such
// counter: its captures wait the set's hold alone, as before; so do the core's, before this wait.
export const KIND = Object.freeze({
  fixture: "skinned3d",
  what: "skinned and morphed meshes",
  idle: Object.freeze({
    stable: [],
    require: [{ key: "counters.skinnedVertices", op: ">", value: 0, arms: ["core"] }],
    frames: 1,
    bound: 900,
  }),
  expect: Object.freeze([]),
  dither: null,
  fade: null,
});
