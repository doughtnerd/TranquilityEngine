// ADR 0665: the GPU wake field's kernels, run as JavaScript (their KSL's third output) on a device that keeps each
// target in a Float32Array, against the CPU WakeField.
import { describe, expect, it } from "vitest";
import type { WaterFootprint } from "./disturbances";
import { WakeField, type WakeFieldSource, type WaterSolidMask } from "./wakeField";
import { WAKE_KERNELS, WakeFieldRunner, type WakeFieldDevice, type WakeKernel, type WakeTexture } from "./wakeFieldKernels";
import { WAKE_GPU_ATLAS, WAKE_GPU_BODIES_WIDTH, WakeFieldPlan } from "./wakeFieldPlan";
import type { KslProgram } from "../shaderSource/shaderSource";

const N = 32;
const SIZE = 16;

/** A device that runs the kernels in JavaScript over n × n float targets (RGBA32F, as the GPU's). */
class JsDevice implements WakeFieldDevice {
  readonly targets = new Map<WakeTexture, { data: Float32Array; w: number; h: number }>();
  private uniforms: Record<string, readonly number[]> = {};
  private bound: Record<string, WakeTexture> = {};
  private readonly programs = new Map<WakeKernel, KslProgram>();

  constructor(private readonly n = N) {
    for (const t of ["state0", "state1", "stamp0", "stamp1", "packed"] as const) this.targets.set(t, { data: new Float32Array(n * n * 4), w: n, h: n });
    this.targets.set("bodies", { data: new Float32Array(WAKE_GPU_BODIES_WIDTH * 2 * 4), w: WAKE_GPU_BODIES_WIDTH, h: 2 });
    for (const t of ["atlas0", "atlas1"] as const) this.targets.set(t, { data: new Float32Array(WAKE_GPU_ATLAS * WAKE_GPU_ATLAS * 4), w: WAKE_GPU_ATLAS, h: WAKE_GPU_ATLAS });
    this.uploadSolid(null, n);
  }

  private program(kernel: WakeKernel): KslProgram {
    let p = this.programs.get(kernel);
    if (!p) {
      const textures: Record<string, (uv: number[]) => number[]> = {};
      for (const name of ["wfSource", "wfBodies", "wfState", "wfStampNow", "wfStampPrev", "wfSolid", "wfFootprints", "wfImage", "wfAtlasPrev"]) {
        textures[name] = ([u, v]) => {
          const t = this.targets.get(this.bound[name]!)!;
          const i = Math.min(t.w - 1, Math.floor(u! * t.w)), j = Math.min(t.h - 1, Math.floor(v! * t.h));
          return Array.from(t.data.subarray((j * t.w + i) * 4, (j * t.w + i) * 4 + 4));
        };
      }
      const uniforms = new Proxy({}, { get: (_t, k: string) => this.uniforms[k] ?? [0, 0, 0, 0], has: () => true }) as Record<string, number[]>;
      p = WAKE_KERNELS[kernel].source.js({ textures, uniforms });
      this.programs.set(kernel, p);
    }
    return p;
  }

  draw(kernel: WakeKernel, target: WakeTexture, uniforms: Readonly<Record<string, readonly number[]>>, textures: Readonly<Record<string, WakeTexture>>): void {
    this.uniforms = { ...uniforms };
    this.bound = { ...textures };
    const fn = this.program(kernel).fn(WAKE_KERNELS[kernel].entry);
    const t = this.targets.get(target)!, out = new Float32Array(t.w * t.h * 4);
    for (let j = 0; j < t.h; j++) for (let i = 0; i < t.w; i++) out.set(fn([(i + 0.5) / t.w, (j + 0.5) / t.h]) as number[], (j * t.w + i) * 4);
    t.data = out;
  }

  clear(target: WakeTexture): void {
    this.targets.get(target)!.data.fill(0);
  }

  uploadBodies(texels: Float32Array): void {
    this.targets.get("bodies")!.data = texels.slice();
  }

  /** Footprint images the test gives, as grayscale pixels with v = 1 at the top row (as Babylon loads images). */
  readonly images = new Map<string, { w: number; h: number; pixels: Float32Array }>();

  imageReady(image: string): boolean {
    const img = this.images.get(image);
    if (img && !this.targets.has(`image:${image}`)) {
      const data = new Float32Array(img.w * img.h * 4);
      // Row 0 of the pixels is the image's top: texture row h − 1.
      for (let r = 0; r < img.h; r++) for (let c = 0; c < img.w; c++) data[((img.h - 1 - r) * img.w + c) * 4] = img.pixels[r * img.w + c]!;
      this.targets.set(`image:${image}`, { data, w: img.w, h: img.h });
    }
    return !!img;
  }

  uploadSolid(texels: Uint8Array | null, n: number): void {
    const t = texels ? Float32Array.from(texels, (b) => b / 255) : new Float32Array(1);
    const data = new Float32Array(t.length * 4);
    t.forEach((v, k) => (data[k * 4] = v));
    this.targets.set("solid", texels ? { data, w: n, h: n } : { data, w: 1, h: 1 });
  }

  /** The packed texels the water shader reads. */
  packed(): Float32Array {
    return this.targets.get("packed")!.data;
  }
}

/** Runs the CPU field and the GPU field on the same inputs; `inputs(frame)` gives each frame's. */
function both(frames: number, inputs: (f: number) => { x: number; z: number; dt: number; sources: WakeFieldSource[]; footprints?: WaterFootprint[]; mask?: WaterSolidMask | null }) {
  const cpu = new WakeField(N, SIZE), plan = new WakeFieldPlan(N, SIZE), device = new JsDevice(), runner = new WakeFieldRunner(device);
  const cpuPacked = new Float32Array(N * N * 4);
  for (let f = 0; f < frames; f++) {
    const s = inputs(f);
    cpu.recenter(s.x, s.z);
    plan.recenter(s.x, s.z);
    cpu.step(s.dt, s.sources, s.footprints ?? [], s.mask ?? null);
    plan.step(s.dt, s.sources, s.footprints ?? [], s.mask ?? null);
    runner.run(plan);
  }
  cpu.pack(cpuPacked);
  return { cpu, plan, cpuPacked, gpuPacked: device.packed() };
}

const hull = (x: number, z: number, strength = 1): WakeFieldSource => ({ x, z, hx: 1, hz: 0, bow: 2, stern: -2, beam: 0.9, strength, foam: 0.8 });

/** The largest difference between two packed fields, per channel, and the largest value (for scale). */
function compare(a: Float32Array, b: Float32Array): { diff: number[]; scale: number[] } {
  const diff = [0, 0, 0, 0], scale = [0, 0, 0, 0];
  for (let k = 0; k < a.length; k++) {
    diff[k & 3] = Math.max(diff[k & 3]!, Math.abs(a[k]! - b[k]!));
    scale[k & 3] = Math.max(scale[k & 3]!, Math.abs(a[k]!));
  }
  return { diff, scale };
}

describe("GPU wake field kernels (ADR 0665)", { timeout: 60000 }, () => {
  it("step the same water as the CPU field for moving hulls, with frames of one to four steps", () => {
    const dts = [1 / 60, 1 / 30, 1 / 20, 0.1];
    const { cpuPacked, gpuPacked } = both(90, (f) => ({ x: 0, z: 0, dt: dts[f % 4]!, sources: [hull(-6 + f * 0.12, 1, 1), hull(5 - f * 0.1, -2, 0.6)] }));
    const { diff, scale } = compare(cpuPacked, gpuPacked);
    expect(scale[0]).toBeGreaterThan(0.05); // there are waves
    for (let c = 0; c < 4; c++) expect(diff[c]).toBeLessThan(1e-4 * Math.max(1, scale[c]!));
  });

  it("hold solid cells still and reflect off them as the CPU field does, across a recentre", () => {
    const mask: WaterSolidMask = { solidAt: (x, z) => x > 4 || Math.hypot(x + 3, z - 3) < 1.5 };
    const { cpuPacked, gpuPacked, plan } = both(80, (f) => ({ x: f * 0.05, z: 0, dt: 1 / 60, sources: [hull(-2 + f * 0.05, -1)], mask }));
    expect(plan.originX).toBeGreaterThan(-SIZE / 2); // the field moved
    const { diff, scale } = compare(cpuPacked, gpuPacked);
    for (let c = 0; c < 4; c++) expect(diff[c]).toBeLessThan(1e-4 * Math.max(1, scale[c]!));
    const n = N, cell = SIZE / N;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      if (mask.solidAt(plan.originX + (i + 0.5) * cell, plan.originZ + (j + 0.5) * cell)) expect(gpuPacked[(j * n + i) * 4]).toBe(0);
    }
  });

  it("move water by a footprint's stamp and give the volume back around it", () => {
    const foot = (x: number): WaterFootprint => ({ key: foot, x, z: 0, hx: 1, hz: 0, halfLength: 2, halfWidth: 1, depth: 0.6, profile: "round", vx: 3, vy: 0, vz: 0, strength: 1, foam: 0.5 });
    const volume = (Math.PI * 2 * 1 * 0.6 * 2) / 3;
    const cellArea = (SIZE / N) ** 2;
    const plan = new WakeFieldPlan(N, SIZE), device = new JsDevice(), runner = new WakeFieldRunner(device), cpu = new WakeField(N, SIZE);
    const cpuPacked = new Float32Array(N * N * 4);
    /** The field's net volume (m³) and its lowest point. */
    const measure = (p: Float32Array) => {
      let sum = 0, low = 0;
      for (let k = 0; k < p.length; k += 4) [sum, low] = [sum + p[k]!, Math.min(low, p[k]!)];
      return { net: Math.abs(sum) * cellArea, low };
    };
    let gpuNet = 0, cpuNet = 0, gpuLow = 0, cpuLow = 0;
    for (let f = 0; f < 60; f++) {
      const x = -3 + f * 0.05; // 3 m/s, the field's wave speed
      plan.recenter(0, 0);
      cpu.recenter(0, 0);
      plan.step(1 / 60, [], [foot(x)], null);
      cpu.step(1 / 60, [], [foot(x)], null);
      runner.run(plan);
      cpu.pack(cpuPacked);
      const g = measure(device.packed()), c = measure(cpuPacked);
      [gpuNet, cpuNet, gpuLow, cpuLow] = [Math.max(gpuNet, g.net), Math.max(cpuNet, c.net), Math.min(gpuLow, g.low), Math.min(cpuLow, c.low)];
    }
    // The body pushed the water down where it moved in, about as deep as the CPU field's 0663 spreading does.
    expect(gpuLow).toBeLessThan(-0.3);
    expect(gpuLow).toBeGreaterThan(cpuLow * 1.5);
    // What it pushed down came up around it. This grid is small, so its sponge border (12 cells a side) absorbs some of
    // the waves: the CPU field ends up to 15 % of the body's volume off, the stamps 21 %. Without a rim they'd be 100 %.
    expect(cpuNet).toBeLessThan(0.25 * volume);
    expect(gpuNet).toBeLessThan(0.25 * volume);
  });
  it("press a hull's footprint image instead of its ellipse: its white, with its top at the bow and its left to port", () => {
    // White only in the image's top-left quarter: the bow half, on the node's -X side.
    const w = 16, h = 32, pixels = new Float32Array(w * h);
    for (let r = 0; r < h / 2; r++) for (let c = 0; c < w / 2; c++) pixels[r * w + c] = 1;
    const run = (footprint: boolean) => {
      const plan = new WakeFieldPlan(N, SIZE), device = new JsDevice(), runner = new WakeFieldRunner(device);
      device.images.set("asset:quarter.png", { w, h, pixels });
      const hull: WakeFieldSource = {
        x: 0, z: 0, hx: 0, hz: 1, bow: 2, stern: -2, beam: 0.9, strength: 1, foam: 0,
        footprint: footprint ? { image: "asset:quarter.png", sizeX: 2, sizeZ: 4, offsetX: 0, offsetZ: 0, draft: 0.5, feather: 0.01 } : null,
      };
      // The first frame fills the tile (the ellipse presses until it's filled, so barely: the hull is at a millionth of
      // its strength); the hull presses its footprint from the second.
      for (let f = 0; f < 3; f++) {
        plan.recenter(0, 0);
        plan.step(1 / 60, [{ ...hull, strength: f === 0 ? 1e-6 : 1 }], [], null);
        runner.run(plan);
      }
      const at = (x: number, z: number) => device.packed()[((Math.floor((z + SIZE / 2) / (SIZE / N))) * N + Math.floor((x + SIZE / 2) / (SIZE / N))) * 4]!;
      return { portBow: at(-0.25, 0.75), starboardBow: at(0.25, 0.75), portStern: at(-0.25, -0.75) }; // cell centres inside the ellipse
    };
    const image = run(true), ellipse = run(false);
    expect(image.portBow).toBeLessThan(-0.1); // pressed where the image is white
    expect(image.starboardBow).toBeGreaterThan(-0.02); // not where it is black
    expect(image.portStern).toBeGreaterThan(-0.02);
    for (const v of [ellipse.portBow, ellipse.starboardBow, ellipse.portStern]) expect(v).toBeLessThan(-0.1); // the ellipse presses all three
  });
});
