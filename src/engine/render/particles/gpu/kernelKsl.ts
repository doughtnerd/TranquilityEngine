// Internal (ADR 0094, 0250, 0537): a kernel system lowered to KSL, the dialect-neutral half of the kernel
// shaders. `kernelSimulationKsl` is the simulation (init, update, spawning) and `kernelOutputKsl` an output's
// drawn values; `kernelShader.ts` wraps them in each dialect's entry points and bindings. The hashes and noise
// are `kernelMath.ts`'s, the steps `kernelSteps.ts`'s and the operators and set statement `kernelOps.ts`'s,
// each beside the JavaScript `kernelJs.ts` runs; the whole lowering is held to `kernelJs.ts` by
// `kernelParity.test.ts`, which runs both on the same compiled graphs.
import { ATTR, U, widthOf, type KExpr, type KStmt, type KernelOutput, type KernelSystem } from "../../../scene/particleKernelProgram";
import { fl } from "../../shaderSource/shaderSource";
import { KERNEL_MATH_SHADER } from "./kernelMath";
import { fitKsl, KERNEL_OPS, KERNEL_OPS_KSL, LOCAL_KSL, setKsl, VEC } from "./kernelOps";
import { DEPTH_STEP_KSL, KERNEL_GLOBALS_KSL as GLOBALS, KERNEL_HELPERS_KSL, KERNEL_STEPS_KSL as STEPS, SHAPE_MODES as MODES, shapeKsl } from "./kernelSteps";

// --- shared prelude (hashes, noise, colour, the built-in steps) ------------------------------------------

/** KSL helpers every kernel shader includes. Needs `k_lutAt(row, i)` and the globals from `globals()`. */
const PRELUDE = /* KSL */ `${KERNEL_MATH_SHADER.ksl}${KERNEL_HELPERS_KSL}${KERNEL_OPS_KSL}`;

// --- expressions and statements -------------------------------------------------------------------------

const COMP = "xyzw";

/** Emits KSL for a stage: expressions bound to temporaries, in order. Operators and sets are `kernelOps.ts`'s. */
class Emitter {
  readonly lines: string[] = [];
  private n = 0;
  constructor(private readonly prefix: string) {}

  tmp(w: number, value: string): string {
    const name = `${this.prefix}${this.n++}`;
    this.lines.push(`VAR(${VEC[w]}, ${name}) = ${value};`);
    return name;
  }

  line(text: string): void {
    this.lines.push(text);
  }

  expr(e: KExpr): string {
    const w = widthOf(e);
    switch (e.k) {
      case "const":
        return w === 1 ? fl(e.v[0]) : `${VEC[w]}(${e.v.map(fl).join(", ")})`;
      case "uniform":
        return w === 4 ? `ku[${e.slot}]` : `ku[${e.slot}].${COMP.slice(0, w)}`;
      case "attr": {
        const [slot, comp, aw] = ATTR[e.name];
        return `a${slot}.${COMP.slice(comp, comp + aw)}`;
      }
      case "local":
        return e.name === "speed" ? "(length(a1.xyz) * k_speedMod)" : LOCAL_KSL[e.name];
      case "rand":
        return `k_rand(a3.w, ${e.salt >>> 0}u)`;
      case "lut": {
        const t = fitKsl(this.expr(e.t), widthOf(e.t), 1);
        const v = this.tmp(4, `k_lut(${e.row}, ${t})`);
        return w === 1 ? `${v}.x` : v;
      }
      case "swz": {
        const iw = widthOf(e.e);
        const inner = this.expr(e.e);
        if (iw === 1) return inner;
        return `${this.tmp(iw, inner)}.${COMP[Math.min(e.i, iw - 1)]}`;
      }
      case "op": {
        const args = e.args.map((a) => {
          const text = this.expr(a);
          const width = widthOf(a);
          return { text, width, fitted: fitKsl(text, width, w) };
        });
        return this.tmp(w, KERNEL_OPS[e.op].ksl(e, args, w, this));
      }
    }
  }

  stmt(st: KStmt): void {
    if (st.s === "set") {
      setKsl(st, this.expr(st.e), widthOf(st.e), this);
      return;
    }
    const arg = (i: number, w: number) => fitKsl(this.expr(st.args[i]), widthOf(st.args[i]), w);
    switch (st.b) {
      case "shape": {
        const args = st.args.map((_, i) => arg(i, 1));
        this.lines.push(`k_shape(${args.join(", ")}, ${MODES[st.shape?.mode ?? "random"] ?? 0});`);
        if (st.rotation !== undefined) {
          this.lines.push(`k_spos = k_mat3(${st.rotation}, k_spos);`, `k_sdir = k_mat3(${st.rotation}, k_sdir);`);
        }
        return;
      }
      case "place":
        this.lines.push(`k_place(${arg(0, 3)}, ${arg(1, 1)});`);
        return;
      case "age":
        this.lines.push("k_age();");
        return;
      case "gravity":
        this.lines.push(`k_gravity(${arg(0, 1)});`);
        return;
      case "force":
        this.lines.push(`k_force(${arg(0, 3)});`);
        return;
      case "gpoint":
        this.lines.push(`k_gpoint(${arg(0, 3)}, ${arg(1, 1)});`);
        return;
      case "turbulence":
        this.lines.push(`k_turbulence(${arg(0, 3)}, ${arg(1, 1)}, ${arg(2, 3)}, ${arg(3, 3)});`);
        return;
      case "limit":
        this.lines.push(`k_limit(${arg(0, 1)}, ${arg(1, 1)});`);
        return;
      case "integrate":
        this.lines.push("k_integrate();");
        return;
      case "noise":
        this.lines.push(`k_noise(${arg(0, 1)}, ${arg(1, 1)}, ${arg(2, 1)}, ${arg(3, 1)}, ${st.index ?? 0}u);`);
        return;
      case "orbit":
        this.lines.push(`k_orbit(${arg(0, 1)}, ${arg(1, 3)});`);
        return;
      case "plane":
        this.lines.push(`k_plane(${arg(0, 1)}, ${arg(1, 1)}, ${arg(2, 1)});`);
        return;
      case "collidersStart":
      case "colliders":
        return; // JavaScript only (ADR 0251): GPU executors skip collider collision
      case "depth":
        this.lines.push(`k_depthCollide(${arg(0, 1)}, ${arg(1, 1)}, ${arg(2, 1)});`);
        return;
      case "spin":
        this.lines.push(`k_spin(${arg(0, 1)});`);
        return;
    }
  }
}

/** A stage's statements as a KSL function `name`. */
function stageFunction(name: string, stmts: readonly KStmt[]): string {
  const em = new Emitter(`${name}_`);
  for (const s of stmts) em.stmt(s);
  return `FN(void, ${name}) {\n  ${em.lines.join("\n  ")}\n}\n`;
}


/** The body every simulation shader runs for slot `k_idx`, after loading a0..a3 (and `k_spawnHere`). */
function simulationBody(kernel: KernelSystem): string {
  return /* KSL */ `
FN(void, k_run, KF spawnHere) {
  if (spawnHere > 0.5) {
    a0 = KV4(0.0, 0.0, 0.0, 0.0);
    a1 = KV4(0.0, 0.0, 0.0, 0.0);
    a2 = KV4(0.0, 0.0, 0.0, 0.0);
    a3 = KV4(0.0, 0.0, 0.0, k_seed(k_sidx, ku[${U.spawn}].w, ku[${U.misc}].y));
    k_t = 0.0;
    k_speedMod = 1.0;
    k_init();
    return;
  }
  // A rebase (ADR 0786 §3.2): a world-space particle keeps its place in the world as render space moves under it.
  if (ku[${U.flags}].z > 0.5) {
    a0 = KV4(a0.xyz - ku[${U.depth2}].yzw, a0.w);
  }
  if (a1.w < 0.0) {
    a1.w = 0.0;
    return;
  }
  if (a1.w == 0.0 || ku[${U.time}].y <= 0.0) { return; }
  k_step = ku[${U.time}].y;
  k_dies = 0.0;
  k_speedMod = 1.0;
  k_update();
  if (k_dies > 0.5) { a1.w = -a1.w; }
}
${kernel.event ? EVENT_MASK : ""}
FN(KF, k_spawnRing) {
  VAR(KF, cap) = ku[${U.spawn}].z;
  VAR(KF, rel) = k_idx - ku[${U.spawn}].x;
  rel = rel - floor(rel / cap) * cap;
  k_rel = rel;
  if (ku[${U.spawn}].y > 0.0 && rel < ku[${U.spawn}].y) { return 1.0; }
  return 0.0;
}
`;
}

/** Event spawning (needs `k_par(i, slot)` and `k_srcLife(j)`), as `JsKernel.eventMask`. Sets the parent globals. */
const EVENT_MASK = /* KSL */ `
FN(KF, k_spawnEvent) {
  VAR(KF, k) = max(1.0, ku[${U.misc}].z);
  VAR(KF, p) = floor(k_idx / k);
  if (p >= ku[${U.misc}].w) { return 0.0; }
  if (k_srcLife(KI(k_idx)) > 0.0) { return 0.0; }
  VAR(KV4, pa0) = k_par(KI(p), 0);
  VAR(KV4, pa1) = k_par(KI(p), 1);
  VAR(KV4, pa3) = k_par(KI(p), 3);
  VAR(KF, trigger) = ku[${U.flags}].x;
  VAR(KF, frame) = ku[${U.spawn}].w;
  VAR(KF, fired) = 0.0;
  if (trigger < 0.5) { if (pa1.w > 0.0 && pa0.w == 0.0) { fired = 1.0; } }
  else if (trigger < 1.5) { if (pa1.w < 0.0) { fired = 1.0; } }
  else { if (pa1.w > 0.0) { fired = 1.0; } }
  if (fired < 0.5) { return 0.0; }
  VAR(KU, salt) = 7001u;
  if (trigger > 1.5) { salt = 7001u + KU(frame); }
  if (k_rand(pa3.w, salt) >= ku[${U.event}].y) { return 0.0; }
  VAR(KF, n) = ku[${U.event}].x;
  if (trigger > 1.5) {
    VAR(KF, rate) = ku[${U.event}].z;
    n = floor(rate);
    if (k_rand(pa3.w, 9001u + KU(frame)) < rate - floor(rate)) { n = n + 1.0; }
  }
  VAR(KF, dead) = 0.0;
  for (VAR(KI, j) = KI(p * k); j < KI(k_idx); j++) {
    if (k_srcLife(j) <= 0.0) { dead = dead + 1.0; }
  }
  if (dead >= n) { return 0.0; }
  // The parent's world position and velocity (from the parent's space).
  k_hasParent = 1.0;
  k_parentPos = pa0.xyz;
  k_parentVel = pa1.xyz;
  if (ku[${U.flags}].w < 0.5) {
    k_parentPos = k_xform(pa0.xyz);
    k_parentVel = k_xformDir(pa1.xyz);
  }
  return 1.0;
}
`;


/**
 * A kernel's simulation as KSL: the globals, prelude, steps, the shape, init and update, and
 * `k_run(spawnHere)`, which runs slot `k_idx` (a0..a3 loaded, `k_rel`, `k_sidx`, `k_hasParent` set) and leaves
 * its new state in a0..a3; `k_spawnRing()` (or, with an event, `k_spawnEvent()`) says whether the slot spawns.
 * The dialect provides `k_lutAt(row, i)`; with an event `k_par(i, slot)` and `k_srcLife(j)`; with depth
 * collision `k_depthAt(x, y)`.
 */
export function kernelSimulationKsl(kernel: KernelSystem): string {
  const shapeStmt = kernel.init.find((s) => s.s === "builtin" && s.b === "shape") as Extract<KStmt, { s: "builtin" }> | undefined;
  return [
    GLOBALS,
    PRELUDE,
    STEPS,
    kernel.depth ? DEPTH_STEP_KSL : "",
    shapeKsl(shapeStmt?.shape?.type ?? "point"),
    stageFunction("k_init", kernel.init),
    stageFunction("k_update", kernel.update),
    simulationBody(kernel),
  ].join("\n");
}

/**
 * An output's drawn values as KSL: the globals, prelude and `k_outputStage()`, which sets k_oColor, k_oSize
 * and k_oTile from the particle in a0..a3 (`k_idx` set). The dialect provides `k_lutAt(row, i)`.
 */
export function kernelOutputKsl(out: KernelOutput): string {
  return `${GLOBALS}${PRELUDE}${stageFunction("k_output", out.stmts)}
FN(void, k_outputStage) {
  VAR(KF, life) = a1.w;
  k_t = 1.0;
  if (life > 0.0) { k_t = min(1.0, a0.w / life); }
  k_speedMod = 1.0;
  k_oColor = a2;
  k_oSize = a3.x;
  k_oTile = a3.z;
  k_output();
}
`;
}

