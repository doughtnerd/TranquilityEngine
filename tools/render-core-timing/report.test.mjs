import assert from "node:assert/strict";
import { test } from "node:test";
import { launch, meta } from "./fixtures.mjs";
import { buildReport, launchProblems, reportText, usableLaunches } from "./report.mjs";

const run = () => [launch("aa", { index: 1 }), launch("ab", { index: 2 }), launch("ba", { index: 3 }), launch("ba", { index: 4, seed: 11 }), launch("ab", { index: 5, seed: 12 }), launch("aa", { index: 6, seed: 13 })];

test("a clean run: in-page, recorded not gated, labelled with what the core frame does not draw", () => {
  const r = buildReport(meta(), run());
  assert.equal(r.schema, "render-core-timing");
  assert.equal(r.inPage, true);
  assert.equal(r.gated, false);
  assert.match(r.label, /^recorded, not gated: the core frame draws less than Babylon's: it does not draw terrain \(D17a\)/);
  assert.deepEqual(r.order, ["aa", "ab", "ba", "ba", "ab", "aa"]);
  assert.deepEqual(r.usableLaunches, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(r.problems, []);
  const cpu = r.rows.find((x) => x.column === "cpuMs");
  assert.ok(Math.abs(cpu.coreMinusBabylon.estimate - 1) < 0.1);
  assert.ok(r.rows.some((x) => x.column === "pass:geometry"));
  assert.ok(!r.rows.some((x) => x.column === "outputWidth"), "the drawn size is checked, not reported as a measure");
});

test("the text: the method, the rule, the measures, what each World drew, the launches", () => {
  const t = reportText(buildReport(meta(), run()));
  assert.match(t, /^# Render core timing station \(F9\): nightcity, High/);
  assert.match(t, /\*\*Method:\*\* in-page: two Worlds/);
  assert.match(t, /A difference is claimed only when its interval excludes 0 and its size is above the A\/A floor/);
  assert.match(t, /\| cpuMs \| 10\.\d\d \/ 10\.\d\d \| 11\.\d\d \/ 11\.\d\d \| \+1\.0\d \(/);
  assert.match(t, /\*\*Core: does not draw yet\*\* \(the core frame's console, once each\): terrain \(task D17a\)/);
  assert.match(t, /\| 2 \| ab \(babylon, core\) \|/);
  assert.match(t, /## Problems\n\n- none/);
  assert.doesNotMatch(t, /NOT THE IN-PAGE METHOD/);
});

test("option C's report says in its header that it is not the in-page method", () => {
  const launches = [];
  for (let i = 0; i < 20; i++) launches.push(launch(i % 2 ? "core" : "babylon", { index: i + 1, seed: i + 1 }));
  const r = buildReport(meta({ method: "loads" }), launches);
  assert.equal(r.inPage, false);
  const t = reportText(r);
  assert.match(t.split("\n").slice(0, 3).join("\n"), /THIS RUN IS NOT THE IN-PAGE METHOD/);
  assert.deepEqual(r.problems, []);
  const few = buildReport(meta({ method: "loads" }), launches.slice(0, 6));
  assert.match(few.problems.join(" "), /at least ten loads an arm/);
});

test("a launch whose slots were not what it asked for is a problem, and so is an unbalanced or uncontrolled run", () => {
  const bad = launch("ab", { index: 2, quality: "Ultra", isolated: false, size: [1280, 720] });
  bad.station.switchAtCreation = [false, false];
  bad.station.surfaces[1].kind = "babylon";
  bad.station.slots[0].columns.outputWidth = bad.station.slots[0].columns.outputWidth.map(() => 1920);
  const p = launchProblems(bad, { tier: "High", isolation: true });
  assert.ok(p.some((x) => /slot 1: Graphics.renderCore.frame read false/.test(x)));
  assert.ok(p.some((x) => /slot 1 \(core\) drew on a babylon surface/.test(x)));
  assert.ok(p.some((x) => /Graphics.quality read Ultra/.test(x)));
  assert.ok(p.some((x) => /not cross-origin isolated/.test(x)));
  assert.ok(p.some((x) => /different sizes: 1920x720 and 1280x720/.test(x)));
  const r = buildReport(meta(), [launch("ab", { index: 1 })]);
  assert.ok(r.problems.some((x) => /not balanced/.test(x)));
  assert.ok(r.problems.some((x) => /no A\/A launch/.test(x)));
});

test("a failed launch is reported and left out of the statistics", () => {
  const failed = { index: 3, mode: "ba", arms: ["core", "babylon"], console: [], problems: ["the launch did not finish in 20 minutes"], notes: [], station: null, seconds: 1200 };
  const launches = [launch("aa", { index: 1 }), launch("ab", { index: 2 }), failed];
  assert.deepEqual(usableLaunches(launches).map((l) => l.index), [1, 2]);
  const r = buildReport(meta(), launches);
  assert.ok(r.problems.some((x) => /launch 3 \(ba\): the launch did not finish/.test(x)));
  assert.match(reportText(r), /\| 3 \| ba \(core, babylon\) \| 1200 \|/);
});

test("a core World that fell back to Babylon labels the row", () => {
  const l = launch("ab", { index: 1, cannotDraw: [] });
  l.console = [{ type: "warning", text: "[myco] Graphics.renderCore.frame is on, and this browser has no WebGPU: this World draws with Babylon.js, as it does with the switch off." }];
  const r = buildReport(meta(), [l]);
  assert.match(r.label, /did not draw the core frame/);
});
