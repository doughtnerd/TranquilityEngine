// Tasks W12a and W12b (CM3 waves 1 to 3): the core frame in a worker draws what the page's core frame draws. Each
// fixture of the reference harness (`tools/render-core-frame/fixtures/`: `instances3d`, groups of renderers drawn as
// instances; `static3d`, static blocks; `graph3d`, a lit shader graph registered with the core; `clusters3d`, a mesh
// drawn by clusters, its pages streamed; `lightmap3d`, a baked scene and its atlases) is opened as the editor's test project from its saved files, played with
// `Graphics.renderCore.frame` on, once with `Graphics.renderCore.worker` off and once on, its clock stopped, and the
// two frames compared: the same draws (`Graphics.frameStats.drawCalls` and `triangles`, which the worker's answers
// carry, task S1), and the worker's picture against the page's by the proof's picture measure, recorded as an
// annotation.
//
// The kinds of task X4 (CM3 wave 4: terrain, skinned and morphed meshes, instances culled on the GPU, crowds, impostors,
// hair, skin and eyes) are served as the harness serves them (`tools/render-core-frame/project.mjs`): the World held at
// time 0 from its first step, on a tier with nothing that moves between frames. Each waits for the kind itself in both
// arms (its nodes taken out and put back must change the picture; a crowd's agents, the groups' levels), then for a
// still picture; and the worker's picture must be the page's. Clusters' shadows need the export:
// `render-core-x4-clustershadows.spec.ts`.
//
// Everything goes through the public `myco` API (`Graphics.renderCore`, `Graphics.frameStats`, `Time.timeScale`), the
// editor's Play button, the page's and its workers' consoles, the page's list of workers and captures. That the worker
// drew: the render core's worker runs once the frames were captured, and the console never said that the page draws
// instead (the surface says so when it falls back, and stops the worker). It needs a real WebGPU device: Chromium with a GPU. Written in the worktree of task W12a and never run there (its brief: parallel
// agents run no Playwright); the coordinator runs it on the merged result.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, type Hooks, openEditor, type Page, type ProjectFiles, test } from "./fixtures";
import { inLiveWorld } from "./liveWorld";
import { captureView, steadyView, type ViewCapture } from "./viewCapture";
import { compareImages, isBlank } from "../../tools/render-core-proof/picture.mjs";
// @ts-expect-error -- a plain .mjs with no declarations; the two names used are typed below
import * as harness from "../../tools/render-core-frame/project.mjs";

test.describe.configure({ mode: "serial", timeout: 300_000 });

type Stats = { drawCalls: number; triangles: number };
type Myco = { Graphics: { renderCore: { frame: boolean; worker: boolean }; frameStats: Stats; deviceState: string }; Time: { timeScale: number } };
const myco = "__myco";
const gameView = (page: Page) => page.locator("#game-view canvas").first();
type Tier = Record<string, unknown> & { name: string };
const { HARNESS_SHADOW_TIER_VALUES, harnessProject } = harness as {
  HARNESS_SHADOW_TIER_VALUES: Tier;
  harnessProject(project: unknown, o: { tier: Tier; extraTiers?: Tier[] }): { project: Record<string, unknown> };
};
/** The harness's shadow tier with the screen-space effects off too. */
const PLAIN: Tier = { ...HARNESS_SHADOW_TIER_VALUES, name: "X4", ambientOcclusion: "off", ssr: "off", ssgi: "off" };
/** The same with an occlusion buffer: the tier on which a view's instances are culled on the GPU. */
const CULLED: Tier = { ...PLAIN, name: "X4Culled", occlusionBuffer: "low", occluderBudget: 10000, occlusionViews: 1 };
/** What Chrome says on the console, as a warning, when a WebGPU call fails validation. */
const gpuComplaint = /GPUValidationError|validation error|\[Invalid |is invalid|WebGPU: /i;

/**
 * A fixture's saved files (its README aside), as the editor's test project takes them: its JSON as text, the rest (images,
 * glTF, crowd bakes) as bytes; its scene the one opened. With `tier`, the project as the harness serves it on that tier.
 */
function fixtureFiles(name: string, tier: Tier | null): ProjectFiles {
  const root = join("tools", "render-core-frame", "fixtures", name);
  const files: ProjectFiles = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (entry !== "README.md") files[relative(root, path).split("\\").join("/")] = entry.endsWith(".json") ? readFileSync(path, "utf8") : new Uint8Array(readFileSync(path));
    }
  };
  walk(root);
  const saved = JSON.parse(files["project.json"] as string) as Record<string, unknown>;
  const project = tier ? harnessProject(saved, { tier, extraTiers: tier === PLAIN ? [] : [PLAIN] }).project : saved;
  files["project.json"] = JSON.stringify({ ...project, mainScene: "scenes/main.scene.json" });
  return files;
}

/** The page's and its workers' errors and WebGPU complaints. */
function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  const listen = (msg: { type(): string; text(): string }) => {
    if (msg.type() === "error" || gpuComplaint.test(msg.text())) errors.push(msg.text());
  };
  page.on("console", listen);
  page.on("worker", (worker) => worker.on("console", listen));
  return errors;
}

const playFrames = (page: Page) => page.evaluate(() => (window as unknown as Hooks).playEngine?.world.time.frameCount ?? 0);
const stats = (page: Page) => page.evaluate((k) => ({ ...(globalThis as unknown as Record<string, Myco>)[k].Graphics.frameStats }), myco);

/** Opens `fixture`, turns the core frame on (and the worker with `worker`) and presses Play in one task of the page; waits 120 frames. */
async function playFixture(page: Page, fixture: string, worker: boolean, tier: Tier | null = null): Promise<void> {
  await openEditor(page, { files: fixtureFiles(fixture, tier), viewport: { width: 1600, height: 1000 }, timeout: 120_000 });
  await page.evaluate(
    ([k, worker]) => {
      const graphics = (globalThis as unknown as Record<string, Myco>)[k as string].Graphics;
      graphics.renderCore.frame = true;
      graphics.renderCore.worker = worker as boolean;
      const button = [...document.querySelectorAll("button")].find((b) => /^Play the open scene/.test(b.title));
      if (!button) throw new Error("no Play button");
      button.click();
    },
    [myco, worker] as const,
  );
  await expect(page.getByRole("button", { name: "Stop", exact: true, description: /^Stop playing/ })).toBeVisible({ timeout: 120_000 });
  const start = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(start + 120);
}

/** The clock stopped, 60 more frames, then the frame's draws and two captures of the game view 30 frames apart. */
async function stoppedFrame(page: Page): Promise<{ stats: Stats; shots: ViewCapture[] }> {
  await page.evaluate((k) => void ((globalThis as unknown as Record<string, Myco>)[k].Time.timeScale = 0), myco);
  const after = async (n: number) => {
    const at = await playFrames(page);
    await expect.poll(() => playFrames(page), { timeout: 60_000 }).toBeGreaterThanOrEqual(at + n);
  };
  await after(60);
  const s = await stats(page);
  const first = await captureView(gameView(page));
  await after(30);
  return { stats: s, shots: [first, await captureView(gameView(page))] };
}

/** The render core's workers now running on the page, by their script (the editor has workers of its own). */
const renderWorkers = (page: Page) => page.workers().filter((w) => /coreworker/i.test(w.url())).length;
/** The lines a worker surface says when the page's core frame draws in its place. Listened to from the page's start. */
function watchFallback(page: Page): string[] {
  const said: string[] = [];
  page.on("console", (msg) => {
    if (/core frame draws on the page instead/.test(msg.text())) said.push(msg.text());
  });
  return said;
}

for (const fixture of ["instances3d", "static3d", "graph3d", "clusters3d", "lightmap3d"] as const) {
  test(`${fixture}: the core frame in a worker draws the frame the page's core frame draws`, async ({ browser }) => {
    const onPage = await browser.newPage();
    const inWorker = await browser.newPage();
    try {
      // The page's core frame: the control.
      const pageErrors = watch(onPage);
      await playFixture(onPage, fixture, false);
      const control = await stoppedFrame(onPage);
      expect(pageErrors).toEqual([]);
      expect(control.stats.triangles, "the page's core frame draws the fixture").toBeGreaterThan(0);
      await onPage.close();

      // The worker's.
      const workerErrors = watch(inWorker), fallback = watchFallback(inWorker);
      await playFixture(inWorker, fixture, true);
      await expect.poll(() => renderWorkers(inWorker), { timeout: 60_000, message: "the render core's worker runs" }).toBeGreaterThan(0);
      const drawn = await stoppedFrame(inWorker);
      expect(fallback, "the worker draws, not the page in its place").toEqual([]);
      expect(renderWorkers(inWorker), "the render core's worker still runs").toBeGreaterThan(0);
      expect(workerErrors).toEqual([]);
      expect(await inWorker.evaluate((k) => (globalThis as unknown as Record<string, Myco>)[k].Graphics.deviceState, myco)).toBe("ready");

      for (const shot of [...control.shots, ...drawn.shots]) expect(isBlank(shot), "a capture is one flat colour").toBe(false);
      // The same draws: the worker's core planned and drew the World the page's packets described.
      expect(drawn.stats.drawCalls).toBe(control.stats.drawCalls);
      expect(drawn.stats.triangles).toBe(control.stats.triangles);
      // The worker's picture is the page's; each against itself (its clock stopped) is recorded.
      const vs = compareImages(control.shots[1]!, drawn.shots[1]!);
      const self = [compareImages(control.shots[0]!, control.shots[1]!), compareImages(drawn.shots[0]!, drawn.shots[1]!)];
      const numbers = `worker against page: ${vs.mae.toFixed(4)} levels, ${(vs.share * 100).toFixed(3)} % over 8; page against itself ${self[0]!.mae.toFixed(4)}, worker against itself ${self[1]!.mae.toFixed(4)}`;
      test.info().annotations.push({ type: "picture", description: numbers });
      console.log(`[render-core-w12a] ${fixture}: ${numbers}`);
      expect(vs.share, numbers).toBeLessThan(0.005);
    } finally {
      if (!onPage.isClosed()) await onPage.close();
      await inWorker.close();
    }
  });
}

/** What an arm of a kind has of it, besides its pixels: a count that must be above 0 before the arm is compared. */
type Ready = (page: Page) => Promise<number>;

const setQuality = (page: Page, tier: Tier) => page.evaluate(([k, q]) => void ((globalThis as unknown as Record<string, { Graphics: { quality: string } }>)[k!].Graphics.quality = q!), [myco, tier.name] as const);

/**
 * The triangles the occlusion cull leaves out of a frame: the frame's on the plain tier (nothing culled) less its own on
 * the culling tier, which is left on. The core's counts are read back a few frames late, so each tier has 30 frames.
 */
const culled: Ready = async (page) => {
  await setQuality(page, PLAIN);
  await settled(page);
  const open = (await stats(page)).triangles;
  await setQuality(page, CULLED);
  await settled(page);
  return open - (await stats(page)).triangles;
};

/** The crowd's agents once every one its lanes ask for is there and every tier but the heroes' has some; 0 before. */
const agents: Ready = (page) =>
  inLiveWorld(page, null, (w, { myco, componentsOf }) => {
    const crowd = w && componentsOf<{ stats: { agents: number; target: number; byTier: Uint32Array } | null }>(w.root, myco.Crowd)[0]?.stats;
    return crowd && crowd.agents === 42 && crowd.target === 42 && [1, 2, 3, 4].every((tier) => crowd.byTier[tier]! > 0) ? crowd.agents : 0;
  });

/** The groups that show their impostor, once `mesh` shows its mesh and `fade` and `card` their impostors; 0 before. */
const cards: Ready = (page) =>
  inLiveWorld(page, null, (w, { myco, componentsOf }) => {
    if (!w) return 0;
    const groups = componentsOf<{ node: { name: string }; currentLevel: number; visibility: string }>(w.root, myco.LODGroup);
    const shows = (name: string, level: number) => groups.some((g) => g.node.name === name && g.currentLevel === level && g.visibility === "drawn");
    return shows("mesh", 0) && shows("fade", 1) && shows("card", 1) ? 2 : 0;
  });

/** The kinds of task X4: the tier, what to wait for, the nodes that are the kind, and the least of the picture they cover. */
const KINDS: Record<string, { tier: Tier; ready: Record<string, Ready>; nodes: readonly string[]; least: number }> = {
  terrain3d: { tier: PLAIN, ready: {}, nodes: ["tile-0-0", "tile-1-0", "tile-0-1", "tile-1-1", "outcrop"], least: 0.2 },
  skinned3d: { tier: PLAIN, ready: {}, nodes: ["rig4-a-body", "rig4-b-body", "rig8-body", "morph"], least: 0.01 },
  skinmorph3d: { tier: PLAIN, ready: {}, nodes: ["both-a-body", "both-b-body", "bind-body"], least: 0.01 },
  occluded3d: { tier: CULLED, ready: { "triangles culled": culled }, nodes: ["crates"], least: 0.005 },
  crowds3d: { tier: PLAIN, ready: { "crowd agents": agents }, nodes: ["crowd"], least: 0.005 },
  impostor3d: { tier: PLAIN, ready: { "impostor cards": cards }, nodes: ["fade", "card"], least: 0.001 },
  hairskineye3d: { tier: PLAIN, ready: {}, nodes: ["hair-flow", "hair-tangent", "skin-maps", "skin-plain", "eye-maps", "eye-plain"], least: 0.02 },
};

/** 30 frames on (a change made from here is in them), then two captures alike. */
async function settled(page: Page): Promise<ViewCapture> {
  const at = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(at + 30);
  return steadyView(gameView(page));
}

/** Sets every node of the played World named in `names` active or not. Returns how many there were. */
const setActive = (page: Page, names: readonly string[], active: boolean) =>
  inLiveWorld(
    page,
    null,
    (w, _tools, { names, active }: { names: readonly string[]; active: boolean }) => {
      type Node = NonNullable<typeof w>["root"] & { setActive(active: boolean): void };
      const found: Node[] = [];
      const visit = (n: Node): void => {
        if (names.includes(n.name)) found.push(n);
        for (const child of n.children) visit(child as Node);
      };
      visit(w!.root as Node);
      for (const n of found) n.setActive(active);
      return found.length;
    },
    { names, active },
  );

for (const [fixture, kind] of Object.entries(KINDS)) {
  test(`${fixture}: the core frame in a worker draws the kind the page's core frame draws`, async ({ browser }) => {
    /** One arm: played, the kind waited for, its still picture and draws, then the share of the picture the kind is. */
    const arm = async (worker: boolean): Promise<{ shot: ViewCapture; stats: Stats; share: number; said: string }> => {
      const who = worker ? "the worker" : "the page";
      const page = await browser.newPage();
      try {
        const errors = watch(page), fallback = watchFallback(page);
        await playFixture(page, fixture, worker, kind.tier);
        expect(await page.evaluate((k) => (globalThis as unknown as Record<string, { Graphics: { quality: string } }>)[k].Graphics.quality, myco), "the game runs on the case's tier").toBe(kind.tier.name);
        if (worker) await expect.poll(() => renderWorkers(page), { timeout: 60_000, message: "the render core's worker runs" }).toBeGreaterThan(0);
        // the kind's own pixels: out, then back until they are there (a crowd starts anew when put back: its agents say it is there)
        if (fixture !== "crowds3d") {
          expect(await setActive(page, kind.nodes, false), "the kind's nodes").toBe(kind.nodes.length);
          const without = await settled(page);
          await setActive(page, kind.nodes, true);
          await expect.poll(async () => compareImages(without, await settled(page)).share, { timeout: 90_000, message: `${who}: the kind's share of the picture` }).toBeGreaterThan(kind.least);
        }
        const said: string[] = [];
        for (const [what, ready] of Object.entries(kind.ready)) {
          let value = 0;
          await expect.poll(async () => (value = await ready(page)),{ timeout: 90_000, message: `${who}: ${what}` }).toBeGreaterThan(0);
          said.push(`${value} ${what}`);
        }
        // still: what the last of its meshes, textures and pipelines brought is in the picture
        let shot = await settled(page);
        await expect.poll(async () => compareImages(shot, (shot = await settled(page))).share, { timeout: 90_000, message: `${who}: the picture is still` }).toBeLessThan(0.0001);
        expect(isBlank(shot), "a capture is one flat colour").toBe(false);
        const drawn = await stats(page);
        expect(await setActive(page, kind.nodes, false), "the kind's nodes").toBe(kind.nodes.length);
        const { share } = compareImages(shot, await settled(page));
        expect(share, `${who}: the kind's share of the picture`).toBeGreaterThan(kind.least);
        expect(errors).toEqual([]);
        expect(fallback, "the worker draws, not the page in its place").toEqual([]);
        if (worker) expect(renderWorkers(page), "the render core's worker still runs").toBeGreaterThan(0);
        expect(await page.evaluate((k) => (globalThis as unknown as Record<string, Myco>)[k].Graphics.deviceState, myco)).toBe("ready");
        return { shot, stats: drawn, share, said: said.join(", ") };
      } finally {
        await page.close();
      }
    };
    const control = await arm(false);
    const drawn = await arm(true);
    const vs = compareImages(control.shot, drawn.shot);
    const numbers =
      `worker against page: ${vs.mae.toFixed(4)} levels, ${(vs.share * 100).toFixed(3)} % over 8; the kind's share worker ${drawn.share.toFixed(4)} page ${control.share.toFixed(4)}` +
      (drawn.said ? `; worker ${drawn.said}; page ${control.said}` : "");
    test.info().annotations.push({ type: "picture", description: numbers });
    console.log(`[render-core-w12a] ${fixture}: ${numbers}`);
    expect(control.stats.triangles, "the page's core frame draws the fixture").toBeGreaterThan(0);
    expect(drawn.stats.drawCalls).toBe(control.stats.drawCalls);
    expect(drawn.stats.triangles).toBe(control.stats.triangles);
    expect(vs.share, numbers).toBeLessThan(0.005);
  });
}
