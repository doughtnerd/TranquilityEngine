// Task D8b″ (CM3 wave 2): the core frame draws cluster meshes by their clusters, culled twice a frame, their pages
// streamed by the marks the cuts wrote. The reference harness's `clusters3d` (one cluster mesh drawn twice under a
// sun, on a floor) is exported, which is what builds its cluster pages (`fixtures/clusters3d/README.md`), served by the
// export's own `serve.mjs`, and loaded three times: on Babylon's path, with `Graphics.renderCore.frame` on, and with
// the core frame on and `Graphics.clusters` off (the same meshes drawn plain). The core's frame must be free of errors
// and WebGPU complaints, must not say that a cluster mesh's records or pages did not reach it, and must draw. Its
// picture's difference from Babylon's, and from the plain meshes', and each load's draw calls are recorded as an
// annotation: the cut is within a pixel of the mesh at this fixture's tier, and Babylon culls against another pyramid
// (512 × 256, linear depth), so neither difference is a threshold here.
//
// Everything goes through the public `myco` API the player publishes (`Graphics.renderCore`, `Graphics.clusters`,
// `Graphics.frameStats`, `Graphics.deviceState`, `Time`), the page's console and captures. It needs a real WebGPU
// device: Chromium with a GPU. Written in the worktree of task D8b″ and never run there (its brief: parallel agents
// run no Playwright); the coordinator runs it on the merged result.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "./fixtures";
import { captureView, type ViewCapture } from "./viewCapture";
import { compareImages, isBlank } from "../../tools/render-core-proof/picture.mjs";

test.describe.configure({ mode: "serial", timeout: 600_000 });

type Stats = { drawCalls: number; triangles: number; clusters: number; clusterTriangles: number; clusterInstances: number };
type Myco = {
  Graphics: { renderCore: { frame: boolean }; clusters: boolean; frameStats: Stats; deviceState: string };
  Time: { timeScale: number; frameCount: number };
};
const myco = "__myco";
const gpuComplaint = /GPUValidationError|validation error|\[Invalid |is invalid|WebGPU: /i;
/** What `frame/clusterRows.ts` and `frame/worldScan.ts` say when a cluster mesh is not drawn by its clusters, or a page is left out. */
const clusterComplaint = /cluster mesh's records did not reach|cluster pages a view wanted found no room|page could not be read|does not draw cluster-rendered meshes/;
const FIXTURE = join("tools", "render-core-frame", "fixtures", "clusters3d");

interface Served {
  url: string;
  dir: string;
  server: ChildProcess;
}

/** Exports the fixture (the export builds its cluster pages) and serves the export. */
function exportAndServe(): Promise<Served> {
  const dir = mkdtempSync(join(tmpdir(), "myco-d8b-clusters3d-"));
  const out = join(dir, "web");
  const result = spawnSync(process.execPath, ["src/export/cli.mjs", FIXTURE, "--out", out], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`export of clusters3d failed:\n${result.stdout}\n${result.stderr}`);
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

/**
 * In the page, before any of its scripts: sets the two public switches the moment the player publishes the engine
 * module as `__myco`, which is before its first World (the harness's `installFrameSwitch`, `tools/render-core-frame/
 * page.mjs`, with `Graphics.clusters` beside it).
 */
function installSwitches({ key, frame, clusters }: { key: string; frame: boolean; clusters: boolean }): void {
  let engine: Myco | undefined;
  Object.defineProperty(globalThis, key, {
    configurable: true,
    enumerable: true,
    get: () => engine,
    set(value: Myco) {
      engine = value;
      value.Graphics.renderCore.frame = frame;
      value.Graphics.clusters = clusters;
    },
  });
}

interface Loaded {
  readonly shot: ViewCapture;
  readonly stats: Stats;
  readonly device: string;
  readonly switches: { frame: boolean; clusters: boolean };
  readonly errors: readonly string[];
  readonly complaints: readonly string[];
}

/** The World's frame count; 0 until the player has a World (`Time` throws before). */
const frameCount = (page: Page) =>
  page.evaluate((k) => {
    try {
      return (globalThis as unknown as Record<string, Myco | undefined>)[k]?.Time.frameCount ?? 0;
    } catch {
      return 0;
    }
  }, myco);

/** One load of the export: 240 frames (the pages stream in, the cut settles), the clock stopped, 60 more, then the frame's counters and a capture. */
async function loaded(page: Page, url: string, frame: boolean, clusters: boolean): Promise<Loaded> {
  const errors: string[] = [], complaints: string[] = [];
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error" || gpuComplaint.test(msg.text())) errors.push(msg.text());
    else if (clusterComplaint.test(msg.text())) complaints.push(msg.text());
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.addInitScript(installSwitches, { key: myco, frame, clusters });
  await page.goto(url);
  await expect.poll(() => frameCount(page), { timeout: 180_000 }).toBeGreaterThanOrEqual(240);
  await page.evaluate((k) => void ((globalThis as unknown as Record<string, Myco>)[k].Time.timeScale = 0), myco);
  const at = await frameCount(page);
  await expect.poll(() => frameCount(page), { timeout: 60_000 }).toBeGreaterThanOrEqual(at + 60);
  return {
    shot: await captureView(page.locator("#game canvas").first()),
    stats: await page.evaluate((k) => ({ ...(globalThis as unknown as Record<string, Myco>)[k].Graphics.frameStats }), myco),
    device: await page.evaluate((k) => (globalThis as unknown as Record<string, Myco>)[k].Graphics.deviceState, myco),
    switches: await page.evaluate((k) => {
      const g = (globalThis as unknown as Record<string, Myco>)[k].Graphics;
      return { frame: g.renderCore.frame, clusters: g.clusters };
    }, myco),
    errors,
    complaints,
  };
}

test.describe("clusters3d on the core frame", { tag: "@slow" }, () => {
  let served: Served | undefined;
  test.beforeAll(async () => void (served = await exportAndServe()));
  test.afterAll(() => {
    served?.server.kill();
    if (served) rmSync(served.dir, { recursive: true, force: true });
  });

  test("the core frame draws cluster meshes by their clusters", async ({ browser }) => {
    const run = async (frame: boolean, clusters: boolean): Promise<Loaded> => {
      const page = await browser.newPage();
      try {
        return await loaded(page, served!.url, frame, clusters);
      } finally {
        await page.close();
      }
    };

    // the reference draws clusters: otherwise the export built none, and nothing below is about clusters
    const control = await run(false, true);
    expect(control.errors).toEqual([]);
    expect(control.switches).toEqual({ frame: false, clusters: true });
    expect(control.stats.clusterTriangles, "Babylon draws the fixture's clusters").toBeGreaterThan(0);

    const drawn = await run(true, true);
    expect(drawn.errors).toEqual([]);
    expect(drawn.switches).toEqual({ frame: true, clusters: true });
    expect(drawn.device).toBe("ready");
    expect(drawn.complaints, "the core frame draws every cluster mesh by its clusters, every wanted page in").toEqual([]);
    expect(drawn.stats.triangles, "the core frame draws the fixture").toBeGreaterThan(0);
    expect(isBlank(drawn.shot), "the core's capture is one flat colour").toBe(false);

    const plain = await run(true, false);
    expect(plain.errors).toEqual([]);
    expect(plain.switches).toEqual({ frame: true, clusters: false });
    expect(isBlank(plain.shot), "the core's capture of the plain meshes is one flat colour").toBe(false);

    const vs = compareImages(control.shot, drawn.shot);
    const mesh = compareImages(plain.shot, drawn.shot);
    const numbers =
      `core against Babylon: ${vs.mae.toFixed(4)} levels, ${(vs.share * 100).toFixed(3)} % over 8; ` +
      `the core's clusters against its plain meshes: ${mesh.mae.toFixed(4)} levels, ${(mesh.share * 100).toFixed(3)} % over 8; ` +
      `draw calls ${drawn.stats.drawCalls} by clusters, ${plain.stats.drawCalls} plain, ${control.stats.drawCalls} on Babylon; ` +
      `Babylon's cut ${control.stats.clusters} clusters, ${control.stats.clusterTriangles} triangles, ${control.stats.clusterInstances} instances`;
    test.info().annotations.push({ type: "picture", description: numbers });
    console.log(`[render-core-d8b] clusters3d: ${numbers}`);
  });
});
