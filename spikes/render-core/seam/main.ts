// The seam proof's page (README.md beside this file): the render core draws into a texture Babylon samples, on one
// GPU device the engine's host code made, with no copy and no reach into Babylon's private fields.
//
// Every Babylon member this page uses is public and documented: `isWebGPU`, `wrapWebGPUTexture`,
// `updateWrappedWebGPUTexture`, `updateTextureSamplingMode`, `flushFramebuffer` (through `runSeam`), `beginFrame`,
// `endFrame`, `clear`, `EffectWrapper`, `EffectRenderer`, `BaseTexture`, `Viewport`, `ShaderStore`. It reads no member
// that starts with an underscore. If that ever stops being true, NO_PRIVATE_REACH below must say so.
//
// Task P7b's two proofs follow it on the same engine and device (`g1.ts`, `g2.ts`). Those do reach into Babylon, for
// the cascaded generator's own shadow map (ruling R51): NO_PRIVATE_REACH speaks for this file only.
import "@babylonjs/core/ShadersWGSL/postprocess.vertex.js";
import { ShaderStore } from "@babylonjs/core/Engines/shaderStore.js";
import type { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine.js";
import { EffectRenderer, EffectWrapper } from "@babylonjs/core/Materials/effectRenderer.js";
import { ShaderLanguage } from "@babylonjs/core/Materials/shaderLanguage.js";
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { Color4 } from "@babylonjs/core/Maths/math.color.js";
import { Viewport } from "@babylonjs/core/Maths/math.viewport.js";
import "../../../src/engine/render/babylon/register";
import { createEngine } from "../../../src/engine/render/babylon/createEngine";
import { runSeam, sharedDeviceOf } from "../../../src/engine/render/babylon/sharedDevice";
import { Graphics } from "../../../src/engine/render/Graphics";
import initCore, * as core from "../../../src/engine/render/core/wasm/myco_render.js";
import { g1, type Page, type PatternModule } from "./g1";
import { g2, type CascadeModule } from "./g2";

/** Whether the page gets from Babylon only what Babylon documents. True for the page as written (see the top). */
const NO_PRIVATE_REACH = true;

/** The texture both sides use: the core draws into it, Babylon samples it. */
const SIZE = 64;
/** The canvas: Babylon draws the texture into its left half before the core's second draw, and its right half after. */
const WIDTH = 256;
const HEIGHT = 128;

// Colours that are whole numbers in 8 bits.
/** What the core clears to first. */
const OLD = { clear: [0.2, 0.4, 0.8], bytes: [51, 102, 204] };
/** What the core clears to second, under the triangle. */
const NEW = { clear: [0.8, 0.2, 0.6], bytes: [204, 51, 153] };
/** The triangle (the proof module's fragment shader). */
const TRIANGLE = [255, 153, 0];
/** How far a channel may be from what is expected: rounding in a format conversion, nothing more. */
const TOLERANCE = 3;

/** render-abi's `Status`, for the product module's answers. */
const STATUS = ["Ok", "NotImplemented", "NotInitialised", "AlreadyInitialised", "BadArgument", "MemoryRefused", "NoDevice", "Device", "NotReady"];

const out = document.getElementById("out") as HTMLPreElement;
const lines: string[] = [];
let failed = false;

function say(line: string): void {
  lines.push(line);
  out.textContent = lines.join("\n");
  console.log(`[seam proof] ${line}`);
}

function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) failed = true;
  say(`${ok ? "ok  " : "FAIL"}  ${name}${detail ? `: ${detail}` : ""}`);
}

/** The step under way, named when something throws. */
let step = "start";
async function during<T>(name: string, body: () => T | Promise<T>): Promise<T> {
  step = name;
  return await body();
}

const near = (pixel: ArrayLike<number>, want: number[]) => want.every((channel, i) => Math.abs(pixel[i] - channel) <= TOLERANCE);
const rgb = (pixel: ArrayLike<number>) => `(${pixel[0]}, ${pixel[1]}, ${pixel[2]})`;

/** Waits until `ready` says so, a task at a time (pipelines and effects are made asynchronously), for at most 10 s. */
async function until(what: string, ready: () => boolean): Promise<void> {
  const deadline = performance.now() + 10_000;
  while (!ready()) {
    if (performance.now() > deadline) throw new Error(`${what} was not ready after 10 s`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const NAME = "seamProofShow";
ShaderStore.ShadersStoreWGSL[`${NAME}PixelShader`] = `varying vUV: vec2f;
var seamSourceSampler: sampler;
var seamSource: texture_2d<f32>;
@fragment
fn main(input: FragmentInputs) -> FragmentOutputs {
  fragmentOutputs.color = textureSampleLevel(seamSource, seamSourceSampler, input.vUV, 0.0);
}
`;

async function run(): Promise<void> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the page's WebGPU objects; the repo has no WebGPU typings of its own
  type Gpu = any;
  const errors: string[] = [];

  // 1. The engine, through the product's own factory, with the switch on: the host makes the device.
  const canvas = document.getElementById("view") as HTMLCanvasElement;
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  Graphics.renderCore.cascades = true;
  const engine = await during("createEngine", () => createEngine(canvas, { worldSurface: true, antialias: false }));
  check("the engine is WebGPU", engine.isWebGPU);
  const shared = sharedDeviceOf(engine);
  check("the host made the device (sharedDeviceOf(engine))", shared !== null && shared.state === "ready", shared ? `state ${shared.state}` : "none: the gate stayed shut");
  if (!engine.isWebGPU || !shared?.grant) throw new Error("no shared device to prove anything on");
  const gpuEngine = engine as unknown as WebGPUEngine;
  const device: Gpu = shared.grant.device;
  const info: Gpu = (shared.grant.adapter as Gpu).info ?? {};
  say(`adapter: vendor "${info.vendor ?? "?"}", architecture "${info.architecture ?? "?"}", device "${info.device ?? "?"}", description "${info.description ?? "?"}"`);
  device.addEventListener("uncapturederror", (event: Gpu) => errors.push(`uncaptured: ${event.error?.message ?? event}`));
  device.pushErrorScope("validation");

  // 2. The texture, made by the host on that device. Babylon has no public way to hand out the GPUTexture of a texture
  //    it made, so the host makes it and Babylon wraps it. `wrapWebGPUTexture` alone makes no view to sample through;
  //    `updateWrappedWebGPUTexture` makes it (both are public).
  const usage = (globalThis as Gpu).GPUTextureUsage;
  const texture: Gpu = await during("createTexture", () =>
    device.createTexture({ label: "seam proof", size: [SIZE, SIZE], format: "rgba8unorm", usage: usage.RENDER_ATTACHMENT | usage.TEXTURE_BINDING | usage.COPY_SRC }),
  );
  const seamTexture = await during("wrapWebGPUTexture", () => {
    const internal = gpuEngine.wrapWebGPUTexture(texture);
    gpuEngine.updateWrappedWebGPUTexture(internal, texture);
    gpuEngine.updateTextureSamplingMode(1 /* nearest */, internal);
    return new BaseTexture(engine, internal);
  });

  // 3. The product module takes the same device and the same texture. It can't draw yet (`execute_seam` is P7b's),
  //    so what is shown is that its attach and its import answer Ok on a real device.
  const coreExports = await during("load the core's module", () => initCore({ module_or_path: new URL("../../../src/engine/render/core/wasm/myco_render.wasm", import.meta.url) }));
  const status = (code: number) => `${STATUS[code] ?? "?"} (${code})`;
  const init = coreExports.core_init(0, 0);
  check("product module: core_init", init === 0, status(init));
  const attached = await during("product module: device_attach_web", () => shared.attachCore(core.device_attach_web));
  check("product module: device_attach_web", attached === 0, attached === 1 ? `${status(attached)}: the committed module predates this task; run "npm run build:render"` : status(attached));
  const imported = core.seam_texture_import(0, texture, 0);
  check("product module: seam_texture_import", imported === 0, status(imported));

  // 4. The proof module: the same backend and the same device interface, with a draw.
  const proof = await during('load the proof module (run "node spikes/render-core/seam/build.mjs" first)', () => import("./out/seam_proof.js"));
  await during("proof module: init", () => proof.default({ module_or_path: new URL("./out/seam_proof_bg.wasm", import.meta.url) }));
  await during("proof module: attach", () => proof.attach(device, device.queue));
  await during("proof module: import_texture", () => proof.import_texture(texture));
  await during("proof module: prepare", () => proof.prepare());
  await during("proof module: the pipeline", () => until("the triangle's pipeline", () => proof.pipeline_state() !== 0));
  const pipeline = proof.pipeline_state();
  check("the core's pipeline was made (asynchronously, polled)", pipeline === 1, pipeline === 2 ? `failed: ${proof.pipeline_error() ?? "no message"}` : "");

  // 5. Babylon's side: a full-screen effect that samples the texture.
  const renderer = new EffectRenderer(engine);
  const show = new EffectWrapper({ engine, name: NAME, fragmentShader: NAME, useShaderStore: true, shaderLanguage: ShaderLanguage.WGSL, samplers: ["seamSource"] });
  show.onApplyObservable.add(() => show.drawWrapper.effect!.setTexture("seamSource", seamTexture));
  await during("Babylon's effect", () => until("Babylon's effect", () => show.isReady()));
  const showHalf = (x: number): void => {
    renderer.setViewport(new Viewport(x, 0, 0.5, 1));
    renderer.applyEffectWrapper(show);
    renderer.draw();
  };

  // 6. One frame with two seams. At each, `runSeam` flushes Babylon's encoders and then the core draws and submits.
  //    - Before the first seam Babylon has recorded nothing that reads the texture.
  //    - Between the seams Babylon records "show the texture in the left half". The second seam's flush submits
  //      that pass before the core's second draw, so the left half must show the FIRST draw (the old colour).
  //    - After the second seam Babylon records "show the texture in the right half", which is submitted after the
  //      core's second draw: the right half must show the new colour and the triangle.
  const copy = document.createElement("canvas");
  copy.width = WIDTH;
  copy.height = HEIGHT;
  const context = copy.getContext("2d", { willReadFrequently: true })!;
  await during("the frame", () => {
    engine.beginFrame();
    engine.clear(new Color4(0, 0, 0, 1), true, false);
    runSeam(engine, () => proof.draw(OLD.clear[0], OLD.clear[1], OLD.clear[2], false));
    showHalf(0);
    runSeam(engine, () => proof.draw(NEW.clear[0], NEW.clear[1], NEW.clear[2], true));
    showHalf(0.5);
    engine.endFrame();
    // In the same task, before the browser presents: the canvas still holds the frame.
    // The engine sizes the canvas's backing store to its displayed size (twice WIDTH x HEIGHT here), so the copy is
    // scaled back to WIDTH x HEIGHT, unsmoothed, for the pixel checks below.
    context.imageSmoothingEnabled = false;
    context.drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, WIDTH, HEIGHT);
  });

  // 7. Read back. First the texture itself, with plain WebGPU: what the core drew, whatever Babylon made of it.
  const bytesPerRow = SIZE * 4; // 256: a multiple of 256, as copyTextureToBuffer wants
  const staging: Gpu = device.createBuffer({ size: bytesPerRow * SIZE, usage: (globalThis as Gpu).GPUBufferUsage.COPY_DST | (globalThis as Gpu).GPUBufferUsage.MAP_READ });
  const texels = await during("read the texture back", async () => {
    const encoder = device.createCommandEncoder();
    encoder.copyTextureToBuffer({ texture }, { buffer: staging, bytesPerRow }, [SIZE, SIZE]);
    device.queue.submit([encoder.finish()]);
    await staging.mapAsync((globalThis as Gpu).GPUMapMode.READ);
    return new Uint8Array(staging.getMappedRange().slice(0));
  });
  const texel = (x: number, y: number) => texels.subarray((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 4);
  const centre = texel(SIZE / 2, SIZE / 2);
  check("texture centre is the core's triangle", near(centre, TRIANGLE), `${rgb(centre)}, want ${rgb(TRIANGLE)}`);
  for (const [x, y] of [[2, 2], [SIZE - 3, 2], [2, SIZE - 3], [SIZE - 3, SIZE - 3]]) {
    check(`texture corner (${x}, ${y}) is the core's second clear`, near(texel(x, y), NEW.bytes), `${rgb(texel(x, y))}, want ${rgb(NEW.bytes)}`);
  }

  // Then the canvas: what Babylon showed.
  const shown = (x: number, y: number) => context.getImageData(x, y, 1, 1).data;
  const half = WIDTH / 2;
  for (const [x, y] of [[half / 2, HEIGHT / 2], [8, 8], [half - 9, HEIGHT - 9]]) {
    check(`left half (${x}, ${y}): Babylon's pass before the seam saw the first draw`, near(shown(x, y), OLD.bytes), `${rgb(shown(x, y))}, want ${rgb(OLD.bytes)}`);
  }
  const rightCentre = shown(half + half / 2, HEIGHT / 2);
  check("right half centre: Babylon shows the core's triangle", near(rightCentre, TRIANGLE), `${rgb(rightCentre)}, want ${rgb(TRIANGLE)}`);
  for (const [x, y] of [[half + 8, 8], [WIDTH - 9, 8], [half + 8, HEIGHT - 9], [WIDTH - 9, HEIGHT - 9]]) {
    check(`right half (${x}, ${y}): Babylon shows the core's second clear`, near(shown(x, y), NEW.bytes), `${rgb(shown(x, y))}, want ${rgb(NEW.bytes)}`);
  }

  // P7b's proofs (README.md, "The cascade proofs"), on the same engine and device. Unlike everything above, they
  // reach into Babylon for the generator's map: `g1.ts` and `g2.ts` say where.
  const page: Page = { engine, canvas, device, say, check, during, until };
  await g1(page, proof as unknown as PatternModule);
  await g2(page, proof as unknown as CascadeModule);

  // 8. Nothing was invalid on the device: a texture of another device, a pass over a texture in use, would be.
  const scoped: Gpu = await during("popErrorScope", () => device.popErrorScope());
  if (scoped) errors.push(`validation: ${scoped.message}`);
  check("no WebGPU validation error", errors.length === 0, errors.join(" | "));
}

run()
  .catch((error: unknown) => {
    failed = true;
    say(`FAIL  at step "${step}": ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  })
  .finally(() => {
    say(`no private-field reach (the seam's own checks, P7a; the cascade proofs do reach): ${NO_PRIVATE_REACH}`);
    say(failed ? "FAIL" : "PASS");
    document.title = failed ? "FAIL: seam proof" : "PASS: seam proof";
    document.body.dataset.result = failed ? "fail" : "pass";
  });
