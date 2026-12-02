// ADR 0094, 0251: kernel particle systems in the World player (render/babylon/particles.ts), every
// system of them, on Babylon's NullEngine, where the only executor is JavaScript. The GPU executors are compared with it in a
// browser (`npm run bench:particles`).
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BabylonParticles } from "../render/babylon/particles";
import { kernelExecutors } from "../render/babylon/gpuParticles";
import { ParticleSystem } from "../render/components";
import { defaultBlock } from "../scene/particleBlocks";
import type { ContextKind, GraphInputValue, ParticleGraph, ParticleGraphSystem } from "../scene/particleGraph";
import { newGraphId, systemTemplate, formatParticleGraph } from "../scene/particleGraphFormat";

/** A graph as its file's JSON object. */
const graphJSON = (graph: ParticleGraph): Record<string, unknown> => JSON.parse(formatParticleGraph(graph));

function fakeSystem(graph: ParticleGraph, over: Partial<ParticleSystem> = {}) {
  const c = new ParticleSystem();
  // In a World the node and its activity come from the scene; here the player only reads the node's name.
  const { node = { name: "Fx" }, ...fields } = over as Record<string, unknown>;
  Object.defineProperties(c, { node: { value: node }, isActiveAndEnabled: { value: true } });
  return Object.assign(c, { embeddedEffect: graphJSON(graph), seed: 3 }, fields);
}

function addBlock(g: ParticleGraph, sys: ParticleGraphSystem, c: ContextKind, type: string, inputs: Record<string, GraphInputValue> = {}) {
  const b = defaultBlock(type, newGraphId(g, "b"));
  Object.assign(b.inputs, inputs);
  sys[c].blocks.push(b);
  return b;
}

function graph(simulation?: "auto" | "cpu" | "gpu", outputs = 1): ParticleGraph {
  const g: ParticleGraph = { properties: [], systems: [], nodes: [], edges: [], events: [], notes: [], groups: [] };
  const sys = systemTemplate(g, "empty", [0, 0]);
  g.systems.push(sys);
  if (simulation) sys.settings.simulation = simulation;
  sys.settings.capacity = 100;
  addBlock(g, sys, "spawn", "spawn.rate", { rate: 60 });
  addBlock(g, sys, "initialize", "init.lifetime", { lifetime: 1 });
  for (let i = 1; i < outputs; i++) sys.extraOutputs = [...(sys.extraOutputs ?? []), { type: "quad", settings: { ...sys.output.settings }, blocks: [] }];
  return g;
}

describe("kernel particle systems in the World player (ADR 0094)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let players: BabylonParticles[];

  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    const camera = new TargetCamera("camera", new Vector3(0, 0, 10), scene);
    camera.setTarget(Vector3.Zero());
    scene.activeCamera = camera;
    players = [];
  });

  afterEach(() => {
    for (const p of players) p.dispose();
    scene.dispose();
    engine.dispose();
  });

  function make() {
    const p = new BabylonParticles({
      scene,
      particlePreview: () => null,
      worldMatrix: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      texture: () => Promise.reject(new Error("no textures")),
      tierScale: () => 1,
    });
    players.push(p);
    return p;
  }
  /** The meshes drawing `node`'s effect (each kernel output draws one). */
  const meshesOf = (node: string) => scene.meshes.filter((m) => m.name.startsWith(`particles:${node}:`)) as Mesh[];
  const frames = (p: BabylonParticles, c: ParticleSystem, n: number, dt = 1 / 60) => {
    for (let i = 0; i < n; i++) p.sync([c], dt, dt);
  };

  it("has only the JavaScript executor on a NullEngine", () => {
    expect(kernelExecutors(engine)).toEqual(["js"]);
  });

  it("runs plain, cpu and gpu systems on a kernel executor, with one draw per output (ADR 0251)", () => {
    const p = make();
    const plain = fakeSystem(graph());
    const cpu = fakeSystem(graph("cpu"), { node: { name: "Cpu" } } as Partial<ParticleSystem>);
    const gpu = fakeSystem(graph("gpu", 2), { node: { name: "Gpu" } } as Partial<ParticleSystem>);
    p.sync([plain, cpu, gpu], 1 / 60, 1 / 60);
    // No Babylon particle systems: each output draws an instanced mesh.
    expect(scene.particleSystems).toHaveLength(0);
    expect(meshesOf("Fx")).toHaveLength(1);
    expect(meshesOf("Cpu")).toHaveLength(1);
    const meshes = meshesOf("Gpu");
    expect(meshes).toHaveLength(2);
    for (const m of [...meshes, ...meshesOf("Fx"), ...meshesOf("Cpu")]) {
      expect(m.forcedInstanceCount).toBe(1); // live-only draws (ADR 0670): one past the highest live slot, not the capacity
      expect(m.material).toBeInstanceOf(ShaderMaterial);
      expect(m.alwaysSelectAsActiveMesh).toBe(false); // culled by the live particles' box (ADR 0670)
    }
    expect(p.state()).toMatchObject({ systems: 3, emitters: 3, batches: 4 });
    // The variant report finds the system a kernel output's mesh draws for.
    expect(p.ownerOf(meshes[1])).toBe(gpu);
    expect(p.ownerOf(meshesOf("Cpu")[0])).toBe(cpu);
    // A "cpu" system spawns and counts exactly, on the JavaScript executor.
    frames(p, cpu, 30);
    expect(cpu.particleCount).toBe(31); // one a frame at 60 a second: the first sync and 30 more
  });

  it("spawns, counts (estimated) and finishes kernel systems through the component's state", () => {
    const p = make();
    const g = graph("gpu");
    g.systems[0].spawn.settings.looping = false;
    g.systems[0].spawn.settings.duration = 0.5;
    const c = fakeSystem(g);
    frames(p, c, 20);
    expect(c.particleCount).toBeGreaterThan(15);
    expect(c.isPlaying).toBe(true);
    frames(p, c, 20);
    expect(c.isPlaying).toBe(false); // the cycle ended
    expect(c.isAlive).toBe(true); // particles still live
    frames(p, c, 120);
    expect(c.isAlive).toBe(false);
    expect(c.particleCount).toBe(0);
  });

  it("stops and clears kernel systems by command", () => {
    const p = make();
    const c = fakeSystem(graph("gpu"));
    frames(p, c, 10);
    expect(c.particleCount).toBeGreaterThan(0);
    c.stop({ clear: true });
    frames(p, c, 1);
    expect(c.isPlaying).toBe(false);
    expect(c.particleCount).toBe(0);
    expect(c.isAlive).toBe(false); // not emitting, nothing left
  });

  it("reports nothing for several outputs, whichever executor a system asks for", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const p = make();
    p.sync([fakeSystem(graph("gpu", 2))], 1 / 60, 1 / 60);
    p.sync([fakeSystem(graph("cpu", 2))], 1 / 60, 1 / 60);
    expect(warn).not.toHaveBeenCalled();
    expect(meshesOf("Fx")).toHaveLength(2);
    warn.mockRestore();
  });

  it("soft outputs read a scene depth: the depth renderer on scenes no frame graph draws (ADR 0096)", () => {
    const p = make();
    const g = graph("gpu");
    g.systems[0].output.settings.softness = 0.5;
    const c = fakeSystem(g);
    frames(p, c, 2);
    const d = meshesOf("Fx")[0];
    expect(d.material!.getActiveTextures().length).toBeGreaterThan(0);
    // A depth renderer draws into a render target the scene lists by its name.
    const depthMaps = () => scene.textures.filter((t) => t.name === "DepthRenderer");
    expect(depthMaps()).toHaveLength(1);
    p.dispose();
    expect(depthMaps()).toHaveLength(0);
  });

  it("uploads the JavaScript executor's state once a frame however many steps ran, and not while nothing lives", () => {
    const uploads = vi.spyOn(engine, "updateRawTexture");
    const p = make();
    // A looping system with prewarm steps its whole 2 s loop in its first frame (60 steps): its spawn frame
    // uploaded the four state textures after each of them (a fog cloud's release in the pirates sample).
    const g = graph("cpu");
    Object.assign(g.systems[0].spawn.settings, { looping: true, duration: 2, prewarm: true });
    const c = fakeSystem(g);
    frames(p, c, 1);
    expect(c.particleCount).toBeGreaterThan(50);
    const first = uploads.mock.calls.length;
    expect(first).toBeLessThan(15); // made and filled once (four planes and the curves), not 4 × 60
    frames(p, c, 3);
    expect(uploads.mock.calls.length - first).toBe(12); // four planes a frame
    // An emitter with nothing alive (a ship's bow spray while it sails slowly) uploads nothing more.
    const idle = fakeSystem(graph("cpu"), { node: { name: "Idle" }, emissionScale: 0 } as Partial<ParticleSystem>);
    frames(p, idle, 2);
    const before = uploads.mock.calls.length;
    frames(p, idle, 10);
    expect(uploads.mock.calls.length).toBe(before);
    expect(idle.particleCount).toBe(0);
  });

  it("disposes kernel draws with the system", () => {
    const p = make();
    const c = fakeSystem(graph("gpu"));
    frames(p, c, 2);
    const [mesh] = meshesOf("Fx");
    p.release(c);
    expect(mesh.isDisposed()).toBe(true);
  });
});
