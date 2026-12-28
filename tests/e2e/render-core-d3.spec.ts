// Task D3′ (CM3 wave 2): the core frame draws a model's vertex colours. The reference harness's fixture
// `tools/render-core-frame/fixtures/vertexcolour3d` (balls coloured by COLOR_0 alone, plain, stretched, mirrored and
// instanced; with tangents and a normal map; as a cutout) is opened as the editor's test project and played twice, on
// Babylon's path and with `Graphics.renderCore.frame` on. In each, the pixels one colour channel leads are counted;
// then every ball's mesh is changed to the built-in sphere, which has no colours, and they are counted again: the
// colours must go with the mesh, and before that the two renderers must show about as much of each.
//
// Everything goes through the public `myco` API, the editor's Play button, the page's console and captures. It needs a
// real WebGPU device: Chromium with a GPU. Written in the worktree of task D3′ and never run there (its brief: parallel
// agents run no Playwright); the coordinator runs it on the merged result.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, type Hooks, openEditor, type Page, type ProjectFiles, test } from "./fixtures";
import { inLiveWorld } from "./liveWorld";
import { captureView } from "./viewCapture";

test.describe.configure({ mode: "serial", timeout: 300_000 });

type Myco = { Graphics: { renderCore: { frame: boolean }; deviceState: string } };
type Shares = { red: number; green: number; blue: number };
const myco = "__myco";
const gameView = (page: Page) => page.locator("#game-view canvas").first();
const gpuComplaint = /GPUValidationError|validation error|\[Invalid |is invalid|WebGPU: /i;
const playFrames = (page: Page) => page.evaluate(() => (window as unknown as Hooks).playEngine?.world.time.frameCount ?? 0);

/** The fixture's saved files (its README aside), as the editor's test project takes them, its scene the one opened. */
function fixtureFiles(): ProjectFiles {
  const root = join("tools", "render-core-frame", "fixtures", "vertexcolour3d");
  const files: ProjectFiles = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      // text files as text; the rest (the models and their images) as their bytes
      else if (entry !== "README.md") files[relative(root, path).split("\\").join("/")] = entry.endsWith(".json") ? readFileSync(path, "utf8") : new Uint8Array(readFileSync(path));
    }
  };
  walk(root);
  files["project.json"] = JSON.stringify({ ...(JSON.parse(files["project.json"] as string) as object), mainScene: "scenes/main.scene.json" });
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

async function framesPass(page: Page, frames: number): Promise<void> {
  const at = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(at + frames);
}

async function play(page: Page, core: boolean): Promise<void> {
  await openEditor(page, { files: fixtureFiles(), viewport: { width: 1600, height: 1000 }, timeout: 120_000 });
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
  await framesPass(page, 120); // the models load, their textures decode
}

/** Every ball's mesh becomes the built-in sphere (no colours, the default white material). Returns how many there were. */
async function uncolour(page: Page): Promise<number> {
  const changed = await inLiveWorld(page, null, (w, tools) => {
    type Renderer = { mesh: string };
    const all = new Set<Renderer>();
    for (const n of w!.sceneNodes) for (const r of tools.componentsOf<Renderer>(n, tools.myco.MeshRenderer)) if (r.mesh.startsWith("models/")) all.add(r); // a reference reads without its "asset:"
    for (const r of all) r.mesh = "builtin:sphere";
    return all.size;
  });
  await framesPass(page, 60);
  return changed;
}

/** The share of the game view whose colour one channel leads (by 1.4 times both others, above 60 of 255). */
async function shares(page: Page): Promise<Shares> {
  const shot = await captureView(gameView(page));
  const led = [0, 0, 0];
  for (let i = 0; i < shot.data.length; i += shot.channels) {
    for (let c = 0; c < 3; c++) {
      const v = shot.data[i + c]!;
      if (v > 60 && v > 1.4 * shot.data[i + ((c + 1) % 3)]! && v > 1.4 * shot.data[i + ((c + 2) % 3)]!) led[c]!++;
    }
  }
  const n = shot.width * shot.height;
  return { red: led[0]! / n, green: led[1]! / n, blue: led[2]! / n };
}

test("a model's vertex colours draw in the core frame as Babylon draws them, and go with the mesh", async ({ page }) => {
  const errors = watch(page);
  const seen: Shares[] = [];
  for (const core of [false, true]) {
    if (core) await page.reload();
    await play(page, core);
    const before = await shares(page);
    expect(await uncolour(page)).toBe(17);
    const after = await shares(page);
    const who = core ? "the core frame" : "Babylon";
    const line = (["red", "green", "blue"] as const).map((c) => `${c} ${before[c].toFixed(4)} -> ${after[c].toFixed(4)}`).join(", ");
    console.log(`[render-core-d3] ${who}: ${line}`);
    for (const c of ["red", "green", "blue"] as const) expect(before[c] - after[c], `${who}: ${c} goes with the coloured meshes`).toBeGreaterThan(0.002);
    seen.push(before);
  }
  expect(await page.evaluate((k) => (globalThis as unknown as Record<string, Myco>)[k].Graphics.deviceState, myco)).toBe("ready");
  expect(errors).toEqual([]);
  for (const c of ["red", "green", "blue"] as const) {
    expect(seen[1]![c] / seen[0]![c], `${c}: the core's share against Babylon's`).toBeGreaterThan(0.75);
    expect(seen[1]![c] / seen[0]![c], `${c}: the core's share against Babylon's`).toBeLessThan(1.33);
  }
});
