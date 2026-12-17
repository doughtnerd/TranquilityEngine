// Tests for tools/nightcity-bench/run.mjs's stations and its `--shadows` and `--lights` flags (ADR 0782 §10, 0783 §11).
// Run: node --test tools/nightcity-bench/run.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { basename } from "node:path";
import { benchQuery, defaultBaseline, parseArgs } from "./run.mjs";

test("--station shadows and lights open a real browser and pass their side flag to the page", () => {
  const shadows = parseArgs(["--station", "shadows", "--shadows", "vsm", "--pairs", "2"]);
  assert.equal(shadows.how, "open");
  assert.deepEqual(shadows.page, { bench: "path", size: "1920x1080", station: "shadows", shadows: "vsm", pairs: "2" });
  assert.match(benchQuery(shadows.page), /station=shadows/);
  assert.match(benchQuery(shadows.page), /shadows=vsm/);
  assert.equal(parseArgs(["--station", "lights", "--serve"]).how, "serve");
});

test("the flags are checked: a station's own side flag only, ab only on a station", () => {
  assert.throws(() => parseArgs(["--station", "fog"]), /--station is clusters, shadows, lights or gi/);
  assert.throws(() => parseArgs(["--shadows", "maybe"]), /--shadows is vsm or cascades/);
  assert.throws(() => parseArgs(["--lights", "ab"]), /belong to --station shadows, lights and gi/);
  assert.throws(() => parseArgs(["--station", "shadows", "--lights", "sampled"]), /drop --lights/);
  assert.throws(() => parseArgs(["--station", "lights", "--clusters", "on"]), /--clusters belongs to --station clusters/);
  assert.throws(() => parseArgs(["--gi", "ultra"]), /--gi is off, low, medium or high/);
  assert.throws(() => parseArgs(["--gi", "ab"]), /belong to --station shadows, lights and gi/);
  assert.throws(() => parseArgs(["--station", "gi", "--lights", "sampled"]), /--station gi compares gi: drop --lights/);
  assert.throws(() => parseArgs(["--station", "lights", "--gi", "medium"]), /drop --gi/);
  assert.throws(() => parseArgs(["--reflections", "low"]), /--reflections is off, medium or high/);
  assert.throws(() => parseArgs(["--station", "shadows", "--reflections", "high"]), /--reflections belongs to/);
  const gi = parseArgs(["--station", "gi", "--gi", "ab", "--reflections", "medium"]);
  assert.equal(gi.how, "open");
  assert.match(benchQuery(gi.page), /station=gi&.*gi=ab&reflections=medium/);
  // On the path, a run's setting: the container's spec as before, with the flag passed through.
  assert.deepEqual(parseArgs(["--lights", "clustered"]).page, { bench: "poses", size: "640x360", modes: "nativeAA,performance", dynamic: "0", lights: "clustered" });
});

test("each station and each path setting keeps a baseline of its own", () => {
  const gpu = { software: false, adapter: { description: "Radeon 8060S", vendor: "", architecture: "", webgl: "" } };
  assert.equal(basename(defaultBaseline("nightcity", { bench: "path", ...gpu })), "baseline-radeon-8060s.json");
  assert.equal(basename(defaultBaseline("nightcity", { bench: "clusters", ...gpu })), "baseline-clusters-radeon-8060s.json");
  assert.equal(basename(defaultBaseline("nightcity", { bench: "shadows", ...gpu })), "baseline-shadows-radeon-8060s.json");
  assert.equal(basename(defaultBaseline("nightcity", { bench: "path", shadows: "cascades", lights: "sampled", ...gpu })), "baseline-cascades-sampled-radeon-8060s.json");
  assert.equal(basename(defaultBaseline("nightcity", { bench: "gi", ...gpu })), "baseline-gi-radeon-8060s.json");
  assert.equal(basename(defaultBaseline("nightcity", { bench: "path", gi: "medium", reflections: "off", ...gpu })), "baseline-gi-medium-reflections-off-radeon-8060s.json");
});
