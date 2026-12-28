// The core frame's hair, skin and eye materials, their geometry halves (task D18′; plan
// `docs/plans/2026-12-core-frame-cm3-wave2-briefs.md`). It needs a real WebGPU device: Chromium with a GPU. Written in
// the wave, run by the coordinator on the merged result.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, type Hooks, openEditor, type Page, type ProjectFiles, test } from "./fixtures";
import { inLiveWorld } from "./liveWorld";
import { captureView } from "./viewCapture";

// The reference harness's `hairskineye3d` fixture is played as the editor's test project, on Babylon's frame and on the
// core's, and each renderer is given overrides of its own shading model's values: the eyes a wide limbal ring of green
// (which only the eye's own surface code draws: the lit surface has no ring), the skin a blue base colour. The game
// view gains green and blue in both. The hair's strands (a red brown) show before and after. What the lights make of
// the three (hair's lobes, skin's scattering, the cornea's coat) differs until CM4, so the shares are compared loosely;
// the fixture's geometry set in the harness is the exact comparison. Everything goes through the public `myco` API
// (`Graphics.renderCore`, `MeshRenderer`, `Color`), the editor's Play button and captures of the game view.

test.describe.configure({ mode: "serial", timeout: 240_000 });

type Renderer = { material: unknown; setMaterialProperty(name: string, value: unknown): void };
type Myco = { Graphics: { renderCore: { frame: boolean } } };
const myco = "__myco";
const gameView = (page: Page) => page.locator("#game-view canvas").first();
const playFrames = (page: Page) => page.evaluate(() => (window as unknown as Hooks).playEngine?.world.time.frameCount ?? 0);

/** The fixture's saved files, its README aside: text as text, the PNGs as their bytes. */
function fixtureFiles(): ProjectFiles {
  const root = join("tools", "render-core-frame", "fixtures", "hairskineye3d");
  const files: ProjectFiles = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (entry !== "README.md") files[relative(root, path).split("\\").join("/")] = entry.endsWith(".json") ? readFileSync(path, "utf8") : new Uint8Array(readFileSync(path));
    }
  };
  walk(root);
  files["project.json"] = JSON.stringify({ ...JSON.parse(files["project.json"] as string), mainScene: "scenes/main.scene.json" });
  return files;
}

async function framesOn(page: Page, count: number): Promise<void> {
  const at = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(at + count);
}

async function playWith(page: Page, frame: boolean): Promise<void> {
  await openEditor(page, { files: fixtureFiles(), timeout: 120_000 });
  await page.evaluate(([k, frame]) => {
    (globalThis as unknown as Record<string, Myco>)[k].Graphics.renderCore.frame = frame;
    const button = [...document.querySelectorAll("button")].find((b) => /^Play the open scene/.test(b.title));
    if (!button) throw new Error("no Play button");
    button.click();
  }, [myco, frame] as const);
  await expect(page.getByRole("button", { name: "Stop", exact: true, description: /^Stop playing/ })).toBeVisible({ timeout: 120_000 });
  await framesOn(page, 120); // the textures and the models load
}

/** Overrides the two eyes' limbal ring and the two skins' base colour, on the played World's renderers. */
async function override(page: Page): Promise<void> {
  await inLiveWorld(page, null, (w, tools) => {
    const m = tools.myco;
    const under = (name: string): Set<Renderer> => {
      const node = w!.sceneNodes.flatMap((scene) => scene.children).find((n) => n.name === name);
      if (!node) throw new Error(`no ${name} in the scene`);
      return new Set(tools.componentsOf<Renderer>(node, m.MeshRenderer));
    };
    for (const name of ["eye-maps", "eye-plain"]) {
      for (const r of under(name)) {
        r.setMaterialProperty("limbalRingColor", m.Color.from("#00ff00"));
        r.setMaterialProperty("limbalRingWidth", 1);
      }
    }
    for (const name of ["skin-maps", "skin-plain"]) for (const r of under(name)) r.setMaterialProperty("color", m.Color.from("#1010ff"));
  });
  await framesOn(page, 60);
}

type Shares = { red: number; green: number; blue: number };

/** The share of the game view whose colour one channel leads (by 1.4 times both others, above 100 of 255). */
async function shares(page: Page): Promise<Shares> {
  const shot = await captureView(gameView(page));
  const d = shot.data;
  const led = [0, 0, 0];
  for (let i = 0; i < d.length; i += shot.channels) {
    for (let c = 0; c < 3; c++) {
      const v = d[i + c]!, a = d[i + ((c + 1) % 3)]!, b = d[i + ((c + 2) % 3)]!;
      if (v > 100 && v > 1.4 * a && v > 1.4 * b) led[c]!++;
    }
  }
  const n = shot.width * shot.height;
  return { red: led[0]! / n, green: led[1]! / n, blue: led[2]! / n };
}

test("hair, skin and eye materials draw their own surfaces in the core frame, and follow a renderer's overrides, as in Babylon's", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const seen: Record<string, Shares> = {};
  for (const frame of [false, true]) {
    if (frame) await page.reload();
    await playWith(page, frame);
    const before = await shares(page);
    await override(page);
    const after = await shares(page);
    const who = frame ? "the core frame" : "Babylon";
    seen[who] = after;
    console.log(`[render-core-d18] ${who}: red ${before.red.toFixed(4)} -> ${after.red.toFixed(4)}, green ${before.green.toFixed(4)} -> ${after.green.toFixed(4)}, blue ${before.blue.toFixed(4)} -> ${after.blue.toFixed(4)}`);
    expect(after.green - before.green, `${who}: the eyes' limbal ring shows`).toBeGreaterThan(0.001);
    expect(after.blue - before.blue, `${who}: the skin's colour shows`).toBeGreaterThan(0.005);
  }
  expect(errors).toEqual([]);
  // the ring covers the same part of the eye in both; the coat's highlight over it is Babylon's alone until CM4
  const ring = seen["the core frame"]!.green / seen["Babylon"]!.green;
  expect(ring, "the ring's size against Babylon's").toBeGreaterThan(0.5);
  expect(ring, "the ring's size against Babylon's").toBeLessThan(2);
});
