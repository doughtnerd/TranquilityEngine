// ADR 0690 §3, 0727: the sky a lightmap bake sees is the sky shader's own, at the scene's sun.
import { afterEach, describe, expect, it } from "vitest";
import { GameObject, Vector3 } from "../../../engine/index";
import { World } from "../../../engine/core/World";
import { Environment, Light } from "../../../engine/render/components";
import { DEFAULT_LIGHTMAP_SETTINGS } from "../../../engine/render/lightmaps/settings";
import { cpuSky } from "../../../engine/render/sky/cpuSky";
import { studioRadiance } from "../../../engine/render/studioRoom";
import { Assets, type AssetSource } from "../../../engine/scene/Assets";
import { defaultSky, formatSky, type SkySettings } from "../../../engine/sky/skyFormat";
import { skyLight } from "../../../engine/sky/skyMath";
import { bakeEnvironment, ENVIRONMENT_HEIGHT, ENVIRONMENT_WIDTH } from "./environmentMap";
import { sceneInputs } from "./sceneInputs";

const SKY = "skies/test.sky.json";
let source: AssetSource | null = null;
afterEach(() => {
  if (source) Assets.removeSource(source);
  source = null;
});

/** A clear physical sky with its sun `elevation` degrees up in the east (+X). */
function clearSky(elevation: number, patch: Partial<SkySettings> = {}): SkySettings {
  const s = defaultSky();
  return { ...s, physicalUnits: true, clouds: [], sun: { ...s.sun, placement: "manual", elevation, azimuth: 90 }, ...patch };
}

/** A World with an Environment naming `sky` (and optionally a sun Light), and its scene node. */
function scene(sky: SkySettings, env: { intensity?: number; rotation?: number } = {}, sunLight?: Vector3) {
  source = Assets.fromObject({ [SKY]: JSON.parse(formatSky(sky)) });
  Assets.addSource(source);
  const world = new World();
  return World._runIn(world, () => {
    const root = GameObject.create("scene");
    const e = GameObject.create("env", { parent: root }).addBehavior(Environment, { map: `asset:${SKY}`, ...env });
    let light: GameObject | null = null;
    if (sunLight) {
      light = GameObject.create("sun", { parent: root });
      light.transform!.eulerAngles = sunLight;
      light.addBehavior(Light, { type: "directional", sun: true });
    }
    return { world, root, env: e, light };
  });
}

/** The unit direction of texel (row, col) in the bake core's layout. */
function texelDirection(row: number, col: number): [number, number, number] {
  const theta = ((row + 0.5) / ENVIRONMENT_HEIGHT) * Math.PI;
  const phi = ((col + 0.5) / ENVIRONMENT_WIDTH - 0.5) * 2 * Math.PI;
  return [Math.sin(theta) * Math.sin(phi), Math.cos(theta), -Math.sin(theta) * Math.cos(phi)];
}

const luminance = (data: Float32Array, row: number, col: number) => {
  const o = (row * ENVIRONMENT_WIDTH + col) * 3;
  return 0.2126 * data[o]! + 0.7152 * data[o + 1]! + 0.0722 * data[o + 2]!;
};

/** The horizon texel (just above it) nearest the horizontal direction (x, z). */
function horizonTexel(x: number, z: number): [number, number] {
  const u = 0.5 + Math.atan2(x, -z) / (2 * Math.PI);
  return [ENVIRONMENT_HEIGHT / 2 - 1, Math.min(ENVIRONMENT_WIDTH - 1, Math.floor(u * ENVIRONMENT_WIDTH))];
}

/** Illuminance on level ground from the map's upper half. */
function groundIlluminance(data: Float32Array): number {
  let e = 0;
  for (let row = 0; row < ENVIRONMENT_HEIGHT / 2; row++) {
    const theta = ((row + 0.5) / ENVIRONMENT_HEIGHT) * Math.PI;
    const dOmega = (Math.PI / ENVIRONMENT_HEIGHT) * ((2 * Math.PI) / ENVIRONMENT_WIDTH) * Math.sin(theta);
    for (let col = 0; col < ENVIRONMENT_WIDTH; col++) e += luminance(data, row, col) * Math.cos(theta) * dOmega;
  }
  return e;
}

describe("the lightmap bake's environment", () => {
  it("is the studio room without an Environment", () => {
    const { environment, problems } = bakeEnvironment(null, new World());
    expect(problems).toEqual([]);
    const [r, g, b] = studioRadiance(...texelDirection(3, 10));
    const o = (3 * ENVIRONMENT_WIDTH + 10) * 3;
    expect([environment.data[o], environment.data[o + 1], environment.data[o + 2]]).toEqual([Math.fround(r), Math.fround(g), Math.fround(b)]);
  });

  it("draws a sky asset with the sky shader's own colour, for a bake frame, times the Environment's intensity", () => {
    const sky = clearSky(20);
    const { world, env } = scene(sky, { intensity: 2 });
    const { environment, problems } = bakeEnvironment(env, world);
    expect(problems).toEqual([]);
    const drawn = cpuSky({ settings: sky, time: sky.sun.timeOfDay, seconds: 0, rotation: 0, intensity: 1, fog: null, baking: true, moonTexture: false, milkyWayTexture: false, cloudQuality: "off", clouds: null });
    for (const [row, col] of [[2, 5], [12, 40], [15, 16], [24, 30]] as const) {
      const want = drawn(texelDirection(row, col));
      const o = (row * ENVIRONMENT_WIDTH + col) * 3;
      for (let c = 0; c < 3; c++) expect(environment.data[o + c]).toBeCloseTo(want[c]! * 2, 2);
    }
  });

  it("lights level ground with a plausible clear sky: hundreds of nits at the zenith, less than the sun's direct light", () => {
    const sky = clearSky(45);
    const { world, env } = scene(sky);
    const { environment } = bakeEnvironment(env, world);
    const zenith = luminance(environment.data, 0, 0);
    expect(zenith).toBeGreaterThan(300);
    expect(zenith).toBeLessThan(5000);
    const light = skyLight(sky);
    const direct = light.intensity * light.direction[1]!;
    const diffuse = groundIlluminance(environment.data);
    expect(diffuse).toBeGreaterThan(direct * 0.03);
    expect(diffuse).toBeLessThan(direct * 0.5);
  });

  it("puts the sun where the runtime does: the sky's own, a Light flagged sun, and turned by the Environment's rotation", () => {
    // The asset's sun is low in the east: the eastern horizon is the bright one.
    let { world, env } = scene(clearSky(8));
    let data = bakeEnvironment(env, world).environment.data;
    expect(luminance(data, ...horizonTexel(1, 0))).toBeGreaterThan(luminance(data, ...horizonTexel(-1, 0)) * 1.5);

    // Turned 180° by the Environment, the western one is.
    ({ world, env } = scene(clearSky(8), { rotation: 180 }));
    data = bakeEnvironment(env, world).environment.data;
    expect(luminance(data, ...horizonTexel(-1, 0))).toBeGreaterThan(luminance(data, ...horizonTexel(1, 0)) * 1.5);

    // A Light flagged sun places it: the brighter horizon is the one the light comes from.
    const placed = scene(clearSky(60), {}, new Vector3(0.15, 2.4, 0));
    const f = placed.light!.transform!.localToWorld.forward;
    const toward = [-f.x, -f.z];
    expect(-f.y).toBeGreaterThan(0); // above the horizon
    data = bakeEnvironment(placed.env, placed.world).environment.data;
    expect(luminance(data, ...horizonTexel(toward[0]!, toward[1]!))).toBeGreaterThan(luminance(data, ...horizonTexel(-toward[0]!, -toward[1]!)) * 1.5);
  });

  it("marks the bake out of date when a Light flagged sun moves the sky's sun", () => {
    const at = (euler: Vector3) => {
      const { world, root } = scene(clearSky(30), {}, euler);
      return sceneInputs(world, root, DEFAULT_LIGHTMAP_SETTINGS).inputHash;
    };
    const a = at(new Vector3(0.3, 1, 0));
    expect(at(new Vector3(0.3, 1, 0))).toBe(a);
    expect(at(new Vector3(0.3, 2, 0))).not.toBe(a);
  });
});
