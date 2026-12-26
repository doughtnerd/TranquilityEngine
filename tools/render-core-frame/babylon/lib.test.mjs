import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BYTE_TOLERANCE,
  FLOAT_TOLERANCE,
  captureFolder,
  captureProblems,
  compareCapture,
  compareTargets,
  controlPairs,
  decodeTargetFile,
  decodeTexels,
  encodeTargetFile,
  formatKnown,
  halfToFloat,
  noiseFloor,
  paddedBytesPerRow,
  parseArgs,
  reportText,
  targetFileName,
  texelBytes,
} from "./lib.mjs";

const f32 = (width, height, channels, values) => ({ width, height, channels, sample: "f32", data: Float32Array.from(values) });
const u8 = (width, height, channels, values) => ({ width, height, channels, sample: "u8", data: Uint8Array.from(values) });

test("a target's file is named by camera and the core's target name", () => {
  assert.equal(targetFileName(0, "gbuffer.view_depth"), "cam0.gbuffer.view_depth.mtgt");
  assert.equal(targetFileName(2, "canvas"), "cam2.canvas.mtgt");
  assert.throws(() => targetFileName(0, "ViewDepth"), /not one of the targets/);
  assert.throws(() => targetFileName(-1, "depth"), /whole number/);
  assert.equal(captureFolder(1, 0), "load-1/capture-0");
});

test("formats: texel sizes and 256-byte rows", () => {
  assert.equal(texelBytes("rgba16float"), 8);
  assert.equal(texelBytes("depth32float"), 4);
  assert.equal(paddedBytesPerRow("r32float", 1), 256);
  assert.equal(paddedBytesPerRow("rgba16float", 33), 512); // 264 bytes rounded up
  assert.equal(formatKnown("rg11b10ufloat"), false);
  assert.throws(() => texelBytes("depth24plus"), /can't decode the format "depth24plus"/);
});

test("half floats decode as IEEE 754 says", () => {
  assert.equal(halfToFloat(0x3c00), 1);
  assert.equal(halfToFloat(0xc000), -2);
  assert.equal(halfToFloat(0x3555), 0.333251953125);
  assert.equal(halfToFloat(0x7bff), 65504);
  assert.equal(halfToFloat(0x0001), 2 ** -24); // the smallest subnormal
  assert.equal(halfToFloat(0x7c00), Infinity);
  assert.ok(Number.isNaN(halfToFloat(0x7e00)));
  assert.ok(Object.is(halfToFloat(0x8000), -0));
});

test("a read-back target's rows are unpadded and its texels decoded by format", () => {
  // 2x2 rg16float, rows 256 bytes apart: (1, -2) (0.5, 0) / (65504, 1) (0, 0)
  const bytes = new Uint8Array(256 + 8);
  const dv = new DataView(bytes.buffer);
  [0x3c00, 0xc000, 0x3800, 0x0000].forEach((h, i) => dv.setUint16(i * 2, h, true));
  [0x7bff, 0x3c00, 0, 0].forEach((h, i) => dv.setUint16(256 + i * 2, h, true));
  const img = decodeTexels("rg16float", bytes, 2, 2, 256);
  assert.deepEqual({ ...img, data: [...img.data] }, { width: 2, height: 2, channels: 2, sample: "f32", data: [1, -2, 0.5, 0, 65504, 1, 0, 0] });

  const depth = new Uint8Array(256 * 2);
  const dd = new DataView(depth.buffer);
  dd.setFloat32(0, 0.25, true);
  dd.setFloat32(256, 1, true);
  assert.deepEqual([...decodeTexels("depth32float", depth, 1, 2).data], [0.25, 1]);

  // bgra8unorm comes out in RGBA order
  const bgra = new Uint8Array(256);
  bgra.set([10, 20, 30, 255]);
  assert.deepEqual([...decodeTexels("bgra8unorm", bgra, 1, 1).data], [30, 20, 10, 255]);
  const rgba = new Uint8Array(256);
  rgba.set([10, 20, 30, 40]);
  assert.deepEqual([...decodeTexels("rgba8unorm", rgba, 1, 1).data], [10, 20, 30, 40]);

  assert.throws(() => decodeTexels("rgba16float", new Uint8Array(100), 2, 2, 256), /can't hold 2 x 2/);
  assert.throws(() => decodeTexels("rgba16float", new Uint8Array(1024), 40, 1, 256), /can't hold 40 texels/);
});

test("a target file round-trips, its samples 4-byte aligned after the header", () => {
  const image = f32(3, 1, 2, [0, 1, -2.5, 1e-7, NaN, Infinity]);
  const file = encodeTargetFile(image, { target: "gbuffer.velocity", camera: 0, gpuFormat: "rg16float", width: 99 });
  assert.equal(file.toString("latin1", 0, 4), "MTGT");
  assert.equal((8 + file.readUInt32LE(4)) % 4, 0);
  const back = decodeTargetFile(file);
  assert.equal(back.header.target, "gbuffer.velocity");
  assert.equal(back.header.width, 3, "the image's facts win over the header passed");
  assert.equal(back.header.byteLength, 24);
  assert.deepEqual([...back.image.data].slice(0, 4), [0, 1, -2.5, Math.fround(1e-7)]);
  assert.ok(Number.isNaN(back.image.data[4]));
  assert.equal(back.image.data[5], Infinity);

  const bytes = u8(1, 1, 4, [1, 2, 3, 4]);
  const b = decodeTargetFile(encodeTargetFile(bytes, { target: "canvas" }));
  assert.equal(b.image.sample, "u8");
  assert.deepEqual([...b.image.data], [1, 2, 3, 4]);
});

test("a file that isn't a target file, or is cut short, is refused", () => {
  assert.throws(() => decodeTargetFile(Buffer.from("PNG.....")), /not a target file/);
  const file = encodeTargetFile(u8(1, 1, 4, [1, 2, 3, 4]));
  assert.throws(() => decodeTargetFile(file.subarray(0, file.length - 1)), /says 4 bytes of samples/);
  const wrong = Buffer.from(file);
  wrong.write('{"format":"other"', 8, "utf8");
  assert.throws(() => decodeTargetFile(wrong));
  assert.throws(() => encodeTargetFile(u8(2, 1, 4, [1, 2, 3, 4])), /don't fill/);
});

test("the comparison: largest and mean difference, the share over the tolerance, non-finite mismatches", () => {
  const a = f32(2, 2, 1, [0, 1, 2, Infinity]);
  const b = f32(2, 2, 1, [0, 1 + 5e-6, 2.5, Infinity]);
  const c = compareTargets(a, b);
  assert.equal(c.tolerance, FLOAT_TOLERANCE);
  assert.equal(c.maxAbs, 0.5);
  assert.equal(c.over, 1, "5e-6 is within 1e-5; 0.5 is not; equal infinities are equal");
  assert.equal(c.share, 0.25);
  assert.equal(c.nanMismatch, 0);
  assert.deepEqual(c.largestAt, { x: 0, y: 1, channel: 0, a: 2, b: 2.5 });
  assert.ok(Math.abs(c.meanAbs - (5e-6 + 0.5) / 3) < 1e-6);
  assert.equal(c.maxRel, 0.2);

  const n = compareTargets(f32(1, 2, 2, [NaN, 0, 1, 1]), f32(1, 2, 2, [0, 0, 1, NaN]));
  assert.equal(n.nanMismatch, 2);
  assert.equal(n.over, 2);
  assert.equal(compareTargets(f32(1, 1, 1, [NaN]), f32(1, 1, 1, [NaN])).over, 0);

  const bytes = compareTargets(u8(2, 1, 4, [10, 10, 10, 255, 0, 0, 0, 255]), u8(2, 1, 4, [11, 10, 10, 255, 0, 2, 0, 255]));
  assert.equal(bytes.tolerance, BYTE_TOLERANCE);
  assert.equal(bytes.over, 1, "one level is within; two are not");
  assert.equal(compareTargets(a, a).maxAbs, 0);
  assert.throws(() => compareTargets(a, f32(1, 4, 1, [0, 0, 0, 0])), /can't be compared/);
});

test("depth is also judged by one depth step, the finish and the canvas by the picture rule", () => {
  const step = 2 ** -24;
  const d = compareCapture("depth", "depth32float", f32(2, 1, 1, [0.5, 0.75]), f32(2, 1, 1, [0.5 + step / 2, 0.75 + 3 * step]));
  assert.equal(d.depth.different, 1);
  assert.ok(Math.abs(d.depth.steps - 3) < 1e-6);
  assert.equal(d.picture, null);
  const p = compareCapture("canvas", "bgra8unorm", u8(1, 2, 4, [0, 0, 0, 255, 100, 100, 100, 255]), u8(1, 2, 4, [0, 0, 0, 255, 110, 100, 100, 255]));
  assert.equal(p.picture.share, 0.5);
  assert.ok(Math.abs(p.picture.mae - 10 / 6) < 1e-9);
  assert.equal(compareCapture("gbuffer.albedo", "rgba8unorm", u8(1, 1, 4, [1, 1, 1, 1]), u8(1, 1, 4, [1, 1, 1, 1])).picture, null);
});

test("the control pairs every capture with the first, and says which share its load", () => {
  const caps = [{ load: 0, capture: 0 }, { load: 0, capture: 1 }, { load: 1, capture: 0 }];
  assert.deepEqual(controlPairs(caps), [
    { a: caps[0], b: caps[1], sameLoad: true },
    { a: caps[0], b: caps[2], sameLoad: false },
  ]);
  assert.deepEqual(controlPairs(caps.slice(0, 1)), []);
});

test("the noise floor is each number's largest over the pairs, within a load and across loads apart", () => {
  const cmp = (maxAbs, share) => ({ samples: { maxAbs, meanAbs: maxAbs / 2, maxRel: 0, share, nanMismatch: 0, tolerance: 1e-5 }, depth: null, picture: null });
  const floor = noiseFloor([
    { camera: 0, target: "gbuffer.normal", gpuFormat: "rgba16float", sameLoad: true, comparison: cmp(0.1, 0.2) },
    { camera: 0, target: "gbuffer.normal", gpuFormat: "rgba16float", sameLoad: false, comparison: cmp(0.3, 0.1) },
    { camera: 0, target: "gbuffer.normal", gpuFormat: "rgba16float", sameLoad: false, comparison: cmp(0.2, 0.4) },
    { camera: 0, target: "depth", gpuFormat: "depth32float", sameLoad: true, comparison: { ...cmp(0, 0), depth: { different: 0, steps: 0.5 } } },
  ]);
  assert.deepEqual(floor.map((f) => f.target), ["depth", "gbuffer.normal"], "in the core's target order");
  const normal = floor[1];
  assert.equal(normal.withinLoad.pairs, 1);
  assert.equal(normal.acrossLoads.pairs, 2);
  assert.equal(normal.acrossLoads.maxAbs, 0.3);
  assert.equal(normal.acrossLoads.share, 0.4);
  assert.deepEqual(floor[0].withinLoad.depth, { different: 0, steps: 0.5 });
  assert.equal(floor[0].acrossLoads, null);
});

test("what a run is missing or disagrees on", () => {
  const t = (target, width, identifiedBy = "label") => ({ camera: 0, target, gpuFormat: "rgba16float", width, height: 2, identifiedBy });
  const caps = [
    { load: 0, capture: 0, targets: [t("gbuffer.normal", 4), t("scene_colour", 4)], notes: [] },
    { load: 1, capture: 0, targets: [t("gbuffer.normal", 3, "position")], notes: ["two candidates"] },
  ];
  const p = captureProblems(caps, ["cam0.gbuffer.normal", "cam0.gbuffer.albedo"]);
  assert.ok(p.some((x) => /cam0.gbuffer.normal is 4x2 rgba16float in one capture and 3x2 rgba16float in load-1\/capture-0/.test(x)));
  assert.ok(p.some((x) => /identified by its place/.test(x)));
  assert.ok(p.includes("load-1/capture-0: two candidates"));
  assert.ok(p.includes("cam0.gbuffer.albedo was in no capture"));
  assert.equal(captureProblems([caps[0]], ["cam0.gbuffer.normal"]).length, 0);
});

test("the command line", () => {
  const o = parseArgs(["--build", "x", "--tier", "High", "--gi", "on", "--post", "off", "--loads", "3", "--captures", "1", "--headless", "--no-pngs"], "/r");
  assert.equal(o.build, "x");
  assert.equal(o.tier, "High");
  assert.equal(o.gi, true);
  assert.equal(o.post, "off");
  assert.equal(o.loads, 3);
  assert.equal(o.captures, 1);
  assert.equal(o.pngs, false);
  assert.equal(o.out, "/r/test-results/render-core-frame/babylon");
  const d = parseArgs(["--build", "x"]);
  assert.deepEqual([d.tier, d.gi, d.post, d.loads, d.captures, d.browser], ["Ultra", false, "targets", 2, 2, "msedge"]);
  assert.throws(() => parseArgs([]), /--build DIR is required/);
  assert.throws(() => parseArgs(["--build", "x", "--post", "all"]), /--post wants/);
  assert.throws(() => parseArgs(["--build", "x", "--loads", "1", "--captures", "1"]), /two captures at least/);
  assert.throws(() => parseArgs(["--build", "x", "--browser", "firefox"]), /--browser wants/);
  assert.throws(() => parseArgs(["--build", "x", "--gi", "maybe"]), /--gi wants/);
  assert.throws(() => parseArgs(["--build", "x", "--hold", "-1"]), /whole number/);
  assert.throws(() => parseArgs(["--build", "x", "--frobnicate"]), /unknown option/);
});

test("the report names each target, how it was found, the noise floor and the problems", () => {
  const run = {
    when: "now",
    sample: "playground3d",
    build: "b",
    browser: "msedge",
    browserVersion: "131",
    headless: false,
    size: "1280x720",
    tier: "Ultra",
    quality: "Ultra",
    gi: false,
    post: "targets",
    switches: { cascades: false },
    loads: 2,
    perLoad: 2,
    warm: 30,
    hold: 240,
    between: 60,
    captures: [{ load: 0, capture: 0, targets: [{ camera: 0, target: "depth", width: 4, height: 2, gpuFormat: "depth32float", pass: "[1|2] - geometry0 - RenderPass", textureLabel: "geometryDepth0", identifiedBy: "pass depth attachment" }], passes: ["geometry0", "render0", "main"] }],
    floor: [{ camera: 0, target: "depth", gpuFormat: "depth32float", withinLoad: { pairs: 1, maxAbs: 0, meanAbs: 0, maxRel: 0, share: 0, nanMismatch: 0, tolerance: 1e-5, depth: { different: 0, steps: 0 }, picture: null }, acrossLoads: null }],
    problems: [],
  };
  const text = reportText(run);
  assert.match(text, /cam0\.depth: 4x2 depth32float, from pass "\[1\|2\] - geometry0 - RenderPass"/);
  assert.match(text, /within a load: max 0, mean 0, rel 0, 0 % over 1\.00e-5; depth: 0 texels over one step/);
  assert.match(text, /across loads: {2}none/);
  assert.match(text, /geometry0 \| render0 \| main/);
  assert.match(text, /^DONE: every expected target/m);
  assert.match(reportText({ ...run, problems: ["cam0.gbuffer.albedo was in no capture"] }), /PROBLEM: cam0.gbuffer.albedo was in no capture\nDONE WITH 1 PROBLEM/);
});
