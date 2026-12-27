// The core frame's shader graphs (task D6; plan `docs/plans/2026-12-core-frame-cm3-wave2-briefs.md`). It needs a real
// WebGPU device: Chromium with a GPU. Written in the wave, run by the coordinator on the merged result.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, type Hooks, openEditor, type Page, type ProjectFiles, test } from "./fixtures";
import { inLiveWorld } from "./liveWorld";
import { captureView } from "./viewCapture";

// A material's shader graph draws in the core frame with its properties and its displacement
// (`render/core/frame/graphShaders.ts`), as it draws in Babylon's: the harness's fixture `graph3d` is played, every
// renderer whose material is the graph's is given the property Tint red, and the game view gains red where they are (the
// graph runs, reads its values' block and is written again when one changes); then Bulge, and the red grows with the
// rippled outlines (the displacement runs). The same with the switch off is the control. Everything goes through the
// public `myco` API, the editor's Play button and captures of the game view.

test.describe.configure({ mode: "serial", timeout: 240_000 });

type Renderer = { material: string; setMaterialProperty(name: string, value: unknown, slot?: number): void };
type Myco = { Graphics: { renderCore: { frame: boolean } } };
const myco = "__myco";
const gameView = (page: Page) => page.locator("#game-view canvas").first();
const playFrames = (page: Page) => page.evaluate(() => (window as unknown as Hooks).playEngine?.world.time.frameCount ?? 0);

/** The fixture's saved files (its README aside), as the editor's test project takes them, its scene the one opened. */
function fixtureFiles(name: string): ProjectFiles {
  const root = join("tools", "render-core-frame", "fixtures", name);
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

async function more(page: Page, frames: number): Promise<void> {
  const start = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(start + frames);
}

async function playWith(page: Page, frame: boolean): Promise<void> {
  await openEditor(page, { files: fixtureFiles("graph3d"), viewport: { width: 1600, height: 1000 }, timeout: 120_000 });
  await page.evaluate(([k, frame]) => {
    (globalThis as unknown as Record<string, Myco>)[k].Graphics.renderCore.frame = frame;
    const button = [...document.querySelectorAll("button")].find((b) => /^Play the open scene/.test(b.title));
    if (!button) throw new Error("no Play button");
    button.click();
  }, [myco, frame] as const);
  await expect(page.getByRole("button", { name: "Stop", exact: true, description: /^Stop playing/ })).toBeVisible({ timeout: 120_000 });
  await more(page, 120);
}

/** Gives every renderer of the played World that draws the graph `value` as its property `name`. */
async function give(page: Page, name: string, value: unknown): Promise<void> {
  await inLiveWorld(page, null, (w, tools, arg: { name: string; value: unknown }) => {
    type Node = NonNullable<typeof w>["root"];
    const all = new Set<Renderer>();
    const walk = (n: Node): void => {
      for (const r of tools.componentsOf<Renderer>(n, (tools.myco as unknown as { MeshRenderer: unknown }).MeshRenderer)) all.add(r);
      n.children.forEach(walk);
    };
    walk(w!.root);
    const drawn = [...all].filter((r) => /materials\/(still|ripple|cold)\./.test(r.material));
    if (drawn.length !== 4) throw new Error(`${drawn.length} renderers draw the graph, not 4`);
    for (const r of drawn) r.setMaterialProperty(arg.name, arg.value);
  }, { name, value });
  await more(page, 30);
}

/** The share of the game view red leads (by 1.4 times both others, above 100 of 255). */
async function red(page: Page): Promise<number> {
  const shot = await captureView(gameView(page)), d = shot.data;
  let led = 0;
  for (let i = 0; i < d.length; i += shot.channels) if (d[i]! > 100 && d[i]! > 1.4 * d[i + 1]! && d[i]! > 1.4 * d[i + 2]!) led++;
  return led / (shot.width * shot.height);
}

test("a lit graph draws in the core frame with its properties and its displacement, as Babylon draws it", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const seen: Record<string, number[]> = {};
  for (const frame of [false, true]) {
    if (frame) await page.reload();
    await playWith(page, frame);
    const before = await red(page);
    await give(page, "Tint", [1, 0, 0, 1]);
    const tinted = await red(page);
    await give(page, "Bulge", 0.25);
    const bulged = await red(page);
    const who = frame ? "the core frame" : "Babylon";
    seen[who] = [before, tinted, bulged];
    console.log(`[render-core-d6] ${who}: red ${before.toFixed(4)} -> tinted ${tinted.toFixed(4)} -> bulged ${bulged.toFixed(4)}`);
    expect(tinted - before, `${who}: the graph's Tint shows`).toBeGreaterThan(0.01);
    expect(bulged, `${who}: the graph's displacement shows`).toBeGreaterThan(tinted * 1.05);
  }
  expect(errors).toEqual([]);
  // the same spheres, the same colours: shares within a point (anti-aliasing and post effects differ)
  seen["the core frame"]!.forEach((share, i) => expect(Math.abs(share - seen["Babylon"]![i]!), ["before", "tinted", "bulged"][i]).toBeLessThan(0.015));
});
