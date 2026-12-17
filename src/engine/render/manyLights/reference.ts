/**
 * Reference mode (ADR 0783 §10, T24): on a still camera, a view's lighting is the plain mean of up to
 * `REFERENCE_FRAMES` frames of the shaded lighting with the filters off, so a frame of the filtered pass can be compared
 * against it (Unreal's `r.MegaLights.Reference.NumShadingPass`, by accumulation over frames rather than passes in one).
 * Raw WebGPU, renderer-neutral. Internal.
 *
 * One thread a pixel: a `reset` (the first frame, a cut, the camera moved, the mode just turned on) clears the pixel's
 * sums; then the frame's raw lighting (`shade.ts`) is added while the pixel has fewer than `REFERENCE_FRAMES` frames,
 * except where shading found no agreeing sample pixel (confidence −1: no estimate, not a zero one); the mean goes to the
 * lighting textures the materials read, as the filters' output would (diffuse with the ratio in alpha, specular).
 *
 * **Sums** (`accum`, 32 B a pixel): diffuse and the ratio, then specular and the pixel's frame count, as `vec4f`.
 *
 * **Bindings** (group 0): params, raw (read), sums (read-write), control (read: `[reset]`), then the two output
 * textures.
 */
import type { GpuEncoder } from "../gpuKernels/commands";
import { BUFFER, GpuKernel, type GpuBuffer, type GpuDevice, type GpuKernelSpec } from "../gpuKernels/webgpu";
import { manyLightsWgsl } from "./layout";

/** Frames reference mode accumulates (ADR 0783 §10). */
export const REFERENCE_FRAMES = 64;
/** Bytes of a pixel's sums. */
export const REFERENCE_BYTES = 32;

const WORKGROUP = 64;

const REFERENCE_WGSL = /* wgsl */ `
${manyLightsWgsl()}

@group(0) @binding(0) var<storage, read> params: MlParams;
@group(0) @binding(1) var<storage, read> raw: array<vec4u>;
@group(0) @binding(2) var<storage, read_write> accum: array<vec4f>;
@group(0) @binding(3) var<storage, read> control: array<u32>;
@group(0) @binding(4) var diffuseOut: texture_storage_2d<rgba16float, write>;
@group(0) @binding(5) var specularOut: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * ${WORKGROUP}u;
  let w = u32(params.size.x);
  if (i >= w * u32(params.size.y)) {
    return;
  }
  let px = vec2i(i32(i % w), i32(i / w));
  var d = vec4f(0.0);
  var s = vec4f(0.0);
  if (control[0] == 0u) {
    d = accum[i * 2u];
    s = accum[i * 2u + 1u];
  }
  let v = raw[i];
  let last = unpack2x16float(v.w);
  if (last.y >= 0.0 && s.w < ${REFERENCE_FRAMES}.0) {
    let a = unpack2x16float(v.x);
    let b = unpack2x16float(v.y);
    let c = unpack2x16float(v.z);
    d = d + vec4f(a, b.x, last.x);
    s = s + vec4f(b.y, c, 1.0);
  }
  accum[i * 2u] = d;
  accum[i * 2u + 1u] = s;
  if (s.w < 0.5) {
    textureStore(diffuseOut, px, vec4f(0.0, 0.0, 0.0, 1.0));
    textureStore(specularOut, px, vec4f(0.0, 0.0, 0.0, 1.0));
    return;
  }
  let inv = 1.0 / s.w;
  textureStore(diffuseOut, px, vec4f(min(d.xyz * inv, vec3f(65000.0)), clamp(d.w * inv, 0.0, 1.0)));
  textureStore(specularOut, px, vec4f(min(s.xyz * inv, vec3f(65000.0)), 1.0));
}
`;

/** The reference kernel. */
export const REFERENCE_KERNEL: GpuKernelSpec = {
  label: "many lights reference",
  code: REFERENCE_WGSL,
  entryPoints: ["main"],
  bindings: [
    { binding: 0, kind: "read" },
    { binding: 1, kind: "read" },
    { binding: 2, kind: "storage" },
    { binding: 3, kind: "read" },
    { binding: 4, kind: "writeTexture" },
    { binding: 5, kind: "writeTexture" },
  ],
  workgroup: WORKGROUP,
};

/** What the reference pass reads and writes (the sums and control are its own). */
export interface ReferenceInputs {
  params: GpuBuffer;
  raw: GpuBuffer;
  /** Storage views of the output textures. */
  diffuse: unknown;
  specular: unknown;
  version: number;
}

/** One view's reference accumulation, sized for its largest viewport. Made the first time reference mode is on. */
export class ManyLightsReference {
  private readonly kernel: GpuKernel;
  private readonly accum: GpuBuffer;
  private readonly control: GpuBuffer;
  private readonly controlWords = new Uint32Array(4);
  private readonly dispatches = [{ entry: "main", items: 0 }];
  private boundVersion = -1;
  private group: unknown = null;
  private bound: ReferenceInputs | null = null;
  private written = -1;
  private readonly resources = (): { binding: number; buffer?: GpuBuffer; view?: unknown }[] => {
    const b = this.bound!;
    return [
      { binding: 0, buffer: b.params },
      { binding: 1, buffer: b.raw },
      { binding: 2, buffer: this.accum },
      { binding: 3, buffer: this.control },
      { binding: 4, view: b.diffuse },
      { binding: 5, view: b.specular },
    ];
  };

  constructor(device: GpuDevice, maxWidth: number, maxHeight: number) {
    this.kernel = new GpuKernel(device, REFERENCE_KERNEL);
    this.accum = device.createBuffer({ size: Math.max(1, maxWidth * maxHeight) * REFERENCE_BYTES, usage: BUFFER.STORAGE, label: "many lights reference sums" });
    this.control = device.createBuffer({ size: 16, usage: BUFFER.STORAGE | BUFFER.COPY_DST, label: "many lights reference control" });
  }

  get ready(): Promise<string[]> {
    return this.kernel.ready;
  }

  /**
   * Record a frame of accumulation over the `width × height` viewport; `reset` starts the sums over. The control word
   * is uploaded on `write` only when it changes (the first frame of a run and the one after).
   */
  encode(encoder: GpuEncoder, write: (buffer: GpuBuffer, words: Uint32Array) => void, inputs: ReferenceInputs, reset: boolean, width: number, height: number): void {
    const r = reset ? 1 : 0;
    if (r !== this.written) {
      this.written = r;
      this.controlWords[0] = r;
      write(this.control, this.controlWords);
    }
    if (inputs.version !== this.boundVersion || this.group === null) {
      this.boundVersion = inputs.version;
      this.bound = inputs;
      this.kernel.invalidate();
      this.group = this.kernel.group("reference", this.resources);
    }
    this.dispatches[0]!.items = width * height;
    this.kernel.encode(encoder, this.group, this.dispatches);
  }

  dispose(): void {
    this.kernel.dispose();
    this.accum.destroy();
    this.control.destroy();
  }
}
