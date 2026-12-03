// ADR 0675: the Volumetric Fog particle output. Its format (density and falloff, defaults not written, bad values
// warned), its compile (a kernel output that draws nothing), its bounds (the live box padded by the sphere's radius), the
// spheres an effect feeds the scene's volumetric fog through the `VolumetricMediaSource` port (on NullEngine, on the
// JavaScript executor: positions, radius, colour, density × alpha; nothing while hidden, paused or culled; the source
// removed on dispose), the development message while volumetric fog is off, and the GPU executors' sphere copy shader.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EffectPlayer, EffectResources } from "../render/babylon/effectPlayer";
import { BabylonFrame } from "../render/babylon/frameGraph";
import { BabylonParticles } from "../render/babylon/particles";
import * as volumetricFog from "../render/babylon/volumetricFog";
import { FogMediaBuilder } from "../render/babylon/fogMedia";
import type { VolumetricGpuSystem, VolumetricMediaSource } from "../render/babylon/volumetricFog";
import { fogSphereSamplers, fogSphereShader } from "../render/particles/gpu/kernelShader";
import { outputBox } from "../render/particles/particleBounds";
import { ParticleSystem } from "../render/components";
import { SphereList, SPHERE_STRIDE } from "../render/volumetricGrid";
import { AMBIENT_EFFECT_TYPE } from "../scene/effectType";
import { defaultBlock } from "../scene/particleBlocks";
import { compileParticleGraph } from "../scene/particleCompile";
import { outputCutout, outputDraws, outputHalfRes, type ContextKind, type GraphInputValue, type ParticleGraph, type ParticleGraphSystem } from "../scene/particleGraph";
import { defaultParticleGraph, formatParticleGraph, newGraphId, parseParticleGraph, systemTemplate } from "../scene/particleGraphFormat";
import { compileParticleKernels } from "../scene/particleKernel";

function addBlock(g: ParticleGraph, sys: ParticleGraphSystem, c: ContextKind, type: string, inputs: Record<string, GraphInputValue> = {}): void {
  const b = defaultBlock(type, newGraphId(g, "b"));
  Object.assign(b.inputs, inputs);
  sys[c].blocks.push(b);
}

/** A graph of one system: a burst of `count` still particles of size 2, red at half alpha, through a Volumetric Fog output. */
function fogGraph(opts: { count?: number; space?: "world" | "local"; density?: number; falloff?: number; capacity?: number } = {}): ParticleGraph {
  const g: ParticleGraph = { properties: [], systems: [], nodes: [], edges: [], events: [], notes: [], groups: [] };
  const sys = systemTemplate(g, "empty", [0, 0]);
  g.systems.push(sys);
  sys.settings.capacity = opts.capacity ?? 8;
  sys.settings.space = opts.space ?? "world";
  sys.settings.simulation = "cpu";
  sys.spawn.settings = { duration: 1, looping: false, startDelay: 0, prewarm: false };
  sys.output.type = "volumetricFog";
  if (opts.density !== undefined) sys.output.settings.density = opts.density;
  if (opts.falloff !== undefined) sys.output.settings.falloff = opts.falloff;
  addBlock(g, sys, "spawn", "spawn.burst", { time: 0, count: opts.count ?? 3 });
  addBlock(g, sys, "initialize", "init.lifetime", { lifetime: 10 });
  addBlock(g, sys, "initialize", "init.positionPoint");
  addBlock(g, sys, "initialize", "init.velocity", { speed: 0 });
  addBlock(g, sys, "initialize", "init.size", { size: 2 });
  addBlock(g, sys, "initialize", "init.color", { color: "#ff000080" });
  return g;
}

const translate = (x: number, y: number, z: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];

/** The spheres in `list` as objects. */
function spheresOf(list: SphereList) {
  const out = [];
  for (let i = 0; i < list.count; i++) {
    const d = list.data.subarray(i * SPHERE_STRIDE, i * SPHERE_STRIDE + SPHERE_STRIDE);
    out.push({ center: [d[0], d[1], d[2]], radius: d[3], color: [d[4], d[5], d[6]], density: d[7], falloff: d[8] });
  }
  return out;
}

describe("the Volumetric Fog output's format and compile (ADR 0675)", () => {
  it("reads density and falloff, writing no defaults and warning about bad values", () => {
    const g = defaultParticleGraph();
    const json = JSON.parse(formatParticleGraph(g));
    json.systems[0].output.type = "volumetricFog";
    Object.assign(json.systems[0].output.settings, { density: 0.3, falloff: 2.5 });
    const r = parseParticleGraph(json, "x");
    expect(r.problems).toEqual([]);
    expect(r.graph.systems[0].output.type).toBe("volumetricFog");
    expect(r.graph.systems[0].output.settings).toMatchObject({ density: 0.3, falloff: 2.5 });
    expect(parseParticleGraph(JSON.parse(formatParticleGraph(r.graph)), "x").graph).toEqual(r.graph);
    // Defaults read back as absent, and aren't written.
    Object.assign(json.systems[0].output.settings, { density: 1, falloff: 1 });
    const d = parseParticleGraph(json, "x");
    expect(d.problems).toEqual([]);
    for (const key of ["density", "falloff"]) expect(key in d.graph.systems[0].output.settings).toBe(false);
    const written = JSON.parse(formatParticleGraph(d.graph)).systems[0].output.settings;
    for (const key of ["density", "falloff"]) expect(key in written).toBe(false);
    // Bad values warn at their path and fall back; negative ones clamp to 0.
    Object.assign(json.systems[0].output.settings, { density: "thick", falloff: null });
    const bad = parseParticleGraph(json, "x");
    expect(bad.problems.map((p) => p.at)).toEqual(expect.arrayContaining(["s1.output.settings.density", "s1.output.settings.falloff"]));
    expect("density" in bad.graph.systems[0].output.settings).toBe(false);
    Object.assign(json.systems[0].output.settings, { density: -2, falloff: -1 });
    expect(parseParticleGraph(json, "x").graph.systems[0].output.settings).toMatchObject({ density: 0, falloff: 0 });
  });

  it("compiles to a kernel output of its own that draws nothing, with no cutout or half resolution", () => {
    const g = fogGraph({ density: 0.5 });
    g.systems[0].output.settings.resolution = "half";
    const k = compileParticleKernels(g);
    expect(k.problems).toEqual([]);
    const out = k.systems[0].outputs[0];
    expect(out.type).toBe("volumetricFog");
    expect(out.settings.density).toBe(0.5);
    expect(outputDraws(out.type)).toBe(false);
    expect(outputDraws("quad")).toBe(true);
    expect(outputCutout(out.type, out.settings)).toBeNull();
    expect(outputHalfRes(out.type, out.settings)).toBe(false);
  });

  it("is bounded by the live box padded by the sphere's radius, half the size (ADR 0670 §3)", () => {
    const kernel = compileParticleKernels(fogGraph()).systems[0];
    const box = outputBox(kernel, 0, translate(0, 0, 0), { min: [0, 0, 0], max: [1, 1, 1], speed: 0, size: 4 });
    expect(box).toEqual({ min: [-2, -2, -2], max: [3, 3, 3] });
  });

  it("has a template in the create menu", () => {
    const g = defaultParticleGraph();
    const sys = systemTemplate(g, "volumetricFog", [0, 0]);
    expect(sys.output.type).toBe("volumetricFog");
    expect(compileParticleKernels({ ...g, systems: [sys] }).problems).toEqual([]);
  });
});

describe("Volumetric Fog outputs feed the scene's volumetric fog (ADR 0675)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let warnings: string[];
  let sources: VolumetricMediaSource[];
  let removed: number;
  let spy: ReturnType<typeof vi.spyOn>;
  let camera: TargetCamera;

  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    camera = new TargetCamera("camera", new Vector3(0, 0, 0), scene);
    camera.setTarget(new Vector3(0, 0, 1));
    scene.activeCamera = camera;
    warnings = [];
    sources = [];
    removed = 0;
    const original = volumetricFog.addVolumetricMediaSource;
    spy = vi.spyOn(volumetricFog, "addVolumetricMediaSource").mockImplementation((s, source) => {
      sources.push(source);
      const off = original(s, source);
      return () => {
        removed++;
        off();
      };
    });
  });
  afterEach(() => {
    spy.mockRestore();
    scene.dispose();
    engine.dispose();
  });

  const resourcesFor = () => new EffectResources({ scene, texture: () => Promise.reject(new Error("no textures here")) }, (m) => warnings.push(m));
  const gather = () => {
    const list = new SphereList();
    const gpu: VolumetricGpuSystem[] = [];
    for (const s of sources) {
      s.spheres(list, camera);
      s.gpuSystems?.(gpu, camera);
    }
    return { spheres: spheresOf(list), gpu };
  };

  it("pushes each live particle as a sphere (centre, radius half the size, linear colour, density × alpha, falloff) and draws nothing", () => {
    const res = resourcesFor();
    const player = new EffectPlayer(res, compileParticleGraph(fogGraph({ density: 2, falloff: 3 })), { name: "fx" });
    expect(player.build()).toBe(true);
    expect(player.draws).toEqual([]);
    expect(sources).toHaveLength(1);
    player.step(1 / 60, translate(5, 1, 2));
    expect(player.count).toBe(3);
    const { spheres, gpu } = gather();
    expect(gpu).toEqual([]);
    expect(spheres).toHaveLength(3);
    for (const s of spheres) {
      expect(s.center[0]).toBeCloseTo(5, 4);
      expect(s.center[1]).toBeCloseTo(1, 4);
      expect(s.center[2]).toBeCloseTo(2, 4);
      expect(s.radius).toBeCloseTo(1, 5);
      expect(s.color[0]).toBeCloseTo(1, 4);
      expect(s.color[1]).toBeCloseTo(0, 4);
      expect(s.density).toBeCloseTo(2 * (128 / 255), 3);
      expect(s.falloff).toBe(3);
    }
    // Counts as alive for culling: its bounds are the live box padded by the radius.
    const b = player.worldBounds(translate(5, 1, 2))!;
    expect(b.min[0]).toBeCloseTo(4, 4);
    expect(b.max[0]).toBeCloseTo(6, 4);
    expect(scene.meshes.filter((m) => m.name.startsWith("fx:"))).toEqual([]);
    player.dispose();
    expect(removed).toBe(1);
    expect(gather().spheres).toEqual([]);
    res.dispose();
  });

  it("places a local-space system's particles by the node's matrix", () => {
    const res = resourcesFor();
    const player = new EffectPlayer(res, compileParticleGraph(fogGraph({ space: "local", count: 1 })), { name: "fx" });
    player.build();
    player.step(1 / 60, translate(-3, 4, 7));
    const [s] = gather().spheres;
    expect(s.center.map((v) => Math.round(v * 1000) / 1000)).toEqual([-3, 4, 7]);
    res.dispose();
    expect(removed).toBe(1);
  });

  it("feeds nothing while its draws are hidden or it doesn't feed the fog (culled, previewed away)", () => {
    const res = resourcesFor();
    const player = new EffectPlayer(res, compileParticleGraph(fogGraph()), { name: "fx" });
    player.build();
    player.step(1 / 60);
    expect(gather().spheres).toHaveLength(3);
    player.visible = false;
    expect(gather().spheres).toEqual([]);
    player.visible = true;
    player.feedsFog = false;
    expect(gather().spheres).toEqual([]);
    player.feedsFog = true;
    expect(gather().spheres).toHaveLength(3);
    res.dispose();
  });

  it("registers one source a scene however many effects feed it, and removes it with the last", () => {
    const res = resourcesFor();
    const a = new EffectPlayer(res, compileParticleGraph(fogGraph({ count: 1 })), { name: "a" });
    const b = new EffectPlayer(res, compileParticleGraph(fogGraph({ count: 2 })), { name: "b" });
    a.build();
    b.build();
    a.step(1 / 60);
    b.step(1 / 60);
    expect(sources).toHaveLength(1);
    expect(gather().spheres).toHaveLength(3);
    a.dispose();
    expect(removed).toBe(0);
    expect(gather().spheres).toHaveLength(2);
    b.dispose();
    expect(removed).toBe(1);
    res.dispose();
  });

  it("feeds nothing from a ParticleSystem its effect type pauses (ADR 0671)", () => {
    const players = new BabylonParticles({
      scene,
      particlePreview: () => null,
      worldMatrix: (c) => (c.node.name === "Far" ? translate(0, 0, 100) : translate(0, 0, 50)),
      texture: () => Promise.reject(new Error("no textures here")),
      tierScale: () => 1,
      particleQuality: () => "low", // the ambient type's low level pauses beyond 80 m
    });
    const graph = fogGraph();
    graph.systems[0].spawn.settings.looping = true;
    const system = (name: string) => {
      const c = new ParticleSystem();
      Object.defineProperties(c, { node: { value: { name } }, isActiveAndEnabled: { value: true } });
      return Object.assign(c, { embeddedEffect: JSON.parse(formatParticleGraph(graph)), effectType: AMBIENT_EFFECT_TYPE });
    };
    const near = system("Near");
    for (let i = 0; i < 5; i++) players.sync([near], 1 / 30, 1 / 30);
    expect(gather().spheres.length).toBeGreaterThan(0);
    const far = system("Far");
    for (let i = 0; i < 5; i++) players.sync([far], 1 / 30, 1 / 30);
    expect(players.state().culled.distance).toBe(1);
    expect(gather().spheres).toEqual([]);
    players.dispose();
    expect(removed).toBe(1);
  });

  it("says once in development, in a scene a frame graph draws, that the output draws nothing while volumetric fog is off", () => {
    const res = resourcesFor();
    const player = new EffectPlayer(res, compileParticleGraph(fogGraph()), { name: "fx" });
    player.build();
    for (let i = 0; i < 4; i++) player.step(1 / 60);
    expect(warnings).toEqual([]); // no frame graph (a preview): its UI says so instead
    const frame = new BabylonFrame(scene);
    try {
      for (let i = 0; i < 4; i++) player.step(1 / 60);
      expect(warnings.filter((w) => w.includes("Volumetric Fog output draws nothing"))).toHaveLength(1);
      warnings.length = 0;
      volumetricFog.setVolumetricFog(scene, { grid: [96, 54, 32], distance: 60, albedo: [1, 1, 1], anisotropy: 0.2, ambient: 1, temporal: false, sampling: "stable", sunScale: 1, lights: new Float32Array(0), lightCount: 0, media: new FogMediaBuilder(() => {}).build("", [], []), ...volumetricFog.emptyFogGraphValues() });
      for (let i = 0; i < 4; i++) player.step(1 / 60);
      expect(warnings).toEqual([]);
    } finally {
      volumetricFog.setVolumetricFog(scene, null);
      frame.dispose();
      res.dispose();
    }
  });
});

describe("the GPU executors' fog sphere copy (ADR 0675)", () => {
  const kernel = () => {
    const g = fogGraph({ capacity: 2000 });
    g.systems[0].settings.simulation = "gpu";
    addBlock(g, g.systems[0], "update", "update.sizeOverLife", { size: { curve: [[0, 1], [1, 0]] } });
    return compileParticleKernels(g).systems[0];
  };

  it("writes the port's sphere texture rows from the run's state textures on both languages", () => {
    for (const interleaved of [true, false]) {
      for (const dialect of ["glsl", "wgsl"] as const) {
        const text = fogSphereShader(kernel(), 0, dialect, interleaved, 0.5);
        // Everything the copy binds is declared.
        for (const t of fogSphereSamplers(interleaved)) expect(text).toMatch(dialect === "wgsl" ? new RegExp(`var ${t}: texture_2d<f32>;`) : new RegExp(`uniform highp sampler2D ${t};`));
        expect(text).toMatch(dialect === "wgsl" ? /uniform kfog: vec4f;/ : /uniform vec4 kfog;/);
        // The output stage runs per slot, uniforms read from the uniforms row, never the storage array.
        expect(text).toContain("k_outputStage();");
        expect(text).not.toMatch(/\bku\[/);
        // A dead slot writes 0 (radius 0); the radius is half the drawn size; density × alpha; the falloff in row 2.
        expect(text).toMatch(/a1\.w > 0\.0 && a0\.w < a1\.w/);
        expect(text).toMatch(/max\(0\.0, k_oSize\) \* 0\.5/);
        expect(text).toMatch(/fog\.x \* max\(0\.0, k_oColor\.w\)/);
        expect(text).toMatch(/fog\.y, 0\.0, 0\.0, 0\.0/);
        expect(text).toMatch(interleaved ? /kpst/ : /kps3/);
      }
    }
    expect(fogSphereSamplers(true)).toEqual(["kpst", "kpu", "kpl"]);
    expect(fogSphereSamplers(false)).toEqual(["kps0", "kps1", "kps2", "kps3", "kpu", "kpl"]);
  });
});
