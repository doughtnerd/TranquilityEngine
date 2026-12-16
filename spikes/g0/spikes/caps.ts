// What the adapter exposes: the features and limits the render program's records depend on, and functional probes
// for the ones whose name alone doesn't settle it (r8unorm storage writes, 3D sizes, clip distances, multi-draw).
import { shader, validates } from "../lib/gpu.ts";
import type { Spike } from "../lib/harness.ts";

/** Features named by ADRs 0781–0785 (and a few neighbours worth knowing). */
export const KEY_FEATURES = [
  "indirect-first-instance", // 0781: a bin's firstInstance
  "timestamp-query", // every record's per-pass GPU times
  "clip-distances", // 0782: page clipping vs discard
  "subgroups", // 0783: visible lists without workgroup atomics
  "texture-formats-tier1", // 0784: r8unorm storage writes for the field
  "texture-formats-tier2", // read-write storage of the same formats
  "atomic-vec2u-min-max", // 0781: visibility-buffer gate (64-bit min/max)
  "rg11b10ufloat-renderable", // 0783/0784: lighting textures' memory
  "float32-filterable",
  "float32-blendable",
  "primitive-index", // a visibility buffer's triangle id
  "shader-f16",
  "dual-source-blending",
  "depth-clip-control",
  "bgra8unorm-storage",
  "chromium-experimental-multi-draw-indirect", // 0781: MDI (Chrome flag)
  "chromium-experimental-timestamp-query-inside-passes",
  "core-features-and-limits",
];

export const KEY_LIMITS = [
  "maxBindGroups",
  "maxBindGroupsPlusVertexBuffers",
  "maxBindingsPerBindGroup",
  "maxStorageBuffersPerShaderStage",
  "maxStorageBuffersInVertexStage",
  "maxStorageBuffersInFragmentStage",
  "maxStorageTexturesPerShaderStage",
  "maxStorageTexturesInFragmentStage",
  "maxSampledTexturesPerShaderStage",
  "maxSamplersPerShaderStage",
  "maxStorageBufferBindingSize",
  "maxBufferSize",
  "maxTextureDimension2D",
  "maxTextureDimension3D",
  "maxTextureArrayLayers",
  "maxColorAttachments",
  "maxColorAttachmentBytesPerSample",
  "maxInterStageShaderVariables",
  "maxComputeWorkgroupStorageSize",
  "maxComputeInvocationsPerWorkgroup",
  "maxComputeWorkgroupsPerDimension",
];

export const caps: Spike = {
  id: "caps",
  title: "Adapter features, limits and functional probes",
  adr: "0781 S2, 0782 S2, 0783 S1, 0784 S1",
  answers: [
    "0781 S2: which of indirect-first-instance, timestamp-query, atomic-vec2u-min-max and the multi-draw flag are exposed",
    "0781 §9: maxBindGroups (Babylon needs one free, S3), storage buffers in the vertex stage",
    "0782 S2: clip-distances and timestamp-query",
    "0783 S1: subgroups, rg11b10ufloat-renderable, timestamp-query",
    "0784 S1: texture-formats-tier1 (r8unorm storage writes) and maxTextureDimension3D above 256",
  ],
  async run(ctx) {
    const { device, adapter } = ctx;
    const has = (f: string) => adapter.features.has(f);
    ctx.fact("features", Object.fromEntries(KEY_FEATURES.map((f) => [f, has(f)])));
    const limits = adapter.limits as unknown as Record<string, number>;
    ctx.fact("limits", Object.fromEntries(KEY_LIMITS.map((l) => [l, typeof limits[l] === "number" ? limits[l] : null])));
    const info = adapter.info as GPUAdapterInfo & { subgroupMinSize?: number; subgroupMaxSize?: number };
    if (info.subgroupMinSize !== undefined) ctx.fact("subgroupSizes", `${info.subgroupMinSize}..${info.subgroupMaxSize}`);

    // r8unorm as a write-only storage texture, 3D (0784's field from compute).
    const r8 = await validates(device, () => {
      const t = device.createTexture({ size: [16, 16, 16], dimension: "3d", format: "r8unorm", usage: GPUTextureUsage.STORAGE_BINDING });
      const module = device.createShaderModule({ code: `@group(0) @binding(0) var f: texture_storage_3d<r8unorm, write>;
        @compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { textureStore(f, g, vec4f(0.5)); }` });
      const p = device.createComputePipeline({ layout: "auto", compute: { module, entryPoint: "main" } });
      device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: t.createView() }] });
      t.destroy();
    });
    ctx.fact("r8unormStorageWrite3D", r8);
    const r8rw = await validates(device, () => {
      const t = device.createTexture({ size: [16, 16, 16], dimension: "3d", format: "r8unorm", usage: GPUTextureUsage.STORAGE_BINDING });
      const module = device.createShaderModule({ code: `@group(0) @binding(0) var f: texture_storage_3d<r8unorm, read_write>;
        @compute @workgroup_size(4,4,4) fn main(@builtin(global_invocation_id) g: vec3u) { textureStore(f, g, textureLoad(f, g) * 0.5); }` });
      device.createComputePipeline({ layout: "auto", compute: { module, entryPoint: "main" } });
      t.destroy();
    });
    ctx.fact("r8unormStorageReadWrite3D", r8rw);
    // 3D render attachments (the field's render-pass fallback writes slices).
    ctx.fact(
      "r8unorm3DRenderAttachment",
      await validates(device, () => {
        const t = device.createTexture({ size: [16, 16, 16], dimension: "3d", format: "r8unorm", usage: GPUTextureUsage.RENDER_ATTACHMENT });
        const enc = device.createCommandEncoder();
        enc.beginRenderPass({ colorAttachments: [{ view: t.createView(), depthSlice: 3, loadOp: "clear", storeOp: "store" }] }).end();
        device.queue.submit([enc.finish()]);
        t.destroy();
      }),
    );
    for (const size of [256, 512]) {
      ctx.fact(
        `r8unorm3D_${size}`,
        size > limits.maxTextureDimension3D
          ? `over maxTextureDimension3D (${limits.maxTextureDimension3D})`
          : await validates(device, () => device.createTexture({ size: [size, size, size], dimension: "3d", format: "r8unorm", usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST }).destroy()),
      );
    }
    ctx.fact(
      "rg11b10ufloatRenderAttachment",
      await validates(device, () => device.createTexture({ size: [8, 8], format: "rg11b10ufloat", usage: GPUTextureUsage.RENDER_ATTACHMENT }).destroy()),
    );
    // clip_distances in WGSL (0782's page clipping).
    if (has("clip-distances")) {
      try {
        await shader(device, `enable clip_distances;
          struct O { @builtin(position) p: vec4f, @builtin(clip_distances) c: array<f32, 4> };
          @vertex fn main() -> O { var o: O; o.p = vec4f(0.0, 0.0, 0.0, 1.0); o.c = array<f32, 4>(1.0, 1.0, 1.0, 1.0); return o; }`, "clip-distances probe");
        ctx.fact("clipDistancesWgsl", true);
      } catch (e) {
        ctx.fact("clipDistancesWgsl", String((e as Error).message));
      }
    } else ctx.fact("clipDistancesWgsl", "feature absent");
    if (has("subgroups")) {
      try {
        await shader(device, `enable subgroups;
          @group(0) @binding(0) var<storage, read_write> o: array<u32>;
          @compute @workgroup_size(64) fn main(@builtin(local_invocation_index) i: u32) { o[i] = subgroupMin(i); }`, "subgroups probe");
        ctx.fact("subgroupsWgsl", true);
      } catch (e) {
        ctx.fact("subgroupsWgsl", String((e as Error).message));
      }
    } else ctx.fact("subgroupsWgsl", "feature absent");
    // Multi-draw indirect: the feature and the encoder method.
    const pass = (globalThis as unknown as { GPURenderPassEncoder?: { prototype: Record<string, unknown> } }).GPURenderPassEncoder;
    ctx.fact("multiDrawIndirectMethod", typeof pass?.prototype?.multiDrawIndirect === "function");
    ctx.fact("wgslLanguageFeatures", [...(navigator.gpu.wgslLanguageFeatures ?? [])].sort());
    ctx.fact("preferredCanvasFormat", navigator.gpu.getPreferredCanvasFormat());
    ctx.note("Features and limits are what this browser exposes with the flags it was started with; run.mjs also records the browser started without flags (report.defaultFlags).");
  },
};
