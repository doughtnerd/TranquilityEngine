// Task D8a's browser case (CM3 wave 1): the pass-spec runner and the device's compute seam (S0b) on a real GPU. It
// needs a WebGPU device: Chromium with a GPU.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { expect, type Page, test } from "./fixtures";
import { captureView } from "./viewCapture";
import { CAPACITIES, FRAME_FLAGS, FRAME_SETTINGS, VIEW_REQUEST, WIRE_HEADER } from "../../src/engine/render/core/abi.generated";

// What is run: the render core's module as it is committed (`src/engine/render/core/wasm/myco_render.{js,wasm}`, the
// GPU build), on a page of this spec's own with one canvas, driven through the module's exports by the small host of
// `native/render/tests/hostPass.mjs` (the one the module's null-build test runs: `host_passes.test.mjs`). The page
// makes a GPU device with the browser's own API and gives it to the core (`device_attach_web`), declares passes as
// records (`pass_declare`), and runs core frames (`frame_begin`, `plan`, `execute_frame`).
//
// Why not through the public `myco` API: nothing public reaches a pass yet (the engine's `CoreRenderHost.passes` is
// not wired to these exports, and the kinds that will use the runner are later waves'), and a spec may not read the
// engine's internals. So this is the module's own surface, as a host calls it. Nothing of the editor is loaded.
//
// What only a GPU shows, and the null device cannot:
// - a kernel's text compiles and its pass writes a host buffer (the readback returns `i * 3 + 1`);
// - a full-screen draw's text compiles with the runner's vertex stage before it, binds the same buffer, reads what
//   the kernel wrote (it copies the four words it read into a second buffer, read back too), and the canvas shows
//   the four bars those words colour;
// - a readback returns to the page, some frames after it was asked for, with its channel;
// - an indirect dispatch runs the count of groups another pass wrote the frame it runs (32 of 64 words marked);
// - none of it raises a GPU validation error (the device's `uncapturederror`), a console error or a page error.

test.describe.configure({ mode: "serial", timeout: 120_000 });

const repo = (path: string) => fileURLToPath(new URL(`../../${path}`, import.meta.url));
const FILES: Record<string, { path: string; type: string }> = {
  "myco_render.js": { path: repo("src/engine/render/core/wasm/myco_render.js"), type: "text/javascript" },
  "myco_render.wasm": { path: repo("src/engine/render/core/wasm/myco_render.wasm"), type: "application/wasm" },
  "hostPass.mjs": { path: repo("native/render/tests/hostPass.mjs"), type: "text/javascript" },
};
const WIDTH = 256, HEIGHT = 128;
const PAGE = `<!doctype html><title>D8a</title><body style="margin:0;background:#444"><canvas id="view" width="${WIDTH}" height="${HEIGHT}" style="display:block;width:${WIDTH}px;height:${HEIGHT}px"></canvas>`;
const LAYOUT = { CAPACITIES, FRAME_FLAGS, FRAME_SETTINGS, VIEW_REQUEST, WIRE_HEADER };

/** `data[i] = i * 3 + 1` over the first 64 words: four groups of sixteen. */
const FILL = `@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(16)
fn fill(@builtin(global_invocation_id) id: vec3u) {
    data[id.x] = id.x * 3u + 1u;
}
`;
/**
 * Four bars across the frame, bar `k` coloured by the low three bits of `data[k]` (red, green, blue), and each word
 * read copied into `seen[k]`. The runner puts its vertex stage (`FullscreenOut`, `vs_fullscreen`) before this text.
 */
const BARS = `@group(0) @binding(0) var<storage, read> data: array<u32>;
@group(0) @binding(1) var<storage, read_write> seen: array<u32>;
@fragment
fn fs_bars(in: FullscreenOut) -> @location(0) vec4f {
    let bar = min(u32(in.uv.x * 4.0), 3u);
    let value = data[bar];
    seen[bar] = value;
    return vec4f(f32(value & 1u), f32((value >> 1u) & 1u), f32((value >> 2u) & 1u), 1.0);
}
`;
/** Writes an indirect dispatch's three counts: two groups. */
const SIZE = `@group(0) @binding(0) var<storage, read_write> counts: array<u32>;
@compute @workgroup_size(1)
fn size() {
    counts[0] = 2u;
    counts[1] = 1u;
    counts[2] = 1u;
}
`;
/** `data[i] = 100 + i` for every invocation of the groups it is dispatched with. */
const MARK = `@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(16)
fn mark(@builtin(global_invocation_id) id: vec3u) {
    data[id.x] = 100u + id.x;
}
`;

/** What the page keeps between this spec's calls: its own objects, none of the engine's. */
interface Case {
  host: {
    alloc(bytes: number, usage: number): number;
    write(buffer: number, offset: number, bytes: Uint8Array): number;
    request(buffer: number, offset: number, size: number, channel: number): number;
    take(): { channel: number; frame: number; bytes: Uint8Array } | null;
    declare(pass: unknown): number;
    ran(pass: number): boolean;
    frame(surface: number, shown: { width: number; height: number } | null): number;
  };
  lib: { WORK: Record<string, number>; BEFORE: Record<string, number>; BIND: Record<string, number>; TARGET: Record<string, number>; DISPATCH: Record<string, number>; USAGE: Record<string, number> };
  surface: number;
  /** The device's uncaptured errors. */
  gpuErrors: string[];
  /** Every frame status that was not Ok. */
  refused: number[];
}
const KEY = "__d8aCase";

/** The page's errors and its console's. */
function watch(page: Page): string[] {
  const errors: string[] = [];
  page.on("pageerror", (err) => errors.push(`page: ${err.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error" || msg.type() === "warning") errors.push(`${msg.type()}: ${msg.text()}`);
  });
  return errors;
}

/**
 * Opens the case's page, loads the module, makes a GPU device (every feature and limit of the adapter, as the engine's
 * device owner asks) and gives it to the core, and makes the present surface on the canvas. What went wrong, or "".
 */
async function open(page: Page): Promise<string> {
  await page.route("**/d8a-case/**", async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const file = FILES[name];
    if (name === "page.html") await route.fulfill({ contentType: "text/html", body: PAGE });
    else if (file) await route.fulfill({ contentType: file.type, body: readFileSync(file.path) });
    else await route.fulfill({ status: 404, body: "" });
  });
  await page.goto("/d8a-case/page.html");
  return page.evaluate(
    async ({ key, layout, width, height }) => {
      // a script import by its address (the spec's own compile step must not rewrite it)
      const load = new Function("url", "return import(url)") as (url: string) => Promise<Record<string, any>>;
      const base = new URL("./", location.href).href;
      const glue = await load(`${base}myco_render.js`);
      const wasm = await glue.default({ module_or_path: `${base}myco_render.wasm` });
      if (typeof wasm.pass_declare !== "function") return "the committed module has no pass_declare: rebuild it (npm run build:render)";
      const lib = await load(`${base}hostPass.mjs`);
      const host = lib.hostOf(wasm, layout);
      if (host.init() !== 0) return "core_init refused";
      const gpu = (navigator as unknown as { gpu?: { requestAdapter(): Promise<any> } }).gpu;
      const adapter = await gpu?.requestAdapter();
      if (!adapter) return "no WebGPU adapter";
      const requiredFeatures: string[] = [];
      adapter.features.forEach((feature: string) => requiredFeatures.push(feature));
      const requiredLimits: Record<string, number> = {};
      for (const name in adapter.limits) if (name !== "minSubgroupSize" && name !== "maxSubgroupSize") requiredLimits[name] = adapter.limits[name];
      const device = await adapter.requestDevice({ label: "D8aCase", requiredFeatures, requiredLimits });
      const gpuErrors: string[] = [];
      device.addEventListener("uncapturederror", (event: { error: { message: string } }) => gpuErrors.push(event.error.message));
      const attached = (await glue.device_attach_web(device, device.queue, undefined)) >>> 0;
      if (attached !== 0) return `device_attach_web answered ${attached}`;
      const surface = glue.present_surface_attach(document.getElementById("view")) >>> 0;
      if (surface === 0) return "present_surface_attach refused the canvas";
      const configured = wasm.present_surface_configure(surface, width, height) >>> 0;
      if (configured !== 0) return `present_surface_configure answered ${configured}`;
      (globalThis as unknown as Record<string, unknown>)[key] = { host, lib, surface, gpuErrors, refused: [] };
      return "";
    },
    { key: KEY, layout: LAYOUT, width: WIDTH, height: HEIGHT },
  );
}

/**
 * Runs core frames, one a presented frame of the browser, until every pass of `passes` ran in one frame (then
 * `settle` more) or `most` frames went by. With `shown`, each frame has a camera shown on the canvas. Whether they
 * all ran.
 */
function frames(page: Page, passes: number[], { most = 600, settle = 3, shown = false } = {}): Promise<boolean> {
  return page.evaluate(
    async ({ key, passes, most, settle, shown, width, height }) => {
      const c = (globalThis as unknown as Record<string, Case>)[key]!;
      const presented = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      let after = -1;
      for (let frame = 0; frame < most && after !== 0; frame++) {
        const status = c.host.frame(c.surface, shown ? { width, height } : null);
        if (status !== 0) c.refused.push(status);
        if (after > 0) after--;
        else if (passes.every((pass) => c.host.ran(pass))) after = settle;
        await presented();
      }
      return after === 0;
    },
    { key: KEY, passes, most, settle, shown, width: WIDTH, height: HEIGHT },
  );
}

/**
 * Asks for `words` words of each buffer back (its index the channel), runs frames until every answer came (120 at
 * most), and returns each buffer's words, `null` for one never answered.
 */
function readBack(page: Page, buffers: number[], words: number[]): Promise<(number[] | null)[]> {
  return page.evaluate(
    async ({ key, buffers, words }) => {
      const c = (globalThis as unknown as Record<string, Case>)[key]!;
      const answers: (number[] | null)[] = buffers.map(() => null);
      const asked = buffers.map((buffer, channel) => c.host.request(buffer, 0, words[channel]! * 4, channel));
      if (asked.some((status) => status !== 0)) throw new Error(`readback_request answered ${asked.join(", ")}`);
      for (let frame = 0; frame < 120 && answers.includes(null); frame++) {
        const status = c.host.frame(c.surface, null);
        if (status !== 0) c.refused.push(status);
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        for (let answer = c.host.take(); answer; answer = c.host.take()) {
          const bytes = answer.bytes;
          answers[answer.channel] = [...new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)];
        }
      }
      return answers;
    },
    { key: KEY, buffers, words },
  );
}

/** What the GPU and the frames said went wrong on the page. */
const problems = (page: Page) => page.evaluate((key) => ({ gpuErrors: (globalThis as unknown as Record<string, Case>)[key]!.gpuErrors, refused: (globalThis as unknown as Record<string, Case>)[key]!.refused }), KEY);

/**
 * Declares the case's two buffers and two passes: `data` (64 words, every word 2 from the host), `seen` (4 words,
 * zero), the kernel that fills `data` before the geometry pass, and the draw over the finished frame that reads it.
 */
function declareFillAndBars(page: Page): Promise<{ data: number; seen: number; kernel: number; draw: number; wrote: number }> {
  return page.evaluate(
    ({ key, fill, bars }) => {
      const c = (globalThis as unknown as Record<string, Case>)[key]!;
      const { WORK, BEFORE, BIND, TARGET, DISPATCH, USAGE } = c.lib;
      const usage = USAGE.STORAGE! | USAGE.COPY_SRC! | USAGE.COPY_DST!;
      const data = c.host.alloc(256, usage), seen = c.host.alloc(16, usage);
      const wrote = c.host.write(data, 0, new Uint8Array(new Uint32Array(64).fill(2).buffer));
      const kernel = c.host.declare({
        work: WORK.compute,
        before: BEFORE.gbuffer,
        bindings: [{ binding: 0, bind: BIND.storageReadWrite, buffer: data }],
        steps: [{ entry: "fill", dispatch: DISPATCH.fixed, x: 4, y: 1, z: 1 }],
        module: fill,
      });
      const draw = c.host.declare({
        work: WORK.fullscreen,
        before: BEFORE.present,
        target: TARGET.finish,
        bindings: [
          { binding: 0, bind: BIND.storageRead, buffer: data },
          { binding: 1, bind: BIND.storageReadWrite, buffer: seen },
        ],
        steps: [{ entry: "fs_bars" }],
        module: bars,
      });
      return { data, seen, kernel, draw, wrote };
    },
    { key: KEY, fill: FILL, bars: BARS },
  );
}

test("a kernel writes a host buffer, a full-screen draw reads it, and readbacks return both to the page", async ({ page }) => {
  const errors = watch(page);
  expect(await open(page)).toBe("");
  const made = await declareFillAndBars(page);
  expect(made.data).not.toBe(0);
  expect(made.seen).not.toBe(0);
  expect(made.wrote).toBe(0);
  expect(made.kernel, "the kernel's record was taken").not.toBe(0);
  expect(made.draw, "the draw's record was taken").not.toBe(0);

  // both passes run once their pipelines are compiled: every pipeline of a pass, or the pass waits
  expect(await frames(page, [made.kernel, made.draw]), "the kernel and the draw both ran within 600 frames").toBe(true);

  const [data, seen] = await readBack(page, [made.data, made.seen], [64, 4]);
  expect(data, "the kernel's buffer came back").toEqual(Array.from({ length: 64 }, (_, i) => i * 3 + 1));
  expect(seen, "the draw read what the kernel wrote").toEqual([1, 4, 7, 10]);

  expect(await problems(page)).toEqual({ gpuErrors: [], refused: [] });
  expect(errors).toEqual([]);
});

test("an indirect dispatch runs the groups another pass wrote", async ({ page }) => {
  const errors = watch(page);
  expect(await open(page)).toBe("");
  const made = await page.evaluate(
    ({ key, size, mark }) => {
      const c = (globalThis as unknown as Record<string, Case>)[key]!;
      const { WORK, BEFORE, BIND, DISPATCH, USAGE } = c.lib;
      const data = c.host.alloc(256, USAGE.STORAGE! | USAGE.COPY_SRC! | USAGE.COPY_DST!);
      // zero from the device: until the first pass writes it, the second dispatches no group
      const counts = c.host.alloc(16, USAGE.STORAGE! | USAGE.INDIRECT! | USAGE.COPY_SRC!);
      const wrote = c.host.write(data, 0, new Uint8Array(new Uint32Array(64).fill(2).buffer));
      const sizes = c.host.declare({
        work: WORK.compute,
        before: BEFORE.gbuffer,
        bindings: [{ binding: 0, bind: BIND.storageReadWrite, buffer: counts }],
        steps: [{ entry: "size", dispatch: DISPATCH.fixed, x: 1, y: 1, z: 1 }],
        module: size,
      });
      const marks = c.host.declare({
        work: WORK.compute,
        before: BEFORE.gbuffer,
        bindings: [{ binding: 0, bind: BIND.storageReadWrite, buffer: data }],
        steps: [{ entry: "mark", dispatch: DISPATCH.indirect, buffer: counts, offset: 0 }],
        module: mark,
      });
      return { data, counts, wrote, sizes, marks };
    },
    { key: KEY, size: SIZE, mark: MARK },
  );
  expect(made.wrote).toBe(0);
  expect(made.sizes).not.toBe(0);
  expect(made.marks).not.toBe(0);

  expect(await frames(page, [made.sizes, made.marks]), "both kernels ran within 600 frames").toBe(true);

  const [data, counts] = await readBack(page, [made.data, made.counts], [64, 3]);
  expect(counts, "the first pass wrote the dispatch's counts").toEqual([2, 1, 1]);
  // two groups of sixteen: the first 32 words marked, the rest as the host wrote them
  expect(data).toEqual(Array.from({ length: 64 }, (_, i) => (i < 32 ? 100 + i : 2)));

  expect(await problems(page)).toEqual({ gpuErrors: [], refused: [] });
  expect(errors).toEqual([]);
});

test("the canvas shows the draw: four bars coloured by the words the kernel wrote", async ({ page }) => {
  const errors = watch(page);
  expect(await open(page)).toBe("");
  const made = await declareFillAndBars(page);
  expect(made.kernel).not.toBe(0);
  expect(made.draw).not.toBe(0);
  // each frame has one camera shown over the whole canvas that draws no geometry: present puts the finished frame,
  // which the draw covered, on the canvas
  expect(await frames(page, [made.kernel, made.draw], { shown: true, settle: 6 }), "the kernel and the draw both ran within 600 frames").toBe(true);

  const picture = await captureView(page.locator("#view"));
  expect([picture.width, picture.height]).toEqual([WIDTH, HEIGHT]);
  const at = (x: number, y: number) => [...picture.data.subarray((y * picture.width + x) * picture.channels, (y * picture.width + x) * picture.channels + 3)];
  // the words are 1, 4, 7, 10: red, blue, white, green; three rows of each bar, away from the bars' edges
  const bars = [
    [255, 0, 0],
    [0, 0, 255],
    [255, 255, 255],
    [0, 255, 0],
  ];
  for (const [bar, colour] of bars.entries()) {
    for (const y of [16, 64, 112]) {
      const pixel = at(bar * 64 + 32, y);
      const off = Math.max(...pixel.map((value, channel) => Math.abs(value - colour[channel]!)));
      expect(off, `bar ${bar} at row ${y}: ${pixel.join(",")} for ${colour.join(",")}`).toBeLessThanOrEqual(8);
    }
  }

  expect(await problems(page)).toEqual({ gpuErrors: [], refused: [] });
  expect(errors).toEqual([]);
});
