/**
 * Spike (ADR 0782 G0, M4 wave 2): can raw WebGPU pipelines that we encode in Babylon's command encoder read Babylon's own
 * vertex and index `GPUBuffer`s (`underlyingResource`) per bin, and route instances to pages of a depth pool?
 *
 * One Babylon WebGPU engine, two meshes (a 16-bit-indexed box and a 32-bit-indexed ground with an interleaved-free
 * position buffer), one frame rendered. Then, inside the next frame, in Babylon's `_renderEncoder` after
 * `_endCurrentRenderPass()`:
 * 1. a compute pass writes `drawIndexedIndirect` arguments (GPU-written, as the VSM culling does);
 * 2. a render pass into a 256² `depth32float` pool (2 × 2 pages of 128²) clears it, then replays a `GPURenderBundle`
 *    recorded once: per mesh (bin) one `drawIndexedIndirect` whose instances are pairs (caster, page), reading the
 *    mesh's position `GPUBuffer` as a vertex buffer and its index `GPUBuffer` as the index buffer;
 * 3. the vertex shader places each triangle in its page's rectangle; the fragment stage discards outside it (D34).
 * The pool is read back and checked texel by texel against the expected depth. A second frame rewrites the arguments
 * (fewer instances) and replays the same bundle.
 *
 * Not engine code; nothing in `src/` imports it.
 */
import { Scene } from "@babylonjs/core/scene.js";
import { WebGPUEngine } from "@babylonjs/core/Engines/webgpuEngine.js";
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { CreateGround } from "@babylonjs/core/Meshes/Builders/groundBuilder.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const POOL = 256;
const PAGE = 128;

const SHADER = /* wgsl */ `
struct Pair { caster: u32, page: u32, pad0: u32, pad1: u32 }
struct Caster { world: mat4x4f }
// A page: the light-space square it covers (min x, min y, size) and its pool rectangle's corner in texels.
struct Page { lo: vec2f, size: f32, pad: f32, at: vec2f, pad2: vec2f }
struct Draw { start: u32, pad0: u32, pad1: u32, pad2: u32 }
@group(0) @binding(0) var<storage, read> pairs: array<Pair>;
@group(0) @binding(1) var<storage, read> casters: array<Caster>;
@group(0) @binding(2) var<storage, read> pages: array<Page>;
@group(0) @binding(3) var<uniform> draw: Draw;
struct Out { @builtin(position) clip: vec4f, @location(0) @interpolate(flat) rect: vec4f, @location(1) texel: vec2f }
@vertex fn vs(@location(0) position: vec3f, @builtin(instance_index) i: u32) -> Out {
  let pair = pairs[draw.start + i];
  let world = casters[pair.caster].world * vec4f(position, 1.0);
  let page = pages[pair.page];
  // Light space = world (x, y across, z along): uv in the page, then the page's texels in the pool.
  let uv = (world.xy - page.lo) / page.size;
  let texel = page.at + uv * ${PAGE}.0;
  let ndc = vec2f(texel.x / ${POOL}.0 * 2.0 - 1.0, 1.0 - texel.y / ${POOL}.0 * 2.0);
  var o: Out;
  o.clip = vec4f(ndc, clamp((world.z + 2.0) / 4.0, 0.0, 1.0), 1.0);
  o.rect = vec4f(page.at, page.at + vec2f(${PAGE}.0));
  o.texel = texel;
  return o;
}
@fragment fn fs(o: Out) {
  if (any(o.clip.xy < o.rect.xy) || any(o.clip.xy >= o.rect.zw)) { discard; }
}
`;

/** The same routing with four clip distances against the page's edges and no fragment stage (needs `clip-distances`). */
const CLIPPED = /* wgsl */ `
enable clip_distances;
${SHADER.split("struct Out")[0]}
struct Out { @builtin(position) clip: vec4f, @builtin(clip_distances) edges: array<f32, 4> }
@vertex fn vs(@location(0) position: vec3f, @builtin(instance_index) i: u32) -> Out {
  let pair = pairs[draw.start + i];
  let world = casters[pair.caster].world * vec4f(position, 1.0);
  let page = pages[pair.page];
  let uv = (world.xy - page.lo) / page.size;
  let texel = page.at + uv * ${PAGE}.0;
  let ndc = vec2f(texel.x / ${POOL}.0 * 2.0 - 1.0, 1.0 - texel.y / ${POOL}.0 * 2.0);
  var o: Out;
  o.clip = vec4f(ndc, clamp((world.z + 2.0) / 4.0, 0.0, 1.0), 1.0);
  o.edges = array<f32, 4>(texel.x - page.at.x, page.at.x + ${PAGE}.0 - texel.x, texel.y - page.at.y, page.at.y + ${PAGE}.0 - texel.y);
  return o;
}
`;

const CLEAR = /* wgsl */ `
@vertex fn vs(@builtin(vertex_index) v: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32(v & 1u), f32(v >> 1u)) * 4.0 - 1.0;
  return vec4f(p, 1.0, 1.0);
}
@fragment fn fs() -> @builtin(frag_depth) f32 { return 1.0; }
`;

const ARGS = /* wgsl */ `
struct Bin { indexCount: u32, instances: u32, firstIndex: u32, baseVertex: i32 }
@group(0) @binding(0) var<storage, read> bins: array<Bin>;
@group(0) @binding(1) var<storage, read_write> args: array<u32>;
@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {
  let b = bins[id.x];
  args[id.x * 5u + 0u] = b.indexCount;
  args[id.x * 5u + 1u] = b.instances;
  args[id.x * 5u + 2u] = b.firstIndex;
  args[id.x * 5u + 3u] = u32(b.baseVertex);
  args[id.x * 5u + 4u] = 0u;
}
`;

async function run(): Promise<unknown> {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  document.body.appendChild(canvas);
  // Presenting to a canvas drops the WebGPU instance in this container's headless Chromium (SwiftShader); a plain
  // texture works. So Babylon's swap chain is an offscreen texture of the canvas's size and format.
  let configured: Any = null;
  let swap: Any = null;
  (canvas as Any).getContext = () => ({
    canvas,
    configure: (c: Any) => void ((configured = c), (swap = null)),
    unconfigure: () => {},
    getConfiguration: () => configured,
    getCurrentTexture: () =>
      (swap ??= configured.device.createTexture({ size: [canvas.width, canvas.height], format: configured.format, usage: configured.usage ?? 0x10 })),
  });
  const engine = new WebGPUEngine(canvas, { antialias: false, enableAllFeatures: true, setMaximumLimits: true }); // as `createEngine.ts`
  await engine.initAsync();
  const scene = new Scene(engine);
  new FreeCamera("c", new Vector3(0, 0, -5), scene).setTarget(Vector3.Zero());
  const box = CreateBox("box", { size: 1 }, scene); // 24 vertices, 16-bit indices
  const ground = CreateGround("ground", { width: 2, height: 2, subdivisions: 300 }, scene); // 90,601 vertices: 32-bit indices
  // Their buffers exist from creation; drawn, their standard material would fetch glslang (no network here).
  box.isVisible = ground.isVisible = false;
  (window as Any).step = "meshes";
  engine.beginFrame();
  scene.render();
  engine.endFrame();

  const e = engine as Any;
  const device = e._device;
  device.lost.then((info: Any) => console.error("device lost", info.reason, info.message));
  device.onuncapturederror = (ev: Any) => console.error("uncaptured", ev.error?.message);
  const report: Record<string, unknown> = {};

  const describe = (mesh: Mesh) => {
    const vb = mesh.getVertexBuffer(VertexBuffer.PositionKind)!;
    const data = vb.getBuffer() as Any;
    const index = mesh.geometry!.getIndexBuffer() as Any;
    return {
      vertex: data?.underlyingResource as Any,
      stride: vb.effectiveByteStride,
      offset: vb.effectiveByteOffset,
      type: vb.type,
      index: index?.underlyingResource as Any,
      is32: !!index?.is32Bits,
      indexCount: mesh.getTotalIndices(),
    };
  };
  const meshes = [describe(box), describe(ground)];
  report.buffers = meshes.map((m) => ({
    vertexIsGPUBuffer: m.vertex instanceof GPUBuffer,
    vertexUsage: m.vertex?.usage,
    indexIsGPUBuffer: m.index instanceof GPUBuffer,
    indexUsage: m.index?.usage,
    stride: m.stride,
    offset: m.offset,
    is32: m.is32,
    indexCount: m.indexCount,
  }));

  // Casters: the box at the origin (rotated a little so its faces aren't axis-aligned), the ground lying in z = 1.5.
  const casters = new Float32Array(32);
  casters.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 0);
  // Ground is built in x/z; turn it into x/y at z = 1.5: (x, y, z) -> (x, z, y + 1.5).
  casters.set([1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 1.5, 1], 16);
  // Pages: 0 covers [-1, 1]² at pool (0, 0); 1 covers [0, 0.25]² at (128, 0) (the box spills far past it); 2 at (0, 128)
  // and 3 at (128, 128) get nothing in frame 1.
  const pages = new Float32Array([-1, -1, 2, 0, 0, 0, 0, 0, 0, 0, 0.25, 0, 128, 0, 0, 0, -1, -1, 2, 0, 0, 128, 0, 0, 5, 5, 1, 0, 128, 128, 0, 0]);
  // Pairs: bin 0 (box) draws caster 0 into pages 0 and 1; bin 1 (ground) caster 1 into page 2.
  const pairs = new Uint32Array([0, 0, 0, 0, 0, 1, 0, 0, 1, 2, 0, 0]);
  const binRows = (boxInstances: number, groundInstances: number) => new Uint32Array([meshes[0]!.indexCount, boxInstances, 0, 0, meshes[1]!.indexCount, groundInstances, 0, 0]);

  const usage = (globalThis as Any).GPUBufferUsage;
  const buffer = (data: ArrayBufferView, use: number) => {
    const b = device.createBuffer({ size: Math.max(16, data.byteLength), usage: use | usage.COPY_DST });
    device.queue.writeBuffer(b, 0, data);
    return b;
  };
  const pairBuf = buffer(pairs, usage.STORAGE);
  const casterBuf = buffer(casters, usage.STORAGE);
  const pageBuf = buffer(pages, usage.STORAGE);
  const binBuf = buffer(binRows(2, 1), usage.STORAGE);
  const drawStarts = [buffer(new Uint32Array([0, 0, 0, 0]), usage.UNIFORM), buffer(new Uint32Array([2, 0, 0, 0]), usage.UNIFORM)];
  const args = device.createBuffer({ size: 40, usage: usage.STORAGE | usage.INDIRECT | usage.COPY_DST });

  const pool = device.createTexture({ size: [POOL, POOL], format: "depth32float", usage: (globalThis as Any).GPUTextureUsage.RENDER_ATTACHMENT | (globalThis as Any).GPUTextureUsage.COPY_SRC });
  device.pushErrorScope("validation");
  const module = device.createShaderModule({ code: SHADER });
  const clearModule = device.createShaderModule({ code: CLEAR });
  const argsModule = device.createShaderModule({ code: ARGS });
  const compileError = await device.popErrorScope();
  if (compileError) throw new Error(`compile: ${compileError.message}`);
  device.pushErrorScope("validation");
  (window as Any).step = "pipelines";
  const depthStencil = { format: "depth32float", depthWriteEnabled: true, depthCompare: "less" };
  // One pipeline per vertex layout and index format (ADR 0782 §4: "pipelines cached per vertex layout").
  const pipeline = (m: (typeof meshes)[number]) =>
    device.createRenderPipeline({
      layout: "auto",
      vertex: { module, entryPoint: "vs", buffers: [{ arrayStride: m.stride, attributes: [{ shaderLocation: 0, offset: m.offset, format: "float32x3" }] }] },
      fragment: { module, entryPoint: "fs", targets: [] },
      primitive: { topology: "triangle-list", cullMode: "none" },
      depthStencil,
    });
  const pipelines = meshes.map(pipeline);
  const clearPipeline = device.createRenderPipeline({ layout: "auto", vertex: { module: clearModule, entryPoint: "vs" }, fragment: { module: clearModule, entryPoint: "fs", targets: [] }, primitive: { topology: "triangle-list" }, depthStencil: { format: "depth32float", depthWriteEnabled: true, depthCompare: "always" } });
  const argsPipeline = device.createComputePipeline({ layout: "auto", compute: { module: argsModule, entryPoint: "main" } });
  const argsGroup = device.createBindGroup({ layout: argsPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: binBuf } }, { binding: 1, resource: { buffer: args } }] });
  const groups = pipelines.map((p, b) =>
    device.createBindGroup({
      layout: p.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: pairBuf } },
        { binding: 1, resource: { buffer: casterBuf } },
        { binding: 2, resource: { buffer: pageBuf } },
        { binding: 3, resource: { buffer: drawStarts[b] } },
      ],
    }),
  );

  // The bundle: recorded once, replayed every frame over whatever the arguments hold then.
  const bundleEncoder = device.createRenderBundleEncoder({ colorFormats: [], depthStencilFormat: "depth32float" });
  bundleEncoder.setPipeline(clearPipeline);
  bundleEncoder.draw(3);
  meshes.forEach((m, b) => {
    bundleEncoder.setPipeline(pipelines[b]);
    bundleEncoder.setBindGroup(0, groups[b]);
    bundleEncoder.setVertexBuffer(0, m.vertex);
    bundleEncoder.setIndexBuffer(m.index, m.is32 ? "uint32" : "uint16");
    bundleEncoder.drawIndexedIndirect(args, b * 20);
  });
  const bundle = bundleEncoder.finish();

  // The clip-distance variant (where the device has the feature): same routing, no fragment stage.
  let clippedBundle: Any = null;
  if (device.features.has("clip-distances")) {
    const clipped = device.createShaderModule({ code: CLIPPED });
    const be = device.createRenderBundleEncoder({ colorFormats: [], depthStencilFormat: "depth32float" });
    be.setPipeline(clearPipeline);
    be.draw(3);
    meshes.forEach((m, b) => {
      const p = device.createRenderPipeline({
        layout: "auto",
        vertex: { module: clipped, entryPoint: "vs", buffers: [{ arrayStride: m.stride, attributes: [{ shaderLocation: 0, offset: m.offset, format: "float32x3" }] }] },
        primitive: { topology: "triangle-list", cullMode: "none" },
        depthStencil,
      });
      be.setPipeline(p);
      be.setBindGroup(0, device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: pairBuf } }, { binding: 1, resource: { buffer: casterBuf } }, { binding: 2, resource: { buffer: pageBuf } }, { binding: 3, resource: { buffer: drawStarts[b] } }] }));
      be.setVertexBuffer(0, m.vertex);
      be.setIndexBuffer(m.index, m.is32 ? "uint32" : "uint16");
      be.drawIndexedIndirect(args, b * 20);
    });
    clippedBundle = be.finish();
  }

  const readback = device.createBuffer({ size: POOL * POOL * 4, usage: usage.MAP_READ | usage.COPY_DST });
  const frame = async (replayed: Any = bundle): Promise<Float32Array> => {
    let encoded = false;
    const observer = scene.onAfterRenderObservable.add(() => {
      e._endCurrentRenderPass();
      const enc = e._renderEncoder;
      const cpass = enc.beginComputePass();
      cpass.setPipeline(argsPipeline);
      cpass.setBindGroup(0, argsGroup);
      cpass.dispatchWorkgroups(2);
      cpass.end();
      const rpass = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: pool.createView(), depthLoadOp: "load", depthStoreOp: "store" } });
      rpass.executeBundles([replayed]);
      rpass.end();
      enc.copyTextureToBuffer({ texture: pool, aspect: "depth-only" }, { buffer: readback, bytesPerRow: POOL * 4 }, [POOL, POOL]);
      encoded = true;
    });
    engine.beginFrame();
    scene.render();
    engine.endFrame(); // submits the frame's encoders
    scene.onAfterRenderObservable.remove(observer);
    if (!encoded) throw new Error("not encoded");
    await device.queue.onSubmittedWorkDone();
    await readback.mapAsync((globalThis as Any).GPUMapMode.READ);
    const out = new Float32Array(readback.getMappedRange().slice(0));
    readback.unmap();
    return out;
  };

  const at = (d: Float32Array, x: number, y: number) => d[y * POOL + x]!;
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-4;
  const first = await frame();
  // Page 0 covers [-1, 1]²: the box (±0.5) fills texels 32…95; its nearest face is z = −0.5, depth (−0.5 + 2) / 4.
  // Page 1 covers [0, 0.25]²: the box covers it whole (its near face). Page 2: the ground at z = 1.5 over all of [-1, 1]².
  // Page 3: nothing (far). Texel y grows down in the pool while light-space y grows up.
  const checks = {
    page0Inside: near(at(first, 64, 64), 0.375),
    page0Outside: near(at(first, 8, 8), 1),
    page0Edge: near(at(first, 31, 64), 1) && near(at(first, 33, 64), 0.375),
    page1Whole: near(at(first, 128, 0), 0.375) && near(at(first, 255, 127), 0.375),
    page2Ground: near(at(first, 10, 200), 0.875) && near(at(first, 120, 250), 0.875),
    page3Empty: near(at(first, 200, 200), 1),
  };
  let wrongTexels = 0;
  for (let y = 0; y < POOL; y++)
    for (let x = 0; x < POOL; x++) {
      const v = at(first, x, y);
      if (!(near(v, 1) || near(v, 0.375) || near(v, 0.875))) wrongTexels++;
    }
  // Frame 2: the culling writes other arguments (box into page 0 only, no ground); the same bundle replays them.
  device.queue.writeBuffer(binBuf, 0, binRows(1, 0));
  const second = await frame();
  const replay = {
    page0Inside: near(at(second, 64, 64), 0.375),
    page1Cleared: near(at(second, 128, 0), 1),
    page2Cleared: near(at(second, 10, 200), 1),
  };
  // Clip distances against discard, texel by texel, with frame 1's arguments.
  let clipDiffers: number | null = null;
  if (clippedBundle) {
    device.queue.writeBuffer(binBuf, 0, binRows(2, 1));
    const viaDiscard = await frame();
    const viaClip = await frame(clippedBundle);
    clipDiffers = 0;
    for (let i = 0; i < viaClip.length; i++) if (!near(viaClip[i]!, viaDiscard[i]!)) clipDiffers++;
  }
  const validation = await device.popErrorScope();
  return { ...report, validation: validation?.message ?? null, adapter: (await navigator.gpu.requestAdapter())?.info?.description ?? "", clipDistances: device.features.has("clip-distances"), clipDiffers, checks, wrongTexels, replay };
}

run().then(
  (r) => ((window as Any).result = r),
  (err) => ((window as Any).result = { error: String(err?.stack ?? err) }),
);
