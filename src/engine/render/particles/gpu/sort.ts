// Internal (ADR 0126): sorting kernel particles back to front for alpha-blended outputs. Each frame a key
// pass writes (key, slot) pairs, key = −view depth (dead slots +∞), padded to the next power of two, and a
// bitonic network sorts them ascending, so instance i of a sorted draw shows the i-th farthest particle.
// The same network runs as WebGPU compute dispatches, WebGL2 full-screen passes, or a JavaScript sort.
// Renderer-neutral: raw GPUDevice / WebGL2 contexts, like the executors.
import { KERNEL_FLOATS, U } from "../../../scene/particleKernelProgram";
import { ImmediateCommands, type GpuCommands } from "../../gpuKernels/commands";
import { dispatchGroups } from "../../gpuKernels/layout";
import type { GpuBuffer, GpuDevice } from "../../gpuKernels/webgpu";
import { BUFFER } from "../../gpuKernels/webgpu";
import { acquireProgram, type SharedProgram } from "../../gpuKernels/webgl2";
import { bitonicPasses, bitonicStages, type BitonicPass } from "./bitonic";

/** Sorted pairs a draw reads: the padded count, and its layout as a texture (width × height). */
export interface SortLayout {
  n: number;
  width: number;
  height: number;
}

/** Keys above this are dead slots. */
const DEAD_KEY = 3.0e38;

/** The padded size and texture layout for `capacity` particles. */
export function sortLayout(capacity: number): SortLayout {
  let n = 1;
  while (n < capacity) n *= 2;
  n = Math.max(2, n);
  const width = Math.min(n, 1024);
  return { n, width, height: n / width };
}

/**
 * The row that gives a particle's view depth from its simulated position (`dot(row.xyz, p) + row.w`):
 * the camera view matrix's z row (`viewZ`), carried through the node's matrix for local-space systems,
 * with its sign set so larger is farther (`rightHanded` scenes look down −z).
 */
export function depthRow(viewZ: ArrayLike<number>, uniforms: Float32Array, rightHanded: boolean): [number, number, number, number] {
  const sign = rightHanded ? -1 : 1;
  const world = uniforms[U.flags * 4 + 2] === 1;
  const r = [viewZ[0] * sign, viewZ[1] * sign, viewZ[2] * sign, viewZ[3] * sign];
  if (world) return r as [number, number, number, number];
  const m = uniforms.subarray(U.matrix * 4, U.matrix * 4 + 16); // column-major
  return [
    r[0] * m[0] + r[1] * m[1] + r[2] * m[2],
    r[0] * m[4] + r[1] * m[5] + r[2] * m[6],
    r[0] * m[8] + r[1] * m[9] + r[2] * m[10],
    r[0] * m[12] + r[1] * m[13] + r[2] * m[14] + r[3],
  ];
}

/** The JavaScript sort: (key, slot) pairs for `state`, sorted, into `out` (n × 2). */
export function sortPairsJs(state: Float32Array, capacity: number, row: readonly number[], out: Float32Array, layout: SortLayout): void {
  const n = layout.n;
  if (packed.length < n) packed = new Float64Array(n);
  // The live slots, each its key's order and its slot in one number: a typed array of numbers sorts without a comparator.
  let live = 0;
  let dead = n;
  for (let i = n - 1; i >= 0; i--) {
    const o = i * KERNEL_FLOATS;
    if (i < capacity && state[o + 7] > 0 && state[o + 3] < state[o + 7]) {
      keyFloat[0] = -(row[0] * state[o] + row[1] * state[o + 1] + row[2] * state[o + 2] + row[3]);
      const bits = keyBits[0];
      // A float's bits rise with it when positive and fall when negative: flipped, they rise throughout.
      packed[live++] = (bits & SIGN ? ~bits >>> 0 : (bits | SIGN) >>> 0) * SLOTS + i;
    } else {
      dead--;
      out[dead * 2] = DEAD_KEY;
      out[dead * 2 + 1] = i;
    }
  }
  if (live > 1) packed.subarray(0, live).sort();
  for (let i = 0; i < live; i++) {
    const p = packed[i];
    const order = Math.floor(p / SLOTS);
    keyBits[0] = order >= SIGN ? order - SIGN : ~order >>> 0;
    out[i * 2] = keyFloat[0];
    out[i * 2 + 1] = p - order * SLOTS;
  }
}

const SIGN = 0x80000000;
/** More than any layout's slots: 32 bits of key above them still fit a double exactly. */
const SLOTS = 2 ** 21;
const keyFloat = new Float32Array(1);
const keyBits = new Uint32Array(keyFloat.buffer);
let packed = new Float64Array(0);

// --- WebGPU ---------------------------------------------------------------------------------------------

const WG = 64;
/** The pairs one workgroup sorts in its own memory (WebGPU's default limit on a workgroup's invocations). */
const BLOCK = 256;

/**
 * Over `pairs`: `sortBlocks` writes the keys and sorts each block of `BLOCK`, `sortMerge` runs a stage's last steps
 * inside each block, `sortStep` one step across blocks (`bitonicPasses`).
 */
function wgslSort(): string {
  return `
struct KeyParams { row: vec4f, sizes: vec4f };
struct StepParams { k: u32, j: u32, n: u32, pad: u32 };
@group(0) @binding(0) var<storage, read> state: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> pairs: array<vec2f>;
@group(0) @binding(2) var<uniform> kp: KeyParams;
@group(1) @binding(0) var<uniform> sp: StepParams;

var<workgroup> block: array<vec2f, ${BLOCK}>;

fn pairOf(i: u32) -> vec2f {
  var key = ${DEAD_KEY.toExponential()};
  if (f32(i) < kp.sizes.x) {
    let a0 = state[i * 4u];
    let a1 = state[i * 4u + 1u];
    if (a1.w > 0.0 && a0.w < a1.w) { key = -(dot(kp.row.xyz, a0.xyz) + kp.row.w); }
  }
  return vec2f(key, f32(i));
}

// One stage inside the block: l is the slot in the block, i the one in the system.
fn inBlock(l: u32, i: u32, k: u32, j: u32) {
  let m = l ^ j;
  if (m <= l) { return; }
  let a = block[l];
  let b = block[m];
  let up = (i & k) == 0u;
  if ((up && a.x > b.x) || (!up && a.x < b.x)) {
    block[l] = b;
    block[m] = a;
  }
}

@compute @workgroup_size(${BLOCK})
fn sortBlocks(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_index) l: u32, @builtin(num_workgroups) groups: vec3u) {
  let i = l + (wid.x + wid.y * groups.x) * ${BLOCK}u;
  let last = sp.k;
  block[l] = pairOf(i);
  workgroupBarrier();
  for (var k = 2u; k <= last; k = k * 2u) {
    for (var j = k / 2u; j >= 1u; j = j / 2u) {
      inBlock(l, i, k, j);
      workgroupBarrier();
    }
  }
  if (i < sp.n) { pairs[i] = block[l]; }
}

@compute @workgroup_size(${BLOCK})
fn sortMerge(@builtin(workgroup_id) wid: vec3u, @builtin(local_invocation_index) l: u32, @builtin(num_workgroups) groups: vec3u) {
  let i = l + (wid.x + wid.y * groups.x) * ${BLOCK}u;
  let first = sp.j;
  let k = sp.k;
  if (i < sp.n) { block[l] = pairs[i]; }
  workgroupBarrier();
  for (var j = first; j >= 1u; j = j / 2u) {
    inBlock(l, i, k, j);
    workgroupBarrier();
  }
  if (i < sp.n) { pairs[i] = block[l]; }
}

@compute @workgroup_size(${WG})
fn sortStep(@builtin(global_invocation_id) gid: vec3u, @builtin(num_workgroups) groups: vec3u) {
  let i = gid.x + gid.y * groups.x * ${WG}u;
  if (i >= sp.n) { return; }
  let l = i ^ sp.j;
  if (l <= i) { return; }
  let a = pairs[i];
  let b = pairs[l];
  let up = (i & sp.k) == 0u;
  if ((up && a.x > b.x) || (!up && a.x < b.x)) {
    pairs[i] = b;
    pairs[l] = a;
  }
}
`;
}

/** The sort's pipelines and bind group layouts on one device (the same for every sorter). */
interface SortPipelines {
  readonly groupLayout0: unknown;
  readonly layout1: unknown;
  readonly pipelines: Readonly<Record<BitonicPass["kind"], unknown>>;
}

const sortPipelineCache = new WeakMap<GpuDevice, SortPipelines>();

/**
 * The sort's pipelines on `device`, made by its first sorter and shared by the rest: a compute pipeline is
 * compiled when it's made, blocking the frame, and every sorted effect spawned (a fog cloud, the warm-up's
 * run) made its own.
 */
function sortPipelines(d: GpuDevice): SortPipelines {
  const cached = sortPipelineCache.get(d);
  if (cached) return cached;
  const module = d.createShaderModule({ code: wgslSort(), label: "particles sort" });
  const COMPUTE = 0x4;
  const groupLayout0 = d.createBindGroupLayout!({
    entries: [
      { binding: 0, visibility: COMPUTE, buffer: { type: "read-only-storage" } },
      { binding: 1, visibility: COMPUTE, buffer: { type: "storage" } },
      { binding: 2, visibility: COMPUTE, buffer: { type: "uniform" } },
    ],
  });
  const layout1 = d.createBindGroupLayout!({ entries: [{ binding: 0, visibility: COMPUTE, buffer: { type: "uniform" } }] });
  const pl = d.createPipelineLayout!({ bindGroupLayouts: [groupLayout0, layout1] });
  const made: SortPipelines = {
    groupLayout0,
    layout1,
    pipelines: {
      sort: d.createComputePipeline({ layout: pl, compute: { module, entryPoint: "sortBlocks" }, label: "particles sort blocks" }),
      merge: d.createComputePipeline({ layout: pl, compute: { module, entryPoint: "sortMerge" }, label: "particles sort merge" }),
      step: d.createComputePipeline({ layout: pl, compute: { module, entryPoint: "sortStep" }, label: "particles sort step" }),
    },
  };
  sortPipelineCache.set(d, made);
  return made;
}

/** Sorts one system's particles on a raw GPUDevice; `pairs` is the buffer a draw reads. */
export class WebGpuSorter {
  readonly layout: SortLayout;
  readonly pairs: GpuBuffer;
  private readonly keyParams: GpuBuffer;
  private readonly stepParams: GpuBuffer;
  private readonly pipelines: SortPipelines["pipelines"];
  private readonly passGroups: unknown[];
  private readonly groupLayout0: unknown;
  private readonly groups0 = new Map<GpuBuffer, unknown>();
  private readonly passes: readonly BitonicPass[];
  private readonly keyData = new Float32Array(8);

  constructor(
    private readonly device: GpuDevice,
    private readonly capacity: number,
    /** Makes the pairs buffer (the Babylon backend wraps it so draws can bind it). */
    factory: (size: number, label: string) => GpuBuffer = (size, label) => device.createBuffer({ size, usage: BUFFER.STORAGE | BUFFER.COPY_DST | BUFFER.COPY_SRC, label }),
    private readonly commands: GpuCommands = new ImmediateCommands(device),
  ) {
    const d = device;
    this.layout = sortLayout(capacity);
    this.passes = bitonicPasses(this.layout.n, BLOCK);
    this.pairs = factory(this.layout.n * 8, "particles sort pairs");
    this.keyParams = d.createBuffer({ size: 32, usage: BUFFER.UNIFORM | BUFFER.COPY_DST, label: "particles sort keys" });
    // One 256-byte slot per pass (the uniform offset alignment), written once.
    this.stepParams = d.createBuffer({ size: this.passes.length * 256, usage: BUFFER.UNIFORM | BUFFER.COPY_DST, label: "particles sort stages" });
    const data = new Uint32Array(this.passes.length * 64);
    this.passes.forEach(({ k, j }, s) => data.set([k, j, this.layout.n, 0], s * 64));
    d.queue.writeBuffer(this.stepParams, 0, data.buffer, 0, data.byteLength);
    const { groupLayout0, layout1, pipelines } = sortPipelines(d);
    this.groupLayout0 = groupLayout0;
    this.pipelines = pipelines;
    this.passGroups = this.passes.map((_, s) => d.createBindGroup({ layout: layout1, entries: [{ binding: 0, resource: { buffer: this.stepParams, offset: s * 256, size: 16 } }] }));
  }

  /** Sort the particles in `state` (the run's latest buffer) by `row` (see `depthRow`). */
  sort(state: GpuBuffer, row: readonly number[]): void {
    const d = this.device;
    this.keyData.set([row[0], row[1], row[2], row[3], this.capacity, this.layout.n, 0, 0]);
    this.commands.write(this.keyParams, 0, this.keyData);
    let g0 = this.groups0.get(state);
    if (!g0) {
      g0 = d.createBindGroup({
        layout: this.groupLayout0,
        entries: [
          { binding: 0, resource: { buffer: state } },
          { binding: 1, resource: { buffer: this.pairs } },
          { binding: 2, resource: { buffer: this.keyParams } },
        ],
      });
      this.groups0.set(state, g0);
    }
    this.commands.record((enc) => {
      const pass = enc.beginComputePass();
      pass.setBindGroup(0, g0);
      this.passes.forEach(({ kind }, s) => {
        const [x, y] = dispatchGroups(this.layout.n, kind === "step" ? WG : BLOCK);
        pass.setPipeline(this.pipelines[kind]);
        pass.setBindGroup(1, this.passGroups[s]);
        pass.dispatchWorkgroups(x, y);
      });
      pass.end();
    });
  }

  dispose(): void {
    this.commands.submitted(() => {
      this.keyParams.destroy();
      this.stepParams.destroy();
    });
    this.groups0.clear();
  }
}

// --- WebGL2 ---------------------------------------------------------------------------------------------

const SORT_VERTEX = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const GLSL_KEYS = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D ks0;
uniform highp sampler2D ks1;
uniform int kw;
uniform int sw;
uniform vec4 row;
uniform vec2 sizes;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  int i = c.y * sw + c.x;
  float key = ${DEAD_KEY.toExponential()};
  if (float(i) < sizes.x) {
    ivec2 sc = ivec2(i % kw, i / kw);
    vec4 a0 = texelFetch(ks0, sc, 0);
    vec4 a1 = texelFetch(ks1, sc, 0);
    if (a1.w > 0.0 && a0.w < a1.w) { key = -(dot(row.xyz, a0.xyz) + row.w); }
  }
  o = vec4(key, float(i), 0.0, 0.0);
}
`;

const GLSL_STEP = `#version 300 es
precision highp float;
precision highp int;
uniform highp sampler2D pairs;
uniform int sw;
uniform int k;
uniform int j;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  int i = c.y * sw + c.x;
  int l = i ^ j;
  vec4 a = texelFetch(pairs, c, 0);
  vec4 b = texelFetch(pairs, ivec2(l % sw, l / sw), 0);
  bool up = (i & k) == 0;
  bool lower = i < l;
  // The lower index keeps the smaller key in an ascending block, the larger in a descending one.
  bool takeMin = lower == up;
  bool aFirst = a.x < b.x || (a.x == b.x && a.y < b.y);
  o = (takeMin == aFirst) ? a : b;
}
`;

/** Sorts one system's particles with WebGL2 full-screen passes over two RG32F textures (ping-pong). */
export class WebGl2Sorter {
  readonly layout: SortLayout;
  readonly textures: [WebGLTexture, WebGLTexture];
  /** The texture holding the sorted pairs after `sort`. */
  current: WebGLTexture;
  readonly errors: string[] = [];
  private readonly fbos: [WebGLFramebuffer, WebGLFramebuffer];
  private readonly programs: [SharedProgram, SharedProgram];
  private readonly keys: WebGLProgram;
  private readonly stepProgram: WebGLProgram;
  private readonly stages: [number, number][];
  private readonly vao: WebGLVertexArrayObject;
  private readonly u: Record<string, WebGLUniformLocation | null>;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly capacity: number,
  ) {
    this.layout = sortLayout(capacity);
    this.stages = bitonicStages(this.layout.n);
    const make = (): [WebGLTexture, WebGLFramebuffer] => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, this.layout.width, this.layout.height, 0, gl.RG, gl.FLOAT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const f = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      return [t, f];
    };
    const a = make();
    const b = make();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.textures = [a[0], b[0]];
    this.fbos = [a[1], b[1]];
    this.current = a[0];
    // Shared with every sorter on the context: compiling and linking blocks the frame.
    this.programs = [acquireProgram(gl, SORT_VERTEX, GLSL_KEYS), acquireProgram(gl, SORT_VERTEX, GLSL_STEP)];
    for (const p of this.programs) this.errors.push(...p.errors);
    const [k, s] = this.programs.map((p) => p.program);
    this.keys = k;
    this.stepProgram = s;
    this.vao = gl.createVertexArray()!;
    this.u = {
      ks0: gl.getUniformLocation(k, "ks0"),
      ks1: gl.getUniformLocation(k, "ks1"),
      kw: gl.getUniformLocation(k, "kw"),
      ksw: gl.getUniformLocation(k, "sw"),
      row: gl.getUniformLocation(k, "row"),
      sizes: gl.getUniformLocation(k, "sizes"),
      pairs: gl.getUniformLocation(s, "pairs"),
      sw: gl.getUniformLocation(s, "sw"),
      k: gl.getUniformLocation(s, "k"),
      j: gl.getUniformLocation(s, "j"),
    };
  }

  /** Sort the state in `ks0`/`ks1` (`stateWidth` wide) by `row`. Changes GL state: the caller restores its own. */
  sort(ks0: WebGLTexture, ks1: WebGLTexture, stateWidth: number, row: readonly number[]): void {
    const gl = this.gl;
    const { width, height } = this.layout;
    gl.bindVertexArray(this.vao);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.SCISSOR_TEST);
    gl.disable(gl.CULL_FACE);
    gl.colorMask(true, true, true, true);
    gl.viewport(0, 0, width, height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[0]);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
    gl.useProgram(this.keys);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, ks0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, ks1);
    gl.uniform1i(this.u.ks0, 0);
    gl.uniform1i(this.u.ks1, 1);
    gl.uniform1i(this.u.kw, stateWidth);
    gl.uniform1i(this.u.ksw, width);
    gl.uniform4f(this.u.row, row[0], row[1], row[2], row[3]);
    gl.uniform2f(this.u.sizes, this.capacity, this.layout.n);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.useProgram(this.stepProgram);
    gl.uniform1i(this.u.pairs, 0);
    gl.uniform1i(this.u.sw, width);
    let cur = 0;
    for (const [k, j] of this.stages) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[1 - cur]);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.textures[cur]);
      gl.uniform1i(this.u.k, k);
      gl.uniform1i(this.u.j, j);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      cur = 1 - cur;
    }
    this.current = this.textures[cur];
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindVertexArray(null);
  }

  /** Read the sorted pairs back (the parity tool, bench/particles; slow). */
  read(): Float32Array {
    const gl = this.gl;
    const out = new Float32Array(this.layout.width * this.layout.height * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbos[this.current === this.textures[0] ? 0 : 1]);
    gl.readPixels(0, 0, this.layout.width, this.layout.height, gl.RGBA, gl.FLOAT, out);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const pairs = new Float32Array(this.layout.n * 2);
    for (let i = 0; i < this.layout.n; i++) {
      pairs[i * 2] = out[i * 4];
      pairs[i * 2 + 1] = out[i * 4 + 1];
    }
    return pairs;
  }

  dispose(): void {
    const gl = this.gl;
    for (const t of this.textures) gl.deleteTexture(t);
    for (const f of this.fbos) gl.deleteFramebuffer(f);
    for (const p of this.programs) p.release();
    gl.deleteVertexArray(this.vao);
  }
}
