// ADR 0785 §2.4 and §3.2: the lighting rig's cookies and area shapes on the Babylon backend, on a NullEngine (made to
// look like WebGL2, so point and spot lights cluster): which lights get a cookie under the tier's caps, the table they
// get, the atlas the tier sizes, and the area lights' shapes.
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { ClusteredLightContainer } from "@babylonjs/core/Lights/Clustered/clusteredLightContainer.js";
import type { Light as BabylonLight } from "@babylonjs/core/Lights/light.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../core/World";
import { Assets, Engine, GameObject, Graphics, Light, SceneManager, Vector2 } from "../index";
import { MycoAreaLight } from "../render/babylon/areaLightShapes";
import { COOKIE_KINDS, COOKIE_ROW_FLOATS, cookieOf, cookieTable } from "../render/babylon/cookieLights";
import { setGiLights, type GiSun } from "../render/babylon/giLightFeed";
import { BabylonLighting } from "../render/babylon/lighting";
import { manyLightsFeed } from "../render/babylon/manyLightsFeed";
import { setManyLightsPlanned, setManyLightsView } from "../render/babylon/manyLightsMaterial";
import { GI_LIGHT, GI_LIGHT_KIND, GiLightTable } from "../render/gi/lights";
import type { CookieImage } from "../render/lights/cookieTexels";

describe("light cookies and area shapes in the lighting rig (ADR 0785 §2.4, §3.2)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let lighting: BabylonLighting;
  let warn: ReturnType<typeof vi.spyOn>;
  let uploads: number;

  const decodeCookie = async (): Promise<CookieImage> => ({ width: 16, height: 16, data: new Uint8Array(16 * 16 * 4).fill(255) });

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    // What Babylon checks before clustering on WebGL2 (NullEngine says no to all of it).
    Object.assign(babylon.getCaps(), { texelFetch: true, colorBufferFloat: true, blendFloat: true, shaderFloatPrecision: 23, maxVaryingVectors: 28 });
    Object.defineProperty(babylon, "version", { get: () => 2 });
    uploads = 0;
    Object.assign(babylon, { updateTextureData: () => void uploads++ }); // the atlas's level writes need a GPU
    scene = new Scene(babylon);
    lighting = new BabylonLighting(scene, { studio: null, decodeCookie });
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
    Graphics.quality = Graphics.defaultQuality;
    lighting.dispose();
    scene.dispose();
    babylon.dispose();
    engine.dispose();
  });

  const light = (props: Record<string, unknown>, name: string, pos: [number, number, number] = [0, 0, 0]) => {
    const node = GameObject.create(name);
    node.transform!.position.set(...pos);
    return node.addBehavior(Light, props);
  };
  const sync = (camera: TargetCamera | null = null) => {
    engine.step(1 / 60);
    lighting.sync(World.require(), camera, 1000);
  };
  /** Sync until the cookies' images have decoded (the first sync starts the reads). */
  const settle = async (camera: TargetCamera | null = null) => {
    sync(camera);
    await Promise.resolve();
    await Promise.resolve();
    sync(camera);
  };
  const byName = (name: string) => scene.lights.find((l) => l.name === `light:${name}`) as BabylonLight | undefined;
  const container = () => scene.lights.find((l) => l.getClassName() === "ClusteredLightContainer") as ClusteredLightContainer | undefined;
  const row = (name: string) => {
    const i = cookieOf(scene, byName(name));
    return i < 0 ? null : cookieTable(scene).rows.subarray(i * COOKIE_ROW_FLOATS, (i + 1) * COOKIE_ROW_FLOATS);
  };
  const warned = (text: string) => warn.mock.calls.some((call: unknown[]) => String(call[0]).includes(text));

  it("gives a spot, a point and a directional light their cookie, each a scene light of its own with its projection's row", async () => {
    Graphics.quality = "Medium";
    const spotLight = light({ type: "spot", cookie: "blinds.png", spotAngle: 50 }, "spot", [1, 2, 3]);
    light({ type: "point", cookie: "glass.png" }, "point", [4, 0, 0]);
    light({ type: "directional", cookie: "clouds.png", cookieSize: new Vector2(8, 4), cookieOffset: new Vector2(2, 1) }, "sun");
    light({ type: "point" }, "plain");
    await settle();
    expect(container()!.lights.map((l) => l.name)).toEqual(["light:plain"]); // the cookie lights stay out of the container
    const spot = row("spot")!, point = row("point")!, sun = row("sun")!;
    expect(spot[7]).toBe(COOKIE_KINDS.spot);
    expect([...spot.subarray(4, 7)]).toEqual([1, 2, 3]);
    expect(spot[19]).toBeCloseTo(Math.tan((25 * Math.PI) / 180), 6);
    expect(point[7]).toBe(COOKIE_KINDS.point);
    expect(sun[7]).toBe(COOKIE_KINDS.directional);
    expect([sun[4], sun[5]]).toEqual([8, 4]);
    expect([sun[16], sun[17]]).toEqual([0.25, 0.25]); // the offset in repeats
    expect(row("plain")).toBeNull();
    expect(cookieOf(scene, spotLight)).toBe(cookieOf(scene, byName("spot"))); // the fog finds it by its Light
    const t = cookieTable(scene);
    expect(t.atlas!.getSize()).toEqual({ width: 2048, height: 2048 }); // Medium's atlas
    expect(uploads).toBeGreaterThan(0);
  });

  it("hands GI's voxel lighting each lit light's cookie row, and the sun's with the frame's sun (ADR 0785 §2.4, T23)", async () => {
    Graphics.quality = "Medium";
    light({ type: "spot", cookie: "blinds.png", spotAngle: 50 }, "spot", [1, 2, 3]);
    light({ type: "point" }, "plain", [5, 0, 0]);
    light({ type: "directional", sun: true, cookie: "clouds.png", cookieSize: new Vector2(8, 4) }, "sun");
    const table = new GiLightTable();
    const sun: GiSun = { on: false, direction: [0, 0, 0], irradiance: [0, 0, 0], cookieOn: false, cookie: new Float32Array(COOKIE_ROW_FLOATS) };
    setGiLights(scene, table, sun);
    await settle();
    expect(table.count).toBe(2);
    const cookieOfRow = (r: number) => table.f32.subarray(r * GI_LIGHT.WORDS + GI_LIGHT.COOKIE, r * GI_LIGHT.WORDS + GI_LIGHT.COOKIE + COOKIE_ROW_FLOATS);
    const spotRow = [0, 1].find((r) => table.u32[r * GI_LIGHT.WORDS + GI_LIGHT.KIND] === GI_LIGHT_KIND.SPOT)!;
    expect([...cookieOfRow(spotRow)]).toEqual([...row("spot")!]); // the very row the materials read
    expect(cookieOfRow(1 - spotRow)[7]).toBe(0); // the plain point light: none
    expect(sun.on && sun.cookieOn).toBe(true);
    expect([...sun.cookie!]).toEqual([...row("sun")!]);
    // Without its cookie the row says none again, and the table's version moves (the GPU copy is uploaded).
    const version = table.version;
    World.require()._componentsOfType(Light).find((l) => l.type === "spot")!.cookie = "";
    await settle();
    expect(cookieOfRow(spotRow)[7]).toBe(0);
    expect(table.version).not.toBe(version);
    setGiLights(scene, null, null);
  });

  for (const [quality, atlas, cap] of [
    ["Low", 1024, 4],
    ["Medium", 2048, 8],
    ["High", 2048, 16],
    ["Ultra", 4096, 32],
  ] as const) {
    it(`draws ${quality}'s ${cap} nearest cookie lights in a ${atlas}² atlas, the sun first, and warns once past the cap`, async () => {
      Graphics.quality = quality;
      light({ type: "directional", cookie: "clouds.png" }, "sun");
      for (let i = 0; i < cap + 2; i++) light({ type: "spot", cookie: `c${i % 3}.png` }, `spot ${i}`, [i * 10, 0, 0]);
      const camera = new TargetCamera("view", new Vector3(-5, 0, 0), scene);
      camera.computeWorldMatrix();
      await settle(camera);
      expect(cookieTable(scene).atlas!.getSize().width).toBe(atlas);
      expect(row("sun")).not.toBeNull();
      const lit = Array.from({ length: cap + 2 }, (_, i) => row(`spot ${i}`) !== null);
      expect(lit).toEqual(Array.from({ length: cap + 2 }, (_, i) => i < cap - 1)); // the sun takes one place
      expect(warned(`cookieLights ${cap}`)).toBe(true);
      const calls = warn.mock.calls.length;
      sync(camera);
      expect(warn.mock.calls.length).toBe(calls); // once
      // The camera moves to the far end: the nearest there get them.
      camera.position.set((cap + 6) * 10, 0, 0);
      camera.computeWorldMatrix();
      sync(camera);
      expect(row(`spot ${cap + 1}`)).not.toBeNull();
      expect(row("spot 0")).toBeNull();
    });
  }

  it("takes the atlas away with a tier of size 0 (written before cookies): every light draws without its cookie", async () => {
    Graphics.quality = "Low";
    light({ type: "spot", cookie: "blinds.png" }, "spot");
    await settle();
    expect(row("spot")).not.toBeNull();
    const tier = Graphics.tier as { cookieAtlas?: number };
    const was = tier.cookieAtlas;
    tier.cookieAtlas = 0;
    try {
      sync();
      expect(row("spot")).toBeNull();
      expect(cookieTable(scene).atlas).toBeNull();
    } finally {
      tier.cookieAtlas = was;
    }
  });

  it("gives a rectangle area Light its cookie (an area row, the rectangle's centre its origin); a disc takes none", async () => {
    Graphics.quality = "High";
    light({ type: "area", cookie: "blinds.png" }, "panel", [1, 2, 3]);
    light({ type: "area", areaShape: "disc", cookie: "blinds.png" }, "disc", [4, 0, 0]);
    await settle();
    expect(warned("area light has a cookie")).toBe(false);
    const panel = row("panel")!;
    expect(panel[7]).toBe(COOKIE_KINDS.area);
    expect([...panel.subarray(4, 7)]).toEqual([1, 2, 3]);
    expect(panel[11]).toBe(16); // the rectangle's side in texels: the prefiltered chain's level 0
    expect(row("disc")).toBeNull();
  });

  it("makes every area light a MycoAreaLight carrying its shape, rectangles 0", () => {
    Graphics.quality = "High";
    light({ type: "area" }, "rect");
    const disc = light({ type: "area", areaShape: "disc" }, "disc", [3, 0, 0]);
    light({ type: "area", areaShape: "tube" }, "tube", [6, 0, 0]);
    sync();
    const shape = (name: string) => (byName(name) as MycoAreaLight).shapeId;
    expect(byName("rect")).toBeInstanceOf(MycoAreaLight);
    expect([shape("rect"), shape("disc"), shape("tube")]).toEqual([0, 1, 2]);
    disc.areaShape = "rectangle";
    sync();
    expect(shape("disc")).toBe(0);
  });

  it("feeds cookie point and spot lights to the many-lights pass with their rectangle, traced, scene lights all the same (ADR 0785 T20)", async () => {
    // A WebGPU device with compute shaders, as the pass needs; the container's storage buffers go nowhere.
    Object.defineProperty(babylon, "isWebGPU", { get: () => true });
    babylon.getCaps().supportComputeShaders = true;
    Object.assign(babylon, { _device: {}, _storageBuffers: [], createStorageBuffer: () => ({}), updateStorageBuffer: () => {}, clearStorageBuffer: () => {} });
    Graphics.quality = "High"; // manyLights with TAA, shadow maps, cookies
    light({ type: "spot", cookie: "blinds.png", castShadows: true, spotAngle: 50 }, "beam", [1, 2, 3]);
    light({ type: "point", cookie: "glass.png" }, "glass", [4, 0, 0]);
    light({ type: "point" }, "lantern", [8, 0, 0]);
    const camera = new TargetCamera("view", new Vector3(0, 0, -5), scene);
    camera.computeWorldMatrix();
    const t = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
    setManyLightsPlanned(scene, camera, true);
    setManyLightsView(scene, camera, { diffuse: t, specular: t });
    await settle(camera);
    const feed = manyLightsFeed(scene);
    const fed = (name: string) => {
      const babylonLight = byName(name) ?? container()!.lights.find((l) => l.name === `light:${name}`)!;
      const i = feed.ids.slice(0, feed.count).indexOf(babylonLight.uniqueId);
      return i < 0 ? null : feed.lights[i]!;
    };
    expect(container()!.lights.map((l) => l.name)).toEqual(["light:lantern"]); // the cookie lights are scene lights
    const size = cookieTable(scene).atlas!.getSize().width;
    for (const name of ["beam", "glass"]) {
      const d = fed(name), r = row(name)!;
      expect(d, name).not.toBeNull();
      // The very rectangle the forward row reads (its r0, in atlas UV).
      expect([d!.cookie!.x / size, d!.cookie!.y / size, d!.cookie!.width / size, d!.cookie!.height / size], name).toEqual([...r.subarray(0, 4)]);
    }
    expect(fed("lantern")!.cookie ?? null).toBeNull();
    expect(fed("beam")!.castShadows).toBe(true);
    expect(byName("beam")!.shadowEnabled).toBe(false); // traced by the pass, as the container's are: no shadow map
  });
});
