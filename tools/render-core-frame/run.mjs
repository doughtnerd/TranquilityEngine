#!/usr/bin/env node
// The reference harness (task F6; core-frame.md §4.1 to §4.3): the core frame against Babylon's frame, target by target,
// on one exported player. `node tools/render-core-frame/run.mjs --build DIR [options]` (--help lists them).
//
// The caller builds: `npm run build` (the player in dist/player/), then `npm run export -- samples/<name> --out DIR`.
// Each page load (a fresh browser context; Babylon's and the core's loads alternate) serves DIR with its project.json
// patched as project.mjs says (the World starts paused, so the clock reads 0 in every frame; the harness tier, with
// nothing the core frame does not draw at CM1 and nothing that moves between frames, is the default), and before any
// page script sets `Graphics.renderCore.frame` for its arm the moment the player publishes the engine (page.mjs
// `installFrameSwitch`) and installs the arm's target capture (babylon/page.mjs for Babylon's frame, core/page.mjs for
// the core's: by label). It waits for --warm frames, then for each set (compare.mjs `SETS`: `geometry` asks every
// camera's PostProcessing for AO, SSR and SSGI so Babylon's geometry pass writes every target; `colour` keeps the tone
// mapping alone) and each station (the scene's camera, turned: stations.mjs), holds --hold presented frames and takes
// --captures captures --between frames apart. Each target goes to
// <out>/<arm>/load-<l>/<set>/<station>/capture-<c>/<file>.mtgt (babylon/lib.mjs's format), with capture.json and the
// canvas as canvas.png beside them (the core's shared targets as surface.<name>.mtgt, a camera's own set k as
// own<k>.<name>.mtgt; capture.json's `cameraTargets` says which set each camera drew into and its size, compare.mjs
// `coreViews`). Then every pair compare.mjs plans is compared, a difference image is written for the
// first core-against-Babylon pair of each target under <out>/diff/, and report.txt and report.json say, per target,
// the core against Babylon beside Babylon against Babylon (the noise floor) and the core against itself.
// Exit 0 when every load ran, the scene was held and the noise floor is near zero; 1 otherwise (the rows themselves are
// recorded, not gated: a target the core does not make yet is a row); 2 on a usage error.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../isMainModule.mjs";
import { launchBrowser, serve } from "../nightcity-bench/run.mjs";
import { decodeTexels, encodeTargetFile, targetFileName } from "./babylon/lib.mjs";
import { configureEngine, installTargetCapture } from "./babylon/page.mjs";
import { installCoreCapture } from "./core/page.mjs";
import { DEFAULT_SETS, SETS, coreSetWords, coreViews, heldDifferences, keepsTarget } from "./compare.mjs";
import { holdStation, installFrameSwitch, installPipelineLog, pipelinesQuiet } from "./page.mjs";
import { HARNESS_FADE_TIER, HARNESS_FADE_TIER_VALUES, HARNESS_PLAIN_TIER, HARNESS_PLAIN_TIER_VALUES, HARNESS_SHADOW_TIER, HARNESS_SHADOW_TIER_VALUES, HARNESS_TIER, HARNESS_TIER_VALUES, harnessProject } from "./project.mjs";
import { kindProblems } from "./kinds/lib.mjs";
import { kindSession, phaseCapture } from "./kinds/steps.mjs";
import { floorsNotNearZero, pipelineText, reportText } from "./report.mjs";
import { compareCaptures, pruneTargets, recompareRun, relativeFiles } from "./results.mjs";
import { referenceProblems } from "./reference/rows.mjs";
import { loadScene } from "./reference/scene.mjs";
import { DEFAULT_SEQUENCE, SEQUENCE_SETTLE_FRAMES, SEQUENCE_STEPS, SHADOW_ASSUMPTIONS, idleShadowLayers, layerState, parseSequence, resolveLayers, sequencePlan, shadowFileName, stepAction, stepStation } from "./shadows/lib.mjs";
import { applyStep, captureOneFrame, installFrameLog, installShadowCapture, shadowScene } from "./shadows/page.mjs";
import { DEFAULT_STATIONS, parseStations } from "./stations.mjs";
import { FIXTURES, defaultBuild, defaultOut, fixtureOf } from "./fixtures/index.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const PREFIX = "[render-core-frame]";
const CAPTURE = { babylon: "__mycoTargetCapture", core: "__mycoCoreCapture" };
const SHADOW_CAPTURE = "__mycoShadowCapture";
const FRAME_LOG = "__mycoFrameLog";
const ARMS = ["babylon", "core"];

/** The harness tier a set runs on (project.mjs): the plain tier for `plain`, the shadow tier for `shadows`, else the harness tier. */
export function setTierName(setName) {
  const set = SETS[setName];
  return set?.plain ? HARNESS_PLAIN_TIER : set?.shadows ? HARNESS_SHADOW_TIER : HARNESS_TIER;
}

/** The shadow sets' tiers the served project needs for `sets` (project.mjs `harnessProject`'s `shadowTier`): none, or the tiers' values. */
export function shadowTiersFor(sets) {
  const tiers = [];
  if (sets.some((s) => SETS[s].shadows && !SETS[s].plain)) tiers.push(HARNESS_SHADOW_TIER_VALUES);
  if (sets.some((s) => SETS[s].plain)) tiers.push(HARNESS_PLAIN_TIER_VALUES);
  return tiers;
}

/**
 * The capture notes that say the page failed while it drew: a frame of the engine's loop that threw (`[myco] A frame
 * threw`: the loop goes on, the picture stays the last good one and the frame's statistics read 0) or an error nothing
 * caught. A run with one is a run with a problem, whatever its pictures compare to.
 */
export function thrownFrames(notes) {
  return notes.filter((n) => /\[myco\] A frame threw|: uncaught: /.test(n));
}

export function usage() {
  return `node tools/render-core-frame/run.mjs --build DIR [options]
node tools/render-core-frame/run.mjs --project FIXTURE [options]
node tools/render-core-frame/run.mjs --compare RUN_DIR [--out DIR]
  --build DIR        a built export of the project (npm run export -- <projectDir> --out DIR: a sample, samples/<name>,
                     or a fixture, tools/render-core-frame/fixtures/<name>); required but with --compare or a fixture
  --compare RUN_DIR  no browser: compare a finished run's kept captures again (RUN_DIR holds its report.json) under the
                     comparison's current rules, writing the new report and difference images to --out (default
                     test-results/render-core-frame-recompared; never RUN_DIR itself)
  --project DIR      the project folder --build was exported from: the run refuses a build of another project (by
                     project.json's name), notes a project.json or scene the build holds otherwise than the folder
                     (a stale export), and names the report after the folder unless --sample is given. A registered
                     fixture (its folder or its bare name: ${Object.keys(FIXTURES).join(", ")}; fixtures/index.mjs)
                     needs no other flag: its build is test-results/<name>-export, its output
                     test-results/render-core-frame-<name>, and its sets, sequence, stations, tier and its kind's waits
                     and checks are its entry's (a flag given wins)
  --sample NAME      the sample's or fixture's name, for the report (default: --project's folder name, else playground3d)
  --out DIR          where the captures and the report go (default test-results/render-core-frame)
  --browser NAME     msedge | chrome | chromium (default msedge); --headless
  --size WxH         the page's size in CSS pixels at scale 1 (default 1280x720)
  --arms LIST        babylon,core (default both); one arm alone measures its own floor
  --loads N          page loads of each arm, alternating (default 2)
  --captures N       captures a station and set in each load (default 2)
  --stations LIST    scene, yaw<deg>, pitch<deg>, yaw<deg>pitch<deg> (default ${DEFAULT_STATIONS.join(",")})
  --sets LIST        ${Object.keys(SETS).join(",")} (default ${DEFAULT_SETS.join(",")}); shadows (task H1): the shadow maps layer by
                     layer and the lit picture, on the harness's shadow tier (${HARNESS_SHADOW_TIER}), each capture one
                     armed engine frame; plain: the same on the plain tier (${HARNESS_PLAIN_TIER}: one cascade, so a
                     casting sun has a plain map of its own: layer 0 of the core's shadow.cascades, its own
                     ShadowGenerator's map on Babylon's), the sun's map named shadow.plain/<light>
  --sequence LIST    with a shadow set (shadows, plain): the cache sequence after the stations, at the first station, in each load
                     (${Object.keys(SEQUENCE_STEPS).join(", ")}, a step as often as wanted, e.g.
                     drawn,enter,restore,next,next,still,settled; default ${DEFAULT_SEQUENCE.join(",")}; none for no
                     sequence); the movers are put back and the World settles before the next set
  --tier NAME        harness (default: the harness tier added to the served project and made its default) or a tier of
                     the project's, set at run time (then anti-aliasing, shadows and the rest are the tier's)
  --no-pause         serve the project's bootstrap as it is and stop the clock after --warm frames instead
  --warm N           frames before the first set (default 30); --hold N presented frames before a set's or station's
                     first capture (default 120); --between N frames between captures (default 30)
  --timeout SECONDS  for a page to load and draw (default 180); --port N; --no-pngs (no canvas screenshots)
  --keep-targets     keep every capture's target files (default: only each arm's first capture at each station and
                     set is kept once compared; a run at 1280x720 writes about a gigabyte)`;
}

export function parseArgs(argv) {
  const o = { build: null, compare: null, project: null, sample: null, out: null, browser: "msedge", headless: false, size: "1280x720", arms: ARMS, loads: 2, captures: 2, stations: parseStations(DEFAULT_STATIONS.join(",")), sets: [...DEFAULT_SETS], sequence: [...DEFAULT_SEQUENCE], tier: "harness", pause: true, warm: 30, hold: 120, between: 30, timeout: 180, port: 0, pngs: true, keepTargets: false, fixture: null, kind: null, reference: null };
  const given = new Set(); // the options the command line set: a registered fixture's entry fills the others
  let stationList = null;
  const num = (flag, v, min = 0) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < min) throw new Error(`${flag} wants a whole number of ${min} or more, not "${v}"`);
    return n;
  };
  const list = (flag, v, known) => {
    const items = String(v).split(",").map((s) => s.trim()).filter(Boolean);
    const bad = items.filter((s) => !known.includes(s));
    if (!items.length || bad.length) throw new Error(`${flag} wants some of ${known.join(", ")}, not "${v}"`);
    return [...new Set(items)];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    given.add(a);
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} wants a value`);
      return argv[++i];
    };
    if (a === "--build") o.build = value();
    else if (a === "--compare") o.compare = value();
    else if (a === "--project") o.project = value();
    else if (a === "--sample") o.sample = value();
    else if (a === "--out") o.out = value();
    else if (a === "--browser") o.browser = value();
    else if (a === "--headless") o.headless = true;
    else if (a === "--size") o.size = value();
    else if (a === "--arms") o.arms = list(a, value(), ARMS);
    else if (a === "--loads") o.loads = num(a, value(), 1);
    else if (a === "--captures") o.captures = num(a, value(), 1);
    else if (a === "--stations") stationList = value(); // read once the fixture's kind (its own stations) is known
    else if (a === "--sets") o.sets = list(a, value(), Object.keys(SETS));
    else if (a === "--sequence") o.sequence = parseSequence(value());
    else if (a === "--tier") o.tier = value();
    else if (a === "--no-pause") o.pause = false;
    else if (a === "--warm") o.warm = num(a, value());
    else if (a === "--hold") o.hold = num(a, value());
    else if (a === "--between") o.between = num(a, value());
    else if (a === "--timeout") o.timeout = num(a, value(), 1);
    else if (a === "--port") o.port = num(a, value());
    else if (a === "--no-pngs") o.pngs = false;
    else if (a === "--keep-targets") o.keepTargets = true;
    else throw new Error(`unknown option ${a}`);
  }
  if (o.compare) {
    o.sample ??= "playground3d";
    if (o.build) throw new Error("--compare runs no browser: leave --build out");
    if (o.project) throw new Error("--compare reads a finished run: leave --project out");
    o.out ??= join(root, "test-results/render-core-frame-recompared");
    if (resolve(o.out) === resolve(o.compare)) throw new Error("--out must not be the run --compare reads: its report would be overwritten");
    return o;
  }
  applyFixture(o, given);
  if (stationList !== null) o.stations = parseStations(stationList, o.kind?.stations ?? {});
  o.sample ??= o.project ? basename(resolve(o.project)) : "playground3d";
  o.out ??= join(root, "test-results/render-core-frame");
  if (!o.build) throw new Error("--build DIR is required: the project's export, from `npm run export -- <projectDir> --out DIR`");
  if (!["msedge", "chrome", "chromium"].includes(o.browser)) throw new Error(`--browser wants msedge, chrome or chromium, not "${o.browser}"`);
  if (!/^\d+x\d+$/.test(o.size)) throw new Error(`--size wants WxH, not "${o.size}"`);
  if (o.loads * o.captures < 2) throw new Error("the noise floor needs two captures of an arm at least: --loads 2, or --captures 2");
  return o;
}

/**
 * A registered fixture's entry (fixtures/index.mjs) applied to `o`: when `--project` names one (its folder, or its bare
 * name), the project becomes its folder, and its build, output, sets, sequence, stations and tier fill every option the
 * command line did not give (`given`: the flags it had); its kind (kinds/<fixture>.mjs) goes to `o.kind`, its scene
 * reference's scene file (reference/scene.mjs) to `o.reference` (`{ project, scene }`).
 */
export function applyFixture(o, given) {
  const f = fixtureOf(o.project);
  if (!f) return o;
  const { name, dir, entry } = f;
  Object.assign(o, { project: dir, fixture: name, kind: entry.kind ?? null, reference: entry.reference ? { project: dir, scene: entry.reference } : null });
  if (!given.has("--build")) o.build = defaultBuild(name);
  if (!given.has("--out")) o.out = defaultOut(name);
  if (!given.has("--sets") && entry.sets) o.sets = [...entry.sets];
  if (!given.has("--sequence") && entry.sequence) o.sequence = [...entry.sequence];
  if (!given.has("--stations") && entry.stations) o.stations = parseStations(entry.stations.join(","), entry.kind?.stations ?? {});
  if (!given.has("--tier") && entry.tier) o.tier = entry.tier;
  return o;
}

const readJson = (path) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
};

/** Whether two parsed JSON values are equal (keys in any order). */
function sameJson(a, b) {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && sameJson(a[k], b[k]));
}

/**
 * Whether the export at `build` (its files under `project/`, as `npm run export` writes them) is of the project folder
 * `project`: `{ refused, notes }`. Refused (a sentence) when the build's project.json is missing or names another
 * project; a note for project.json and each scene the build holds otherwise than the folder (an export made before
 * the folder last changed: export it again). A scene the build does not hold is not checked.
 */
export function checkBuildProject(build, project) {
  const mine = readJson(join(project, "project.json"));
  if (mine === undefined) return { refused: `${project} has no readable project.json: is it a project folder?`, notes: [] };
  const built = readJson(join(build, "project", "project.json"));
  if (built === undefined) return { refused: `${build} has no readable project/project.json: is it an export (npm run export -- ${project} --out DIR)?`, notes: [] };
  if (built.name !== mine.name) return { refused: `${build} is an export of "${built.name}", not of ${project} ("${mine.name}")`, notes: [] };
  const notes = [];
  if (!sameJson(built, mine)) notes.push(`the build's project.json differs from ${project}'s: export it again`);
  const scenes = join(project, "scenes");
  for (const name of existsSync(scenes) ? readdirSync(scenes).filter((n) => n.endsWith(".scene.json")) : []) {
    const inBuild = readJson(join(build, "project", "scenes", name));
    if (inBuild !== undefined && !sameJson(inBuild, readJson(join(scenes, name)))) notes.push(`the build's scenes/${name} differs from ${project}'s: export it again`);
  }
  return { refused: null, notes };
}

/** The order of the page loads: the arms alternate, so the two sides share the machine's state (the balanced-run rule). */
export function loadOrder(arms, loads) {
  const out = [];
  for (let l = 0; l < loads; l++) for (const arm of arms) out.push({ arm, load: l });
  return out;
}

/**
 * The file a core target is written to: `surface.<name>.mtgt` for the surface's shared targets (`set` 0), `own<k>.<name>.mtgt`
 * for own set k's (a camera over an earlier one, compare.mjs `coreViews`).
 */
export function coreFileName(target, set = 0) {
  if (!/^[a-z0-9_.]+$/.test(target)) throw new Error(`"${target}" is not a target name the harness files`);
  if (!Number.isInteger(set) || set < 0) throw new Error(`${set} is not a target set`);
  return set ? `own${set}.${target}.mtgt` : `surface.${target}.mtgt`;
}

/** Resolves after `n` frames the browser has presented. */
const presented = (page, n) =>
  page.evaluate(
    (frames) =>
      new Promise((done) => {
        let left = frames;
        const tick = () => (--left <= 0 ? done() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
    Math.max(1, n),
  );

/** A page function's call as source text: `f` (self-contained) applied to `args`, each an expression in the page. */
export const call = (f, ...args) => `(${f.toString()})(${args.join(", ")})`;
const engineCall = (f, value) => call(f, "globalThis.__myco", JSON.stringify(value));

/**
 * The function a cache sequence step's armed frame runs before the engine draws it (shadows/page.mjs `captureOneFrame`'s
 * `act`), as source text: the step's action (`applyStep`), then, for a step that holds the station again (`drawn`), the
 * cameras put back at it. A step that advances the movers carries `move` (shadows/lib.mjs `sequencePlan`). "null" for none.
 */
export function actSource(step, station) {
  if (!step || (!step.act && !step.hold)) return "null";
  const moved = step.act ? call(applyStep, "globalThis.__myco", JSON.stringify(stepAction(step.act, step.move ?? null))) : "[]";
  const hold = step.hold ? `${call(holdStation, "globalThis.__myco", JSON.stringify(station))};` : "";
  return `() => { const moved = ${moved}; ${hold} return moved; }`;
}

/**
 * The shadow maps of the frame just captured (shadows/page.mjs `installShadowCapture`), each layer given its light and
 * place (shadows/lib.mjs `resolveLayers`) and what it did (`layerState`), read and written as `<target>.mtgt` beside the
 * capture's other targets.
 */
async function readShadowLayers(page, o, at, folder, stationName, setName) {
  const found = await page.evaluate((k) => globalThis[k].collect(), SHADOW_CAPTURE);
  const scene = await page.evaluate(call(shadowScene, "globalThis.__myco"));
  const resolved = resolveLayers(at.arm, found.layers, scene);
  const layers = [];
  for (const l of resolved.layers) {
    const state = layerState(l.events);
    // A slot no light takes and nothing touched this frame is listed, not read (a 1024² depth layer is 4 MB).
    if (l.unlit && !l.events.length) {
      layers.push({ key: l.key, target: l.target, map: l.map, light: l.light, layer: l.layer, cascade: l.cascade, face: l.face, gpuFormat: l.gpuFormat, textureLabel: l.textureLabel, state, width: l.width, height: l.height, events: l.events, file: null, unread: true });
      continue;
    }
    const bytes = Buffer.from(await page.evaluate(([k, name]) => globalThis[k].read(name), [SHADOW_CAPTURE, l.key]), "base64");
    const image = decodeTexels(l.gpuFormat, bytes, l.width, l.height, l.bytesPerRow);
    const file = join(folder, shadowFileName(l.target));
    const facts = { target: l.target, map: l.map, light: l.light, layer: l.layer, cascade: l.cascade, face: l.face, gpuFormat: l.gpuFormat, textureLabel: l.textureLabel, foundBy: l.foundBy, state };
    writeFileSync(file, encodeTargetFile(image, { ...facts, sample: o.sample, station: stationName, set: setName, load: at.load, capture: at.capture, renderer: at.arm }));
    layers.push({ key: l.key, ...facts, width: l.width, height: l.height, events: l.events, file });
  }
  await page.evaluate((k) => globalThis[k].forget(), SHADOW_CAPTURE);
  return { layers, notes: [...found.notes, ...resolved.notes], frames: found.frames, labelled: found.labelled, scene };
}

/**
 * One capture: the station held again (its state recorded), armed, one whole frame, collected, each target written. In
 * a set with shadow maps (SETS' `shadows`) the capture is one armed engine frame (shadows/page.mjs `captureOneFrame`),
 * with a cache sequence `step`'s action run before it, filed under the station `<station>@<step>`, and the maps read.
 */
async function capture(page, o, at, station, setName, step = null) {
  const key = CAPTURE[at.arm];
  const shadows = !!SETS[setName].shadows;
  const stationName = step ? stepStation(station.name, step.label ?? step.name) : station.name;
  const frameNotes = [];
  let held, frame = null, frameLog = null;
  // A kind with a temporal dither (kinds/<fixture>.mjs `dither`): one armed engine frame at its phase, for every set.
  const dither = o.kind?.dither && !step?.act ? o.kind.dither : null;
  if (dither) {
    held = await page.evaluate(engineCall(holdStation, station));
    frame = await page.evaluate(phaseCapture(shadows ? [key, SHADOW_CAPTURE] : [key], dither));
    if (frame.after - frame.before !== 1) frameNotes.push(`one armed engine frame at frame ${dither.phase} modulo ${dither.period} was asked for: the clock moved ${frame.after - frame.before} frame(s) between the two callbacks`);
  } else if (shadows) {
    if (!step) held = await page.evaluate(engineCall(holdStation, station));
    frame = await page.evaluate(call(captureOneFrame, "globalThis", JSON.stringify([key, SHADOW_CAPTURE]), actSource(step, station)));
    if (step) held = await page.evaluate(engineCall(holdStation, station));
    if (step) frameLog = await page.evaluate((k) => globalThis[k]?.drain() ?? null, FRAME_LOG);
    if (frame.before !== null && frame.after !== null && frame.after - frame.before !== 1) frameNotes.push(`one armed engine frame was asked for: the clock moved ${frame.after - frame.before} frame(s) between the two callbacks`);
  } else {
    held = await page.evaluate(engineCall(holdStation, station));
    await page.evaluate((k) => globalThis[k].arm(), key);
    await presented(page, 2); // armed between frames: two animation frames hold at least one whole engine frame
  }
  if (step) held = { ...held, station: stationName };
  const found = await page.evaluate((k) => globalThis[k].collect(), key);
  const folder = join(o.out, at.arm, `load-${at.load}`, setName, stationName, `capture-${at.capture}`);
  mkdirSync(folder, { recursive: true });
  const targets = [], skipped = [];
  for (const t of found.targets) {
    // Only what the set compares is read and written (a 1280x720 half-float target is 15 MB as f32): the rest is listed.
    if (!keepsTarget(setName, t.target)) {
      skipped.push(t.key);
      continue;
    }
    const bytes = Buffer.from(await page.evaluate(([k, name]) => globalThis[k].read(name), [key, t.key]), "base64");
    const image = decodeTexels(t.gpuFormat, bytes, t.width, t.height, t.bytesPerRow);
    const file = at.arm === "core" ? coreFileName(t.target, t.set ?? 0) : targetFileName(t.camera, t.target);
    const own = at.arm === "core" ? { targetSet: t.set ?? 0 } : {};
    const header = { target: t.target, camera: t.camera, ...own, gpuFormat: t.gpuFormat, pass: t.pass, textureLabel: t.textureLabel, identifiedBy: t.identifiedBy, sample: o.sample, station: stationName, set: setName, load: at.load, capture: at.capture, renderer: at.arm };
    writeFileSync(join(folder, file), encodeTargetFile(image, header));
    targets.push({ key: t.key, camera: t.camera, ...own, target: t.target, gpuFormat: t.gpuFormat, width: t.width, height: t.height, pass: t.pass, textureLabel: t.textureLabel, identifiedBy: t.identifiedBy, file: join(folder, file) });
  }
  await page.evaluate((k) => globalThis[k].forget(), key);
  // The core capture reads every frame graph target; the shadow maps are the shadow capture's (read after the armed
  // frame, each layer with its passes), so its "read after the frame" notes for them are dropped.
  const notes = [...found.notes.filter((n) => !/^(?:surface|own\d+)\.shadow\./.test(n)), ...held.notes, ...frameNotes];
  // The core: which of its targets each camera drew into (compare.mjs `coreViews`: present's draws, checked against
  // the core's rule), recorded with the capture; the targets themselves are listed whatever the set compares.
  let cameraTargets = null;
  if (at.arm === "core") {
    const pairing = coreViews({ held, targets: found.targets, views: found.views ?? null });
    cameraTargets = pairing.cameras.map((c) => ({ camera: c.camera, index: c.index, set: c.set, targets: coreSetWords(c.set), size: c.size, expectedSize: c.expectedSize, how: c.how, notes: c.notes }));
    notes.push(...pairing.notes);
  }
  let shadow = null;
  if (shadows) {
    shadow = await readShadowLayers(page, o, at, folder, stationName, setName);
    notes.push(...shadow.notes);
    if (shadow.frames.length > 1) notes.push(`the shadow maps were drawn in ${shadow.frames.length} engine frames of one capture (${shadow.frames.join(", ")}): each layer's state is its last frame's`);
  }
  if (o.pngs) await page.locator("canvas").first().screenshot({ path: join(folder, "canvas.png") }).catch((err) => notes.push(`the canvas screenshot failed: ${err.message.split("\n")[0]}`));
  const record = { arm: at.arm, load: at.load, station: stationName, set: setName, capture: at.capture, step: step?.name ?? null, stepLabel: step?.label ?? null, stepIndex: step?.index ?? null, held, targets, notCompared: skipped, passes: found.passes, labelled: found.labelled ?? null, notes };
  if (at.arm === "core") Object.assign(record, { views: found.views ?? null, cameraTargets });
  if (dither) record.phase = { ...dither, ...frame };
  if (shadow) Object.assign(record, { frame, frameLog, shadowLayers: shadow.layers, shadowFrames: shadow.frames, shadowLabelled: shadow.labelled, shadowScene: shadow.scene });
  writeFileSync(join(folder, "capture.json"), JSON.stringify(record, null, 2));
  const listed = [...targets.map((t) => t.key), ...(shadow?.layers ?? []).map((l) => `${l.target} (${layerWord(l.state)})`)];
  console.log(`${PREFIX} ${at.arm} load ${at.load + 1} ${setName} ${stationName} capture ${at.capture + 1}: ${listed.join(", ") || "no targets"}${notes.length ? `; ${notes.length} note(s)` : ""}`);
  return record;
}

const layerWord = (s) => s.state + (s.saved ? ", saved" : "") + (s.movers && s.state !== "drawn over" ? ", movers" : "");

/**
 * The cache sequence (shadows/lib.mjs `SEQUENCE_STEPS`, `sequencePlan`) at `station`, in the page as it is: one capture a
 * step. Afterwards the movers go back where they stood and the World settles (`SEQUENCE_SETTLE_FRAMES`), so a set run
 * after it finds the scene its stations held.
 */
async function captureSequence(page, o, at, station, setName) {
  const records = [];
  await page.evaluate(engineCall(holdStation, station));
  await presented(page, o.between);
  await page.evaluate((k) => globalThis[k]?.drain(), FRAME_LOG); // the first step's frames start here
  for (const planned of sequencePlan(o.sequence)) {
    const step = { ...planned, ...SEQUENCE_STEPS[planned.name] };
    if (step.prepare) {
      await page.evaluate(call(applyStep, "globalThis.__myco", JSON.stringify(stepAction(step.prepare))));
      await presented(page, step.prepareFrames);
    }
    if (step.wait) await presented(page, step.wait);
    records.push(await capture(page, o, { ...at, capture: 0 }, station, setName, step));
  }
  await page.evaluate(call(applyStep, "globalThis.__myco", JSON.stringify(stepAction({ home: true }))));
  await page.evaluate(engineCall(holdStation, station));
  await presented(page, SEQUENCE_SETTLE_FRAMES);
  await page.evaluate((k) => globalThis[k]?.drain(), FRAME_LOG);
  return records;
}

/** The animation frames without a pipeline to make after which a scene's are taken as made (the core asks two a frame). */
const QUIET_FRAMES = 30;

/**
 * Waits until the page has every pipeline it asked for: until then a draw shows its fallback or is left out, which is
 * no picture to compare (a browser started anew has nothing cached: over 10 s for a fixture's colour variants). Adds a
 * note to `late` when some are still to come at the run's timeout.
 */
async function pipelinesMade(page, o, late, what) {
  await page.waitForFunction(pipelinesQuiet, QUIET_FRAMES, { timeout: o.timeout * 1000 }).catch(() => late.push(`${what}: pipelines were still being made after ${o.timeout} s: its captures show fallbacks`));
}

/** One page load of one arm: served, switched, warmed, then each set and station's captures. */
async function load(browser, url, o, at, facts) {
  const [width, height] = o.size.split("x").map(Number);
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const errors = [];
  const warnings = new Map(); // the page's [myco] warnings, once each, with how often
  const tier = o.tier === "harness" ? HARNESS_TIER_VALUES : null;
  const withShadows = o.sets.some((s) => SETS[s].shadows);
  // A kind's fade step runs in its set on the harness's crossfade tier (only with the harness tiers).
  const fades = !!(o.kind?.fade && o.sets.includes(o.kind.fade.set));
  const kinds = kindSession(o.kind ?? null, at, (line) => console.log(`${PREFIX} ${line}`));
  const shadowTiers = tier ? shadowTiersFor(o.sets) : [];
  try {
    // The served project (project.mjs): the export on disk is not touched.
    await context.route("**/project/project.json", async (route) => {
      const response = await route.fetch();
      const patched = harnessProject(await response.json(), { tier, pause: o.pause, shadowTier: shadowTiers, extraTiers: tier && fades ? [HARNESS_FADE_TIER_VALUES] : [] });
      facts.projectNotes = patched.notes;
      facts.held = patched.held;
      await route.fulfill({ response, json: patched.project });
    });
    const page = await context.newPage();
    const browserSaid = new Set();
    page.on("pageerror", (err) => errors.push(`uncaught: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console: ${msg.text()}`);
      else if (msg.type() === "warning" && msg.text().startsWith("[myco]")) warnings.set(msg.text(), (warnings.get(msg.text()) ?? 0) + 1);
      else if (msg.type() === "warning" && !browserSaid.has(msg.text().slice(0, 160)) && browserSaid.size < 12) {
        // The browser's own warnings (a shader that did not compile, a validation error): said once each in the run's
        // output, not in the report, so the cause of a "[myco] a render pipeline didn't compile" line can be read.
        browserSaid.add(msg.text().slice(0, 160));
        console.log(`${PREFIX} browser warning, ${at.arm} load ${at.load + 1}: ${msg.text().slice(0, 900)}`);
      }
    });
    await page.addInitScript({ content: `${call(installFrameSwitch, "globalThis", JSON.stringify(at.arm === "core"))};` });
    await page.addInitScript({ content: `${call(installPipelineLog, "globalThis")};` });
    await page.addInitScript({ content: `${call(at.arm === "core" ? installCoreCapture : installTargetCapture, "globalThis")};` });
    if (withShadows) await page.addInitScript({ content: `${call(installShadowCapture, "globalThis", JSON.stringify(at.arm))};` });
    if (withShadows) await page.addInitScript({ content: `${call(installFrameLog, "globalThis")};` });
    console.log(`${PREFIX} ${at.arm} load ${at.load + 1} / ${o.loads}: ${url}`);
    await page.goto(url, { waitUntil: "load", timeout: o.timeout * 1000 });
    if (!(await page.evaluate((k) => globalThis[k]?.supported === true, CAPTURE[at.arm]))) throw new Error("the page has no WebGPU: the frame can't be captured (is the browser on a GPU?)");
    await page.waitForFunction(
      ([n, babylon]) => {
        try {
          const m = globalThis.__myco;
          return m.Time.frameCount >= n && m.Graphics.deviceState === "ready" && (!babylon || m.Graphics.frameStats.triangles > 0);
        } catch {
          return false; // no World yet
        }
      },
      [o.warm, at.arm === "babylon"],
      { timeout: o.timeout * 1000 },
    );
    const switched = await page.evaluate(() => globalThis.__mycoHarnessSwitch);
    if (!switched?.set) throw new Error(`Graphics.renderCore.frame could not be set to ${at.arm === "core"} before the World: ${switched?.error ?? "the player never published the engine"}`);
    if (!facts.held) await page.evaluate(() => void (globalThis.__myco.Time.timeScale = 0));
    await kinds.settle(page, "warm"); // the kind idle (kinds/<fixture>.mjs `idle`): streamed, spawned, levels chosen
    const records = [];
    const late = [];
    const arm = { arm: at.arm, quality: null, switches: null, qualities: {} };
    for (const setName of o.sets) {
      // The harness tier for every set but the shadow sets: the shadows set runs on the shadow tier, the plain set on the plain tier (a tier the page already runs is not set again).
      const setTier = tier ? setTierName(setName) : o.tier;
      const configured = await page.evaluate(engineCall(configureEngine, { tier: setTier, gi: false, post: SETS[setName].post }));
      Object.assign(arm, { quality: arm.quality ?? configured.quality, switches: configured.switches });
      arm.qualities[setName] = configured.quality;
      for (const n of configured.notes) console.log(`${PREFIX} ${n}`);
      for (const station of o.stations) {
        await page.evaluate(engineCall(holdStation, station));
        await presented(page, o.hold);
        await kinds.settle(page, `${setName} ${station.name}`);
        await pipelinesMade(page, o, late, `${setName} ${station.name}`);
        for (let c = 0; c < o.captures; c++) {
          if (c > 0) await presented(page, o.between);
          records.push(await capture(page, o, { ...at, capture: c }, station, setName));
        }
        await kinds.read(page, setName, station.name);
      }
      if (SETS[setName].shadows && o.sequence.length) records.push(...(await captureSequence(page, o, at, o.stations[0], setName)));
      if (fades && tier && o.kind.fade.set === setName) {
        const station = o.stations[0];
        const faded = await kinds.fade(page, {
          set: setName,
          station,
          tier: setTier,
          fadeTier: HARNESS_FADE_TIER,
          hold: () => page.evaluate(engineCall(holdStation, station)),
          wait: () => presented(page, o.hold),
          capture: (step) => capture(page, o, { ...at, capture: 0 }, station, setName, step),
        });
        if (faded) records.push(faded);
      }
    }
    const { asked, slowest, labels, ms } = await page.evaluate(() => globalThis.__mycoHarnessPipelines);
    const pipelines = { load: at.load, asked, ms: Math.round(ms), slowest, labels };
    console.log(`${PREFIX} ${at.arm} load ${at.load + 1}: ${pipelineText(pipelines)}`);
    if (late.length) records[0]?.notes.push(...late.map((e) => `${at.arm} load ${at.load}: ${e}`));
    if (errors.length) records[0]?.notes.push(...errors.map((e) => `${at.arm} load ${at.load}: ${e}`));
    if (!facts.browserVersion) facts.browserVersion = browser.version();
    return { records, arm, pipelines, kinds: kinds.record, warnings: [...warnings].map(([text, count]) => ({ text, count })) };
  } finally {
    await context.close();
  }
}

/**
 * The scene reference (task H6, R107) for `ref` (`{ project, scene }`: the fixture's scene file, fixtures/index.mjs),
 * as results.mjs `compareCaptures` takes it, or null without one; a scene it can't read is a problem of the run.
 */
async function sceneReference(ref, sample, problems) {
  if (!ref) return null;
  try {
    return { scene: await loadScene(ref.project, ref.scene), sample };
  } catch (err) {
    problems.push(`the scene reference could not be made from ${ref.scene}: ${err.message}`);
    return null;
  }
}

/**
 * --compare: a finished run's kept captures compared again (results.mjs `recompareRun`), its report written to --out.
 * Exit as a run's: 1 with a problem the run recorded or a floor not near zero, 2 when the run can't be read.
 */
export async function recompare(o) {
  const from = resolve(o.compare), out = resolve(o.out);
  let run;
  try {
    run = JSON.parse(readFileSync(join(from, "report.json"), "utf8"));
  } catch (err) {
    console.error(`${PREFIX} ${from} has no readable report.json: ${err.message}`);
    return 2;
  }
  mkdirSync(out, { recursive: true });
  let again;
  try {
    const refProblems = [];
    // A run made before the scene reference (H6) names no reference: its project's fixture entry gives it.
    const f = run.reference ? null : fixtureOf(run.project);
    const ref = run.reference ?? (f?.entry.reference ? { project: f.dir, scene: f.entry.reference } : null);
    const reference = await sceneReference(ref, run.reference?.sample ?? f?.name ?? run.sample, refProblems);
    again = recompareRun(run, from, out, reference);
    refProblems.push(...referenceProblems(again.rows));
    again.problems = [...(again.problems ?? []).filter((p) => !p.startsWith("the scene reference")), ...refProblems];
  } catch (err) {
    console.error(`${PREFIX} ${err.message}`);
    return 2;
  }
  const notNear = floorsNotNearZero(again.rows);
  // the run's own problems, but the ones this comparison makes again (the noise floor, the scene reference's proof)
  again.problems = [...(run.problems ?? []).filter((p) => !p.startsWith("the noise floor is not near zero") && !p.startsWith("the scene reference")),...(again.problems ?? []).filter((p) => !(run.problems ?? []).includes(p)), ...(notNear.length ? [`the noise floor is not near zero at ${notNear.length} target(s): something still moves between frames or loads`] : [])];
  const text = reportText(again);
  writeFileSync(join(out, "report.txt"), text);
  writeFileSync(join(out, "report.json"), JSON.stringify(again, null, 2));
  console.log(text);
  console.log(`${PREFIX} report (the captures of ${from}, compared again): ${join(out, "report.txt")}`);
  return again.problems.length ? 1 : 0;
}

export async function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(usage());
    return 0;
  }
  let o;
  try {
    o = parseArgs(argv);
  } catch (err) {
    console.error(`${PREFIX} ${err.message}\n\n${usage()}`);
    return 2;
  }
  if (o.compare) return recompare(o);
  o.build = resolve(o.build);
  o.out = resolve(o.out);
  if (!existsSync(join(o.build, "index.html"))) {
    console.error(`${PREFIX} ${o.build} has no index.html: export the project first (npm run build, then npm run export -- ${o.project ?? `samples/${o.sample}`} --out DIR)`);
    return 2;
  }
  let buildNotes = [];
  if (o.project) {
    const checked = checkBuildProject(o.build, resolve(o.project));
    if (checked.refused) {
      console.error(`${PREFIX} ${checked.refused}`);
      return 2;
    }
    buildNotes = checked.notes;
    for (const n of buildNotes) console.warn(`${PREFIX} ${n}`);
  }
  mkdirSync(o.out, { recursive: true });
  const browser = await launchBrowser({ browser: o.browser, headless: o.headless, software: false });
  const server = await serve(o.build, o.port, null, null, null);
  const facts = { projectNotes: [], held: false };
  const captures = [], arms = new Map(), problems = [];
  const kinds = { fixture: o.kind?.fixture ?? null, what: o.kind?.what ?? null, dither: o.kind?.dither ?? null, ownStations: o.stations.filter((s) => s.says), waits: [], fades: [], stations: [] };
  try {
    for (const at of loadOrder(o.arms, o.loads)) {
      try {
        const { records, arm, warnings, pipelines, kinds: seen } = await load(browser, `${server.url}index.html`, o, at, facts);
        captures.push(...records);
        for (const k of ["waits", "fades", "stations"]) kinds[k].push(...seen[k]);
        const a = arms.get(at.arm) ?? { arm: at.arm, loads: 0, quality: arm.quality, qualities: arm.qualities, switches: arm.switches, warnings: [], pipelines: [] };
        a.pipelines.push({ ...pipelines, load: at.load + 1 });
        for (const w of warnings) {
          const seen = a.warnings.find((x) => x.text === w.text);
          if (seen) Object.assign(seen, { count: seen.count + w.count, loads: [...seen.loads, at.load] });
          else a.warnings.push({ ...w, loads: [at.load] });
        }
        a.loads++;
        arms.set(at.arm, a);
      } catch (err) {
        problems.push(`${at.arm} load ${at.load}: ${String(err.message ?? err).split("\n")[0]}`);
        console.error(`${PREFIX} ${at.arm} load ${at.load + 1} failed: ${err.stack ?? err}`);
      }
    }
  } finally {
    await browser.close();
    await server.close();
  }
  const reference = await sceneReference(o.reference, o.fixture ?? o.sample, problems);
  const rows = compareCaptures(captures, o.out, [], reference);
  const pruned = o.keepTargets ? 0 : pruneTargets(captures);
  const held = heldDifferences(captures);
  // What the captures said (a target named by its place, a size that changed, a target read after the frame), once each.
  const captureNotes = [...new Set(captures.flatMap((c) => c.notes.map((n) => `${c.arm} ${c.set}: ${n}`)))];
  for (const a of arms.values()) {
    for (const [k, v] of Object.entries(a.switches ?? {})) if (v !== (k === "frame" && a.arm === "core")) problems.push(`${a.arm}: Graphics.renderCore.${k} reads ${v}`);
    if (o.tier === "harness") {
      for (const [setName, quality] of Object.entries(a.qualities ?? {})) {
        const want = setTierName(setName);
        if (quality !== want) problems.push(`${a.arm}: Graphics.quality reads ${quality} in the ${setName} set, not ${want}`);
      }
    }
  }
  if (held.length) problems.push(`the scene was not held: ${held.length} difference(s) between captures (listed above)`);
  for (const n of thrownFrames(captureNotes)) problems.push(`the page failed while it drew: ${n.slice(0, 240)}`);
  problems.push(...kindProblems(kinds));
  problems.push(...referenceProblems(rows));
  const notNear = floorsNotNearZero(rows);
  if (notNear.length) problems.push(`the noise floor is not near zero at ${notNear.length} target(s): something still moves between frames or loads`);
  const run = {
    when: new Date().toISOString(),
    sample: o.sample,
    project: o.project ? resolve(o.project) : null,
    build: o.build,
    browser: o.browser,
    browserVersion: facts.browserVersion ?? null,
    headless: o.headless,
    size: o.size,
    tier: o.tier,
    projectNotes: [...buildNotes, ...facts.projectNotes],
    clockSeeded: facts.held,
    arms: [...arms.values()],
    stations: o.stations.map((s) => s.name),
    sets: o.sets,
    perStation: o.captures,
    warm: o.warm,
    hold: o.hold,
    between: o.between,
    heldDifferences: held,
    captureNotes,
    pruned,
    rows,
    captures: captures.map((c) => relativeFiles(c, o.out)),
    sequence: o.sets.some((s) => SETS[s].shadows) ? o.sequence : [],
    shadowIdle: idleShadowLayers(captures),
    shadowAssumptions: o.sets.some((s) => SETS[s].shadows) ? SHADOW_ASSUMPTIONS : [],
    reference: reference ? { ...o.reference, sample: reference.sample, notes: reference.scene.notes } : null,
    kinds,
    problems,
  };
  const text = reportText(run);
  writeFileSync(join(o.out, "report.txt"), text);
  writeFileSync(join(o.out, "report.json"), JSON.stringify(run, null, 2));
  console.log(text);
  console.log(`${PREFIX} report: ${join(o.out, "report.txt")}`);
  return problems.length ? 1 : 0;
}

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`${PREFIX} ${err.stack ?? err}`);
      process.exit(1);
    },
  );
}
