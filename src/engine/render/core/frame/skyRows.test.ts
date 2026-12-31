// The core frame's sky (task D12b of milestone CM4): a World's sky asset, or its live `Sky`, in the records behind the
// frame's settings, and the sun it hands the lights. Driven through a surface on the null device with the engine's own
// registrations (`parts.ts`) and the Sky plugin's feature, as a game has them; the records are read by a writer
// registered after the sky's, as the core is handed them. What is expected of them is `skyUniforms.ts`' and
// `skyMath.ts`' answer, or a number worked out by hand. What the core makes of it is `render-core/tests/kinds_sky.rs`'s.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Camera, Engine, GameObject, Graphics, SceneManager } from "../../../index";
import { Sky } from "../../../../plugins/sky/runtime/Sky";
import { defaultCloudLayer, formatSky, defaultSky, hexToLinear, type SkySettings } from "../../../sky/skyFormat";
import { bodyDirections, cloudLight, skyLight, turnSky } from "../../../sky/skyMath";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Environment, Fog, Light } from "../../components";
import { CLOUD_LAYER_FLAGS, CLOUD_VALUES, SKY_FLAGS, SKY_VALUES } from "../abi";
import { FRAME_RECORDS } from "../frameRecords";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type CoreFrameContext } from "./hooks";
import { worldReady } from "./worldReady";
import "./parts";

type Values = Record<string, number[]>;
interface Layout { readonly stride: number; readonly fields: Readonly<Record<string, { readonly offset: number; readonly type: string; readonly lanes: number }>> }

/** A record's fields, by its layout. */
function read(data: DataView, at: number, layout: Layout): Values {
  const out: Values = {};
  for (const [name, { offset, type, lanes }] of Object.entries(layout.fields)) {
    out[name] = Array.from({ length: lanes }, (_, i) => {
      if (type === "f64") return data.getFloat64(at + offset + 8 * i, true);
      if (type === "f32") return data.getFloat32(at + offset + 4 * i, true);
      if (type === "u32") return data.getUint32(at + offset + 4 * i, true);
      return type === "u16" ? data.getUint16(at + offset + 2 * i, true) : data.getUint8(at + offset + i);
    });
  }
  return out;
}

let world: World, surface: CoreSurface, context: CoreFrameContext;
let sky: Values | null = null, clouds: Values | null = null;
const files = new Map<string, unknown>();
const removers: (() => void)[] = [];

function frame(): void {
  surface.sync(world);
  surface.render(world);
}
/** Frames until `done` (what is being read lands between them). */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; !done(); i++) {
    if (i === 2000) throw new Error("2000 frames, and not yet");
    frame();
    await new Promise((next) => setTimeout(next, 1));
  }
}

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // just enough DOM for a surface to be made in Node (as `lightRows.test.ts`)
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  files.clear();
  files.set("s.json", { format: "myco.scene@1", nodes: [] });
  Assets.clearSources();
  Assets.addSource({ has: (path) => files.has(path), get: (path) => files.get(path) });
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  Graphics.quality = "High";
  sky = clouds = null;
  removers.push(
    registerRowWriter(() => (c) => {
      context = c;
      return {
        sync() {},
        prepare(_, settings) {
          sky = clouds = null;
          // (each starts on a multiple of eight behind the one before)
          const { data, length } = settings.records!;
          for (let at = 0; at < length; ) {
            const layout = Object.values(FRAME_RECORDS).find((l) => l.opcode === data.getUint16(at, true))!;
            if (layout === SKY_VALUES) sky = read(data, at, layout);
            if (layout === CLOUD_VALUES) clouds = read(data, at, layout);
            at = Math.ceil((at + layout.stride) / 8) * 8;
          }
        },
      };
    }),
  );
  world = World.require();
  GameObject.create("camera").addBehavior(Camera, { projection: "perspective" } as never);
  surface = new CoreSurface({ clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement, world.settings, "runtime", { device: "null" });
  expect(await surface.started).toBe(true);
});

afterEach(() => {
  surface.dispose();
  for (const remove of removers.splice(0)) remove();
  Assets.clearSources();
  Graphics.quality = "High";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The default sky changed by `edit`, as the project's file `path`. */
function asset(path: string, edit: (s: SkySettings) => void = () => {}): SkySettings {
  const s = defaultSky();
  edit(s);
  files.set(path, JSON.parse(formatSky(s)));
  Assets.notifyChanged(path);
  return s;
}
const environment = (values: Partial<Environment>): Environment => GameObject.create("environment").addBehavior(Environment, values as never) as unknown as Environment;
const close = (got: readonly number[], want: ArrayLike<number>, digits = 4): void => {
  expect(got.length).toBe(want.length);
  for (let i = 0; i < want.length; i++) expect(got[i], `lane ${i} of ${got}`).toBeCloseTo(want[i]!, digits);
};
const contributed = (): { direction: readonly number[]; intensity: number } | null => (context.renderHost.contributed.sun ?? null) as never;

describe("the World's sky in the frame's records (task D12b)", () => {
  it("is none without a sky asset, and none again once the World has none, its sun with it", async () => {
    const env = environment({ map: "" });
    for (let i = 0; i < 5; i++) frame();
    expect([sky, clouds]).toEqual([null, null]);
    asset("noon.sky.json");
    env.map = "asset:noon.sky.json";
    await until(() => sky !== null);
    expect(contributed()).not.toBeNull();
    env.enabled = false;
    frame();
    expect([sky, contributed()]).toEqual([null, null]);
  });

  it("is the asset's look, in light, turned by the Environment", async () => {
    const s = asset("a.sky.json", (d) => {
      d.sun.timeOfDay = 15;
      d.exposure = 0.5;
      Object.assign(d.sunDisc, { color: "#ff8000", size: 2, intensity: 7 });
      Object.assign(d.atmosphere, { rayleigh: 1.5, mie: 0.7, groundColor: "#808080" });
      Object.assign(d.horizon, { color: "#204060", height: 0.3, fogBlend: 0.6 });
      d.moon.enabled = false;
      d.stars.enabled = false;
    });
    environment({ map: "a.sky.json", rotation: 90 });
    await until(() => sky !== null);
    const { LIVE, GRADIENT, BAKE } = SKY_FLAGS, v = sky!;
    expect(v.flags![0]! & (LIVE | GRADIENT | BAKE)).toBe(LIVE | (s.mode === "gradient" ? GRADIENT : 0) | (s.lighting.bake ? BAKE : 0));
    const turned = turnSky(s, 90), { sun, moon } = bodyDirections(turned, 15);
    close(v.sunDirection!, sun);
    close(v.moonDirection!, moon);
    // a quarter turn takes the sun with it
    const still = bodyDirections(s, 15).sun;
    expect(Math.abs(sun[0]! * still[0]! + sun[2]! * still[2]!)).toBeLessThan(1e-6);
    close(v.sunDiscColor!, [1, 0.21586, 0]);
    close([v.sunDiscSize![0]!, v.sunDiscIntensity![0]!, v.exposure![0]!, v.rayleigh![0]!, v.mie![0]!], [2, 7, 0.5, 1.5, 0.7]);
    close(v.groundAlbedo!, [0.21586, 0.21586, 0.21586]);
    close(v.horizonColor!, hexToLinear("#204060"));
    close([v.horizonHeight![0]!, v.horizonBlend![0]!], [0.3, 0.6]);
    // neither the moon nor a star is there
    expect([v.moonLight![0], v.moonDiscIntensity![0], v.starBrightness![0], v.moonTexture![0], v.milkyWayTexture![0]]).toEqual([0, 0, 0, 0, 0]);
    // the light on level ground is the sky's own light, over π, before its exposure
    const light = skyLight(turned, 15), down = (light.intensity / v.unitScale![0]! / Math.SQRT2) * (Math.max(light.direction[1]!, 0) / Math.PI);
    close(v.groundLight!, light.color.map((c) => c * down), 3);
  });

  it("hands the lights its sun, or none where it does not drive it", async () => {
    const s = asset("a.sky.json", (d) => void (d.sun.timeOfDay = 10));
    environment({ map: "a.sky.json" });
    await until(() => sky !== null);
    close(contributed()!.direction, skyLight(s, 10).direction);
    expect(contributed()!.intensity).toBeCloseTo(skyLight(s, 10).intensity, 5);
    asset("a.sky.json", (d) => {
      d.sun.timeOfDay = 10;
      d.lighting.driveSunLight = false;
    });
    frame();
    expect(contributed()).toBeNull();
  });

  it("stands by a Light flagged as the sun, until the clock places it", async () => {
    asset("a.sky.json", (d) => void (d.sun.timeOfDay = 9));
    environment({ map: "a.sky.json" });
    const node = GameObject.create("sun");
    node.transform!.rotation.setFromEuler?.(0, 0, 0);
    const light = node.addBehavior(Light, { type: "directional", sun: true } as never) as unknown as Light;
    await until(() => sky !== null);
    // the light shines along its node's +Z, level: the sun is on the horizon, behind it
    close(sky!.sunDirection!, [0, 0, -1], 3);
    light.enabled = false;
    frame();
    close(sky!.sunDirection!, bodyDirections(defaultSky(), 9).sun, 3);
    light.enabled = true;
    frame();
    close(sky!.sunDirection!, [0, 0, -1], 3);
    GameObject.create("sky").addBehavior(Sky, { timeOfDay: 14 } as never);
    frame();
    close(sky!.sunDirection!, bodyDirections(defaultSky(), 14).sun, 3);
  });

  it("runs by the live Sky, its settings and its time, and asks for a bake at each rebake", async () => {
    asset("a.sky.json");
    environment({ map: "a.sky.json" });
    const live = GameObject.create("sky").addBehavior(Sky, { timeOfDay: 7 } as never) as unknown as Sky;
    await until(() => sky !== null);
    close(sky!.sunDirection!, bodyDirections(live.settings, 7).sun);
    const first = sky!.bakeVersion![0]!;
    expect(first).toBe(1);
    live.settings.exposure = 1.25;
    frame();
    expect(sky!.exposure![0]).toBe(1.25);
    live.timeOfDay = 18;
    frame();
    close(sky!.sunDirection!, bodyDirections(live.settings, 18).sun);
    const asked = sky!.bakeVersion![0]!;
    live.rebake();
    frame();
    expect(sky!.bakeVersion![0]).toBe(asked + 1);
  });

  it("asks for one bake of a sky that stands still, and another for a Fog, a turn and a tier", async () => {
    asset("a.sky.json", (d) => void (d.lighting.rebakeInterval = 0));
    const env = environment({ map: "a.sky.json" });
    await until(() => sky !== null);
    const bakes = (): number => {
      for (let i = 0; i < 4; i++) frame();
      return sky!.bakeVersion![0]!;
    };
    expect(bakes()).toBe(1);
    expect(bakes()).toBe(1);
    const fog = GameObject.create("fog").addBehavior(Fog, { heightFog: true, heightFogDensity: 0.02 } as never) as unknown as Fog;
    expect(bakes()).toBe(2);
    fog.heightFogDensity *= 1.001; // within what an eye would see
    expect(bakes()).toBe(2);
    fog.heightFogDensity *= 2;
    expect(bakes()).toBe(3);
    env.rotation = 45;
    expect(bakes()).toBe(4);
    Graphics.quality = "Low";
    expect(bakes()).toBe(5);
  });

  it("bakes a change that the rebake's interval puts off once that is over", async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(50_000);
    asset("a.sky.json", (d) => void (d.lighting.rebakeInterval = 0.5));
    environment({ map: "a.sky.json" });
    const live = GameObject.create("sky").addBehavior(Sky, { timeOfDay: 7 } as never) as unknown as Sky;
    await until(() => sky !== null);
    const at = (ms: number): number => {
      clock.mockReturnValue(50_000 + ms);
      frame();
      return sky!.bakeVersion![0]!;
    };
    expect(at(10)).toBe(1);
    live.settings.exposure = 2;
    expect([at(100), at(400), at(499)]).toEqual([1, 1, 1]);
    expect([at(700), at(1500), at(9000)]).toEqual([2, 2, 2]);
  });

  it("has its clouds, a layer a lane, marched by the tier, and leaves the sun to the volumetric ones' shadow", async () => {
    const s = asset("a.sky.json", (d) => {
      d.sun.timeOfDay = 12;
      Object.assign(d.clouds[0]!, { enabled: true, type: "volumetric", coverage: 0.8, density: 0.9, bottom: 1500, top: 3500, direction: 30, speed: 12, cloudType: 0.5, color: "#ffffff" });
      d.clouds.push({ ...defaultCloudLayer(), type: "flat", coverage: 0.4, altitude: 6 });
    });
    environment({ map: "a.sky.json", rotation: 60 });
    await until(() => clouds !== null);
    const c = clouds!, { ENABLED, VOLUMETRIC } = CLOUD_LAYER_FLAGS, turned = turnSky(s, 60);
    expect(c.layerFlags!.slice(0, 2)).toEqual([ENABLED | VOLUMETRIC, ENABLED]);
    close([c.coverage![0]!, c.coverage![1]!, c.density![0]!, c.bottom![0]!, c.top![0]!, c.altitude![1]!, c.speed![0]!, c.cloudType![0]!], [0.8, 0.4, 0.9, 1500, 3500, 6, 12, 0.5]);
    expect(c.direction![0]).toBeCloseTo(((30 + turned.sun.northOffset) * Math.PI) / 180, 4);
    const { lit, ambient } = cloudLight(turned, 12);
    close(c.light!, lit, 3);
    close(c.ambient!, ambient, 3);
    const high = c.viewSteps![0]!;
    expect(high).toBeGreaterThan(0);
    // the sun as the flat layer alone leaves it
    expect(contributed()!.intensity).toBeCloseTo(skyLight(turned, 12, 1).intensity, 5);
    expect(contributed()!.intensity).toBeGreaterThan(skyLight(turned, 12).intensity * 1.01);
    Graphics.quality = "Low"; // marched by no tier without them; still there, for their shadow
    frame();
    expect([clouds!.viewSteps![0], clouds!.layerFlags![0]]).toEqual([0, ENABLED | VOLUMETRIC]);
  });

  it("has settled once the World is lit by its bake, and says so", async () => {
    asset("a.sky.json", (d) => void (d.lighting.rebakeInterval = 0));
    const env = environment({ map: "a.sky.json" });
    let loaded = false;
    frame();
    const load = surface.loadReadiness(world, () => {}, Date.now() + 60_000).then(() => {
      expect(context.host.diagnostics().environmentSettled).toBe(1);
      loaded = true;
    });
    await until(() => loaded);
    await load;
    expect(surface.diagnostics().features.sky).toMatchObject({ active: true, drawn: true, bakes: 1, baked: true });
    // turned, it is lit by the sky as it was for some frames more
    env.rotation = 90;
    frame();
    expect([worldReady(context.host), surface.diagnostics().features.sky]).toMatchObject([false, { bakes: 2, baked: false }]);
    await until(() => worldReady(context.host));
    expect(context.host.diagnostics().environmentSettled).toBe(2);
  }, 60_000);

  it("allocates nothing while it stands still", async () => {
    asset("a.sky.json", (d) => void Object.assign(d.clouds[0]!, { enabled: true, type: "volumetric" }));
    environment({ map: "a.sky.json", rotation: 12.5 });
    GameObject.create("fog").addBehavior(Fog, { heightFog: true } as never);
    GameObject.create("sun").addBehavior(Light, { type: "directional", sun: true } as never);
    await until(() => sky !== null && context.host.diagnostics().environmentSettled === 1);
    const before = sky!.seconds![0]!;
    expect(await steadyAllocations(/skyRows\.ts/, frame, { tries: 40 })).toEqual([]);
    expect(sky!.seconds![0]).toBeGreaterThanOrEqual(before);
  }, 120_000);
});

