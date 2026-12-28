// Task C1's browser spec (render core stages, wave 3). It needs a real WebGPU device: Chromium with a GPU.
import { expect, type Hooks, openEditor, type Locator, type Page, play, test } from "./fixtures";
import { captureView, type ViewCapture } from "./viewCapture";
import { coreFallbackProblem } from "../../tools/render-core-proof/coreGuard.mjs";
import { compareImages, isBlank } from "../../tools/render-core-proof/picture.mjs";

// The render core's GPU device (ADR 0827 ruling R14, task C1; `src/engine/render/core/gpu/DeviceOwner.ts`): with
// `Graphics.renderCore.cascades` on, a World's surface draws on the device the core's owner makes, Babylon as its guest;
// with every switch off, Babylon makes its own device as before.
//
// Which device is the owner's is read from the browser's own API, not the engine's: an init script wraps
// `GPUAdapter.prototype.requestDevice` and keeps every device requested with the owner's label (`MycoSharedDevice`).
// Everything else goes through the public `myco` API (`Graphics.renderCore`, `Graphics.frameStats`, `Time.timeScale`),
// the page's console and captures.
//
// What only a real device shows, and the Vitest files cannot (`DeviceOwner.test.ts`, `createEngine.test.ts`):
// - the owner's device is the only device of the World's surface, and its limits let a pipeline with the geometry
//   pass's six colour targets and a depth validate (contract CR-E6: 44 bytes a sample, over WebGPU's default 32);
// - a loss forced by `GPUDevice.destroy()` (R62) recovers: a second owner's device is made, Babylon draws on it and the
//   core attaches to it, and the view shows the picture it showed before.

test.describe.configure({ mode: "serial", timeout: 240_000 });

type Switches = { extraction: boolean; casterFeed: boolean; cascades: boolean };
type Myco = { Graphics: { renderCore: Switches; frameStats: { triangles: number } }; Time: { timeScale: number } };
const myco = "__myco";
const devicesKey = "__c1OwnerDevices";
const requestsKey = "__c1DeviceRequests";

/** Before any page script: keep every device requested with the owner's label, in request order, and count every request. */
async function recordOwnerDevices(page: Page): Promise<void> {
  await page.addInitScript(
    ([key, requests]) => {
      const kept: unknown[] = [];
      const g = globalThis as unknown as Record<string, unknown>;
      g[key] = kept;
      g[requests] = 0;
      const adapterClass = (globalThis as unknown as { GPUAdapter?: { prototype: { requestDevice(d?: { label?: string }): Promise<unknown> } } }).GPUAdapter;
      if (!adapterClass) return;
      const request = adapterClass.prototype.requestDevice;
      adapterClass.prototype.requestDevice = async function (this: unknown, descriptor?: { label?: string }) {
        g[requests] = (g[requests] as number) + 1; // counted when asked: who makes the device is decided by then
        const device = await request.call(this, descriptor);
        if (descriptor?.label === "MycoSharedDevice") kept.push(device);
        return device;
      };
    },
    [devicesKey, requestsKey] as const,
  );
}

const ownerDevices = (page: Page) => page.evaluate((key) => ((globalThis as unknown as Record<string, unknown[]>)[key] ?? []).length, devicesKey);
/** Devices asked of an adapter so far, whoever asked (0 on a page where the requests are not recorded). */
const deviceRequests = (page: Page) => page.evaluate((key) => ((globalThis as unknown as Record<string, number | undefined>)[key] ?? 0), requestsKey);
const triangles = (page: Page) => page.evaluate((k) => (globalThis as unknown as Record<string, Myco | undefined>)[k]?.Graphics.frameStats.triangles ?? 0, myco);
const stopClock = (page: Page) => page.evaluate((k) => void ((globalThis as unknown as Record<string, Myco>)[k].Time.timeScale = 0), myco);

/** The page's errors, the engine's warnings that a renderer never got the core or the core refused the device, and Babylon's loss warnings. */
function watch(page: Page): { errors: string[]; fallbacks: string[]; losses: string[] } {
  const seen = { errors: [] as string[], fallbacks: [] as string[], losses: [] as string[] };
  page.on("pageerror", (err) => seen.errors.push(err.message));
  page.on("console", (msg) => {
    const text = msg.text();
    if (coreFallbackProblem(text) || /render core refused the GPU device|does not share its GPU device/.test(text)) seen.fallbacks.push(text);
    else if (/WebGPU context lost/.test(text)) seen.losses.push(text);
    else if (msg.type() === "error") seen.errors.push(text);
  });
  return seen;
}

/** Frames the browser has presented (the clock is stopped, so the World's frame count is not read). */
async function afterPresented(page: Page, n: number): Promise<void> {
  await page.evaluate(
    (frames) =>
      new Promise<void>((resolve) => {
        let left = frames;
        const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      }),
    n,
  );
}

/**
 * Open a sample, set the cascades switch before play (it decides who makes a World's device), play it, and wait until it
 * draws. The switch goes on and Play is pressed in one task of the page, so the game's World is the only surface made
 * with it on: the owner's devices the spec counts are the game's.
 *
 * A page has one render core. The editor's scene view was made with the switch off, so its engine doesn't draw on the
 * core's device and the switch alone gives it no use for the core: it leaves it to the game's World, however many frames
 * it draws before the game's first (`renderCoreExtraction.test.ts` has that rule's test).
 *
 * "Made with the switch off" has to be waited for: the editor is open before its scene view has made its engine, and a
 * scene view made after the switch goes on has an owner and a device of its own (one owner per surface), which the
 * count would take for the game's. Its engine reads the switch before it asks for its device, so once a device has been
 * asked for, the scene view's choice is made.
 */
async function playSample(page: Page, sample: string, cascades: boolean): Promise<Locator> {
  await openEditor(page, { sample, timeout: 120_000 });
  if (!cascades) await play(page, { startTimeout: 120_000 });
  else {
    await expect.poll(() => deviceRequests(page), { timeout: 120_000 }).toBeGreaterThan(0);
    await page.evaluate((k) => {
      (globalThis as unknown as Record<string, Myco>)[k].Graphics.renderCore.cascades = true;
      const button = [...document.querySelectorAll("button")].find((b) => /^Play the open scene/.test(b.title));
      if (!button) throw new Error("no Play button");
      button.click();
    }, myco);
    await expect(page.getByRole("button", { name: "Stop", exact: true, description: /^Stop playing/ })).toBeVisible({ timeout: 120_000 });
  }
  await expect.poll(() => triangles(page), { timeout: 120_000 }).toBeGreaterThan(0);
  const frames = () => page.evaluate(() => (window as unknown as Hooks).playEngine?.world.time.frameCount ?? 0);
  const start = await frames();
  await expect.poll(frames, { timeout: 120_000 }).toBeGreaterThanOrEqual(start + 120);
  return page.locator("#game-view canvas").first();
}

/** The requests for the render core's module (`myco_render`: its wasm and its glue), as the page makes them. */
function coreModuleRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", (request) => {
    if (/myco_render/.test(request.url())) urls.push(request.url());
  });
  return urls;
}

// Milestone SM2's exit (plan section 2): with every switch off the engine behaves as before, so Babylon makes the device
// and the core's module is never fetched. The next case is the control: with a switch on, it is.
test("with every switch off, Babylon makes the World's device, the core's owner makes none, and the core's module is never fetched", async ({ page }) => {
  await recordOwnerDevices(page);
  const seen = watch(page);
  const fetched = coreModuleRequests(page);
  await playSample(page, "playground3d", false);
  expect(await ownerDevices(page)).toBe(0);
  expect(fetched).toEqual([]);
  expect(seen.errors).toEqual([]);
});

test("with the cascades switch on, the World draws on the owner's device, and six colour targets and a depth validate on it (CR-E6)", async ({ page }) => {
  await recordOwnerDevices(page);
  const seen = watch(page);
  const fetched = coreModuleRequests(page);
  await playSample(page, "playground3d", true);
  expect(await ownerDevices(page)).toBe(1);
  expect(fetched.some((url) => /\.wasm(\?|$)/.test(url))).toBe(true); // the control for the case above

  const result = await page.evaluate(async (key) => {
    type Device = {
      limits: { maxColorAttachments: number; maxColorAttachmentBytesPerSample: number };
      pushErrorScope(filter: string): void;
      popErrorScope(): Promise<{ message: string } | null>;
      createShaderModule(d: { code: string }): unknown;
      createRenderPipeline(d: unknown): unknown;
      createRenderPipelineAsync(d: unknown): Promise<unknown>;
    };
    const device = ((globalThis as unknown as Record<string, unknown[]>)[key][0]) as Device;
    // The geometry pass's targets (`geometryPasses.ts`): view depth, normals, linear velocity, blur velocity,
    // reflectivity, albedo; and its depth.
    const formats = ["r32float", "rgba16float", "rgba16float", "rgba16float", "rgba8unorm", "rgba8unorm"];
    const code = `
      @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
        return vec4f(f32(i & 1u) * 2.0 - 1.0, f32(i >> 1u) * 2.0 - 1.0, 0.5, 1.0);
      }
      struct Out {
        @location(0) depth: f32, @location(1) normal: vec4f, @location(2) velocity: vec4f,
        @location(3) blur: vec4f, @location(4) reflectivity: vec4f, @location(5) albedo: vec4f,
      };
      @fragment fn fs() -> Out { return Out(1.0, vec4f(0.0), vec4f(0.0), vec4f(0.0), vec4f(0.0), vec4f(1.0)); }`;
    device.pushErrorScope("validation");
    const module = device.createShaderModule({ code });
    const descriptor = {
      label: "c1 six targets",
      layout: "auto",
      vertex: { module, entryPoint: "vs" },
      fragment: { module, entryPoint: "fs", targets: formats.map((format) => ({ format })) },
      primitive: { topology: "triangle-strip" },
      depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "less" },
    };
    device.createRenderPipeline(descriptor);
    const error = await device.popErrorScope();
    let asyncError: string | null = null;
    await device.createRenderPipelineAsync(descriptor).catch((e: Error) => void (asyncError = e.message));
    return { error: error?.message ?? null, asyncError, limits: { attachments: device.limits.maxColorAttachments, bytes: device.limits.maxColorAttachmentBytesPerSample } };
  }, devicesKey);

  expect(result.limits.attachments).toBeGreaterThanOrEqual(6);
  expect(result.limits.bytes).toBeGreaterThanOrEqual(44);
  expect(result.error).toBeNull();
  expect(result.asyncError).toBeNull();
  expect(seen.fallbacks).toEqual([]);
  expect(seen.errors).toEqual([]);
});

test("a loss forced by destroy(): the owner makes one replacement device, and Babylon is told of the loss", async ({ page }) => {
  await recordOwnerDevices(page);
  const seen = watch(page);
  await playSample(page, "playground3d", true);
  const made = await ownerDevices(page);
  await page.evaluate((key) => {
    const kept = (globalThis as unknown as Record<string, { destroy(): void }[]>)[key];
    kept[kept.length - 1].destroy();
  }, devicesKey);
  await expect.poll(() => ownerDevices(page), { timeout: 30_000 }).toBe(made + 1);
  await expect.poll(() => seen.losses.length, { timeout: 30_000 }).toBeGreaterThan(0);
  await afterPresented(page, 240);
  expect(await ownerDevices(page)).toBe(made + 1); // one replacement, not one a retry
});

// Not passing yet, and not for the owner's sake: Babylon's own rebuild after a device loss throws in this engine, with the
// core's device or with its own (every switch off): `InternalTexture._swapAndDie` reads a texture the rebuilt render target
// wrapper doesn't have (`RenderTargetWrapper._rebuild`, from `_rebuildRenderTargetWrappers`), and the frame's render
// bundles keep buffers of the lost device. The view stays black. Task C22's gate (a lost device recovered) owns it.
test.fixme("a loss forced by destroy() recovers: a new owner's device, Babylon and the core on it, and the same picture", async ({ page }) => {
  await recordOwnerDevices(page);
  const seen = watch(page);
  const view = await playSample(page, "playground3d", true);
  await stopClock(page);
  const shot = async (): Promise<ViewCapture> => {
    await afterPresented(page, 30); // the temporal resolve converges on the stopped scene
    return captureView(view);
  };
  const before = [await shot(), await shot()];

  const made = await ownerDevices(page); // 1: the game view's (the switch was set after the editor's own views were made)
  await page.evaluate((key) => {
    const kept = (globalThis as unknown as Record<string, { destroy(): void }[]>)[key];
    kept[kept.length - 1].destroy();
  }, devicesKey);
  // the owner asks for the replacement at once; Babylon starts over on it through the provider
  await expect.poll(() => ownerDevices(page), { timeout: 30_000 }).toBe(made + 1);
  await expect.poll(() => seen.losses.length, { timeout: 30_000 }).toBeGreaterThan(0);
  await afterPresented(page, 240); // Babylon's rebuild, the core's attach on the next frame, and the cascades' redraw
  const after = [await shot(), await shot()];

  for (const image of [...before, ...after]) expect(isBlank(image), "a capture is one flat colour").toBe(false);
  const baseline = compareImages(before[0], before[1]);
  const change = compareImages(before[1], after[1]);
  const numbers = `after the loss against before: ${change.mae.toFixed(4)} levels, ${(change.share * 100).toFixed(3)} % over 8; before against itself: ${baseline.mae.toFixed(4)} levels, ${(baseline.share * 100).toFixed(3)} %`;
  test.info().annotations.push({ type: "picture", description: numbers });
  console.log(`[render-core-device] ${numbers}`);
  // The same picture by the proof's measure, with room for what the restore can't keep (the temporal history starts over).
  expect(change.mae, numbers).toBeLessThanOrEqual(baseline.mae * 1.5 + 0.5);
  expect(change.share, numbers).toBeLessThanOrEqual(baseline.share * 1.5 + 0.01);
  expect(await ownerDevices(page)).toBe(made + 1); // one replacement
  expect(seen.fallbacks, "the core refused the new device, or the renderer lost the core").toEqual([]);
  expect(seen.errors).toEqual([]);
});
