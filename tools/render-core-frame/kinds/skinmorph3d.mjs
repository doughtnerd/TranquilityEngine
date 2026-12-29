// The skinmorph3d fixture's kind (fixtures/skinmorph3d/README.md; core-frame task D14 part 1): one mesh morphed and then
// skinned, held still. The core waits as skinned3d's does (kinds/skinned3d.mjs): until its skin kernel deformed what the
// last frame drew.
export const KIND = Object.freeze({
  fixture: "skinmorph3d",
  what: "a mesh morphed and then skinned",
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
