// Internal (ADR 0675, 0748): a WebGPU run's Volumetric Fog output as the volumetric fog reads it: each step the fog
// wants it, a compute dispatch writes the first slots' spheres (`wgslFogSpheres`) into a buffer, and a copy puts them
// in the fog's sphere texture. Recorded into the caller's encoder, so it costs no render pass of its own.
// Renderer-neutral: a raw GPUDevice, like the executors.
import { DEFAULT_FOG_DENSITY, DEFAULT_FOG_FALLOFF, type OutputSettings } from "../../../scene/particleGraph";
import type { GpuEncoder } from "../../gpuKernels/commands";
import { BUFFER, GpuKernel, type GpuBuffer, type GpuDevice } from "../../gpuKernels/webgpu";
import { FOG_RADIUS } from "../particleBounds";
import { WORKGROUP, wgslFogSpheres } from "./kernelShader";
import type { WebGpuRun } from "./webgpuRun";

const TEXEL_BYTES = 16; // RGBA32F
const ROWS = 3;

/** A Volumetric Fog output's density and falloff (defaults 1), neither negative. */
export function fogSettings(s: Pick<OutputSettings, "density" | "falloff">): { density: number; falloff: number } {
  return { density: Math.max(0, s.density ?? DEFAULT_FOG_DENSITY), falloff: Math.max(0, s.falloff ?? DEFAULT_FOG_FALLOFF) };
}

export class WebGpuFogSpheres {
  private readonly kernel: GpuKernel;
  private readonly rows: GpuBuffer;
  /** Texels from one row to the next in the buffer (a copy's rows start at multiples of 256 bytes). */
  private readonly stride: number;

  constructor(
    device: GpuDevice,
    private readonly run: WebGpuRun,
    output: number,
    private readonly slots: number,
  ) {
    this.stride = Math.ceil((slots * TEXEL_BYTES) / 256) * (256 / TEXEL_BYTES);
    const label = `particles ${run.kernel.name} fog spheres`;
    this.rows = device.createBuffer({ size: this.stride * ROWS * TEXEL_BYTES, usage: BUFFER.STORAGE | BUFFER.COPY_SRC, label });
    this.kernel = new GpuKernel(device, {
      label,
      code: wgslFogSpheres(run.kernel, output, { radius: FOG_RADIUS, ...fogSettings(run.kernel.outputs[output].settings), slots, stride: this.stride }),
      entryPoints: ["main"],
      bindings: [
        { binding: 0, kind: "read" },
        { binding: 1, kind: "read" },
        { binding: 2, kind: "storage" },
        { binding: 3, kind: "read" },
      ],
      workgroup: WORKGROUP,
    });
  }

  /** Record the run's latest spheres into `texture` (a GPUTexture, RGBA float, `slots` × 3). */
  encode(encoder: GpuEncoder, texture: unknown): void {
    if (this.kernel.lost) return;
    const { run } = this;
    const group = this.kernel.group(`${run.cur}`, () => [
      { binding: 0, buffer: run.uniforms },
      { binding: 1, buffer: run.current() },
      { binding: 2, buffer: this.rows },
      { binding: 3, buffer: run.lut },
    ]);
    this.kernel.encode(encoder, group, [{ entry: "main", items: this.slots }]);
    encoder.copyBufferToTexture({ buffer: this.rows, offset: 0, bytesPerRow: this.stride * TEXEL_BYTES, rowsPerImage: ROWS }, { texture }, [this.slots, ROWS, 1]);
  }

  dispose(): void {
    this.kernel.dispose();
    this.rows.destroy();
  }
}
