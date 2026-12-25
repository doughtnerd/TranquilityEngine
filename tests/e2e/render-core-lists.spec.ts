import { expect, type Hooks, openEditor, type Locator, type Page, play, test } from "./fixtures";
import { exportAndServe, type Served, stopServed } from "./audioExport";
import { captureView, type ViewCapture } from "./viewCapture";
import { coreFallbackProblem } from "../../tools/render-core-proof/coreGuard.mjs";
import { compareImages, isBlank } from "../../tools/render-core-proof/picture.mjs";

// The render core's lists against the TypeScript renderer's, as a player sees them (ADR 0827, 0829; the stages plan's
// seam T7): a game is played, its clock stopped, and its view captured with `Graphics.renderCore` off, on and off
// again. The core's picture must be the TypeScript renderer's by the proof's picture measure
// (tools/render-core-proof/picture.mjs): the mean error in levels and the share of pixels over 8 levels, read against
// what the renderer differs from itself by between two captures (its temporal effects keep running with the clock
// stopped).
//
// Everything is read through the public `myco` API (`Graphics.renderCore`, `Graphics.frameStats`, `Time.timeScale`),
// the page's console and captures. That the core really built the lists is read from the console: the engine warns
// there when a renderer falls back to the TypeScript path with the switch on (coreGuard.mjs).
//
// One case a stage: this file grows as the stages build (lights, picking, the mesh feed, a forced memory growth). It is
// the check the coordinator runs alone at each wave's merge; the exported game's case is @slow (it exports).

// Each case plays a 3D game at the High tier: one at a time (two GPU-heavy pages of one browser build can stall each
// other on some drivers; tests/e2e/README.md).
test.describe.configure({ mode: "serial", timeout: 240_000 });

type Switches = { extraction: boolean; casterFeed: boolean; cascades: boolean };
type Myco = { Graphics: { renderCore: Switches; frameStats: { triangles: number } }; Time: { timeScale: number } };

const myco = "__myco";
const triangles = (page: Page) => page.evaluate((k) => (globalThis as unknown as Record<string, Myco | undefined>)[k]?.Graphics.frameStats.triangles ?? 0, myco);
const setLists = (page: Page, on: boolean) =>
  page.evaluate(
    ([k, v]) => {
      const g = (globalThis as unknown as Record<string, Myco>)[k as string].Graphics.renderCore;
      g.extraction = v as boolean;
      g.casterFeed = v as boolean;
    },
    [myco, on] as const,
  );
const stopClock = (page: Page) => page.evaluate((k) => void ((globalThis as unknown as Record<string, Myco>)[k].Time.timeScale = 0), myco);

/** What the page said and fetched that tells whether the core's lists ran. */
interface Seen {
  errors: string[];
  /** The engine's warnings that a renderer never got the core. */
  fallbacks: string[];
  /** The engine's warning that a World has no LOD group, so the core lists nothing in it (`coreFeeds.ts`, gap G7). */
  listless: string[];
  /** Requests for the core's wasm module (made only once a switch is on). */
  modules: string[];
}

/** The engine's line for a World the core lists nothing in (keep in step with `offerListlessFeed`). */
const LISTLESS = /^\[myco\] Graphics\.renderCore\.extraction is on, but this World has no LOD group/;

/** The page's errors, the engine's warnings about the core, and its requests for the core's module. */
function watch(page: Page): Seen {
  const seen: Seen = { errors: [], fallbacks: [], listless: [], modules: [] };
  page.on("pageerror", (err) => seen.errors.push(err.message));
  page.on("request", (request) => {
    if (/myco_render[^/]*\.wasm(\?|$)/.test(request.url())) seen.modules.push(request.url());
  });
  page.on("console", (msg) => {
    const text = msg.text();
    if (coreFallbackProblem(text)) seen.fallbacks.push(text);
    else if (LISTLESS.test(text)) seen.listless.push(text);
    else if (msg.type() === "error") seen.errors.push(text);
  });
  return seen;
}

/** Frames the browser has presented since the page loaded, counted in the page (the clock is stopped, so the World's frame count is not read). */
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

interface Numbers {
  mae: number;
  share: number;
}
const worst = (list: Numbers[]): Numbers => ({ mae: Math.max(...list.map((x) => x.mae)), share: Math.max(...list.map((x) => x.share)) });
const median = (values: number[]): number => {
  const s = [...values].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/**
 * The lists on against off, for a game that is drawing with its clock about to stop. Captures: off three times (the
 * renderer against itself: the baseline, its largest pair), on twice, off again. The change is the median of the on
 * captures against the off ones beside them. One page load, so the baseline gets half again of headroom; a list that
 * loses an object, a transform or a material is tens of times over it.
 *
 * `lists` says what the World is: `"core"`, a World with an LOD group, where the core must have built the lists (its
 * module fetched, and none of the engine's warnings for a path that leaves the lists to the TypeScript renderer);
 * `"listless"`, a World without one, where the engine must say that the core lists nothing (gap G7: the picture is the
 * TypeScript renderer's in both arms, and the case shows only that the switch harms nothing).
 */
async function listsMatch(page: Page, view: Locator, seen: Seen, lists: "core" | "listless"): Promise<void> {
  await stopClock(page);
  const shot = async (): Promise<ViewCapture> => {
    await afterPresented(page, 30); // the temporal resolve converges on the stopped scene
    return captureView(view);
  };
  const off = [await shot(), await shot(), await shot()];
  await setLists(page, true);
  await afterPresented(page, 120); // the core's module loads, and its first lists replace the TypeScript ones
  const on = [await shot(), await shot()];
  const drawnOn = await triangles(page); // the frame's triangles with the core running: Babylon's draws and the core's
  await setLists(page, false);
  await afterPresented(page, 60);
  off.push(await shot());

  for (const image of [...off, ...on]) expect(isBlank(image), "a capture is one flat colour").toBe(false);
  const baseline = worst([compareImages(off[0], off[1]), compareImages(off[1], off[2]), compareImages(off[0], off[2]), compareImages(off[2], off[3])]);
  const changes = [compareImages(off[2], on[0]), compareImages(off[2], on[1]), compareImages(off[3], on[0]), compareImages(off[3], on[1])];
  const change = { mae: median(changes.map((c) => c.mae)), share: median(changes.map((c) => c.share)) };
  const numbers = `lists on against off: ${change.mae.toFixed(4)} levels, ${(change.share * 100).toFixed(3)} % over 8; the renderer against itself: ${baseline.mae.toFixed(4)} levels, ${(baseline.share * 100).toFixed(3)} %`;
  test.info().annotations.push({ type: "picture", description: numbers });
  console.log(`[render-core-lists] ${test.info().titlePath.slice(1).join(" › ")}: ${numbers}`);

  expect(seen.fallbacks, "the render core never ran for a renderer").toEqual([]);
  expect(seen.modules.length, "the core's module was fetched once the switch went on").toBeGreaterThan(0);
  if (lists === "core") expect(seen.listless, "the core listed nothing in this World").toEqual([]);
  else expect(seen.listless.length, "the engine says the core lists nothing in a World with no LOD group").toBeGreaterThan(0);
  expect(drawnOn, "Graphics.frameStats.triangles with the lists on").toBeGreaterThan(0);
  expect(change.mae, `mean error in levels (the renderer against itself: ${baseline.mae})`).toBeLessThanOrEqual(baseline.mae * 1.5 + 0.02);
  expect(change.share, `share of pixels over 8 levels (the renderer against itself: ${baseline.share})`).toBeLessThanOrEqual(baseline.share * 1.5 + 0.0005);
  expect(seen.errors).toEqual([]);
}

/** Open a sample in the editor, play it, and wait until its game view draws and its opening has settled. */
async function playSample(page: Page, sample: string, settleFrames: number): Promise<Locator> {
  await openEditor(page, { sample, timeout: 120_000 });
  await play(page, { startTimeout: 120_000 });
  await expect.poll(() => triangles(page), { timeout: 120_000 }).toBeGreaterThan(0);
  const frames = () => page.evaluate(() => (window as unknown as Hooks).playEngine?.world.time.frameCount ?? 0);
  const start = await frames();
  await expect.poll(frames, { timeout: 120_000 }).toBeGreaterThanOrEqual(start + settleFrames);
  return page.locator("#game-view canvas").first();
}

/** Which samples' Worlds the core lists in: Night City has LOD groups (its props); the 3D playground has none (gap G7). */
const WORLDS = { playground3d: "listless", nightcity: "core" } as const;

test("the 3D playground draws the same picture from the core's lists as from the TypeScript renderer's", async ({ page }) => {
  const seen = watch(page);
  const view = await playSample(page, "playground3d", 120);
  await listsMatch(page, view, seen, WORLDS.playground3d);
});

// The shipped form: the exported player has no editor around it (its own start-up, its own canvas, the samples' real
// loading). Night City is the proof's scene (10,000 drawables, instanced and skinned), played here as a game starts it.
for (const sample of ["playground3d", "nightcity"] as const) {
  test.describe(`the exported ${sample} game`, { tag: "@slow" }, () => {
    test.describe.configure({ timeout: 600_000 });
    let served: Served | undefined;
    test.beforeAll(async () => void (served = await exportAndServe(sample, ["--no-audio-convert"])));
    test.afterAll(() => stopServed(served));

    test("draws the same picture from the core's lists as from the TypeScript renderer's", async ({ page }) => {
      const seen = watch(page);
      await page.goto(served!.url);
      await expect.poll(() => triangles(page), { timeout: 240_000 }).toBeGreaterThan(0);
      await afterPresented(page, 240);
      await listsMatch(page, page.locator("canvas").first(), seen, WORLDS[sample]);
    });
  });
}
