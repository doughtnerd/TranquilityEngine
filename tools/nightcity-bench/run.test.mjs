// Tests for tools/nightcity-bench/run.mjs's stations, its `--shadows` and `--lights` flags (ADR 0782 §10, 0783 §11), the
// partition and crowd stations' flags and the server's range reads (ADR 0786 §1.10, §4.10).
// Run: node --test tools/nightcity-bench/run.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { benchQuery, byteRange, defaultBaseline, formatReport, parseArgs, serve } from "./run.mjs";

test("--station shadows and lights open a real browser and pass their side flag to the page", () => {
  const shadows = parseArgs(["--station", "shadows", "--shadows", "vsm", "--pairs", "2"]);
  assert.equal(shadows.how, "open");
  assert.deepEqual(shadows.page, { bench: "path", size: "1920x1080", station: "shadows", shadows: "vsm", pairs: "2" });
  assert.match(benchQuery(shadows.page), /station=shadows/);
  assert.match(benchQuery(shadows.page), /shadows=vsm/);
  assert.equal(parseArgs(["--station", "lights", "--serve"]).how, "serve");
});

test("the flags are checked: a station's own side flag only, ab only on a station", () => {
  assert.throws(() => parseArgs(["--station", "fog"]), /--station is clusters, shadows, lights, gi, partition, crowds, core or seam/);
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

test("--station partition generates a 6 × 6 world by default and passes its laps to the page", () => {
  const o = parseArgs(["--station", "partition", "--laps", "3"]);
  assert.equal(o.how, "open");
  assert.equal(o.world, 6);
  assert.match(benchQuery(o.page), /station=partition&.*laps=3/);
  assert.equal(parseArgs(["--station", "partition", "--world", "2", "--serve"]).world, 2);
  assert.throws(() => parseArgs(["--world", "6"]), /--world belongs to --station partition/);
  assert.throws(() => parseArgs(["--station", "gi", "--laps", "2"]), /--laps belongs to --station partition/);
  assert.throws(() => parseArgs(["--station", "partition", "--world", "0"]), /--world is a whole number/);
  assert.throws(() => parseArgs(["--station", "partition", "--pairs", "2"]), /aren't the partition station's/);
  const gpu = { software: false, adapter: { description: "Radeon 8060S", vendor: "", architecture: "", webgl: "" } };
  assert.equal(basename(defaultBaseline("nightcity", { bench: "partition", ...gpu })), "baseline-partition-radeon-8060s.json");
});

test("--station crowds runs the crowd station on the city in a real browser, with a baseline of its own", () => {
  const o = parseArgs(["--station", "crowds", "--still", "240"]);
  assert.equal(o.how, "open");
  assert.equal(o.world, undefined); // the sample's city, not the bench world
  assert.match(benchQuery(o.page), /station=crowds&.*still=240/);
  assert.throws(() => parseArgs(["--station", "crowds", "--world", "2"]), /--world belongs to --station partition/);
  assert.throws(() => parseArgs(["--station", "crowds", "--laps", "2"]), /--laps belongs to --station partition/);
  assert.throws(() => parseArgs(["--station", "crowds", "--pairs", "2"]), /aren't the crowd station's/);
  const gpu = { software: false, adapter: { description: "Radeon 8060S", vendor: "", architecture: "", webgl: "" } };
  assert.equal(basename(defaultBaseline("nightcity", { bench: "crowds", ...gpu })), "baseline-crowds-radeon-8060s.json");
});

test("byteRange reads a Range header as the archive's range reads send it", () => {
  assert.equal(byteRange(undefined, 100), null);
  assert.deepEqual(byteRange("bytes=10-19", 100), [10, 19]);
  assert.deepEqual(byteRange("bytes=90-", 100), [90, 99]);
  assert.deepEqual(byteRange("bytes=-5", 100), [95, 99]);
  assert.deepEqual(byteRange("bytes=95-200", 100), [95, 99]);
  assert.equal(byteRange("bytes=100-", 100), "unsatisfiable");
  assert.equal(byteRange("bytes=0-1,5-6", 100), null); // several ranges: the whole file
});

test("the bench server serves a world's cell archive by range (a partitioned world's cells, ADR 0786 §1.3)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nightcity-serve-"));
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
  writeFileSync(join(dir, "cells.mycocells"), bytes);
  const server = await serve(dir, 0);
  try {
    const part = await fetch(`${server.url}cells.mycocells`, { headers: { Range: "bytes=16-31" } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), "bytes 16-31/256");
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(16, 32));
    const whole = await fetch(`${server.url}cells.mycocells`);
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get("accept-ranges"), "bytes");
    assert.equal((await whole.arrayBuffer()).byteLength, 256);
    assert.equal((await fetch(`${server.url}cells.mycocells`, { headers: { Range: "bytes=300-" } })).status, 416);
    assert.equal((await fetch(`${server.url}missing.bin`)).status, 404);
  } finally {
    await server.close();
  }
});

test("--station core and seam are the proof stage's: a fixed --shadows, --arms and --block, in a real browser, with no baseline", () => {
  const o = parseArgs(["--station", "core", "--arms", "aa", "--block", "20", "--shadows", "cascades", "--pairs", "4"]);
  assert.equal(o.how, "open");
  assert.match(benchQuery(o.page), /station=core&.*shadows=cascades&.*block=20&arms=aa/);
  assert.throws(() => parseArgs(["--station", "core", "--shadows", "ab"]), /fixed setting for both sides/);
  assert.throws(() => parseArgs(["--station", "seam", "--shadows", "ab"]), /fixed setting for both sides/);
  assert.throws(() => parseArgs(["--station", "core", "--lights", "sampled"]), /--station core compares core: drop --lights/);
  assert.throws(() => parseArgs(["--station", "clusters", "--arms", "aa"]), /belongs to --station core/);
  assert.throws(() => parseArgs(["--station", "shadows", "--block", "20"]), /belongs to --station core/);
  assert.equal(parseArgs(["--station", "seam"]).how, "open");
  // The side flag of --station shadows is unchanged.
  assert.equal(parseArgs(["--station", "shadows", "--shadows", "ab"]).page.shadows, "ab");
});

test("the core station runs another sample (stage (b)'s tech demo rows); the other stations are the night city's", () => {
  const o = parseArgs(["--station", "core", "--sample", "techdemo", "--tier", "Ultra"]);
  assert.equal(o.sample, "techdemo");
  assert.match(benchQuery(o.page), /station=core/);
  for (const station of ["seam", "shadows", "clusters"]) assert.throws(() => parseArgs(["--station", station, "--sample", "techdemo"]), new RegExp(`--station ${station} is the night-city sample's`));
});

test("formatReport says what the proof stage's stations reported, and where their numbers are", () => {
  assert.match(formatReport({ bench: "seam", implemented: false, reason: "not yet" }), /seam station: not implemented \(not yet\)/);
  const line = formatReport({ bench: "core", arms: "aa", tier: "High", shadows: "cascades", pairs: 4, framesPerPair: 900, crossOriginIsolated: true, slots: { ts: { frames: 1500 }, core: { frames: 1500 } } });
  assert.match(line, /core station \(aa\), tier High, shadows=cascades: sampled frames ts 1500, core 1500, 4 pair\(s\) of 900 frames, cross-origin isolated true/);
});

test("the bench server sends the headers it is given with every file (the proof's cross-origin isolation)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nightcity-serve-"));
  writeFileSync(join(dir, "index.html"), "<p>x</p>");
  const isolated = await serve(dir, 0, null, null, { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" });
  try {
    const res = await fetch(`${isolated.url}index.html`);
    assert.equal(res.headers.get("cross-origin-opener-policy"), "same-origin");
    assert.equal(res.headers.get("cross-origin-embedder-policy"), "require-corp");
  } finally {
    await isolated.close();
  }
  const plain = await serve(dir, 0);
  try {
    assert.equal((await fetch(`${plain.url}index.html`)).headers.get("cross-origin-opener-policy"), null);
  } finally {
    await plain.close();
  }
});
