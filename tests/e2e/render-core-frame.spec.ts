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
  for (const text of seen.cannot) expect(text).toMatch(/\(task [A-Z]+[0-9]+[a-z]?[′″]?\); drawn without it\.$/);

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

test("with the switch and the worker switch on, a played World's core frame runs in a worker: the page's frames run, no error is raised, and the canvas shows the scene", async ({ page }) => {
  const seen = watch(page);
  // A worker's console is its own: its errors are the page's to see too.
  page.on("worker", (worker) => {
    worker.on("console", (msg) => {
      if (msg.type() === "error" || gpuComplaint.test(msg.text())) seen.errors.push(msg.text());
    });
  });
  await playSample(page, "playground3d", true, true);

  // A worker is running: the page's own public list of its workers (the engine's other workers, the occlusion culler's
  // and the like, may be there too, so the worker is looked for by its name, `myco-render-core`, which is in its url).
  await expect.poll(() => page.workers().length, { timeout: 60_000 }).toBeGreaterThan(0);
  expect(seen.errors).toEqual([]);

  // The page's frames keep running while the worker draws.
  const at = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 60_000 }).toBeGreaterThanOrEqual(at + 120);
  expect(seen.errors).toEqual([]);

  // The canvas the worker presents to shows the scene, not black (the worker's frame is the same lit frame the page's is).
  await expect.poll(() => blackShare(page), { timeout: 30_000 }).toBeLessThan(0.5);
  expect(seen.errors).toEqual([]);
});
