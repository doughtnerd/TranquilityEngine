// Task X4 (CM3 wave 4): the smoke cases of the kinds that had none on the page: terrain and its details, skinned meshes,
// morphed and skinned ones, and instances culled on the GPU. (Clusters' shadows: `render-core-x4-clustershadows.spec.ts`;
// the same fixtures in the worker: `render-core-w12a.spec.ts`.)
//
// Each fixture of the reference harness (`tools/render-core-frame/fixtures/`) is opened as the editor's test project
// and played on Babylon's path and with `Graphics.renderCore.frame` on. In each arm the kind itself is taken out of the
// picture and put back (its nodes set inactive, its details' density set to 0): what changes is the kind's own pixels.
// A case waits for those pixels and, on the core, for the kind's counter above 0; it compares the share of the picture
// the kind covers, and where, between the two arms. The whole pictures' difference is recorded as an annotation.
//
// The project is served as the harness serves it (`tools/render-core-frame/project.mjs`): its World starts with a time
// scale of 0, so both arms draw the same moment, on a tier with nothing that moves between frames.
//
// The kind's counter is ruling R156's: `World.render.diagnostics().features.coreFrame.counters`. A build whose core
// surface reports no such field fails the case with that said. Everything else is the public `myco` API, the editor's
// Play button, the page's console and captures. It needs a real WebGPU device: Chromium with a GPU. Written in the
// worktree of task X4 and never run there (parallel agents run no Playwright).
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, type Hooks, openEditor, type Page, type ProjectFiles, test } from "./fixtures";
import { inLiveWorld } from "./liveWorld";
import { captureView, pixelsChanged, steadyView, type ViewCapture } from "./viewCapture";
import { compareImages } from "../../tools/render-core-proof/picture.mjs";
// @ts-expect-error -- a plain .mjs with no declarations; the two names used are typed below
import * as harness from "../../tools/render-core-frame/project.mjs";

test.describe.configure({ mode: "serial", timeout: 300_000 });

type Tier = Record<string, unknown> & { name: string };
const { HARNESS_SHADOW_TIER_VALUES, harnessProject } = harness as {
  HARNESS_SHADOW_TIER_VALUES: Tier;
  harnessProject(project: unknown, o: { tier: Tier; extraTiers?: Tier[] }): { project: Record<string, unknown> };
};
/** The harness's shadow tier with the screen-space effects off too: neither arm draws what the other lacks. */
const PLAIN: Tier = { ...HARNESS_SHADOW_TIER_VALUES, name: "X4", ambientOcclusion: "off", ssr: "off", ssgi: "off" };
/** The same without a terrain's details. */
const BARE: Tier = { ...PLAIN, name: "X4Bare", detailDensity: 0 };
/** The same with an occlusion buffer: the tier on which a view's instances are culled on the GPU. */
const CULLED: Tier = { ...PLAIN, name: "X4Culled", occlusionBuffer: "low", occluderBudget: 10000, occlusionViews: 1 };

type Stats = { drawCalls: number; triangles: number };
type Myco = { Graphics: { renderCore: { frame: boolean; worker: boolean }; quality: string; frameStats: Stats; deviceState: string } };
type Counter = "gpuCulledInstances" | "skinnedVertices" | "terrainPatches" | "terrainTiles";
const myco = "__myco";
const gameView = (page: Page) => page.locator("#game-view canvas").first();
const gpuComplaint = /GPUValidationError|validation error|\[Invalid |is invalid|WebGPU: |Tint WGSL|error parsing WGSL/i;
const playFrames = (page: Page) => page.evaluate(() => (window as unknown as Hooks).playEngine?.world.time.frameCount ?? 0);
const stats = (page: Page) => page.evaluate((k) => ({ ...(globalThis as unknown as Record<string, Myco>)[k].Graphics.frameStats }), myco);

/** A fixture's saved files (its README aside): its JSON as text, the rest as bytes; its project held still on `tier`. */
function fixtureFiles(name: string, tier: Tier, extraTiers: Tier[]): ProjectFiles {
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
  const { project } = harnessProject(JSON.parse(files["project.json"] as string), { tier, extraTiers });
  files["project.json"] = JSON.stringify({ ...project, mainScene: "scenes/main.scene.json" });
  return files;
}

/** The page's errors and WebGPU complaints. */
function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" || gpuComplaint.test(msg.text())) errors.push(msg.text());
  });
  return errors;
}

async function framesPass(page: Page, frames: number): Promise<void> {
  const at = await playFrames(page);
  await expect.poll(() => playFrames(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(at + frames);
}

/** A steady picture of what the World holds now: 30 frames on (a change made from here is in them), then two captures alike. */
async function settled(page: Page): Promise<ViewCapture> {
  await framesPass(page, 30);
  return steadyView(gameView(page));
}

/** The share of a capture that is not its top left pixel's colour. */
function drawnShare(shot: ViewCapture): number {
  let n = 0;
  for (let i = 0; i < shot.data.length; i += shot.channels) if ([0, 1, 2].some((c) => Math.abs(shot.data[i + c]! - shot.data[c]!) > 24)) n++;
  return n / (shot.width * shot.height);
}

/** Plays `files` on Babylon's path or the core's, and waits until the fixture's ground is in the picture (a play's first frames are the background alone). */
async function play(page: Page, files: ProjectFiles, tier: Tier, core: boolean): Promise<void> {
  await openEditor(page, { files, viewport: { width: 1600, height: 1000 }, timeout: 120_000 });
  await expect.poll(() => page.evaluate((k) => (globalThis as unknown as Record<string, Myco>)[k].Graphics.quality, myco), { timeout: 30_000, message: "the editor runs on the project's tier" }).toBe(tier.name);
  await page.evaluate(
    ([k, core]) => {
      const switches = (globalThis as unknown as Record<string, Myco>)[k as string].Graphics.renderCore;
      switches.frame = core as boolean;
      switches.worker = false;
      const button = [...document.querySelectorAll("button")].find((b) => /^Play the open scene/.test(b.title));
      if (!button) throw new Error("no Play button");
      button.click();
    },
    [myco, core] as const,
  );
  await expect(page.getByRole("button", { name: "Stop", exact: true, description: /^Stop playing/ })).toBeVisible({ timeout: 120_000 });
  await expect.poll(async () => drawnShare(await captureView(gameView(page))), { timeout: 120_000, message: "the fixture is in the picture" }).toBeGreaterThan(0.25);
}

/**
 * The core surface's counter `name` of its last frame (R156). -1 while the World's surface has no core part yet;
 * throws when it has one that reports no counters, or not this one.
 */
async function counter(page: Page, name: Counter): Promise<number> {
  const read = await inLiveWorld(
    page,
    null,
    (w, _tools, name: string) => {
      type Drawn = { render: { diagnostics(): { features: { coreFrame?: { counters?: Record<string, number> } } } } | null };
      const part = (w as unknown as Drawn | null)?.render?.diagnostics().features.coreFrame;
      return { started: !!part, value: part?.counters?.[name] ?? null };
    },
    name,
  );
  if (!read.started) return -1;
  if (read.value === null) throw new Error(`this build does not report features.coreFrame.counters.${name} in the surface's diagnostics (ruling R156, task X1)`);
  return read.value;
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
const setQuality = (page: Page, tier: Tier) => page.evaluate(([k, q]) => void ((globalThis as unknown as Record<string, Myco>)[k!].Graphics.quality = q!), [myco, tier.name] as const);

interface Kind {
  readonly shot: ViewCapture;
  readonly without: ViewCapture;
  /** 1 where the picture with the kind differs from the one without it. */
  readonly mask: Uint8Array;
  readonly share: number;
}

/**
 * The kind's own pixels: the picture without it (`out`), then with it again (`back`), which is waited for until more than
 * `least` of the picture is the kind's. Taken out once more at the end: the two pictures without it must be the same,
 * or something else was still arriving and its pixels would count as the kind's. `whileOut` runs with the kind out.
 */
async function kindPixels(page: Page, who: string, least: number, out: () => Promise<unknown>, back: () => Promise<unknown>, whileOut?: () => Promise<unknown>): Promise<Kind> {
  await settled(page);
  await out();
  const first = await settled(page);
  await whileOut?.();
  await back();
  let shot = first;
  await expect.poll(async () => compareImages(first, (shot = await settled(page))).share, { timeout: 90_000, message: `${who}: the kind's share of the picture` }).toBeGreaterThan(least);
  await out();
  const without = await settled(page);
  expect(compareImages(first, without).share, `${who}: the picture without the kind is the same both times`).toBeLessThan(0.002);
  await back();
  shot = await settled(page);
  const pixels = shot.width * shot.height, mask = new Uint8Array(pixels);
  let n = 0;
  for (let p = 0; p < pixels; p++) {
    const i = p * shot.channels;
    if ([0, 1, 2].some((c) => Math.abs(shot.data[i + c]! - without.data[i + c]!) > 24)) (mask[p] = 1), n++;
  }
  expect(n / pixels, `${who}: the kind is back in the picture`).toBeGreaterThan(least / 2);
  return { shot, without, mask, share: n / pixels };
}

/** The two arms' pixels of a kind: the pixels in both over the pixels in either. */
function overlap(a: Kind, b: Kind): number {
  expect([b.shot.width, b.shot.height], "the two arms' views are one size").toEqual([a.shot.width, a.shot.height]);
  let both = 0, either = 0;
  for (let p = 0; p < a.mask.length; p++) {
    both += a.mask[p]! & b.mask[p]!;
    either += a.mask[p]! | b.mask[p]!;
  }
  return both / either;
}

function record(fixture: string, numbers: string): void {
  test.info().annotations.push({ type: "picture", description: numbers });
  console.log(`[render-core-x4] ${fixture}: ${numbers}`);
}

/** What the core says when it does not draw a kind of these cases. */
const notDrawn = /does not draw (?:terrain|skinned|"skinning"|"terrain")/;

/** Runs `measure` on a page of its own playing `fixture` on Babylon's path, then on the core's; no arm may say an error. */
async function bothArms<T>(browser: import("@playwright/test").Browser, fixture: string, tier: Tier, extraTiers: Tier[], measure: (page: Page, core: boolean, who: string) => Promise<T>): Promise<[babylon: T, core: T]> {
  const out: T[] = [];
  for (const core of [false, true]) {
    const page = await browser.newPage();
    try {
      const errors = watch(page), refused: string[] = [];
      page.on("console", (msg) => {
        if (notDrawn.test(msg.text())) refused.push(msg.text());
      });
      await play(page, fixtureFiles(fixture, tier, extraTiers), tier, core);
      out.push(await measure(page, core, core ? "the core frame" : "Babylon"));
      expect(await page.evaluate((k) => (globalThis as unknown as Record<string, Myco>)[k].Graphics.deviceState, myco)).toBe("ready");
      expect(errors).toEqual([]);
      expect(refused).toEqual([]);
    } finally {
      await page.close();
    }
  }
  return [out[0]!, out[1]!];
}

/** The core's kind against Babylon's: about as much of the picture, and in the same place. */
function expectSameKind(babylon: Kind, core: Kind, bounds: { ratio: number; overlap: number | null }): string {
  const ratio = core.share / babylon.share, same = overlap(babylon, core), vs = compareImages(babylon.shot, core.shot);
  const line = `share core ${core.share.toFixed(4)} Babylon ${babylon.share.toFixed(4)}, overlap ${same.toFixed(3)}; core against Babylon ${vs.mae.toFixed(4)} levels, ${(vs.share * 100).toFixed(3)} % over 8`;
  expect(ratio, line).toBeGreaterThan(1 / bounds.ratio);
  expect(ratio, line).toBeLessThan(bounds.ratio);
  if (bounds.overlap !== null) expect(same, line).toBeGreaterThan(bounds.overlap);
  return line;
}

const TERRAINS = ["tile-0-0", "tile-1-0", "tile-0-1", "tile-1-1", "outcrop"];

test("terrain3d: the core frame draws the terrain and its details where Babylon draws them", async ({ browser }) => {
  const [babylon, core] = await bothArms(browser, "terrain3d", PLAIN, [BARE], async (page, onCore, who) => {
    let patches = 0, tiles = 0;
    if (onCore) await expect.poll(() => counter(page, "terrainPatches"), { timeout: 60_000, message: "terrain patches drawn" }).toBeGreaterThan(0);
    const details = await kindPixels(page, `${who}, the details`, 0.005, () => setQuality(page, BARE), () => setQuality(page, PLAIN));
    const ground = await kindPixels(
      page,
      `${who}, the terrain`,
      0.2,
      async () => expect(await setActive(page, TERRAINS, false), "the fixture's terrains").toBe(TERRAINS.length),
      () => setActive(page, TERRAINS, true),
      // the control: the counter counts the terrain, and nothing else
      async () => onCore && (await expect.poll(() => counter(page, "terrainPatches"), { timeout: 30_000, message: "patches drawn with no terrain" }).toBe(0)),
    );
    if (onCore) {
      await expect.poll(async () => (patches = await counter(page, "terrainPatches")), { timeout: 30_000 }).toBeGreaterThan(0);
      tiles = await counter(page, "terrainTiles");
      expect(tiles, "terrains with a patch drawn").toBeGreaterThan(0);
    }
    return { details, ground, patches, tiles };
  });
  const ground = expectSameKind(babylon.ground, core.ground, { ratio: 1.33, overlap: 0.7 });
  // a blade is a pixel or two wide and the two wind functions differ (the fixture's README, point 5): how much, not where
  const details = expectSameKind(babylon.details, core.details, { ratio: 2, overlap: null });
  record("terrain3d", `ground ${ground}; details ${details}; ${core.patches} patches of ${core.tiles} terrains`);
});

for (const [fixture, nodes] of [
  ["skinned3d", ["rig4-a-body", "rig4-b-body", "rig8-body", "morph"]],
  ["skinmorph3d", ["both-a-body", "both-b-body", "bind-body"]],
] as const) {
  test(`${fixture}: the core frame draws deformed meshes, and their shadows, where Babylon draws them`, async ({ browser }) => {
    const [babylon, core] = await bothArms(browser, fixture, PLAIN, [], async (page, onCore, who) => {
      let vertices = 0;
      if (onCore) await expect.poll(() => counter(page, "skinnedVertices"), { timeout: 60_000, message: "vertices the skin kernel wrote" }).toBeGreaterThan(0);
      const kind = await kindPixels(
        page,
        who,
        0.01,
        async () => expect(await setActive(page, nodes, false), "the fixture's deformed meshes").toBe(nodes.length),
        () => setActive(page, nodes, true),
        async () => onCore && (await expect.poll(() => counter(page, "skinnedVertices"), { timeout: 30_000, message: "vertices written with no deformed mesh drawn" }).toBe(0)),
      );
      if (onCore) await expect.poll(async () => (vertices = await counter(page, "skinnedVertices")), { timeout: 30_000 }).toBeGreaterThan(0);
      return { kind, vertices };
    });
    // a mesh in its rest pose, or morphed after its joints, is elsewhere: the overlap says so
    const line = expectSameKind(babylon.kind, core.kind, { ratio: 1.33, overlap: 0.7 });
    record(fixture, `${line}; ${core.vertices} vertices skinned`);
  });
}

test("occluded3d: instances behind the wall are culled on the GPU, and the picture is the one with nothing culled", async ({ browser }) => {
  const [babylon, core] = await bothArms(browser, "occluded3d", CULLED, [PLAIN], async (page, onCore, who) => {
    const out = async () => expect(await setActive(page, ["crates"], false), "the crates' group").toBe(1);
    const kind = await kindPixels(page, who, 0.005, out, () => setActive(page, ["crates"], true));
    if (!onCore) return { kind, line: "" };

    let culled = 0;
    await expect.poll(async () => (culled = await counter(page, "gpuCulledInstances")), { timeout: 60_000, message: "instances the GPU's cull left out" }).toBeGreaterThan(0);
    const shot = await settled(page), on = await stats(page);
    // the control: the same scene on a tier without an occlusion buffer, where no view is culled on the GPU
    await setQuality(page, PLAIN);
    await expect.poll(() => counter(page, "gpuCulledInstances"), { timeout: 60_000, message: "instances culled on a tier with no occlusion buffer" }).toBe(0);
    const open = await settled(page), off = await stats(page);
    expect(pixelsChanged(shot, open, 2), "nothing visible was culled").toBe(0);
    expect(on.triangles, "the cull leaves triangles out").toBeLessThan(off.triangles);
    return { kind, line: `${culled} instances culled, triangles ${on.triangles} against ${off.triangles} with no cull, draws ${on.drawCalls} against ${off.drawCalls}` };
  });
  record("occluded3d", `crates ${expectSameKind(babylon.kind, core.kind, { ratio: 1.33, overlap: 0.7 })}; ${core.line}`);
});
