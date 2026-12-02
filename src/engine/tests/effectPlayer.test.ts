// ADR 0153, 0251: the effect player (render/babylon/effectPlayer.ts), one particle effect at one
// transform, its systems on the JavaScript kernel executor, headless on Babylon's NullEngine. A World's
// ParticleSystems (babylonParticles.test.ts), the particle graph editor's preview and the asset
// thumbnails (babylonPreviews.test.ts) all play through it.
import { FreeCamera } from "@babylonjs/core/Cameras/freeCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { ShaderMaterial } from "@babylonjs/core/Materials/shaderMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EffectPlayer, EffectResources, type EffectHost } from "../render/babylon/effectPlayer";
import { compileParticleGraph, type ParticleProgram } from "../scene/particleCompile";
import { defaultEmitter, defaultRenderer, defaultShape, type ParticleEffect, type ParticleEmitterSettings, type ParticleRenderer, PARTICLES_FORMAT } from "../scene/particles";
import { parseParticleGraph } from "../scene/particleGraphFormat";
import type { ParticleGraph } from "../scene/particleGraph";

/** A `myco.particles@1` effect as the graph reading its file gives (migrated). */
const migratedGraph = (effect: ParticleEffect): ParticleGraph => parseParticleGraph({ format: PARTICLES_FORMAT, ...effect }).graph;

/** A steady emitter: `rate` particles a second that live ten seconds. */
const steady = (name: string, rate = 30, renderer: Partial<ParticleRenderer> = {}): ParticleEmitterSettings => ({
  ...defaultEmitter(name),
  startLife: 10,
  startSpeed: 2,
  shape: { ...defaultShape(), type: "sphere", radius: 1 },
  emission: { rateOverTime: rate, rateOverDistance: 0, bursts: [] },
  renderer: { ...defaultRenderer(), ...renderer },
});

/** One burst of `count` particles at the start that live `life` seconds, then nothing. */
const oneShot = (name: string, count = 5, life = 0.2): ParticleEmitterSettings => ({
  ...defaultEmitter(name),
  startLife: life,
  looping: false,
  duration: 0.1,
  emission: { rateOverTime: 0, rateOverDistance: 0, bursts: [{ time: 0, count, cycles: 1, interval: 0.1, probability: 1 }] },
});

const program = (effect: ParticleEffect): ParticleProgram => compileParticleGraph(migratedGraph(effect));

/** The texture a player's first draw (the kernel's shader draw) shades with. */
const textureOf = (p: EffectPlayer) => (p.draws[0].meshes[0].material as ShaderMaterial).getActiveTextures()[0];

describe("the effect player (ADR 0153)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let resources: EffectResources;
  let warnings: string[];

  const make = (host: Partial<EffectHost> = {}) => {
    resources = new EffectResources({ scene, texture: () => Promise.reject(new Error("no textures here")), ...host }, (m) => warnings.push(m));
    return resources;
  };

  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    warnings = [];
  });

  afterEach(() => {
    resources?.dispose();
    scene.dispose();
    engine.dispose();
  });

  it("starts the On Play systems on its own and the event-started ones on their event", () => {
    const graph = migratedGraph({ emitters: [steady("A"), steady("B")] });
    graph.nodes.push({ id: "n1", type: "event.custom", position: [0, 0], settings: { name: "boom" } });
    graph.events.push({ from: "n1", to: `${graph.systems[1].id}.start` });
    const p = compileParticleGraph(graph);
    expect(p.autoStart).toEqual([true, false]);
    const player = new EffectPlayer(make(), p, { name: "fx" });
    expect(player.build()).toBe(true);
    // 30 a second each, counted exactly on the JavaScript executor: only A spawns until the event.
    for (let i = 0; i < 30; i++) player.step(1 / 60);
    expect(player.count).toBe(15);
    player.event("boom");
    for (let i = 0; i < 30; i++) player.step(1 / 60);
    expect(player.count).toBe(30 + 15);
    // A restart puts the event-started system back to waiting.
    player.restart();
    for (let i = 0; i < 30; i++) player.step(1 / 60);
    expect(player.count).toBe(15);
    player.dispose();
  });

  it("binds a sorted output's draw order from its first step, with or without a camera in the scene", () => {
    // A sorted draw's shader reads the pairs (`kidx`) on every draw; on WebGPU an unbound one fails the bind group.
    // The scene's active camera is null before the frame graph's first frame and after a scene change.
    const textures = () => {
      const player = new EffectPlayer(make(), program({ emitters: [steady("A", 30, { blending: "alpha" })] }), { name: "fx" });
      player.build();
      player.step(1 / 30); // its first particle: a draw with nothing alive is hidden and binds nothing (ADR 0670)
      const n = (player.draws[0].meshes[0].material as ShaderMaterial).getActiveTextures().length;
      player.dispose();
      return n;
    };
    const withoutCamera = textures();
    new FreeCamera("cam", new Vector3(0, 0, -10), scene);
    expect(withoutCamera).toBe(textures());
    expect(withoutCamera).toBeGreaterThan(1); // the output's texture and the pairs
  });

  it("starts stopped when asked, plays from the start on play(), and stops with or without clearing", () => {
    const player = new EffectPlayer(make(), program({ emitters: [steady("A")] }), { name: "fx", state: "stopped" });
    player.build();
    player.step(0.5);
    expect(player.count).toBe(0);
    expect(player.state).toBe("stopped");
    player.play();
    player.step(0.5);
    expect(player.count).toBeGreaterThan(0);
    expect(player.started).toBe(true);
    player.pause();
    const t = player.time;
    player.step(0.5);
    expect(player.time).toBe(t);
    player.play();
    player.stop();
    expect(player.state).toBe("stopped");
    expect(player.count).toBeGreaterThan(0); // the particles out live on
    player.stop(true);
    expect(player.count).toBe(0);
    player.dispose();
  });

  it("holds the build while a texture loads, then builds with it; a failed texture draws the dot", async () => {
    let resolve!: (t: RawTexture) => void;
    const loading = new Promise<RawTexture>((r) => (resolve = r));
    const res = make({ texture: (path) => (path === "spark.png" ? loading : Promise.reject(new Error("missing"))) });
    const waiting = new EffectPlayer(res, program({ emitters: [steady("A", 30, { texture: "spark.png" })] }), { name: "fx" });
    expect(waiting.build()).toBe(false);
    const spark = new RawTexture(new Uint8Array(16), 2, 2, 5, scene);
    resolve(spark);
    await loading;
    expect(waiting.build()).toBe(true);
    expect(textureOf(waiting)).toBe(spark);

    const failing = new EffectPlayer(res, program({ emitters: [steady("B", 30, { texture: "missing.png" })] }), { name: "fx" });
    expect(failing.build()).toBe(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(failing.build()).toBe(true);
    expect(textureOf(failing)).toBe(res.dotTexture());
    expect(warnings.filter((w) => w.includes("missing.png"))).toHaveLength(1);
    waiting.dispose();
    failing.dispose();
  });

  it("draws with the texture until its material asset is there, then rebuilds with the material", () => {
    let material: PBRMaterial | null = null;
    const res = make({ material: () => material });
    const player = new EffectPlayer(res, program({ emitters: [steady("A", 30, { material: "fx.mat" })] }), { name: "fx" });
    expect(player.build()).toBe(true);
    expect(player.draws[0].kind).toBe("kernel"); // the kernel's shader draw with the texture (the dot) and blending
    const first = player.draws[0];
    expect(player.build()).toBe(true); // nothing changed: no rebuild
    expect(player.draws[0]).toBe(first);
    material = new PBRMaterial("fx", scene);
    player.step(0.2);
    expect(player.build()).toBe(true);
    expect(player.draws[0].kind).toBe("kernelMaterial");
    expect(player.draws[0].meshes[0].material).toBeInstanceOf(PBRMaterial);
    expect(player.draws[0].meshes[0].material).not.toBe(material); // its own copy
    expect(player.state).toBe("playing"); // the rebuild kept it playing
    player.dispose();
  });

  it("repeats a seeded effect exactly on every restart", () => {
    const fx = program({ emitters: [steady("A", 40)] });
    const positions = (p: EffectPlayer) => {
      const pts = p.points();
      return Array.from({ length: pts.length / 3 }, (_, i) => `${pts[i * 3].toFixed(4)},${pts[i * 3 + 1].toFixed(4)}`);
    };
    const player = new EffectPlayer(make(), fx, { name: "fx", seed: 7 });
    player.build();
    for (let i = 0; i < 30; i++) player.step(1 / 30);
    const first = positions(player);
    expect(first.length).toBeGreaterThan(10);
    player.restart();
    for (let i = 0; i < 30; i++) player.step(1 / 30);
    expect(positions(player)).toEqual(first);
    // Another player with the same seed matches too; another seed doesn't.
    const twin = new EffectPlayer(resources, fx, { name: "twin", seed: 7 });
    twin.build();
    for (let i = 0; i < 30; i++) twin.step(1 / 30);
    expect(positions(twin)).toEqual(first);
    const other = new EffectPlayer(resources, fx, { name: "other", seed: 8 });
    other.build();
    for (let i = 0; i < 30; i++) other.step(1 / 30);
    expect(positions(other)).not.toEqual(first);
    for (const p of [player, twin, other]) p.dispose();
  });

  it("plays new particles on every restart when unseeded, and takes a changed seed on the next restart", () => {
    const fx = program({ emitters: [steady("A", 40)] });
    const run = (p: EffectPlayer) => {
      for (let i = 0; i < 30; i++) p.step(1 / 30);
      const pts = p.points();
      return Array.from({ length: pts.length / 3 }, (_, i) => `${pts[i * 3].toFixed(4)},${pts[i * 3 + 1].toFixed(4)}`);
    };
    const unseeded = new EffectPlayer(make(), fx, { name: "fx" });
    unseeded.build();
    const first = run(unseeded);
    expect(first.length).toBeGreaterThan(10);
    unseeded.restart();
    expect(run(unseeded)).not.toEqual(first); // seed 0: a new random sequence every play
    // Seed 7 then 8 on the same player: the restart plays what a player made with seed 8 plays.
    const player = new EffectPlayer(resources, fx, { name: "seeded", seed: 7 });
    player.build();
    const seven = run(player);
    player.seed = 8;
    player.restart();
    const eight = new EffectPlayer(resources, fx, { name: "eight", seed: 8 });
    eight.build();
    const expected = run(eight);
    expect(expected).not.toEqual(seven);
    expect(run(player)).toEqual(expected);
    for (const p of [unseeded, player, eight]) p.dispose();
  });

  it("emits on a stopped effect (only what emit asks for)", () => {
    const player = new EffectPlayer(make(), program({ emitters: [steady("A")] }), { name: "fx", state: "stopped" });
    player.build();
    player.step(0.5);
    expect(player.count).toBe(0);
    player.emit(7);
    player.step(1 / 60);
    expect(player.count).toBe(7);
    expect(player.state).toBe("stopped");
    player.step(0.5);
    expect(player.count).toBe(7); // no rate emission while stopped
    player.dispose();
  });

  it("plays a finished one-shot effect again after the gap, while looping", () => {
    const player = new EffectPlayer(make(), program({ emitters: [oneShot("A")] }), { name: "fx" });
    player.build();
    player.step(1 / 60);
    expect(player.count).toBe(5);
    let restarted = false;
    for (let i = 0; i < 120 && !restarted; i++) {
      const before = player.time;
      player.step(1 / 30);
      player.repeatWhenFinished(1 / 30, 0.5);
      restarted = player.time < before;
    }
    expect(restarted).toBe(true);
    expect(player.state).toBe("playing");
    player.step(1 / 60);
    expect(player.count).toBe(5);
    // Not looping: it stays finished.
    for (let i = 0; i < 120; i++) {
      player.step(1 / 30);
      player.repeatWhenFinished(1 / 30, 0.5, false);
    }
    expect(player.alive).toBe(false);
    player.dispose();
  });
});
