// ADR 0537: the GPU kernel shaders and the JavaScript executor in agreement, whole kernels at a time.
// kernelSteps.test.ts and kernelOps.test.ts hold each step and operator's KSL to its JavaScript; here the
// rest of the lowering is held too (expressions, stage order, spawning, death, events, the output stage):
// real particle graphs are compiled, then played by `KernelEffect` on two runs, the JavaScript executor
// and a run that executes the kernel's simulation KSL (what WGSL and GLSL compile) through the shader
// source module's JavaScript output, slot by slot like the WebGL2 texture simulation. Their states must
// agree frame by frame, and so must each output's drawn values.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compileParticleGraph } from "../scene/particleCompile";
import { compileParticleKernels } from "../scene/particleKernel";
import { KERNEL_FLOATS, LUT_SAMPLES, type KernelSystem } from "../scene/particleKernelProgram";
import { defaultBlock } from "../scene/particleBlocks";
import type { ContextKind, GraphInputValue, GraphNode, ParticleGraph, ParticleGraphSystem } from "../scene/particleGraph";
import { newGraphId, parseParticleGraph, systemTemplate } from "../scene/particleGraphFormat";
import type { EvalContext } from "../scene/particleNodes";
import { JsRun, KernelEffect, type KernelHost, type KernelRun } from "../render/particles/gpu/kernelEffect";
import { kernelOutputKsl, kernelSimulationKsl } from "../render/particles/gpu/kernelKsl";
import { shaderSource } from "../render/shaderSource/shaderSource";
import type { KslProgram, KslValue } from "../render/shaderSource/kslJs";

const vec4s = (a: ArrayLike<number>, n: number): number[][] => Array.from({ length: n }, (_, i) => [a[i * 4] ?? 0, a[i * 4 + 1] ?? 0, a[i * 4 + 2] ?? 0, a[i * 4 + 3] ?? 0]);

const ZERO: Record<string, string> = { KF: "0.0", KI: "0", KU: "0u", KB: "false", KV2: "KV2(0.0)", KV3: "KV3(0.0)", KV4: "KV4(0.0)" };

/** KSL that zeroes every `GLOBAL` of `src`, as each GPU invocation starts with them zeroed. */
function resetGlobals(src: string): string {
  return [...src.matchAll(/GLOBAL\((\w+),\s*(\w+)\)/g)].map(([, t, n]) => `  ${n} = ${ZERO[t]};`).join("\n");
}

/** What the dialect glue gives the kernel KSL: the uniforms, the look-up table, the event parent's state. */
function glue(kernel: KernelSystem, parentCapacity: number): string {
  return /* KSL */ `
UNIFORM(KV4[${kernel.uniformVec4}], ku);
UNIFORM(KV4[${Math.max(1, kernel.luts.length) * LUT_SAMPLES}], kl);
FN(KV4, k_lutAt, KI row, KI i) {
  return kl[row * ${LUT_SAMPLES} + i];
}
${
  kernel.event
    ? `UNIFORM(KV4[${parentCapacity * 4}], kp);
UNIFORM(KV4[${kernel.capacity * 4}], ksrc);
FN(KV4, k_par, KI i, KI slot) {
  return kp[i * 4 + slot];
}
FN(KF, k_srcLife, KI j) {
  return ksrc[j * 4 + 1].w;
}`
    : ""
}`;
}

/** A run that executes the simulation KSL slot by slot (the WebGL2 texture simulation's main), on f32 state. */
class KslRun implements KernelRun {
  readonly kind = "webgl2" as const;
  private state: Float32Array;
  private readonly program: KslProgram;
  private readonly values: Record<string, KslValue> = {};

  constructor(
    readonly kernel: KernelSystem,
    parentCapacity: number,
  ) {
    this.state = new Float32Array(kernel.capacity * KERNEL_FLOATS);
    const sim = kernelSimulationKsl(kernel);
    const main = /* KSL */ `
FN(void, t_slot, KV4 b0, KV4 b1, KV4 b2, KV4 b3, KF idx) {
${resetGlobals(sim)}
  a0 = b0;
  a1 = b1;
  a2 = b2;
  a3 = b3;
  k_idx = idx;
  k_rel = idx;
  k_sidx = idx;
  k_hasParent = 0.0;
  k_run(${kernel.event ? "k_spawnEvent()" : "k_spawnRing()"});
}
`;
    this.program = shaderSource(glue(kernel, parentCapacity), sim, main).js({ uniforms: this.values });
  }

  step(uniforms: Float32Array, lut: Float32Array | null, parent: KernelRun | null): void {
    const k = this.kernel;
    this.values.ku = vec4s(uniforms, k.uniformVec4);
    if (lut) this.values.kl = vec4s(lut, Math.max(1, k.luts.length) * LUT_SAMPLES);
    if (k.event) {
      const ps = parent?.cpuState?.() ?? new Float32Array(0);
      this.values.kp = vec4s(ps, ps.length / 4);
      this.values.ksrc = vec4s(this.state, k.capacity * 4);
    }
    const src = this.state;
    const dst = new Float32Array(src.length);
    const slot = this.program.fn("t_slot");
    for (let i = 0; i < k.capacity; i++) {
      const o = i * KERNEL_FLOATS;
      slot([...src.subarray(o, o + 4)], [...src.subarray(o + 4, o + 8)], [...src.subarray(o + 8, o + 12)], [...src.subarray(o + 12, o + 16)], i);
      ["a0", "a1", "a2", "a3"].forEach((g, a) => dst.set(this.program.global(g) as number[], o + a * 4));
    }
    this.state = dst;
  }

  cpuState(): Float32Array {
    return this.state;
  }
  clear(): void {
    this.state.fill(0);
  }
  dispose(): void {}
}

/** An output's drawn values through its KSL (the draw shaders' `k_outputStage`). */
function kslOutput(kernel: KernelSystem, k: number, uniforms: Float32Array, lut: Float32Array) {
  const program = shaderSource(glue({ ...kernel, event: null }, 0), kernelOutputKsl(kernel.outputs[k]), "FN(void, t_out, KV4 b0, KV4 b1, KV4 b2, KV4 b3, KF idx) {\n  a0 = b0;\n  a1 = b1;\n  a2 = b2;\n  a3 = b3;\n  k_idx = idx;\n  k_outputStage();\n}\n").js({
    uniforms: { ku: vec4s(uniforms, kernel.uniformVec4), kl: vec4s(lut, Math.max(1, kernel.luts.length) * LUT_SAMPLES) },
  });
  return (state: Float32Array, idx: number) => {
    const o = idx * KERNEL_FLOATS;
    program.fn("t_out")([...state.subarray(o, o + 4)], [...state.subarray(o + 4, o + 8)], [...state.subarray(o + 8, o + 12)], [...state.subarray(o + 12, o + 16)], idx);
    return { color: program.global("k_oColor") as number[], size: Math.max(0, program.global("k_oSize") as number), tile: program.global("k_oTile") as number };
  };
}

const ctx = (time: number): EvalContext => ({ time, deltaTime: 1 / 30, playTime: time, properties: new Map(), random: () => 0.5 });

/** A node transform that moves and turns over time, so local and world space differ. */
function world(t: number): number[] {
  const c = Math.cos(t);
  const s = Math.sin(t);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, Math.sin(t * 2) * 3, 1, t, 1];
}

/** Plays `g` on both runs for `frames`, comparing every system's state each frame and the outputs at the end. */
function expectParity(g: ParticleGraph, frames = 24): void {
  const program = compileParticleGraph(g);
  const kp = compileParticleKernels(g);
  const capacity = (k: KernelSystem) => (k.event ? kp.systems[k.event.parent].capacity : 0);
  const make = (createRun: KernelHost["createRun"]) => new KernelEffect(kp.systems, program.spawns, { executors: ["js"], createRun }, { seed: 7, random: () => 0.25 });
  const js = make((k) => new JsRun(k, { deadList: false }));
  const ksl = make((k) => new KslRun(k, capacity(k)));
  let alive = 0;
  for (let f = 0; f < frames; f++) {
    const t = f / 30;
    js.step(1 / 30, world(t), 1, [1, 1, 1, 1], ctx(t), null);
    ksl.step(1 / 30, world(t), 1, [1, 1, 1, 1], ctx(t), null);
    js.systems.forEach((sys, n) => {
      const a = sys.run.cpuState!()!;
      const b = ksl.systems[n].run.cpuState!()!;
      for (let i = 0; i < a.length; i++) {
        const tol = 2e-3 * Math.max(1, Math.abs(a[i]));
        if (!(Math.abs(a[i] - b[i]) <= tol)) expect(b[i], `frame ${f}, system ${n}, slot ${Math.floor(i / KERNEL_FLOATS)}, float ${i % KERNEL_FLOATS}`).toBe(a[i]);
        if (i % KERNEL_FLOATS === 7 && a[i] > 0) alive++;
      }
    });
  }
  expect(alive, "particles were alive to compare").toBeGreaterThan(0);
  js.systems.forEach((sys) => {
    const run = sys.run as JsRun;
    for (let k = 0; k < sys.kernel.outputs.length; k++) {
      const out = kslOutput(sys.kernel, k, sys.uniforms, sys.lut);
      for (let i = 0; i < sys.kernel.capacity; i++) {
        if (run.js.state[i * KERNEL_FLOATS + 7] <= 0) continue;
        const want = run.js.output(i, k);
        const got = out(run.js.state, i);
        want.color.forEach((v, c) => expect(got.color[c], `output ${k}, slot ${i}, colour ${c}`).toBeCloseTo(v, 3));
        expect(got.size, `output ${k}, slot ${i}, size`).toBeCloseTo(want.size, 3);
        expect(got.tile, `output ${k}, slot ${i}, tile`).toBeCloseTo(want.tile, 3);
      }
    }
  });
}

const node = (id: string, type: string, extra: Partial<GraphNode> = {}): GraphNode => ({ id, type, position: [0, 0], ...extra });

function addBlock(g: ParticleGraph, sys: ParticleGraphSystem, c: ContextKind, type: string, inputs: Record<string, GraphInputValue> = {}) {
  const b = defaultBlock(type, newGraphId(g, "b"));
  Object.assign(b.inputs, inputs);
  sys[c].blocks.push(b);
  return b;
}

function emptyGraph(): ParticleGraph {
  return { properties: [], systems: [], nodes: [], edges: [], events: [], notes: [], groups: [] };
}

function system(g: ParticleGraph, capacity = 48): ParticleGraphSystem {
  const sys = systemTemplate(g, "empty", [0, 0]);
  g.systems.push(sys);
  sys.settings.capacity = capacity;
  addBlock(g, sys, "spawn", "spawn.rate", { rate: 300 });
  addBlock(g, sys, "initialize", "init.lifetime", { lifetime: 0.4 });
  addBlock(g, sys, "initialize", "init.velocity", { speed: 2 });
  return sys;
}

const sample = (path: string) => parseParticleGraph(JSON.parse(readFileSync(new URL(`../../../samples/${path}.particles.json`, import.meta.url), "utf8"))).graph;

describe("the kernel shaders and the JavaScript executor play whole kernels alike (ADR 0537)", () => {
  for (const kind of ["simpleLoop", "burst", "trail", "gpuFountain"] as const) {
    it(`the ${kind} template`, () => {
      const g = emptyGraph();
      const sys = systemTemplate(g, kind, [0, 0]);
      sys.settings.capacity = Math.min(sys.settings.capacity ?? 64, 64);
      g.systems.push(sys);
      expectParity(g);
    });
  }

  for (const path of ["pirates/effects/bowspray", "pirates/effects/rain", "playground3d/effects/campfire"]) {
    it(`the ${path} sample`, () => {
      const g = sample(path);
      for (const s of g.systems) {
        s.settings.capacity = Math.min(s.settings.capacity ?? 64, 64);
        // Depth collision needs the scene's depth buffer: GPU executors only (the JavaScript one skips it).
        s.update.blocks = s.update.blocks.filter((b) => b.type !== "update.collisionDepth");
      }
      expectParity(g, 12);
    });
  }

  for (const shape of ["Point", "Sphere", "Hemisphere", "Cone", "Circle", "Donut", "Rectangle", "Grid"]) {
    for (const space of ["local", "world"] as const) {
      it(`every update block, ${shape} shape, ${space} space`, () => {
        const g = emptyGraph();
        const sys = system(g);
        sys.settings.space = space;
        addBlock(g, sys, "initialize", `init.position${shape}`, { mode: shape === "Grid" ? "loop" : "random", rotation: [10, 20, 30] });
        addBlock(g, sys, "initialize", "init.size");
        addBlock(g, sys, "initialize", "init.rotation");
        addBlock(g, sys, "initialize", "init.color");
        for (const b of ["update.gravity", "update.forceOverLife", "update.gravityPoint", "update.noise", "update.turbulence", "update.orbit", "update.limitSpeed", "update.speedOverLife", "update.collision"]) {
          addBlock(g, sys, "update", b);
        }
        for (const b of ["update.colorOverLife", "update.sizeOverLife", "update.rotationOverLife", "update.frameOverLife", "update.colorBySpeed", "update.sizeBySpeed"]) addBlock(g, sys, "update", b);
        expectParity(g);
      });
    }
  }

  it("per-particle operators and Set Attribute in init, update and output", () => {
    const g = emptyGraph();
    const sys = system(g);
    addBlock(g, sys, "initialize", "init.positionSphere");
    const initSize = addBlock(g, sys, "initialize", "attribute.size", { mode: "set" });
    const upVel = addBlock(g, sys, "update", "attribute.velocity", { mode: "add" });
    const outColor = addBlock(g, sys, "output", "attribute.alpha", { mode: "multiply" });
    g.nodes.push(
      node("n1", "particle.random"),
      node("n2", "particle.index"),
      node("n3", "add"),
      node("n4", "particle.ageFraction"),
      node("n5", "particle.position"),
      node("n6", "multiply", { inputs: { b: -0.5 } }),
      node("n7", "particle.speed"),
      node("n8", "particle.speed"),
    );
    g.edges.push(
      { from: "n1.out", to: "n3.a" },
      { from: "n2.out", to: "n3.b" },
      { from: "n3.out", to: `${sys.id}.${initSize.id}.value` },
      { from: "n5.out", to: "n6.a" },
      { from: "n6.out", to: `${sys.id}.${upVel.id}.value` },
      { from: "n4.out", to: `${sys.id}.${outColor.id}.value` },
    );
    expect(compileParticleKernels(g).problems).toEqual([]);
    expectParity(g);
  });

  it("particle speed read while initialising", () => {
    const g = emptyGraph();
    const sys = system(g);
    addBlock(g, sys, "update", "update.limitSpeed", { speed: 0.5, dampen: 0.5 });
    const initSize = addBlock(g, sys, "initialize", "attribute.size", { mode: "set" });
    g.nodes.push(node("s", "particle.speed"));
    g.edges.push({ from: "s.out", to: `${sys.id}.${initSize.id}.value` });
    expect(compileParticleKernels(g).problems).toEqual([]);
    expectParity(g);
  });

  for (const on of ["birth", "death", "frame"]) {
    it(`children spawned by a parent's ${on} events`, () => {
      const g = emptyGraph();
      const parent = system(g, 8);
      addBlock(g, parent, "initialize", "init.positionSphere");
      const trig = addBlock(g, parent, "update", "update.triggerEvent", { on, count: 2, rate: 30, probability: 0.8 });
      const child = systemTemplate(g, "empty", [0, 0]);
      g.systems.push(child);
      child.settings.capacity = 24;
      addBlock(g, child, "spawn", "spawn.burst", { time: 0, count: 2 });
      addBlock(g, child, "initialize", "init.lifetime", { lifetime: 0.3 });
      addBlock(g, child, "initialize", "init.velocity", { speed: 1 });
      g.events.push({ from: `${parent.id}.${trig.id}`, to: `${child.id}.start` });
      expect(compileParticleKernels(g).systems[1].event).not.toBeNull();
      expectParity(g);
    });
  }
});

describe("a rebase moves world-space particles with the render origin (ADR 0786 §3.2)", () => {
  for (const space of ["world", "local"] as const) {
    it(`${space} space: the kernel shaders and the JavaScript executor keep the particles' world place`, () => {
      const g = emptyGraph();
      const sys = systemTemplate(g, "trail", [0, 0]);
      sys.settings.capacity = 32;
      sys.settings.space = space;
      g.systems.push(sys);
      const program = compileParticleGraph(g);
      const kp = compileParticleKernels(g);
      expect(kp.systems[0]!.trail).toBeGreaterThan(0);
      const make = (createRun: KernelHost["createRun"]) => new KernelEffect(kp.systems, program.spawns, { executors: ["js"], createRun }, { seed: 7, random: () => 0.25 });
      const js = make((k) => new JsRun(k, { deadList: false }));
      const ksl = make((k) => new KslRun(k, 0));
      const still = make((k) => new JsRun(k, { deadList: false }));
      const d = [1024, 0, -2048];
      for (let f = 0; f < 24; f++) {
        const t = f / 30;
        const w = world(t);
        // From frame 10 the node's matrix arrives in the new render space.
        const moved = f >= 10 ? w.map((v, i) => (i >= 12 && i < 15 ? v - d[i - 12]! : v)) : w;
        if (f === 10) {
          js.rebase(d[0]!, d[1]!, d[2]!);
          ksl.rebase(d[0]!, d[1]!, d[2]!);
        }
        js.step(1 / 30, moved, 1, [1, 1, 1, 1], ctx(t), null);
        ksl.step(1 / 30, moved, 1, [1, 1, 1, 1], ctx(t), null);
        still.step(1 / 30, w, 1, [1, 1, 1, 1], ctx(t), null);
      }
      const a = js.systems[0]!.run.cpuState!()!, b = ksl.systems[0]!.run.cpuState!()!, c = still.systems[0]!.run.cpuState!()!;
      let alive = 0;
      for (let i = 0; i < a.length; i++) {
        const slot = Math.floor(i / KERNEL_FLOATS), field = i % KERNEL_FLOATS;
        if (c[slot * KERNEL_FLOATS + 7]! <= 0) continue;
        if (field === 7) alive++;
        // World space: positions are render space, so they read the move less; everything else is as if nothing moved.
        const want = space === "world" && field < 3 ? c[i]! - d[field]! : c[i]!;
        expect(Math.abs(a[i]! - want), `executor, slot ${slot}, float ${field}`).toBeLessThan(5e-3);
        expect(Math.abs(b[i]! - want), `kernel shader, slot ${slot}, float ${field}`).toBeLessThan(5e-3);
      }
      expect(alive).toBeGreaterThan(0);
      // The trail's points too (the JavaScript executor's history; WebGPU's kernel moves its own in place).
      const h = (js.systems[0]!.run as JsRun).js.history!, ref = (still.systems[0]!.run as JsRun).js.history!;
      for (let i = 0; i < h.length; i++) {
        const want = space === "world" && i % 4 < 3 ? ref[i]! - d[i % 4]! : ref[i]!;
        expect(Math.abs(h[i]! - want), `history ${i}`).toBeLessThan(5e-3);
      }
    });
  }
});
