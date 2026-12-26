// The core frame's smoke spec (ADR 0834; plan `docs/plans/2026-12-core-frame.md`, seam T13). It needs a real WebGPU
// device: Chromium with a GPU.
import { expect, type Hooks, openEditor, type Page, play, test } from "./fixtures";

// With `Graphics.renderCore.frame` on, a World made afterwards draws its whole frame in the render core: there is no
// Babylon surface behind it and no fallback inside a frame. Each wave of the build grows this spec by what the frame
// can show by then. Today (milestone CM1, wave 1) the frame has a device, a frame graph and stub passes, so the spec
// checks what a person would see first: the game's World starts, runs frames without a page error, says once for each
// thing it cannot draw yet which task adds it, and loads the GPU build of the core (never the null-device build, which
// is for unit tests). With the switch off nothing of the core frame is loaded.
//
// What it does not show yet (the wave's review, 2026-12-25): until a present surface is attached (task D23, wave 2) the
// frame has no surface size, so no target is made and no GPU command but the frame's end runs. The case that proves
// GPU work is D23's (a cleared, tone-mapped canvas presents). Until then the spec watches for what a broken frame
// would say: a frame the core refuses (one console error a status) and a WebGPU validation message.
//
// Everything goes through the public `myco` API (`Graphics.renderCore`), the editor's Play button, the page's console
// and its requests.

test.describe.configure({ mode: "serial", timeout: 240_000 });

type Myco = { Graphics: { renderCore: { frame: boolean } } };
const myco = "__myco";
const cannotDraw = /^\[myco\] the core frame does not draw (.+) yet/;

/** The page's errors and the core frame's "cannot draw yet" warnings, as the console gives them. */
function watch(page: Page): { errors: string[]; cannot: string[] } {
  const seen = { errors: [] as string[], cannot: [] as string[] };
  page.on("pageerror", (err) => seen.errors.push(err.message));
  page.on("console", (msg) => {
    const text = msg.text();
    if (cannotDraw.test(text)) seen.cannot.push(text);
    else if (msg.type() === "error" || /WebGPU|GPUValidationError|validation error/i.test(text)) seen.errors.push(text);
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
async function playSample(page: Page, sample: string, frame: boolean): Promise<void> {
  await openEditor(page, { sample, timeout: 120_000 });
  if (!frame) await play(page, { startTimeout: 120_000 });
  else {
    await page.evaluate((k) => {
      (globalThis as unknown as Record<string, Myco>)[k].Graphics.renderCore.frame = true;
      const button = [...document.querySelectorAll("button")].find((b) => /^Play the open scene/.test(b.title));
      if (!button) throw new Error("no Play button");
      button.click();
    }, myco);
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
});
