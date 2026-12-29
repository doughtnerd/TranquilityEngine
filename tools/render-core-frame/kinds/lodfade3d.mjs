// The lodfade3d fixture's kind (fixtures/lodfade3d/README.md; ruling R157): a model fading between two mesh levels and a
// streamed cell fading with its HLOD proxy, both held by the fixture's own script (`scripts/HoldFades.ts`), so there is
// no `fade` step here (that one needs the harness's own tiers).
//
// IDLE. The script holds the cell first and the model after it, so the model's level 0 says both are held. Then two
// cells are active and two proxies drawn: the far cell's, and the fading cell's over the cell itself.
//
// DITHER. The fading proxy's opacity steps between 15 and 16 32nds, a half on every even frame: every capture is taken
// at an even `Time.frameCount`, on both arms.
export const KIND = Object.freeze({
  fixture: "lodfade3d",
  what: "a mesh level's fade and a streamed cell's, held",
  idle: Object.freeze({
    stable: ["lod.fading.level", "partition.active", "partition.hlodLoaded", "partition.hlodDrawn"],
    require: [
      { key: "partition.loading", op: "==", value: 0 },
      { key: "partition.cellsPending", op: "==", value: 0 },
      { key: "partition.active", op: "==", value: 2 },
      { key: "partition.hlodDrawn", op: "==", value: 2 },
      { key: "lod.fading.level", op: "==", value: 0 },
    ],
    frames: 30,
    bound: 1200,
  }),
  expect: Object.freeze([
    { key: "lod.fine.level", op: "==", value: 0, says: "the model's own mesh" },
    { key: "lod.coarse.level", op: "==", value: 1, says: "its coarser mesh" },
    { key: "lod.fading.level", op: "==", value: 0, says: "coming in over level 1" },
    { key: "partition.active", op: "==", value: 2, says: "the whole cell and the fading one" },
    { key: "partition.hlodDrawn", op: "==", value: 2, says: "the far cell's proxy and the fading one's" },
    { key: "partition.loadFailures", op: "==", value: 0 },
    { key: "frame.drawCalls", op: ">", value: 0 },
  ]),
  dither: Object.freeze({ period: 2, phase: 0 }),
  fade: null,
});
