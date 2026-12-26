// Task D24 (CM3 wave 1): the core frame draws static blocks, HLOD proxies, instanced renderers and the LOD crossfade.
// Each fixture of the reference harness (`tools/render-core-frame/fixtures/`: `static3d`, streamed cells and their
// HLOD proxies; `instances3d`, groups of renderers drawn as instances; `impostor3d`, whose crossfade station fades
// between levels) is opened as the editor's test project from its saved files and played twice, once on Babylon's
// path and once with `Graphics.renderCore.frame` on, its clock stopped; the core's frame must draw (triangles), be
// free of errors and WebGPU complaints, and its picture is measured against Babylon's by the proof's picture measure,
// recorded as an annotation (the core's crossfade dithers by the engine's rule; a proxy's baked atlases are not bound
// yet, so `static3d`'s far field may differ there).
//
// Everything goes through the public `myco` API (`Graphics.renderCore`, `Graphics.frameStats`, `Time.timeScale`), the
// editor's Play button, the page's console and captures. It needs a real WebGPU device: Chromium with a GPU. Written
// in the worktree of task D24 and never run there (its brief: parallel agents run no Playwright); the coordinator runs
// it on the merged result.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, type Hooks, openEditor, type Page, type ProjectFiles, test } from "./fixtures";
import { captureView, type ViewCapture } from "./viewCapture";
import { compareImages, isBlank } from "../../tools/render-core-proof/picture.mjs";

test.describe.configure({ mode: "serial", timeout: 300_000 });

type Stats = { drawCalls: number; triangles: number };
type Myco = { Graphics: { renderCore: { frame: boolean }; frameStats: Stats; deviceState: string }; Time: { timeScale: number } };
const myco = "__myco";
const gameView = (page: Page) => page.locator("#game-view canvas").first();
const gpuComplaint = /GPUValidationError|validation error|\[Invalid |is invalid|WebGPU: /i;

/** A fixture's saved files (its README aside), as the editor's test project takes them, its scene the one opened. */
function fixtureFiles(name: string): ProjectFiles {
  const root = join("tools", "render-core-frame", "fixtures", name);
  const files: ProjectFiles = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (entry !== "README.md") {
        const name = relative(root, path).split("\\").join("/");
        // text files as text; the rest (a fixture's PNG atlases) as their bytes
        files[name] = /\.(json|obj|mtl|md)$/.test(entry) ? readFileSync(path, "utf8") : new Uint8Array(readFileSync(path));
      }
    }
  };
  walk(root);
  const project = JSON.parse(files["project.json"] as string) as Record<string, unknown>;
  files["project.json"] = JSON.stringify({ ...project, mainScene: (project.mainScene as string | undefined) ?? "scenes/main.scene.json" });
  return files;
}

/** The page's errors and WebGPU complaints. */
function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" || gpuComplaint.test(msg.text())) errors.push(msg.text());
  });
  return errors;
}

const playFrames = (page: Page) => page.evaluate(() => (window as unknown as Hooks).playEngine?.world.time.frameCount ?? 0);
const stats = (page: Page) => page.evaluate((k) => ({ ...(globalThis as unknown as Record<string, Myco>)[k].Graphics.frameStats }), myco);

/** Opens `fixture`, sets the core frame (`core`) and presses Play; waits 120 frames (the cells stream, the proxies decode). */
async function playFixture(page: Page, fixture: string, core: boolean): Promise<void> {
  await openEditor(page, { files: fixtureFiles(fixture), viewport: { width: 1600, height: 1000 }, timeout: 120_000 });
  await page.evaluate(
    ([k, core]) => {
      (globalThis as unknown as Record<string, Myco>)[k as string].Graphics.renderCore.frame = core as boolean;
      const button = [...document.querySelectorAll("button")].find((b) => /^Play the open scene/.test(b.title));
      if (!button) throw new Error("no Play button");
      button.click();
    },
    [myco, core] as const,
  );
  await expect(page.getByRole("button", { name: "Stop", exact: true, description: /^Stop playing/ })).toBeVisible({ timeout: 120_000 });
  const start = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(start + 120);
}

/** The clock stopped, 60 more frames, then the frame's draws and a capture of the game view. */
async function stoppedFrame(page: Page): Promise<{ stats: Stats; shot: ViewCapture }> {
  await page.evaluate((k) => void ((globalThis as unknown as Record<string, Myco>)[k].Time.timeScale = 0), myco);
  const at = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 60_000 }).toBeGreaterThanOrEqual(at + 60);
  return { stats: await stats(page), shot: await captureView(gameView(page)) };
}

for (const fixture of ["static3d", "instances3d", "impostor3d"] as const) {
  test(`${fixture}: the core frame draws what task D24 makes drawable`, async ({ browser }) => {
    const babylon = await browser.newPage();
    const core = await browser.newPage();
    try {
      const babylonErrors = watch(babylon);
      await playFixture(babylon, fixture, false);
      const control = await stoppedFrame(babylon);
      expect(babylonErrors).toEqual([]);
      await babylon.close();

      const coreErrors = watch(core);
      await playFixture(core, fixture, true);
      const drawn = await stoppedFrame(core);
      expect(coreErrors).toEqual([]);
      expect(await core.evaluate((k) => (globalThis as unknown as Record<string, Myco>)[k].Graphics.deviceState, myco)).toBe("ready");
      expect(drawn.stats.triangles, "the core frame draws the fixture").toBeGreaterThan(0);
      expect(isBlank(drawn.shot), "the core's capture is one flat colour").toBe(false);
      const vs = compareImages(control.shot, drawn.shot);
      const numbers = `core against Babylon: ${vs.mae.toFixed(4)} levels, ${(vs.share * 100).toFixed(3)} % over 8; draws ${drawn.stats.drawCalls} against ${control.stats.drawCalls}`;
      test.info().annotations.push({ type: "picture", description: numbers });
      console.log(`[render-core-d24] ${fixture}: ${numbers}`);
    } finally {
      if (!babylon.isClosed()) await babylon.close();
      await core.close();
    }
  });
}
