/**
 * The crowd palette pass (ADR 0786 §4.5 step 1; wave 2, T18): one compute dispatch that, for each drawn tier 1–2 agent,
 * samples clips A and B at their phases (linear between baked frames), blends A toward B, and writes the agent's bone
 * palette. Palettes are double-buffered by frame parity, so the draws read last frame's for motion vectors (§4.5 step
 * 3). A tier 2 agent's palette is made every second frame (`crowdPaletteDue`); on the frames between, last frame's is
 * copied, so its motion vectors read still. Agents culled this frame (`agentBin`, `culling.ts`; run culling first) are
 * skipped.
 *
 * One invocation a bone of a palette row: `rows × stride` items. Bone `b` of row `r` for frame `f` is `BONE` record
 * `((f mod 2) × capacity + r) × stride + b` of the palettes buffer. A row is a palette slot the host gives a tier 1–2 agent
 * (`rowAgents`, the agent of each row); the draws find an agent's row through the host's inverse map (T19). A row's
 * bones past its clip's skeleton are left alone; clip B of another skeleton (fewer bones) is ignored for those bones.
 * The decisions are `CROWD_RULES`; this module holds the plumbing. Renderer-neutral, no Babylon. Internal: not public API.
 *
 * Reference: Dudash, "Animated Crowd Rendering", GPU Gems 3 ch. 2 (palettes of bone matrices per frame, per instance).
 */
import type { GpuEncoder } from "../gpuKernels/commands";
import { GpuKernel, type GpuBuffer, type GpuDevice, type GpuDispatch, type GpuKernelSpec } from "../gpuKernels/webgpu";
import { wgslStruct, type GpuRecord } from "../gpuKernels/wgslRecords";
import { BONE, crowdWgsl } from "./layout";
import { CROWD_NO_BIN, CROWD_RULES } from "./rules";

/** Invocations a workgroup. */
export const PALETTE_WORKGROUP = 64;

/**
 * The palette pass's parameters (a uniform): `rows` palette rows in use, `stride` bones a row, `frame` (its parity picks
 * the half written), `capacity` rows a half (the second half starts at row `capacity`).
 */
export const PALETTE_PARAMS: GpuRecord = {
  name: "CrowdPaletteParams",
  words: 4,
  fields: [
    { name: "rows", word: 0, type: "u32" },
    { name: "stride", word: 1, type: "u32" },
    { name: "frame", word: 2, type: "u32" },
    { name: "capacity", word: 3, type: "u32" },
  ],
};

const BODY = `
const WORKGROUP: u32 = ${PALETTE_WORKGROUP}u;
const CROWD_NO_BIN: u32 = 0x${CROWD_NO_BIN.toString(16)}u;

@group(0) @binding(0) var<uniform> params: CrowdPaletteParams;
@group(0) @binding(1) var<storage, read> agents: array<CrowdAgent>;
@group(0) @binding(2) var<storage, read> rowAgents: array<u32>;
@group(0) @binding(3) var<storage, read> clips: array<CrowdClip>;
@group(0) @binding(4) var<storage, read> baked: array<CrowdBone>;
@group(0) @binding(5) var<storage, read> agentBin: array<u32>;
@group(0) @binding(6) var<storage, read_write> palettes: array<CrowdBone>;

/** Bone \`bone\` of clip \`c\` at \`phase\`: its two baked frames' rows. */
fn frameBones(c: CrowdClip, phase: f32, bone: u32) -> vec2u {
  let f0 = crowdFrame0(phase, c.frames);
  let f1 = crowdFrame1(phase, c.frames);
  return vec2u(c.firstBone + f0 * c.bones + bone, c.firstBone + f1 * c.bones + bone);
}

@compute @workgroup_size(${PALETTE_WORKGROUP})
fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) grid: vec3u) {
  let t = id.x + id.y * grid.x * WORKGROUP;
  let stride = max(params.stride, 1u);
  let row = t / stride;
  let bone = t % stride;
  if (row >= params.rows) { return; }
  let agent = rowAgents[row];
  if (agent >= arrayLength(&agents) || agentBin[agent] == CROWD_NO_BIN) { return; }
  let parity = params.frame & 1u;
  let out = (parity * params.capacity + row) * stride + bone;
  let a = agents[agent];
  if (!crowdPaletteDue(crowdTier(a), params.frame, agent)) {
    palettes[out] = palettes[((1u - parity) * params.capacity + row) * stride + bone];
    return;
  }
  let clipA = crowdClipA(a);
  let clipB = crowdClipB(a);
  let count = arrayLength(&clips);
  if (clipA >= count) { return; }
  let ca = clips[clipA];
  if (bone >= ca.bones) { return; }
  let pa = crowdPhaseA(a);
  let ia = frameBones(ca, pa, bone);
  let ta = crowdFrameT(pa, ca.frames);
  var ib = ia;
  var tb = ta;
  var blend = crowdBlend(a);
  if (clipB < count && bone < clips[clipB].bones) {
    let cb = clips[clipB];
    let pb = crowdPhaseB(a);
    ib = frameBones(cb, pb, bone);
    tb = crowdFrameT(pb, cb.frames);
  } else {
    blend = 0.0;
  }
  let a0 = baked[ia.x];
  let a1 = baked[ia.y];
  let b0 = baked[ib.x];
  let b1 = baked[ib.y];
  palettes[out] = CrowdBone(
    crowdBlendRow(a0.row0, a1.row0, ta, b0.row0, b1.row0, tb, blend),
    crowdBlendRow(a0.row1, a1.row1, ta, b0.row1, b1.row1, tb, blend),
    crowdBlendRow(a0.row2, a1.row2, ta, b0.row2, b1.row2, tb, blend),
  );
}
`;

/** The palette pass. */
export const CROWD_PALETTE_KERNEL: GpuKernelSpec = {
  label: "mycoCrowdPalette",
  code: [crowdWgsl(), wgslStruct(PALETTE_PARAMS, { space: "uniform" }), CROWD_RULES.text("wgsl"), BODY].join("\n\n"),
  entryPoints: ["main"],
  bindings: [
    { binding: 0, kind: "uniform" },
    { binding: 1, kind: "read" },
    { binding: 2, kind: "read" },
    { binding: 3, kind: "read" },
    { binding: 4, kind: "read" },
    { binding: 5, kind: "read" },
    { binding: 6, kind: "storage" },
  ],
  workgroup: PALETTE_WORKGROUP,
};

/** The buffers the palette pass binds (the host's). */
export interface CrowdPaletteBuffers {
  /** `PALETTE_PARAMS` (uniform, at least 16 bytes). */
  readonly params: GpuBuffer;
  /** `AGENT` rows (the culling's). */
  readonly agents: GpuBuffer;
  /** u32 a palette row: its agent. */
  readonly rowAgents: GpuBuffer;
  /** `CLIP` records. */
  readonly clips: GpuBuffer;
  /** The baked clip palettes' `BONE` rows (§4.2). */
  readonly baked: GpuBuffer;
  /** Culling's `agentBin`. */
  readonly agentBin: GpuBuffer;
  /** `BONE` records: two halves of `capacity × stride`. */
  readonly palettes: GpuBuffer;
}

/** The palette pass's host: writes the parameters and records the dispatch. Allocates nothing a frame. */
export class CrowdPalettes {
  private readonly kernel: GpuKernel;
  private readonly group: unknown;
  private readonly words = new Uint32Array(PALETTE_PARAMS.words);
  private readonly dispatches: GpuDispatch[] = [{ entry: "main", items: 0 }];

  /** `capacity`: palette rows a half; `stride`: bones a row (the most any crowd skeleton has). */
  constructor(
    private readonly device: GpuDevice,
    private readonly buffers: CrowdPaletteBuffers,
    readonly capacity: number,
    readonly stride: number,
  ) {
    this.kernel = new GpuKernel(device, CROWD_PALETTE_KERNEL);
    const b = buffers;
    this.group = this.kernel.group("crowd", () => [b.params, b.agents, b.rowAgents, b.clips, b.baked, b.agentBin, b.palettes].map((buffer, binding) => ({ binding, buffer })));
  }

  /** Bytes the palettes buffer needs (two halves). */
  get paletteBytes(): number {
    return 2 * this.capacity * this.stride * BONE.words * 4;
  }

  get ready(): Promise<string[]> {
    return this.kernel.ready;
  }

  /** Writes this frame's parameters: `rows` rows in use (at most `capacity`), `frame` the frame number. */
  prepare(rows: number, frame: number): void {
    const w = this.words;
    w[0] = Math.min(rows, this.capacity);
    w[1] = this.stride;
    w[2] = frame >>> 0;
    w[3] = this.capacity;
    this.device.queue.writeBuffer(this.buffers.params, 0, w);
    this.dispatches[0]!.items = w[0] * this.stride;
  }

  /** Records the pass (after culling's). */
  encode(encoder: Pick<GpuEncoder, "beginComputePass">): void {
    this.kernel.encode(encoder, this.group, this.dispatches);
  }

  dispose(): void {
    this.kernel.dispose();
  }
}
