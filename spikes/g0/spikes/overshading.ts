// Quad overshading: the screen tiled with triangles whose legs are s pixels, shaded once with a heavy fragment
// shader and once with a trivial one. The difference is the fragment work; its ratio to the same difference at large
// triangles is the overshading factor (1.0 ideal; 2 × 2 quads push it towards 4 at one-pixel triangles).
import { shader } from "../lib/gpu.ts";
import type { Spike } from "../lib/harness.ts";

const WGSL = /* wgsl */ `
struct Params { size: vec2f, cell: f32, iterations: u32 };
@group(0) @binding(0) var<uniform> params: Params;
struct VOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) v: u32) -> VOut {
  let quad = v / 6u;
  let corner = array<vec2f, 6>(vec2f(0, 0), vec2f(1, 0), vec2f(0, 1), vec2f(1, 0), vec2f(1, 1), vec2f(0, 1))[v % 6u];
  let cols = u32(ceil(params.size.x / params.cell));
  let px = (vec2f(f32(quad % cols), f32(quad / cols)) + corner) * params.cell;
  var o: VOut;
  o.pos = vec4f(px / params.size * vec2f(2.0, -2.0) + vec2f(-1.0, 1.0), 0.5, 1.0);
  o.uv = px / params.size;
  return o;
}
@fragment fn fs_heavy(i: VOut) -> @location(0) vec4f {
  var a = vec3f(i.uv, 0.5);
  for (var k = 0u; k < params.iterations; k++) { a = fract(sin(a.yzx * 12.9898 + a * 78.233) * 43758.5453); }
  return vec4f(a, 1.0);
}
@fragment fn fs_light(i: VOut) -> @location(0) vec4f { return vec4f(i.uv, 0.5, 1.0); }`;

export const overshading: Spike = {
  id: "overshading",
  title: "Quad overshading at 1, 2 and 4 pixel triangles",
  adr: "0781 S2 (§5's main number)",
  answers: ["0781 S2: overshading at 1, 2 and 4 pixels of error (triangle legs of 1, 2, 4 px) against large triangles"],
  async run(ctx) {
    const { device } = ctx;
    const [w, h] = ctx.pick([1920, 1080], [320, 180]);
    const iterations = ctx.pick(64, 16);
    const module = await shader(device, WGSL, "overshading");
    const color = device.createTexture({ size: [w, h], format: "rgba8unorm", usage: GPUTextureUsage.RENDER_ATTACHMENT }).createView();
    const make = (fs: string) =>
      device.createRenderPipeline({
        layout: "auto",
        vertex: { module, entryPoint: "vs" },
        fragment: { module, entryPoint: fs, targets: [{ format: "rgba8unorm" }] },
        primitive: { topology: "triangle-list" },
      });
    const heavy = make("fs_heavy");
    const light = make("fs_light");
    const fragmentMs = new Map<number, number>();
    const cells = [32, 8, 4, 2, 1]; // the reference first
    for (const cell of cells) {
      const u = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const data = new ArrayBuffer(16);
      new Float32Array(data, 0, 3).set([w, h, cell]);
      new Uint32Array(data, 12, 1)[0] = iterations;
      device.queue.writeBuffer(u, 0, data);
      const quads = Math.ceil(w / cell) * Math.ceil(h / cell);
      const groups = [heavy, light].map((p) => device.createBindGroup({ layout: p.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: u } }] }));
      await ctx.measure({
        name: "tiled triangles",
        params: { legPx: cell, triangles: quads * 2, width: w, height: h, fsIterations: iterations },
        encode(enc, t) {
          for (const [i, p] of [heavy, light].entries()) {
            const pass = enc.beginRenderPass({ colorAttachments: [{ view: color, loadOp: "clear", storeOp: "store" }], timestampWrites: t.next(i === 0 ? "heavy" : "light") });
            pass.setPipeline(p);
            pass.setBindGroup(0, groups[i]);
            pass.draw(quads * 6);
            pass.end();
          }
        },
        derive(_gpu, passes) {
          if (passes.heavy === undefined || passes.light === undefined) return {};
          const frag = passes.heavy - passes.light;
          fragmentMs.set(cell, frag);
          const ref = fragmentMs.get(32);
          return { fragmentMs: frag, overshade: ref && ref > 0 ? frag / ref : null };
        },
      });
    }
    ctx.note("overshade = (heavy − light pass) at this size ÷ the same at 32 px legs. Needs timestamp-query; without it, compare cpuMs by eye.");
  },
};
