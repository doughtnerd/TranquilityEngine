// Tasks W12a and W12b (CM3 waves 1 to 3): the core frame in a worker draws what the page's core frame draws. Each
// fixture of the reference harness (`tools/render-core-frame/fixtures/`: `instances3d`, groups of renderers drawn as
// instances; `static3d`, static blocks; `graph3d`, a lit shader graph registered with the core; `clusters3d`, a mesh
// drawn by clusters, its pages streamed; `lightmap3d`, a baked scene and its atlases) is opened as the editor's test project from its saved files, played with
// `Graphics.renderCore.frame` on, once with `Graphics.renderCore.worker` off and once on, its clock stopped, and the
// two frames compared: the same draws (`Graphics.frameStats.drawCalls` and `triangles`, which the worker's answers
// carry, task S1), and the worker's picture against the page's by the proof's picture measure, recorded as an
// annotation.
//
// Everything goes through the public `myco` API (`Graphics.renderCore`, `Graphics.frameStats`, `Time.timeScale`), the
// editor's Play button, the page's and its workers' consoles, the page's list of workers and captures. It needs a real
// WebGPU device: Chromium with a GPU. Written in the worktree of task W12a and never run there (its brief: parallel
// agents run no Playwright); the coordinator runs it on the merged result.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, type Hooks, openEditor, type Page, type ProjectFiles, test } from "./fixtures";
import { captureView, type ViewCapture } from "./viewCapture";
import { compareImages, isBlank } from "../../tools/render-core-proof/picture.mjs";

test.describe.configure({ mode: "serial", timeout: 300_000 });

type Stats = { drawCalls: number; triangles: number };
type Myco = { Graphics: { renderCore: { frame: boolean; worker: boolean }; frameStats: Stats; deviceState: string }; Time: { timeScale: number } };
const myco = "__myco";
const gameView = (page: Page) => page.locator("#game-view canvas").first();
/** What Chrome says on the console, as a warning, when a WebGPU call fails validation. */
const gpuComplaint = /GPUValidationError|validation error|\[Invalid |is invalid|WebGPU: /i;

/** A fixture's saved files (its README aside), as the editor's test project takes them, its scene the one opened. */
function fixtureFiles(name: string): ProjectFiles {
  const root = join("tools", "render-core-frame", "fixtures", name);
  const files: ProjectFiles = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (entry !== "README.md") files[relative(root, path).split("\\").join("/")] = entry.endsWith(".png") ? new Uint8Array(readFileSync(path)) : readFileSync(path, "utf8");
    }
  };
  walk(root);
  const project = JSON.parse(files["project.json"] as string) as Record<string, unknown>;
  files["project.json"] = JSON.stringify({ ...project, mainScene: "scenes/main.scene.json" });
  return files;
}

/** The page's and its workers' errors and WebGPU complaints. */
function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const listen = (msg: { type(): string; text(): string }) => {
    if (msg.type() === "error" || gpuComplaint.test(msg.text())) errors.push(msg.text());
  };
  page.on("console", listen);
  page.on("worker", (worker) => worker.on("console", listen));
  return errors;
}

const playFrames = (page: Page) => page.evaluate(() => (window as unknown as Hooks).playEngine?.world.time.frameCount ?? 0);
const stats = (page: Page) => page.evaluate((k) => ({ ...(globalThis as unknown as Record<string, Myco>)[k].Graphics.frameStats }), myco);

/** Opens `fixture`, turns the core frame on (and the worker with `worker`) and presses Play in one task of the page; waits 120 frames. */
async function playFixture(page: Page, fixture: string, worker: boolean): Promise<void> {
  await openEditor(page, { files: fixtureFiles(fixture), viewport: { width: 1600, height: 1000 }, timeout: 120_000 });
  await page.evaluate(
    ([k, worker]) => {
      const graphics = (globalThis as unknown as Record<string, Myco>)[k as string].Graphics;
      graphics.renderCore.frame = true;
      graphics.renderCore.worker = worker as boolean;
      const button = [...document.querySelectorAll("button")].find((b) => /^Play the open scene/.test(b.title));
      if (!button) throw new Error("no Play button");
      button.click();
    },
    [myco, worker] as const,
  );
  await expect(page.getByRole("button", { name: "Stop", exact: true, description: /^Stop playing/ })).toBeVisible({ timeout: 120_000 });
  const start = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(start + 120);
}

/** The clock stopped, 60 more frames, then the frame's draws and two captures of the game view 30 frames apart. */
async function stoppedFrame(page: Page): Promise<{ stats: Stats; shots: ViewCapture[] }> {
  await page.evaluate((k) => void ((globalThis as unknown as Record<string, Myco>)[k].Time.timeScale = 0), myco);
  const after = async (n: number) => {
    const at = await playFrames(page);
    await expect.poll(() => playFrames(page), { timeout: 60_000 }).toBeGreaterThanOrEqual(at + n);
  };
  await after(60);
  const s = await stats(page);
  const first = await captureView(gameView(page));
  await after(30);
  return { stats: s, shots: [first, await captureView(gameView(page))] };
}

for (const fixture of ["instances3d", "static3d", "graph3d", "clusters3d", "lightmap3d"] as const) {
  test(`${fixture}: the core frame in a worker draws the frame the page's core frame draws`, async ({ browser }) => {
    const onPage = await browser.newPage();
    const inWorker = await browser.newPage();
    try {
      // The page's core frame: the control.
      const pageErrors = watch(onPage);
      await playFixture(onPage, fixture, false);
      const control = await stoppedFrame(onPage);
      expect(pageErrors).toEqual([]);
      expect(control.stats.triangles, "the page's core frame draws the fixture").toBeGreaterThan(0);
      await onPage.close();

      // The worker's.
      const workerErrors = watch(inWorker);
      await playFixture(inWorker, fixture, true);
      await expect.poll(() => inWorker.workers().length, { timeout: 60_000 }).toBeGreaterThan(0);
      const drawn = await stoppedFrame(inWorker);
      expect(workerErrors).toEqual([]);
      expect(await inWorker.evaluate((k) => (globalThis as unknown as Record<string, Myco>)[k].Graphics.deviceState, myco)).toBe("ready");

      for (const shot of [...control.shots, ...drawn.shots]) expect(isBlank(shot), "a capture is one flat colour").toBe(false);
      // The same draws: the worker's core planned and drew the World the page's packets described.
      expect(drawn.stats.drawCalls).toBe(control.stats.drawCalls);
      expect(drawn.stats.triangles).toBe(control.stats.triangles);
      // The pictures, recorded: the worker's against the page's, and each against itself (its clock stopped).
      const vs = compareImages(control.shots[1]!, drawn.shots[1]!);
      const self = [compareImages(control.shots[0]!, control.shots[1]!), compareImages(drawn.shots[0]!, drawn.shots[1]!)];
      const numbers = `worker against page: ${vs.mae.toFixed(4)} levels, ${(vs.share * 100).toFixed(3)} % over 8; page against itself ${self[0]!.mae.toFixed(4)}, worker against itself ${self[1]!.mae.toFixed(4)}`;
      test.info().annotations.push({ type: "picture", description: numbers });
      console.log(`[render-core-w12a] ${fixture}: ${numbers}`);
    } finally {
      if (!onPage.isClosed()) await onPage.close();
      await inWorker.close();
    }
  });
}
