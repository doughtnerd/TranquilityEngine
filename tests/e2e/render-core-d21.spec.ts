// The core frame's materials, the rest of the library (task D21′; plan `docs/plans/2026-12-core-frame-cm3-wave1-briefs.md`).
// It needs a real WebGPU device: Chromium with a GPU. Written in the wave, run by the coordinator on the merged result.
import { expect, type Hooks, openEditor, type Page, test } from "./fixtures";
import { captureView, pixelsNear } from "./viewCapture";

// A renderer's property overrides, its slot overrides and its script Material instance reach the core frame's rows
// (`render/core/frame/materialRows.ts`), as they reach Babylon's copies: with the switch on, every renderer of the
// played scene is given an emissive override of pure red (an emission the light cannot hide), and the game view turns
// red where they are; a slot override of green on one of them wins over it; and a Material instance of blue on another
// draws blue. The same with the switch off is the control (Babylon's copies draw the same colours). Everything goes
// through the public `myco` API (`Graphics.renderCore`, `GameObject`, `MeshRenderer`, `Material`, `Color`), the
// editor's Play button and captures of the game view.

test.describe.configure({ mode: "serial", timeout: 240_000 });

type Renderer = { setMaterialProperty(name: string, value: unknown, slot?: number): void; getMaterialInstance(slot: number): { setColor(name: string, c: unknown): void } };
type Myco = {
  Graphics: { renderCore: { frame: boolean } };
  GameObject: { findObjectsOfType(type: unknown): Renderer[] };
  MeshRenderer: unknown;
  Color: { from(hex: string): unknown };
};
const myco = "__myco";
const gameView = (page: Page) => page.locator("#game-view canvas").first();
const playFrames = (page: Page) => page.evaluate(() => (window as unknown as Hooks).playEngine?.world.time.frameCount ?? 0);

async function playWith(page: Page, frame: boolean): Promise<void> {
  await openEditor(page, { sample: "playground3d", timeout: 120_000 });
  await page.evaluate(([k, frame]) => {
    (globalThis as unknown as Record<string, Myco>)[k].Graphics.renderCore.frame = frame;
    const button = [...document.querySelectorAll("button")].find((b) => /^Play the open scene/.test(b.title));
    if (!button) throw new Error("no Play button");
    button.click();
  }, [myco, frame] as const);
  await expect(page.getByRole("button", { name: "Stop", exact: true, description: /^Stop playing/ })).toBeVisible({ timeout: 120_000 });
  const start = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(start + 60);
}

/** Overrides every renderer's emission (red, its albedo black), then one slot (green) and one instance (blue). */
async function override(page: Page): Promise<void> {
  await page.evaluate((k) => {
    const m = (globalThis as unknown as Record<string, Myco>)[k];
    const all = m.GameObject.findObjectsOfType(m.MeshRenderer);
    if (all.length < 3) throw new Error("the sample has fewer than three renderers");
    for (const r of all) {
      r.setMaterialProperty("color", m.Color.from("#000000"));
      r.setMaterialProperty("emission", m.Color.from("#ff0000"));
    }
    all[0]!.setMaterialProperty("emission", [0, 1, 0], 0); // a slot's own override: linear green
    const blue = all[1]!.getMaterialInstance(0);
    blue.setColor("color", m.Color.from("#000000"));
    blue.setColor("emission", m.Color.from("#0000ff"));
  }, myco);
  const at = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 60_000 }).toBeGreaterThanOrEqual(at + 30);
}

/** The share of the game view near each pure colour. */
async function shares(page: Page): Promise<{ red: number; green: number; blue: number }> {
  const shot = await captureView(gameView(page));
  const n = shot.width * shot.height;
  return { red: pixelsNear(shot, [255, 0, 0], 40) / n, green: pixelsNear(shot, [0, 255, 0], 40) / n, blue: pixelsNear(shot, [0, 0, 255], 40) / n };
}

test("a renderer's overrides, its slot overrides and its Material instance draw in the core frame as Babylon draws them", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  await playWith(page, false);
  await override(page);
  const babylon = await shares(page);
  expect(babylon.red).toBeGreaterThan(0.01); // the control: the overrides show in Babylon's frame

  await page.reload();
  await playWith(page, true);
  await override(page);
  const core = await shares(page);
  expect(errors).toEqual([]);
  for (const c of ["red", "green", "blue"] as const) {
    expect(core[c], c).toBeGreaterThan(0);
    // the same objects, the same colours: shares within a few points of Babylon's (anti-aliasing and bloom differ)
    expect(Math.abs(core[c] - babylon[c]), c).toBeLessThan(0.05);
  }
});
