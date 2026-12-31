/**
 * The depth chain (ADR 0783 §4, D35): each view's linear depth reduced to a chain of `CHAIN_LEVELS` levels, each texel
 * the nearest and the farthest depth under it, for the hierarchical screen march (wave 2) and the light grid's depth
 * skip (`lightGrid.ts`). Raw WebGPU on `render/gpuKernels/`; one storage buffer, not a mip texture, so the kernels that
 * read it bind it as any other buffer (the occlusion pyramid's choice, `visibility/pyramid.ts`). Internal.
 *
 * **Layout.** Level 0 is the viewport rounded up to whole grid tiles (`GRID_TILE`, 32 pixels), so each level halves
 * exactly and level 5 has one texel per grid tile; texels past the viewport hold `ML_CHAIN_EMPTY` (nearest) and 0
 * (farthest), which no reduction picks. Level `k` is `(W >> k) × (H >> k)` `vec2f` (nearest, farthest), row-major, at
 * `mlChainOffset(k, W, H)` floats-pairs into the buffer.
 *
 * **Sky.** A pixel where nothing was drawn is empty as a texel past the viewport is: nothing blocks a ray over it, and a
 * tile of sky skips every cell. The engine doesn't reverse depth (`engine.useReverseDepthBuffer` is never set), and the
 * geometry pass clears its view depth to the camera's far plane (`maxZ`, the engine's patch of Babylon's
 * `geometryRendererTask`, ADR 0075: "MaxViewZ" textures), so sky reads as the far plane; a camera with no far plane
 * (`maxZ` 0) clears to 0. Both are sky (`mlChainSeed`: at or past 0.9999 × far, or 0 and less). Wave 1 took only ≤ 0,
 * which holds only under reversed depth: every sky pixel was a surface at the far plane, so no sky tile skipped a cell.
 *
 * **Per frame**: `encode` records one compute pass of `CHAIN_LEVELS` dispatches (the spike's 0.06 ms at 1707 × 960,
 * D35) and allocates nothing; its parameters are written only when the viewport's size changes, its bind group only
 * when the depth texture's `version` changes.
 */
import { shaderSource } from "../shaderSource/shaderSource";
import type { GpuEncoder, GpuCommands } from "../gpuKernels/commands";
import { BUFFER, GpuKernel, type GpuBuffer, type GpuDevice, type GpuKernelSpec } from "../gpuKernels/webgpu";
import { GRID_TILE } from "./layout";

/** Levels of the chain: level 5 is one texel per 32-pixel grid tile. */
export const CHAIN_LEVELS = 6;
/** The nearest depth a texel past the viewport holds (no reduction picks it). */
export const CHAIN_EMPTY = 3.0e38;

/** The chain's maths in KSL (the grid and the screen march index the chain with these too). */
export const CHAIN_MATH = shaderSource(/* KSL */ `
CONST(KU, ML_CHAIN_LEVELS) = ${CHAIN_LEVELS}u;
CONST(KF, ML_CHAIN_EMPTY) = 3.0e38;

FN(KU, mlChainOffset, KU level, KU width, KU height) {
  VAR(KU, at) = 0u;
  for (VAR(KU, i) = 0u; i < level; i++) {
    at = at + (width >> i) * (height >> i);
  }
  return at;
}

FN(KB, mlIsSky, KF depth, KF far) {
  if (depth <= 0.0) {
    return true;
  }
  if (far > 0.0) {
    return depth >= far * 0.9999;
  }
  return false;
}

FN(KV2, mlChainSeed, KF depth, KB inside, KF far) {
  if (!inside) {
    return KV2(ML_CHAIN_EMPTY, 0.0);
  }
  if (mlIsSky(depth, far)) {
    return KV2(ML_CHAIN_EMPTY, 0.0);
  }
  return KV2(depth, depth);
}

FN(KV2, mlChainReduce, KV2 a, KV2 b, KV2 c, KV2 d) {
  return KV2(min(min(a.x, b.x), min(c.x, d.x)), max(max(a.y, b.y), max(c.y, d.y)));
}
`);

/** A chain's size for a `width` × `height` viewport: its level-0 size and its length in `vec2f`. */
export interface ChainSize {
  width: number;
  height: number;
  texels: number;
}

/** The chain's level 0 (the viewport in whole grid tiles) and its texels over every level. */
export function chainSize(width: number, height: number): ChainSize {
  const w = Math.max(1, Math.ceil(width / GRID_TILE)) * GRID_TILE;
  const h = Math.max(1, Math.ceil(height / GRID_TILE)) * GRID_TILE;
  let texels = 0;
  for (let k = 0; k < CHAIN_LEVELS; k++) texels += (w >> k) * (h >> k);
  return { width: w, height: h, texels };
}

/** Words of the chain's parameter buffer: level 0's size, the viewport's, and the camera's far plane (f32; sky),
 *  and where the viewport's first pixel is in the depth texture. */
const CHAIN_PARAMS = { WIDTH: 0, HEIGHT: 1, VIEW_WIDTH: 2, VIEW_HEIGHT: 3, FAR: 4, ORIGIN_X: 5, ORIGIN_Y: 6, WORDS: 8 } as const;
const WORKGROUP = 64;

function reduceEntry(level: number): string {
  return /* wgsl */ `
@compute @workgroup_size(${WORKGROUP})
fn reduce${level}(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  reduceLevel(${level}u, gid.x + gid.y * groups.x * ${WORKGROUP}u);
}`;
}

const CHAIN_WGSL = /* wgsl */ `
${CHAIN_MATH.text("wgsl")}

@group(0) @binding(0) var<storage, read> chainParams: array<u32, ${CHAIN_PARAMS.WORDS}>;
@group(0) @binding(1) var depth: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> chain: array<vec2f>;

@compute @workgroup_size(${WORKGROUP})
fn main(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let w = chainParams[${CHAIN_PARAMS.WIDTH}];
  let i = gid.x + gid.y * groups.x * ${WORKGROUP}u;
  if (i >= w * chainParams[${CHAIN_PARAMS.HEIGHT}]) {
    return;
  }
  let p = vec2u(i % w, i / w);
  let inside = p.x < chainParams[${CHAIN_PARAMS.VIEW_WIDTH}] && p.y < chainParams[${CHAIN_PARAMS.VIEW_HEIGHT}];
  var d = 0.0;
  if (inside) {
    d = textureLoad(depth, vec2i(p + vec2u(chainParams[${CHAIN_PARAMS.ORIGIN_X}], chainParams[${CHAIN_PARAMS.ORIGIN_Y}])), 0).r;
  }
  chain[i] = mlChainSeed(d, inside, bitcast<f32>(chainParams[${CHAIN_PARAMS.FAR}]));
}

fn reduceLevel(level: u32, i: u32) {
  let w0 = chainParams[${CHAIN_PARAMS.WIDTH}];
  let h0 = chainParams[${CHAIN_PARAMS.HEIGHT}];
  let w = w0 >> level;
  if (i >= w * (h0 >> level)) {
    return;
  }
  let pw = w0 >> (level - 1u);
  let below = mlChainOffset(level - 1u, w0, h0);
  let p = vec2u(i % w, i / w) * 2u;
  let a = below + p.y * pw + p.x;
  chain[mlChainOffset(level, w0, h0) + i] = mlChainReduce(chain[a], chain[a + 1u], chain[a + pw], chain[a + pw + 1u]);
}
${Array.from({ length: CHAIN_LEVELS - 1 }, (_, k) => reduceEntry(k + 1)).join("\n")}
`;

/** The chain's kernel: `main` seeds level 0 from the depth texture, `reduce1` … `reduce5` build the levels above. */
export const DEPTH_CHAIN_KERNEL: GpuKernelSpec = {
  label: "many lights depth chain",
  code: CHAIN_WGSL,
  entryPoints: ["main", ...Array.from({ length: CHAIN_LEVELS - 1 }, (_, k) => `reduce${k + 1}`)],
  bindings: [
    { binding: 0, kind: "read" },
    { binding: 1, kind: "texture" },
    { binding: 2, kind: "storage" },
  ],
  workgroup: WORKGROUP,
};

/** One view's depth chain, sized for its largest viewport. */
export class DepthChain {
  /** The chain (`vec2f` texels, the layout above); bound by the grid and the screen march. */
  readonly buffer: GpuBuffer;
  private readonly params: GpuBuffer;
  private readonly kernel: GpuKernel;
  private readonly words = new Uint32Array(CHAIN_PARAMS.WORDS);
  private readonly floats = new Float32Array(this.words.buffer);
  private far = -1;
  private readonly dispatches: { entry: string; items: number }[];
  private size: ChainSize = { width: 0, height: 0, texels: 0 };
  private viewWidth = -1;
  private viewHeight = -1;
  private boundDepth: unknown = null;
  private boundVersion = -1;
  private group: unknown = null;

  constructor(
    device: GpuDevice,
    private readonly commands: GpuCommands,
    readonly maxWidth: number,
    readonly maxHeight: number,
  ) {
    const most = chainSize(maxWidth, maxHeight);
    this.buffer = device.createBuffer({ size: most.texels * 8, usage: BUFFER.STORAGE | BUFFER.COPY_SRC, label: "many lights depth chain" });
    this.params = device.createBuffer({ size: CHAIN_PARAMS.WORDS * 4, usage: BUFFER.STORAGE | BUFFER.COPY_DST, label: "many lights depth chain params" });
    this.kernel = new GpuKernel(device, DEPTH_CHAIN_KERNEL);
    this.dispatches = DEPTH_CHAIN_KERNEL.entryPoints.map((entry) => ({ entry, items: 0 }));
  }

  /** Shader compile errors, if the device reports any. */
  get ready(): Promise<string[]> {
    return this.kernel.ready;
  }

  /** Level 0's size for the viewport last encoded (the levels above halve it). */
  get levelSize(): Readonly<ChainSize> {
    return this.size;
  }

  /**
   * Record the chain of `depth` (a view of the view's linear depth, `version` changing when the texture is replaced)
   * for a `width` × `height` viewport (at most the chain's largest), whose camera's far plane is `far` (what the geometry
   * pass clears sky to; 0 for none).
   */
  encode(encoder: GpuEncoder, depth: unknown, version: number, width: number, height: number, far: number): void {
    if (width > this.maxWidth || height > this.maxHeight) throw new Error(`many lights depth chain: ${width} × ${height} passes ${this.maxWidth} × ${this.maxHeight}`);
    if (width !== this.viewWidth || height !== this.viewHeight || far !== this.far) {
      this.viewWidth = width;
      this.viewHeight = height;
      this.far = far;
      this.size = chainSize(width, height);
      this.words[CHAIN_PARAMS.WIDTH] = this.size.width;
      this.words[CHAIN_PARAMS.HEIGHT] = this.size.height;
      this.words[CHAIN_PARAMS.VIEW_WIDTH] = width;
      this.words[CHAIN_PARAMS.VIEW_HEIGHT] = height;
      this.floats[CHAIN_PARAMS.FAR] = far;
      this.commands.write(this.params, 0, this.words);
      for (let k = 0; k < CHAIN_LEVELS; k++) this.dispatches[k]!.items = (this.size.width >> k) * (this.size.height >> k);
    }
    if (depth !== this.boundDepth || version !== this.boundVersion) {
      this.boundDepth = depth;
      this.boundVersion = version;
      this.kernel.invalidate();
      this.group = this.kernel.group("chain", () => [
        { binding: 0, buffer: this.params },
        { binding: 1, view: depth },
        { binding: 2, buffer: this.buffer },
      ]);
    }
    this.kernel.encode(encoder, this.group, this.dispatches);
  }

  dispose(): void {
    this.kernel.dispose();
    this.buffer.destroy();
    this.params.destroy();
  }
}
