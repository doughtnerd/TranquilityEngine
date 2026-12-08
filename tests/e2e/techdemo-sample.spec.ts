import { readFileSync } from "node:fs";
import { expect, openEditor, type Page, play, test } from "./fixtures";
import { inLiveWorld } from "./liveWorld";
import { captureView, pixelsChanged, type ViewCapture } from "./viewCapture";

// The tech demo sample, "Golden Hour Harbour" (samples/techdemo, docs/design/techdemo/plan.md §5.1): it opens and plays in
// the editor. The first test plays it to the title screen and checks the game view keeps changing, the graphics tier is
// the project's default for this platform and nothing errors. The second watches the whole fly-through and the finale
// until the Credits screen opens, then drops to the Low tier and plays on (the fallback paths). What each station holds
// is checked headless in src/engine/tests/techdemo*.test.ts.
//
// The game is read through the public `myco` API only (`UIScreens`, `Graphics`, `Time`, `UIView.query`); its menus are
// driven as a player drives them, by focusing a button and pressing Enter.

/**
 * How long Play may take to start. Under the e2e browser's software GL it takes about 4–5 minutes: the script check,
 * importing 26 models (LOD levels, UV2) and loading the scene. Both tests are `@slow` for that reason.
 */
const START = 480_000;
/**
 * How long the game's loading screen may take to hand over to the title: it counts 30 warm-up frames after the settings
 * and the terrain load, and under software GL the first frames of this scene take seconds each while shaders compile.
 */
const LOAD = 300_000;
/** The fly-through plays at this game speed (`Time.timeScale`) in the @slow test, so its ~240 s fit a test. */
const TOUR_SPEED = 4;

/** The sample's graphics settings, as project.json writes them: the tier the game should start on is this platform's default. */
const graphics = (JSON.parse(readFileSync(new URL("../../samples/techdemo/project.json", import.meta.url), "utf8")) as { graphics: { defaultTier: string; platformDefaults?: Record<string, string> } }).graphics;

/**
 * Turns off the editor's "check scripts before Play" preference (ADR 0125), as a user can from the check's dialog. Under
 * the e2e browser's software GL the editor's scene view draws this scene at about a frame a second, and the check, whose
 * TypeScript worker is fed from the page, then takes minutes. The sample's scripts are type-checked by `npm run typecheck`.
 */
const skipScriptCheck = async (page: Page): Promise<void> => void (await page.addInitScript(() => localStorage.setItem("myco.editor.checkScriptsBeforePlay", "false")));

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(msg.text());
  });
  return errors;
}

interface DemoState {
  frame: number;
  /** The top UI screen's name (`loading`, `title`, `credits`…), null with none. */
  screen: string | null;
  screens: number;
  tier: string;
  defaultTier: string;
  platform: string;
  timeScale: number;
}

/** The running game's screens, graphics tier and clock, through the public `myco` API; null until the play World has stepped. */
const demoState = (page: Page): Promise<DemoState | null> =>
  inLiveWorld(page, null, (w, { myco }) => {
    if (!w || !myco.UIScreens || !myco.Graphics) return null;
    return {
      frame: w.time.frameCount,
      screen: (myco.UIScreens.current?.name as string | undefined) ?? null,
      screens: (myco.UIScreens.stack as unknown[]).length,
      tier: myco.Graphics.tier.name as string,
      defaultTier: myco.Graphics.defaultQuality as string,
      platform: myco.Graphics.platform as string,
      timeScale: myco.Time.timeScale as number,
    } satisfies DemoState;
  });

/** Focus a game UI button by its id (`UIView.query`, `UIButton.focused`) and press Enter, which clicks it (ADR 0340). */
async function pressButton(page: Page, id: string): Promise<void> {
  const focus = () =>
    inLiveWorld(
      page,
      null,
      (w, { myco, componentsOf }, id) => {
        if (!w) return false;
        type Button = { focused: boolean };
        for (const view of componentsOf<{ query(selector: string): { component: unknown } | null }>(w.root, myco.UIView)) {
          const button = view.query(`#${id}`)?.component as Button | undefined;
          if (!button) continue;
          button.focused = true;
          return button.focused;
        }
        return false;
      },
      id,
    );
  await expect.poll(focus, { message: `#${id} takes focus`, timeout: 15_000 }).toBe(true);
  await page.keyboard.press("Enter");
}

/** Wait until the game has stepped `n` more frames (software GL draws this scene at a few frames a second). */
async function frames(page: Page, n: number, timeout = 60_000): Promise<void> {
  const at = (await demoState(page))?.frame ?? 0;
  await expect.poll(async () => (await demoState(page))?.frame ?? 0, { timeout }).toBeGreaterThanOrEqual(at + n);
}

/**
 * The game view keeps changing for `seconds`: each capture, at least 2 s and 2 frames after the last, differs from it.
 * Compared at a small colour step (8): the title shot is mostly mist, and the sea moving behind it changes pixels by less
 * than `pixelsChanged`'s default 24 (37 and 38 of them did, in two failed runs). A view that stopped changes none at all.
 */
async function keepsChanging(page: Page, seconds: number, message: string): Promise<void> {
  const view = page.locator("#game-view canvas").first();
  let before: ViewCapture = await captureView(view);
  const until = Date.now() + seconds * 1000;
  for (let i = 1; Date.now() < until || i <= 2; i++) {
    const started = Date.now();
    await frames(page, 2);
    const wait = 2_000 - (Date.now() - started);
    if (wait > 0) await page.waitForTimeout(wait); // the game runs on meanwhile: the water, the clouds, the camera
    const now = await captureView(view);
    expect(pixelsChanged(before, now, 8), `${message} (capture ${i})`).toBeGreaterThan(50);
    before = now;
  }
}

test("the tech demo plays to its title: the view keeps changing on the platform's default tier, with no errors", { tag: "@slow" }, async ({ page }) => {
  test.setTimeout(900_000);
  const errors = trackErrors(page);
  await skipScriptCheck(page);
  await openEditor(page, { sample: "techdemo", timeout: 90_000 });
  await expect(page.locator(".project-name")).toHaveText("Golden Hour Harbour (tech demo) (sample, read-only)");

  await play(page, { startTimeout: START });
  // Keys go to the game from the window; take the page's focus off the Stop button.
  await page.locator("#game-view canvas").first().focus();

  // The loading screen (settings, the terrain's heights, warm-up frames) hands over to the title.
  await expect.poll(async () => (await demoState(page))?.screen, { timeout: LOAD, message: "the loading screen finishes" }).toBe("title");
  const state = (await demoState(page))!;
  expect(state.screens).toBe(1);

  // The tier is the project's default for this platform (web in a browser: no saved choice, no detection).
  expect(state.tier).toBe(state.defaultTier);
  expect(state.defaultTier).toBe(graphics.platformDefaults?.[state.platform] ?? graphics.defaultTier);

  await keepsChanging(page, 10, "the title shot moves (sea, clouds)");
  expect(errors).toEqual([]);
});

test("the tech demo's whole fly-through reaches the credits, then plays on at Low with no errors", { tag: "@slow" }, async ({ page }) => {
  test.setTimeout(1_500_000);
  const errors = trackErrors(page);
  await skipScriptCheck(page);
  await openEditor(page, { sample: "techdemo", timeout: 90_000 });
  await play(page, { startTimeout: START });
  await page.locator("#game-view canvas").first().focus();
  await expect.poll(async () => (await demoState(page))?.screen, { timeout: LOAD }).toBe("title");

  // Watch the tour: the title goes, the fly-through plays (sped up), then the finale, whose last cue opens the credits.
  await pressButton(page, "tour");
  await expect.poll(async () => (await demoState(page))?.screens, { timeout: 15_000, message: "the tour clears the screens" }).toBe(0);
  await inLiveWorld(page, null, (_w, { myco }, speed) => void (myco.Time.timeScale = speed), TOUR_SPEED);
  await expect.poll(async () => (await demoState(page))?.timeScale).toBe(TOUR_SPEED);
  await expect
    .poll(async () => (await demoState(page))?.screen ?? null, { timeout: 720_000, intervals: [2_000], message: "the fly-through and the finale end on the Credits screen" })
    .toBe("credits");

  // The lowest tier, at normal speed: Back to the title, and the game plays on.
  await inLiveWorld(page, null, (_w, { myco }) => {
    myco.Time.timeScale = 1;
    myco.Graphics.quality = "Low";
  });
  await expect.poll(async () => (await demoState(page))?.tier).toBe("Low");
  await pressButton(page, "credits-back");
  await expect.poll(async () => (await demoState(page))?.screen, { timeout: 15_000 }).toBe("title");
  await keepsChanging(page, 10, "the title shot moves at Low");
  expect((await demoState(page))!.tier).toBe("Low");

  await page.getByRole("button", { name: /Stop/ }).click();
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
