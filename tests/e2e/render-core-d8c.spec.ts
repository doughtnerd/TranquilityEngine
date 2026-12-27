// Task D8c′ (CM3 wave 2): the core frame draws a crowd on every tier (skinned, skinned far, vertex-animated, impostor
// cards), culled on the GPU. The reference harness's `crowds3d` (42 agents on four lanes, a lane a tier) is opened as the
// editor's test project from its saved files and played twice, once on Babylon's path and once with
// `Graphics.renderCore.frame` on, its clock stopped from the first frame on: both runs hold the same crowd, each agent at
// the phase its seed gave it. The core's frame must be free of errors and WebGPU complaints, must not say that it cannot
// draw crowds, and must show the crowd: its picture differs from the same frame with the Crowd's component gone. Its
// difference from Babylon's picture is recorded as an annotation.
//
// Everything goes through the public `myco` API (`Graphics.renderCore`, `Graphics.frameStats`, `Time.timeScale`,
// `Crowd.stats`), the editor's Play button, the page's console and captures. It needs a real WebGPU device: Chromium with
// a GPU. Written in the worktree of task D8c′ and never run there (its brief: parallel agents run no Playwright).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, type Hooks, openEditor, type Page, type ProjectFiles, test } from "./fixtures";
import { captureView, type ViewCapture } from "./viewCapture";
import { compareImages, isBlank } from "../../tools/render-core-proof/picture.mjs";

test.describe.configure({ mode: "serial", timeout: 300_000 });

type Stats = { drawCalls: number; triangles: number };
type CrowdStats = { agents: number; target: number; byTier: ArrayLike<number> };
type Myco = {
  Graphics: { renderCore: { frame: boolean }; frameStats: Stats; deviceState: string };
  Time: { timeScale: number };
  Crowd: unknown;
  GameObject: { findObjectsOfType(type: unknown): { running: boolean; stats: CrowdStats | null }[] };
};
const myco = "__myco";
const gameView = (page: Page) => page.locator("#game-view canvas").first();
const gpuComplaint = /GPUValidationError|validation error|\[Invalid |is invalid|WebGPU: /i;
const FIXTURE = join("tools", "render-core-frame", "fixtures", "crowds3d");

/** The fixture's saved files (its README aside), as the editor's test project takes them; `crowd` false: without its Crowd node. */
function fixtureFiles(crowd: boolean): ProjectFiles {
  const files: ProjectFiles = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (entry !== "README.md") files[relative(FIXTURE, path).split("\\").join("/")] = /\.json$/.test(entry) ? readFileSync(path, "utf8") : new Uint8Array(readFileSync(path));
    }
  };
  walk(FIXTURE);
  const project = JSON.parse(files["project.json"] as string) as Record<string, unknown>;
  files["project.json"] = JSON.stringify({ ...project, mainScene: (project.mainScene as string | undefined) ?? "scenes/main.scene.json" });
  if (!crowd) {
    const scene = JSON.parse(files["scenes/main.scene.json"] as string) as { nodes: { id: string }[] };
    files["scenes/main.scene.json"] = JSON.stringify({ ...scene, nodes: scene.nodes.filter((n) => n.id !== "crowd") });
  }
  return files;
}

const playFrames = (page: Page) => page.evaluate(() => (window as unknown as Hooks).playEngine?.world.time.frameCount ?? 0);

interface Played {
  readonly shot: ViewCapture;
  readonly stats: Stats;
  readonly crowd: { agents: number; target: number; byTier: number[] } | null;
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  readonly device: string;
}

/** Plays the fixture with its clock stopped, waits for its crowd and 120 frames more, and captures the game view. */
async function played(page: Page, core: boolean, crowd = true): Promise<Played> {
  const errors: string[] = [], warnings: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" || gpuComplaint.test(msg.text())) errors.push(msg.text());
    else if (msg.type() === "warning") warnings.push(msg.text());
  });
  await openEditor(page, { files: fixtureFiles(crowd), viewport: { width: 1600, height: 1000 }, timeout: 120_000 });
  await page.evaluate(
    ([k, core]) => {
      const m = (globalThis as unknown as Record<string, Myco>)[k as string];
      m.Graphics.renderCore.frame = core as boolean;
      m.Time.timeScale = 0; // the crowd's agents stay where their seed puts them
      const button = [...document.querySelectorAll("button")].find((b) => /^Play the open scene/.test(b.title));
      if (!button) throw new Error("no Play button");
      button.click();
    },
    [myco, core] as const,
  );
  await expect(page.getByRole("button", { name: "Stop", exact: true, description: /^Stop playing/ })).toBeVisible({ timeout: 120_000 });
  // Play mode may set the clock again: stopped here too, and the crowd is still the seed's (it spawns on its first step)
  await page.evaluate((k) => void ((globalThis as unknown as Record<string, Myco>)[k].Time.timeScale = 0), myco);
  const stats = () =>
    page.evaluate((k) => {
      const m = (globalThis as unknown as Record<string, Myco>)[k];
      const s = m.GameObject.findObjectsOfType(m.Crowd)[0]?.stats;
      return s ? { agents: s.agents, target: s.target, byTier: Array.from(s.byTier) } : null;
    }, myco);
  if (crowd) await expect.poll(async () => (await stats())?.agents ?? 0, { timeout: 120_000 }).toBeGreaterThan(0);
  const at = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(at + 120);
  return {
    shot: await captureView(gameView(page)),
    stats: await page.evaluate((k) => ({ ...(globalThis as unknown as Record<string, Myco>)[k].Graphics.frameStats }), myco),
    crowd: await stats(),
    device: await page.evaluate((k) => (globalThis as unknown as Record<string, Myco>)[k].Graphics.deviceState, myco),
    errors,
    warnings,
  };
}

test("crowds3d: the core frame draws a crowd on its four tiers", async ({ browser }) => {
  const run = async (core: boolean, crowd = true): Promise<Played> => {
    const page = await browser.newPage();
    try {
      return await played(page, core, crowd);
    } finally {
      await page.close();
    }
  };
  const control = await run(false);
  expect(control.errors).toEqual([]);
  const drawn = await run(true);
  expect(drawn.errors).toEqual([]);
  expect(drawn.device).toBe("ready");
  expect(drawn.warnings.filter((t) => /does not draw crowds|\[myco\] crowds:/.test(t))).toEqual([]);
  for (let tier = 1; tier <= 4; tier++) expect(drawn.crowd!.byTier[tier], `agents on tier ${tier}`).toBeGreaterThan(0);
  expect(isBlank(drawn.shot), "the core's capture is one flat colour").toBe(false);

  const without = await run(true, false);
  expect(without.errors).toEqual([]);
  const shown = compareImages(without.shot, drawn.shot);
  expect(shown.share, "the crowd's share of the core's picture").toBeGreaterThan(0.001);

  const vs = compareImages(control.shot, drawn.shot);
  const numbers = `core against Babylon: ${vs.mae.toFixed(4)} levels, ${(vs.share * 100).toFixed(3)} % over 8; the crowd covers ${(shown.share * 100).toFixed(3)} %; tiers ${drawn.crowd!.byTier.join("/")} against ${control.crowd!.byTier.join("/")}; draws ${drawn.stats.drawCalls} against ${control.stats.drawCalls}`;
  test.info().annotations.push({ type: "picture", description: numbers });
  console.log(`[render-core-d8c] crowds3d: ${numbers}`);
});
