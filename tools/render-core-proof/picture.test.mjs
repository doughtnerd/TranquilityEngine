// Tests for picture.mjs's check 1 part: a run's views, their summary over the loads with a verdict, the terminal lines,
// and the result file carrying them (schema.mjs version 3). The comparison itself is tested in seam.test.mjs, through
// seam.mjs's re-export of it.
// Run: node --test tools/render-core-proof/picture.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { buildResult, summaryLines } from "./lib.mjs";
import { coreCaptureLabels, coreView, corePictureLines, pictureOf, summarizeCorePictures, withinBaseline } from "./picture.mjs";
import { validate } from "./schema.mjs";
import { context, runEntries } from "./fixtures.mjs";

const view = (at, change, baseline) => ({ at, ok: true, why: null, coreVsTs: change, baseline });
const lost = (at) => ({ at, ok: false, why: "the capture of v0-core is blank", coreVsTs: null, baseline: null });

test("check 1's labels are the station's: the ts arm, the core's, the ts arm again", () => {
  assert.deepEqual(coreCaptureLabels(2), { off: "v2-ts", on: "v2-core", off2: "v2-ts2" });
  const noisy = { width: 2, height: 2, channels: 3, data: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) };
  assert.deepEqual(coreView(0.25, pictureOf({ off: noisy, on: noisy, off2: noisy })), { at: 0.25, ok: true, why: null, coreVsTs: { mae: 0, share: 0 }, baseline: { mae: 0, share: 0 } });
});

test("a view passes when core against ts is no worse than ts against itself on both numbers; the whole passes when every view does", () => {
  assert.equal(withinBaseline({ mae: 0.3, share: 0.01 }, { mae: 0.3, share: 0.01 }), true);
  assert.equal(withinBaseline({ mae: 0.2, share: 0.02 }, { mae: 0.3, share: 0.01 }), false);
  const good = [view(0.1, { mae: 0.2, share: 0.01 }, { mae: 0.3, share: 0.02 }), view(0.5, { mae: 0, share: 0 }, { mae: 0, share: 0 })];
  const p = summarizeCorePictures([good, good, good], "ab");
  assert.equal(p.verdict, "PASS");
  assert.deepEqual(p.views.map((v) => [v.at, v.loads, v.verdict]), [[0.1, 3, "PASS"], [0.5, 3, "PASS"]]);
  // A renderer that is exactly itself leaves no room: any change fails.
  const changed = [view(0.1, { mae: 0.2, share: 0.01 }, { mae: 0.3, share: 0.02 }), view(0.5, { mae: 0.01, share: 0.0001 }, { mae: 0, share: 0 })];
  const f = summarizeCorePictures([changed], "ab");
  assert.equal(f.verdict, "FAIL");
  assert.deepEqual(f.views.map((v) => v.verdict), ["PASS", "FAIL"]);
  // The medians over the loads decide, not one load.
  const odd = [view(0.1, { mae: 0.9, share: 0.1 }, { mae: 0.3, share: 0.02 })];
  const fine = [view(0.1, { mae: 0.1, share: 0.01 }, { mae: 0.3, share: 0.02 })];
  assert.equal(summarizeCorePictures([odd, fine, fine], "ab").verdict, "PASS");
});

// The owner's decision (2026-12-24): the change's median over the loads against the baseline's largest value over the loads.
const loads = (change, baseline) => change.map((c, i) => [view(0.5, { mae: c[0], share: c[1] }, { mae: baseline[i][0], share: baseline[i][1] })]);
const zip = (maes, shares) => maes.map((m, i) => [m, shares[i]]);

test("the baseline's spread decides: a change at the noise floor passes when its median is within the baseline's largest load", () => {
  // The real case: medians 0.00007 against 0.00006 failed the old rule; the baseline's largest is 0.0001 / 0.0783.
  const change = zip([0.0757, 0.074, 0.077, 0.076, 0.075], [0.00007, 0.00006, 0.00008, 0.00007, 0.00005]);
  const base = zip([0.0783, 0.071, 0.079, 0.078, 0.074], [0.0001, 0.00004, 0.00006, 0.00006, 0.00009]);
  const p = summarizeCorePictures(loads(change, base), "ab");
  assert.equal(p.verdict, "PASS");
  assert.deepEqual(p.views[0].baseline, { mae: 0.078, share: 0.00006 }); // the median stays in the file
  assert.deepEqual(p.views[0].baselineMax, { mae: 0.079, share: 0.0001 });
  assert.equal(withinBaseline(p.views[0].coreVsTs, p.views[0].baseline), false); // the old rule
});

test("a change outside the baseline's range on either number alone fails", () => {
  const base = zip([0.0783, 0.071, 0.079, 0.078, 0.074], [0.0001, 0.00004, 0.00006, 0.00006, 0.00009]);
  const maeHigh = zip([0.09, 0.091, 0.092, 0.09, 0.09], [0.00007, 0.00006, 0.00008, 0.00007, 0.00005]);
  const shareHigh = zip([0.0757, 0.074, 0.077, 0.076, 0.075], [0.0002, 0.0002, 0.0003, 0.0002, 0.0002]);
  assert.equal(summarizeCorePictures(loads(maeHigh, base), "ab").verdict, "FAIL");
  assert.equal(summarizeCorePictures(loads(shareHigh, base), "ab").verdict, "FAIL");
});

test("with one load the rule is the old one: no higher than the baseline", () => {
  assert.equal(summarizeCorePictures(loads([[0.3, 0.01]], [[0.3, 0.01]]), "ab").verdict, "PASS");
  const f = summarizeCorePictures(loads([[0.31, 0.01]], [[0.3, 0.01]]), "ab");
  assert.equal(f.verdict, "FAIL");
  assert.deepEqual(f.views[0].baselineMax, f.views[0].baseline);
});

test("the printed line shows the change's median, the baseline's median and largest, and which the verdict used", () => {
  const change = zip([0.0757, 0.074, 0.077, 0.076, 0.075], [0.00007, 0.00006, 0.00008, 0.00007, 0.00005]);
  const base = zip([0.0783, 0.071, 0.079, 0.078, 0.074], [0.0001, 0.00004, 0.00006, 0.00006, 0.00009]);
  const text = corePictureLines(summarizeCorePictures(loads(change, base), "ab")).join("\n");
  assert.match(text, /ts vs ts median MAE 0\.078, 0\.01 %, largest MAE 0\.079, 0\.01 %/);
  assert.match(text, /no higher than the baseline's largest/);
});

test("a lost capture, a run without captures and an A/A run are not measurable; no captures at all is null", () => {
  const good = [view(0.1, { mae: 0.2, share: 0.01 }, { mae: 0.3, share: 0.02 })];
  const one = summarizeCorePictures([good, [lost(0.1)]], "ab");
  assert.equal(one.verdict, "not measurable yet");
  assert.match(one.views[0].why, /blank/);
  assert.equal(summarizeCorePictures([good, null], "ab").views[0].why, null); // a run with none at all is left out
  assert.equal(summarizeCorePictures([good, [view(0.5, { mae: 0, share: 0 }, { mae: 0, share: 0 })]], "ab").verdict, "not measurable yet");
  const aa = summarizeCorePictures([good], "aa");
  assert.equal(aa.verdict, "not measurable yet");
  assert.match(aa.views[0].why, /arms aa/);
  assert.equal(summarizeCorePictures([null, null], "ab"), null);
  assert.deepEqual(corePictureLines(null), []);
});

test("the result carries each run's views and the picture, fits schema version 3, and the summary prints the verdict", () => {
  const views = [view(0.083, { mae: 0.2, share: 0.01 }, { mae: 0.3, share: 0.02 }), lost(0.25)];
  const runs = runEntries(2).map((r) => ({ ...r, pictures: views }));
  const result = buildResult(context(2), runs);
  assert.equal(result.version, 5);
  assert.deepEqual(validate(result), []);
  assert.equal(result.perRun[0].pictures.length, 2);
  assert.equal(result.picture.verdict, "not measurable yet");
  assert.match(result.nulls["perRun[].pictures[].coreVsTs"], /missing or blank/);
  assert.match(result.nulls["perRun[].pictures[].why"], /nothing to explain/);
  const lines = summaryLines(result).join("\n");
  assert.match(lines, /NOT MEASURABLE YET\s+the same picture/);
  assert.match(lines, /path 0\.083: core vs ts MAE 0\.200, 1\.00 %; ts vs ts median MAE 0\.300, 2\.00 %, largest MAE 0\.300, 2\.00 % .*: PASS/);
  assert.match(lines, /path 0\.250: the capture of v0-core is blank/);
  // Without captures the fields are null and say why.
  const none = buildResult(context(2), runEntries(2));
  assert.equal(none.picture, null);
  assert.deepEqual(validate(none), []);
  assert.match(none.nulls.picture, /no captures of check 1's arms/);
  assert.ok(!summaryLines(none).join("\n").includes("the same picture"));
});
