/**
 * The particle kernel program (ADR 0094, 0537): what the kernel compiler (`particleKernel.ts`) produces and the
 * kernel executors (`render/particles/gpu/`: WebGPU compute, WebGL2 textures, JavaScript) run. The particle
 * state layout, the uniform header, the expression and statement forms, the system description, the
 * executor choice, and the per-frame binding of a system's uniforms and look-up table. No graph knowledge.
 *
 * Particle state is 16 floats in four vec4 slots (`A0`–`A3`, see `ATTR`); uniforms are vec4s, a fixed
 * header (`U`) and then one vec4 per binding; curves and gradients are rows of a look-up table.
 */
import type { GraphProblem, OutputSettings, OutputType, SystemBounds } from "./particleGraph";
import type { EvalContext, NodeValue } from "./particleNodes";
import { srgbToLinear } from "../core/colorSpace";
import { evalCurve } from "../core/curve";
import { parseHexColor, type CurveKey, type ParticleColor, type ParticleGradient, type ParticleNumber } from "./particles";

// --- layout ------------------------------------------------------------------------------------------

/** Floats of state per particle. */
export const KERNEL_FLOATS = 16;
/** Samples per look-up table row. */
export const LUT_SAMPLES = 128;
/** vec4 uniforms before the first binding. */
export const HEADER_VEC4 = 24;

/** Where each attribute lives: [vec4 slot, first component, width]. */
export const ATTR = {
  position: [0, 0, 3],
  age: [0, 3, 1],
  velocity: [1, 0, 3],
  lifetime: [1, 3, 1],
  color: [2, 0, 4],
  size: [3, 0, 1],
  rotation: [3, 1, 1],
  tile: [3, 2, 1],
  seed: [3, 3, 1],
} as const;
export type AttrName = keyof typeof ATTR;

/** Header vec4 indices. */
export const U = {
  /** time, deltaTime, playTime, spawn fraction (0-1 through the spawn cycle). */
  time: 0,
  /** spawnStart, spawnCount, capacity, frame number. */
  spawn: 1,
  /** Node world matrix, 4 columns. */
  matrix: 2,
  /** Its inverse, 4 columns. */
  inverse: 6,
  /** Linear tint. */
  tint: 10,
  /** spawned before this frame, system seed, child slots per parent (events), parent capacity. */
  misc: 11,
  /** Events: count per trigger, probability, rate × dt (frame triggers), inherit velocity (0/1). */
  event: 12,
  /** trigger (0 birth, 1 death, 2 frame; -1 no parent), unused, world space (0/1), the event parent's world space (0/1). */
  flags: 13,
  /** Camera view-projection, 4 columns (depth collision). */
  viewProj: 14,
  /** Depth: width, height, enabled (0/1), near. */
  depth: 18,
  /** The view matrix's z row (view depth of a point = dot(row, p) with p.w = 1). */
  viewZ: 19,
  /**
   * Depth: far; then the render origin's move since the last step (ADR 0786 §3.2, new − old, x, y, z): a world-space
   * system subtracts it from its particles' positions (and trail points), so they stay put in the world on a rebase.
   */
  depth2: 20,
} as const;

// --- expressions ---------------------------------------------------------------------------------------

/** Built-in per-particle values besides attributes. */
export type KLocal =
  /** Age over lifetime, 0-1. */
  | "t"
  /** The slot index. */
  | "index"
  /** |velocity| × speed modifier. */
  | "speed"
  /** Init: the spawn shape's sample (stage local, vec3) and direction (vec3). */
  | "spos"
  | "sdir"
  /** Update/output: the speed-over-life multiplier. */
  | "speedMod"
  /** Output: what's drawn. */
  | "oColor"
  | "oSize"
  | "oTile";

export const LOCAL_WIDTH: Record<KLocal, number> = { t: 1, index: 1, speed: 1, spos: 3, sdir: 3, speedMod: 1, oColor: 4, oSize: 1, oTile: 1 };

export type KOp =
  | "add"
  | "sub"
  | "mul"
  | "div"
  | "neg"
  | "abs"
  | "min"
  | "max"
  | "clamp"
  | "lerp"
  | "remap"
  | "step"
  | "smoothstep"
  | "sin"
  | "cos"
  | "noise1"
  | "vec"
  | "length"
  | "normalize"
  | "hsv"
  | "toLinear";

export type KExpr =
  | { k: "const"; v: number[] }
  | { k: "uniform"; slot: number; w: number }
  | { k: "attr"; name: AttrName }
  | { k: "local"; name: KLocal }
  /** A stable random in [0, 1) for this particle and `salt`. */
  | { k: "rand"; salt: number }
  /** Look-up table row `row` at `t` (clamped 0-1): `.x` (w 1) or all four (w 4). */
  | { k: "lut"; row: number; t: KExpr; w: 1 | 4 }
  /** Component `i` of `e`. */
  | { k: "swz"; e: KExpr; i: number }
  | { k: "op"; op: KOp; args: KExpr[]; w: number; seed?: number };

export function widthOf(e: KExpr): number {
  switch (e.k) {
    case "const":
      return e.v.length;
    case "uniform":
      return e.w;
    case "attr":
      return ATTR[e.name][2];
    case "local":
      return LOCAL_WIDTH[e.name];
    case "rand":
    case "swz":
      return 1;
    case "lut":
      return e.w;
    case "op":
      return e.w;
  }
}

export type KTarget = { attr: AttrName } | { local: KLocal };

/** A built-in step with fixed code in every executor. */
export type KBuiltin =
  /** Init: sample the shape into `spos`/`sdir`. args: radius, angle, arc, thickness, width, height, donutRadius, columns, rows, spread. */
  | "shape"
  /** Init: place the particle: position/velocity from the shape, the node (or the parent particle) and the space. args: offset (vec3), speed. */
  | "place"
  /** Update: age the particle (marks it dying). */
  | "age"
  /** Update: gravity from the header. */
  | "gravity"
  /** args: force (vec3). */
  | "force"
  /** args: center (vec3), strength. */
  | "gpoint"
  /** args: scale (vec3), octaves, velocity (vec3), time scale (vec3). */
  | "turbulence"
  /** args: limit, dampen. */
  | "limit"
  /** Update: position += velocity × speedMod × dt. */
  | "integrate"
  /** args: frequency, power, position amount, rotation amount; `index` tells noise blocks apart. */
  | "noise"
  /** args: speed (°/s), axis (vec3). */
  | "orbit"
  /** args: height, bounce, kill (0/1). */
  | "plane"
  /** args: bounce, kill (0/1), thickness. Needs the depth texture (GPU executors). */
  | "depth"
  /** args: speed (°/s). */
  | "spin"
  /** Update, before integrating: keep the world position for collider collision. JavaScript executor only. */
  | "collidersStart"
  /** args: bounce, friction, kill (0/1), radius. Ray casts the World's colliders: JavaScript executor only. */
  | "colliders";

export type KStmt =
  | { s: "set"; target: KTarget; mode: "set" | "add" | "mul"; e: KExpr }
  | { s: "builtin"; b: KBuiltin; args: KExpr[]; index?: number; shape?: { type: string; mode: string }; rotation?: number };

export interface KUniform {
  /** vec4 index. */
  slot: number;
  /** "color": an sRGB colour the executor converts to linear; "matrix3": a shape rotation (3 vec4s) from Euler degrees. */
  kind: "number" | "vector" | "color" | "matrix3";
  evaluate(ctx: EvalContext): NodeValue;
}

export interface KLut {
  row: number;
  /** "curve": `.x`; "gradient": RGBA, linear or sRGB. */
  kind: "curve" | "gradient";
  linear: boolean;
  /** Fixed keys, or a source re-evaluated when properties change (a curve or gradient property). */
  value: CurveKey[] | ParticleGradient;
  source?: (ctx: EvalContext) => NodeValue;
  /** For random-between sources: which of the pair. */
  pick?: 0 | 1;
}

export interface KernelOutput {
  type: OutputType;
  settings: OutputSettings;
  stmts: KStmt[];
  /** Flipbook. */
  tiles: [number, number];
  blendTiles: boolean;
  /** Trail outputs (ADR 0126): the look-up row of the width along the trail (0 at the head). */
  trail?: { widthRow: number };
}

export interface KernelEvent {
  /** Index of the parent kernel in `KernelProgram.systems`. */
  parent: number;
  trigger: "birth" | "death" | "frame";
  probability: number;
  inheritVelocity: boolean;
}

export interface KernelSystem {
  id: string;
  name: string;
  /** Index into `ParticleProgram.spawns` / `.systems`. */
  emitter: number;
  capacity: number;
  space: "local" | "world";
  init: KStmt[];
  update: KStmt[];
  outputs: KernelOutput[];
  uniforms: KUniform[];
  /** vec4 uniforms in all (header + bindings). */
  uniformVec4: number;
  luts: KLut[];
  /** Started by a GPU event from another kernel system. */
  event: KernelEvent | null;
  /** Uses depth-buffer collision. */
  depth: boolean;
  /** Trail history points kept per slot (ADR 0126: the most any trail output asks for), 0 or absent: none. */
  trail?: number;
  /** Why "auto" runs this system on a GPU executor, empty when the JavaScript executor does (ADR 0251). */
  needs: string[];
  /** What only the JavaScript executor runs (collider collision, ADR 0251): GPU executors skip it. */
  jsOnly: string[];
  /** Fixed bounds around the system's node (ADR 0670 §3, 0753: `SystemSettings.bounds`); absent: auto. */
  bounds?: SystemBounds;
}

export interface KernelProgram {
  systems: KernelSystem[];
  problems: GraphProblem[];
}


/** Width of an op's result: component-wise ops take the narrowest vector argument (numbers broadcast). */
export function resultWidth(o: KOp, args: KExpr[]): number {
  if (o === "length") return 1;
  if (o === "vec") return args.reduce((n, a) => n + widthOf(a), 0);
  if (o === "hsv") return 4;
  if (o === "noise1" || o === "sin" || o === "cos") return 1;
  if (o === "toLinear") return widthOf(args[0]);
  let w = 0;
  for (const a of args) {
    const aw = widthOf(a);
    if (aw > 1) w = w === 0 ? aw : Math.min(w, aw);
  }
  return w || 1;
}


/** sRGB RGBA (0-1) as linear. */
export function toLinearRGBA(v: readonly number[]): number[] {
  return [srgbToLinear(v[0] ?? 1), srgbToLinear(v[1] ?? 1), srgbToLinear(v[2] ?? 1), v[3] ?? 1];
}

/** Bake a look-up table row: LUT_SAMPLES × 4 floats. */
export function bakeLutRow(l: Pick<KLut, "kind" | "linear" | "value">, out: Float32Array, offset: number): void {
  for (let i = 0; i < LUT_SAMPLES; i++) {
    const t = i / (LUT_SAMPLES - 1);
    const o = offset + i * 4;
    if (l.kind === "curve") {
      out[o] = evalCurve(l.value as CurveKey[], t);
      out[o + 1] = out[o + 2] = 0;
      out[o + 3] = 1;
    } else {
      const g = l.value as ParticleGradient;
      const colors = g.colors.length ? g.colors : ([[0, "#ffffff"]] as [number, string][]);
      for (let ch = 0; ch < 3; ch++) {
        // Interpolate in the row's space, linear for colour over life or Sample Gradient (sRGB).
        const keys = colors.map(([k, hex]) => {
          const v = parseHexColor(hex)[ch];
          return [k, l.linear ? srgbToLinear(v) : v] as CurveKey;
        });
        out[o + ch] = evalCurve(keys, t);
      }
      out[o + 3] = g.alphas.length ? evalCurve(g.alphas, t) : 1;
    }
  }
}

/** The 3×3 rotation (row-major) of Euler "XYZ" degrees (a spawn shape's rotation). */
export function eulerMatrix(deg: readonly number[]): number[] {
  const D = Math.PI / 180;
  const [rx, ry, rz] = [(deg[0] ?? 0) * D, (deg[1] ?? 0) * D, (deg[2] ?? 0) * D];
  const a = Math.cos(rx);
  const b = Math.sin(rx);
  const cc = Math.cos(ry);
  const d = Math.sin(ry);
  const e = Math.cos(rz);
  const f = Math.sin(rz);
  return [cc * e, -cc * f, d, a * f + b * e * d, a * e - b * f * d, -b * cc, b * f - a * e * d, b * e + a * f * d, a * cc];
}

// --- backend choice ----------------------------------------------------------------------------------

export type KernelExecutor = "webgpu" | "webgl2" | "js";

/**
 * The executor a system runs on (ADR 0094, 0251): `"cpu"` means the JavaScript executor; `"gpu"` the
 * best one available (`executors` in preference order); "auto" the JavaScript executor unless the
 * system wants a GPU (`needs`: per-particle chains, Set Attribute, several outputs, GPU events, depth
 * collision, 4096 particles or more). Collider collision keeps an "auto" system on JavaScript, the only
 * executor that ray casts.
 */
export function chooseBackend(choice: "auto" | "cpu" | "gpu" | undefined, kernel: KernelSystem, executors: readonly KernelExecutor[]): KernelExecutor {
  const best = executors[0] ?? "js";
  if (choice === "cpu") return "js";
  if (choice === "gpu") return best;
  if (kernel.needs.length === 0 || kernel.jsOnly.length) return "js";
  return best;
}

/** Re-bake rows whose source is a property, into `lut` (rows × LUT_SAMPLES × 4). */
export function bakeLuts(kernel: KernelSystem, lut: Float32Array, ctx: EvalContext | null): void {
  for (const l of kernel.luts) {
    let value = l.value;
    if (l.source && ctx) {
      try {
        const v = l.source(ctx) as ParticleNumber | ParticleColor;
        if (v && typeof v === "object") {
          if (l.kind === "curve") value = "curve" in v ? v.curve : "randomCurves" in v ? v.randomCurves[l.pick ?? 0] : value;
          else value = "gradient" in v ? v.gradient : "randomGradients" in v ? v.randomGradients[l.pick ?? 0] : value;
        }
      } catch {
        // keep the graph's own value
      }
    }
    bakeLutRow({ kind: l.kind, linear: l.linear, value }, lut, l.row * LUT_SAMPLES * 4);
  }
}

/** Evaluate the kernel's uniform bindings into `out` (vec4s), converting colours to linear. */
export function writeBindings(kernel: KernelSystem, ctx: EvalContext, out: Float32Array): void {
  for (const u of kernel.uniforms) {
    let v: NodeValue;
    try {
      v = u.evaluate(ctx);
    } catch {
      continue;
    }
    const o = u.slot * 4;
    if (u.kind === "matrix3") {
      const m = eulerMatrix(Array.isArray(v) ? v : [0, 0, 0]);
      out.set([m[0], m[1], m[2], 0, m[3], m[4], m[5], 0, m[6], m[7], m[8], 0], o);
      continue;
    }
    if (typeof v === "number") out[o] = v;
    else if (typeof v === "boolean") out[o] = v ? 1 : 0;
    else if (Array.isArray(v)) {
      const vals = u.kind === "color" ? toLinearRGBA(v) : v;
      for (let i = 0; i < 4; i++) out[o + i] = vals[i] ?? (u.kind === "color" && i === 3 ? 1 : 0);
    }
  }
}
