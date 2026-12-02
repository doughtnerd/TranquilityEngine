import { expect, openEditor, test, type Page } from "./fixtures";

// "Bake footprint" on a WaterWake (ADR 0665): the meshes under the wake's node, projected straight down, are written
// as a grayscale PNG beside the scene, and the wake's footprint, size, offset and draft are set from it in one undo
// step. Baking over a footprint asks first, inline.

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => msg.type() === "error" && errors.push(msg.text()));
  return errors;
}

// A boat at the origin with a hull under it: a cube 1 m wide, 3 m long and 1 m tall, its bottom 0.75 m below the
// boat's origin (the waterline).
const SCENE = {
  format: "myco.scene@5",
  nodes: [
    { id: "camera", name: "Camera", components: [{ type: "engine.Transform", data: { position: [0, 6, -8], rotation: [0.28, 0, 0, 0.96] } }, { type: "engine.Camera", data: {} }] },
    { id: "boat", name: "Boat", components: [{ type: "engine.Transform", data: {} }, { type: "engine.WaterWake", data: {} }] },
    { id: "hull", name: "Hull", parent: "boat", components: [{ type: "engine.Transform", data: { position: [0, -0.25, 0], scale: [1, 1, 3] } }, { type: "engine.MeshRenderer", data: { mesh: "builtin:cube" } }] },
  ],
};

const card = (page: Page, name: string) => page.locator(".inspector-body .component", { has: page.locator("h3", { hasText: name }) });

/** The bytes the editor wrote at `path` in the test project: their length and first four. */
const written = (page: Page, path: string) =>
  page.evaluate((p) => {
    const v = (window as unknown as { testFolder: { read(path: string): unknown } }).testFolder.read(p);
    return v instanceof Uint8Array ? { length: v.length, head: Array.from(v.subarray(0, 4)) } : null;
  }, path);

test("Bake footprint writes the hull's footprint as a PNG and sets the wake's fields in one undo step", async ({ page }) => {
  const errors = trackErrors(page);
  await openEditor(page, { files: { "scenes/main.scene.json": JSON.stringify(SCENE) } });

  await page.locator('.tree .row[data-key="boat"]').click();
  const wake = card(page, "WaterWake");
  const bake = wake.getByLabel("Footprint bake");
  await expect(bake.getByRole("status")).toHaveText("No footprint: the hull presses an ellipse.");

  await bake.getByRole("button", { name: "Bake footprint" }).click();
  await expect(bake.getByRole("status")).toHaveText("Footprint: scenes/main.water/boat.footprint.png", { timeout: 15_000 });
  expect(await written(page, "scenes/main.water/boat.footprint.png")).toEqual({ length: expect.any(Number), head: [0x89, 0x50, 0x4e, 0x47] });
  await expect(page.locator(".status-bar .status-text")).toContainText(/Baked Boat's footprint/);

  // The fields: the hull's 1 × 3 m plus a 0.5 m margin each side, centred, 0.75 m deep.
  await expect(wake.getByRole("textbox", { name: "draft" })).toHaveValue("0.75");
  await expect(wake.getByRole("textbox", { name: "footprintSize x" })).toHaveValue("2");
  await expect(wake.getByRole("textbox", { name: "footprintSize y" })).toHaveValue("4");
  await expect(wake.getByRole("textbox", { name: "footprintOffset x" })).toHaveValue("0");

  // Baking again asks first; Cancel leaves everything as it was.
  await bake.getByRole("button", { name: "Bake footprint" }).click();
  await expect(bake.getByRole("status")).toHaveText(/Overwrite scenes\/main\.water\/boat\.footprint\.png/);
  await bake.getByRole("button", { name: "Cancel" }).click();
  await expect(bake.getByRole("status")).toHaveText("Footprint: scenes/main.water/boat.footprint.png");

  // One undo puts all four fields back.
  await page.keyboard.press("Control+z");
  await expect(bake.getByRole("status")).toHaveText("No footprint: the hull presses an ellipse.");
  await expect(wake.getByRole("textbox", { name: "draft" })).toHaveValue("0.6");
  await expect(wake.getByRole("textbox", { name: "footprintSize x" })).toHaveValue("3");

  expect(errors).toEqual([]);
});
