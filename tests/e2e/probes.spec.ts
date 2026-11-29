import { readFileSync } from "node:fs";
import { expect, openEditor, requireWebGPU, test } from "./fixtures";

// Reflection probes (ADR 0054, 0110) on WebGPU, which validates what WebGL2 lets pass: a capture must not draw into a
// cube the captured meshes sample, and a bake must encode with WGSL. Which probe a mesh reflects is babylonProbes.test.ts's.

const PLAYGROUND = "samples/playground3d";
const read = (path: string) => readFileSync(`${PLAYGROUND}/${path}`, "utf8");
const scene = JSON.parse(read("scenes/skies.scene.json")) as { nodes: object[] };
scene.nodes.push({ id: "probe", name: "Probe", components: [{ type: "engine.Transform", data: { position: [0, 2, 0] } }, { type: "engine.ReflectionProbe", data: { size: [30, 30, 30] } }] });
const COPIED = ["skies/clear-day.sky.json", "materials/ground.material.json", "materials/metal.material.json"];
const files = { "scenes/probe.scene.json": JSON.stringify(scene), ...Object.fromEntries(COPIED.map((path) => [path, read(path)])) };

test("a probe captures the meshes that reflect it, and bakes to a file, without a WebGPU error", async ({ page, webgpu }) => {
  requireWebGPU(webgpu);
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (m) => /GPUValidationError|usage scope|synchronization scope|Unable to compile/.test(m.text()) && errors.push(m.text()));
  await openEditor(page, { files });
  const assets = page.locator(".assets");
  await assets.locator(".asset-folder", { hasText: /^scenes$/ }).dblclick();
  await assets.locator(".asset-tile").filter({ hasText: "probe.scene.json" }).dblclick();
  await expect(page.locator(".scene-name")).toContainText("probe");
  await page.locator(".hierarchy").getByText("Probe", { exact: true }).click();

  const section = page.getByLabel("Reflection probe bake");
  const bake = section.getByRole("button");
  await expect(bake).toBeEnabled();
  await bake.click();
  await expect(page.getByText("Baked Probe: scenes/probes/probe-Probe.env.")).toBeVisible({ timeout: 40_000 });
  await expect(bake).toHaveText("Bake");

  // Baking again writes the same file from a fresh capture, though the probe now shows its baked map.
  await bake.click();
  await expect(bake).toHaveText("Baking…");
  await expect(bake).toHaveText("Bake", { timeout: 40_000 });
  await expect(section.getByRole("alert")).toHaveCount(0);
  expect(errors).toEqual([]);
});
