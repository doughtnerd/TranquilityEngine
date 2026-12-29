import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { DEFAULT_CLOCK_START, MIN_LOADS_C, parseArgs, usage } from "./args.mjs";

const base = ["--build", "out/nc", "--project", "samples/nightcity"];

test("the defaults: High at 1920x1080 in Edge, four A/B launches and two A/A, the output named after the row", () => {
  const o = parseArgs(base, "/repo");
  assert.equal(o.tier, "High");
  assert.equal(o.size, "1920x1080");
  assert.equal(o.browser, "msedge");
  assert.equal(o.method, "two-worlds");
  assert.deepEqual(o.order, ["aa", "ab", "ba", "ba", "ab", "aa"]);
  assert.equal(o.sample, "nightcity");
  assert.equal(o.out, join("/repo", "test-results", "render-core-timing", "nightcity-High"));
  assert.equal(o.plan.block, 60);
  assert.equal(o.isolation, true);
  assert.equal(o.idleCheck, true);
});

test("the plan's flags", () => {
  const o = parseArgs([...base, "--frames", "480", "--passes", "2", "--block", "40", "--settle", "10", "--cold", "0", "--warmup", "60", "--clock", "held", "--worker", "--no-isolation", "--rest", "0"]);
  assert.deepEqual([o.plan.frames, o.plan.passes, o.plan.block, o.plan.settle, o.plan.cold, o.plan.warmup], [480, 2, 40, 10, 0, 60]);
  assert.equal(o.clock, "held");
  assert.equal(o.worker, true);
  assert.equal(o.isolation, false);
  assert.equal(o.rest, 0);
});

test("a bad command line is refused", () => {
  assert.throws(() => parseArgs(["--project", "p"]), /--build DIR is required/);
  assert.throws(() => parseArgs(["--build", "b"]), /--project DIR is required/);
  assert.throws(() => parseArgs([...base, "--loads", "3"]), /--loads is even/);
  assert.throws(() => parseArgs([...base, "--frames", "100"]), /paired units/);
  assert.throws(() => parseArgs([...base, "--settle", "60"]), /--settle must be smaller/);
  assert.throws(() => parseArgs([...base, "--size", "big"]), /--size is WxH/);
  assert.throws(() => parseArgs([...base, "--clock", "real"]), /--clock is path or held/);
  assert.throws(() => parseArgs([...base, "--method", "other"]), /--method is two-worlds or loads/);
  assert.throws(() => parseArgs([...base, "--bogus"]), /unknown option/);
  assert.throws(() => parseArgs([...base, "--tier"]), /needs a value/);
});

test("the core frame in both slots is refused with the reason", () => {
  assert.throws(() => parseArgs([...base, "--order", "aa,cc"]), /one core a page/);
});

test("launches by hand", () => {
  assert.deepEqual(parseArgs([...base, "--order", "aa,ab,ba,aa"]).order, ["aa", "ab", "ba", "aa"]);
  assert.throws(() => parseArgs([...base, "--order", "ab", "--loads", "2"]), /leave out --loads/);
  assert.throws(() => parseArgs([...base, "--order", "babylon"]), /names ab, ba, aa/);
});

test("option C: at least ten loads an arm, alternating, no A/A launch of its own", () => {
  const o = parseArgs([...base, "--method", "loads"], "/repo");
  assert.equal(o.order.length, 2 * MIN_LOADS_C);
  assert.deepEqual(o.order.slice(0, 4), ["babylon", "core", "core", "babylon"]);
  assert.match(o.out, /nightcity-High-loads$/);
  assert.throws(() => parseArgs([...base, "--method", "loads", "--loads", "5"]), /at least 10 loads an arm/);
  assert.throws(() => parseArgs([...base, "--method", "loads", "--control", "1"]), /split-half/);
});

test("--profile: one page load an arm, four path frames' draws, its own folder; without it, none of it", () => {
  const o = parseArgs([...base, "--profile"], "/repo");
  assert.deepEqual(o.order, ["core", "babylon"]);
  assert.deepEqual(o.profile, { drawFrames: [120, 360, 600, 840], clockStart: DEFAULT_CLOCK_START });
  assert.equal(o.out, join("/repo", "test-results", "render-core-profile", "nightcity-High"));
  assert.equal(parseArgs([...base, "--profile", "--out", "x", "--sample", "town"]).out, "x");
  assert.equal(parseArgs(base).profile, null);
});

test("--draw-frames and --clock-start, in and out of a profile", () => {
  const o = parseArgs([...base, "--profile", "--draw-frames", "300, 7,300", "--clock-start", "0", "--clock", "held"]);
  assert.deepEqual(o.profile, { drawFrames: [7, 300], clockStart: 0 });
  assert.equal(o.clock, "held");
  assert.deepEqual(parseArgs([...base, "--profile", "--frames", "480"]).profile.drawFrames, [60, 180, 300, 420]);
  assert.throws(() => parseArgs([...base, "--profile", "--draw-frames", "960"]), /0 to 959, not 960/);
  assert.throws(() => parseArgs([...base, "--profile", "--draw-frames", "1,,2"]), /--draw-frames is a whole number/);
  assert.throws(() => parseArgs([...base, "--profile", "--clock-start", "60"]), /takes 3600 warm-up frames.*--max-warm is 3000/);
  assert.equal(parseArgs([...base, "--profile", "--clock-start", "60", "--max-warm", "4000"]).profile.clockStart, 60);
  assert.throws(() => parseArgs([...base, "--draw-frames", "5"]), /are --profile's/);
  assert.throws(() => parseArgs([...base, "--clock-start", "5"]), /are --profile's/);
});

test("--profile sets its own launches, on the page", () => {
  for (const more of [["--method", "loads"], ["--loads", "4"], ["--control", "0"], ["--order", "ab"], ["--worker"]]) assert.throws(() => parseArgs([...base, "--profile", ...more]), new RegExp(`leave out ${more[0]}`));
  assert.throws(() => parseArgs(["--report", "runs/a", "--profile"]), /runs no browser: leave out --profile/);
});

test("--report runs no browser and writes beside the run by default", () => {
  const o = parseArgs(["--report", "runs/a"]);
  assert.equal(o.out, "runs/a");
  assert.throws(() => parseArgs(["--report", "runs/a", "--build", "b"]), /runs no browser/);
});

test("help", () => {
  assert.equal(parseArgs(["--help"]).help, true);
  assert.match(usage(), /--build DIR --project DIR/);
});
