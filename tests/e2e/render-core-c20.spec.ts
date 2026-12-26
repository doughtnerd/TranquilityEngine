import { expect, openEditor, test, type Page, type ProjectFiles } from "./fixtures";
import { inLiveWorld } from "./liveWorld";
import { pixelsChanged, steadyView } from "./viewCapture";

// Each local light's shadow map at its own size in the core frame (task C20, milestone CM3): a spot light and a point
// light over a floor, each with a cube under it, played with `Graphics.renderCore.frame` on at every quality tier. A
// tier's map size (512 at Low to 4,096 at Ultra) gives the spot map half of it and the point faces a quarter, never under
// 256: each tier draws the two lights into arrays of another size class. At each tier the case checks what a player
// sees: turning a light's `castShadows` off changes the floor where its cube's shadow lay (its map was drawn, at its
// size, and read), and the page says no error (no refused frame, no WebGPU validation message, no limited light).
//
// Everything goes through the public `myco` API (`Graphics.renderCore`, `Graphics.quality`, a light's `castShadows`
// through `inLiveWorld`), the editor's Play button, the console and captures.

test.describe.configure({ mode: "serial", timeout: 240_000 });

type Comp = { type: string; data: Record<string, unknown> };
type Myco = { Graphics: { renderCore: { frame: boolean }; quality: string } };
const myco = "__myco";
const node = (id: string, name: string, components: Comp[]) => ({ id, name, components });
const transform = (data: Record<string, unknown>): Comp => ({ type: "engine.Transform", data });
/** A quarter turn about x: a spot light's forward pointed straight down. */
const DOWN = [0.7071068, 0, 0, 0.7071068];
/** The camera's pitch, 35° down, as a quaternion about x. */
const PITCH = [Math.sin((35 * Math.PI) / 360), 0, 0, Math.cos((35 * Math.PI) / 360)];

function project(): ProjectFiles {
  const files: ProjectFiles = {};
  files["project.json"] = JSON.stringify({ name: "C20 spec", display: { width: 1280, height: 720, backgroundColor: "#202020" }, time: { fixedDeltaTime: 1 / 60 }, render: { sortingLayers: ["Default"], pixelsPerUnit: 100 }, autoload: [] });
  files["materials/caster.material.json"] = JSON.stringify({ format: "myco.material@1", color: "#b83a2a", roughness: 0.9 });
  files["materials/floor.material.json"] = JSON.stringify({ format: "myco.material@1", color: "#d8d8d0", roughness: 1 });
  const cube = (id: string, position: number[]) =>
    node(id, id, [transform({ position, scale: [1, 1, 1] }), { type: "engine.MeshRenderer", data: { mesh: "builtin:cube", material: "asset:materials/caster.material.json" } }]);
  const nodes = [
    node("camera", "Camera", [transform({ position: [0, 9, -12], rotation: PITCH }), { type: "engine.Camera", data: { projection: "perspective", fieldOfView: 60 } }]),
    node("ambient", "Ambient Light", [transform({}), { type: "engine.Light", data: { type: "ambient", intensity: 0.2 } }]),
    node("floor", "Floor", [transform({ scale: [3, 1, 3] }), { type: "engine.MeshRenderer", data: { mesh: "builtin:plane", material: "asset:materials/floor.material.json", castShadows: false } }]),
    node("spot", "Spot", [transform({ position: [-4, 6, 0], rotation: DOWN }), { type: "engine.Light", data: { type: "spot", intensity: 4, range: 14, spotAngle: 70, castShadows: true, shadowQuality: "pcf" } }]),
    node("point", "Point", [transform({ position: [4, 4, 0] }), { type: "engine.Light", data: { type: "point", intensity: 4, range: 12, castShadows: true, shadowQuality: "pcf" } }]),
    cube("spot-cube", [-4.6, 1.2, 0.4]),
    cube("point-cube", [4.8, 1.2, 0.6]),
  ];
  files["scenes/main.scene.json"] = JSON.stringify({ format: "myco.scene@5", nodes });
  return files;
}

const gameView = (page: Page) => page.locator("#game-view canvas").first();
/** What Chrome says on the console when a WebGPU call fails validation. */
const gpuComplaint = /GPUValidationError|validation error|\[Invalid |is invalid|WebGPU: /i;

function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" || gpuComplaint.test(msg.text())) errors.push(msg.text());
  });
  return errors;
}

const setShadows = (page: Page, name: string, on: boolean) =>
  inLiveWorld(page, null, (w, tools, arg: { name: string; on: boolean }) => {
    type Node = NonNullable<typeof w>["root"];
    const find = (n: Node): Node | undefined => (n.name === arg.name ? n : n.children.map(find).find(Boolean));
    tools.componentsOf<{ castShadows: boolean }>(find(w!.root)!, tools.myco.Light)[0].castShadows = arg.on;
  }, { name, on });

test("every tier draws a spot and a point light's shadow at the tier's sizes in the core frame, and says nothing", async ({ page }) => {
  const errors = watch(page);
  await openEditor(page, { files: project(), viewport: { width: 1600, height: 900 }, timeout: 120_000 });
  await page.evaluate((k) => {
    (globalThis as unknown as Record<string, Myco>)[k].Graphics.renderCore.frame = true;
    const button = [...document.querySelectorAll("button")].find((b) => /^Play the open scene/.test(b.title));
    if (!button) throw new Error("no Play button");
    button.click();
  }, myco);
  await expect(page.getByRole("button", { name: "Stop", exact: true, description: /^Stop playing/ })).toBeVisible({ timeout: 120_000 });

  // Low: spot 256, point 256; Medium: 512, 256; High: 1,024, 512; Ultra: 2,048, 1,024
  for (const tier of ["Low", "Medium", "High", "Ultra"]) {
    await page.evaluate(([k, tier]) => {
      (globalThis as unknown as Record<string, Myco>)[k].Graphics.quality = tier;
    }, [myco, tier] as const);
    const both = await steadyView(gameView(page));
    for (const light of ["Spot", "Point"]) {
      await setShadows(page, light, false);
      await expect
        .poll(async () => pixelsChanged(both, await steadyView(gameView(page)), 16), { timeout: 60_000, message: `${tier}: ${light}'s shadow` })
        .toBeGreaterThan(200);
      await setShadows(page, light, true);
      await expect.poll(async () => pixelsChanged(both, await steadyView(gameView(page)), 16), { timeout: 60_000 }).toBeLessThan(50);
    }
  }
  expect(errors).toEqual([]);
});
