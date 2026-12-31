// ADR 0075 stages 2–3, ADR 0252: the lighting rig (Light components, shadows, the environment and the
// default studio room, and what the sky and fog contribute) on the Babylon backend, run headless on
// Babylon's NullEngine.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { ClusteredLightContainer } from "@babylonjs/core/Lights/Clustered/clusteredLightContainer.js";
import type { DirectionalLight } from "@babylonjs/core/Lights/directionalLight.js";
import type { PointLight } from "@babylonjs/core/Lights/pointLight.js";
import type { SpotLight } from "@babylonjs/core/Lights/spotLight.js";
import { RectAreaLight } from "@babylonjs/core/Lights/rectAreaLight.js";
import { readFileSync } from "node:fs";
import { RGBE_ReadHeader, RGBE_ReadPixels } from "@babylonjs/core/Misc/HighDynamicRange/hdr.js";
import { BaseTexture } from "@babylonjs/core/Materials/Textures/baseTexture.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultGraphics, SHADOW_MAP_SIZE } from "../core/graphics";
import { World } from "../core/World";
import { Assets, Color, Engine, GameObject, Graphics, Light, SceneManager } from "../index";
import { Environment } from "../render/components";
import { TargetCamera } from "@babylonjs/core/Cameras/targetCamera.js";
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { CubeTexture } from "@babylonjs/core/Materials/Textures/cubeTexture.js";
import { MaterialDefines } from "@babylonjs/core/Materials/materialDefines.js";
import type { ShadowRequest } from "../render/babylon/shadowPasses";
import { BabylonLighting, reclusterForNextCamera } from "../render/babylon/lighting";
import { setManyLightsPlanned } from "../render/babylon/manyLightsMaterial";
import { manyLightsFeed } from "../render/babylon/manyLightsFeed";
import { resolveObjectURL } from "node:buffer";
import { studioHdrUrl } from "../render/babylon/studioEnvironment";
import { pbr } from "../render/babylon/enginePbr";

/**
 * A box under `scene`'s lights with clean shader defines. The returned function says whether anything
 * has since marked them dirty, as a light change marks every mesh it lights.
 */
function litProbe(scene: Scene): () => boolean {
  const box = CreateBox("light probe", {}, scene);
  const defines = new MaterialDefines();
  defines.markAsProcessed();
  box.subMeshes[0].materialDefines = defines;
  return () => defines.isDirty;
}

describe("the studio environment (ADR 0075)", () => {
  it("is a Radiance .hdr image Babylon reads, brighter overhead than below", async () => {
    const url = studioHdrUrl();
    expect(studioHdrUrl()).toBe(url); // made once per page
    const blob = resolveObjectURL(url)!; // Node's view of the blob URL Babylon loads
    expect(blob.type).toBe("image/vnd.radiance");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const info = RGBE_ReadHeader(bytes);
    expect([info.width, info.height]).toEqual([256, 128]);
    const pixels = RGBE_ReadPixels(bytes, info);
    expect(pixels.length).toBe(256 * 128 * 3);
    const row = (r: number) => {
      let sum = 0;
      for (let x = 0; x < 256; x++) sum += pixels[(r * 256 + x) * 3];
      return sum / 256;
    };
    expect(row(8)).toBeGreaterThan(row(119)); // ceiling over floor
    expect(Math.max(...pixels)).toBeGreaterThan(2); // soft boxes are brighter than white
  });
});

describe("lights on the Babylon backend (ADR 0075 stage 2)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let lighting: BabylonLighting;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    scene = new Scene(babylon);
    lighting = new BabylonLighting(scene, { studio: null }); // NullEngine can't make the studio room
  });

  afterEach(() => {
    Graphics.quality = Graphics.defaultQuality; // the tier is global: leave it as other tests expect
    scene.dispose();
    babylon.dispose();
    engine.dispose();
  });

  const light = (props: Record<string, unknown>, pos: [number, number, number] = [0, 0, 0], euler?: [number, number, number]) => {
    const node = GameObject.create(`light ${String(props.type)}`);
    node.transform!.position.set(...pos);
    if (euler) node.transform!.eulerAngles = euler.map((d) => (d * Math.PI) / 180); // given in degrees; radians since ADR 0164
    return node.addBehavior(Light, props);
  };
  let shadows: ShadowRequest[] = [];
  const sync = () => {
    engine.step(1 / 60);
    lighting.sync(World.require(), null, 1000);
    shadows = lighting.shadows();
  };
  const byName = (name: string) => scene.lights.find((l) => l.name === name);

  it("lights a World without Lights with the default ambient and sun", () => {
    sync();
    expect(byName("myco.default.ambient")!.isEnabled()).toBe(true);
    expect(byName("myco.default.sun")!.isEnabled()).toBe(true);
  });

  it("lets a contributed sun drive the main directional light, and the default sun, for the frame it's contributed in (ADR 0114, 0252)", () => {
    const sunOver = { direction: [0, 1, 0], color: [1, 0.5, 0.25], intensity: 4 };
    lighting.contribute({ sun: sunOver });
    sync();
    const def = byName("myco.default.sun") as DirectionalLight;
    expect(def.direction.y).toBeCloseTo(-1);
    expect(def.intensity).toBe(4);
    sync(); // nothing contributed this frame: the sky stopped driving it
    expect(def.intensity).toBe(1);
    expect(def.direction.y).toBeLessThan(-0.5);
    expect(def.direction.x).toBeLessThan(0);

    light({ type: "directional", intensity: 1, castShadows: true }, [0, 5, 0], [45, 0, 0]);
    light({ type: "directional", intensity: 2 }, [0, 5, 0], [45, 0, 0]);
    lighting.contribute({ sun: sunOver });
    sync();
    const lights = scene.lights.filter((l) => l.name.startsWith("light:")) as DirectionalLight[];
    const driven = lights.filter((l) => l.intensity === 4);
    expect(driven).toHaveLength(1); // the brighter one: neither is flagged `sun` (ADR 0393)
    expect(driven[0].diffuse.asArray()).toEqual([1, 0.5, 0.25]);
    expect(driven[0].direction.y).toBeCloseTo(-1);
    expect(lighting.mainLight.direction[1]).toBeCloseTo(1); // shader graphs' Main Light follows
    lighting.contribute({ sun: sunOver });
    lighting.contribute({ sun: null }); // the later contribution wins
    sync();
    expect(lights.map((l) => l.intensity).sort()).toEqual([1, 2]);
  });

  it("mirrors each Light's type, colour, intensity and pose, and drops the defaults", () => {
    light({ type: "directional", intensity: 2 }, [0, 5, 0], [90, 0, 0]); // looking straight down (a positive pitch looks down)
    light({ type: "point", range: 7, color: new Color(1, 0, 0, 1) }, [1, 2, 3]);
    light({ type: "spot", spotAngle: 60, spotSoftness: 0.5 });
    light({ type: "ambient", intensity: 0.3 });
    sync();
    expect(byName("myco.default.sun")!.isEnabled()).toBe(false);
    const sun = byName("light:light directional") as DirectionalLight;
    expect(sun.getClassName()).toBe("DirectionalLight");
    expect(sun.intensity).toBe(2);
    expect(sun.direction.y).toBeCloseTo(-1); // the node's +Z (ADR 0164)
    const point = byName("light:light point") as PointLight;
    expect(point.position.asArray()).toEqual([1, 2, 3]);
    expect(point.range).toBe(7);
    expect(point.diffuse.r).toBeCloseTo(1);
    expect(point.diffuse.g).toBeCloseTo(0);
    const spot = byName("light:light spot") as SpotLight;
    expect(spot.direction.asArray()).toEqual([0, 0, 1]); // an unturned spot shines along +Z (ADR 0164)
    expect(spot.angle).toBeCloseTo(Math.PI / 3);
    expect(spot.innerAngle).toBeCloseTo(Math.PI / 6);
    expect(byName("light:light ambient")!.getClassName()).toBe("HemisphericLight");
  });

  it("keeps a light's last direction while its node is scaled to nothing (no zero direction reaches Babylon)", () => {
    const sunLight = light({ type: "directional", castShadows: true }, [0, 5, 0], [90, 0, 0]);
    light({ type: "spot" });
    sync();
    const sun = byName("light:light directional") as DirectionalLight;
    const spot = byName("light:light spot") as SpotLight;
    // Shrunk to nothing (an animation scaling them away): the node's +Z axis, the way they shine, is zero.
    for (const n of World.require()._componentsOfType(Light)) n.node.transform!.scale.set(0, 0, 0);
    sync();
    expect(sun.direction.y).toBeCloseTo(-1);
    expect(sun.direction.length()).toBeCloseTo(1);
    expect(spot.direction.asArray()).toEqual([0, 0, 1]);
    expect(lighting.lightDirection(sunLight)![1]).toBeCloseTo(-1);
    expect(shadows.every((s) => Number.isFinite(s.light.position.x) && Number.isFinite(s.light.position.y))).toBe(true);
  });

  it("follows every animatable field of a Light each frame, without making lights (ADR 0371, T24)", () => {
    const point = light({ type: "point", intensity: 1, range: 4 });
    const spot = light({ type: "spot", spotAngle: 40, spotSoftness: 0 });
    sync();
    const p = byName("light:light point") as PointLight;
    const s = byName("light:light spot") as SpotLight;
    const lights = scene.lights.length;
    for (let i = 1; i <= 5; i++) {
      point.intensity = i;
      point.range = 4 + i;
      point.color = new Color(i / 5, 0.5, 0, 1);
      spot.intensity = 10 * i;
      spot.range = 2 * i;
      spot.spotAngle = 40 + 10 * i;
      spot.spotSoftness = i / 10;
      sync();
      expect(p.intensity).toBe(i);
      expect(p.range).toBeCloseTo(4 + i);
      expect(p.diffuse.r).toBeCloseTo(new Color(i / 5, 0.5, 0, 1).r ** 2.2, 5); // sRGB to linear, as Babylon's gamma
      expect(s.intensity).toBe(10 * i);
      expect(s.range).toBeCloseTo(2 * i);
      expect(s.angle).toBeCloseTo(((40 + 10 * i) * Math.PI) / 180);
      expect(s.innerAngle).toBeCloseTo(s.angle * (1 - i / 10));
    }
    expect(scene.lights.length).toBe(lights); // set in place: no new Babylon lights
    // ADR 0711: point and spot shadow maps store distances over the light's own range, not a camera's near and far.
    expect([p.shadowMinZ, p.shadowMaxZ]).toEqual([0.05, p.range]);
    expect([s.shadowMinZ, s.shadowMaxZ]).toEqual([0.05, s.range]);
    point.range = 0; // no range: the camera's again
    sync();
    expect([p.shadowMinZ, p.shadowMaxZ]).toEqual([undefined, undefined]);
  });

  it("fades point and spot lights to nothing at their range, with the spot's edge from spotSoftness (glTF falloff)", () => {
    // Babylon's default physical falloff ignores both the range and the inner angle (every spot drew alike).
    expect(pbr("m", scene).useGLTFLightFalloff).toBe(true);
    light({ type: "point", range: 0 }, [0, 1, 0]); // 0: no limit
    light({ type: "spot", range: 5, spotAngle: 40, spotSoftness: 0 });
    sync();
    expect((byName("light:light point") as PointLight).range).toBe(Number.MAX_VALUE);
    const spot = byName("light:light spot") as SpotLight;
    expect(spot.range).toBe(5);
    expect(spot.innerAngle).toBeCloseTo(spot.angle); // softness 0: a hard edge
  });

  it("picks the main light for Main Light nodes: the directional Light flagged sun, toward the light, linear × intensity (ADR 0393)", () => {
    sync();
    const len = Math.hypot(4, 10, 6);
    expect(lighting.mainLight.direction.map((v) => +v.toFixed(4))).toEqual([4 / len, 10 / len, -6 / len].map((v) => +v.toFixed(4))); // the default sun
    light({ type: "ambient", intensity: 0.3 }); // made first, so Babylon's light0 isn't directional
    light({ type: "point" });
    light({ type: "directional", intensity: 3, color: new Color(1, 0, 0, 1) }, [0, 0, 0], [0, 0, 0]); // faces +Z: light travels +Z
    light({ type: "directional", intensity: 2, color: new Color(0.5, 0.5, 0.5, 1), sun: true }, [0, 5, 0], [90, 0, 0]); // looking down
    sync();
    const [dx, dy, dz] = lighting.mainLight.direction;
    expect(dx).toBeCloseTo(0);
    expect(dy).toBeCloseTo(1); // toward the sun, which shines down, though the red one is brighter
    expect(dz).toBeCloseTo(0);
    const half = Math.pow(0.5, 2.2); // sRGB 0.5 in linear, by Babylon's toLinearSpace
    expect(lighting.mainLight.color[0]).toBeCloseTo(half * 2, 3);
    expect(lighting.mainLight.color[1]).toBeCloseTo(half * 2, 3);
  });

  describe("the sun: one pick for the sky and Main Light nodes, whatever the shadow tier (ADR 0393)", () => {
    const sunOver = { direction: [0, 1, 0], color: [1, 1, 1], intensity: 4 };
    const driven = () => (scene.lights.filter((l) => l.name.startsWith("light:")) as DirectionalLight[]).filter((l) => l.intensity === 4).map((l) => l.name);

    it("is the brightest directional Light when none is flagged, not the shadow caster, on a tier with shadows and one without", () => {
      // The project's tiers, Low's shadows turned off (Project Settings > Graphics).
      const graphics = defaultGraphics();
      graphics.tiers = graphics.tiers.map((t) => (t.name === "Low" ? { ...t, shadows: "off" as const } : t));
      Graphics._configure(graphics);
      for (const quality of ["High", "Low"]) {
        Graphics.quality = quality;
        const caster = light({ type: "directional", intensity: 1, castShadows: true }, [0, 5, 0], [90, 0, 0]); // shines down
        const bright = light({ type: "directional", intensity: 3 }, [0, 5, 0], [0, 0, 0]); // shines along +Z
        bright.node.name = "bright";
        lighting.contribute({ sun: sunOver });
        sync();
        expect(driven()).toEqual(["light:bright"]);
        lighting.contribute({ sun: sunOver });
        sync();
        expect(lighting.mainLight.direction[1]).toBeCloseTo(1); // the driven light, the one the sky drives
        sync(); // no sky: Main Light is still the brightest, as authored
        expect(lighting.mainLight.direction[2]).toBeCloseTo(-1);
        expect(lighting.mainLight.color[0]).toBeCloseTo(3);
        GameObject.destroy(caster.node);
        GameObject.destroy(bright.node);
      }
      Graphics._configure(defaultGraphics()); // the tiers are global: leave the default ones as other tests expect
    });

    it("is the Light flagged sun, even a dim one that casts no shadow", () => {
      Graphics.quality = "High";
      light({ type: "directional", intensity: 3, castShadows: true }, [0, 5, 0], [0, 0, 0]);
      const flagged = light({ type: "directional", intensity: 0.5, sun: true }, [0, 5, 0], [90, 0, 0]);
      flagged.node.name = "flagged";
      sync();
      expect(lighting.mainLight.direction[1]).toBeCloseTo(1);
      expect(lighting.mainLight.color[0]).toBeCloseTo(0.5);
      lighting.contribute({ sun: sunOver });
      sync();
      expect(driven()).toEqual(["light:flagged"]);
      flagged.enabled = false; // a disabled sun hands over to the brightest of the rest
      lighting.contribute({ sun: sunOver });
      sync();
      expect(driven()).toEqual(["light:light directional"]);
    });

    it("is the brightest of several flagged Lights, with one warning", () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        light({ type: "directional", intensity: 5 }, [0, 5, 0], [0, 0, 0]); // brightest, but not flagged
        light({ type: "directional", intensity: 1, sun: true }, [0, 5, 0], [0, 0, 0]);
        const brighter = light({ type: "directional", intensity: 2, color: new Color(1, 1, 1, 1), sun: true }, [0, 5, 0], [90, 0, 0]);
        brighter.node.name = "brighter";
        lighting.contribute({ sun: sunOver });
        sync();
        expect(driven()).toEqual(["light:brighter"]);
        sync();
        sync();
        expect(lighting.mainLight.direction[1]).toBeCloseTo(1);
        const sunWarnings = warn.mock.calls.filter(([m]) => String(m).includes("sun"));
        expect(sunWarnings).toHaveLength(1);
        expect(String(sunWarnings[0][0])).toContain("brighter");
      } finally {
        warn.mockRestore();
      }
    });

    it("gives Main Light nodes the sun shadowed by the clouds at the camera, and volumetric fog the sun unshadowed (ADR 0723, 0728)", () => {
      light({ type: "directional", intensity: 1, sun: true }, [0, 5, 0], [90, 0, 0]);
      const texture = RawTexture.CreateRGBATexture(new Uint8Array([255, 255, 255, 255]), 1, 1, scene);
      lighting.contribute({ sun: { ...sunOver, cloudShadow: { texture, x: 0, z: 0, extent: 1000, atCamera: 0.25 } } });
      sync();
      const fog = lighting.volumetricSun!.color;
      expect(fog[0]).toBeGreaterThan(0);
      for (let c = 0; c < 3; c++) expect(lighting.mainLight.color[c]).toBeCloseTo(fog[c]! * 0.25, 5);
      texture.dispose();
    });

    it("ranks brightness by colour too: a dim-coloured light at a higher intensity can lose", () => {
      light({ type: "directional", intensity: 2, color: new Color(0.2, 0.2, 0.2, 1) }, [0, 5, 0], [0, 0, 0]);
      light({ type: "directional", intensity: 1 }, [0, 5, 0], [90, 0, 0]);
      sync();
      expect(lighting.mainLight.direction[1]).toBeCloseTo(1); // white at 1 outshines dark grey at 2
    });
  });

  it("falls back to (0.4, 1, -0.6) and white when the World's Lights include no directional one", () => {
    light({ type: "point" });
    sync();
    const len = Math.hypot(0.4, 1, 0.6);
    expect(lighting.mainLight.direction[1]).toBeCloseTo(1 / len);
    expect(lighting.mainLight.direction[2]).toBeCloseTo(-0.6 / len);
    expect(lighting.mainLight.color).toEqual([1, 1, 1]);
  });

  it("dispose leaves no lights in the scene, and can be called twice", () => {
    light({ type: "directional" });
    light({ type: "point" });
    sync();
    expect(scene.lights.length).toBeGreaterThan(0);
    expect(Array.isArray(lighting.shadows())).toBe(true);
    lighting.dispose();
    expect(scene.lights).toHaveLength(0);
    expect(scene.environmentTexture).toBeNull();
    expect(lighting.shadows()).toEqual([]);
    lighting.dispose();
  });

  it("brings the defaults back when the World's Lights are disabled", () => {
    const l = light({ type: "point" });
    sync();
    expect(byName("myco.default.sun")!.isEnabled()).toBe(false);
    l.enabled = false;
    sync();
    expect(byName("myco.default.sun")!.isEnabled()).toBe(true);
  });

  it("keeps the light set steady as Lights come, go and switch off, so materials keep their compiled shaders", () => {
    // A material's shader is compiled per light count and types; a change recompiles every lit material.
    const first = light({ type: "point", intensity: 2 }, [1, 0, 0]);
    first.node.name = "first";
    light({ type: "spot" }, [2, 0, 0]);
    sync();
    const enabled = () => scene.lights.filter((l) => l.isEnabled() && !l.name.startsWith("myco.default"));
    const before = enabled();
    const babylonFirst = byName("light:first")!;
    expect(babylonFirst.intensity).toBe(2);

    first.enabled = false;
    sync();
    expect(enabled()).toEqual(before); // still there, dark
    expect(babylonFirst.intensity).toBe(0);
    expect(byName("myco.default.sun")!.isEnabled()).toBe(false); // the spot still lights the World

    first.enabled = true;
    GameObject.destroy(first.node);
    lighting.release(first); // as the renderer does when a component goes
    sync();
    expect(enabled()).toEqual(before); // parked at zero intensity, not disposed
    expect(babylonFirst.intensity).toBe(0);

    const spot = light({ type: "spot", intensity: 3 }, [5, 6, 7]);
    spot.node.name = "second spot";
    sync();
    expect(enabled()).toHaveLength(before.length); // a parked point light made room for a type there wasn't one of
    const next = light({ type: "point", intensity: 4 }, [5, 6, 7]);
    next.node.name = "lantern";
    const settled = enabled();
    sync();
    expect(enabled()).toEqual(settled); // a parked light took it: no new light, no recompile
    const lantern = byName("light:lantern") as PointLight;
    expect(lantern.intensity).toBe(4);
    expect(lantern.position.asArray()).toEqual([5, 6, 7]);
  });

  it("reserves dark point lights up to a material's 8 once there's one, so later lanterns don't recompile", () => {
    light({ type: "directional" });
    light({ type: "point" });
    sync();
    const lights = () => scene.lights.filter((l) => l.isEnabled() && !l.name.startsWith("myco.default"));
    const reserved = lights();
    expect(reserved).toHaveLength(8);
    expect(reserved.filter((l) => l.intensity === 0)).toHaveLength(6);
    for (let i = 0; i < 5; i++) light({ type: "point" }, [i, 0, 0]);
    sync();
    expect(lights()).toEqual(reserved); // every new lantern took a reserved slot
    light({ type: "spot" }); // a new type gives up the last reserved slot rather than fall past the 8
    sync();
    expect(lights()).toHaveLength(8);
    expect(byName("light:light spot")!.isEnabled()).toBe(true);
  });

  it("reserves nothing for a World without point lights", () => {
    light({ type: "directional" });
    sync();
    expect(scene.lights.filter((l) => l.name === "myco.parked")).toHaveLength(0);
  });

  it("disposes of a gone Light's Babylon light rather than keep more than a material can use", () => {
    const lights = Array.from({ length: 9 }, (_, i) => light({ type: "point" }, [i, 0, 0]));
    sync();
    for (const l of lights) {
      GameObject.destroy(l.node);
      lighting.release(l);
    }
    sync();
    expect(scene.lights.filter((l) => !l.name.startsWith("myco.default")).length).toBeLessThanOrEqual(8);
  });

  it("asks for a shadow map the tier's size for a shadow-casting light, covering its shadow area", () => {
    Graphics.quality = "High";
    light({ type: "directional", castShadows: true, shadowArea: 30 }, [0, 10, 0], [90, 0, 0]);
    sync();
    const sun = byName("light:light directional") as DirectionalLight;
    expect(shadows).toHaveLength(1);
    expect(shadows[0].light).toBe(sun);
    expect(shadows[0].cascaded).toBe(false); // cascades follow a camera; there is none here
    expect(shadows[0].mapSize).toBe(SHADOW_MAP_SIZE[Graphics.tier.shadows]);
    expect([sun.orthoLeft, sun.orthoRight]).toEqual([-15, 15]);
    expect(sun.shadowMinZ).toBe(0);
    expect(sun.shadowMaxZ).toBe(60);
    expect(sun.position.y).toBeCloseTo(40); // moved back along the light by twice the half-area
  });

  it("fits a sun's single map to the camera's view out to the tier's shadow distance, at least 1024 texels (ADR 0719)", () => {
    Graphics.quality = "Low"; // one cascade, 512 maps, 30 m
    const camera = new TargetCamera("view", new Vector3(100, 2, 0), scene);
    camera.computeWorldMatrix();
    light({ type: "directional", castShadows: true, shadowArea: 250 }, [0, 10, 0], [90, 0, 0]);
    engine.step(1 / 60);
    lighting.sync(World.require(), camera, 1000);
    const [request] = lighting.shadows();
    const sun = byName("light:light directional") as DirectionalLight;
    expect(request.cascaded).toBe(false);
    expect(request.mapSize).toBe(1024);
    // About the view's 30 m, not the 250 m area, and around the camera (here straight below it: the light points down).
    expect(sun.orthoRight).toBeGreaterThan(15);
    expect(sun.orthoRight).toBeLessThan(40);
    expect(sun.position.x).toBeCloseTo(100, 0);
    // Its normal bias grows with its texel.
    expect(request.normalBias).toBeGreaterThan(0.02); // the default
  });

  it("asks for smaller maps for local lights: a spot light's half the tier's size, a point light's cube faces a quarter (ADR 0709 §4)", () => {
    Graphics.quality = "Ultra";
    const size = SHADOW_MAP_SIZE[Graphics.tier.shadows];
    light({ type: "spot", castShadows: true }, [0, 5, 0]);
    light({ type: "point", castShadows: true }, [4, 5, 0]);
    sync();
    const bySize = Object.fromEntries(shadows.map((s) => [s.light.name, s.mapSize]));
    expect(bySize["light:light spot"]).toBe(size / 2);
    expect(bySize["light:light point"]).toBe(size / 4);
  });

  it("casts spot and point lights through virtual shadow maps where they run, with no Babylon shadow map (ADR 0782 T24)", () => {
    Graphics.quality = "High"; // virtual shadows on
    // WebGPU with a device, as `virtualShadowsRun` asks (NullEngine has no compute, so the many-lights pass stays off).
    Object.defineProperty(babylon, "isWebGPU", { get: () => true, configurable: true });
    (babylon as unknown as { _device: unknown })._device = {};
    try {
      light({ type: "spot", castShadows: true }, [0, 5, 0]);
      light({ type: "point", castShadows: true }, [4, 5, 0]);
      light({ type: "point", castShadows: false }, [8, 5, 0]);
      sync();
      expect(shadows.map((s) => s.light.name)).toEqual([]);
      for (const name of ["light:light spot", "light:light point"]) expect(scene.getLightByName(name)!.shadowEnabled, name).toBe(false);
      // The switch off: Babylon's maps again.
      Graphics.virtualShadows = false;
      sync();
      expect(shadows.map((s) => s.light.name).sort()).toEqual(["light:light point", "light:light spot"]);
      expect(scene.getLightByName("light:light spot")!.shadowEnabled).toBe(true);
    } finally {
      Graphics.virtualShadows = true;
      delete (babylon as unknown as { _device?: unknown })._device;
      Object.defineProperty(babylon, "isWebGPU", { get: () => false, configurable: true });
    }
  });

  it("gives cascades to as many directional lights as the tier's cascadedLights (ADR 0110)", () => {
    Graphics.quality = "High"; // 3 cascades, 2 cascaded lights
    const caps = babylon.getCaps();
    const minimum = caps.maxVaryingVectors;
    caps.maxVaryingVectors = 32; // a device with room for the extra values each cascaded light passes
    const camera = new TargetCamera("view", Vector3.Zero(), scene);
    light({ type: "directional", castShadows: true }, [0, 10, 0], [90, 0, 0]);
    light({ type: "directional", castShadows: true }, [0, 10, 0], [60, 0, 0]);
    light({ type: "directional", castShadows: true }, [0, 10, 0], [30, 0, 0]);
    engine.step(1 / 60);
    const resolve = () => {
      lighting.sync(World.require(), camera, 1000);
      return lighting.shadows();
    };
    const requests = resolve();
    expect(requests.map((r) => r.cascaded)).toEqual([true, true, false]);
    expect(requests[0].numCascades).toBe(Graphics.tier.shadowCascades);
    expect(lighting.state().cascadedLights).toBe(2);
    Graphics.quality = "Ultra"; // 4
    engine.step(1 / 60);
    expect(resolve().every((r) => r.cascaded)).toBe(true);
    caps.maxVaryingVectors = 16; // at WebGPU's minimum: one light only
    engine.step(1 / 60);
    expect(resolve().filter((r) => r.cascaded)).toHaveLength(1);
    caps.maxVaryingVectors = minimum;
  });

  it("takes the shadow map away when the tier turns shadows off", () => {
    Graphics.quality = "High";
    light({ type: "directional", castShadows: true });
    sync();
    expect(shadows).toHaveLength(1);
    const off = Graphics.tiers.find((name) => {
      Graphics.quality = name;
      return Graphics.tier.shadows === "off";
    });
    if (!off) return; // every tier has shadows in this project
    sync();
    expect(shadows).toEqual([]);
  });

  it("leaves shadowEnabled on only for lights with a shadow map, so Babylon's per-render toggle never dirties meshes", () => {
    Graphics.quality = "High";
    light({ type: "directional", castShadows: true }, [0, 10, 0], [90, 0, 0]);
    light({ type: "point" }, [1, 2, 3]);
    sync();
    expect(byName("light:light directional")!.shadowEnabled).toBe(true);
    expect(byName("light:light point")!.shadowEnabled).toBe(false);
    expect(byName("myco.default.sun")!.shadowEnabled).toBe(false);
    // A frame changes nothing, so no mesh is marked as needing its shader defines rebuilt.
    const dirty = litProbe(scene);
    sync();
    expect(dirty()).toBe(false);
    byName("light:light point")!.shadowEnabled = true; // what the probe sees when a toggle does dirty meshes
    expect(dirty()).toBe(true);
  });

  it("keeps an off shadow-casting light's shadow map, undrawn, so turning it on changes no material (ADR 0699)", () => {
    Graphics.quality = "High";
    light({ type: "directional", castShadows: true }, [0, 10, 0], [90, 0, 0]);
    const lantern = light({ type: "point", castShadows: true }, [1, 2, 3]);
    lantern.enabled = false;
    sync();
    const babylon = byName("light:light point")!;
    expect(babylon.shadowEnabled).toBe(true);
    expect(babylon.intensity).toBe(0);
    expect(shadows.map((s) => [s.light, s.drawn])).toEqual([[byName("light:light directional"), true], [babylon, false]]);
    // Lit: its map is drawn, and no lit mesh needs its shader defines rebuilt.
    const dirty = litProbe(scene);
    lantern.enabled = true;
    sync();
    expect(shadows.find((s) => s.light === babylon)?.drawn).toBe(true);
    expect(babylon.intensity).toBeGreaterThan(0);
    expect(dirty()).toBe(false);
  });

  it("parks a shadow-casting point light that went away with its map, undrawn, for the next one to take without a recompile (ADR 0700 §4)", () => {
    Graphics.quality = "High";
    light({ type: "directional", castShadows: true }, [0, 10, 0], [90, 0, 0]);
    const brazier = light({ type: "point", castShadows: true }, [1, 2, 3]);
    sync();
    const babylon = byName("light:light point")!;
    GameObject.destroy(brazier.node);
    lighting.release(brazier);
    sync();
    // Parked: dark, still shadow-enabled, its map asked for and not drawn.
    expect(babylon.intensity).toBe(0);
    expect(babylon.shadowEnabled).toBe(true);
    expect(shadows.find((s) => s.light === babylon)?.drawn).toBe(false);
    // The next shadow-casting point light takes it: its map is drawn again, and no lit mesh needs new defines.
    const dirty = litProbe(scene);
    const next = light({ type: "point", castShadows: true, intensity: 4 }, [5, 6, 7]);
    next.node.name = "second brazier";
    sync();
    expect(babylon.name).toBe("light:second brazier");
    expect(shadows.find((s) => s.light === babylon)?.drawn).toBe(true);
    expect(dirty()).toBe(false);
  });

  describe("area lights, IES profiles and soft shadows (ADR 0688)", () => {
    type Edges = { _width: Vector3; _height: Vector3 };
    const areaLights = () => scene.lights.filter((l): l is RectAreaLight => l instanceof RectAreaLight);

    it("makes a Babylon RectAreaLight for an area Light, width × height facing its node's +Z, with the engine's own LTC tables", async () => {
      Graphics.quality = "High";
      light({ type: "area", width: 2, height: 0.5, intensity: 3 }, [1, 2, 3]);
      sync();
      const [area] = areaLights();
      expect(area.name).toBe("light:light area");
      expect(area.position.asArray()).toEqual([1, 2, 3]);
      expect(area.intensity).toBe(3);
      const edges = area as unknown as Edges;
      // Babylon lights the side -(width × height) faces: (-X) × Y = -Z, so the light faces +Z, the node's forward.
      expect(edges._width.asArray().map((v) => v + 0)).toEqual([-2, 0, 0]);
      expect(edges._height.asArray()).toEqual([0, 0.5, 0]);
      const n = Vector3.Cross(edges._width, edges._height).scale(-1);
      expect(n.z).toBeGreaterThan(0);
      const tables = (scene as unknown as { _ltcTextures?: { LTC1: BaseTexture; LTC2: BaseTexture } })._ltcTextures;
      expect(tables).toBeDefined(); // filled before Babylon would fetch its own from its CDN
      expect(tables!.LTC1.getSize()).toEqual({ width: 64, height: 64 });
      // The engine's copy loads into them: texel 0 of LTC1 and of LTC2 are the file's first eight half floats (NullEngine
      // keeps a raw texture's data as its buffer view; it never marks one ready).
      const file = new Uint16Array(new Uint8Array(readFileSync(new URL("../../../native/render/data/area_lights_ltc.bin", import.meta.url))).buffer);
      const data = (t: BaseTexture) => (t.getInternalTexture() as unknown as { _bufferView: Uint16Array | null })._bufferView;
      await vi.waitFor(() => expect(data(tables!.LTC2)).not.toBeNull());
      expect([...data(tables!.LTC1)!.slice(0, 4), ...data(tables!.LTC2)!.slice(0, 4)]).toEqual([...file.slice(0, 8)]);
      expect(data(tables!.LTC1)!.length).toBe(64 * 64 * 4);
      expect(shadows).toEqual([]); // area lights cast no shadow maps
    });

    it("lights only the tier's areaLights nearest the camera, and makes none on a tier without them", () => {
      Graphics.quality = "Low"; // areaLights 0
      for (let i = 0; i < 6; i++) light({ type: "area", castShadows: true }, [i * 10, 0, 0]);
      sync();
      expect(areaLights()).toHaveLength(0);
      Graphics.quality = "Medium"; // 4
      const camera = new TargetCamera("view", new Vector3(55, 0, 0), scene);
      camera.computeWorldMatrix();
      engine.step(1 / 60);
      lighting.sync(World.require(), camera, 1000);
      const lit = areaLights().filter((l) => l.intensity > 0).map((l) => l.position.x).sort((a, b) => a - b);
      expect(lit).toEqual([20, 30, 40, 50]); // the four nearest x = 55
      expect(areaLights()).toHaveLength(4); // the others were never made
      camera.position.set(-5, 0, 0);
      camera.computeWorldMatrix();
      engine.step(1 / 60);
      lighting.sync(World.require(), camera, 1000);
      expect(areaLights().filter((l) => l.intensity > 0).map((l) => l.position.x).sort((a, b) => a - b)).toEqual([0, 10, 20, 30]);
    });

    it("asks for PCSS shadow maps with the light's bias where the tier has soft shadows, and PCF where it hasn't", () => {
      Graphics.quality = "High"; // softShadows
      light({ type: "directional", castShadows: true, shadowQuality: "pcss", lightSize: 2, shadowBias: 0.001, shadowNormalBias: 0.05 }, [0, 10, 0], [90, 0, 0]);
      light({ type: "point", castShadows: true, shadowQuality: "pcss", shadowSoftness: 1 }, [0, 2, 0]);
      sync();
      expect(shadows.map((s) => s.filter)).toEqual(["pcss", "pcf"]); // point lights' cube maps have no PCSS
      expect(shadows[0].bias).toBe(0.001);
      // ADR 0719: a plain directional map's normal bias grows with its texel (its 20 m box over 2048 texels, medium kernel).
      expect(shadows[0].normalBias).toBeCloseTo(0.05 + (1.5 * 20) / 2048, 9);
      expect(shadows[0].lightSizeUV).toBeCloseTo(4 * Math.tan(Math.PI / 180));
      expect(shadows[1].kernel).toBe("high");
      expect([shadows[1].bias, shadows[1].normalBias]).toEqual([0.0005, 0.02]); // the defaults the shadow task had fixed
      Graphics.quality = "Medium"; // no soft shadows
      sync();
      expect(shadows.map((s) => s.filter)).toEqual(["pcf", "pcf"]);
      expect(shadows[0].lightSizeUV).toBe(0);
    });

    it("gives contact-shadow channels to the sun and then the nearest local lights with them on, none on a tier without them", () => {
      Graphics.quality = "High"; // contactShadows
      light({ type: "directional", contactShadows: true, contactShadowLength: 0.5 }, [0, 10, 0], [90, 0, 0]);
      for (let i = 0; i < 5; i++) light({ type: "point", contactShadows: true }, [i * 10, 0, 0]);
      light({ type: "point" }, [1, 0, 0]); // contact shadows off
      const camera = new TargetCamera("view", new Vector3(45, 0, 0), scene);
      camera.computeWorldMatrix();
      engine.step(1 / 60);
      lighting.sync(World.require(), camera, 1000);
      const c = lighting.contactShadows;
      expect(c.count).toBe(4);
      const channel = (i: number) => Array.from(c.data.subarray(i * 5, i * 5 + 5)).map((v) => Math.round(v * 1000) / 1000 + 0);
      expect(channel(0)).toEqual([1, 0, 1, 0, 0.5]); // toward the sun (it shines down), its length
      expect([1, 2, 3].map((i) => channel(i)[1]).sort((a, b) => a - b)).toEqual([20, 30, 40]); // the three nearest x = 45
      expect(channel(1)[0]).toBe(2);
      expect(channel(1)[4]).toBe(0.3); // the default length
      Graphics.quality = "Low"; // no contact shadows
      engine.step(1 / 60);
      lighting.sync(World.require(), camera, 1000);
      expect(lighting.contactShadows.count).toBe(0);
    });

    it("shapes a spot light by its IES profile once the profile loads, as a light of the scene's own", async () => {
      const ies = readFileSync(new URL("../render/lights/fixtures/downlight.ies", import.meta.url));
      Assets.addSource(Assets.fromObject({ "lamps/down.ies": `data:text/plain;base64,${ies.toString("base64")}` }));
      light({ type: "spot", iesProfile: "lamps/down.ies" });
      sync();
      const spot = byName("light:light spot") as SpotLight;
      expect(spot.iesProfileTexture).toBeNull(); // still loading
      await vi.waitFor(() => {
        sync();
        expect(spot.iesProfileTexture).not.toBeNull();
      });
      expect(spot.iesProfileTexture!.getSize()).toEqual({ width: 180, height: 1 });
      lighting.dispose();
      expect(spot.isDisposed()).toBe(true);
    });
  });

  describe("physical light units (ADR 0686)", () => {
    it("draws lux, candela and nits as they are, spreads lumen over the sphere or the rectangle, and leaves legacy and mismatched units alone", () => {
      light({ type: "directional", intensity: 100000, unit: "lux" });
      light({ type: "point", intensity: 800, unit: "lumen" });
      light({ type: "spot", intensity: 500, unit: "candela" });
      const area = light({ type: "area", intensity: 1000, unit: "lumen", width: 2, height: 0.5 });
      light({ type: "ambient", intensity: 0.5, unit: "lux" });
      sync();
      expect(byName("light:light directional")!.intensity).toBe(100000);
      expect(byName("light:light point")!.intensity).toBeCloseTo(800 / (4 * Math.PI));
      expect(byName("light:light spot")!.intensity).toBe(500);
      expect(byName("light:light area")!.intensity).toBeCloseTo(1000 / Math.PI);
      expect(byName("light:light ambient")!.intensity).toBe(0.5); // ambient lights have no unit
      area.unit = "nits";
      sync();
      expect(byName("light:light area")!.intensity).toBe(1000);
      area.unit = "lux"; // not an area light's unit: legacy
      sync();
      expect(byName("light:light area")!.intensity).toBe(1000);
    });

    it("shines a spot light with an IES profile in candela at the profile's peak candela times its intensity, once loaded", async () => {
      const ies = readFileSync(new URL("../render/lights/fixtures/downlight.ies", import.meta.url));
      Assets.addSource(Assets.fromObject({ "lamps/down.ies": `data:text/plain;base64,${ies.toString("base64")}` }));
      const l = light({ type: "spot", iesProfile: "lamps/down.ies", intensity: 2, unit: "candela" });
      sync();
      const spot = byName("light:light spot") as SpotLight;
      expect(spot.intensity).toBe(2); // the profile is still loading: candela as given
      await vi.waitFor(() => {
        sync();
        expect(spot.intensity).toBe(2000); // the fixture's 1,000 cd peak, twice
      });
      l.unit = "legacy";
      sync();
      expect(spot.intensity).toBe(2);
    });
  });
});

describe("clustered point and spot lights (ADR 0079)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let lighting: BabylonLighting;

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    // What Babylon checks before clustering on WebGL2 (NullEngine says no to all of it).
    Object.assign(babylon.getCaps(), { texelFetch: true, colorBufferFloat: true, blendFloat: true, shaderFloatPrecision: 23, maxVaryingVectors: 28 });
    Object.defineProperty(babylon, "version", { get: () => 2 });
    scene = new Scene(babylon);
    lighting = new BabylonLighting(scene, { studio: null }); // NullEngine can't make the studio room
  });

  afterEach(() => {
    Graphics.quality = Graphics.defaultQuality;
    scene.dispose();
    babylon.dispose();
    engine.dispose();
  });

  const light = (props: Record<string, unknown>, name: string, pos: [number, number, number] = [0, 0, 0]) => {
    const node = GameObject.create(name);
    node.transform!.position.set(...pos);
    return node.addBehavior(Light, props);
  };
  const sync = () => {
    engine.step(1 / 60);
    lighting.sync(World.require(), null, 1000);
  };
  const container = () => scene.lights.find((l) => l.getClassName() === "ClusteredLightContainer") as ClusteredLightContainer | undefined;
  const ownLights = () => scene.lights.filter((l) => l.isEnabled() && !l.name.startsWith("myco.default"));

  it("puts point and spot lights without shadows in one container, which is the only light materials see for them", () => {
    light({ type: "directional" }, "sun");
    light({ type: "point", range: 7 }, "lantern", [1, 2, 3]);
    light({ type: "spot" }, "beam");
    sync();
    expect(ownLights().map((l) => l.name)).toEqual(["light:sun", "myco.clustered"]);
    const lantern = container()!.lights.find((l) => l.name === "light:lantern") as PointLight;
    expect(lantern.position.asArray()).toEqual([1, 2, 3]);
    expect(lantern.range).toBe(7);
    expect(container()!.lights.map((l) => l.name)).toContain("light:beam");
    expect(scene.lights.filter((l) => l.name === "myco.parked")).toHaveLength(0); // nothing to reserve
  });

  it("lets lanterns come, go and switch off without touching the scene's light list (so no shader changes)", () => {
    light({ type: "directional" }, "sun");
    const first = light({ type: "point" }, "first");
    sync();
    const before = [...scene.lights];
    const lanterns = Array.from({ length: 12 }, (_, i) => light({ type: "point" }, `lantern ${i}`, [i, 0, 0])); // past 8: no limit
    sync();
    // A new lantern's Babylon light joins the scene for a moment before the container takes it, which
    // marks the meshes; switching off, parking and reusing lights doesn't.
    const dirty = litProbe(scene);
    first.enabled = false;
    sync();
    const babylonFirst = container()!.lights.find((l) => l.name === "light:first") as PointLight;
    expect(babylonFirst.intensity).toBe(0);
    expect(babylonFirst.range).toBeLessThan(0.01); // in almost no cluster
    for (const l of lanterns.slice(0, 6)) {
      GameObject.destroy(l.node);
      lighting.release(l);
    }
    sync();
    expect(scene.lights).toEqual(before);
    expect(dirty()).toBe(false);
    expect(container()!.lights).toHaveLength(13); // gone ones parked in the container
    light({ type: "point", intensity: 2 }, "late");
    sync();
    expect(container()!.lights).toHaveLength(13); // the late lantern took a parked light
    expect((container()!.lights.find((l) => l.name === "light:late") as PointLight).intensity).toBe(2);
  });

  it("keeps regular lights on a device with only WebGPU's minimum 16 values between shader stages", () => {
    babylon.getCaps().maxVaryingVectors = 16;
    light({ type: "point" }, "lantern");
    sync();
    expect(container()).toBeUndefined();
    expect(ownLights().map((l) => l.name)).toContain("light:lantern");
  });

  it("keeps a shadow-casting point light a light of the scene's own", () => {
    Graphics.quality = "High";
    light({ type: "point", castShadows: true }, "torch");
    sync();
    expect(ownLights().map((l) => l.name)).toContain("light:torch");
    expect(container()?.lights.some((l) => l.name === "light:torch") ?? false).toBe(false);
  });

  it("traces shadow-casting point and spot lights in the container only while a camera's draws read the many-lights pass (ADR 0783)", () => {
    // A WebGPU device with compute shaders, as the pass needs (the rig makes no GPU object of its own here).
    Object.defineProperty(babylon, "isWebGPU", { get: () => true });
    babylon.getCaps().supportComputeShaders = true;
    // The container's WebGPU form keeps its tiles in a storage buffer: a NullEngine has none, so they go nowhere.
    Object.assign(babylon, { _device: {}, _storageBuffers: [], createStorageBuffer: () => ({}), updateStorageBuffer: () => {}, clearStorageBuffer: () => {} });
    Graphics.quality = "High"; // manyLights "medium" with TAA, and shadow maps
    light({ type: "point", castShadows: true }, "torch");
    light({ type: "spot", castShadows: true, contactShadows: true }, "beam");
    light({ type: "point" }, "lantern");
    const camera = new TargetCamera("main", new Vector3(0, 0, -5), scene);
    const lit = () => ownLights().filter((l) => l.intensity > 0).map((l) => l.name);
    const inContainer = (name: string) => container()?.lights.some((l) => l.name === name && l.intensity > 0) ?? false; // parked ones are dark
    // The pass runs but no camera reads it yet (kernels compiling, or every camera ineligible): shadow maps, as today.
    sync();
    expect(inContainer("light:torch")).toBe(false);
    expect(inContainer("light:beam")).toBe(false);
    expect(lit()).toEqual(expect.arrayContaining(["light:torch", "light:beam"]));
    expect(inContainer("light:lantern")).toBe(true);
    // A camera's draws read the pass: the pass traces them, so they join the container with no shadow map.
    // ADR 0821: from the frame the camera's plan has the pass, not from the pass's first output.
    setManyLightsPlanned(scene, camera, true);
    sync();
    expect(inContainer("light:torch")).toBe(true);
    expect(inContainer("light:beam")).toBe(true);
    expect(lit()).not.toContain("light:torch"); // its old light parked, dark, for the next one (no shader change)
    // The camera loses the pass (an orthographic switch, the tier turned down): their shadow maps come back.
    setManyLightsPlanned(scene, camera, false);
    sync();
    expect(inContainer("light:torch")).toBe(false);
    expect(lit()).toEqual(expect.arrayContaining(["light:torch", "light:beam"]));
  });

  it("feeds the lit area lights to the many-lights pass only while every one of them can be (ADR 0783 T23)", () => {
    Object.defineProperty(babylon, "isWebGPU", { get: () => true });
    babylon.getCaps().supportComputeShaders = true;
    Object.assign(babylon, { _device: {}, _storageBuffers: [], createStorageBuffer: () => ({}), updateStorageBuffer: () => {}, clearStorageBuffer: () => {} });
    Graphics.quality = "High";
    light({ type: "area", width: 2, height: 1 }, "panel");
    const second = light({ type: "area", width: 1, height: 1 }, "sign", [5, 0, 0]);
    sync();
    expect(manyLightsFeed(scene).areas).toBe(2);
    second.cullingMask = 1; // a restricted layer mask: the pass lights every layer, so all area lights stay forward
    sync();
    expect(manyLightsFeed(scene).areas).toBe(0);
  });

  it("keeps a point light with contact shadows a light of the scene's own where the tier has them (ADR 0688)", () => {
    Graphics.quality = "High";
    light({ type: "point", contactShadows: true }, "candle");
    light({ type: "point" }, "lantern");
    sync();
    expect(ownLights().map((l) => l.name)).toContain("light:candle");
    expect(container()!.lights.map((l) => l.name)).toEqual(["light:lantern"]);
    Graphics.quality = "Low"; // no contact shadows: it clusters
    sync();
    expect(container()!.lights.map((l) => l.name)).toContain("light:candle");
  });

  it("clusters again for each camera in a frame (Babylon caches the first camera's)", () => {
    light({ type: "point" }, "lantern");
    sync();
    const c = container() as unknown as { _lightDataRenderId: number };
    c._lightDataRenderId = scene.getRenderId();
    reclusterForNextCamera(scene);
    expect(c._lightDataRenderId).toBe(-1);
  });
});

describe("environment maps (ADR 0053, 0113)", () => {
  let engine: Engine;
  let babylon: NullEngine;
  let scene: Scene;
  let lighting: BabylonLighting;
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;
  const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

  beforeEach(async () => {
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "faces/a.png": PIXEL,
        "env/box.cubemap.json": { format: "myco.cubemap@1", px: "faces/a.png", nx: "faces/a.png", py: "faces/a.png", ny: "faces/a.png", pz: "faces/a.png", nz: "faces/a.png" },
        "env/room.dds": "data:application/octet-stream;base64,", // a prefiltered cube; NullEngine never finishes loading it
      }),
    );
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    babylon = new NullEngine();
    scene = new Scene(babylon);
    lighting = new BabylonLighting(scene, { studio: null }); // NullEngine can't make the studio room
    warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    warn.mockRestore();
    error.mockRestore();
    lighting.dispose();
    scene.dispose();
    babylon.dispose();
    engine.dispose();
    Assets.clearSources();
  });

  const environment = (map: string) => GameObject.create("environment").addBehavior(Environment, { map });
  const missing = () => warn.mock.calls.filter((c: unknown[]) => /isn't in the project/.test(String(c[0])));

  it("loads a six-image cubemap asset, a JSON file with no URL of its own, from its faces", () => {
    environment("asset:env/box.cubemap.json");
    lighting.sync(World.require(), null, 100);
    expect(lighting.state().environment).toBe("env/box.cubemap.json");
    expect(missing()).toEqual([]);
  });

  it("lights the scene with a procedural sky's contributed bake, for the frames it's contributed in (ADR 0112, 0252)", () => {
    environment("asset:skies/day.sky.json");
    const bake = new BaseTexture(scene);
    lighting.contribute({ skyEnvironment: bake, skyFog: 0.5 });
    lighting.sync(World.require(), null, 100);
    expect(scene.environmentTexture).toBe(bake);
    expect(lighting.state()).toMatchObject({ environment: "", skybox: false }); // the sky draws itself; no map to load
    expect(lighting.settled()).toBe(true); // the sky's feature waits for its own bake
    lighting.sync(World.require(), null, 100); // the sky contributed nothing this frame
    expect(scene.environmentTexture).toBeNull();
    bake.dispose();
  });

  it("centres and sizes the one skybox for each camera before it draws, inside that camera's far plane", () => {
    // NullEngine can't upload a cube, so Babylon is told the map finished loading; the rig sees the rest as in a game.
    const loaded = vi.spyOn(CubeTexture.prototype, "isReady").mockReturnValue(true);
    try {
      GameObject.create("environment").addBehavior(Environment, { map: "asset:env/room.dds", skybox: true });
      lighting.sync(World.require(), null, 100);
      expect(lighting.state()).toMatchObject({ environment: "env/room.dds", environmentLoaded: true, skybox: true });
      const box = scene.getMeshByName("myco.skybox")!;
      const near = new TargetCamera("inset", new Vector3(3, 4, 5), scene);
      near.maxZ = 100;
      lighting.fit(near);
      expect(box.getAbsolutePosition().asArray()).toEqual([3, 4, 5]);
      const corner = 0.5 * box.scaling.x * Math.sqrt(3);
      expect(corner).toBeLessThan(100);
      expect(corner).toBeGreaterThan(50);
      const far = new TargetCamera("view", new Vector3(-2, 1, 6), scene);
      far.maxZ = 2000;
      lighting.fit(far);
      expect(box.getAbsolutePosition().asArray()).toEqual([-2, 1, 6]);
      expect(0.5 * box.scaling.x * Math.sqrt(3)).toBeGreaterThan(1000); // the editor view keeps its distant meshes in front of the sky
    } finally {
      loaded.mockRestore();
    }
  });

  it("still says so when the map isn't in the project", () => {
    environment("asset:env/gone.hdr");
    lighting.sync(World.require(), null, 100);
    expect(missing()).toHaveLength(1);
  });
});
