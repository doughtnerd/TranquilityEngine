// Task FX8 (CM3, fix round 2; finding P3): a texture's colour in the core frame is its file's, whatever its alpha. The
// harness's fixture `straightalpha3d` is played: opaque cards whose textures have a colour under an alpha of 0, each
// above a twin with the same colour and an alpha of 255. Each card's colour in the capture is its twin's, and the
// emissive one's is the file's own (200, 100, 50); decoded through a 2D canvas the upper cards were black. The same on
// Babylon's frame is the control.
//
// Everything goes through the public `myco` API, the editor's Play button, the page's console and captures. It needs a
// real WebGPU device: Chromium with a GPU. Written in the wave and never run there; the coordinator runs it on the
// merged result.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, type Hooks, openEditor, type Page, type ProjectFiles, test } from "./fixtures";
import { inLiveWorld } from "./liveWorld";
import { captureView } from "./viewCapture";

test.describe.configure({ mode: "serial", timeout: 300_000 });

type Rgb = [number, number, number];
type Myco = { Graphics: { renderCore: { frame: boolean } } };
const myco = "__myco";
const COLUMNS = ["unlit", "emission", "normal", "metal"] as const;
const gameView = (page: Page) => page.locator("#game-view canvas").first();
const gpuComplaint = /GPUValidationError|validation error|\[Invalid |is invalid|WebGPU: /i;
const playFrames = (page: Page) => page.evaluate(() => (window as unknown as Hooks).playEngine?.world.time.frameCount ?? 0);

/** The fixture's saved files (its README aside): text as text, its textures as their bytes. */
function fixtureFiles(): ProjectFiles {
  const root = join("tools", "render-core-frame", "fixtures", "straightalpha3d");
  const files: ProjectFiles = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (entry !== "README.md") files[relative(root, path).split("\\").join("/")] = entry.endsWith(".json") ? readFileSync(path, "utf8") : new Uint8Array(readFileSync(path));
    }
  };
  walk(root);
  const project = JSON.parse(files["project.json"] as string) as Record<string, unknown>;
  files["project.json"] = JSON.stringify({ ...project, mainScene: "scenes/main.scene.json" });
  return files;
}

async function play(page: Page, core: boolean): Promise<void> {
  await openEditor(page, { files: fixtureFiles(), timeout: 120_000 });
  await page.evaluate(
    ([k, core]) => {
      (globalThis as unknown as Record<string, Myco>)[k].Graphics.renderCore.frame = core;
      const button = [...document.querySelectorAll("button")].find((b) => /^Play the open scene/.test(b.title));
      if (!button) throw new Error("no Play button");
      button.click();
    },
    [myco, core] as const,
  );
  await expect(page.getByRole("button", { name: "Stop", exact: true, description: /^Stop playing/ })).toBeVisible({ timeout: 120_000 });
  const at = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(at + 120); // the textures are fetched and sent
}

/** Where each card's middle is in the view, as shares of its width and height from the top left. */
function cards(page: Page): Promise<Record<string, [number, number]>> {
  return inLiveWorld(page, null, (w, tools) => {
    type Point = { x: number; y: number };
    type Camera = { worldToScreenPoint(p: unknown): Point; viewportPointToRay(p: unknown): { at(d: number): unknown } };
    const { Camera, Vector2 } = tools.myco;
    const camera = Camera.main as Camera;
    // the middle of the view in the camera's own pixels
    const middle = camera.worldToScreenPoint(camera.viewportPointToRay(new Vector2(0.5, 0.5)).at(5));
    const out: Record<string, [number, number]> = {};
    for (const node of w!.sceneNodes.flatMap((scene) => scene.children)) {
      if (!/-(hidden|shown)$/.test(node.name)) continue;
      const p = camera.worldToScreenPoint(node.transform!.position);
      out[node.name] = [p.x / (2 * middle.x), p.y / (2 * middle.y)];
    }
    return out;
  });
}

/** The mean colour of each card's middle: 9 × 9 pixels of the capture. */
async function colours(page: Page): Promise<Record<string, Rgb>> {
  const at = await cards(page), shot = await captureView(gameView(page));
  const out: Record<string, Rgb> = {};
  for (const [name, [u, v]] of Object.entries(at)) {
    const cx = Math.round(u * shot.width), cy = Math.round(v * shot.height), sum: Rgb = [0, 0, 0];
    for (let y = cy - 4; y <= cy + 4; y++) for (let x = cx - 4; x <= cx + 4; x++) for (let c = 0; c < 3; c++) sum[c]! += shot.data[(y * shot.width + x) * shot.channels + c]! / 81;
    out[name] = sum.map(Math.round) as Rgb;
  }
  return out;
}

const apart = (a: Rgb, b: Rgb): number => Math.max(...a.map((v, c) => Math.abs(v - b[c]!)));

test("a texture's colour under an alpha of 0 is drawn on an opaque surface, as its opaque twin's is", async ({ page }) => {
  const errors: string[] = [], textures: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" || gpuComplaint.test(msg.text())) errors.push(msg.text());
    if (/couldn't load the texture|was rounded by its alpha/.test(msg.text())) textures.push(msg.text());
  });
  for (const core of [false, true]) {
    if (core) await page.reload();
    await play(page, core);
    const seen = await colours(page), who = core ? "the core frame" : "Babylon";
    expect(Object.keys(seen)).toHaveLength(2 * COLUMNS.length);
    for (const c of COLUMNS) console.log(`[render-core-fx8] ${who}: ${c} hidden ${seen[`${c}-hidden`]!.join(",")} shown ${seen[`${c}-shown`]!.join(",")}`);
    // light falls a little differently on the two rows, so twins are close, not equal
    for (const c of COLUMNS) expect(apart(seen[`${c}-hidden`]!, seen[`${c}-shown`]!), `${who}: ${c}, the card and its twin`).toBeLessThanOrEqual(16);
    expect(Math.max(...seen["unlit-hidden"]!), `${who}: the unlit card is not black`).toBeGreaterThan(80);
    // black but for its emission: the file's colour, and the little a rough black surface reflects
    expect(apart(seen["emission-hidden"]!, [200, 100, 50]), `${who}: the emission is the file's colour`).toBeLessThanOrEqual(24);
  }
  expect(errors).toEqual([]);
  expect(textures).toEqual([]);
});
