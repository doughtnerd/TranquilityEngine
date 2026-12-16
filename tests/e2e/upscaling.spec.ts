import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Hooks, openEditor, type Page, play, test } from "./fixtures";
import { captureView, pixelsChanged, type ViewCapture } from "./viewCapture";

// Temporal upscaling and dynamic resolution (ADR 0780), as a game sees them: the player's choice `Graphics.upscaling`
// and the renderer's `Graphics.frameStats` (internal and output sizes), both public `myco` API, and captures of the game
// view. The 3D Playground's camera is perspective, and its default tier (High) resolves with TAA, so it upscales:
// High's mode is Quality, with dynamic resolution between 0.5 and the mode's scale.
//
// - Each mode draws at its ratio of the output (FSR 2's: 1, 1.5, 1.7, 2, 3 per axis). With High's dynamic resolution
//   (floor 0.5) Performance and Ultra Performance are fixed (their scale is at or under the floor); Native AA, Quality and
//   Balanced move between the floor and the mode's scale.
// - The choice is saved for the player: an exported game restores it on its next start (@slow: it exports).
// - The upscaled image is close to native (a coarse capture comparison: SwiftShader's WebGL2 in CI).
// What the passes compute (Lanczos, locks, RCAS) is upscalerShaders.test.ts's; the controller's rules are
// dynamicResolution.test.ts's.

test.describe.configure({ timeout: 90_000 });

type UpscaleMode = "nativeAA" | "quality" | "balanced" | "performance" | "ultraPerformance";
const MODES: readonly UpscaleMode[] = ["nativeAA", "quality", "balanced", "performance", "ultraPerformance"];
/** Internal ÷ output per axis at each mode's top (ADR 0780 §1.2). */
const SCALE: Record<UpscaleMode, number> = { nativeAA: 1, quality: 1 / 1.5, balanced: 1 / 1.7, performance: 1 / 2, ultraPerformance: 1 / 3 };
/** The High tier's `dynamicResolutionMin`. */
const FLOOR = 0.5;

/** The stats the spec reads from `Graphics.frameStats`. */
interface Stats {
  internalWidth: number;
  internalHeight: number;
  outputWidth: number;
  outputHeight: number;
  scale: number;
  gpuMs: number;
  triangles: number;
  backend: string;
}

type MycoGraphics = { Graphics: { upscaling: UpscaleMode | null; frameStats: Stats } };

/** The running game's `Graphics.frameStats`, copied. */
const frameStats = (page: Page): Promise<Stats> =>
  page.evaluate(() => {
    const s = (globalThis as unknown as { __myco: MycoGraphics }).__myco.Graphics.frameStats;
    return { internalWidth: s.internalWidth, internalHeight: s.internalHeight, outputWidth: s.outputWidth, outputHeight: s.outputHeight, scale: s.scale, gpuMs: s.gpuMs, triangles: s.triangles, backend: s.backend };
  });

/** Set the player's upscaling choice (`Graphics.upscaling`; null follows the tier). */
const setUpscaling = (page: Page, mode: UpscaleMode | null) =>
  page.evaluate((m) => {
    (globalThis as unknown as { __myco: MycoGraphics }).__myco.Graphics.upscaling = m;
  }, mode);

const getUpscaling = (page: Page) => page.evaluate(() => (globalThis as unknown as { __myco?: MycoGraphics }).__myco?.Graphics.upscaling);

/** The internal size along one axis at `scale` (`render/upscaling.ts`'s `internalSize`: even pixels below 1). */
function internalAxis(output: number, scale: number): number {
  const o = Math.max(1, Math.round(output));
  if (!(scale < 1)) return o;
  return Math.min(o, Math.max(2, 2 * Math.round((o * scale) / 2)));
}

/** The internal width a mode may draw at under High's dynamic resolution: from the floor (or the mode, if lower) to the mode. */
function widthBounds(mode: UpscaleMode, output: number): [number, number] {
  const top = SCALE[mode];
  return [internalAxis(output, Math.min(FLOOR, top)), internalAxis(output, top)];
}

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  return errors;
}

const gameView = (page: Page) => page.locator("#game-view canvas").first();
const playFrames = (page: Page) => page.evaluate(() => (window as unknown as Hooks).playEngine?.world.time.frameCount ?? 0);

/** Wait until the play World has stepped `n` more frames. */
async function afterPlayFrames(page: Page, n: number): Promise<void> {
  const start = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(start + n);
}

/** Open the 3D Playground on High (the default tier: TAA) and play it until it draws. */
async function playPlayground(page: Page): Promise<void> {
  await openEditor(page, { sample: "playground3d" });
  await expect(page.getByRole("combobox", { name: "Quality", exact: true })).toHaveValue("High");
  await play(page);
  await expect.poll(async () => (await frameStats(page)).triangles, { timeout: 30_000 }).toBeGreaterThan(0);
}

/** Wait until the game draws `mode`: its internal width inside the mode's bounds (and the output's height ratio with it). */
async function drawsAt(page: Page, mode: UpscaleMode): Promise<Stats> {
  await setUpscaling(page, mode);
  await expect
    .poll(
      async () => {
        const s = await frameStats(page);
        const [lo, hi] = widthBounds(mode, s.outputWidth);
        return s.outputWidth > 0 && s.internalWidth >= lo && s.internalWidth <= hi;
      },
      { timeout: 30_000, message: `the game view draws at ${mode}'s internal size` },
    )
    .toBe(true);
  return frameStats(page);
}

test("each upscaling mode draws the game at its internal size of the output, without errors", async ({ page }) => {
  const errors = trackErrors(page);
  await playPlayground(page);
  const seen: Partial<Record<UpscaleMode, Stats>> = {};
  for (const mode of MODES) {
    const s = await drawsAt(page, mode);
    seen[mode] = s;
    // Both axes scale alike, and the output is the game view's drawing buffer whatever the mode.
    expect(s.internalWidth, mode).toBeLessThanOrEqual(s.outputWidth);
    expect(s.internalHeight, mode).toBeLessThanOrEqual(s.outputHeight);
    expect(Math.abs(s.internalHeight / s.outputHeight - s.internalWidth / s.outputWidth), mode).toBeLessThan(0.05);
    expect(s.scale, mode).toBeGreaterThan(0);
    expect(s.scale, mode).toBeLessThanOrEqual(SCALE[mode] + 1e-6);
    // It keeps drawing at that mode.
    await afterPlayFrames(page, 5);
    expect((await frameStats(page)).triangles, mode).toBeGreaterThan(0);
  }
  // Performance and Ultra Performance sit at or under High's floor, so their sizes are exact: half and a third.
  const perf = seen.performance!;
  expect(perf.internalWidth).toBe(internalAxis(perf.outputWidth, 0.5));
  expect(perf.internalHeight).toBe(internalAxis(perf.outputHeight, 0.5));
  const ultra = seen.ultraPerformance!;
  expect(ultra.internalWidth).toBe(internalAxis(ultra.outputWidth, 1 / 3));
  expect(ultra.internalWidth).toBeLessThan(perf.internalWidth);
  expect(perf.internalWidth).toBeLessThan(perf.outputWidth);
  // Back to the tier's own mode (Quality on High).
  await setUpscaling(page, null);
  await expect.poll(async () => (await frameStats(page)).internalWidth).toBeLessThanOrEqual(internalAxis(perf.outputWidth, SCALE.quality));
  expect(errors).toEqual([]);
});

test("dynamic resolution keeps the internal size between the tier's floor and the mode's scale", async ({ page }) => {
  const errors = trackErrors(page);
  await playPlayground(page);
  await drawsAt(page, "nativeAA"); // bounds 0.5 to 1: the widest range
  const scales: number[] = [];
  let stats = await frameStats(page);
  for (let i = 0; i < 20; i++) {
    await afterPlayFrames(page, 2);
    stats = await frameStats(page);
    scales.push(stats.scale);
    const [lo, hi] = widthBounds("nativeAA", stats.outputWidth);
    expect(stats.internalWidth).toBeGreaterThanOrEqual(lo);
    expect(stats.internalWidth).toBeLessThanOrEqual(hi);
    expect(stats.internalWidth).toBe(internalAxis(stats.outputWidth, stats.scale));
  }
  for (const s of scales) {
    expect(s).toBeGreaterThanOrEqual(FLOOR - 1e-6);
    expect(s).toBeLessThanOrEqual(1 + 1e-6);
  }
  // Without a GPU timer (SwiftShader's WebGL2) the controller steers by frame time, and the test's frame cap (10 fps
  // in play) is far over a 60 fps budget: the scale comes down from the top. With GPU time it may rightly stay there.
  if (!Number.isFinite(stats.gpuMs) && stats.backend === "webgl2") {
    await expect.poll(async () => (await frameStats(page)).scale, { timeout: 30_000 }).toBeLessThan(1);
  }
  expect(errors).toEqual([]);
});

/** The mean RGB difference per pixel of two same-size captures. */
function meanDifference(a: ViewCapture, b: ViewCapture): number {
  let sum = 0;
  for (let i = 0; i < a.data.length; i += a.channels) sum += Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
  return sum / (3 * a.width * a.height);
}

/** How many pixels of a capture differ from its top-left pixel: the view drew a scene, not a clear colour. */
function variedPixels(c: ViewCapture): number {
  let n = 0;
  for (let i = 0; i < c.data.length; i += c.channels) if (Math.abs(c.data[i] - c.data[0]) + Math.abs(c.data[i + 1] - c.data[1]) + Math.abs(c.data[i + 2] - c.data[2]) > 24) n++;
  return n;
}

test("upscaled output stays close to native", { tag: "@slow" }, async ({ page }) => {
  const errors = trackErrors(page);
  await playPlayground(page);
  // The bodies fall and settle in the first seconds; the particle system keeps moving (a small part of the view).
  await afterPlayFrames(page, 40);
  const view = gameView(page);
  /** A capture once `mode` has drawn long enough for its history to converge. */
  const at = async (mode: UpscaleMode) => {
    await drawsAt(page, mode);
    await afterPlayFrames(page, 20);
    return captureView(view);
  };
  const native = await at("nativeAA");
  const performance = await at("performance");
  const nativeAgain = await at("nativeAA");
  expect(variedPixels(native)).toBeGreaterThan((native.width * native.height) / 10);
  const pixels = native.width * native.height;
  // How far native is from itself a few dozen frames on (particles, a body still rolling): the noise floor.
  const noise = meanDifference(native, nativeAgain);
  // Performance reconstructs a quarter of the pixels; generous: SwiftShader, half device scale, a moving scene.
  expect(meanDifference(native, performance)).toBeLessThan(Math.max(12, noise * 3));
  expect(pixelsChanged(native, performance, 48)).toBeLessThan(pixels * 0.15);
  expect(errors).toEqual([]);
});

// --- The player's saved choice, in an exported game -------------------------------------------------------------------

interface Served {
  url: string;
  dir: string;
  server: ChildProcess;
}

/** Export a sample's web build and serve it (as export-capture.spec.ts does). */
function exportAndServe(sample: string): Promise<Served> {
  const dir = mkdtempSync(join(tmpdir(), `myco-upscaling-${sample}-`));
  const out = join(dir, "web");
  const result = spawnSync(process.execPath, ["src/export/cli.mjs", `samples/${sample}`, "--out", out, "--no-audio-convert"], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`export of ${sample} failed:\n${result.stdout}\n${result.stderr}`);
  const server = spawn(process.execPath, [join(out, "serve.mjs"), "0"], { stdio: ["ignore", "pipe", "inherit"] });
  return new Promise((resolve, reject) => {
    let text = "";
    server.stdout!.on("data", (chunk: Buffer) => {
      text += chunk.toString();
      const match = /http:\/\/[\d.]+:\d+\//.exec(text);
      if (match) resolve({ url: match[0], dir, server });
    });
    server.on("exit", (code) => reject(new Error(`serve.mjs exited (${code}): ${text}`)));
  });
}

test.describe("an exported game", { tag: "@slow" }, () => {
  test.describe.configure({ mode: "serial" });
  let served: Served | undefined;
  test.beforeAll(async () => void (served = await exportAndServe("playground3d")));
  test.afterAll(() => {
    served?.server.kill();
    if (served) rmSync(served.dir, { recursive: true, force: true });
  });

  /** The game has started and drawn. */
  const started = async (page: Page) => {
    await expect.poll(() => page.evaluate(() => Boolean((window as unknown as Hooks).engine)), { timeout: 30_000 }).toBe(true);
    await expect.poll(async () => (await frameStats(page)).triangles, { timeout: 30_000 }).toBeGreaterThan(0);
  };

  test("restores the player's upscaling choice on its next start, and following the tier again sticks too", async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto(served!.url);
    await started(page);
    expect(await getUpscaling(page)).toBeNull(); // follows the tier until the player picks
    await setUpscaling(page, "performance");
    await expect.poll(async () => (await frameStats(page)).internalWidth).toBe(internalAxis((await frameStats(page)).outputWidth, 0.5));

    // The choice is saved as it is made; the next start applies it before the first frame.
    await page.reload();
    await started(page);
    expect(await getUpscaling(page)).toBe("performance");
    const s = await frameStats(page);
    expect(s.internalWidth).toBe(internalAxis(s.outputWidth, 0.5));
    expect(s.internalHeight).toBe(internalAxis(s.outputHeight, 0.5));

    await setUpscaling(page, null);
    await page.reload();
    await started(page);
    expect(await getUpscaling(page)).toBeNull();
    expect(errors).toEqual([]);
  });
});
