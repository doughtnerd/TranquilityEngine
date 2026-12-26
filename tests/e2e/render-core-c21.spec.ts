import { expect, openEditor, test, type Page, type ProjectFiles } from "./fixtures";
import { inLiveWorld } from "./liveWorld";
import { pixelsChanged, steadyView } from "./viewCapture";

// One scene, one shadow map (task C21, ruling R113): a cascade's kept layer holds every caster its box holds, whatever
// drew it last. A sun over a floor with blocks ahead of the camera and blocks behind it (inside the far cascades'
// boxes, outside the camera's shadowed sides), played with `Graphics.renderCore.frame` on. The camera reaches one place
// by two histories: two jumps on consecutive frames (the second within the cache's brief frames: every cascade whose
// box moved is drawn by its list of every caster, then kept), and a jump away, a hold, and a jump back (drawn by the
// still list). What a player sees is the same picture both ways, and the page says no error.
//
// The layers themselves are the harness's check (`tools/render-core-frame`, fixture `shadows3d`: cascade 3 "equal to
// the scene" at every load and step); a caster the shadowed sides leave out cannot change a pixel the camera sees, so
// this case asserts the picture agrees and nothing breaks when a layer drawn whole is kept rather than drawn again.
//
// Everything goes through the public `myco` API (`Graphics.renderCore`, the camera's Transform through `inLiveWorld`),
// the editor's Play button, the console and captures.

test.describe.configure({ mode: "serial", timeout: 240_000 });

type Comp = { type: string; data: Record<string, unknown> };
type Myco = { Graphics: { renderCore: { frame: boolean } } };
const myco = "__myco";
const node = (id: string, name: string, components: Comp[]) => ({ id, name, components });
const transform = (data: Record<string, unknown>): Comp => ({ type: "engine.Transform", data });
/** The camera's pitch, 15° down, as a quaternion about x. */
const PITCH = [Math.sin((15 * Math.PI) / 360), 0, 0, Math.cos((15 * Math.PI) / 360)];
/** The sun's turn: down, to the right and away from the camera. */
const SUN = [0.42, 0.18, 0.08, 0.89];
const HOME = [0, 3, -10];

function project(): ProjectFiles {
  const files: ProjectFiles = {};
  files["project.json"] = JSON.stringify({ name: "C21 spec", display: { width: 1280, height: 720, backgroundColor: "#202020" }, time: { fixedDeltaTime: 1 / 60 }, render: { sortingLayers: ["Default"], pixelsPerUnit: 100 }, autoload: [] });
  files["materials/caster.material.json"] = JSON.stringify({ format: "myco.material@1", color: "#b83a2a", roughness: 0.9 });
  files["materials/floor.material.json"] = JSON.stringify({ format: "myco.material@1", color: "#d8d8d0", roughness: 1 });
  const cube = (id: string, position: number[], size: number) =>
    node(id, id, [transform({ position, scale: [size, size, size] }), { type: "engine.MeshRenderer", data: { mesh: "builtin:cube", material: "asset:materials/caster.material.json" } }]);
  const nodes = [
    node("camera", "Camera", [transform({ position: HOME, rotation: PITCH }), { type: "engine.Camera", data: { projection: "perspective", fieldOfView: 60 } }]),
    node("ambient", "Ambient Light", [transform({}), { type: "engine.Light", data: { type: "ambient", intensity: 0.3 } }]),
    node("sun", "Sun", [transform({ rotation: SUN }), { type: "engine.Light", data: { type: "directional", intensity: 1.4, castShadows: true, shadowQuality: "pcf" } }]),
    node("floor", "Floor", [transform({ scale: [8, 1, 8] }), { type: "engine.MeshRenderer", data: { mesh: "builtin:plane", material: "asset:materials/floor.material.json", castShadows: false } }]),
    cube("near", [0, 0.6, -4], 1.2),
    cube("mid", [2, 1, 6], 2),
    cube("far", [-4, 2, 22], 4),
    // behind the camera: in the far cascades' boxes, outside the camera's shadowed sides
    cube("behind-1", [0, 1, -20], 2),
    cube("behind-2", [6, 1, -22], 2),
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

/** Puts the camera at each of `places` in turn, one presented frame apart. */
const moveCamera = (page: Page, places: number[][]) =>
  inLiveWorld(page, null, async (w, _tools, arg: { places: number[][] }) => {
    type Node = NonNullable<typeof w>["root"];
    const find = (n: Node): Node | undefined => (n.name === "Camera" ? n : n.children.map(find).find(Boolean));
    const camera = find(w!.root)!;
    for (const [x, y, z] of arg.places) {
      camera.transform!.position.set(x, y, z);
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    }
  }, { places });

test("a camera that reaches one place by two cache histories sees one picture in the core frame, and says nothing", async ({ page }) => {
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

  const there = [HOME[0] + 12, HOME[1], HOME[2]];
  // history 1: two jumps a frame apart, the second within the cache's brief frames: the moved cascades drawn whole
  await moveCamera(page, [[HOME[0] + 6, HOME[1], HOME[2]], there]);
  const whole = await steadyView(gameView(page));
  // history 2: away and held, then back: the cascades drawn by their still lists
  await moveCamera(page, [[HOME[0] + 60, HOME[1], HOME[2]]]);
  await steadyView(gameView(page));
  await moveCamera(page, [there]);
  const still = await steadyView(gameView(page));

  expect(pixelsChanged(whole, still)).toBe(0);
  expect(errors).toEqual([]);
});
