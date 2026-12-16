// The night-city bench's capture mode: `node tools/nightcity-bench/run.mjs --capture DIR [options]`. Images for
// correctness, never timing: it writes PNGs of the bench path at fixed frames, so a defect can be bisected by turning one
// feature off at a time and comparing the same frames.
//
// For each upscaling mode (--modes, default native,quality) it opens the player once, at the tier (--tier, default High)
// and size (--size, default 2560x1440), with time stopped (animated content holds still, so runs compare frame for
// frame). For each frame F of --at (frames of the path's --frames, default 1800; the bench's own numbering) it drives
// the camera along the path from frame F − --warm (default 30) to F, a step a frame, as the bench does, so the history
// and the motion vectors are the path's; then it writes frame F and frame F + 1 (the pair shows flicker):
//   DIR/<tier>-<mode>[-<toggles>]-f<F>.png and …-f<F+1>.png
//
// Toggles (each changes every tier of the served project.json; the project on disk is left alone):
//   --ssr-off       ssr: "off"                 --shadows-off   shadows: "off"
//   --planar-off    planarReflections: 0       --fog-off       volumetricFog: "off"
//   --mip-bias0     the upscaler's texture mip bias cancelled (graphics.textureMipBias = log2(scale) + 1, at most 2)
//   --set k=v,…     any tier fields (numbers, true/false, or text), e.g. --set ssgi=off,manyLights=off
//
// It needs a browser on the GPU, as --open does (Chrome or Edge; --browser picks one). Run it on the machine that shows
// the defect; on Linux without a display, run it under xvfb-run (WebGPU loses its device headless).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The toggles' tier fields. */
export const TOGGLES = {
  "ssr-off": { ssr: "off" },
  "shadows-off": { shadows: "off" },
  "planar-off": { planarReflections: 0 },
  "fog-off": { volumetricFog: "off" },
};

/** The default frames: the boulevard, the wet street and the crossing, the plaza, and the towers from above. */
export const DEFAULT_AT = [150, 450, 700, 820, 900, 980, 1100, 1300, 1500, 1700];

/** FSR 2's scale per upscaling mode (output ÷ internal, per axis); Native AA draws at the output's size. */
const SCALES = { native: 1, nativeAA: 1, quality: 1.5, balanced: 1.7, performance: 2, ultraPerformance: 3 };

/** The project's `graphics.textureMipBias` that cancels the upscaler's bias in `mode` (log2(scale) + 1), within the setting's ±2. */
export function cancellingMipBias(mode) {
  const scale = SCALES[mode] ?? 1;
  return scale > 1 ? Math.min(2, Math.log2(scale) + 1) : 0;
}

/** A `--set` list (`k=v,k=v`) as tier fields: numbers and booleans read as such, anything else as text. */
export function parseSet(text) {
  const out = {};
  for (const pair of String(text).split(",").filter(Boolean)) {
    const at = pair.indexOf("=");
    if (at <= 0) throw new Error(`--set takes key=value pairs (got "${pair}")`);
    const k = pair.slice(0, at).trim(), v = pair.slice(at + 1).trim();
    out[k] = v === "true" ? true : v === "false" ? false : v !== "" && Number.isFinite(Number(v)) ? Number(v) : v;
  }
  return out;
}

/** `project.json`'s text with `tier` fields set on every tier and `graphics` fields set on the graphics section. */
export function patchProject(text, { tier = {}, graphics = {} }) {
  const p = JSON.parse(text);
  p.graphics ??= {};
  Object.assign(p.graphics, graphics);
  for (const t of p.graphics.tiers ?? []) Object.assign(t, tier);
  return JSON.stringify(p, null, 2);
}

/** The bench path's control points (the BenchPath node's children, in order) from a scene file's JSON. */
export function scenePath(scene, name = "BenchPath") {
  const nodes = scene.nodes ?? [];
  const path = nodes.find((n) => n.name === name);
  if (!path) return null;
  const transform = (n) => n.components?.find((c) => c.type === "engine.Transform")?.data ?? {};
  const origin = transform(path).position ?? [0, 0, 0];
  const points = nodes.filter((n) => n.parent === path.id).map((n) => (transform(n).position ?? [0, 0, 0]).map((v, k) => v + origin[k]));
  return points.length >= 2 ? points : null;
}

/** The uniform Catmull-Rom spline through `p` at `t` (0..1), as benchCamera.ts's `catmullRom`. */
function catmullRom(p, t) {
  const segments = p.length - 1;
  const x = Math.min(Math.max(t, 0), 1) * segments;
  const i = Math.min(segments - 1, Math.floor(x));
  const u = x - i, u2 = u * u, u3 = u2 * u;
  const p0 = p[Math.max(0, i - 1)], p1 = p[i], p2 = p[i + 1], p3 = p[Math.min(segments, i + 2)];
  return [0, 1, 2].map((k) => 0.5 * (2 * p1[k] + (-p0[k] + p2[k]) * u + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * u2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * u3));
}

/** How far ahead the bench's camera looks (BenchPath.ts's LOOK_AHEAD). */
const LOOK_AHEAD = 0.01;

/** The bench camera's pose at frame `f` of `frames` along `points`: position and yaw/pitch in radians (benchCamera.ts's `splinePose` and `aimCamera`). */
export function pathPose(points, f, frames) {
  const t = Math.min(1, Math.max(0, f / Math.max(1, frames - 1)));
  const at = catmullRom(points, t);
  let look = catmullRom(points, Math.min(1, t + LOOK_AHEAD));
  if (t + LOOK_AHEAD > 1) {
    const back = catmullRom(points, 1 - LOOK_AHEAD);
    look = at.map((v, k) => 2 * v - back[k]);
  }
  const dx = look[0] - at[0], dy = look[1] - at[1], dz = look[2] - at[2];
  return { at, yaw: Math.atan2(dx, dz), pitch: -Math.atan2(dy, Math.hypot(dx, dz) || 1e-9) };
}

/** The capture options from run.mjs's parsed ones. */
export function captureOptions(o) {
  const toggles = Object.keys(TOGGLES).filter((k) => o.capture.toggles.includes(k));
  const tier = Object.assign({}, ...toggles.map((k) => TOGGLES[k]), o.capture.set);
  const label = [...toggles, ...(o.capture.mipBias0 ? ["mip-bias0"] : []), ...Object.entries(o.capture.set).map(([k, v]) => `${k}-${v}`)].join("-");
  return { tier, label, mipBias0: o.capture.mipBias0 };
}

/**
 * Drive one page (already at the player, loaded) through `poses` (one a frame, the last two captured) and resolve to the
 * last two frames as PNG data URLs. The pose for a frame is set in the animation-frame callback after the one that drew
 * the frame before, and each capture reads the canvas in the callback right after the engine drew it (the same tick), as
 * a WebGPU canvas keeps its image only until then.
 */
async function drive(page, poses) {
  return page.evaluate(
    (poses) =>
      new Promise((done, fail) => {
        const m = globalThis.__myco;
        const canvas = document.querySelector("canvas");
        const t = m.Camera.main?.node.transform;
        if (!t || !canvas) return fail(new Error("no main camera or canvas"));
        const shots = [];
        let i = 0;
        const tick = () => {
          try {
            if (i >= poses.length - 1) shots.push(canvas.toDataURL("image/png"));
            if (i >= poses.length) return done(shots);
            const p = poses[i++];
            t.worldPosition = new m.Vector3(p.at[0], p.at[1], p.at[2]);
            t.worldRotation = t.worldRotation.setFromEuler(p.pitch, p.yaw, 0);
            requestAnimationFrame(tick);
          } catch (err) {
            fail(err);
          }
        };
        requestAnimationFrame(tick);
      }),
    poses,
  );
}

/**
 * The capture run: for each mode, a page at `baseUrl` (whose server serves project.json through `setPatch`'s patch),
 * then each frame of `at`. `openPage(size)` opens a page of the browser. Resolves to the files written.
 */
export async function runCapture({ openPage, baseUrl, setPatch, sceneFile, o, log = console.log }) {
  const c = o.capture;
  const { tier, label, mipBias0 } = captureOptions(o);
  const points = scenePath(JSON.parse(readFileSync(sceneFile, "utf8")));
  if (!points) throw new Error(`${sceneFile} has no BenchPath with two points or more`);
  const frames = Number(o.page.frames ?? 1800);
  const tierName = o.page.tier ?? "High";
  const modes = String(o.page.modes ?? "native,quality").split(",").map((m) => m.trim()).filter(Boolean);
  mkdirSync(c.dir, { recursive: true });
  const written = [];
  for (const mode of modes) {
    setPatch({ tier, graphics: mipBias0 ? { textureMipBias: cancellingMipBias(mode) } : {} });
    const page = await openPage();
    await page.goto(baseUrl);
    await page.waitForFunction(() => { try { return !!globalThis.__myco?.Camera?.main; } catch { return false; } }, null, { timeout: 0, polling: 500 });
    await page.evaluate(() => globalThis.__myco.SceneManager.whenReady());
    const applied = await page.evaluate(({ tierName, mode }) => {
      const m = globalThis.__myco;
      m.Time.timeScale = 0; // animated content holds still: runs compare frame for frame
      m.Graphics.quality = tierName;
      m.Graphics.upscaling = mode === "native" ? "nativeAA" : mode;
      return { tier: m.Graphics.quality, upscaling: m.Graphics.upscaling };
    }, { tierName, mode });
    log(`capture: ${mode} at tier ${applied.tier} (upscaling ${applied.upscaling})${label ? `, ${label}` : ""}`);
    // The first frames compile pipelines (a draw is skipped until its pipeline is ready): hold the first pose a while.
    const first = Math.max(0, c.at[0] - c.warm);
    await drive(page, Array.from({ length: c.settle }, () => pathPose(points, first, frames)));
    for (const f of c.at) {
      const poses = [];
      for (let k = Math.max(0, f - c.warm); k <= f + 1; k++) poses.push(pathPose(points, k, frames));
      const [a, b] = await drive(page, poses);
      for (const [k, data] of [[f, a], [f + 1, b]]) {
        const file = join(c.dir, `${tierName}-${mode}${label ? `-${label}` : ""}-f${k}.png`);
        writeFileSync(file, Buffer.from(data.split(",")[1], "base64"));
        written.push(file);
      }
      log(`capture: frame ${f} written`);
    }
    await page.close();
  }
  return written;
}
