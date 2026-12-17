// Internal (ADR 0094, 0251): plays the kernel systems of one effect instance, every system of it.
// Renderer-neutral: it spawns on the CPU, writes each system's uniforms and look-up table, and asks a
// `KernelRun` (made by the render backend: WebGPU compute, WebGL2 textures, or the JavaScript executor)
// to step the particles.
import type { SpawnSettings } from "../../../scene/particleCompile";
import { HEADER_VEC4, KERNEL_FLOATS, LUT_SAMPLES, U, bakeLuts, writeBindings, type KernelExecutor, type KernelSystem } from "../../../scene/particleKernelProgram";
import type { EvalContext } from "../../../scene/particleNodes";
import { JsKernel, type OutputValues } from "./kernelJs";
import type { ParticleRaycast } from "./kernelSteps";
import { KernelSpawner, type LiveBox } from "./spawner";

/** Camera data for depth collision (null when there's no depth texture). */
export interface KernelDepth {
  /** View-projection, column-major. */
  viewProj: ArrayLike<number>;
  /** The view matrix's z row. */
  viewZ: [number, number, number, number];
  width: number;
  height: number;
  near: number;
  far: number;
}

/** One kernel system running on an executor. */
export interface KernelRun {
  readonly kind: KernelExecutor;
  /**
   * Step one frame with `uniforms` (vec4s; header + bindings). `lut` is passed when it changed.
   * `parent` is the event parent's run, already stepped this frame.
   */
  step(uniforms: Float32Array, lut: Float32Array | null, parent: KernelRun | null): void;
  clear(): void;
  dispose(): void;
  /**
   * Particles alive, when the executor knows (ADR 0126): exact on JavaScript, a frame or two late on
   * WebGPU with a dead list; null (or absent) where only the spawn estimate is known (WebGL2).
   */
  readonly alive?: number | null;
  /** The particle state (`KERNEL_FLOATS` a slot) where the executor keeps it on the CPU (JavaScript), else null or absent. */
  cpuState?(): Float32Array | null;
  /**
   * The instances worth drawing (ADR 0670 §2): one past the highest live slot on the JavaScript executor (its dead
   * list hands out the lowest free slots first, so it stays compact); null (or absent) where only the capacity is
   * known (the GPU executors, until an indirect draw exists).
   */
  readonly drawCount?: number | null;
  /**
   * The live particles (ADR 0670 §3), where the executor knows them (JavaScript): their positions' box in the system's
   * space, their fastest speed and output `output`'s largest drawn size; null when none lives; absent: not known.
   */
  liveBounds?(output: number): LiveBounds | null;
  /**
   * Visit each live particle as output `output` draws it (ADR 0675's Volumetric Fog output feeds the fog from these),
   * where the executor keeps the state on the CPU (JavaScript): its position in the system's space, its drawn size
   * (world units) and its drawn colour (linear RGBA, the tint applied). Absent: not known (the GPU executors).
   */
  eachLive?(output: number, visit: LiveVisitor): void;
}

/** `KernelRun.eachLive`'s visitor: a live particle's position (system space), drawn size and linear colour. */
export type LiveVisitor = (x: number, y: number, z: number, size: number, r: number, g: number, b: number, a: number) => void;

/** The live particles of a system, for its bounds (ADR 0670 §3). */
export interface LiveBounds {
  /** The positions' box, in the system's space. */
  min: [number, number, number];
  max: [number, number, number];
  /** The fastest particle's speed (units a second, the system's space). */
  speed: number;
  /** The output's largest drawn size (world units). */
  size: number;
}

/** Makes runs: the render backend's part. */
export interface KernelHost {
  /** Executors available, best first (`["webgpu"]`, `["webgl2", "js"]`, `["js"]`). */
  readonly executors: readonly KernelExecutor[];
  createRun(kernel: KernelSystem, kind: KernelExecutor): KernelRun;
  /** Camera data for depth collision, when the backend has a depth texture. */
  depth?(): KernelDepth | null;
}

/** The JavaScript executor as a run (also used by the GPU backends' uploads). */
export class JsRun implements KernelRun {
  readonly kind = "js" as const;
  readonly js: JsKernel;
  /** `deadList` (default on, ADR 0126): full systems stop spawning instead of replacing their oldest particles. */
  constructor(kernel: KernelSystem, opts: { deadList?: boolean; raycast?: ParticleRaycast } = {}) {
    this.js = new JsKernel(kernel, { deadList: opts.deadList ?? true, raycast: opts.raycast });
  }
  get alive(): number {
    return this.js.aliveCount;
  }
  get drawCount(): number {
    return this.js.drawCount;
  }
  liveBounds(output: number): LiveBounds | null {
    const box = this.js.liveBox();
    return box && { ...box, size: this.js.largestSize(output) };
  }
  eachLive(output: number, visit: LiveVisitor): void {
    const js = this.js;
    const s = js.state;
    const out: OutputValues = { color: [0, 0, 0, 0], size: 0, tile: 0 };
    for (let i = 0, n = js.drawCount; i < n; i++) {
      if (!js.alive(i)) continue;
      js.output(i, output, out);
      const o = i * KERNEL_FLOATS;
      const c = out.color;
      visit(s[o], s[o + 1], s[o + 2], out.size, c[0], c[1], c[2], c[3]);
    }
  }
  cpuState(): Float32Array {
    return this.js.state;
  }
  step(uniforms: Float32Array, lut: Float32Array | null, parent: KernelRun | null): void {
    this.js.uniforms.set(uniforms.subarray(0, this.js.uniforms.length));
    if (lut) this.js.lut.set(lut.subarray(0, this.js.lut.length));
    this.js.step(parent instanceof JsRun ? parent.js : parent && "js" in parent ? (parent as unknown as { js: JsKernel }).js : null);
  }
  clear(): void {
    this.js.clear();
  }
  dispose(): void {}
}

export interface SystemRun {
  kernel: KernelSystem;
  run: KernelRun;
  spawner: KernelSpawner;
  uniforms: Float32Array;
  lut: Float32Array;
  lutDirty: boolean;
  /** Parent system (GPU events), stepped first. */
  parent: SystemRun | null;
  /** Emitting (started); event children follow their parent. */
  active: boolean;
  frame: number;
  extra: number;
  seed: number;
  /** Seconds and steps since this system last spawned (ADR 0670 §2; Infinity once cleared). */
  quiet: number;
  quietSteps: number;
  /** Steps and seconds in a row nothing of it could be alive by what the executor knows (`stepIdle`). */
  idleSteps: number;
  idleTime: number;
  /** The render origin's moves not yet applied to a world-space system's particles (new − old; ADR 0786 §3.2). */
  shift: Float64Array;
}

/** Steps a GPU alive count may lag (WebGPU reads it back a frame or two late), and steps idle before hiding. */
const ALIVE_LAG = 3;
const IDLE_STEPS = 4;

/**
 * The instances of system `s` worth drawing this frame (ADR 0670 §2), 0 when nothing of it can show: the executor's
 * exact count where it has one (JavaScript), else 0 once it has been idle (`stepIdle`), else its capacity.
 */
export function instancesToDraw(s: SystemRun): number {
  const exact = s.run.drawCount;
  if (exact !== undefined && exact !== null) return exact;
  const known = s.run.alive !== undefined && s.run.alive !== null;
  return s.idleSteps >= (known ? IDLE_STEPS : 1) ? 0 : s.kernel.capacity;
}

/**
 * Whether nothing of `s` can be alive by what the CPU knows, after this frame's step (its parent's already done). With
 * a GPU alive count (WebGPU's dead list): it reads 0 and nothing spawned in the steps it may lag by. Without one: no
 * spawn for longer than the longest lifetime Set Lifetime can give (unless the lifetime is open: a wire or Set
 * Attribute). An event child: its parent idle, and, without a count, idle for longer than the child's lifetime.
 */
function stepIdle(s: SystemRun, dt: number): void {
  const alive = s.run.alive;
  const known = alive !== undefined && alive !== null;
  const open = !!s.spawner.settings.lifetimeOpen;
  const life = s.spawner.longestLife;
  let idle: boolean;
  const p = s.parent;
  if (!p) idle = known ? alive === 0 && s.quietSteps >= ALIVE_LAG : !open && s.quiet > life;
  else {
    const parentIdle = p.idleSteps >= 1;
    idle = parentIdle && (known ? alive === 0 : !open && p.idleTime > life);
  }
  if (idle) {
    s.idleSteps++;
    s.idleTime += dt;
  } else {
    s.idleSteps = 0;
    s.idleTime = 0;
  }
}

/** Everything of `s` was cleared: idle at once. */
function cleared(s: SystemRun): void {
  s.quiet = Infinity;
  s.quietSteps = Infinity;
  s.idleSteps = Infinity;
  s.idleTime = Infinity;
}

export interface KernelEffectOptions {
  /** The executor each system runs on (ADR 0251: `chooseBackend`); default the host's best. The caller keeps an event child on its parent's. */
  executor?: (kernel: KernelSystem) => KernelExecutor;
  /** Live value lookup (the program runner's): system index, spawn settings path. */
  live?: (emitter: number, path: string) => LiveBox | undefined;
  random?: () => number;
  /** Per system: its own seed, else the effect's. */
  seeds?: readonly (number | null)[];
  seed?: number;
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export class KernelEffect {
  readonly systems: SystemRun[] = [];
  private readonly rnd: () => number;
  private time = 0;
  private lastOverrides: unknown = null;
  /** The node's matrix last stepped at, and its inverse: most effects stay where they are. */
  private readonly inverseOf = new Float64Array(16);
  private inverse: number[] | null = null;
  /** Each system's own seed (by emitter), else the effect's. */
  private readonly seeds: readonly (number | null)[];

  constructor(
    kernels: readonly KernelSystem[],
    spawns: readonly SpawnSettings[],
    private readonly host: KernelHost,
    options: KernelEffectOptions = {},
  ) {
    this.rnd = options.random ?? Math.random;
    this.seeds = options.seeds ?? [];
    const best = host.executors[0] ?? "js";
    const byIndex = new Map<number, SystemRun>();
    for (const k of kernels) {
      const settings = spawns[k.emitter];
      const run = host.createRun(k, options.executor?.(k) ?? best);
      const sr: SystemRun = {
        kernel: k,
        run,
        spawner: new KernelSpawner(settings, k.capacity, (path) => options.live?.(k.emitter, path)),
        uniforms: new Float32Array(Math.max(HEADER_VEC4, k.uniformVec4) * 4),
        lut: new Float32Array(Math.max(1, k.luts.length) * LUT_SAMPLES * 4),
        lutDirty: true,
        parent: null,
        active: true,
        frame: 0,
        extra: 0,
        seed: 0,
        quiet: Infinity,
        quietSteps: Infinity,
        idleSteps: Infinity,
        idleTime: Infinity,
        shift: new Float64Array(3),
      };
      sr.seed = this.kernelSeed(k, options.seed ?? 0);
      bakeLuts(k, sr.lut, null);
      byIndex.set(kernels.indexOf(k), sr);
      this.systems.push(sr);
    }
    for (const [i, sr] of byIndex) {
      void i;
      if (sr.kernel.event) sr.parent = byIndex.get(sr.kernel.event.parent) ?? null;
    }
    // Parents step before their children.
    this.systems.sort((a, b) => depth(a) - depth(b));
  }

  /**
   * A system's kernel seed (the per-particle randoms hash it with the spawn number): its own seed, else the effect's
   * `seed`, folded to 24 bits (it travels as a float uniform); unseeded (0) draws a new one from the effect's random.
   */
  private kernelSeed(k: KernelSystem, seed: number): number {
    const own = this.seeds[k.emitter] ?? seed;
    const n = Number.isFinite(own) ? Math.trunc(own) : 0;
    if (n === 0) return Math.floor(this.rnd() * 16777215) + 1;
    return n & 0xffffff || 0xffffff; // a seed whose low 24 bits are 0 stays seeded
  }

  /** The run of the system with emitter index `emitter`. */
  runOf(emitter: number): SystemRun | undefined {
    return this.systems.find((s) => s.kernel.emitter === emitter);
  }

  /** New baked spawn settings (non-live bindings changed). */
  setSettings(spawns: readonly SpawnSettings[]): void {
    for (const s of this.systems) s.spawner.setSettings(spawns[s.kernel.emitter]);
  }

  /**
   * Step every system `dt` seconds. `world` is the node's matrix (column-major), `ctx` the program's
   * evaluation context (time, properties), `overrides` the instance's property overrides (identity
   * compared: curves and gradients from properties re-bake when it changes).
   */
  step(dt: number, world: ArrayLike<number>, scale: number, tint: readonly number[], ctx: EvalContext, overrides: unknown, playTime?: (emitter: number) => number): void {
    if (overrides !== this.lastOverrides) {
      this.lastOverrides = overrides;
      for (const s of this.systems) {
        if (s.kernel.luts.some((l) => l.source)) {
          bakeLuts(s.kernel, s.lut, ctx);
          s.lutDirty = true;
        }
      }
    }
    this.time += dt;
    if (!this.inverse || this.inverseOf.some((v, i) => v !== (world[i] ?? IDENTITY[i]))) {
      for (let i = 0; i < 16; i++) this.inverseOf[i] = world[i] ?? IDENTITY[i];
      this.inverse = invert(world);
    }
    const inv = this.inverse;
    const depthInfo = this.host.depth?.() ?? null;
    for (const s of this.systems) {
      if (playTime) ctx.playTime = playTime(s.kernel.emitter);
      if (s.spawner.prewarmPending && !s.parent) {
        s.spawner.prewarmPending = false;
        const step = 1 / 30;
        const d = s.spawner;
        for (let t = 0; t < d.settings.duration; t += step) this.stepOne(s, step, world, inv, scale, tint, ctx, null);
      }
      this.stepOne(s, dt, world, inv, scale, tint, ctx, depthInfo);
      stepIdle(s, dt); // parents step (and are judged) before their children
    }
  }

  private stepOne(s: SystemRun, dt: number, world: ArrayLike<number>, inv: number[], scale: number, tint: readonly number[], ctx: EvalContext, depth: KernelDepth | null): void {
    const u = s.uniforms;
    const k = s.kernel;
    // A stopped system's spawner is done, so it adds only what `emit` asked for (Emit works on a stopped effect).
    const sp = s.parent ? { start: 0, count: 0, frac: 0, before: 0 } : s.spawner.advance(dt, [world[12], world[13], world[14]], scale, this.rnd, s.extra);
    s.extra = 0;
    if (sp.count > 0) {
      s.quiet = 0;
      s.quietSteps = 0;
    } else {
      s.quiet += dt;
      s.quietSteps++;
    }
    s.frame = (s.frame + 1) % 16777216;
    u.set([this.time, dt, ctx.playTime, sp.frac], U.time * 4);
    u.set([sp.start, sp.count, k.capacity, s.frame], U.spawn * 4);
    for (let i = 0; i < 16; i++) u[U.matrix * 4 + i] = world[i] ?? IDENTITY[i];
    u.set(inv, U.inverse * 4);
    u.set([tint[0] ?? 1, tint[1] ?? 1, tint[2] ?? 1, tint[3] ?? 1], U.tint * 4);
    const parent = s.parent;
    const slots = parent ? Math.max(1, Math.floor(k.capacity / parent.kernel.capacity)) : 1;
    u.set([sp.before, s.seed, slots, parent ? parent.kernel.capacity : 0], U.misc * 4);
    if (k.event && parent) {
      const settings = s.spawner.settings;
      const count = settings.emission.bursts.reduce((n, b) => n + (typeof b.count === "number" ? b.count : 0), 0) || 1;
      const rate = typeof settings.emission.rateOverTime === "number" ? settings.emission.rateOverTime : 0;
      u.set([count, s.active ? k.event.probability : 0, rate * dt, k.event.inheritVelocity ? 1 : 0], U.event * 4);
      u.set([k.event.trigger === "birth" ? 0 : k.event.trigger === "death" ? 1 : 2, 0, k.space === "world" ? 1 : 0, parent.kernel.space === "world" ? 1 : 0], U.flags * 4);
    } else {
      u.set([0, 0, 0, 0], U.event * 4);
      u.set([-1, 0, k.space === "world" ? 1 : 0, 0], U.flags * 4);
    }
    if (depth) {
      for (let i = 0; i < 16; i++) u[U.viewProj * 4 + i] = depth.viewProj[i];
      u.set([depth.width, depth.height, k.depth ? 1 : 0, depth.near], U.depth * 4);
      u.set(depth.viewZ, U.viewZ * 4);
      u.set([depth.far, 0, 0, 0], U.depth2 * 4);
    } else {
      u[U.depth * 4 + 2] = 0;
    }
    const shift = s.shift;
    u[U.depth2 * 4 + 1] = shift[0]!;
    u[U.depth2 * 4 + 2] = shift[1]!;
    u[U.depth2 * 4 + 3] = shift[2]!;
    writeBindings(k, ctx, u);
    s.run.step(u, s.lutDirty ? s.lut : null, parent?.run ?? null);
    s.lutDirty = false;
    shift[0] = shift[1] = shift[2] = 0;
  }

  /**
   * The render origin moved by `(dx, dy, dz)` (new − old, ADR 0786 §3.2): the node's matrix arrives that much nearer the
   * origin from now on, so each world-space system moves its live particles and trail points by the same amount at its
   * next step (until then they draw where they were), and every spawner its last emitter position (emission over
   * distance doesn't see the move).
   */
  rebase(dx: number, dy: number, dz: number): void {
    for (const s of this.systems) {
      s.spawner.rebase(dx, dy, dz);
      if (s.kernel.space !== "world") continue;
      s.shift[0] = s.shift[0]! + dx;
      s.shift[1] = s.shift[1]! + dy;
      s.shift[2] = s.shift[2]! + dz;
    }
  }

  /**
   * Play from the start with every particle cleared. `seed` (the effect's, default 0): a seeded system repeats exactly;
   * an unseeded one draws a new kernel seed, so it doesn't replay the last play's particles.
   */
  restart(seed = 0): void {
    this.time = 0;
    for (const s of this.systems) {
      s.seed = this.kernelSeed(s.kernel, seed);
      s.spawner.restart(true);
      s.run.clear();
      cleared(s);
      s.active = true;
      s.frame = 0;
      s.extra = 0;
    }
  }

  clear(): void {
    for (const s of this.systems) {
      s.run.clear();
      s.spawner.cleared();
      cleared(s);
    }
  }

  /** Stop one system's emission (or all). */
  endEmit(emitter?: number): void {
    for (const s of this.systems) if (emitter === undefined || s.kernel.emitter === emitter) {
      s.spawner.stop();
      s.active = false;
    }
  }

  startEmitter(emitter: number): void {
    const s = this.runOf(emitter);
    if (!s) return;
    s.spawner.restart();
    s.active = true;
  }

  /** `ParticleSystem.emit`: `count` more from every system that spawns on their own (sub-emitters aside; ADR 0611). */
  emit(count: number): void {
    for (const s of this.systems) if (!s.parent) s.extra += count;
  }

  /** Live particles: exact where the executor counts them (JavaScript, WebGPU a frame or two late), else estimated. */
  get count(): number {
    let n = 0;
    for (const s of this.systems) {
      const exact = s.run.alive;
      if (exact !== undefined && exact !== null) n += exact;
      else if (s.parent) n += Math.min(s.kernel.capacity, s.parent.spawner.estimate * Math.max(1, Math.floor(s.kernel.capacity / s.parent.kernel.capacity)));
      else n += s.spawner.estimate;
    }
    return n;
  }

  get emitting(): boolean {
    return this.systems.some((s) => !s.parent && s.active && s.spawner.emitting);
  }

  /**
   * The world positions of the particles alive (x, y, z each) in the systems whose executor keeps its
   * state on the CPU (the JavaScript executor); GPU executors' particles aren't read back.
   */
  points(): number[] {
    const out: number[] = [];
    for (const s of this.systems) {
      const st = s.run.cpuState?.();
      if (!st) continue;
      const m = s.uniforms.subarray(U.matrix * 4, U.matrix * 4 + 16);
      const local = s.kernel.space === "local";
      for (let i = 0; i < s.kernel.capacity; i++) {
        const o = i * KERNEL_FLOATS;
        if (!(st[o + 7] > 0 && st[o + 3] < st[o + 7])) continue;
        const [x, y, z] = [st[o], st[o + 1], st[o + 2]];
        if (local) out.push(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]);
        else out.push(x, y, z);
      }
    }
    return out;
  }

  dispose(): void {
    for (const s of this.systems) s.run.dispose();
  }
}

function depth(s: SystemRun): number {
  let d = 0;
  for (let p = s.parent; p && d < 16; p = p.parent) d++;
  return d;
}

/** Inverse of a column-major 4×4 matrix (identity when singular). */
export function invert(m: ArrayLike<number>): number[] {
  const a = Array.from({ length: 16 }, (_, i) => m[i] ?? IDENTITY[i]);
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = a;
  const b00 = a00 * a11 - a01 * a10;
  const b01 = a00 * a12 - a02 * a10;
  const b02 = a00 * a13 - a03 * a10;
  const b03 = a01 * a12 - a02 * a11;
  const b04 = a01 * a13 - a03 * a11;
  const b05 = a02 * a13 - a03 * a12;
  const b06 = a20 * a31 - a21 * a30;
  const b07 = a20 * a32 - a22 * a30;
  const b08 = a20 * a33 - a23 * a30;
  const b09 = a21 * a32 - a22 * a31;
  const b10 = a21 * a33 - a23 * a31;
  const b11 = a22 * a33 - a23 * a32;
  const det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
  if (!det) return [...IDENTITY];
  const d = 1 / det;
  return [
    (a11 * b11 - a12 * b10 + a13 * b09) * d,
    (a02 * b10 - a01 * b11 - a03 * b09) * d,
    (a31 * b05 - a32 * b04 + a33 * b03) * d,
    (a22 * b04 - a21 * b05 - a23 * b03) * d,
    (a12 * b08 - a10 * b11 - a13 * b07) * d,
    (a00 * b11 - a02 * b08 + a03 * b07) * d,
    (a32 * b02 - a30 * b05 - a33 * b01) * d,
    (a20 * b05 - a22 * b02 + a23 * b01) * d,
    (a10 * b10 - a11 * b08 + a13 * b06) * d,
    (a01 * b08 - a00 * b10 - a03 * b06) * d,
    (a30 * b04 - a31 * b02 + a33 * b00) * d,
    (a21 * b02 - a20 * b04 - a23 * b00) * d,
    (a11 * b07 - a10 * b09 - a12 * b06) * d,
    (a00 * b09 - a01 * b07 + a02 * b06) * d,
    (a31 * b01 - a30 * b03 - a32 * b00) * d,
    (a20 * b03 - a21 * b01 + a22 * b00) * d,
  ];
}
