// The static3d fixture's kind (fixtures/static3d/README.md; core-frame task D24): static blocks and HLOD proxies, the
// partition's cells streamed over frames. Idle is `WorldPartition.stats` at rest: nothing loading or waiting for a slot,
// the near row's two cells active and the far rows' four proxies drawn (on Babylon: the proxies' draw rule is the
// renderer's, `render/hlod/selection.ts`), unchanged for 30 frames. No public counter says how many static blocks drew;
// the frame's draw calls are recorded beside the partition's counters.
export const KIND = Object.freeze({
  fixture: "static3d",
  what: "static blocks and HLOD proxies",
  idle: Object.freeze({
    stable: ["partition.loading", "partition.loaded", "partition.active", "partition.cellsPending", "partition.hlodLoaded", "partition.hlodDrawn"],
    require: [
      { key: "partition.loading", op: "==", value: 0 },
      { key: "partition.cellsPending", op: "==", value: 0 },
      { key: "partition.active", op: "==", value: 2 },
      { key: "partition.hlodDrawn", op: "==", value: 4, arms: ["babylon"] },
    ],
    frames: 30,
    bound: 900,
  }),
  expect: Object.freeze([
    { key: "partition.active", op: "==", value: 2, says: "the near row's cells, 0,-1,0 and 0,0,0" },
    { key: "partition.hlodDrawn", op: "==", value: 4, says: "the far rows' proxies" },
    { key: "partition.loadFailures", op: "==", value: 0 },
    { key: "frame.drawCalls", op: ">", value: 0 },
  ]),
  dither: null,
  fade: null,
});
