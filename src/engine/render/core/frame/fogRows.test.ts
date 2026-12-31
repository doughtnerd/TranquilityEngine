// The core frame's fog (task D12a of milestone CM4): a World's `Fog` in the frame's settings, and its `FogVolume`s in the
// core's fog volume table (16). Driven through a surface on the null device with the engine's own registrations
// (`parts.ts`). The settings are read by a writer registered after the fog's, as the core is handed them; the volumes
// from the core's table and from the list it makes of the ones a view draws. What the core makes of both is
// `render-core/tests/{lights_fog_vectors,kinds_froxels}.rs`'s.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Camera, Color, Engine, GameObject, Graphics, SceneManager, Vector3 } from "../../../index";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Fog, FogVolume, IndoorFog } from "../../components";
import { renderSpace } from "../../renderOrigin";
import { FOG_FLAGS, FOG_MODE_EXPONENTIAL, FOG_MODE_LINEAR, FOG_MODE_NONE, FOG_VOLUME, FOG_VOLUME_FLAGS, FRAME_SETTINGS, LIGHTS_BLOCK_FOG_VOLUMES, PARTICLE_QUALITY_HIGH, PARTICLE_QUALITY_LOW, PARTICLE_QUALITY_MEDIUM, STATUS_OK } from "../abi";
import { clearFog, writeFog, type FogInputs } from "../fog/fogInputs";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type CoreFrameContext } from "./hooks";
import "./parts";

const { HEIGHT, AFFECTS_SKYBOX, LIT, VOLUMETRIC, TEMPORAL, SAMPLING_JITTERED, SAMPLING_SUPERSAMPLED } = FOG_FLAGS;
const { LIVE, ENABLED, VOLUMETRIC_ONLY } = FOG_VOLUME_FLAGS;
const F = FRAME_SETTINGS.fields;

/** The fog of a settings record, by the record's own fields. */
function record(inputs: FogInputs): Record<string, number | number[]> {
  const data = new DataView(new ArrayBuffer(FRAME_SETTINGS.stride + 16));
  // (so a field nothing writes shows)
  new Uint8Array(data.buffer).fill(0x41);
  writeFog(data, 16, inputs);
  const four = (field: { offset: number }): number[] => [0, 4, 8, 12].map((i) => +data.getFloat32(16 + field.offset + i, true).toFixed(4));
  return {
    mode: data.getUint8(16 + F.fogMode.offset),
    flags: data.getUint8(16 + F.fogFlags.offset),
    material: data.getUint32(16 + F.fogMaterial.offset, true),
    color: four(F.fogColor),
    distance: four(F.fogDistance),
    height: four(F.heightFog),
    volumetric: four(F.volumetricFog),
    albedo: four(F.fogAlbedo),
    wind: four(F.fogWind), // and `fogGrid`
    light: four(F.fogLight),
    particles: data.getUint8(16 + F.particleQuality.offset),
  };
}

let world: World, surface: CoreSurface, context: CoreFrameContext, said: Record<string, number | number[]>, written: number;
const removers: (() => void)[] = [];

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

function frame(): Record<string, number | number[]> {
  surface.sync(world);
  surface.render(world);
  return said;
}

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // just enough DOM for a surface to be made in Node (as `lightRows.test.ts`)
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  Graphics.quality = "High";
  removers.push(
    registerRowWriter(() => (c) => {
      context = c;
      const mark = c.host.meshes.markWritten.bind(c.host.meshes);
      vi.spyOn(c.host.meshes, "markWritten").mockImplementation((table, handle) => {
        if (table === FOG_VOLUME) written++;
        return mark(table, handle);
      });
      return { sync() {}, prepare: (_, settings) => void (said = record(settings)) };
    }),
  );
  written = 0;
  world = World.require();
  surface = new CoreSurface({ clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement, world.settings, "runtime", { device: "null" });
  expect(await surface.started).toBe(true);
  // the writers load one after another: the fog's is there once a Fog is said (bounded)
  const probe = GameObject.create("probe").addBehavior(Fog, {} as never) as unknown as Fog;
  for (let i = 0; i < 1000 && frame().mode === FOG_MODE_NONE; i++) await tick();
  expect(said.mode).toBe(FOG_MODE_LINEAR);
  destroy(probe);
});

afterEach(() => {
  surface.dispose();
  for (const remove of removers.splice(0)) remove();
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const destroy = (component: Fog | FogVolume): void => {
  GameObject.destroy(component.gameObject);
  world.applyDestroys();
};
const fog = (values: Partial<Fog>, name = "fog"): Fog => GameObject.create(name).addBehavior(Fog, values as never) as unknown as Fog;
const volume = (values: Partial<FogVolume>, at: [number, number, number] = [0, 0, 0]): FogVolume => {
  const node = GameObject.create("volume");
  node.transform!.position.set(...at);
  return node.addBehavior(FogVolume, values as never) as unknown as FogVolume;
};
const camera = (depth: number, at: [number, number, number]): Camera => {
  const node = GameObject.create(`camera ${depth}`);
  node.transform!.position.set(...at);
  return node.addBehavior(Camera, { projection: "perspective", depth } as never) as unknown as Camera;
};

/** The live rows of the core's table, by their owner's entity. */
function rows(): Map<number, Record<string, number | number[]>> {
  const t = context.host.table(FOG_VOLUME), out = new Map<number, Record<string, number | number[]>>();
  const list = (column: Float32Array, row: number, lanes: number): number[] => Array.from(column.subarray(row * lanes, row * lanes + lanes), (v) => +v.toFixed(4) + 0);
  for (let row = 1; row < t.flags.length; row++) {
    if (!(t.flags[row]! & LIVE)) continue;
    out.set(t.owner[row]!, { flags: t.flags[row]!, world: list(t.world, row, 16), look: list(t.colorDensity, row, 4), falloff: +t.falloff[row]!.toFixed(4), noise: list(t.noise, row, 4), wind: list(t.wind, row, 4), material: t.material[row]! });
  }
  return out;
}

/** The entities of the volumes the core lists for the frame's views, in its order. */
function listed(): number[] {
  const memory = context.host.memory, out = memory.call.args_ptr() >>> 0;
  memory.sync();
  if (memory.call.lights_block(LIGHTS_BLOCK_FOG_VOLUMES, out) !== STATUS_OK) return [];
  const at = memory.u32[out >>> 2]! >>> 2, count = memory.u32[(out >>> 2) + 1]!;
  return Array.from(memory.u32.subarray(at, at + count), (row) => context.host.table(FOG_VOLUME).owner[row]!);
}

const NOTHING = { mode: 0, flags: 0, material: 0, color: [0, 0, 0, 0], distance: [0, 0, 0, 0], height: [0, 0, 0, 0], volumetric: [0, 0, 0, 0], albedo: [0, 0, 0, 0], wind: [0, 0, 0, 0], light: [0, 0, 0, 0], particles: 0 };

describe("the World's Fog in the frame's settings (task D12a)", () => {
  it("is every field of the component, as it has them", () => {
    camera(0, [0, 0, 0]);
    fog({
      mode: "exponential", color: new Color(0.1, 0.2, 0.3), colorMode: "lit", near: 3, far: 77, density: 0.04, affectsSkybox: true, skyboxFog: 0.6,
      heightFog: true, heightFogDensity: 0.07, heightFogBase: 5, heightFogFalloff: 0.3,
      volumetric: true, volumetricDistance: 60, albedo: new Color(0.9, 0.8, 0.7), anisotropy: -0.4, ambient: 0.25, noise: 0.35, noiseScale: 9, wind: new Vector3(1, 2, 3),
      temporal: true, volumetricSampling: "jittered", material: "mist.mat.json",
    });
    expect(frame()).toEqual({
      mode: FOG_MODE_EXPONENTIAL,
      flags: HEIGHT | AFFECTS_SKYBOX | LIT | VOLUMETRIC | TEMPORAL | SAMPLING_JITTERED,
      material: 0, // a fog graph is not drawn: the built-in fog stands in its place
      color: [0.1, 0.2, 0.3, 0],
      distance: [3, 77, 0.04, 0.6],
      height: [0.07, 5, 0.3, 0],
      volumetric: [60, -0.4, 0.25, 0.35],
      albedo: [0.9, 0.8, 0.7, 9],
      wind: [1, 2, 3, 2], // the High tier's grid, medium
      light: [0, 0, 0, 0],
      particles: PARTICLE_QUALITY_HIGH,
    });
  });

  it("says each switch by itself, and each curve", () => {
    const f = fog({ temporal: false, volumetric: false });
    expect(frame()).toMatchObject({ mode: FOG_MODE_LINEAR, flags: 0 });
    f.mode = "none";
    expect(frame().mode).toBe(FOG_MODE_NONE);
    const switches: [Partial<Fog>, number][] = [[{ heightFog: true }, HEIGHT], [{ affectsSkybox: true }, AFFECTS_SKYBOX], [{ colorMode: "lit" }, LIT], [{ volumetric: true }, VOLUMETRIC], [{ temporal: true }, TEMPORAL], [{ volumetricSampling: "jitteredSupersampled" }, SAMPLING_SUPERSAMPLED]];
    for (const [values, flag] of switches) {
      const before = Object.fromEntries(Object.keys(values).map((key) => [key, f[key as keyof Fog]]));
      Object.assign(f, values);
      expect(frame().flags, JSON.stringify(values)).toBe(flag);
      Object.assign(f, before);
    }
    expect(frame().flags).toBe(0);
  });

  it("is the first active one's, and nothing without one", () => {
    const first = fog({ near: 1 }), second = fog({ near: 2 });
    expect(frame().distance).toMatchObject({ 0: 1 });
    first.enabled = false;
    expect(frame().distance).toMatchObject({ 0: 2 });
    second.gameObject.setActive(false);
    // what the frames before set is gone with it
    expect(frame()).toEqual(NOTHING);
  });

  it("has the tier's grid, and is no volumetric fog on a tier with none", () => {
    fog({ volumetric: true, temporal: false });
    const grids = [["Low", 0], ["Medium", 1], ["High", 2], ["Ultra", 3]] as const;
    for (const [tier, grid] of grids) {
      Graphics.quality = tier;
      expect([tier, (frame().wind as number[])[3], said.flags]).toEqual([tier, grid, grid ? VOLUMETRIC : 0]);
    }
  });

  it("has the main camera's share of indoor fog, whichever camera was made first", () => {
    fog({ mode: "exponential" });
    camera(1, [0, 0, 0]);
    const main = camera(-1, [50, 0, 0]);
    const room = GameObject.create("room");
    room.addBehavior(IndoorFog, { size: new Vector3(10, 10, 10), factor: 0.25 } as never);
    expect(frame().light).toEqual([0, 0, 0, 0]);
    main.gameObject.transform!.position.set(1, 0, 0);
    expect(frame().light).toEqual([0, 0, 0, 0.75]);
    main.enabled = false;
    room.transform!.position.set(50, 0, 0);
    expect(frame().light).toEqual([0, 0, 0, 0]);
  });
});

describe("the World's fog volumes in the core's table (task D12a)", () => {
  it("hold the component's fields and the unit sphere's matrix, and the core lists them for a view", () => {
    camera(0, [0, 0, -20]);
    const v = volume({ density: 0.4, color: new Color(0.2, 0.4, 0.6), falloff: 0.5, radius: 3, noise: 0.7, noiseScale: 6, wind: new Vector3(4, 5, 6), volumetricOnly: false, material: "smoke.mat.json" }, [1, 2, 3]);
    v.gameObject.transform!.scale.set(2, 1, 0.5);
    frame();
    frame();
    expect(rows()).toEqual(new Map([[v.gameObject.entity, {
      flags: LIVE | ENABLED,
      world: [6, 0, 0, 0, 0, 3, 0, 0, 0, 0, 1.5, 0, 1, 2, 3, 1],
      look: [0.2, 0.4, 0.6, 0.4],
      falloff: 0.5,
      noise: [0.7, 6, 0, 0],
      wind: [4, 5, 6, 0],
      material: 0,
    }]]));
    expect(listed()).toEqual([v.gameObject.entity]);
  });

  it("follow what changes, and are written only then", () => {
    camera(0, [0, 0, -20]);
    const v = volume({ radius: 2 }), other = volume({}, [5, 0, 0]);
    frame();
    frame();
    const settled = written;
    frame();
    expect(written).toBe(settled);
    v.density = 9;
    frame();
    expect(rows().get(v.gameObject.entity)).toMatchObject({ look: [1, 1, 1, 9] });
    v.gameObject.transform!.position.set(0, 7, 0);
    frame();
    expect((rows().get(v.gameObject.entity)!.world as number[]).slice(12)).toEqual([0, 7, 0, 1]);
    expect(written).toBe(settled + 2);
    v.enabled = false;
    frame();
    expect(rows().get(v.gameObject.entity)!.flags).toBe(LIVE);
    expect(listed()).toEqual([other.gameObject.entity]);
    destroy(other);
    frame();
    expect([...rows().keys()]).toEqual([v.gameObject.entity]);
    expect(listed()).toEqual([]);
  });

  it("that are only volumetric are listed where volumetric fog runs, and nowhere else", () => {
    camera(0, [0, 0, -20]);
    const v = volume({ volumetricOnly: true });
    const f = fog({ volumetric: true });
    frame();
    frame();
    expect(rows().get(v.gameObject.entity)!.flags).toBe(LIVE | ENABLED | VOLUMETRIC_ONLY);
    expect(listed()).toEqual([v.gameObject.entity]);
    f.volumetric = false;
    frame();
    expect(listed()).toEqual([]);
  });

  it("are the nearest eight of a view, and the tier's particle quality says when they are four", () => {
    camera(0, [0, 0, -20]);
    const all = Array.from({ length: 10 }, (_, i) => volume({ radius: 1 }, [0, 0, 2 * i]).gameObject.entity);
    frame();
    frame();
    expect(listed()).toEqual(all.slice(0, 8));
    // (four on the low one: `kinds_froxels.rs`); without a Fog too, for volumes are fog of their own
    for (const [tier, quality] of [["Low", PARTICLE_QUALITY_LOW], ["Medium", PARTICLE_QUALITY_MEDIUM], ["High", PARTICLE_QUALITY_HIGH]] as const) {
      Graphics.quality = tier;
      expect([tier, frame().particles]).toEqual([tier, quality]);
    }
  });

  it("move with the render origin, as the height fog's base does", () => {
    camera(0, [0, 0, 0]);
    fog({ heightFog: true, heightFogBase: 100 });
    const v = volume({ radius: 1 }, [10, 20, 30]);
    frame();
    frame();
    expect(frame().height).toEqual([0.05, 100, 0.2, 0]);
    renderSpace(world).moveTo(8, 16, 24);
    frame();
    expect(said.height).toEqual([0.05, 84, 0.2, 0]);
    expect((rows().get(v.gameObject.entity)!.world as number[]).slice(12)).toEqual([2, 4, 6, 1]);
  });

  it("go with their World", () => {
    for (let i = 0; i < 400; i++) volume({}, [i, 0, 0]);
    frame();
    expect(rows().size).toBe(400); // all of them in their first frame: a cut to a World of fog shows it whole
    surface.releaseWorld();
    const next = new World("runtime", {}, { name: "next" });
    surface.sync(next);
    surface.render(next);
    expect(rows().size).toBe(0);
    expect(said).toEqual(NOTHING);
  });

  it("allocate nothing in a steady frame, nor in one whose volumes move", async () => {
    camera(0, [0, 0, -20]);
    fog({ heightFog: true, volumetric: true });
    GameObject.create("room").addBehavior(IndoorFog, {} as never);
    const v = volume({}), node = v.gameObject.transform!;
    for (let i = 0; i < 6; i++) volume({}, [i, 0, 0]);
    for (let i = 0; i < 5; i++) frame();
    const run = (): void => {
      surface.sync(world);
      surface.render(world);
    };
    // (this file's own reader of the settings is not among what is sampled)
    expect(await steadyAllocations(/fogRows\.ts|fogInputs\.ts|indoorFog\.ts/, run, { tries: 40 })).toEqual([]);
    let x = 0;
    const moving = (): void => {
      node.position.x = x = 1 - x;
      run();
    };
    expect(await steadyAllocations(/fogRows\.ts|fogInputs\.ts/, moving, { tries: 40 })).toEqual([]);
  }, 240_000);
});

describe("the fog's values in the settings record", () => {
  it("cleared are none", () => {
    const inputs: FogInputs = { fogMode: 2, fogFlags: 255, fogMaterial: 7, particleQuality: 1, fog: new Float32Array(28).fill(3) };
    expect(record(inputs)).toMatchObject({ mode: 2, flags: 255, material: 7, color: [3, 3, 3, 3], light: [3, 3, 3, 3], particles: 1 });
    clearFog(inputs);
    expect(record(inputs)).toEqual(NOTHING);
  });
});
