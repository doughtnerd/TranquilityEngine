// The core frame's smoke spec (ADR 0834; plan `docs/plans/2026-12-core-frame.md`, seam T13). It needs a real WebGPU
// device: Chromium with a GPU.
import { expect, type Hooks, openEditor, type Page, play, test } from "./fixtures";
import { captureView, pixelsNear } from "./viewCapture";

// With `Graphics.renderCore.frame` on, a World made afterwards draws its whole frame in the render core: there is no
// Babylon surface behind it and no fallback inside a frame. Each wave of the build grows this spec by what the frame
// can show by then. Wave 1 (milestone CM1): the game's World starts, runs frames without a page error, says once for
// each thing it cannot draw yet which task adds it, and loads the GPU build of the core (never the null-device build,
// which is for unit tests). With the switch off nothing of the core frame is loaded.
//
// Wave 2: the frame runs GPU work a person can see. Nothing draws into the scene colour yet (the geometry and colour
// passes are waves 3 and 4), so the frame is: the scene colour cleared to black, tone-mapped into the finish, and the
// finish drawn over the canvas. The spec checks the game view is opaque black (a canvas the core never presented to
// shows the panel behind it, and Babylon's shows the scene: the control case), that the device stays ready, and that
// `Graphics.frameStats` times the core's passes on the GPU. It also watches for what a broken frame would say: a frame
// the core refuses (one console error a status) and a WebGPU validation message.
//
// Everything goes through the public `myco` API (`Graphics.renderCore`), the editor's Play button, the page's console
// and its requests.

test.describe.configure({ mode: "serial", timeout: 240_000 });

type Stats = { gpuMs: number; passMs: Record<string, number> | null; backend: string };
type Myco = { Graphics: { renderCore: { frame: boolean; worker: boolean }; frameStats: Stats; deviceState: string } };
const gameView = (page: Page) => page.locator("#game-view canvas").first();
/** The share of the game view's pixels that are black. */
async function blackShare(page: Page): Promise<number> {
  const shot = await captureView(gameView(page));
  return pixelsNear(shot, [0, 0, 0], 3) / (shot.width * shot.height);
}
const myco = "__myco";
const cannotDraw = /^\[myco\] the core frame does not draw (.+) yet/;
/** What Chrome says on the console, as a warning, when a WebGPU call fails validation (not Babylon's "WebGPU1 engine" banner). */
const gpuComplaint = /GPUValidationError|validation error|\[Invalid |is invalid|WebGPU: /i;

/** The page's errors and the core frame's "cannot draw yet" warnings, as the console gives them. */
function watch(page: Page): { errors: string[]; cannot: string[] } {
  const seen = { errors: [] as string[], cannot: [] as string[] };
  page.on("pageerror", (err) => seen.errors.push(err.message));
  page.on("console", (msg) => {
    const text = msg.text();
    if (cannotDraw.test(text)) seen.cannot.push(text);
    else if (msg.type() === "error" || gpuComplaint.test(text)) seen.errors.push(text);
  });
  return seen;
}

/** The requests for the render core's files (`myco_render*`), as the page makes them. */
function coreRequests(page: Page): string[] {
  const urls: string[] = [];
  page.on("request", (request) => {
    if (/myco_render/.test(request.url())) urls.push(request.url());
  });
  return urls;
}

const playFrames = (page: Page) => page.evaluate(() => (window as unknown as Hooks).playEngine?.world.time.frameCount ?? 0);

/** Open a sample and play it; with `frame`, the switch goes on and Play is pressed in one task of the page. */
async function playSample(page: Page, sample: string, frame: boolean, worker = false): Promise<void> {
  await openEditor(page, { sample, timeout: 120_000 });
  if (!frame) await play(page, { startTimeout: 120_000 });
  else {
    await page.evaluate(([k, worker]) => {
      (globalThis as unknown as Record<string, Myco>)[k].Graphics.renderCore.frame = true;
      (globalThis as unknown as Record<string, Myco>)[k].Graphics.renderCore.worker = worker;
      const button = [...document.querySelectorAll("button")].find((b) => /^Play the open scene/.test(b.title));
      if (!button) throw new Error("no Play button");
      button.click();
    }, [myco, worker] as const);
    await expect(page.getByRole("button", { name: "Stop", exact: true, description: /^Stop playing/ })).toBeVisible({ timeout: 120_000 });
  }
  const start = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(start + 120);
}

test("with the switch off, a played World loads nothing of the render core and says nothing about the core frame", async ({ page }) => {
  const seen = watch(page);
  const fetched = coreRequests(page);
  await playSample(page, "playground3d", false);
  expect(fetched).toEqual([]);
  expect(seen.cannot).toEqual([]);
  expect(seen.errors).toEqual([]);
  expect(await blackShare(page)).toBeLessThan(0.5); // Babylon shows the scene, as the core frame does below
});

test("with the switch on, a played World runs its frames in the core: the GPU build is loaded, each missing thing is named once, and no error is raised", async ({ page }) => {
  const seen = watch(page);
  const fetched = coreRequests(page);
  await playSample(page, "playground3d", true);

  expect(fetched.some((url) => /myco_render[^/]*\.wasm(\?|$)/.test(url))).toBe(true); // the control for the case above
  expect(fetched.filter((url) => /myco_render_null/.test(url))).toEqual([]);
  expect(seen.errors).toEqual([]);

  // Said once each: no warning repeats however many frames ran, and each names the task that adds the thing.
  expect(seen.cannot.length).toBeGreaterThan(0);
  expect(new Set(seen.cannot).size).toBe(seen.cannot.length);
  for (const text of seen.cannot) expect(text).toMatch(/\(task [A-Z]+[0-9]+[a-z]?[′″‴]?\); drawn without it\.$/);

  // More frames, no more warnings: a thing is named when the surface first holds it, not every frame.
  const said = seen.cannot.length;
  const at = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 60_000 }).toBeGreaterThanOrEqual(at + 120);
  expect(seen.cannot.length).toBe(said);
  expect(seen.errors).toEqual([]);

  // Wave 4: the frame shows the lit scene (the colour pass over the geometry pass's depth, tone-mapped and drawn over
  // the canvas): not the black canvas of a frame that only clears.
  expect(await page.evaluate((k) => (globalThis as unknown as Record<string, Myco>)[k].Graphics.deviceState, myco)).toBe("ready");
  await expect.poll(() => blackShare(page), { timeout: 30_000 }).toBeLessThan(0.5);

  // The core's passes are timed on the GPU (`Graphics.frameStats`): read over a second of frames, since a timing
  // arrives a few frames after its pass. Each pass has a timing (its key is there) and gpuMs is a number, their sum.
  // The sum is not asserted above zero yet: Chrome rounds a timing to 100 µs, and a clear and two fullscreen
  // triangles take less (measured 0 here, 2026-12-25); the geometry pass's draws (wave 3) are what it can show.
  const stats = await page.evaluate(async (k) => {
    const graphics = (globalThis as unknown as Record<string, Myco>)[k].Graphics;
    const keys = new Set<string>();
    let gpuMs = 0, timed = 0;
    for (let i = 0; i < 90; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      const s = graphics.frameStats;
      if (Number.isFinite(s.gpuMs)) timed++;
      if (s.gpuMs > gpuMs) gpuMs = s.gpuMs;
      for (const key of Object.keys(s.passMs ?? {})) keys.add(key);
    }
    return { gpuMs, timed, keys: [...keys].sort(), backend: graphics.frameStats.backend };
  }, myco);
  expect(stats.backend).toBe("webgpu");
  expect(stats.keys).toEqual(expect.arrayContaining(["core / colour", "core / geometry", "core / present", "core / tonemap"]));
  expect(stats.timed).toBeGreaterThan(60);
  expect(stats.gpuMs).toBeGreaterThanOrEqual(0);
  expect(seen.errors).toEqual([]);
});

/** The key a page keeps the owner's devices under (as `render-core-device.spec.ts`), and the device states it saw. */
const devicesKey = "__f7OwnerDevices";
const statesKey = "__f7DeviceStates";

/**
 * Before any page script: keep every device requested with the owner's label (`MycoSharedDevice`), in request order,
 * by wrapping `GPUAdapter.prototype.requestDevice` as `render-core-device.spec.ts` does.
 */
async function recordOwnerDevices(page: Page): Promise<void> {
  await page.addInitScript((key) => {
    const kept: unknown[] = [];
    (globalThis as unknown as Record<string, unknown>)[key] = kept;
    const adapterClass = (globalThis as unknown as { GPUAdapter?: { prototype: { requestDevice(d?: { label?: string }): Promise<unknown> } } }).GPUAdapter;
    if (!adapterClass) return;
    const request = adapterClass.prototype.requestDevice;
    adapterClass.prototype.requestDevice = async function (this: unknown, descriptor?: { label?: string }) {
      const device = await request.call(this, descriptor);
      if (descriptor?.label === "MycoSharedDevice") kept.push(device);
      return device;
    };
  }, devicesKey);
}

const ownerDevices = (page: Page) => page.evaluate((key) => ((globalThis as unknown as Record<string, unknown[]>)[key] ?? []).length, devicesKey);

test("with the switch on, a played World whose device is lost comes back by itself: the device state goes lost then ready, frames resume, the canvas shows the scene again, and nothing is said twice", async ({ page }) => {
  await recordOwnerDevices(page);
  const seen = watch(page);
  const losses: string[] = [];
  page.on("console", (msg) => {
    if (/^\[myco\] the graphics device was lost/.test(msg.text())) losses.push(msg.text());
    // the core's own errors are warnings (`Results.readErrors`): one here is a pipeline of the old device asked again
    else if (msg.type() !== "error" && /^\[myco\] the render core reported an error/.test(msg.text())) seen.errors.push(msg.text());
  });
  await playSample(page, "playground3d", true);
  await expect.poll(() => blackShare(page), { timeout: 30_000 }).toBeLessThan(0.5);
  expect(seen.errors).toEqual([]);
  const said = seen.cannot.length;
  const made = await ownerDevices(page);
  expect(made).toBeGreaterThan(0);

  // `Graphics.deviceState`, read at every task of the page from now on (the loss lasts as long as the replacement's
  // request: too short for a frame to see it every time), then the owner's newest device destroyed.
  await page.evaluate(([k, statesKey, devicesKey]) => {
    const g = globalThis as unknown as Record<string, unknown>;
    const graphics = (g[k] as Myco).Graphics;
    const states: string[] = [graphics.deviceState];
    g[statesKey] = states;
    const read = (): void => {
      const state = graphics.deviceState;
      if (states[states.length - 1] !== state) states.push(state);
      if (states.length < 8) setTimeout(read, 0);
    };
    setTimeout(read, 0);
    const kept = g[devicesKey] as { destroy(): void }[];
    kept[kept.length - 1].destroy();
    read();
  }, [myco, statesKey, devicesKey] as const);

  // One replacement device; the state went through lost and is ready again; the loss is warned of once.
  await expect.poll(() => ownerDevices(page), { timeout: 30_000 }).toBe(made + 1);
  await expect.poll(() => page.evaluate((k) => (globalThis as unknown as Record<string, Myco>)[k].Graphics.deviceState, myco), { timeout: 30_000 }).toBe("ready");
  const states = await page.evaluate((key) => (globalThis as unknown as Record<string, string[]>)[key], statesKey);
  expect(states).toEqual(["ready", "lost", "ready"]);
  expect(losses).toHaveLength(1);

  // Frames run on the new device, and the canvas shows the scene again (its meshes and textures sent again), not black.
  const at = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 60_000 }).toBeGreaterThanOrEqual(at + 120);
  await expect.poll(() => blackShare(page), { timeout: 30_000 }).toBeLessThan(0.5);
  expect(await ownerDevices(page)).toBe(made + 1);
  // Nothing the core frame cannot draw is said again, and no error (no core error for a pipeline of the old device).
  expect(seen.cannot.length).toBe(said);
  expect(seen.errors).toEqual([]);
});

test("with the switch and the worker switch on, a played World's core frame runs in a worker: the page's frames run, no error is raised, and the canvas shows the scene's meshes", async ({ page }) => {
  const seen = watch(page);
  // A worker's console is its own: its errors are the page's to see too.
  page.on("worker", (worker) => {
    worker.on("console", (msg) => {
      if (msg.type() === "error" || gpuComplaint.test(msg.text())) seen.errors.push(msg.text());
    });
  });
  await playSample(page, "playground3d", true, true);

  // A worker is running: the page's own public list of its workers. (The engine's other workers may be in it too: the
  // coordinator's run says whether this list is empty with the switch off, which makes this a real control.)
  await expect.poll(() => page.workers().length, { timeout: 60_000 }).toBeGreaterThan(0);
  expect(seen.errors).toEqual([]);

  // The page's frames keep running while the worker draws.
  const at = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 60_000 }).toBeGreaterThanOrEqual(at + 120);
  expect(seen.errors).toEqual([]);

  // The canvas the worker presents to shows the scene, not black (the worker's frame is the same lit frame the page's is).
  await expect.poll(() => blackShare(page), { timeout: 30_000 }).toBeLessThan(0.5);
  expect(seen.errors).toEqual([]);

  // Task W11: the worker draws the scene's meshes, not only its clear colour. The worker runs no render feature yet (no
  // sky, no particles: `pageFrame.ts`), so its frame is the clear colour and the meshes over it: the clear colour is the
  // frame's most common colour, and a frame of the clear colour alone (the worker before its meshes' bytes reached it)
  // is that one colour everywhere. Tolerance: a pixel counts as a mesh's when it is more than 30 (RGB distance) from the
  // clear colour, well above the tone map's dithering and the capture's rounding (a few units), and well below a lit
  // surface's distance from a sky blue; at least 5% of the view must be meshes: a frame of one colour covers 0%, and a
  // frame that shows the sample's ground and props covers several times more (not yet measured on a GPU: the first
  // run's share belongs in the build log).
  await expect.poll(async () => meshShare(await captureView(gameView(page))), { timeout: 30_000, message: "the worker's canvas shows the scene's meshes over the clear colour" }).toBeGreaterThan(0.05);
  expect(seen.errors).toEqual([]);
});

/**
 * The share of a capture's pixels more than 30 (RGB distance) from its most common colour (counted over colours
 * rounded to 8 levels a channel, then matched exactly to the most common bucket's mean): what a frame of the clear
 * colour and meshes draws as meshes.
 */
function meshShare(shot: Awaited<ReturnType<typeof captureView>>): number {
  const d = shot.data, step = shot.channels;
  const buckets = new Map<number, { n: number; r: number; g: number; b: number }>();
  for (let i = 0; i < d.length; i += step) {
    const key = ((d[i] >> 5) << 6) | ((d[i + 1] >> 5) << 3) | (d[i + 2] >> 5);
    const b = buckets.get(key) ?? { n: 0, r: 0, g: 0, b: 0 };
    b.n++;
    b.r += d[i];
    b.g += d[i + 1];
    b.b += d[i + 2];
    buckets.set(key, b);
  }
  let top = { n: 0, r: 0, g: 0, b: 0 };
  for (const b of buckets.values()) if (b.n > top.n) top = b;
  const clear: [number, number, number] = [top.r / top.n, top.g / top.n, top.b / top.n];
  const pixels = shot.width * shot.height;
  return (pixels - pixelsNear(shot, clear, 30)) / pixels;
}

/** The worker's console errors and WebGPU complaints, as the page's (a worker's console is its own). */
function watchWorkers(page: Page, seen: { errors: string[] }): void {
  page.on("worker", (worker) => {
    worker.on("console", (msg) => {
      if (msg.type() === "error" || gpuComplaint.test(msg.text())) seen.errors.push(msg.text());
    });
  });
}

// Task W9′: with the canvas in the worker's hands, the page still lays it out and takes input on it. The size of the
// drawing buffer travels with each frame (`WorkerSurface.ts`, "Resize"), and `Graphics.frameStats.internalWidth` and
// `internalHeight` are the size the last frame sent was built for: the worker's buffer.
test("on the worker, a resize of the viewport while playing: the frames take the canvas's new size and the picture fills it, without an error", async ({ page }) => {
  const seen = watch(page);
  watchWorkers(page, seen);
  await playSample(page, "playground3d", true, true);
  await expect.poll(() => blackShare(page), { timeout: 30_000 }).toBeLessThan(0.5);

  /** The game view canvas's CSS size and the drawing buffer's size the frames are built for. */
  const sizes = () =>
    page.evaluate((k) => {
      const canvas = document.querySelector("#game-view canvas") as HTMLCanvasElement;
      const s = (globalThis as unknown as Record<string, { Graphics: { frameStats: { internalWidth: number; internalHeight: number } } }>)[k]!.Graphics.frameStats;
      return { css: [canvas.clientWidth, canvas.clientHeight], buffer: [s.internalWidth, s.internalHeight] };
    }, myco);
  /** Whether the buffer is the canvas's CSS size times one pixel ratio on both axes (rounding aside). */
  const fits = (s: { css: number[]; buffer: number[] }) => {
    const [cw, ch] = s.css as [number, number], [bw, bh] = s.buffer as [number, number];
    return cw > 0 && ch > 0 && bw > 0 && bh > 0 && Math.abs(bw / cw - bh / ch) < 0.02;
  };
  const before = await sizes();
  expect(fits(before)).toBe(true);

  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: Math.round(viewport.width * 0.75), height: Math.round(viewport.height * 0.85) });
  // The canvas was laid out again, and the frames since are built for its new size.
  await expect
    .poll(
      async () => {
        const now = await sizes();
        return now.css[0] !== before.css[0] && now.buffer[0] !== before.buffer[0] && fits(now);
      },
      { timeout: 30_000, message: "the frames are built for the canvas's new size" },
    )
    .toBe(true);
  // The picture fills the new box: the scene, not a black or cleared canvas.
  await expect.poll(() => blackShare(page), { timeout: 30_000 }).toBeLessThan(0.5);

  // And back: a second resize, to a larger size, behaves the same.
  const smaller = await sizes();
  await page.setViewportSize(viewport);
  await expect.poll(async () => {
    const now = await sizes();
    return now.css[0] > smaller.css[0] && now.buffer[0] > smaller.buffer[0] && fits(now);
  }, { timeout: 30_000 }).toBe(true);
  await expect.poll(() => blackShare(page), { timeout: 30_000 }).toBeLessThan(0.5);
  expect(seen.errors).toEqual([]);
});

test("on the worker, pointer input over the game view reaches a script through the public myco API", async ({ page }) => {
  const seen = watch(page);
  watchWorkers(page, seen);
  await playSample(page, "playground3d", true, true);

  // A system, as a game script defines one, keeps what `Input` says in the played World each frame.
  type Pointer = { x: number; y: number; down: boolean } | null;
  await page.evaluate((k) => {
    const g = globalThis as unknown as { playEngine?: { world: unknown } | null; e2ePointer?: Pointer };
    const m = (globalThis as unknown as Record<string, unknown>)[k] as {
      defineSystem(def: object): void;
      Input: { mousePosition: { x: number; y: number }; getMouseButton(button?: number): boolean };
    };
    g.e2ePointer = null;
    m.defineSystem({
      name: "e2e.PointerProbe",
      worlds: ["*"],
      onUpdate(_rows: unknown, state: { world: unknown }) {
        if (state.world !== g.playEngine?.world) return; // the played World's input, not the editor's
        const p = m.Input.mousePosition;
        g.e2ePointer = { x: p.x, y: p.y, down: m.Input.getMouseButton(0) };
      },
    });
  }, myco);
  const pointer = () => page.evaluate(() => (globalThis as unknown as { e2ePointer?: Pointer }).e2ePointer ?? null);
  const near = (p: Pointer, x: number, y: number) => !!p && Math.abs(p.x - x) <= 2 && Math.abs(p.y - y) <= 2;

  const box = (await gameView(page).boundingBox())!;
  // A move: the script reads the pointer where it is on the canvas, in canvas pixels from the top left.
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.5);
  await expect.poll(async () => near(await pointer(), box.width * 0.25, box.height * 0.5), { timeout: 30_000 }).toBe(true);
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.25, { steps: 4 });
  await expect.poll(async () => near(await pointer(), box.width * 0.75, box.height * 0.25), { timeout: 30_000 }).toBe(true);
  // A press and a release of the primary button.
  await page.mouse.down();
  await expect.poll(async () => (await pointer())?.down, { timeout: 30_000 }).toBe(true);
  await page.mouse.up();
  await expect.poll(async () => (await pointer())?.down, { timeout: 30_000 }).toBe(false);
  expect(seen.errors).toEqual([]);
});

// Task W5′: the worker recovers by itself. Nothing in the engine's public API reaches into the worker, so these cases
// act on the worker through Playwright's own handle on it (`page.workers()`, `Worker.evaluate`, which runs in the
// worker's global scope): browser objects only (`GPUDevice.prototype`, `setTimeout`), never an engine internal. The
// render core's worker is the one whose script is the `coreWorker` chunk.
type PageWorker = ReturnType<Page["workers"]>[number];
const isCoreWorker = (worker: PageWorker) => /coreWorker/.test(worker.url());
/** The render core's worker now running, once there is one that is not `not` (the one before a restart). */
async function coreWorker(page: Page, not: PageWorker | null = null): Promise<PageWorker> {
  await expect.poll(() => page.workers().some((w) => isCoreWorker(w) && w !== not), { timeout: 60_000, message: "the render core's worker runs" }).toBe(true);
  return page.workers().find((w) => isCoreWorker(w) && w !== not)!;
}
const deviceState = (page: Page) => page.evaluate((k) => (globalThis as unknown as Record<string, Myco>)[k].Graphics.deviceState, myco);
/** Records `Graphics.deviceState` at every task of the page from now on, as the page's device-loss case does. */
async function recordStates(page: Page): Promise<void> {
  await page.evaluate(([k, statesKey]) => {
    const g = globalThis as unknown as Record<string, unknown>;
    const graphics = (g[k] as Myco).Graphics;
    const states: string[] = [graphics.deviceState];
    g[statesKey] = states;
    const read = (): void => {
      const state = graphics.deviceState;
      if (states[states.length - 1] !== state) states.push(state);
      if (states.length < 8) setTimeout(read, 0);
    };
    setTimeout(read, 0);
  }, [myco, statesKey] as const);
}
const recordedStates = (page: Page) => page.evaluate((key) => (globalThis as unknown as Record<string, string[]>)[key], statesKey);

test("on the worker, a device lost in the worker comes back by itself: the device state goes lost then ready, frames resume and the canvas shows the scene again", async ({ page }) => {
  const seen = watch(page);
  watchWorkers(page, seen);
  const losses: string[] = [];
  page.on("console", (msg) => {
    if (/^\[myco\] the graphics device was lost/.test(msg.text())) losses.push(msg.text());
  });
  await playSample(page, "playground3d", true, true);
  await expect.poll(() => blackShare(page), { timeout: 30_000 }).toBeLessThan(0.5);
  const worker = await coreWorker(page);
  expect(seen.errors).toEqual([]);

  // In the worker: the render core's device is the one its frames encode on (`createCommandEncoder` is called on it
  // each frame); kept from the next call, then destroyed, as a test forces a loss on a real device.
  await recordStates(page);
  await worker.evaluate(() => {
    const proto = (globalThis as unknown as { GPUDevice: { prototype: { createCommandEncoder(...a: unknown[]): unknown } } }).GPUDevice.prototype;
    const encode = proto.createCommandEncoder;
    proto.createCommandEncoder = function (this: { destroy(): void }, ...args: unknown[]) {
      proto.createCommandEncoder = encode;
      const encoder = encode.apply(this, args);
      setTimeout(() => this.destroy(), 0);
      return encoder;
    };
  });

  await expect.poll(async () => (await recordedStates(page)).includes("lost"), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => deviceState(page), { timeout: 30_000 }).toBe("ready");
  expect(await recordedStates(page)).toEqual(["ready", "lost", "ready"]);
  expect(losses).toHaveLength(1);
  // The same worker: a lost device is not a dead worker.
  expect(page.workers().filter(isCoreWorker)).toEqual([worker]);
  const at = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 60_000 }).toBeGreaterThanOrEqual(at + 120);
  await expect.poll(() => blackShare(page), { timeout: 30_000 }).toBeLessThan(0.5);
  expect(seen.errors).toEqual([]);
});

/** A pointer probe, as the input case's: what `Input` says in the played World each frame. */
async function probePointer(page: Page): Promise<() => Promise<{ x: number; y: number; down: boolean } | null>> {
  await page.evaluate((k) => {
    const g = globalThis as unknown as { playEngine?: { world: unknown } | null; e2ePointer?: unknown };
    const m = (globalThis as unknown as Record<string, unknown>)[k] as {
      defineSystem(def: object): void;
      Input: { mousePosition: { x: number; y: number }; getMouseButton(button?: number): boolean };
    };
    g.e2ePointer = null;
    m.defineSystem({
      name: "e2e.PointerProbeAfterRestart",
      worlds: ["*"],
      onUpdate(_rows: unknown, state: { world: unknown }) {
        if (state.world !== g.playEngine?.world) return;
        const p = m.Input.mousePosition;
        g.e2ePointer = { x: p.x, y: p.y, down: m.Input.getMouseButton(0) };
      },
    });
  }, myco);
  return () => page.evaluate(() => ((globalThis as unknown as { e2ePointer?: { x: number; y: number; down: boolean } | null }).e2ePointer ?? null));
}

/** After a restart: a new core worker, frames running, the scene on the canvas, and pointer input still reaching a script. */
async function recovered(page: Page, before: PageWorker, seen: { errors: string[] }): Promise<void> {
  await coreWorker(page, before);
  await expect.poll(() => deviceState(page), { timeout: 30_000 }).toBe("ready");
  const at = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 60_000 }).toBeGreaterThanOrEqual(at + 120);
  await expect.poll(() => blackShare(page), { timeout: 30_000 }).toBeLessThan(0.5);
  // The game view's canvas is still the one input listens to: a move and a press reach the script.
  const pointer = await probePointer(page);
  const box = (await gameView(page).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.6);
  await expect.poll(async () => {
    const p = await pointer();
    return !!p && Math.abs(p.x - box.width * 0.3) <= 2 && Math.abs(p.y - box.height * 0.6) <= 2;
  }, { timeout: 30_000 }).toBe(true);
  await page.mouse.down();
  await expect.poll(async () => (await pointer())?.down, { timeout: 30_000 }).toBe(true);
  await page.mouse.up();
  expect(seen.errors).toEqual([]);
}

test("on the worker, a worker that throws is replaced by itself: one warning, a new worker, the scene again, and input still reaches a script", async ({ page }) => {
  const seen = watch(page);
  watchWorkers(page, seen);
  const restarts: string[] = [];
  page.on("console", (msg) => {
    if (/a new worker takes its place/.test(msg.text())) restarts.push(msg.text());
  });
  await playSample(page, "playground3d", true, true);
  await expect.poll(() => blackShare(page), { timeout: 30_000 }).toBeLessThan(0.5);
  const worker = await coreWorker(page);

  // An error nothing in the worker catches: the page's `Worker` fires `error`.
  await worker.evaluate(() => {
    setTimeout(() => {
      throw new Error("e2e: the worker throws");
    }, 0);
  });
  await expect.poll(() => restarts.length, { timeout: 30_000 }).toBe(1);
  expect(restarts[0]).toMatch(/the core frame's worker stopped: its script failed: .*e2e: the worker throws.*: a new worker takes its place \(restart 1 of 3 in a row\)/);
  // The worker's own console reports its uncaught error: that one is this case's, every other is not.
  await recovered(page, worker, { get errors() { return seen.errors.filter((e) => !/e2e: the worker throws/.test(e)); } });
  expect(restarts).toHaveLength(1);
});

test("on the worker, a worker that hangs is replaced once the page's frames find it silent", async ({ page }) => {
  const seen = watch(page);
  watchWorkers(page, seen);
  const restarts: string[] = [];
  page.on("console", (msg) => {
    if (/a new worker takes its place/.test(msg.text())) restarts.push(msg.text());
  });
  await playSample(page, "playground3d", true, true);
  await expect.poll(() => blackShare(page), { timeout: 30_000 }).toBeLessThan(0.5);
  const worker = await coreWorker(page);

  // The worker's thread busy for good: it answers nothing more. The page counts its own frames without an answer
  // (`HANG_MS`, ten seconds of the page's clock, over at least `HANG_MIN_FRAMES` page frames) and replaces it.
  await worker.evaluate(() => {
    setTimeout(() => {
      for (;;);
    }, 0);
  });
  await expect.poll(() => restarts.length, { timeout: 90_000 }).toBe(1);
  expect(restarts[0]).toMatch(/the core frame's worker did not answer its frames for \d+ s \(\d+ page frames\): a new worker takes its place \(restart 1 of 3 in a row\)/);
  await recovered(page, worker, seen);
  expect(restarts).toHaveLength(1);
});
