// ADR 0670: particle draws cost only what they show, headless on Babylon's NullEngine (the JavaScript kernel executor,
// whose counts are exact), through the effect player and its draws: live-only instance counts and hiding, bounds
// culling (the live box, fixed bounds), cutout quads (the dot's octagon at once, a texture's polygon once its pixels
// are read back), the camera fade and screen-size cap's uniforms, and the warm-up drawing every slot. The GPU
// executors' idle rule is driven through `KernelEffect` with a run that reports what a GPU run knows.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { VertexBuffer } from "@babylonjs/core/Buffers/buffer.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EffectPlayer, EffectResources, type EffectHost } from "../render/babylon/effectPlayer";
import { KernelEffect, instancesToDraw, type KernelHost, type KernelRun } from "../render/particles/gpu/kernelEffect";
import { glslDraw, wgslDraw } from "../render/particles/gpu/kernelShader";
import { defaultBlock } from "../scene/particleBlocks";
import { compileParticleGraph } from "../scene/particleCompile";
import type { ContextKind, GraphInputValue, OutputSettings, OutputType, ParticleGraph, ParticleGraphSystem, SystemSettings } from "../scene/particleGraph";
import { newGraphId, systemTemplate } from "../scene/particleGraphFormat";
import type { KernelExecutor, KernelSystem } from "../scene/particleKernelProgram";
import type { EvalContext } from "../scene/particleNodes";

function addBlock(g: ParticleGraph, sys: ParticleGraphSystem, c: ContextKind, type: string, inputs: Record<string, GraphInputValue> = {}) {
  const b = defaultBlock(type, newGraphId(g, "b"));
  Object.assign(b.inputs, inputs);
  sys[c].blocks.push(b);
  return b;
}

interface Spec {
  capacity?: number;
  /** Particles a second (default 60), or a burst of this many at the start (one-shot). */
  rate?: number;
  burst?: number;
  lifetime?: number;
  size?: number;
  speed?: number;
  type?: OutputType;
  output?: Partial<OutputSettings>;
  system?: Partial<SystemSettings>;
}

function graph(spec: Spec = {}): ParticleGraph {
  const g: ParticleGraph = { properties: [], systems: [], nodes: [], edges: [], events: [], notes: [], groups: [] };
  const sys = systemTemplate(g, "empty", [0, 0]);
  g.systems.push(sys);
  Object.assign(sys.settings, { capacity: spec.capacity ?? 64, simulation: "cpu" }, spec.system ?? {});
  if (spec.burst) {
    sys.spawn.settings.looping = false;
    sys.spawn.settings.duration = 0.05;
    addBlock(g, sys, "spawn", "spawn.burst", { time: 0, count: spec.burst });
  } else addBlock(g, sys, "spawn", "spawn.rate", { rate: spec.rate ?? 60 });
  addBlock(g, sys, "initialize", "init.lifetime", { lifetime: spec.lifetime ?? 1 });
  addBlock(g, sys, "initialize", "init.size", { size: spec.size ?? 1 });
  if (spec.speed) addBlock(g, sys, "initialize", "init.velocity", { speed: spec.speed });
  sys.output.type = spec.type ?? "quad";
  Object.assign(sys.output.settings, spec.output ?? {});
  return g;
}

describe("particle draws cost only what they show (ADR 0670)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let resources: EffectResources;
  let players: EffectPlayer[];

  const play = (g: ParticleGraph, host: Partial<EffectHost> = {}, state: "playing" | "stopped" = "playing") => {
    resources ??= new EffectResources({ scene, texture: () => Promise.reject(new Error("no textures here")), ...host }, () => {});
    const p = new EffectPlayer(resources, compileParticleGraph(g), { name: "fx", state });
    expect(p.build()).toBe(true);
    players.push(p);
    return p;
  };
  const meshOf = (p: EffectPlayer, i = 0) => p.draws[i].meshes[0] as Mesh;
  const steps = (p: EffectPlayer, n: number, dt = 1 / 60, world?: ArrayLike<number>) => {
    for (let i = 0; i < n; i++) p.step(dt, world);
  };

  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    players = [];
    resources = undefined as unknown as EffectResources;
  });

  afterEach(() => {
    for (const p of players) p.dispose();
    resources?.dispose();
    scene.dispose();
    engine.dispose();
  });

  describe("live-only draws (§2)", () => {
    it("draws one past the highest live slot, not the capacity", () => {
      const p = play(graph({ capacity: 500, rate: 60, lifetime: 10 }));
      steps(p, 30);
      expect(p.count).toBe(30);
      // The dead list hands out the lowest free slots first: 30 alive in slots 0–29.
      expect(meshOf(p).forcedInstanceCount).toBe(30);
      expect(meshOf(p).isVisible).toBe(true);
    });

    it("hides a finished burst's draw (as the water's pooled players finish), and shows it again on a restart", () => {
      const p = play(graph({ burst: 20, lifetime: 0.2 }));
      steps(p, 2);
      expect(p.count).toBe(20);
      expect(meshOf(p).isVisible).toBe(true);
      expect(meshOf(p).forcedInstanceCount).toBe(20);
      steps(p, 30);
      expect(p.alive).toBe(false);
      expect(meshOf(p).isVisible).toBe(false);
      // Hidden, the mesh isn't drawn at all.
      new FreeCamera("cam", new Vector3(0, 0, -10), scene);
      scene.render();
      expect(scene.getActiveMeshes().data.slice(0, scene.getActiveMeshes().length)).not.toContain(meshOf(p));
      p.restart();
      steps(p, 1);
      expect(meshOf(p).isVisible).toBe(true);
    });

    it("keeps a stopped effect's draw hidden while nothing lives, and the warm-up draws every slot, shown", () => {
      const p = play(graph({ capacity: 77 }), {}, "stopped");
      steps(p, 5);
      expect(meshOf(p).isVisible).toBe(false);
      const warm = new EffectPlayer(resources, compileParticleGraph(graph({ capacity: 77 })), { name: "warm" });
      players.push(warm);
      expect(warm.warm()).toBe(true);
      expect(meshOf(warm).isVisible).toBe(true);
      expect(meshOf(warm).forcedInstanceCount).toBe(77);
      expect(meshOf(warm).alwaysSelectAsActiveMesh).toBe(true);
    });

    it("hides a GPU system once it can have nothing alive: no spawn for longer than the longest lifetime", () => {
      // A run that knows what a WebGL2 run knows: no alive count, no draw count.
      const runs: KernelRun[] = [];
      const host: KernelHost = {
        executors: ["webgl2" as KernelExecutor],
        createRun: () => {
          const r: KernelRun = { kind: "webgl2", step() {}, clear() {}, dispose() {}, alive: null };
          runs.push(r);
          return r;
        },
      };
      const program = compileParticleGraph(graph({ capacity: 40, burst: 10, lifetime: 0.5 }));
      const fx = new KernelEffect(program.kernels.systems, program.spawns, host);
      const s = fx.systems[0];
      const ctx: EvalContext = { time: 0, deltaTime: 0, playTime: 0, properties: new Map(), random: () => 0.5 };
      fx.step(1 / 60, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 1, [1, 1, 1, 1], ctx, undefined);
      expect(instancesToDraw(s)).toBe(40);
      for (let i = 0; i < 25; i++) fx.step(1 / 60, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 1, [1, 1, 1, 1], ctx, undefined);
      expect(instancesToDraw(s)).toBe(40); // 0.42 s: the burst may still live
      for (let i = 0; i < 10; i++) fx.step(1 / 60, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 1, [1, 1, 1, 1], ctx, undefined);
      expect(instancesToDraw(s)).toBe(0); // past 0.5 s with nothing spawned
      // An open lifetime (Set Attribute writes it) is never judged by Set Lifetime's value.
      const open = compileParticleGraph(graph({ capacity: 40, burst: 10, lifetime: 0.5 }));
      open.spawns[0].lifetimeOpen = true;
      const fx2 = new KernelEffect(open.kernels.systems, open.spawns, host);
      for (let i = 0; i < 120; i++) fx2.step(1 / 60, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 1, [1, 1, 1, 1], ctx, undefined);
      expect(instancesToDraw(fx2.systems[0])).toBe(40);
      expect(runs.length).toBe(2);
    });

    it("hides a GPU system with an alive count (WebGPU's dead list) once it reads 0 and nothing spawned for a few steps", () => {
      let alive: number | null = null;
      const host: KernelHost = { executors: ["webgpu" as KernelExecutor], createRun: () => ({ kind: "webgpu", step() {}, clear() {}, dispose() {}, get alive() { return alive; } }) };
      const program = compileParticleGraph(graph({ capacity: 40, burst: 10, lifetime: 100 }));
      const fx = new KernelEffect(program.kernels.systems, program.spawns, host);
      const ctx: EvalContext = { time: 0, deltaTime: 0, playTime: 0, properties: new Map(), random: () => 0.5 };
      const step = () => fx.step(1 / 60, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 1, [1, 1, 1, 1], ctx, undefined);
      step();
      alive = 0; // the count lags: it reads 0 the step after the burst
      step();
      expect(instancesToDraw(fx.systems[0])).toBe(40);
      alive = 10;
      for (let i = 0; i < 10; i++) step();
      expect(instancesToDraw(fx.systems[0])).toBe(40);
      alive = 0; // all died (long before their lifetime: the count, not the lifetime, decides)
      for (let i = 0; i < 3; i++) step();
      expect(instancesToDraw(fx.systems[0])).toBe(40);
      step();
      expect(instancesToDraw(fx.systems[0])).toBe(0);
    });
  });

  describe("bounds culling (§3)", () => {
    const active = () => {
      scene.render();
      const a = scene.getActiveMeshes();
      return a.data.slice(0, a.length);
    };

    it("culls a JavaScript system by its live particles' box, padded by their size", () => {
      const cam = new FreeCamera("cam", new Vector3(0, 0, -10), scene);
      cam.setTarget(Vector3.Zero());
      scene.activeCamera = cam;
      const p = play(graph({ capacity: 50, rate: 60, lifetime: 10, size: 2 }));
      steps(p, 10);
      const m = meshOf(p);
      expect(m.alwaysSelectAsActiveMesh).toBe(false);
      const box = m.getBoundingInfo().boundingBox;
      // Every particle sits at the origin (a point shape, no velocity): the box is the quad's reach, √½ × size 2.
      expect(box.minimumWorld.x).toBeCloseTo(-Math.SQRT2, 3);
      expect(box.maximumWorld.y).toBeCloseTo(Math.SQRT2, 3);
      expect(active()).toContain(m);
      cam.setTarget(new Vector3(0, 0, -20)); // looking away
      expect(active()).not.toContain(m);
    });

    it("places a local system's box with the node's matrix", () => {
      const p = play(graph({ capacity: 50, rate: 60, lifetime: 10, size: 1, system: { space: "local" } }));
      steps(p, 5, 1 / 60, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 100, 0, 0, 1]);
      const box = meshOf(p).getBoundingInfo().boundingBox;
      expect(box.centerWorld.x).toBeCloseTo(100, 3);
    });

    it.each(["local", "world"] as const)("culls by fixed bounds around its node, in %s space", (space) => {
      const p = play(graph({ capacity: 50, rate: 60, lifetime: 10, system: { space, bounds: { center: [0, 1, 0], size: [4, 2, 6] } } }));
      steps(p, 5, 1 / 60, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1]);
      const m = meshOf(p);
      expect(m.alwaysSelectAsActiveMesh).toBe(false);
      const box = m.getBoundingInfo().boundingBox;
      expect([box.minimumWorld.x, box.minimumWorld.y, box.minimumWorld.z]).toEqual([8, 0, -3]);
      expect([box.maximumWorld.x, box.maximumWorld.y, box.maximumWorld.z]).toEqual([12, 2, 3]);
    });

    it("leaves a trail output unculled in auto (its history trails behind the live box)", () => {
      const p = play(graph({ capacity: 20, rate: 30, lifetime: 2, type: "trail", output: { trailLength: 8 } }));
      steps(p, 10);
      expect(meshOf(p).alwaysSelectAsActiveMesh).toBe(true);
      expect(meshOf(p).forcedInstanceCount).toBe(5);
    });
  });

  describe("cutout quads (§1)", () => {
    const vertices = (m: Mesh) => m.getVerticesData(VertexBuffer.PositionKind)!;
    const uvs = (m: Mesh) => m.getVerticesData(VertexBuffer.UVKind)!;

    it("draws the dot as its octagon at once, positions at uv − 0.5", () => {
      const p = play(graph());
      const m = meshOf(p);
      expect(m.getTotalVertices()).toBe(8);
      const pos = vertices(m);
      const uv = uvs(m);
      for (let i = 0; i < 8; i++) {
        expect(pos[i * 3]).toBeCloseTo(uv[i * 2] - 0.5, 6);
        expect(pos[i * 3 + 1]).toBeCloseTo(uv[i * 2 + 1] - 0.5, 6);
      }
      expect(m.getTotalIndices()).toBe(18); // a fan of six triangles
    });

    it("draws the full quad when cutout is off, at four vertices when asked, and for meshes and trails as before", () => {
      expect(meshOf(play(graph({ output: { cutout: "off" } }))).getTotalVertices()).toBe(4);
      expect(meshOf(play(graph({ output: { cutoutVertices: 4 } }))).getTotalVertices()).toBe(4);
      expect(meshOf(play(graph({ type: "mesh" }))).getTotalVertices()).toBe(24); // the unit cube, as before
      expect(meshOf(play(graph({ type: "trail", output: { trailLength: 6 } }))).getTotalVertices()).toBe(12);
    });

    it("fits a texture's polygon once its pixels are read back, swapping the geometry in place", async () => {
      // A 32² texture opaque only in a centred 8² square: the polygon is that square, grown half a texel.
      const data = new Uint8Array(32 * 32 * 4);
      for (let y = 12; y < 20; y++) for (let x = 12; x < 20; x++) data[(y * 32 + x) * 4 + 3] = 255;
      let reads = 0;
      class Readable extends RawTexture {
        override readPixels(): Promise<ArrayBufferView> {
          reads++;
          return Promise.resolve(data);
        }
      }
      const tex = new Readable(data, 32, 32, Constants.TEXTUREFORMAT_RGBA, scene);
      const host = { texture: () => Promise.resolve(tex) };
      resources = new EffectResources({ scene, ...host }, () => {});
      await resources.preload(compileParticleGraph(graph({ output: { texture: "smoke.png" } })));
      const p = play(graph({ output: { texture: "smoke.png" } }));
      const second = play(graph({ output: { texture: "smoke.png" } }));
      const before = meshOf(p);
      expect(before.getTotalVertices()).toBe(4); // the full quad while the pixels come back
      await new Promise((r) => setTimeout(r, 0));
      steps(p, 1);
      steps(second, 1);
      const m = meshOf(p);
      expect(m.getTotalVertices()).toBe(4);
      const uv = uvs(m);
      const us = [uv[0], uv[2], uv[4], uv[6]];
      expect(Math.min(...us)).toBeCloseTo(11.5 / 32, 6);
      expect(Math.max(...us)).toBeCloseTo(20.5 / 32, 6);
      expect(meshOf(second).getTotalVertices()).toBe(4);
      expect(reads).toBe(1); // read once per texture
      expect(meshOf(p)).toBe(before); // the same draw: nothing was rebuilt
    });
  });

  describe("camera fade and the screen-size cap (§4, §5)", () => {
    it("carries both into every draw shader's vertex stage", () => {
      const program = compileParticleGraph(graph({ output: { cameraFade: [0.5, 3], maxScreenSize: 0.4 } }));
      const k = program.kernels.systems[0] as KernelSystem;
      expect(k.outputs[0].settings).toMatchObject({ cameraFade: [0.5, 3], maxScreenSize: 0.4 });
      for (const shaders of [glslDraw(k, 0), wgslDraw(k, 0)]) {
        expect(shaders.vertex).toContain("kdraw4");
        expect(shaders.vertex).toContain("k_drawLimit(");
      }
    });

    it("sets the fade, the cap and the camera's projection scale as the draw's limits", () => {
      const cam = new FreeCamera("cam", new Vector3(0, 0, -10), scene);
      scene.activeCamera = cam;
      const p = play(graph({ output: { cameraFade: [0.5, 3], maxScreenSize: 0.4 } }));
      steps(p, 2);
      const mat = meshOf(p).material!;
      // What the draw sets for its shader (read back through the material's serialised uniforms).
      const limits = (mat.serialize() as { vectors4: Record<string, number[]> }).vectors4.kdraw4;
      expect(limits[0]).toBe(0.5);
      expect(limits[1]).toBe(3);
      expect(limits[2]).toBeCloseTo(0.4, 6);
      expect(limits[3]).toBeCloseTo(cam.getProjectionMatrix().m[5], 6);
    });
  });
});
