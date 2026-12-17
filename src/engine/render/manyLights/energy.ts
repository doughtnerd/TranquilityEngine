/**
 * The lighting's energy (ADR 0783 §11, the turn's convergence gate): the mean luminance of the lighting the materials
 * read this frame (diffuse and specular, after the filters or reference mode's mean), so the night-city bench can count
 * the frames a lost history takes to reach 90 % of the reference's. Raw WebGPU, renderer-neutral. Internal.
 *
 * One thread an 8 × 8 block of the internal viewport, no barriers: the block's mean luminance (Rec. 709 weights,
 * clamped to `ENERGY_MAX`, pre-exposed as the lighting is) in fixed point (`ENERGY_SCALE`) added to the counters'
 * `energy` word (`layout.ts`' `COUNTERS.ENERGY`), one atomic a block. The readback divides by the blocks
 * (`energyBlocks`). The clamp keeps a 4K view's sum within 32 bits.
 *
 * **Bindings** (group 0): params, the diffuse and specular outputs (as textures), counters.
 */
import type { GpuEncoder } from "../gpuKernels/commands";
import { GpuKernel, type GpuBuffer, type GpuDevice, type GpuKernelSpec } from "../gpuKernels/webgpu";
import { shaderSource } from "../shaderSource/shaderSource";
import { manyLightsWgsl } from "./layout";

/** Pixels across a block. */
export const ENERGY_BLOCK = 8;
/** A block's mean luminance is clamped to this. */
export const ENERGY_MAX = 64;
/** Fixed-point steps of one unit of luminance. */
export const ENERGY_SCALE = 256;

const WORKGROUP = 64;

/** The blocks of a `width × height` viewport. */
export function energyBlocks(width: number, height: number): number {
  return Math.ceil(width / ENERGY_BLOCK) * Math.ceil(height / ENERGY_BLOCK);
}

/** The rules (KSL): a pixel's luminance, and a block's word from its luminance sum over `n` pixels. */
export const ENERGY_RULES = shaderSource(/* KSL */ `
FN(KF, mlEnergyLuminance, KV3 c) {
  return max(dot(c, KV3(0.2126, 0.7152, 0.0722)), 0.0);
}
FN(KF, mlEnergyWord, KF total, KF n) {
  return floor(clamp(total / max(n, 1.0), 0.0, ${ENERGY_MAX}.0) * ${ENERGY_SCALE}.0 + 0.5);
}
`);

const ENERGY_WGSL = /* wgsl */ `
${manyLightsWgsl()}

@group(0) @binding(0) var<storage, read> params: MlParams;
@group(0) @binding(1) var diffuseTex: texture_2d<f32>;
@group(0) @binding(2) var specularTex: texture_2d<f32>;
@group(0) @binding(3) var<storage, read_write> counters: MlCountersAtomic;

${ENERGY_RULES.text("wgsl")}

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * ${WORKGROUP}u;
  let w = u32(params.size.x);
  let h = u32(params.size.y);
  let across = (w + ${ENERGY_BLOCK - 1}u) / ${ENERGY_BLOCK}u;
  if (i >= across * ((h + ${ENERGY_BLOCK - 1}u) / ${ENERGY_BLOCK}u)) {
    return;
  }
  let x0 = (i % across) * ${ENERGY_BLOCK}u;
  let y0 = (i / across) * ${ENERGY_BLOCK}u;
  var total = 0.0;
  var n = 0.0;
  for (var y = y0; y < min(y0 + ${ENERGY_BLOCK}u, h); y = y + 1u) {
    for (var x = x0; x < min(x0 + ${ENERGY_BLOCK}u, w); x = x + 1u) {
      let p = vec2i(i32(x), i32(y));
      total = total + mlEnergyLuminance(textureLoad(diffuseTex, p, 0).rgb + textureLoad(specularTex, p, 0).rgb);
      n = n + 1.0;
    }
  }
  atomicAdd(&counters.energy, u32(mlEnergyWord(total, n)));
}
`;

/** The energy kernel. */
export const ENERGY_KERNEL: GpuKernelSpec = {
  label: "many lights energy",
  code: ENERGY_WGSL,
  entryPoints: ["main"],
  bindings: [
    { binding: 0, kind: "read" },
    { binding: 1, kind: "texture" },
    { binding: 2, kind: "texture" },
    { binding: 3, kind: "storage" },
  ],
  workgroup: WORKGROUP,
};

/** What the energy pass reads and adds to. */
export interface EnergyInputs {
  params: GpuBuffer;
  /** The diffuse and specular outputs' views. */
  diffuse: unknown;
  specular: unknown;
  counters: GpuBuffer;
  version: number;
}

/** One view's energy pass, made the first time it is asked for; a steady frame makes nothing. */
export class ManyLightsEnergy {
  private readonly kernel: GpuKernel;
  private readonly dispatches = [{ entry: "main", items: 0 }];
  private boundVersion = -1;
  private bound: EnergyInputs | null = null;
  private group: unknown = null;
  private readonly resources = (): { binding: number; buffer?: GpuBuffer; view?: unknown }[] => {
    const b = this.bound!;
    return [
      { binding: 0, buffer: b.params },
      { binding: 1, view: b.diffuse },
      { binding: 2, view: b.specular },
      { binding: 3, buffer: b.counters },
    ];
  };

  constructor(device: GpuDevice) {
    this.kernel = new GpuKernel(device, ENERGY_KERNEL);
  }

  get ready(): Promise<string[]> {
    return this.kernel.ready;
  }

  /** Record the pass over the `width × height` viewport (after the lighting the materials read is written). */
  encode(encoder: GpuEncoder, inputs: EnergyInputs, width: number, height: number): void {
    if (inputs.version !== this.boundVersion || inputs !== this.bound || this.group === null) {
      this.boundVersion = inputs.version;
      this.bound = inputs;
      this.kernel.invalidate();
      this.group = this.kernel.group("energy", this.resources);
    }
    this.dispatches[0]!.items = energyBlocks(width, height);
    this.kernel.encode(encoder, this.group, this.dispatches);
  }

  dispose(): void {
    this.kernel.dispose();
  }
}
