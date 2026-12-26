// Babylon's arm of the reference harness (task C10): its pure parts. The names a target is filed under, a read-back
// target's bytes decoded by format, the file format the core's arm (task F6) reads, the comparison's statistics, the
// control (Babylon against Babylon) and the report's text. run.mjs does the browser and the files; page.mjs is the code
// the page runs. Nothing here touches either. Run the tests: node --test tools/render-core-frame/babylon/
import { depthCompare, depthStep } from "../../render-core-proof/depthCompare.mjs";
import { PICTURE_LEVELS, compareImages } from "../../render-core-proof/picture.mjs";
import { round } from "../../render-core-proof/stats.mjs";

// --- Names ------------------------------------------------------------------------------------------------------------

/**
 * The targets, by the core frame's names (`render-core/src/graph/names.rs`, `core-frame.md` §3's table), so a file of
 * Babylon's and one of the core's that hold the same target share a name. `lit_opaque` and `canvas` are Babylon's alone:
 * the render pass's colour before anything after it (the core's colour pass's counterpart in f1, with no SSR, SSGI or
 * post), and the whole canvas after the frame.
 */
export const TARGETS = Object.freeze([
  "depth",
  "gbuffer.view_depth",
  "gbuffer.normal",
  "gbuffer.velocity",
  "gbuffer.blur_velocity",
  "gbuffer.reflectivity",
  "gbuffer.albedo",
  "lit_opaque",
  "scene_colour",
  "finish",
  "canvas",
]);

/**
 * Babylon's geometry textures by the name its frame graph labels them with (`MaterialHelperGeometryRendering
 * .GeometryTextureDescriptions[].name`, read by `FrameGraphGeometryRendererTask._getTargetHandles` in
 * `@babylonjs/core/FrameGraph/Tasks/Rendering/geometryRendererTask.js`), and the core's name for each. The engine's
 * geometry pass asks for them in this order (`src/engine/render/babylon/geometryPasses.ts:219-238`).
 */
export const BABYLON_GEOMETRY_NAMES = Object.freeze({
  ViewDepth: "gbuffer.view_depth",
  ViewNormal: "gbuffer.normal",
  LinearVelocity: "gbuffer.velocity",
  Velocity: "gbuffer.blur_velocity",
  Reflectivity: "gbuffer.reflectivity",
  Albedo: "gbuffer.albedo",
});

/** The file a camera's target is written to: `cam0.gbuffer.view_depth.mtgt`. */
export function targetFileName(camera, target) {
  if (!Number.isInteger(camera) || camera < 0) throw new Error(`a camera index is a whole number of 0 or more, not ${camera}`);
  if (!TARGETS.includes(target)) throw new Error(`"${target}" is not one of the targets (${TARGETS.join(", ")})`);
  return `cam${camera}.${target}.mtgt`;
}

/** The folder a capture's files go to, under the run's folder: `load-0/capture-1`. */
export function captureFolder(load, capture) {
  return `load-${load}/capture-${capture}`;
}

// --- A target's bytes -------------------------------------------------------------------------------------------------

/**
 * What a WebGPU format's texel holds: its size in bytes, its channels, and the sample type it is decoded to (`f32` for
 * float and depth formats, `u8` for 8-bit unorm ones). `swizzle` names a format stored in another channel order.
 */
const FORMATS = Object.freeze({
  r32float: { bytes: 4, channels: 1, sample: "f32", read: "f32" },
  rg32float: { bytes: 8, channels: 2, sample: "f32", read: "f32" },
  rgba32float: { bytes: 16, channels: 4, sample: "f32", read: "f32" },
  depth32float: { bytes: 4, channels: 1, sample: "f32", read: "f32" },
  r16float: { bytes: 2, channels: 1, sample: "f32", read: "f16" },
  rg16float: { bytes: 4, channels: 2, sample: "f32", read: "f16" },
  rgba16float: { bytes: 8, channels: 4, sample: "f32", read: "f16" },
  r8unorm: { bytes: 1, channels: 1, sample: "u8", read: "u8" },
  rg8unorm: { bytes: 2, channels: 2, sample: "u8", read: "u8" },
  rgba8unorm: { bytes: 4, channels: 4, sample: "u8", read: "u8" },
  "rgba8unorm-srgb": { bytes: 4, channels: 4, sample: "u8", read: "u8" },
  bgra8unorm: { bytes: 4, channels: 4, sample: "u8", read: "u8", swizzle: "bgra" },
  "bgra8unorm-srgb": { bytes: 4, channels: 4, sample: "u8", read: "u8", swizzle: "bgra" },
});

/** Whether the harness can read a format back and decode it. */
export function formatKnown(format) {
  return Object.hasOwn(FORMATS, format);
}

/** A format's texel size in bytes; throws for a format the harness can't decode. */
export function texelBytes(format) {
  const f = FORMATS[format];
  if (!f) throw new Error(`the harness can't decode the format "${format}" (it knows ${Object.keys(FORMATS).join(", ")})`);
  return f.bytes;
}

/** WebGPU's rule for a copy to a buffer: each row's byte count rounded up to 256. */
export function paddedBytesPerRow(format, width) {
  return Math.ceil((texelBytes(format) * width) / 256) * 256;
}

/** An IEEE 754 half float (its 16 bits) as a number. */
export function halfToFloat(h) {
  const sign = h & 0x8000 ? -1 : 1;
  const exponent = (h >> 10) & 0x1f;
  const fraction = h & 0x3ff;
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
  if (exponent === 0x1f) return fraction ? NaN : sign * Infinity;
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

/**
 * A read-back texture's bytes (rows `bytesPerRow` apart, as the copy wrote them; top row first) decoded: `{ width,
 * height, channels, sample, data }` with `data` a Float32Array (float and depth formats; half floats widened) or a
 * Uint8Array (8-bit formats, in RGBA order whatever the format's own), rows packed. Throws on a size that doesn't fit.
 */
export function decodeTexels(format, bytes, width, height, bytesPerRow = paddedBytesPerRow(format, width)) {
  const f = FORMATS[format];
  if (!f) texelBytes(format); // throws with the list
  const row = f.bytes * width;
  if (bytesPerRow < row) throw new Error(`${bytesPerRow} bytes a row can't hold ${width} texels of ${format} (${row} bytes)`);
  if (bytes.byteLength < bytesPerRow * (height - 1) + row) throw new Error(`${bytes.byteLength} bytes can't hold ${width} x ${height} texels of ${format} at ${bytesPerRow} bytes a row`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const n = width * height * f.channels;
  const data = f.sample === "f32" ? new Float32Array(n) : new Uint8Array(n);
  let o = 0;
  for (let y = 0; y < height; y++) {
    const start = y * bytesPerRow;
    if (f.read === "f32") for (let i = 0; i < width * f.channels; i++) data[o++] = view.getFloat32(start + i * 4, true);
    else if (f.read === "f16") for (let i = 0; i < width * f.channels; i++) data[o++] = halfToFloat(view.getUint16(start + i * 2, true));
    else if (f.swizzle === "bgra") {
      for (let x = 0; x < width; x++) {
        const p = start + x * 4;
        data[o++] = bytes[p + 2];
        data[o++] = bytes[p + 1];
        data[o++] = bytes[p];
        data[o++] = bytes[p + 3];
      }
    } else for (let i = 0; i < row; i++) data[o++] = bytes[start + i];
  }
  return { width, height, channels: f.channels, sample: f.sample, data };
}

// --- The file format --------------------------------------------------------------------------------------------------

/** The four bytes a target file starts with. */
export const FILE_MAGIC = "MTGT";
/** The header's `format` and `version`: a reader refuses a file of another. */
export const FILE_FORMAT = "myco-target";
export const FILE_VERSION = 1;

/**
 * A target file's bytes: "MTGT", the header's length (u32, little-endian), the header (JSON, UTF-8, padded with spaces so
 * the samples start 4-byte aligned), then the samples, rows packed, top row first: little-endian f32 for float and depth
 * formats, u8 (RGBA order) for 8-bit ones. `header` is merged over the facts the image gives (`width`, `height`,
 * `channels`, `sample`, `byteLength`).
 */
export function encodeTargetFile(image, header = {}) {
  const samples = image.sample === "f32" ? new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength) : image.data;
  if (image.data.length !== image.width * image.height * image.channels) throw new Error(`${image.data.length} samples don't fill ${image.width} x ${image.height} x ${image.channels}`);
  const facts = { format: FILE_FORMAT, version: FILE_VERSION, ...header, width: image.width, height: image.height, channels: image.channels, sample: image.sample, byteLength: samples.byteLength };
  let json = JSON.stringify(facts);
  while ((8 + Buffer.byteLength(json)) % 4) json += " ";
  const head = Buffer.from(json, "utf8");
  const out = Buffer.alloc(8 + head.length + samples.byteLength);
  out.write(FILE_MAGIC, 0, "latin1");
  out.writeUInt32LE(head.length, 4);
  head.copy(out, 8);
  // Little-endian on every machine the harness runs on; written byte for byte so a reader on any machine gets the same file.
  Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).copy(out, 8 + head.length);
  return out;
}

/** A target file read back: `{ header, image }` (`image` as decodeTexels gives it). Throws on a file that isn't one. */
export function decodeTargetFile(bytes) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.length < 8 || buf.toString("latin1", 0, 4) !== FILE_MAGIC) throw new Error(`not a target file (it doesn't start with ${FILE_MAGIC})`);
  const length = buf.readUInt32LE(4);
  if (8 + length > buf.length) throw new Error(`the header says ${length} bytes; the file has ${buf.length - 8} after the first 8`);
  const header = JSON.parse(buf.toString("utf8", 8, 8 + length));
  if (header.format !== FILE_FORMAT || header.version !== FILE_VERSION) throw new Error(`a ${header.format} file of version ${header.version}; this reads ${FILE_FORMAT} version ${FILE_VERSION}`);
  const start = 8 + length;
  if (buf.length - start !== header.byteLength) throw new Error(`the header says ${header.byteLength} bytes of samples; the file has ${buf.length - start}`);
  const n = header.width * header.height * header.channels;
  const copy = new Uint8Array(header.byteLength);
  copy.set(buf.subarray(start));
  const data = header.sample === "f32" ? new Float32Array(copy.buffer, 0, n) : copy;
  if (data.length !== n) throw new Error(`${data.length} samples don't fill ${header.width} x ${header.height} x ${header.channels}`);
  return { header, image: { width: header.width, height: header.height, channels: header.channels, sample: header.sample, data } };
}

// --- The comparison ---------------------------------------------------------------------------------------------------

/** §10.2 (i)'s tolerance for a float target (architecture.md): two samples within it are equal. */
export const FLOAT_TOLERANCE = 1e-5;
/** §10.2 (i)'s tolerance for an 8-bit target: one level. */
export const BYTE_TOLERANCE = 1;

/**
 * Two images of one target compared sample by sample. `{ texels, channels, tolerance, maxAbs, meanAbs, maxRel, over,
 * share, nanMismatch, largestAt }`: the largest and mean absolute difference over every channel, the largest relative one
 * (to the larger magnitude, where it is above 1e-12), the texels with some channel further apart than `tolerance` and
 * their share, the texels where one image holds a NaN or an infinity the other doesn't (counted in `over`), and where
 * the largest difference is. Equal non-finite values (a clear to infinity) are equal. `tolerance` defaults to §10.2
 * (i)'s: FLOAT_TOLERANCE for f32 samples, BYTE_TOLERANCE for u8. Throws when the images can't be compared.
 */
export function compareTargets(a, b, tolerance) {
  if (a.width !== b.width || a.height !== b.height || a.channels !== b.channels || a.sample !== b.sample) {
    throw new Error(`a ${a.width}x${a.height}x${a.channels} ${a.sample} image and a ${b.width}x${b.height}x${b.channels} ${b.sample} one can't be compared`);
  }
  const tol = tolerance ?? (a.sample === "u8" ? BYTE_TOLERANCE : FLOAT_TOLERANCE);
  const c = a.channels, texels = a.width * a.height;
  let sum = 0, counted = 0, maxAbs = 0, maxRel = 0, over = 0, nanMismatch = 0, largestAt = null;
  for (let t = 0; t < texels; t++) {
    let worst = 0, mismatch = false;
    for (let k = 0; k < c; k++) {
      const x = a.data[t * c + k], y = b.data[t * c + k];
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        if (!Object.is(x, y) && !(Number.isNaN(x) && Number.isNaN(y))) mismatch = true;
        continue;
      }
      const d = Math.abs(x - y);
      sum += d;
      counted++;
      if (d > worst) worst = d;
      if (d > maxAbs) {
        maxAbs = d;
        largestAt = { x: t % a.width, y: Math.floor(t / a.width), channel: k, a: x, b: y };
      }
      const m = Math.max(Math.abs(x), Math.abs(y));
      if (m > 1e-12 && d / m > maxRel) maxRel = d / m;
    }
    if (mismatch) nanMismatch++;
    if (mismatch || worst > tol) over++;
  }
  return { texels, channels: c, tolerance: tol, maxAbs, meanAbs: counted ? sum / counted : 0, maxRel, over, share: texels ? over / texels : 0, nanMismatch, largestAt };
}

/**
 * One target's two captures compared as its kind asks: every target by `compareTargets`; `depth` (depth32float) also by
 * the proof's depth rule (`depthCompare.mjs`: within one depth step); the 8-bit colour targets (`finish`, `canvas`) also
 * by the picture rule (`picture.mjs`: mean levels and the share over PICTURE_LEVELS).
 */
export function compareCapture(target, gpuFormat, a, b) {
  const out = { target, gpuFormat, samples: compareTargets(a, b), depth: null, picture: null };
  if (gpuFormat === "depth32float") {
    const v = depthCompare({ format: "depth32float", width: a.width, height: a.height, a: a.data, b: b.data, places: 4 });
    out.depth = { step: depthStep("depth32float"), different: v.different, largest: v.largest, steps: v.largest / v.step };
  }
  if (a.sample === "u8" && a.channels >= 3 && (target === "finish" || target === "canvas")) {
    const p = compareImages(a, b);
    out.picture = { mae: p.mae, share: p.share, levels: PICTURE_LEVELS };
  }
  return out;
}

/**
 * The control's pairs: every capture after the first against the first (`captures`: `{ load, capture }` in the order
 * taken). Each pair says whether both came from one page load (the renderer against itself in one page: what a frame's
 * temporal state leaves) or from two (what a new load adds too: the floor a capture of the core, a load of its own, is
 * judged against).
 */
export function controlPairs(captures) {
  if (captures.length < 2) return [];
  const [first, ...rest] = captures;
  return rest.map((c) => ({ a: first, b: c, sameLoad: c.load === first.load }));
}

/**
 * The noise floor of each camera's target over the control's pairs: per target, the largest of each number over the pairs
 * (`results`: `{ camera, target, gpuFormat, sameLoad, comparison }` for each pair, `comparison` from compareCapture), and
 * how many pairs it was taken over, split by within a load and across loads.
 */
export function noiseFloor(results) {
  const by = new Map();
  for (const r of results) {
    const key = `cam${r.camera}.${r.target}`;
    if (!by.has(key)) by.set(key, { camera: r.camera, target: r.target, gpuFormat: r.gpuFormat, within: [], across: [] });
    by.get(key)[r.sameLoad ? "within" : "across"].push(r.comparison);
  }
  const largest = (list) => {
    if (!list.length) return null;
    const top = (f) => Math.max(...list.map(f));
    const depth = list.every((c) => c.depth) ? { different: top((c) => c.depth.different), steps: top((c) => c.depth.steps) } : null;
    const picture = list.every((c) => c.picture) ? { mae: top((c) => c.picture.mae), share: top((c) => c.picture.share) } : null;
    return { pairs: list.length, maxAbs: top((c) => c.samples.maxAbs), meanAbs: top((c) => c.samples.meanAbs), maxRel: top((c) => c.samples.maxRel), share: top((c) => c.samples.share), nanMismatch: top((c) => c.samples.nanMismatch), tolerance: list[0].samples.tolerance, depth, picture };
  };
  return [...by.values()]
    .sort((x, y) => x.camera - y.camera || TARGETS.indexOf(x.target) - TARGETS.indexOf(y.target))
    .map((t) => ({ camera: t.camera, target: t.target, gpuFormat: t.gpuFormat, withinLoad: largest(t.within), acrossLoads: largest(t.across) }));
}

// --- What a capture found ---------------------------------------------------------------------------------------------

/**
 * What a run's captures are missing or disagree on, as lines: a geometry target the engine's tier should have made and no
 * capture holds; a target whose size or format differs between captures (dynamic resolution moved, or the plan changed);
 * a target identified by position rather than by its label; the scene colour found more than once.
 */
export function captureProblems(captures, expected = []) {
  const problems = [];
  const seen = new Map();
  for (const cap of captures) {
    for (const t of cap.targets) {
      const key = `cam${t.camera}.${t.target}`;
      const shape = `${t.width}x${t.height} ${t.gpuFormat}`;
      if (!seen.has(key)) seen.set(key, shape);
      else if (seen.get(key) !== shape) problems.push(`${key} is ${seen.get(key)} in one capture and ${shape} in ${captureFolder(cap.load, cap.capture)}`);
      if (t.identifiedBy === "position") problems.push(`${key} in ${captureFolder(cap.load, cap.capture)} was identified by its place among the geometry pass's attachments, not by its label`);
    }
    for (const note of cap.notes ?? []) problems.push(`${captureFolder(cap.load, cap.capture)}: ${note}`);
  }
  for (const key of expected) if (!seen.has(key)) problems.push(`${key} was in no capture`);
  return [...new Set(problems)];
}

// --- The command line -------------------------------------------------------------------------------------------------

/** The post-processing presets the page applies to every camera before the hold (page.mjs `applyPost`). */
export const POST_PRESETS = Object.freeze(["targets", "flat", "scene", "off"]);

/** The command line (usage() lists it). */
export function parseArgs(argv, root = ".") {
  const o = {
    build: null,
    sample: "playground3d",
    out: `${root}/test-results/render-core-frame/babylon`,
    browser: "msedge",
    headless: false,
    size: "1280x720",
    tier: "Ultra",
    gi: false,
    post: "targets",
    loads: 2,
    captures: 2,
    warm: 30,
    hold: 240,
    between: 60,
    timeout: 180,
    port: 0,
    pngs: true,
  };
  const num = (flag, v, min = 0) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min) throw new Error(`${flag} wants a whole number of ${min} or more, not "${v}"`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} wants a value`);
      return argv[++i];
    };
    if (a === "--build") o.build = value();
    else if (a === "--sample") o.sample = value();
    else if (a === "--out") o.out = value();
    else if (a === "--browser") o.browser = value();
    else if (a === "--headless") o.headless = true;
    else if (a === "--size") o.size = value();
    else if (a === "--tier") o.tier = value();
    else if (a === "--gi") {
      const v = value();
      if (v !== "on" && v !== "off") throw new Error(`--gi wants on or off, not "${v}"`);
      o.gi = v === "on";
    } else if (a === "--post") o.post = value();
    else if (a === "--loads") o.loads = num(a, value(), 1);
    else if (a === "--captures") o.captures = num(a, value(), 1);
    else if (a === "--warm") o.warm = num(a, value());
    else if (a === "--hold") o.hold = num(a, value());
    else if (a === "--between") o.between = num(a, value());
    else if (a === "--timeout") o.timeout = num(a, value(), 1);
    else if (a === "--port") o.port = num(a, value());
    else if (a === "--no-pngs") o.pngs = false;
    else throw new Error(`unknown option ${a}`);
  }
  if (!o.build) throw new Error("--build DIR is required: the sample's export, from `npm run export -- samples/<name> --out DIR`");
  if (!["msedge", "chrome", "chromium"].includes(o.browser)) throw new Error(`--browser wants msedge, chrome or chromium, not "${o.browser}"`);
  if (!/^\d+x\d+$/.test(o.size)) throw new Error(`--size wants WxH, not "${o.size}"`);
  if (!POST_PRESETS.includes(o.post)) throw new Error(`--post wants ${POST_PRESETS.join(", ")}, not "${o.post}"`);
  if (o.loads * o.captures < 2) throw new Error("the control needs two captures at least: --loads 2, or --captures 2");
  return o;
}

export function usage() {
  return `node tools/render-core-frame/babylon/run.mjs --build DIR [options]
  --build DIR        a built export of the sample (npm run export -- samples/<name> --out DIR); required
  --sample NAME      the sample's name, for the report (default playground3d)
  --out DIR          where the captures and report go (default test-results/render-core-frame/babylon)
  --browser NAME     msedge | chrome | chromium (default msedge); --headless
  --size WxH         the page's size in CSS pixels at scale 1 (default 1280x720)
  --tier NAME        Graphics.quality before the hold (default Ultra: every geometry target Babylon makes, at full size)
  --gi on|off        Graphics.globalIllumination (default off: on, GI takes SSGI's place and the albedo target goes)
  --post PRESET      targets (default): every camera's PostProcessing asks for AO, SSR and SSGI and nothing else, so
                     the geometry pass makes every target; flat: tone mapping only, every effect off (the core
                     frame's CM1 picture); scene: the scene's own; off: PostProcessing disabled
  --loads N          page loads (default 2); --captures N a load (default 2): the control compares each with the first
  --warm N           frames before the clock stops (default 30); --hold N presented frames before the first capture
                     (default 240); --between N frames between a load's captures (default 60)
  --timeout SECONDS  for the page to load and draw (default 180); --port N; --no-pngs (skip the canvas screenshots)`;
}

// --- The report -------------------------------------------------------------------------------------------------------

const e = (v) => (v === 0 ? "0" : Math.abs(v) >= 0.01 && Math.abs(v) < 1e4 ? round(v, 4).toString() : v.toExponential(2));
const pct = (s) => `${round(s * 100, 3)} %`;

function floorLine(f) {
  if (!f) return "none";
  let s = `max ${e(f.maxAbs)}, mean ${e(f.meanAbs)}, rel ${e(f.maxRel)}, ${pct(f.share)} over ${e(f.tolerance)}`;
  if (f.nanMismatch) s += `, ${f.nanMismatch} non-finite mismatches`;
  if (f.depth) s += `; depth: ${f.depth.different} texels over one step, largest ${round(f.depth.steps, 2)} steps`;
  if (f.picture) s += `; picture: MAE ${round(f.picture.mae, 4)} levels, ${pct(f.picture.share)} over ${PICTURE_LEVELS}`;
  return `${s} (${f.pairs} pair${f.pairs === 1 ? "" : "s"})`;
}

/** The report's text: the run's facts, each target found (how it was identified), the noise floor, the problems. */
export function reportText(run) {
  const lines = [
    `Babylon's arm of the reference harness (task C10): ${run.when}`,
    `sample ${run.sample}; build ${run.build}; browser ${run.browser}${run.browserVersion ? ` ${run.browserVersion}` : ""}${run.headless ? " (headless)" : ""}; page ${run.size}`,
    `settings: Graphics.quality ${run.quality ?? "?"} (asked ${run.tier}), globalIllumination ${run.gi}, post preset ${run.post}; Graphics.renderCore ${run.switches ? Object.entries(run.switches).map(([k, v]) => `${k}=${v}`).join(" ") : "not readable"}`,
    `captures: ${run.captures.length} (${run.loads} load(s) x ${run.perLoad}); clock stopped after ${run.warm} frames, held ${run.hold} presented frames, ${run.between} between a load's captures`,
    "",
    "targets (first capture):",
  ];
  const first = run.captures[0];
  for (const t of first?.targets ?? []) lines.push(`  cam${t.camera}.${t.target}: ${t.width}x${t.height} ${t.gpuFormat}, from pass "${t.pass}", texture "${t.textureLabel}" (${t.identifiedBy})`);
  if (!first?.targets?.length) lines.push("  none");
  lines.push("", "noise floor (Babylon against Babylon; the largest over the pairs):");
  for (const f of run.floor) {
    lines.push(`  cam${f.camera}.${f.target} (${f.gpuFormat})`);
    lines.push(`    within a load: ${floorLine(f.withinLoad)}`);
    lines.push(`    across loads:  ${floorLine(f.acrossLoads)}`);
  }
  if (!run.floor.length) lines.push("  none");
  lines.push("", `passes of the captured frame (load 0, capture 0): ${(first?.passes ?? []).join(" | ") || "none recorded"}`);
  lines.push("");
  if (run.problems.length) for (const p of run.problems) lines.push(`PROBLEM: ${p}`);
  lines.push(run.problems.length ? `DONE WITH ${run.problems.length} PROBLEM(S)` : "DONE: every expected target captured in every capture; the noise floor above");
  return lines.join("\n") + "\n";
}
