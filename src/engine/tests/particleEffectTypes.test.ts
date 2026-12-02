// ADR 0671: effect types cull a World's ParticleSystems on the Babylon backend (render/babylon/particles.ts), run headless
// on Babylon's NullEngine: by distance, by instance count, with each cull reaction, the editor's preview bypassing it,
// the type named by the component or the effect, and the counts in the particle diagnostics.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import type { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ParticleQuality } from "../core/graphics";
import { BabylonParticles, type BabylonParticleHost } from "../render/babylon/particles";
import { ParticleSystem } from "../render/components";
import { Assets } from "../scene/Assets";
import { AMBIENT_EFFECT_TYPE, EFFECT_TYPE_FORMAT } from "../scene/effectType";
import { defaultParticleGraph, formatParticleGraph } from "../scene/particleGraphFormat";
import { defaultEmitter, PARTICLES_FORMAT, type ParticleEffect } from "../scene/particles";
import { nullEngine } from "./pbrShaderSource";

const steady = (rate: number, looping = true): ParticleEffect => ({
  emitters: [{ ...defaultEmitter("E"), startLife: 10, looping, duration: 1, emission: { rateOverTime: rate, rateOverDistance: 0, bursts: [] }, maxParticles: 1000 }],
});

/** A ParticleSystem on a node named `name`, playing `effect` (embedded), with `fields`. */
function system(name: string, effect: unknown, fields: Partial<ParticleSystem> = {}) {
  const c = new ParticleSystem();
  Object.defineProperties(c, { node: { value: { name } }, isActiveAndEnabled: { value: true } });
  return Object.assign(c, { embeddedEffect: effect }, fields);
}
const legacy = (effect: ParticleEffect) => ({ format: PARTICLES_FORMAT, ...effect });

/** A one-level effect type asset's JSON (every quality reads it). */
const typeAsset = (level: Record<string, unknown>) => ({ format: EFFECT_TYPE_FORMAT, significance: "distance", levels: { high: level } });

describe("effect types cull ParticleSystems (ADR 0671)", () => {
  let engine: NullEngine;
  let scene: Scene;
  let players: BabylonParticles[];
  /** Each node's position (x, y, z), by name. */
  let positions: Map<string, [number, number, number]>;

  beforeEach(() => {
    engine = nullEngine("glsl");
    scene = new Scene(engine);
    const camera = new TargetCamera("camera", new Vector3(0, 0, 0), scene);
    camera.setTarget(new Vector3(0, 0, 1));
    scene.activeCamera = camera;
    players = [];
    positions = new Map();
  });
  afterEach(() => {
    for (const p of players) p.dispose();
    scene.dispose();
    engine.dispose();
    Assets.clearSources();
  });

  function make(options: { quality?: ParticleQuality; preview?: { selected: boolean; simulateAll?: boolean } } = {}) {
    const host: BabylonParticleHost = {
      scene,
      particlePreview: () => (options.preview ? { playing: true, speed: 1, simulateAll: options.preview.simulateAll ?? false, restarts: 0, selected: () => options.preview!.selected } : null),
      worldMatrix: (c) => {
        const [x, y, z] = positions.get(c.node.name) ?? [0, 0, 0];
        return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
      },
      texture: () => Promise.reject(new Error("no textures here")),
      tierScale: () => 1,
      particleQuality: () => options.quality ?? "high",
    };
    const p = new BabylonParticles(host);
    players.push(p);
    return p;
  }
  const frames = (p: BabylonParticles, cs: ParticleSystem[], n: number, dt = 1 / 30) => {
    for (let i = 0; i < n; i++) p.sync(cs, dt, dt);
  };
  const drawn = (name: string) => scene.meshes.filter((m) => m.name.startsWith(`particles:${name}:`)) as Mesh[];
  const shown = (name: string) => drawn(name).every((m) => m.isEnabled());

  it("culls nothing under the default type, however far", () => {
    const p = make();
    positions.set("Far", [0, 0, 5000]);
    const c = system("Far", legacy(steady(100)));
    frames(p, [c], 30);
    expect(c.particleCount).toBeGreaterThan(50);
    expect(shown("Far")).toBe(true);
    expect(p.state().culled).toEqual({ distance: 0, offscreen: 0, instances: 0 });
  });

  it("pauses a system beyond its type's maxDistance at the tier's level (hidden, frozen), and resumes it where it was", () => {
    const p = make({ quality: "low" }); // the ambient type's low level: 80 m
    positions.set("Fog", [0, 0, 50]);
    const c = system("Fog", legacy(steady(60)), { effectType: AMBIENT_EFFECT_TYPE });
    frames(p, [c], 15);
    const before = c.particleCount;
    expect(before).toBeGreaterThan(0);
    positions.set("Fog", [0, 0, 100]);
    frames(p, [c], 30);
    expect(p.state().culled).toEqual({ distance: 1, offscreen: 0, instances: 0 });
    expect(c.particleCount).toBe(before); // not simulated
    expect(c.isPlaying).toBe(true); // its play state is the scripts', untouched
    expect(drawn("Fog").length).toBeGreaterThan(0);
    expect(shown("Fog")).toBe(false);
    positions.set("Fog", [0, 0, 50]);
    frames(p, [c], 15);
    expect(shown("Fog")).toBe(true);
    expect(c.particleCount).toBeGreaterThan(before); // carried on from where it was
    expect(p.state().culled.distance).toBe(0);
  });

  it("culls a system off-screen once its live bounds have been out of every view for cullOffscreenAfter (ADR 0670 bounds)", () => {
    Assets.addSource(Assets.fromObject({ "types/hidden.effecttype.json": typeAsset({ cullOffscreenAfter: 0.5, cullReaction: "pause" }) }));
    const p = make();
    positions.set("Behind", [0, 0, -30]); // the camera looks down +Z
    positions.set("Ahead", [0, 0, 30]);
    const behind = system("Behind", legacy(steady(60)), { effectType: "asset:types/hidden.effecttype.json" });
    const ahead = system("Ahead", legacy(steady(60)), { effectType: "asset:types/hidden.effecttype.json" });
    frames(p, [behind, ahead], 6); // particles alive: the JavaScript executor's live box is known
    expect(shown("Behind")).toBe(true);
    frames(p, [behind, ahead], 30); // a second out of view
    expect(p.state().culled.offscreen).toBe(1);
    expect(shown("Behind")).toBe(false);
    expect(shown("Ahead")).toBe(true);
  });

  it("measures from where the camera is now, though it moved since the last render", () => {
    const p = make({ quality: "low" });
    positions.set("Fog", [0, 0, 50]);
    const c = system("Fog", legacy(steady(60)), { effectType: AMBIENT_EFFECT_TYPE });
    frames(p, [c], 2);
    expect(shown("Fog")).toBe(true);
    scene.activeCamera!.position.set(0, 0, -100); // no render in between: its world matrix is stale
    frames(p, [c], 1);
    expect(p.state().culled.distance).toBe(1);
  });

  it("reads the level of the tier's particle quality: the same system plays on high", () => {
    const p = make({ quality: "high" }); // the ambient type's high level: 200 m
    positions.set("Fog", [0, 0, 100]);
    const c = system("Fog", legacy(steady(60)), { effectType: AMBIENT_EFFECT_TYPE });
    frames(p, [c], 10);
    expect(p.state().culled.distance).toBe(0);
    expect(c.particleCount).toBeGreaterThan(0);
  });

  it("stop: ends emission while culled (live particles stay), and restarts a looping effect when back", () => {
    Assets.addSource(Assets.fromObject({ "fx/near.effecttype.json": typeAsset({ maxDistance: 20, cullReaction: "stop" }) }));
    const p = make();
    positions.set("Smoke", [0, 0, 10]);
    const c = system("Smoke", legacy(steady(60)), { effectType: "asset:fx/near.effecttype.json" });
    frames(p, [c], 15);
    positions.set("Smoke", [0, 0, 30]);
    frames(p, [c], 1);
    const left = c.particleCount;
    expect(left).toBeGreaterThan(0);
    expect(c.isPlaying).toBe(false);
    frames(p, [c], 15);
    expect(c.particleCount).toBe(left); // no new particles; the live ones (10 s lives) remain
    expect(shown("Smoke")).toBe(true);
    c.play(); // a script wanting it back while culled: still held
    frames(p, [c], 5);
    expect(c.isPlaying).toBe(false);
    positions.set("Smoke", [0, 0, 10]);
    frames(p, [c], 1);
    expect(c.isPlaying).toBe(true);
    expect(c.playTime).toBeLessThan(0.1); // restarted
  });

  it("kill: clears at once; a one-shot effect culled this way stays finished when back", () => {
    Assets.addSource(Assets.fromObject({ "fx/kill.effecttype.json": typeAsset({ maxDistance: 20, cullReaction: "kill" }) }));
    const p = make();
    positions.set("Once", [0, 0, 10]);
    const c = system("Once", legacy(steady(60, false)), { effectType: "fx/kill.effecttype.json" });
    frames(p, [c], 10);
    expect(c.particleCount).toBeGreaterThan(0);
    positions.set("Once", [0, 0, 30]);
    frames(p, [c], 1);
    expect(c.particleCount).toBe(0);
    positions.set("Once", [0, 0, 10]);
    frames(p, [c], 10);
    expect(c.isPlaying).toBe(false);
    expect(c.particleCount).toBe(0);
  });

  it("over maxInstances, pauses the furthest systems of the type", () => {
    Assets.addSource(Assets.fromObject({ "fx/two.effecttype.json": typeAsset({ maxInstances: 2 }) }));
    const p = make();
    const cs = ["A", "B", "C"].map((n, i) => {
      positions.set(n, [0, 0, 10 + i * 10]);
      return system(n, legacy(steady(60)), { effectType: "asset:fx/two.effecttype.json" });
    });
    frames(p, cs, 10);
    expect(p.state().culled).toEqual({ distance: 0, offscreen: 0, instances: 1 });
    expect(cs.map((c) => shown(c.node.name))).toEqual([true, true, false]);
    expect(cs[2]!.particleCount).toBe(0);
  });

  it("plays under the effect's own type (settings.effectType), which the component's overrides", () => {
    Assets.addSource(Assets.fromObject({ "fx/near.effecttype.json": typeAsset({ maxDistance: 20 }) }));
    const graph = { ...defaultParticleGraph(), settings: { effectType: "asset:fx/near.effecttype.json" } };
    const effect = JSON.parse(formatParticleGraph(graph)) as unknown;
    const p = make();
    positions.set("Own", [0, 0, 30]);
    positions.set("Override", [0, 0, 30]);
    const own = system("Own", effect);
    const overridden = system("Override", effect, { effectType: "builtin:effecttype/default" });
    frames(p, [own, overridden], 5);
    expect(shown("Own")).toBe(false);
    expect(shown("Override")).toBe(true);
    expect(p.state().culled.distance).toBe(1);
  });

  it("the editor's preview never culls the selected system", () => {
    const p = make({ quality: "low", preview: { selected: true } });
    positions.set("Fog", [0, 0, 1000]);
    const c = system("Fog", legacy(steady(60)), { effectType: AMBIENT_EFFECT_TYPE });
    frames(p, [c], 10);
    expect(shown("Fog")).toBe(true);
    expect(c.particleCount).toBeGreaterThan(0);
    expect(p.state().culled.distance).toBe(0);
  });

  it("warns once about a missing effect type and plays the effect unculled", () => {
    const p = make();
    positions.set("Fx", [0, 0, 1000]);
    const c = system("Fx", legacy(steady(60)), { effectType: "asset:fx/gone.effecttype.json" });
    frames(p, [c], 5);
    expect(c.particleCount).toBeGreaterThan(0);
    expect(p.state().culled.distance).toBe(0);
  });
});
