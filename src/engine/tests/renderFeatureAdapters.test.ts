// ADR 0130: the Babylon render feature adapters (render/babylon/features.ts, fog.ts), headless on NullEngine.
import { readFileSync } from "node:fs";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import { HemisphericLight } from "@babylonjs/core/Lights/hemisphericLight.js";
import { Vector3 as BVector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { World } from "../core/World";
import { Assets, Color, Engine, Fog, FogVolume, GameObject, Graphics, IndoorFog, Light, ReflectionProbe, SceneManager, Vector3 } from "../index";
import { Tilemap } from "../../plugins/tilemaps/runtime/Tilemap";
import { ParticleSystem } from "../render/components";
import { WaterSurface } from "../render/water/WaterSurface";
import { PROBES_SPEC, ProbesFeature } from "../render/babylon/features";
import type { FeatureSyncContext } from "../render/babylon/feature";
import { FOG_SPEC, FogFeature } from "../render/babylon/fog";
import type { LightingContribution } from "../render/babylon/lighting";
import { BabylonProbes } from "../render/babylon/probes";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { COOKIE_KINDS, COOKIE_ROW_FLOATS, setCookieLights } from "../render/babylon/cookieLights";
import { registerSceneFrame } from "../render/babylon/sceneDepthRegistry";
import { volumetricFogSettings } from "../render/babylon/volumetricFog";
import { _registeredRenderFeatures } from "../render/renderFeatures";

/** A plugin's render feature spec, as its activation registered it. */
const registeredSpec = (name: string) => _registeredRenderFeatures().find((f) => f.spec.name === name)!.spec;
const PARTICLES_SPEC = registeredSpec("particles");
const WATER_SPEC = registeredSpec("water");
const TILEMAPS_SPEC = registeredSpec("tilemaps");

const ctx: FeatureSyncContext = { view: null, viewCamera: null, ready: true, probeMeshes: () => [] };

describe("render feature adapters (ADR 0130)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    scene = new Scene(babylon);
    Graphics.quality = "High";
  });

  afterEach(() => {
    Graphics.quality = Graphics.defaultQuality;
    scene.dispose();
    babylon.dispose();
    engine.dispose();
  });

  it("fog sets the scene's fog from a Fog component and contributes its sky fog to the lighting rig, and clears when it's removed", () => {
    // The lighting rig as the fog sees it (ADR 0252): what it contributes each frame.
    let contributed: LightingContribution[] = [];
    const fog = new FogFeature({ scene, lighting: { contribute: (c) => void contributed.push(c) } });
    fog.sync(World.require());
    expect(scene.fogMode).toBe(Scene.FOGMODE_NONE);
    expect(fog.skyFog()).toBeNull();
    expect(contributed).toEqual([]); // nothing over the sky this frame

    const node = GameObject.create("fog");
    node.addBehavior(Fog, { mode: "exponential", density: 0.1, affectsSkybox: true, skyboxFog: 0.5 });
    engine.step(1 / 60);
    fog.sync(World.require());
    expect(scene.fogMode).toBe(Scene.FOGMODE_EXP2);
    // ADR 0708: PBR raises Babylon's fog factor to 2.2; the density undoes it, so PBR surfaces fog by exp(-(d × 0.1)²).
    const pbrFactor = (d: number) => Math.exp(-((d * scene.fogDensity) ** 2)) ** 2.2;
    expect(pbrFactor(10)).toBeCloseTo(Math.exp(-1), 6);
    expect(fog.skyFog()!.amount).toBe(0.5);
    expect(contributed).toEqual([{ skyFog: 0.5 }]);

    contributed = [];
    GameObject.destroy(node);
    engine.step(1 / 60);
    fog.sync(World.require());
    expect(scene.fogMode).toBe(Scene.FOGMODE_NONE);
    expect(fog.skyFog()).toBeNull();
    expect(contributed).toEqual([]);
    fog.dispose();
  });

  it("a lit Fog's colour tints the light reaching the fog: the sun through an isotropic phase plus the ambient light (ADR 0701)", () => {
    const fog = new FogFeature({ scene, lighting: { contribute: () => {} } });
    const sun = new DirectionalLight("sun", new BVector3(0, -1, 0), scene);
    sun.intensity = 4 * Math.PI * 1000; // scatters 1000 toward the eye
    const sky = new HemisphericLight("sky", new BVector3(0, 1, 0), scene);
    sky.diffuse.set(1, 1, 1);
    sky.groundColor.set(1, 1, 1);
    sky.intensity = 500; // 500 from every direction
    const node = GameObject.create("fog");
    const f = node.addBehavior(Fog, { mode: "exponential", density: 0.01, color: new Color(1, 1, 1, 1) });
    engine.step(1 / 60);
    fog.sync(World.require());
    // What PBR surfaces fog towards: Babylon turns the scene's fog colour linear for them (ADR 0708).
    const pbrColor = () => scene.fogColor.toLinearSpace(scene.getEngine().useExactSrgbConversions);
    expect(pbrColor().r).toBeCloseTo(1); // constant: as given
    f.colorMode = "lit";
    fog.sync(World.require());
    expect(pbrColor().r).toBeCloseTo(1500, 0);
    expect(pbrColor().g).toBeCloseTo(1500, 0);
    sun.setEnabled(false);
    fog.sync(World.require());
    expect(pbrColor().b).toBeCloseTo(500, 0);
    fog.dispose();
  });

  it("fog sets the nearest FogVolumes in the main view on the scene, 4 on low particle quality, and compiles them in only while there are some (ADR 0672)", async () => {
    const { FreeCamera } = await import("@babylonjs/core/Cameras/freeCamera.js");
    const { Vector3: BVector3 } = await import("@babylonjs/core/Maths/math.vector.js");
    const { PBRMaterial } = await import("@babylonjs/core/Materials/PBR/pbrMaterial.js");
    const { Mesh } = await import("@babylonjs/core/Meshes/mesh.js");
    const fog = new FogFeature({ scene, lighting: { contribute: () => {} } });
    const camera = new FreeCamera("eye", new BVector3(0, 0, 0), scene);
    camera.setTarget(new BVector3(0, 0, 1)); // looking down +z
    const view: FeatureSyncContext = { ...ctx, viewCamera: camera };
    // What the material plugin compiles and binds: its defines, and the uniforms it writes.
    const plugin = new PBRMaterial("m", scene).pluginManager!.getPlugin("MycoHeightFog") as unknown as {
      prepareDefines(d: Record<string, boolean>, s: unknown, mesh: unknown): void;
      bindForSubMesh(ubo: unknown, s: unknown, engine: unknown, subMesh: unknown): void;
    };
    const mesh = new Mesh("a", scene);
    const compiled = () => {
      const d: Record<string, boolean> = {};
      plugin.prepareDefines(d, scene, mesh);
      return d.MYCO_FOG_VOLUMES;
    };
    const drawn = { effect: { defines: "#define MYCO_FOG_VOLUMES" } }; // it binds what the drawn effect compiled in (ADR 0732)
    const bound = () => {
      let count = 0;
      let data: Float32Array | null = null;
      plugin.bindForSubMesh({ updateFloat4: (n: string, x: number) => n === "mycoFogVolumeInfo" && (count = x), updateFloatArray: (_n: string, a: Float32Array) => (data = a.slice()) }, scene, scene.getEngine(), drawn);
      return { count, data: data as Float32Array | null };
    };

    fog.sync(World.require(), view);
    expect(compiled()).toBe(false);

    // Six volumes ahead at z = 10..60 (colour red), and one behind the camera.
    const volumes = [10, 20, 30, 40, 50, 60, -10].map((z) => {
      const n = GameObject.create(`v${z}`);
      n.transform!.position = [0, 0, z];
      return n.addBehavior(FogVolume, { radius: 2, density: z === 10 ? 0.5 : 0.3, color: new Color(1, 0, 0, 1), falloff: 0.25 });
    });
    engine.step(1 / 60);
    fog.sync(World.require(), view);
    expect(compiled()).toBe(true);
    let b = bound();
    expect(b.count).toBe(6); // the one behind is out of view
    // The nearest first: its unit-sphere matrix maps its centre (0, 0, 10) to the origin; then its look.
    expect(Array.from(b.data!.slice(0, 12)).map((v) => Math.round(v * 1000) / 1000)).toEqual([0.5, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0.5, -5]);
    expect(Array.from(b.data!.slice(12, 17))).toEqual([1, 0, 0, 0.5, 0.25]);

    Graphics.quality = "Low"; // particles: low
    fog.sync(World.require(), view);
    expect(bound().count).toBe(4);

    for (const v of volumes) v.enabled = false;
    fog.sync(World.require(), view);
    expect(compiled()).toBe(false);
    fog.dispose();
  });

  it("fog thins for a camera inside an IndoorFog as if everything were that much nearer, and leaves the Fog as authored (ADR 0814)", async () => {
    const { FreeCamera } = await import("@babylonjs/core/Cameras/freeCamera.js");
    const { PBRMaterial } = await import("@babylonjs/core/Materials/PBR/pbrMaterial.js");
    const fog = new FogFeature({ scene, lighting: { contribute: () => {} } });
    const camera = new FreeCamera("eye", new BVector3(0, 1, 0), scene);
    const view: FeatureSyncContext = { ...ctx, viewCamera: camera };
    const f = GameObject.create("fog").addBehavior(Fog, { mode: "exponential", density: 0.1, heightFog: true, heightFogDensity: 0.02 });
    const room = GameObject.create("room");
    room.transform!.position = [20, 1, 0];
    room.transform!.scale = [5, 2, 4]; // a 2 m cube scaled to 10 × 4 × 8
    const zone = room.addBehavior(IndoorFog, { size: new Vector3(2, 2, 2), factor: 0.25 });
    engine.step(1 / 60);
    // The height fog's density as a material binds it.
    const plugin = new PBRMaterial("m", scene).pluginManager!.getPlugin("MycoHeightFog") as unknown as { bindForSubMesh(ubo: unknown, s: unknown, engine: unknown, subMesh: unknown): void };
    const drawn = { effect: { defines: "#define MYCO_HEIGHT_FOG" } };
    const heightDensity = () => {
      let density = -1;
      plugin.bindForSubMesh({ updateFloat4: (n: string, x: number) => n === "mycoHeightFog" && (density = x), updateFloat3() {}, updateColor3() {}, updateFloatArray() {}, updateVector3() {}, updateFloat() {} }, scene, scene.getEngine(), drawn);
      return density;
    };
    const at = (x: number) => {
      camera.position.x = x;
      fog.sync(World.require(), view);
      return scene.fogDensity * Math.sqrt(2.2); // ADR 0708's power undone: the Fog's own density
    };
    expect(at(0)).toBeCloseTo(0.1, 9);
    expect(heightDensity()).toBeCloseTo(0.02, 9);
    expect(at(16)).toBeCloseTo(0.025, 9); // inside (x 15 … 25)
    expect(heightDensity()).toBeCloseTo(0.005, 9);
    expect([f.density, f.heightFogDensity]).toEqual([0.1, 0.02]);
    expect(at(26)).toBeCloseTo(0.1, 9);
    // Two metres of blend: half way in a metre from the wall.
    zone.blendDistance = 2;
    expect(at(16)).toBeCloseTo(0.1 * (1 - 0.5 * 0.75), 9);
    zone.blendDistance = 0;
    // Linear fog reaches that much further.
    f.mode = "linear";
    f.near = 10;
    f.far = 100;
    at(16);
    expect([scene.fogStart, scene.fogEnd]).toEqual([40, 400]);
    at(0);
    expect([scene.fogStart, scene.fogEnd]).toEqual([10, 100]);
    // No fog left inside: none drawn, and nothing divides by zero.
    zone.factor = 0;
    f.mode = "exponential";
    expect(at(16)).toBe(0);
    f.mode = "linear";
    at(16);
    expect(Number.isFinite(scene.fogStart) && scene.fogEnd > scene.fogStart).toBe(true);
    zone.enabled = false;
    at(16);
    expect([scene.fogStart, scene.fogEnd]).toEqual([10, 100]);
    fog.dispose();
  });

  it("probes release frees a probe's capture now", () => {
    const probes = new BabylonProbes(scene);
    const feature = new ProbesFeature(probes, { reflecting: () => 3 });
    const n = GameObject.create("probe");
    const p = n.addBehavior(ReflectionProbe, { size: new Vector3(10, 10, 10) });
    engine.step(1 / 60);
    feature.sync(World.require(), ctx);
    expect(feature.state().probes).toEqual({ captured: 1, probes: 1, reflecting: 3 });
    expect(feature.lookup(0, 0, 0)).not.toBeNull();
    const before = scene.textures.length;
    feature.release(p);
    expect(feature.state().probes).toMatchObject({ captured: 0, probes: 0 });
    expect(feature.lookup(0, 0, 0)).toBeNull();
    expect(scene.textures.length).toBeLessThan(before);
    feature.dispose();
  });

  it("volumetric fog lights carry the cookie the lighting rig gave their Light, in their packed order (ADR 0785 §2.4)", () => {
    registerSceneFrame(scene, {} as never); // a frame graph to run the froxels on
    const fog = new FogFeature({ scene, lighting: { contribute: () => {} } });
    GameObject.create("fog").addBehavior(Fog, { mode: "exponential", density: 0.05, volumetric: true });
    const near = GameObject.create("near").addBehavior(Light, { type: "spot", range: 5 });
    const far = GameObject.create("far").addBehavior(Light, { type: "point", range: 5 });
    far.node.transform!.position.set(30, 0, 0);
    engine.step(1 / 60);
    const atlas = RawTexture.CreateRGBATexture(new Uint8Array(4).fill(255), 1, 1, scene);
    const rows = new Float32Array(COOKIE_ROW_FLOATS).map((_, i) => i + 1);
    rows[7] = COOKIE_KINDS.point;
    setCookieLights(scene, atlas, [{}], rows, 1, [far]); // the far light has a cookie, the near one none
    fog.sync(World.require());
    const v = volumetricFogSettings(scene)!;
    expect(v.lightCount).toBe(2);
    expect(Array.from(v.cookies!.subarray(0, COOKIE_ROW_FLOATS))[7]).toBe(0); // the near light first, without
    expect(Array.from(v.cookies!.subarray(COOKIE_ROW_FLOATS, 2 * COOKIE_ROW_FLOATS))).toEqual(Array.from(rows));
    expect(v.cookieAtlas).toBe(atlas);
    setCookieLights(scene, null, [], rows, 0);
    fog.sync(World.require());
    expect(volumetricFogSettings(scene)!.cookies![COOKIE_ROW_FLOATS + 7]).toBe(0);
    fog.dispose();
  });

  it("each spec declares its phase, types and loading", () => {
    expect(TILEMAPS_SPEC).toMatchObject({ name: "tilemaps", phase: "content", types: [Tilemap], lazy: false });
    expect(FOG_SPEC).toMatchObject({ phase: "lighting", types: [Fog, FogVolume, IndoorFog], lazy: false });
    expect(PROBES_SPEC).toMatchObject({ phase: "capture", types: [ReflectionProbe], lazy: false });
    expect(WATER_SPEC).toMatchObject({ name: "water", phase: "surfaces", types: [WaterSurface], lazy: true });
    expect(PARTICLES_SPEC).toMatchObject({ name: "particles", phase: "effects", types: [ParticleSystem], lazy: true, holdsFirstFrame: false });
  });

  it("features.ts doesn't import the lazy modules", () => {
    const src = readFileSync(new URL("../render/babylon/features.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/from "\.\/water"/);
    expect(src).not.toMatch(/from "\.\/particles"/);
    expect(src).not.toMatch(/from "\.\/waterFeature"/);
    expect(src).not.toMatch(/from "\.\/particlesFeature"/);
  });
});
