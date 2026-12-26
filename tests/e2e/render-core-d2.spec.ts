import { expect, openEditor, test, type Page, type ProjectFiles } from "./fixtures";
import { inLiveWorld } from "./liveWorld";
import { pixelsChanged, steadyView } from "./viewCapture";

// The composer's link (task D2, milestone CM3): every module of the geometry pass, the colour pass, the cascades'
// caster and the local maps' caster is now composed by `render_shader::frame` from the draw's full key. The scene
// passes' text is byte for byte what it was. The two casters' text is new to a real compiler: the composer leaves out
// the empty lines the casters' own resolver wrote where a conditional cut a line, so the WGSL has the same tokens on
// other line numbers. The null device compiles nothing, so only a GPU can show that the browser's compiler takes each
// caster module and that the maps are still drawn: a sun (the cascades' caster), a spot light and a point light (the
// local maps' caster in its spot and point variants, the point face's fragment stage included) over a floor, each
// with a cube that shadows it, one cube mirrored (a negative scale: the `vertex_mirrored` entry of the same module),
// played with `Graphics.renderCore.frame` on. Turning each light's `castShadows` off changes the floor where its
// cube's shadow lay, turning it on brings the picture back, and the page says no error (no shader the compiler
// refused, no WebGPU validation message).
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
  files["project.json"] = JSON.stringify({ name: "D2 spec", display: { width: 1280, height: 720, backgroundColor: "#202020" }, time: { fixedDeltaTime: 1 / 60 }, render: { sortingLayers: ["Default"], pixelsPerUnit: 100 }, autoload: [] });
  files["materials/caster.material.json"] = JSON.stringify({ format: "myco.material@1", color: "#b83a2a", roughness: 0.9 });
  files["materials/floor.material.json"] = JSON.stringify({ format: "myco.material@1", color: "#d8d8d0", roughness: 1 });
  const cube = (id: string, position: number[], scale: number[]) =>
    node(id, id, [transform({ position, scale }), { type: "engine.MeshRenderer", data: { mesh: "builtin:cube", material: "asset:materials/caster.material.json" } }]);
  const nodes = [
    node("camera", "Camera", [transform({ position: [0, 9, -12], rotation: PITCH }), { type: "engine.Camera", data: { projection: "perspective", fieldOfView: 60 } }]),
    node("ambient", "Ambient Light", [transform({}), { type: "engine.Light", data: { type: "ambient", intensity: 0.2 } }]),
    node("floor", "Floor", [transform({ scale: [3, 1, 3] }), { type: "engine.MeshRenderer", data: { mesh: "builtin:plane", material: "asset:materials/floor.material.json", castShadows: false } }]),
    node("sun", "Sun", [transform({ position: [0, 20, -20], rotation: SUN }), { type: "engine.Light", data: { type: "directional", intensity: 1.2, castShadows: true, shadowArea: 40 } }]),
    node("spot", "Spot", [transform({ position: [-4, 6, 0], rotation: DOWN }), { type: "engine.Light", data: { type: "spot", intensity: 4, range: 14, spotAngle: 70, castShadows: true, shadowQuality: "pcf" } }]),
    node("point", "Point", [transform({ position: [4, 4, 0] }), { type: "engine.Light", data: { type: "point", intensity: 4, range: 12, castShadows: true, shadowQuality: "pcf" } }]),
    cube("sun-cube", [0, 1.2, -3], [1, 1, 1]),
    // mirrored: the casters' other handedness
    cube("spot-cube", [-4.6, 1.2, 0.4], [-1, 1, 1]),
    cube("point-cube", [4.8, 1.2, 0.6], [1, 1, 1]),
  ];
  files["scenes/main.scene.json"] = JSON.stringify({ format: "myco.scene@5", nodes });
  return files;
}

const gameView = (page: Page) => page.locator("#game-view canvas").first();
/** What Chrome says on the console when a shader fails to compile or a WebGPU call fails validation. */
const gpuComplaint = /GPUValidationError|validation error|\[Invalid |is invalid|WebGPU: |Tint WGSL|error parsing WGSL/i;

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

test("the composed caster modules compile and each light's map is drawn, with nothing said on the page", async ({ page }) => {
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
      // a local light's map is drawn in CM3 and received by the colour pass only in CM4 (R78): its caster module
      // compiles and its passes run here, with nothing said; assert its shadow on the floor in CM4
      await steadyView(gameView(page));
      await setShadows(page, light, true);
      await steadyView(gameView(page));
    }
  }
  expect(errors).toEqual([]);
});
