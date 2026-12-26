import { expect, openEditor, test, type Page, type ProjectFiles } from "./fixtures";
import { inLiveWorld } from "./liveWorld";
import { pixelsChanged, steadyView } from "./viewCapture";

// The instances' group as the kinds' seam makes it (task S0f, milestone CM3, ruling R111): group 2 of every draw's
// pipeline is now chosen by the draw's kind, in the geometry pass, the colour pass, the cascades' caster and the
// local maps' caster. No kind of the engine has data of its own yet, so a real GPU must show that nothing changed:
// a sun, a spot light and a point light over a floor, each with a cube that shadows it, played with
// `Graphics.renderCore.frame` on. The case checks what a player sees: turning each light's `castShadows` off changes
// the floor where its cube's shadow lay (the caster drew into the map with its group 2, and the colour pass read
// it), turning it on brings the picture back, and the page says no error (no refused frame, no WebGPU validation
// message about a bind group or a pipeline layout).
//
// Everything goes through the public `myco` API (`Graphics.renderCore`, a light's `castShadows` through
// `inLiveWorld`), the editor's Play button, the console and captures.

test.describe.configure({ mode: "serial", timeout: 240_000 });

type Comp = { type: string; data: Record<string, unknown> };
type Myco = { Graphics: { renderCore: { frame: boolean } } };
const myco = "__myco";
const node = (id: string, name: string, components: Comp[]) => ({ id, name, components });
const transform = (data: Record<string, unknown>): Comp => ({ type: "engine.Transform", data });
/** A quarter turn about x: a spot light's forward pointed straight down. */
const DOWN = [0.7071068, 0, 0, 0.7071068];
/** The sun's direction: 45° down. */
const SUN = [0.3826834, 0, 0, 0.9238795];
/** The camera's pitch, 35° down, as a quaternion about x. */
const PITCH = [Math.sin((35 * Math.PI) / 360), 0, 0, Math.cos((35 * Math.PI) / 360)];

function project(): ProjectFiles {
  const files: ProjectFiles = {};
  files["project.json"] = JSON.stringify({ name: "S0f spec", display: { width: 1280, height: 720, backgroundColor: "#202020" }, time: { fixedDeltaTime: 1 / 60 }, render: { sortingLayers: ["Default"], pixelsPerUnit: 100 }, autoload: [] });
  files["materials/caster.material.json"] = JSON.stringify({ format: "myco.material@1", color: "#b83a2a", roughness: 0.9 });
  files["materials/floor.material.json"] = JSON.stringify({ format: "myco.material@1", color: "#d8d8d0", roughness: 1 });
  const cube = (id: string, position: number[]) =>
    node(id, id, [transform({ position, scale: [1, 1, 1] }), { type: "engine.MeshRenderer", data: { mesh: "builtin:cube", material: "asset:materials/caster.material.json" } }]);
  const nodes = [
    node("camera", "Camera", [transform({ position: [0, 9, -12], rotation: PITCH }), { type: "engine.Camera", data: { projection: "perspective", fieldOfView: 60 } }]),
    node("ambient", "Ambient Light", [transform({}), { type: "engine.Light", data: { type: "ambient", intensity: 0.2 } }]),
    node("floor", "Floor", [transform({ scale: [3, 1, 3] }), { type: "engine.MeshRenderer", data: { mesh: "builtin:plane", material: "asset:materials/floor.material.json", castShadows: false } }]),
    node("sun", "Sun", [transform({ position: [0, 20, -20], rotation: SUN }), { type: "engine.Light", data: { type: "directional", intensity: 1.2, castShadows: true, shadowArea: 40 } }]),
    node("spot", "Spot", [transform({ position: [-4, 6, 0], rotation: DOWN }), { type: "engine.Light", data: { type: "spot", intensity: 4, range: 14, spotAngle: 70, castShadows: true, shadowQuality: "pcf" } }]),
    node("point", "Point", [transform({ position: [4, 4, 0] }), { type: "engine.Light", data: { type: "point", intensity: 4, range: 12, castShadows: true, shadowQuality: "pcf" } }]),
    cube("sun-cube", [0, 1.2, -3]),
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

// **A local light's shadow is not asserted on the floor yet:** the colour pass does not receive local maps until CM4
// (ruling R78 of `docs/plans/2026-12-core-frame-cm2.md`), and `Graphics.frameStats.passMs` times no local shadow pass
// (its keys are colour, geometry, present, the cascades and the tone map). Until then this case switches each local
// light's shadows off and on, which makes and draws its map anew, and asserts the page says nothing; what the maps
// hold is the harness's check against the scene (`tools/render-core-frame`, fixture `shadows3d`). When CM4 receives
// them, assert the floor changes as the sun's case does.

test("the scene passes and both casters draw with the instances' group of the draw's kind, and the page says nothing", async ({ page }) => {
  const errors = watch(page);
  await openEditor(page, { files: project(), viewport: { width: 1600, height: 900 }, timeout: 120_000 });
  await page.evaluate((k) => {
    (globalThis as unknown as Record<string, Myco>)[k].Graphics.renderCore.frame = true;
    const button = [...document.querySelectorAll("button")].find((b) => /^Play the open scene/.test(b.title));
    if (!button) throw new Error("no Play button");
    button.click();
  }, myco);
  await expect(page.getByRole("button", { name: "Stop", exact: true, description: /^Stop playing/ })).toBeVisible({ timeout: 120_000 });

  await steadyView(gameView(page));
  // the cascades' caster, then the local maps' caster in its spot and its point rows
  for (const light of ["Sun", "Spot", "Point"]) {
    await setShadows(page, light, false);
    if (light === "Sun") {
      // The baseline is the picture after one whole off-and-on: a capture at the first steady frame can precede a late
      // load when several windows play at once (seen three times: the whole floor 16 levels off the later picture).
      const off = await steadyView(gameView(page));
      await setShadows(page, light, true);
      await expect
        .poll(async () => pixelsChanged(off, await steadyView(gameView(page)), 16), { timeout: 60_000, message: `${light}'s shadow` })
        .toBeGreaterThan(200);
      const on = await steadyView(gameView(page));
      await setShadows(page, light, false);
      await expect.poll(async () => pixelsChanged(on, await steadyView(gameView(page)), 16), { timeout: 60_000 }).toBeGreaterThan(200);
      await setShadows(page, light, true);
      await expect.poll(async () => pixelsChanged(on, await steadyView(gameView(page)), 16), { timeout: 60_000 }).toBeLessThan(50);
    } else {
      await steadyView(gameView(page));
      await setShadows(page, light, true);
      await steadyView(gameView(page));
    }
  }
  expect(errors).toEqual([]);
});
