import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { expect, type Hooks, test, type Page, waitForEditor } from "./fixtures";
import { installFakeFolders, nextFolder } from "./fakeFolders";

// The rendering features of ADRs 0685–0689 switched on together in the 3D Playground: TAA and motion blur (0685),
// automatic exposure (0686), a light probe volume baked on load, screen-space reflections and GI (0687), an area light,
// PCSS and contact shadows (0688), a volumetric cloud layer and a terrain (0689). Their rules are unit-tested where they
// live; this spec is the one place their shaders compile and run on a GPU: every tier must keep drawing without an error.

test.describe.configure({ timeout: 120_000 });

const SAMPLE = "samples/playground3d";
function sampleFiles(dir = SAMPLE): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) Object.assign(out, sampleFiles(full));
    else if (name !== "sample.json") out[relative(SAMPLE, full).split(sep).join("/")] = readFileSync(full, "utf8");
  }
  return out;
}

type SceneNode = { id: string; name: string; components: { type: string; data: Record<string, unknown> }[] };

/** The playground's main scene with every feature on, plus the sky and terrain assets it names. */
function featureFiles(): Record<string, string> {
  const files = sampleFiles();
  const scene = JSON.parse(files["scenes/main.scene.json"]) as { nodes: SceneNode[] };
  const comp = (id: string, type: string) => scene.nodes.find((n) => n.id === id)!.components.find((c) => c.type === type)!.data;
  Object.assign(comp("camera", "engine.PostProcessing"), { motionBlur: true, screenSpaceReflections: true, screenSpaceGI: true, exposureMode: "automatic" });
  Object.assign(comp("sun", "engine.Light"), { shadowQuality: "pcss", contactShadows: true });
  Object.assign(comp("lamp", "engine.Light"), { contactShadows: true });
  const node = (id: string, position: number[], ...components: SceneNode["components"]): SceneNode => ({ id, name: id, components: [{ type: "engine.Transform", data: { position } }, ...components] });
  scene.nodes.push(
    node("areaLight", [0, 3, -3], { type: "engine.Light", data: { type: "area", width: 2, height: 1, intensity: 4, contactShadows: true } }),
    node("probes", [0, 2, 0], { type: "engine.LightProbeVolume", data: { size: [12, 4, 12], spacing: 3, refresh: "onLoad" } }),
    node("environment", [0, 0, 0], { type: "engine.Environment", data: { map: "asset:skies/volumetric.sky.json" } }),
    node("terrain", [0, -0.05, 30], { type: "engine.Terrain", data: { terrain: "asset:terrain/flat.terrain.json" } }),
  );
  files["scenes/main.scene.json"] = JSON.stringify(scene, null, 2);
  const sky = JSON.parse(files["skies/clear-day.sky.json"]) as { clouds: Record<string, unknown>[] };
  sky.clouds[0] = { ...sky.clouds[0], type: "volumetric", bottom: 1500, top: 4000, cloudType: 0.8, coverage: 0.5 };
  files["skies/volumetric.sky.json"] = JSON.stringify(sky, null, 2);
  files["terrain/flat.terrain.json"] = JSON.stringify(
    { format: "myco.terrain@1", size: [64, 64], height: 20, heightmap: "", splat: [], layers: [{ albedo: "", normal: "", mask: "", tiling: 4, tint: "#5a7a3a" }], triplanarAngle: 45 },
    null,
    2,
  );
  return files;
}

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => msg.type() === "error" && errors.push(msg.text()));
  return errors;
}

/** The editor's World has stepped `n` more frames: the scene view keeps drawing (a shader that fails to compile stops the frame graph). */
async function keepsDrawing(page: Page, n = 15): Promise<void> {
  const frames = await page.evaluate(() => (window as unknown as Hooks).engine!.world.time.frameCount);
  await expect.poll(() => page.evaluate(() => (window as unknown as Hooks).engine!.world.time.frameCount), { timeout: 30_000 }).toBeGreaterThan(frames + n);
}

test("every new rendering feature draws together on each tier without an error", { tag: "@slow" }, async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "folders open writably through File System Access in Chromium only");
  const errors = trackErrors(page);
  await installFakeFolders(page, { Playground: featureFiles() });
  await page.goto("/editor.html");
  await nextFolder(page, "Playground");
  await page.getByRole("dialog", { name: "Start" }).getByRole("button", { name: "Open Project…" }).click();
  await waitForEditor(page);
  await keepsDrawing(page); // High: TAA, SSR medium, SSGI low, contact shadows, PCSS, area lights, clouds
  for (const tier of ["Ultra", "Medium", "Low"]) {
    await page.getByRole("combobox", { name: "Quality", exact: true }).selectOption(tier);
    await keepsDrawing(page);
  }
  expect(errors).toEqual([]);
});
