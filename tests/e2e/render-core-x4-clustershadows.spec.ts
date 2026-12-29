// Task X4 (CM3 wave 4): the clusters' shadows (R133, R137), on the page's core frame and on the worker's. The reference
// harness's `clustershadows3d` is a cluster mesh drawn three times under a cascaded sun; one ball (`ball-unseen`) is out
// of the frame and only its shadow is in it, so taking that ball out and putting it back changes the pixels of a
// cluster mesh's shadow and nothing else. The export is what builds the cluster pages (`render-core-d8b.spec.ts`), so
// the fixture is exported from a copy whose project is served as the harness serves it: its World held at time 0, on
// the harness's shadow tier.
//
// A case waits until clusters are drawn (`Graphics.frameStats.clusterTriangles`), then until the ball put back brings its
// shadow's pixels, then for a still picture. The World's nodes are reached as a game script reaches them, by the World
// a system defined through `myco.defineSystem` is given (as `liveWorld.ts` does in the editor). That the worker drew:
// the render core's worker runs once the frames were captured, and the console never said that the page draws instead.
//
// What the pictures cannot tell is that a shadow was cast by the clusters rather than by a stand-in mesh of the same
// outline; the harness's shadow sets compare that.
//
// It needs a real WebGPU device and a built player (`npm run build`). `@slow`: it runs under the slow project alone.
// Written in the worktree of task X4 and never run there (parallel agents run no Playwright).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "./fixtures";
import { captureView, steadyView, type ViewCapture } from "./viewCapture";
import { compareImages } from "../../tools/render-core-proof/picture.mjs";
// @ts-expect-error -- a plain .mjs with no declarations; the two names used are typed below
import * as harness from "../../tools/render-core-frame/project.mjs";

test.describe.configure({ mode: "serial", timeout: 600_000 });

type Tier = Record<string, unknown> & { name: string };
const { HARNESS_SHADOW_TIER_VALUES, harnessProject } = harness as {
  HARNESS_SHADOW_TIER_VALUES: Tier;
  harnessProject(project: unknown, o: { tier: Tier }): { project: Record<string, unknown> };
};
const TIER: Tier = { ...HARNESS_SHADOW_TIER_VALUES, name: "X4", ambientOcclusion: "off", ssr: "off", ssgi: "off" };

type Arm = "babylon" | "page" | "worker";
type Stats = { drawCalls: number; triangles: number; clusterTriangles: number };
interface Node {
  readonly name: string;
  readonly children: Node[];
  setActive(active: boolean): void;
}
interface World {
  readonly root: Node;
}
type Myco = {
  Graphics: { renderCore: { frame: boolean; worker: boolean }; clusters: boolean; quality: string; frameStats: Stats; deviceState: string };
  Time: { frameCount: number };
  defineSystem(def: { name: string; onUpdate(rows: unknown, state: { world: World }): void }): unknown;
};
const myco = "__myco";
/** Where the spec's system keeps the World in the page. */
const WORLD = "__x4World";
const NAMES = ["ball-seen", "ball-mirrored", "ball-unseen"];
const gpuComplaint = /GPUValidationError|validation error|\[Invalid |is invalid|WebGPU: |Tint WGSL|error parsing WGSL/i;
/** What `frame/clusterRows.ts` and `frame/worldScan.ts` say when a cluster mesh is not drawn by its clusters, or a page is left out. */
const clusterComplaint = /cluster mesh's records did not reach|cluster pages a view wanted found no room|page could not be read|does not draw cluster-rendered meshes/;

interface Served {
  url: string;
  dir: string;
  server: ChildProcess;
}

/** Exports the fixture from a copy with the project held still on `TIER`, and serves the export. */
function exportAndServe(): Promise<Served> {
  const dir = mkdtempSync(join(tmpdir(), "myco-x4-clustershadows3d-"));
  const project = join(dir, "project"), out = join(dir, "web");
  cpSync(join("tools", "render-core-frame", "fixtures", "clustershadows3d"), project, { recursive: true });
  const file = join(project, "project.json");
  writeFileSync(file, JSON.stringify(harnessProject(JSON.parse(readFileSync(file, "utf8")), { tier: TIER }).project));
  const result = spawnSync(process.execPath, ["src/export/cli.mjs", project, "--out", out], { encoding: "utf8" });
  if (result.status !== 0) {
    rmSync(dir, { recursive: true, force: true });
    throw new Error(`export of clustershadows3d failed (is the player built? npm run build):\n${result.stdout}\n${result.stderr}`);
  }
  const server = spawn(process.execPath, [join(out, "serve.mjs"), "0"], { stdio: ["ignore", "pipe", "inherit"] });
  return new Promise((resolve, reject) => {
    let text = "";
    server.stdout!.on("data", (chunk: Buffer) => {
      text += chunk.toString();
      const match = /http:\/\/[\d.]+:\d+\//.exec(text);
      if (match) resolve({ url: match[0], dir, server });
    });
    server.on("exit", (code) => reject(new Error(`serve.mjs exited (${code}): ${text}`)));
  });
}

/** In the page, before its scripts: the public switches, set the moment the player publishes the engine module, before its first World. */
function installSwitches({ key, arm }: { key: string; arm: Arm }): void {
  let engine: Myco | undefined;
  Object.defineProperty(globalThis, key, {
    configurable: true,
    enumerable: true,
    get: () => engine,
    set(value: Myco) {
      engine = value;
      value.Graphics.renderCore.frame = arm !== "babylon";
      value.Graphics.renderCore.worker = arm === "worker";
      value.Graphics.clusters = true;
    },
  });
}

/** In the page, once a World runs: the system that keeps the World it is given. */
function keepWorld({ key, into }: { key: string; into: string }): void {
  const g = globalThis as unknown as Record<string, unknown>;
  (g[key] as Myco).defineSystem({
    name: "e2e.X4World",
    onUpdate(_rows, { world }) {
      g[into] = world;
    },
  });
}

/** The render core's workers now running on the page, by their script. */
const renderWorkers = (page: Page) => page.workers().filter((w) => /coreworker/i.test(w.url())).length;

/** The World's frame count; 0 until the player has a World (`Time` throws before). */
const frameCount = (page: Page) =>
  page.evaluate((k) => {
    try {
      return (globalThis as unknown as Record<string, Myco | undefined>)[k]?.Time.frameCount ?? 0;
    } catch {
      return 0;
    }
  }, myco);
const canvas = (page: Page) => page.locator("#game canvas").first();
const graphics = (page: Page) =>
  page.evaluate((k) => {
    const g = (globalThis as unknown as Record<string, Myco>)[k].Graphics;
    return { quality: g.quality, device: g.deviceState, stats: { ...g.frameStats } };
  }, myco);

/** 30 frames on (a change made from here is in them), then two captures alike. */
async function settled(page: Page): Promise<ViewCapture> {
  const at = await frameCount(page);
  await expect.poll(() => frameCount(page), { timeout: 120_000 }).toBeGreaterThanOrEqual(at + 30);
  return steadyView(canvas(page));
}

async function setActive(page: Page, names: readonly string[], active: boolean): Promise<void> {
  const found = await page.evaluate(
    ({ k, names, active }) => {
      const nodes: Node[] = [];
      const visit = (n: Node): void => {
        if (names.includes(n.name)) nodes.push(n);
        n.children.forEach(visit);
      };
      visit((globalThis as unknown as Record<string, World>)[k].root);
      for (const n of nodes) n.setActive(active);
      return nodes.length;
    },
    { k: WORLD, names, active },
  );
  expect(found, `the fixture's ${names.join(", ")}`).toBe(names.length);
}

/** The share of a capture that is not its top left pixel's colour. */
function drawnShare(shot: ViewCapture): number {
  let n = 0;
  for (let i = 0; i < shot.data.length; i += shot.channels) if ([0, 1, 2].some((c) => Math.abs(shot.data[i + c]! - shot.data[c]!) > 24)) n++;
  return n / (shot.width * shot.height);
}

/** 1 where the two captures differ by more than 24 in a channel; and the share of the picture that does. */
function changed(a: ViewCapture, b: ViewCapture): { mask: Uint8Array; share: number } {
  expect([b.width, b.height]).toEqual([a.width, a.height]);
  const pixels = a.width * a.height, mask = new Uint8Array(pixels);
  let n = 0;
  for (let p = 0; p < pixels; p++) if ([0, 1, 2].some((c) => Math.abs(a.data[p * a.channels + c]! - b.data[p * b.channels + c]!) > 24)) (mask[p] = 1), n++;
  return { mask, share: n / pixels };
}

/** The pixels in both masks over the pixels in either. */
function overlap(a: Uint8Array, b: Uint8Array): number {
  let both = 0, either = 0;
  for (let p = 0; p < a.length; p++) {
    both += a[p]! & b[p]!;
    either += a[p]! | b[p]!;
  }
  return both / either;
}

interface Loaded {
  readonly shot: ViewCapture;
  /** The unseen ball's shadow, and all three balls with their shadows. */
  readonly shadow: { mask: Uint8Array; share: number };
  readonly balls: { mask: Uint8Array; share: number };
  readonly stats: Stats;
}

/** One load of the export on `arm`, waited for as the file's header says. */
async function loaded(page: Page, url: string, arm: Arm): Promise<Loaded> {
  const errors: string[] = [], complaints: string[] = [], fallback: string[] = [];
  const listen = (msg: { type(): string; text(): string }) => {
    if (/core frame draws on the page instead/.test(msg.text())) fallback.push(msg.text());
    if (msg.type() === "error" || gpuComplaint.test(msg.text())) errors.push(msg.text());
    else if (clusterComplaint.test(msg.text())) complaints.push(msg.text());
  };
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", listen);
  page.on("worker", (worker) => worker.on("console", listen));
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.addInitScript(installSwitches, { key: myco, arm });
  await page.goto(url);
  await expect.poll(() => frameCount(page), { timeout: 180_000 }).toBeGreaterThan(0);
  expect((await graphics(page)).quality, "the player runs on the project's tier").toBe(TIER.name);
  await page.evaluate(keepWorld, { key: myco, into: WORLD });
  await expect.poll(() => page.evaluate((k) => k in globalThis, WORLD), { timeout: 30_000, message: "the spec's system runs" }).toBe(true);
  await expect.poll(async () => drawnShare(await captureView(canvas(page))), { timeout: 120_000, message: `${arm}: the fixture is in the picture` }).toBeGreaterThan(0.25);

  if (arm === "worker") await expect.poll(() => renderWorkers(page), { timeout: 60_000, message: "the render core's worker runs" }).toBeGreaterThan(0);
  // clusters are drawn: otherwise the export built none, or their pages never came, and nothing below is about clusters
  await expect.poll(async () => (await graphics(page)).stats.clusterTriangles, { timeout: 90_000, message: `${arm}: the fixture's clusters are drawn` }).toBeGreaterThan(0);
  // the shadow: out with its ball, and back with it
  await setActive(page, ["ball-unseen"], false);
  const lit = await settled(page);
  await setActive(page, ["ball-unseen"], true);
  await expect.poll(async () => changed(lit, await settled(page)).share, { timeout: 90_000, message: `${arm}: the unseen ball's shadow` }).toBeGreaterThan(0.001);

  // The shadow's pages stream in, and its cascade is drawn again as they do: until 60 frames change nothing.
  await expect
    .poll(
      async () => {
        const before = await settled(page);
        await settled(page);
        return changed(before, await settled(page)).share;
      },
      { timeout: 120_000, message: `${arm}: the picture is still` },
    )
    .toBeLessThan(0.0001);
  const shot = await settled(page), { stats } = await graphics(page);
  await setActive(page, ["ball-unseen"], false);
  const shadow = changed(shot, await settled(page));
  await setActive(page, NAMES, false);
  const balls = changed(shot, await settled(page));
  expect(shadow.share, `${arm}: the unseen ball's shadow is in the picture`).toBeGreaterThan(0.001);
  expect(balls.share, `${arm}: the balls are in the picture`).toBeGreaterThan(0.01);

  expect((await graphics(page)).device).toBe("ready");
  expect(errors).toEqual([]);
  if (arm !== "babylon") expect(complaints, "every cluster mesh is drawn by its clusters, every wanted page in").toEqual([]);
  expect(fallback, "the worker draws, not the page in its place").toEqual([]);
  if (arm === "worker") expect(renderWorkers(page), "the render core's worker still runs").toBeGreaterThan(0);
  return { shot, shadow, balls, stats };
}

test.describe("clustershadows3d on the core frame", { tag: "@slow" }, () => {
  let served: Served | undefined;
  let onPage: Loaded | undefined;
  test.beforeAll(async () => void (served = await exportAndServe()));
  test.afterAll(() => {
    served?.server.kill();
    if (served) rmSync(served.dir, { recursive: true, force: true });
  });
  const run = async (browser: import("@playwright/test").Browser, arm: Arm): Promise<Loaded> => {
    const page = await browser.newPage();
    try {
      return await loaded(page, served!.url, arm);
    } finally {
      await page.close();
    }
  };
  const record = (numbers: string): void => {
    test.info().annotations.push({ type: "picture", description: numbers });
    console.log(`[render-core-x4] clustershadows3d ${numbers}`);
  };

  test("clustershadows3d: the core frame casts cluster meshes by their clusters, where Babylon casts them", async ({ browser }) => {
    const babylon = await run(browser, "babylon");
    onPage = await run(browser, "page");
    const vs = compareImages(babylon.shot, onPage.shot);
    const ratio = onPage.shadow.share / babylon.shadow.share, same = overlap(babylon.shadow.mask, onPage.shadow.mask), balls = overlap(babylon.balls.mask, onPage.balls.mask);
    const numbers =
      `page: ${onPage.stats.clusterTriangles} cluster triangles, Babylon ${babylon.stats.clusterTriangles}; the unseen ball's shadow core ${onPage.shadow.share.toFixed(4)} Babylon ${babylon.shadow.share.toFixed(4)}, ` +
      `overlap ${same.toFixed(3)}; all balls' overlap ${balls.toFixed(3)}; core against Babylon ${vs.mae.toFixed(4)} levels, ${(vs.share * 100).toFixed(3)} % over 8`;
    record(numbers);
    expect(ratio, numbers).toBeGreaterThan(0.75);
    expect(ratio, numbers).toBeLessThan(1.33);
    expect(same, numbers).toBeGreaterThan(0.7);
    expect(balls, numbers).toBeGreaterThan(0.7);
  });

  test("clustershadows3d: the core frame in a worker draws the picture the page's core frame draws", async ({ browser }) => {
    onPage ??= await run(browser, "page"); // alone (--grep): its own control
    const drawn = await run(browser, "worker");
    const vs = compareImages(onPage.shot, drawn.shot);
    const numbers =
      `worker: ${drawn.stats.clusterTriangles} cluster triangles, page ${onPage.stats.clusterTriangles}; worker against page: ${vs.mae.toFixed(4)} levels, ${(vs.share * 100).toFixed(3)} % over 8; ` +
      `draws ${drawn.stats.drawCalls} against ${onPage.stats.drawCalls}, triangles ${drawn.stats.triangles} against ${onPage.stats.triangles}`;
    record(numbers);
    expect(vs.share, numbers).toBeLessThan(0.005);
    expect(overlap(onPage.shadow.mask, drawn.shadow.mask), numbers).toBeGreaterThan(0.9);
  });
});
