import { expect, openEditor, test, type Page, type ProjectFiles } from "./fixtures";
import { inLiveWorld } from "./liveWorld";
import { pixelsChanged, steadyView, type ViewCapture } from "./viewCapture";

// Task O1 (CM3 wave 2, step 0): occlusion in the whole core frame. A wall hides three spheres, each in an LOD group, from
// the camera; a capsule beside the wall and a cylinder in front of it stay in sight. Played with
// `Graphics.renderCore.frame` on, on High (a low occlusion buffer): the frame draws fewer draws than on Low, the tier
// whose occlusion buffer is off, and than with the camera's `occlusionCulling` off; the spheres' groups read
// "occluded", the capsule's and the cylinder's "drawn"; the picture with the camera's occlusion on is the picture with
// it off (nothing visible was hidden); and the page says nothing (no error, no WebGPU complaint).
//
// Everything goes through the public `myco` API (`Graphics.renderCore`, `Graphics.quality`, `Graphics.frameStats`, a
// camera's `occlusionCulling` and an `LODGroup`'s `visibility` through `inLiveWorld`), the editor's Play button, the
// console and captures. It needs a real WebGPU device: Chromium with a GPU. Written in the worktree of task O1 and never
// run there (parallel agents run no Playwright); the coordinator runs it on the merged result.

test.describe.configure({ mode: "serial", timeout: 240_000 });

type Comp = { type: string; data: Record<string, unknown> };
type Stats = { drawCalls: number; triangles: number } & Record<string, unknown>;
type Myco = { Graphics: { renderCore: { frame: boolean }; quality: string; frameStats: Stats } };
const myco = "__myco";
const node = (id: string, name: string, components: Comp[], parent?: string) => ({ id, name, ...(parent ? { parent } : {}), components });
const transform = (data: Record<string, unknown>): Comp => ({ type: "engine.Transform", data });

function project(): ProjectFiles {
  const files: ProjectFiles = {};
  files["project.json"] = JSON.stringify({ name: "O1 spec", display: { width: 1280, height: 720, backgroundColor: "#202020" }, time: { fixedDeltaTime: 1 / 60 }, render: { sortingLayers: ["Default"], pixelsPerUnit: 100 }, autoload: [] });
  files["materials/wall.material.json"] = JSON.stringify({ format: "myco.material@1", color: "#8a8a80", roughness: 0.9 });
  files["materials/thing.material.json"] = JSON.stringify({ format: "myco.material@1", color: "#b83a2a", roughness: 0.6 });
  const thing = "asset:materials/thing.material.json";
  // an LOD group of one level, its mesh a child (as the core answers `visibility` for groups)
  const grouped = (id: string, mesh: string, position: number[]) => [
    node(id, id, [transform({ position }), { type: "engine.LODGroup", data: { levels: [0.0001], size: 1 } }]),
    node(`${id}-mesh`, `${id} mesh`, [transform({}), { type: "engine.MeshRenderer", data: { mesh, material: thing, castShadows: false } }], id),
  ];
  const nodes = [
    node("camera", "Camera", [transform({ position: [0, 0, -8] }), { type: "engine.Camera", data: { projection: "perspective", fieldOfView: 60, occlusionCulling: true } }]),
    node("ambient", "Ambient Light", [transform({}), { type: "engine.Light", data: { type: "ambient", intensity: 0.4 } }]),
    node("sun", "Sun", [transform({ rotation: [0.3826834, 0, 0, 0.9238795] }), { type: "engine.Light", data: { type: "directional", intensity: 1.2 } }]),
    node("wall", "Wall", [transform({ scale: [10, 9, 0.5] }), { type: "engine.MeshRenderer", data: { mesh: "builtin:cube", material: "asset:materials/wall.material.json", castShadows: false } }]),
    ...grouped("behind-left", "builtin:sphere", [-2, 0, 5]),
    ...grouped("behind-middle", "builtin:sphere", [0, 0, 5]),
    ...grouped("behind-right", "builtin:sphere", [2, 0, 5]),
    ...grouped("beside", "builtin:capsule", [10, 0, 5]),
    ...grouped("front", "builtin:cylinder", [0, -2, -4]),
  ];
  files["scenes/main.scene.json"] = JSON.stringify({ format: "myco.scene@5", nodes });
  return files;
}

const gameView = (page: Page) => page.locator("#game-view canvas").first();
const gpuComplaint = /GPUValidationError|validation error|\[Invalid |is invalid|WebGPU: |Tint WGSL|error parsing WGSL/i;

function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" || gpuComplaint.test(msg.text())) errors.push(msg.text());
  });
  return errors;
}

/**
 * What a frame of the World as it is now draws: read a frame at a time until ten in a row say the same. A frame's counts
 * can differ from the ones after it while the picture is steady already (a pipeline just made changes how a thing is
 * drawn, not what is seen). The draw counts seen on the way are printed, and are in the failure's text.
 */
async function steadyStats(page: Page, who: string): Promise<Stats> {
  const got = await page.evaluate(async (k) => {
    const m = (globalThis as unknown as Record<string, Myco>)[k];
    const seen: string[] = [];
    let last = "", same = 0;
    for (let i = 0; i < 1800; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      const s = m.Graphics.frameStats, now = `${s.drawCalls}/${s.triangles}`;
      if (now === last) same++;
      else (same = 1), (last = now), seen.push(`${now} at ${i}`);
      if (same === 10) return { stats: { ...s }, seen };
    }
    return { stats: null, seen };
  }, myco);
  const line = `${who}: draws/triangles seen ${got.seen.slice(-40).join(", ")}`;
  console.log(`[render-core-o1] ${line}`);
  expect(got.stats, `the frame's counts come to rest; ${line}`).not.toBeNull();
  return got.stats as Stats;
}
const setQuality = (page: Page, quality: string) =>
  page.evaluate(([k, q]) => void ((globalThis as unknown as Record<string, Myco>)[k as string].Graphics.quality = q as string), [myco, quality] as const);

/** The camera's `occlusionCulling`. */
const setCameraOcclusion = (page: Page, on: boolean) =>
  inLiveWorld(page, null, (w, tools, on: boolean) => {
    for (const c of tools.componentsOf<{ occlusionCulling: boolean }>(w!.root, tools.myco.Camera)) c.occlusionCulling = on;
  }, on);

/** Each LOD group's `visibility`, by its node's name. */
const visibilities = (page: Page) =>
  inLiveWorld(page, null, (w, tools) => {
    type Node = NonNullable<typeof w>["root"];
    const out: Record<string, string> = {};
    const walk = (n: Node): void => {
      for (const g of n.getComponents<{ visibility: string }>(tools.myco.LODGroup)) out[n.name] = g.visibility;
      n.children.forEach(walk);
    };
    walk(w!.root);
    return out;
  });

/** The share of a capture that is not its top left pixel's colour (the background's: the wall leaves the view's sides free). */
function drawnShare(shot: ViewCapture): number {
  let n = 0;
  for (let i = 0; i < shot.data.length; i += shot.channels) {
    for (let c = 0; c < 3; c++) {
      if (Math.abs(shot.data[i + c]! - shot.data[c]!) > 24) {
        n++;
        break;
      }
    }
  }
  return n / (shot.width * shot.height);
}

test("the core frame hides what the wall hides: fewer draws than with occlusion off, the same picture, nothing said", async ({ page }) => {
  const errors = watch(page);
  await openEditor(page, { files: project(), viewport: { width: 1600, height: 900 }, timeout: 120_000 });
  await page.evaluate((k) => {
    const m = (globalThis as unknown as Record<string, Myco>)[k];
    m.Graphics.renderCore.frame = true;
    m.Graphics.quality = "High";
    const button = [...document.querySelectorAll("button")].find((b) => /^Play the open scene/.test(b.title));
    if (!button) throw new Error("no Play button");
    button.click();
  }, myco);
  await expect(page.getByRole("button", { name: "Stop", exact: true, description: /^Stop playing/ })).toBeVisible({ timeout: 120_000 });

  // High: occluded
  await expect.poll(() => visibilities(page), { timeout: 60_000 }).toEqual({
    "behind-left": "occluded",
    "behind-middle": "occluded",
    "behind-right": "occluded",
    beside: "drawn",
    front: "drawn",
  });
  // the picture once the wall is in it: a play's first frames show the background alone while the pipelines compile, and
  // two captures of that are as steady as any
  let occludedShot = await steadyView(gameView(page));
  await expect
    .poll(async () => drawnShare((occludedShot = await steadyView(gameView(page)))), { timeout: 60_000 })
    .toBeGreaterThan(0.3);
  const occluding = await steadyStats(page, "occlusion on");

  // the camera stops asking: the spheres drawn behind the wall, the picture the same
  await setCameraOcclusion(page, false);
  await expect.poll(async () => Object.values(await visibilities(page)).every((v) => v === "drawn"), { timeout: 60_000 }).toBe(true);
  const openShot = await steadyView(gameView(page));
  const open = await steadyStats(page, "the camera's occlusion off");
  expect(pixelsChanged(occludedShot, openShot, 2), "nothing visible was hidden").toBe(0);
  expect(occluding.drawCalls).toBeLessThan(open.drawCalls);
  expect(occluding.triangles).toBeLessThan(open.triangles);
  await setCameraOcclusion(page, true);

  // Low, the tier whose occlusion buffer is off: more draws than High's
  await setQuality(page, "Low");
  await expect.poll(async () => (await visibilities(page))["behind-middle"], { timeout: 60_000 }).toBe("drawn");
  await steadyView(gameView(page));
  const low = await steadyStats(page, "Low");
  expect(occluding.drawCalls, "High's occlusion draws fewer draws than Low").toBeLessThan(low.drawCalls);

  const numbers = `draws: occluding ${occluding.drawCalls}, camera's occlusion off ${open.drawCalls}, Low ${low.drawCalls}; triangles ${occluding.triangles} against ${open.triangles}`;
  test.info().annotations.push({ type: "occlusion", description: numbers });
  console.log(`[render-core-o1] ${numbers}`);
  expect(errors).toEqual([]);
});
