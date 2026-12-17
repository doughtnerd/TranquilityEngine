// ADR 0663 §3: the water's splash and impact bursts on the Babylon backend (`render/babylon/waterBursts.ts`), headless
// on Babylon's NullEngine with the JavaScript kernel executor (particle counts are exact). A headless World finds the
// impacts and splashes as the water's renderer would (`updateWakes` after each step), the Water plugin's `water.Events`
// lays the bursts in late update, and `WaterBursts.sync` plays them; what plays is read from its diagnostics
// (`state()`, the water feature's `RenderDiagnostics.features.water.bursts`).
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameBehavior, GameObject, RigidBody, SceneManager, SphereCollider, WaterSurface, WaterWake, type WaterImpactEvent } from "../../myco";
import type { World } from "../core/World";
import { WATER_QUALITY, type ParticleQuality } from "../core/graphics";
import { WATER_IMPACT_EFFECT, WATER_SPLASH_EFFECT, WaterBursts } from "../render/babylon/waterBursts";
import { buildWaterDepthMap, setSurfaceDepthMap } from "../render/water/depthMap";
import { updateWakes } from "../render/water/wakes";
import { renderSpace } from "../render/renderOrigin";
import { compileParticleEffect } from "../scene/particleEffect";

const IMPACT_JSON = JSON.parse(readFileSync(new URL("../render/water/effects/impact.particles.json", import.meta.url), "utf8"));
const SPLASH_JSON = JSON.parse(readFileSync(new URL("../render/water/effects/splash.particles.json", import.meta.url), "utf8"));
/** Particles each engine effect bursts at scale 1, per system. */
const burstCounts = (json: { systems: { spawn: { blocks: { inputs: { count: number } }[] } }[] }) => json.systems.map((s) => s.spawn.blocks[0]!.inputs.count);

const engines: Engine[] = [];
let babylon: NullEngine;
let scene: Scene;
let warnings: string[];
let tier = 1;
const bursts: WaterBursts[] = [];

beforeEach(() => {
  babylon = new NullEngine();
  scene = new Scene(babylon);
  warnings = [];
  tier = 1;
});

afterEach(() => {
  for (const b of bursts.splice(0)) b.dispose();
  scene.dispose();
  babylon.dispose();
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
});

function player(quality?: ParticleQuality): WaterBursts {
  const b = new WaterBursts({ scene, texture: () => Promise.reject(new Error("no textures here")), tierScale: () => tier, ...(quality ? { particleQuality: () => quality } : {}), warnOnce: (_k, m) => warnings.push(m) });
  bursts.push(b);
  return b;
}

/** A headless World with a 64 m surface of storm waves running toward +X, and `files` as project assets. */
async function headless(files: Record<string, unknown> = {}, waveScale = 1.5): Promise<{ engine: Engine; world: World; surface: WaterSurface }> {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", settings: { physics: "3d" }, nodes: [] }, ...files }));
  const engine = await Engine.create({ headless: true });
  engines.push(engine);
  await SceneManager.load("s.json");
  await import("../../plugins/physics/runtime");
  const surface = GameObject.create("sea").addBehavior(WaterSurface, { size: 64, waves: [{ direction: 0, wavelength: 20, steepness: 0.9, speed: 0 }], waveScale });
  return { engine, world: engine.world, surface };
}

/** One frame as the renderer draws it: step (late update lays the bursts), play them, then find the next frame's. */
function frame(engine: Engine, world: World, b: WaterBursts): void {
  engine.step(1 / 60);
  b.sync(world);
  updateWakes(world, WATER_QUALITY.high, { x: 0, z: 0 });
}

class Sizes extends GameBehavior {
  sizes: number[] = [];
  onWaterImpact(e: WaterImpactEvent): void { this.sizes.push(e.size); }
}

describe("water bursts (ADR 0663 §3)", () => {
  it("ships its splash and impact effects, which compile without problems", () => {
    for (const json of [SPLASH_JSON, IMPACT_JSON]) {
      const effect = compileParticleEffect({ raw: json, where: "water" }, () => undefined);
      expect(effect.problems).toEqual([]);
      expect(effect.graph.systems).toHaveLength(3);
      expect(effect.graph.properties.map((p) => p.name)).toEqual(["burstSize"]);
    }
  });

  it("plays the engine's impact spray where a hull is struck, its count scaled by the impact's size and the tier's particle budget", async () => {
    const counts = burstCounts(IMPACT_JSON);
    for (const budget of [1, 0.25]) {
      tier = budget;
      const { engine, world } = await headless();
      const boat = GameObject.create("boat");
      boat.addBehavior(WaterWake, { bow: 3, stern: -3, width: 4 });
      const ears = boat.addBehavior(Sizes);
      const b = player();
      let first: { sizes: number[]; particles: number } | null = null;
      for (let i = 0; i < 240 && !first; i++) {
        const heard = ears.sizes.length;
        frame(engine, world, b);
        if (b.state().started > 0) first = { sizes: ears.sizes.slice(heard), particles: b.state().particles };
      }
      expect(first).not.toBeNull();
      const s = b.state();
      expect(Object.keys(s.byEffect)).toEqual([WATER_IMPACT_EFFECT]);
      // The first frame's bursts are all that has spawned: each system's burst × the tier × the size (capped 0.25…3).
      const want = first!.sizes.reduce((sum, size) => sum + counts.reduce((n, c) => n + c * budget * Math.min(Math.max(size, 0.25), 3), 0), 0);
      expect(first!.sizes.length).toBe(s.started);
      expect(Math.abs(first!.particles - want)).toBeLessThanOrEqual(3 * first!.sizes.length);
      expect(warnings).toEqual([]);
      for (const e of engines.splice(0)) e.dispose();
    }
  });

  it("plays the surface's own effect asset when its field names one, else the engine's splash", async () => {
    const custom = structuredClone(SPLASH_JSON);
    const { engine, world, surface } = await headless({ "effects/plop.particles.json": custom }, 0);
    const b = player();
    const drop = (x: number) => {
      const ball = GameObject.create("ball");
      ball.transform!.position.set(x, 3, 0);
      ball.addBehavior(RigidBody, { bodyType: "dynamic", useGravity: true });
      ball.addBehavior(SphereCollider, { radius: 0.5 });
    };
    drop(0);
    const seen = new Set<string>();
    for (let i = 0; i < 150; i++) {
      frame(engine, world, b);
      for (const k of Object.keys(b.state().byEffect)) seen.add(k);
    }
    expect([...seen]).toEqual([WATER_SPLASH_EFFECT]);
    surface.splashEffect = "asset:effects/plop.particles.json";
    drop(5);
    seen.clear();
    for (let i = 0; i < 60; i++) {
      frame(engine, world, b);
      for (const k of Object.keys(b.state().byEffect)) seen.add(k);
    }
    expect([...seen]).toEqual(["effects/plop.particles.json"]);
    expect(b.state().started).toBe(2);
  });

  it("draws nothing for a pooled player once its burst has died out (ADR 0670 §2)", async () => {
    const { engine, world } = await headless({}, 0);
    const b = player();
    const ball = GameObject.create("ball");
    ball.transform!.position.set(0, 3, 0);
    ball.addBehavior(RigidBody, { bodyType: "dynamic", useGravity: true });
    ball.addBehavior(SphereCollider, { radius: 0.5 });
    const burstMeshes = () => scene.meshes.filter((m) => m.name.startsWith("waterBurst:"));
    let sawDrawing = false;
    for (let i = 0; i < 400; i++) {
      frame(engine, world, b);
      if (b.state().playing > 0 && burstMeshes().some((m) => m.isVisible)) sawDrawing = true;
      if (sawDrawing && b.state().playing === 0) break;
    }
    expect(sawDrawing).toBe(true);
    expect(b.state()).toMatchObject({ playing: 0, particles: 0 });
    expect(b.state().pooled).toBeGreaterThan(0);
    // Every idle pooled player's output is hidden: not drawn, not even run through the vertex shader.
    expect(burstMeshes().length).toBeGreaterThan(0);
    for (const m of burstMeshes()) expect(m.isVisible).toBe(false);
  });

  it("warns once and plays nothing for an effect asset that isn't there", async () => {
    const { engine, world, surface } = await headless({}, 0);
    surface.splashEffect = "asset:effects/missing.particles.json";
    const b = player();
    const ball = GameObject.create("ball");
    ball.transform!.position.set(0, 3, 0);
    ball.addBehavior(RigidBody, { bodyType: "dynamic", useGravity: true });
    ball.addBehavior(SphereCollider, { radius: 0.5 });
    for (let i = 0; i < 60; i++) frame(engine, world, b);
    expect(b.state()).toMatchObject({ started: 0, dropped: 1, pooled: 0 });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("effects/missing.particles.json");
  });

  it("pools its players: a storm along a wall plays at most the cap at once, drops the rest, and reuses players once bursts die out", async () => {
    const { engine, world, surface } = await headless();
    setSurfaceDepthMap(surface, buildWaterDepthMap({ size: 64, resolution: 128, groundAt: (x) => (x > 5 ? 3 : -4), hash: "wall" }));
    const b = player();
    let most = 0;
    for (let i = 0; i < 600; i++) {
      frame(engine, world, b);
      const s = b.state();
      most = Math.max(most, s.playing);
      expect(s.playing).toBeLessThanOrEqual(32); // at most 32 bursts at once
      expect(s.pooled).toBeLessThanOrEqual(24); // and 24 of one effect
    }
    const s = b.state();
    expect(most).toBe(24); // one effect: its own cap binds first
    expect(s.dropped).toBeGreaterThan(0);
    expect(s.started).toBeGreaterThan(s.pooled * 2); // players were reused
  });

  describe("effect types (ADR 0671)", () => {
    /** A storm along a wall: impacts every frame. */
    async function storm() {
      const h = await headless();
      setSurfaceDepthMap(h.surface, buildWaterDepthMap({ size: 64, resolution: 128, groundAt: (x) => (x > 5 ? 3 : -4), hash: "wall" }));
      return h;
    }

    it("culls bursts at spawn further from the camera than the burst type's maxDistance", async () => {
      const camera = new TargetCamera("camera", new Vector3(0, 0, 500), scene);
      scene.activeCamera = camera;
      const far = await storm();
      const b = player("high"); // the burst type's high level: 100 m
      for (let i = 0; i < 240; i++) frame(far.engine, far.world, b);
      expect(b.state().started).toBe(0);
      expect(b.state().culled.distance).toBeGreaterThan(0);
      for (const e of engines.splice(0)) e.dispose();
      // The same storm with the camera moved near (since the last render: its world matrix is stale): it plays.
      camera.position.set(0, 5, 20);
      const near = await storm();
      const b2 = player("high");
      for (let i = 0; i < 240; i++) frame(near.engine, near.world, b2);
      expect(b2.state().started).toBeGreaterThan(0);
      expect(b2.state().culled.distance).toBe(0);
    });

    it("measures the camera's distance in render space (ADR 0786 §3.2): a burst is a world point, the camera is render space", async () => {
      const near = await storm();
      // Render space 4 km off the world origin: the camera near the storm sits at render x −4096.
      renderSpace(near.world).moveTo(4096, 0, 0);
      const camera = new TargetCamera("camera", new Vector3(-4096, 5, 20), scene);
      scene.activeCamera = camera;
      const b = player("high"); // the burst type's high level: 100 m
      for (let i = 0; i < 240; i++) frame(near.engine, near.world, b);
      expect(b.state().started).toBeGreaterThan(0);
      expect(b.state().culled.distance).toBe(0);
    });

    it("caps bursts at the burst type's maxInstances for the tier's particle quality", async () => {
      const { engine, world } = await storm();
      const b = player("low"); // the burst type's low level: 8 at once
      let most = 0;
      for (let i = 0; i < 600; i++) {
        frame(engine, world, b);
        most = Math.max(most, b.state().playing);
      }
      expect(most).toBe(8);
      expect(b.state().culled.instances).toBeGreaterThan(0);
    });

    it("plays under the type the effect names (settings.effectType) instead of the burst type", async () => {
      const custom = { ...structuredClone(IMPACT_JSON), settings: { effectType: "asset:fx/one.effecttype.json" } };
      const { engine, world, surface } = await headless({ "effects/spray.particles.json": custom, "fx/one.effecttype.json": { format: "myco.effecttype@1", levels: { high: { maxInstances: 1 } } } });
      setSurfaceDepthMap(surface, buildWaterDepthMap({ size: 64, resolution: 128, groundAt: (x) => (x > 5 ? 3 : -4), hash: "wall" }));
      surface.impactEffect = "asset:effects/spray.particles.json";
      const b = player();
      let most = 0;
      for (let i = 0; i < 300; i++) {
        frame(engine, world, b);
        most = Math.max(most, b.state().playing);
      }
      expect(most).toBe(1);
      expect(b.state().culled.instances).toBeGreaterThan(0);
    });
  });
});
