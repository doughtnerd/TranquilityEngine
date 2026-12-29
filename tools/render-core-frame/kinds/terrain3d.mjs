// The terrain3d fixture's kind (fixtures/terrain3d/README.md; core-frame task D17a): terrain patches. The core is idle
// once its last frame drew patches of the cameras' list (`counters.terrainPatches`, the diagnostics' own, ruling R156):
// before the heightmaps are up the picture is the blocks and the sky, which holds as still as the ground does. Babylon
// has no such counter: its captures wait the set's hold alone, as before; so do the core's, before this wait.
export const KIND = Object.freeze({
  fixture: "terrain3d",
  what: "terrain patches and their details",
  idle: Object.freeze({
    stable: [],
    require: [{ key: "counters.terrainPatches", op: ">", value: 0, arms: ["core"] }],
    frames: 1,
    bound: 900,
  }),
  expect: Object.freeze([]),
  dither: null,
  fade: null,
});
