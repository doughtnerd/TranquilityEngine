// The impostor3d fixture's kind (fixtures/impostor3d/README.md; core-frame tasks D24, D14): LOD groups ending in an
// impostor, and a crossfade held part-way.
//
// STILL. Babylon's impostor material dithers in time: its tick is the scene's frame id modulo 64
// (`render/babylon/impostorMaterial.ts` 242, the IGN dither at 185), which no public control reads or sets. The harness
// takes every capture at one phase of `Time.frameCount` modulo 64 (kinds/page.mjs `captureAtPhase`), which holds the
// tick between captures of one load (the scene's frame id and the frame count step together); between loads it holds
// only if the two counts start the same distance apart, which the noise floor across loads shows.
//
// FADE. A step of the colour set at the first station, filed as `<station>@fade0.375`: on the harness tier with
// `lodCrossfade` on (project.mjs `HARNESS_FADE_TIER`), `fade` is forced to level 0 (its mesh) with a 16 s crossfade and
// frozen once its progress reaches 0.375 (rank 6 of the dither's 16, `lodFade.ts`; casters still the outgoing card's,
// `select.ts` 273), then captured; the set's tier and the group's settings are put back after.
export const KIND = Object.freeze({
  fixture: "impostor3d",
  what: "LOD groups and impostor cards",
  idle: Object.freeze({
    stable: ["lod.mesh.level", "lod.fade.level", "lod.card.level"],
    require: [],
    frames: 10,
    bound: 300,
  }),
  expect: Object.freeze([
    { key: "lod.mesh.level", op: "==", value: 0, says: "the mesh", step: null },
    { key: "lod.fade.level", op: "==", value: 1, says: "the impostor, just past the threshold", step: null },
    { key: "lod.card.level", op: "==", value: 1, says: "the impostor", step: null },
    { key: "lod.card.visibility", op: "==", value: "drawn", step: null },
    { key: "lod.fade.level", op: "==", value: 0, says: "forced to the mesh, fading in", step: "fade" },
    { key: "frame.drawCalls", op: ">", value: 0 },
  ]),
  dither: Object.freeze({ period: 64, phase: 0 }),
  fade: Object.freeze({ set: "colour", group: "fade", level: 0, duration: 16, fraction: 0.375, steps: 16, early: 0.25, freeze: 1e9, bound: 1800, authored: 8 }),
});
