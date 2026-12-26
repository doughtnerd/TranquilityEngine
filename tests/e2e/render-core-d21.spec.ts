// The core frame's materials, the rest of the library (task D21′; plan `docs/plans/2026-12-core-frame-cm3-wave1-briefs.md`).
// It needs a real WebGPU device: Chromium with a GPU. Written in the wave, run by the coordinator on the merged result.
import { expect, type Hooks, openEditor, type Page, test } from "./fixtures";
import { inLiveWorld } from "./liveWorld";
import { captureView } from "./viewCapture";

// A renderer's property overrides, its slot overrides and its script Material instance reach the core frame's rows
// (`render/core/frame/materialRows.ts`), as they reach Babylon's copies: with the switch on, every renderer of the
// played scene is given an emissive override of pure red (an emission the light cannot hide), and the game view turns
// red where they are; a slot override of green on one of them wins over it; and a Material instance of blue on another
// draws blue. The same with the switch off is the control (Babylon's copies draw the same colours). Everything goes
// through the public `myco` API (`Graphics.renderCore`, `GameObject`, `MeshRenderer`, `Material`, `Color`), the
// editor's Play button and captures of the game view.

test.describe.configure({ mode: "serial", timeout: 240_000 });

type Renderer = { mesh: string; setMaterialProperty(name: string, value: unknown, slot?: number): void; getMaterialInstance(slot: number): { setColor(name: string, c: unknown): void } };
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

/**
 * Overrides every renderer's emission (red, its albedo black: the ground, the sample's largest thing, turns red), then
 * one sphere's slot (green) and another sphere's Material instance (blue). A model's own surfaces (the crates) take no
 * renderer-wide override, in either renderer.
 */
async function override(page: Page): Promise<void> {
  // the played World's renderers (`globalThis.__myco`'s statics act on the current World, which in the editor is not
  // the one that plays: `liveWorld.ts`); a node's components include its descendants', so each renderer once
  await inLiveWorld(page, null, (w, tools) => {
    const m = tools.myco;
    type Node = NonNullable<typeof w>["root"];
    const all = new Set<Renderer>();
    const walk = (n: Node): void => {
      for (const r of tools.componentsOf<Renderer>(n, m.MeshRenderer)) all.add(r);
      n.children.forEach(walk);
    };
    walk(w!.root);
    const spheres = [...all].filter((r) => r.mesh === "builtin:sphere");
    if (spheres.length < 2) throw new Error("the sample has fewer than two spheres");
    for (const r of all) {
      if (r === spheres[1]) continue; // a renderer's override outranks its Material instance's values: this one has none
      r.setMaterialProperty("color", m.Color.from("#000000"));
      r.setMaterialProperty("emission", m.Color.from("#ff0000"));
    }
    spheres[0]!.setMaterialProperty("emission", [0, 1, 0], 0); // a slot's own override: linear green
    const blue = spheres[1]!.getMaterialInstance(0);
    blue.setColor("color", m.Color.from("#000000"));
    blue.setColor("emission", m.Color.from("#0000ff"));
  });
  const at = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 60_000 }).toBeGreaterThanOrEqual(at + 60);
}

/**
 * The share of the game view whose colour one channel leads (by 1.4 times both others, above 100 of 255): the sample is
 * tone mapped, and on Babylon's frame bloomed and blurred, so an emissive red is a salmon and never (255, 0, 0).
 */
async function shares(page: Page): Promise<{ red: number; green: number; blue: number }> {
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

test("a renderer's overrides, its slot overrides and its Material instance draw in the core frame as Babylon draws them", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const seen: Record<string, { before: Awaited<ReturnType<typeof shares>>; after: Awaited<ReturnType<typeof shares>> }> = {};
  for (const frame of [false, true]) {
    if (frame) await page.reload();
    await playWith(page, frame);
    const before = await shares(page);
    await override(page);
    const after = await shares(page);
    const who = frame ? "the core frame" : "Babylon";
    seen[who] = { before, after };
    console.log(`[render-core-d21] ${who}: red ${before.red.toFixed(3)} -> ${after.red.toFixed(3)}, green ${before.green.toFixed(3)} -> ${after.green.toFixed(3)}, blue ${before.blue.toFixed(3)} -> ${after.blue.toFixed(3)}`);
    // the ground turns from its asset's green (a pale green no channel leads) to the override's red
    expect(after.red - before.red, `${who}: the renderers' override shows`).toBeGreaterThan(0.1);
    // the slot's green and the instance's blue win over the renderer's red on their spheres
    expect(after.green, `${who}: the slot's override shows`).toBeGreaterThan(0);
    expect(after.blue, `${who}: the Material instance shows`).toBeGreaterThan(0);
  }
  expect(errors).toEqual([]);
  // the same objects, the same colours: shares within a few points (anti-aliasing, bloom and depth of field differ)
  for (const c of ["red", "green", "blue"] as const) {
    expect(Math.abs(seen["the core frame"]!.after[c] - seen["Babylon"]!.after[c]), c).toBeLessThan(0.08);
  }
});
