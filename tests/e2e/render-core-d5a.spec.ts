// Task D5a (CM3 wave 2): the core frame draws a baked scene's renderers with their lightmap atlases bound. A draw that
// names a texture which is not whole on the device is left out, so what this shows on a real device is that such draws
// are there: the harness's `lightmap3d` fixture is played, the lightmapped renderers are given a red emission (which
// neither the light nor a lightmap can hide), and the view turns red where they are, as it does on Babylon's frame. The
// renderer with no lightmap takes a green one, so the two are told apart. Nothing here looks at the
// lightmaps' own light: it is the harness's colour rows' to compare (task LM).
//
// Not here: a plugin with values and a texture, and the shadow of a material with code of its own. No public path of the
// engine turns either on yet (D5a's report), so their cases come with the first feature that does.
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

type Renderer = { mesh: string; setMaterialProperty(name: string, value: unknown): void };
type Myco = { Graphics: { renderCore: { frame: boolean } } };
const myco = "__myco";
const gameView = (page: Page) => page.locator("#game-view canvas").first();
const gpuComplaint = /GPUValidationError|validation error|\[Invalid |is invalid|WebGPU: /i;
const playFrames = (page: Page) => page.evaluate(() => (window as unknown as Hooks).playEngine?.world.time.frameCount ?? 0);

/** The fixture's saved files (its README aside): text as text, its atlases as their bytes. */
function fixtureFiles(): ProjectFiles {
  const root = join("tools", "render-core-frame", "fixtures", "lightmap3d");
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

async function framesOn(page: Page, n: number): Promise<void> {
  const at = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(at + n);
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
  await framesOn(page, 120); // the atlases are fetched and sent
}

/** The share of the game view one channel leads (by 1.4 times both others, above 100 of 255). */
async function shares(page: Page): Promise<{ red: number; green: number }> {
  const shot = await captureView(gameView(page)), d = shot.data;
  let red = 0, green = 0;
  for (let i = 0; i < d.length; i += shot.channels) {
    const r = d[i]!, g = d[i + 1]!, b = d[i + 2]!;
    if (r > 100 && r > 1.4 * g && r > 1.4 * b) red++;
    if (g > 100 && g > 1.4 * r && g > 1.4 * b) green++;
  }
  const n = shot.width * shot.height;
  return { red: red / n, green: green / n };
}

/** The renderers named give off red, and the one without a lightmap green; everything's albedo black. */
async function glow(page: Page): Promise<void> {
  await inLiveWorld(page, null, (w, tools) => {
    const m = tools.myco;
    type Node = NonNullable<typeof w>["root"];
    let found = 0;
    const walk = (n: Node): void => {
      if (["red-cube", "green-cube", "blue-sphere", "plain-cube"].includes(n.name)) {
        for (const r of n.getComponents<Renderer>(m.MeshRenderer)) {
          r.setMaterialProperty("color", m.Color.from("#000000"));
          r.setMaterialProperty("emission", m.Color.from(n.name === "plain-cube" ? "#00ff00" : "#ff0000"));
          found++;
        }
      }
      n.children.forEach(walk);
    };
    walk(w!.root);
    if (found !== 4) throw new Error(`${found} renderers of 4`);
  });
  await framesOn(page, 60);
}

test("a baked scene's renderers are drawn with their atlases bound, as Babylon draws them", async ({ page }) => {
  const errors: string[] = [], textures: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" || gpuComplaint.test(msg.text())) errors.push(msg.text());
    if (/couldn't load the texture/.test(msg.text())) textures.push(msg.text());
  });
  const seen: Record<string, Awaited<ReturnType<typeof shares>>> = {};
  for (const core of [false, true]) {
    if (core) await page.reload();
    await play(page, core);
    const before = await shares(page);
    await glow(page);
    const after = await shares(page), who = core ? "the core frame" : "Babylon";
    seen[who] = after;
    console.log(`[render-core-d5a] ${who}: red ${before.red.toFixed(4)} -> ${after.red.toFixed(4)}, green ${before.green.toFixed(4)} -> ${after.green.toFixed(4)}`);
    expect(after.red - before.red, `${who}: the lightmapped renderers are drawn`).toBeGreaterThan(0.01);
    expect(after.green - before.green, `${who}: the renderer with no lightmap is drawn`).toBeGreaterThan(0.003);
  }
  expect(errors).toEqual([]);
  expect(textures).toEqual([]);
  // the same three objects: their share within a third of Babylon's (its bloom and anti-aliasing differ)
  const [ours, theirs] = [seen["the core frame"]!.red, seen["Babylon"]!.red];
  expect(Math.abs(ours - theirs) / theirs, "the lightmapped renderers' share of the view").toBeLessThan(0.33);
});
