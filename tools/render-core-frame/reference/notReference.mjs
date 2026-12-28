// "Babylon is not the reference" (ruling R107, task H6): the one table of targets where Babylon is shown wrong or not
// repeatable. Such a target is no longer a "core vs Babylon" row: the core's layer is judged against the scene
// (reference/scene.mjs), and its verdict is "equal to the scene" or the count of texels off. The report prints the
// table in its header. An entry: `sample` (the fixture it holds for, or null for every one), `target` (a pattern of row
// names), `evidence` (the run and what Babylon did), `date` (when it was recorded). A later finding is a new entry here
// with its evidence, never a tolerance in the comparison.

export const NOT_REFERENCE = Object.freeze([
  Object.freeze({
    sample: null,
    target: "^shadow\\.point/",
    evidence: "a point light's faces: Babylon decides from load to load whether a face is redrawn and saved at the cache sequence's restore steps (shadows3d --sets plain after S0c, and again with B2 reverted: face 0 \"redrawn, saved, movers drawn over it\" in one load, \"drawn over\" without its static casters in the other, 97 % of texels differ; the core against itself 0 at every step; log, wave 0, \"S0c on the GPU\"); and a caster Babylon's map lacks (R103, CM2's exit: while a caster keeps moving Babylon's face holds the still caster alone, 2,500 drawn texels, and at first load it is empty)",
    date: "2026-12-26",
  }),
  Object.freeze({
    sample: null,
    target: "^shadow\\.spot/",
    evidence: "a spot or point map at first load: empty in Babylon (CM2's local shadow runs; plan R107 item 3); the spot map is judged against the scene at every step of the cache sequence (H6's brief)",
    date: "2026-12-26",
  }),
  Object.freeze({
    sample: "shadows3d",
    target: "^shadow\\.cascades/Sun/cascade[23]$",
    evidence: "a cascade's map by cache history: Babylon's list of every caster tests the camera's shadowed sides and its still list does not (src/engine/render/babylon/shadowCulling.ts `cascadeCasterList`: the sides unless `which` is \"still\"), so the local bays' casters inside cascade 3's box are in its map when the still list drew it last and not when the list of every caster did (H6's GPU run: the core, which then did the same, 2 texels off the scene one way and 1,147 the other); R113 gives the core one map, every still caster in the box. Cascade 2 the same (C21's GPU run, shadows3d --sets shadows, fx-shadows3d-w1e): at every step of the cache sequence Babylon's cascade 2 lacks spot-caster, spot-caster-2 and point-caster-px, -py, -pz (822 texels), every one inside the box and outside the camera's shadowed sides, and at every capture it lacks mover-local (103 texels), a mover inside the box and outside the sides (its moving list tests them); the core's cascade 2 equal to the scene at every capture",
    date: "2026-12-26",
  }),
  Object.freeze({
    sample: "shadows3d",
    target: "^shadow\\.cascades/Sun/cascade[01]$",
    evidence: "a cascade's fit and depth range (findings S3 and S4, task FX3): Babylon measures a cascade's sphere through the inverse of an f32 view-projection and rounds the radius up from that, so the box's size changes as the camera turns, and it ends the layer's depth range at the casters; the core fits the slice from the lens and the splits in f64, on its own texel grid, with a range that keeps a tenth of the radius spare (render-plan shadows/views.rs). Step 2's GPU run (2026-12-28, shadows3d --sets shadows, every station and step of the cache sequence, two loads): the core's cascades 0 and 1 are equal to the scene in every capture; Babylon's cascade 0 holds the same texels at depths up to 6.89e-5 apart (10,753 texels over the tolerance, none missing, none extra), and its cascade 1 lies elsewhere (35,537 texels off, 15,261 missing and 16,953 extra, the largest 0.59 of the range), in every capture of both loads",
    date: "2026-12-28",
  }),
  Object.freeze({
    sample: "shadows3d",
    target: "^shadow\\.plain/Sun$",
    evidence: "the plain sun map's snap: Babylon draws the map 1 + 2 x shadowOrthoScale (1.2 times) wider than the box its centre was snapped on, so a snap step is 0.833 of a drawn texel and the map shimmers as the camera moves; the core draws the fitted square itself and snaps on its own texels with the view's own axes (task C22, ADR 0719 lines 37 and 42; found by H7's independent check), so its map covers 1 / 1.2 of Babylon's width at finer texels. And its place (task C23): Babylon caps the box at shadowArea but keeps the centre of the uncapped frustum sphere (src/engine/render/lights/shadowFit.ts), so a 20 m map sits tens of metres ahead of the camera and holds none of the casters near it; the core fits the sphere that is exactly shadowArea wide, from the camera out (render-plan shadows/mod.rs plain_reach)",
    date: "2026-12-26",
  }),
  Object.freeze({
    sample: "shadowplane3d",
    target: "^shadow\\.cascades/Sun/cascade3$",
    evidence: "the same defect as shadows3d's cascades 2 and 3 (R113): Babylon's cascade 3 lacks the spot bay's and the point bay's plane and box (12,772 and 14,626 texels missing, 0 extra, in all four loads of the 2026-12-26 run), casters inside the cascade's box that its list of every caster drops by the camera's shadowed sides; the core's four cascades are equal to the hand-computed scene",
    date: "2026-12-26",
  }),
  Object.freeze({
    sample: "shadowplane3d",
    target: "^shadow\\.cascades/Sun/cascade[0-2]$",
    evidence: "the same fit and depth range as shadows3d's cascades 0 and 1 (S3, S4, FX3): in step 2's GPU run (2026-12-28, both stations, two loads) Babylon's cascades 0, 1 and 2 hold the sun bay's plane and box on the same texels at other depths (220,160, 436,160 and 103,041 texels off, none missing, none extra, the largest 0.24, 0.36 and 0.43 of the range: its range ends at the casters, the core's holds the box); the core's four cascades are equal to the hand-computed scene in every capture",
    date: "2026-12-28",
  }),
  Object.freeze({
    sample: "impostor3d",
    target: "^shadow\\.",
    evidence: "an impostor's shadow and its dither under a non-temporal view: Babylon casts no impostor shadow and dithered by tier until B1, the core decides the dither by view (plan R107 item 3, D14); not judged by the scene reference (not built-in shapes)",
    date: "2026-12-26",
  }),
]);

/** The entry that holds for a row `target` of a run of `sample`, or null. */
export function notReferenceEntry(sample, target, table = NOT_REFERENCE) {
  return table.find((e) => (e.sample === null || e.sample === sample) && new RegExp(e.target).test(target)) ?? null;
}

/** The table as the report's header prints it: one line an entry. */
export function notReferenceLines(table = NOT_REFERENCE) {
  return ["Babylon is not the reference (R107): these targets are judged against the scene, not against Babylon:", ...table.map((e) => `  ${e.target}${e.sample ? ` (${e.sample})` : ""}, ${e.date}: ${e.evidence}`)];
}
