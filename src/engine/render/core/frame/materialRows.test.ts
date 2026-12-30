// The core frame's material rows, host half (ADR 0834, task C15): the surface columns of revision 8's material table,
// filled from material assets and model surfaces. Driven through the surface on the null device: a row writer here
// stands in for the World's rows (task F3) and makes material rows through the core's own writer, then tells the
// material writer through its port (`materialRunsOf`), as `worldRows.ts` does; what is read is the core's own material
// table. The oracles are Babylon's backend's rules, each written here with the file and line it was read from, computed
// by this file's own code from the authored values.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, SceneManager } from "../../../index";
import { DEFAULT_SLOT, type SurfaceInfo, type TextureInfo } from "../../../scene/models";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { MATERIAL, MATERIAL_SAMPLER, MATERIAL_SURFACE_OPAQUE, SHADING_MODEL_SKIN, SURFACE_FLAGS } from "../abi";
import { GEOMETRY_FLAG_RECEIVES_DECALS } from "../../geometryFlags";
import { errorWords } from "../errorWords";
import { MeshWriter } from "../MeshWriter";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type CoreFrameContext } from "./hooks";
import { materialRows, materialRowsWith, materialRunsOf, type MaterialTextureRef, type MaterialTextureSource } from "./materialRows";

/** Just enough DOM for a surface to be made in Node (as `lightRows.test.ts`). */
function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
  return { clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement;
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

/**
 * A texture source that loads on demand: a texture has no handle until `load` gives it one. It counts references as
 * the engine's source does (`materialTextures.ts`): a texture is "sent" when first asked with no reference held, and
 * "freed" when its last reference is given back.
 */
class FakeTextures implements MaterialTextureSource {
  version = 0;
  readonly ids = new Map<MaterialTextureRef, number>();
  readonly asked: [MaterialTextureRef, string][] = [];
  readonly refs = new Map<string, number>();
  readonly sent: string[] = [];
  readonly freed: string[] = [];
  textureId(texture: MaterialTextureRef, usage: "color" | "data"): number {
    this.asked.push([texture, usage]);
    const key = `${String(texture)}:${usage}`, n = this.refs.get(key) ?? 0;
    if (n === 0) this.sent.push(key);
    this.refs.set(key, n + 1);
    return this.ids.get(texture) ?? 0;
  }
  release(texture: MaterialTextureRef, usage: "color" | "data"): void {
    const key = `${String(texture)}:${usage}`, n = this.refs.get(key) ?? 0;
    expect(n).toBeGreaterThan(0); // never given back more than taken
    if (n === 1) {
      this.refs.delete(key);
      this.freed.push(key);
    } else this.refs.set(key, n - 1);
  }
  load(texture: MaterialTextureRef, id: number): void {
    this.ids.set(texture, id);
    this.version++;
  }
}

/** A run the stand-in for F3 makes: its surfaces and paths, and the handles once made. */
interface Run {
  surfaces: SurfaceInfo[];
  paths: string[];
  handles: number[];
  freed: boolean;
}

let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;
const surfaces: CoreSurface[] = [];
const removers: (() => void)[] = [];
let context: CoreFrameContext;
let textures: FakeTextures;
let runs: Run[];
let files: Record<string, unknown>;

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
  files = { "s.json": { format: "myco.scene@1", nodes: [] } };
  Assets.clearSources();
  Assets.addSource(Assets.fromObject(files));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  textures = new FakeTextures();
  runs = [];
});

afterEach(() => {
  for (const s of surfaces.splice(0)) s.dispose();
  for (const remove of removers.splice(0)) remove();
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * Registers the material writer (`writer`: with the fake textures unless said) and, after it, the stand-in for F3:
 * each frame it makes the rows of the runs not made yet (`allocRun`, `writeMaterial` as `worldRows.ts`'s `makeRuns`
 * writes them) and tells the port, and frees the runs marked freed (`runFreed`, then `free`, as its `dropRun`).
 */
function register(writer = materialRowsWith(() => textures)): void {
  removers.push(registerRowWriter(() => writer));
  removers.push(
    registerRowWriter(() => (c) => {
      context = c;
      return {
        sync: () => {},
        prepare: (capacities) => {
          let n = 0;
          for (const r of runs) n += r.surfaces.length;
          capacities.materials = Math.max(capacities.materials, n);
        },
        write: () => {
          const host = c.host;
          for (const r of runs) {
            if (r.freed && r.handles.length) {
              materialRunsOf(host).runFreed(r.handles);
              for (const h of r.handles) host.free(MATERIAL.id, h);
              r.handles = [];
            }
            if (r.freed || r.handles.length) continue;
            const made = host.allocRun(MATERIAL.id, r.surfaces.length);
            if (made.length < r.surfaces.length) continue;
            r.handles = [...made];
            for (const h of r.handles) host.meshes.writeMaterial(h, MATERIAL_SURFACE_OPAQUE, 0, 0, 0, [1, 1, 0, 0], 1);
            materialRunsOf(host).runMade(r.handles, r.surfaces, r.paths);
          }
        },
      };
    }),
  );
}

function run(paths: string[], surfaces: SurfaceInfo[] = paths.map(() => DEFAULT_SLOT)): Run {
  const r: Run = { surfaces, paths, handles: [], freed: false };
  runs.push(r);
  return r;
}

async function start(world: World): Promise<CoreSurface> {
  const s = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" });
  surfaces.push(s);
  expect(await s.started).toBe(true);
  return s;
}

function frames(s: CoreSurface, world: World, n: number): void {
  for (let i = 0; i < n; i++) {
    s.sync(world);
    s.render(world);
  }
}

async function settle(s: CoreSurface, world: World): Promise<void> {
  frames(s, world, 3);
  await tick();
  frames(s, world, 1);
}

/** A material row's surface columns as the core holds them. */
function columns(handle: number) {
  const t = context.host.table(MATERIAL);
  const row = handle & 0x3fffff, at = row * 4;
  const four = (a: Float32Array): number[] => [a[at]!, a[at + 1]!, a[at + 2]!, a[at + 3]!];
  return {
    baseColor: four(t.baseColor),
    metallic: t.metallic[row]!,
    roughness: t.roughness[row]!,
    normalScale: t.normalScale[row]!,
    emissive: four(t.emissive).slice(0, 3),
    textures: [t.baseColorTexture[row]!, t.normalTexture[row]!, t.metalRoughTexture[row]!, t.emissiveTexture[row]!],
    uvTransform: four(t.uvTransform),
    sampler: t.sampler[row]!,
    surfaceFlags: t.surfaceFlags[row]!,
    reactive: t.reactive[row]!,
    f0Factor: t.f0Factor[row]!,
    geometryFlags: t.geometryFlags[row]!,
    uvRotation: t.uvRotation[row]!,
  };
}

function near(actual: readonly number[], expected: readonly number[]): void {
  expect(actual).toHaveLength(expected.length);
  for (let i = 0; i < expected.length; i++) expect(actual[i]).toBeCloseTo(expected[i]!, 5);
}

/** An sRGB byte as linear light, by the curve's definition (ruling R131: not Babylon's 2.2 power); every byte here is over its knee. */
const lin = (byte: number): number => ((byte / 255 + 0.055) / 1.055) ** 2.4;

const said = (): string[] => warn.mock.calls.map((c) => String(c[0]));

const material = (fields: Record<string, unknown>): Record<string, unknown> => ({ format: "myco.material@1", ...fields });

function writes(): { count: () => number; handles: () => number[]; reset: () => void } {
  const spy = vi.spyOn(MeshWriter.prototype, "writeMaterialSurface");
  return { count: () => spy.mock.calls.length, handles: () => spy.mock.calls.map((c) => c[0]), reset: () => spy.mockClear() };
}

describe("the core frame's material rows (task C15's host half)", () => {
  it("writes a lit material asset's surface as Babylon's builtin material takes it", async () => {
    files["m/brick.material.json"] = material({
      color: "#804020",
      metalness: 0.3,
      roughness: 0.7,
      emission: "#ff8000",
      emissionIntensity: 2,
      normalScale: 0.5,
      tiling: [2, 3],
      reactive: 0.4,
      texture: "asset:t/albedo.png",
      normalMap: "t/normal.png",
      metalRoughMap: "t/mr.png",
      emissionMap: "t/glow.png",
    });
    files["t/normal.png.meta.json"] = { format: "myco.import@1", normalMapGreen: "down", filter: "point" };
    files["t/glow.png.meta.json"] = { format: "myco.import@1", wrap: "clamp" };
    textures.load("t/albedo.png", 11);
    textures.load("t/normal.png", 12);
    textures.load("t/mr.png", 13);
    textures.load("t/glow.png", 14);
    register();
    const r = run(["m/brick.material.json"]);
    const world = World.require();
    const s = await start(world);
    await settle(s, world);

    const c = columns(r.handles[0]!);
    // builtinMaterials.ts 155: albedo linear; 161 to 163: opaque, so the alpha is 1.
    near(c.baseColor, [lin(0x80), lin(0x40), lin(0x20), 1]);
    expect(c.metallic).toBeCloseTo(0.3, 6); // 173
    expect(c.roughness).toBeCloseTo(0.7, 6); // 174
    near(c.emissive, [lin(0xff) * 2, lin(0x80) * 2, 0]); // 175: linear emission times its intensity
    expect(c.normalScale).toBeCloseTo(0.5, 6); // 226: the bump texture's level
    // 216 to 235: the base, normal, metal-rough and emission textures, each with its own handle.
    expect(c.textures).toEqual([11, 12, 13, 14]);
    expect(textures.asked.map(([t, u]) => `${String(t)}:${u}`).sort()).toEqual(["t/albedo.png:color", "t/glow.png:color", "t/mr.png:data", "t/normal.png:data"]);
    // liveTextureTransforms.ts 89 to 96: tiling is the texture's uScale and vScale, offset 0; a tiled texture repeats
    // (95), so the glow map's clamp does not apply; the normal map's point filter does (materialTextures.ts 28 to 31).
    near(c.uvTransform, [2, 3, 0, 0]);
    expect(c.sampler).toBe(MATERIAL_SAMPLER.NEAREST << 4);
    expect(c.surfaceFlags).toBe(SURFACE_FLAGS.CORE_COMPOSES | SURFACE_FLAGS.NORMAL_MAP_GREEN_DOWN);
    expect(c.reactive).toBeCloseTo(0.4, 2); // materialSurface.ts 14: the authored reactive, kept to 8 bits
    expect(c.f0Factor).toBe(1); // Babylon's metallicF0Factor default for lit
    expect(error).not.toHaveBeenCalled();
  });

  it("names the material of a row the core reports by its row (P11)", async () => {
    files["m/brick.material.json"] = material({});
    register();
    const r = run(["m/brick.material.json", ""]);
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    // the core's words for text id `row` are of that row (`render-core`'s `refused.rs`): stood in for, as the null
    // device refuses nothing a true frame asks
    const memory = context.host.memory;
    const words = (row: number, at: number): number => new TextEncoder().encodeInto(`material row ${row} is not drawn: a rule`, new Uint8Array(memory.data.buffer, at, 256)).written;
    Object.defineProperty(memory, "call", { value: { ...memory.call, error_text: words } });
    const row = (n: number): number => r.handles[n]! & 0x3fffff;
    expect(errorWords(memory, row(0))).toBe('material "m/brick.material.json" is not drawn: a rule');
    expect(errorWords(memory, row(1))).toBe("a model's own material is not drawn: a rule");
    expect(errorWords(memory, 0)).toBe("the default material is not drawn: a rule");
    expect(errorWords(memory, 9999)).toBe("material row 9999 is not drawn: a rule");
    const was = row(0);
    r.freed = true;
    frames(s, world, 1);
    expect(errorWords(memory, was)).toBe(`material row ${was} is not drawn: a rule`); // the row is no material's now
  });

  it("clamps an untiled texture its image clamps, and blends by the colour's alpha only where the surface blends", async () => {
    files["m/glass.material.json"] = material({ color: "#ffffff80", texture: "t/a.png", depthPrepass: true });
    files["m/cut.material.json"] = material({ color: "#ffffff80", alphaMode: "cutout", texture: "t/a.png" });
    files["t/a.png.meta.json"] = { format: "myco.import@1", wrap: "clamp" };
    register();
    const glass = run(["m/glass.material.json"]);
    const cut = run(["m/cut.material.json"]);
    const world = World.require();
    const s = await start(world);
    await settle(s, world);

    const g = columns(glass.handles[0]!), k = columns(cut.handles[0]!);
    // builtinMaterials.ts 161 to 163: "auto" with alpha below 1 blends, at the colour's alpha; a cutout's alpha is 1.
    expect(g.baseColor[3]).toBeCloseTo(0x80 / 255, 6);
    expect(k.baseColor[3]).toBe(1);
    expect(g.sampler & 0xf).toBe(MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V);
    expect(g.surfaceFlags & SURFACE_FLAGS.DEPTH_PREPASS_TRANSPARENT).toBeTruthy();
    expect(k.surfaceFlags & SURFACE_FLAGS.DEPTH_PREPASS_TRANSPARENT).toBe(0);
  });

  it("gives each texture the sampler bits of Babylon's sampling for its image, one row of the table each", async () => {
    // materialRows.ts' sampler table (babylon/materialTextures.ts 28 to 33: `samplingMode` and `WRAP`)
    const rows: [Record<string, unknown>, number][] = [
      [{}, 0], // linear, mips: TRILINEAR, repeated
      [{ mipmaps: false }, 0], // linear, no mips: BILINEAR on one level (materialTextures.ts makes it so)
      [{ filter: "point" }, MATERIAL_SAMPLER.NEAREST], // NEAREST_NEAREST_MIPNEAREST
      [{ filter: "point", mipmaps: false }, MATERIAL_SAMPLER.NEAREST], // NEAREST on one level
      [{ wrap: "repeat" }, 0],
      [{ wrap: "clamp" }, MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V],
      [{ wrap: "mirror" }, MATERIAL_SAMPLER.MIRROR],
      [{ wrap: "mirror", filter: "point" }, MATERIAL_SAMPLER.MIRROR | MATERIAL_SAMPLER.NEAREST],
    ];
    rows.forEach(([settings, _], i) => {
      files[`m/s${i}.material.json`] = material({ texture: `t/s${i}.png` });
      files[`t/s${i}.png.meta.json`] = { format: "myco.import@1", ...settings };
    });
    // a tiled material repeats whatever its image says (liveTextureTransforms.ts 95)
    files["m/tiled.material.json"] = material({ texture: "t/s6.png", tiling: [2, 2] });
    register();
    const r = run([...rows.map((_, i) => `m/s${i}.material.json`), "m/tiled.material.json"]);
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    rows.forEach(([settings, bits], i) => {
      expect(columns(r.handles[i]!).sampler, JSON.stringify(settings)).toBe(bits);
    });
    expect(columns(r.handles[rows.length]!).sampler).toBe(0);
  });

  it("writes a model's own surface as Babylon's model material takes it", async () => {
    const map: TextureInfo = { image: null, src: "blob:albedo" };
    const normal: TextureInfo = { image: null, src: "blob:normal" };
    const surface: SurfaceInfo = {
      name: "glass",
      color: [0.2, 0.4, 0.6],
      opacity: 0.25,
      transparent: true,
      metalness: 0.9,
      roughness: 0.1,
      doubleSided: false,
      map,
      normalMap: normal,
      normalScale: 0.8,
      emissive: [1, 2, 3],
      vertexColors: true,
    };
    textures.load(map, 21);
    register();
    const r = run(["", ""], [surface, DEFAULT_SLOT]);
    const world = World.require();
    const s = await start(world);
    await settle(s, world);

    const c = columns(r.handles[0]!);
    // modelMaterials.ts 102 (already linear), 90 to 93 and 116 (transparent with a map: blends at its opacity).
    near(c.baseColor, [0.2, 0.4, 0.6, 0.25]);
    expect(c.metallic).toBeCloseTo(0.9, 6); // 103
    expect(c.roughness).toBeCloseTo(0.1, 6); // 104
    near(c.emissive, [1, 2, 3]); // 124, as it is
    expect(c.normalScale).toBeCloseTo(0.8, 6); // 128
    expect(c.textures).toEqual([21, 0, 0, 0]); // the normal map has no handle yet: the fallback's, 0
    expect(c.sampler).toBe(0); // 73: trilinear, Babylon's texture defaults (repeat)
    near(c.uvTransform, [1, 1, 0, 0]);
    expect(c.surfaceFlags).toBe(SURFACE_FLAGS.CORE_COMPOSES | SURFACE_FLAGS.VERTEX_COLOR);
    // DEFAULT_SLOT: white, dielectric, roughness 0.5.
    const d = columns(r.handles[1]!);
    near(d.baseColor, [1, 1, 1, 1]);
    expect([d.metallic, d.roughness]).toEqual([0, 0.5]);
  });

  // (a shader graph is its resolver's, which the engine's parts bring: `graphShaders.test.ts`)
  it("draws a missing material and the kinds without a surface with what it can, warning once each", async () => {
    files["m/flat.material.json"] = material({ shader: "unlit", color: "#ff0000", emission: "#ffffff", normalMap: "t/n.png" });
    files["m/coat.material.json"] = material({ shader: "physical", specularIntensity: 0.5 });
    files["m/hair.material.json"] = material({ shader: "hair" });
    files["m/dull.material.json"] = material({ shader: "physical", specularIntensity: 0 });
    register();
    const r = run(["m/missing.material.json", "m/flat.material.json", "m/coat.material.json", "m/hair.material.json", "m/dull.material.json"]);
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    frames(s, world, 3);

    const [missing, flat, coat, , dull] = r.handles.map(columns);
    expect(missing!.f0Factor).toBe(1);
    expect(dull!.f0Factor).toBe(0); // no reflection, as authored: 0 is not "unset"
    near(missing!.baseColor, [1, 1, 1, 1]); // the default surface: white, dielectric, roughness 0.5
    expect([missing!.metallic, missing!.roughness, missing!.surfaceFlags]).toEqual([0, 0.5, SURFACE_FLAGS.CORE_COMPOSES]);
    near(flat!.baseColor, [1, 0, 0, 1]);
    near(flat!.emissive, [0, 0, 0]); // builtinMaterials.ts 170 to 176: unlit sets no emission
    expect(flat!.textures[1]).toBe(0); // 222: unlit reads its base texture only
    expect(textures.asked.some(([t]) => t === "t/n.png")).toBe(false);
    expect(coat!.f0Factor).toBeCloseTo(0.5, 6); // pbrLayers.ts 144: the physical shader's F0 factor
    const lines = said();
    // each as the table (`cannotDraw.ts`) names it, with its task
    for (const key of ["unlit materials yet (task F5)", "physical material layers yet (task D4)", "the lights of hair, skin and eye materials (they are lit as the built-in surface) yet (task CM4)"]) {
      expect(lines.filter((l) => l.includes(key))).toHaveLength(1);
    }
  });

  describe("transparent and transmissive surfaces (neither scene pass plans them: passes/scene.rs)", () => {
    const transparentLines = (): string[] => said().filter((l) => l.includes("transparent and transmissive materials"));

    it("says them once, in the table's words, for a blended asset, a depth-prepassed one, glass and a model's own", async () => {
      files["m/fade.material.json"] = material({ color: "#ffffff80" });
      files["m/prepass.material.json"] = material({ color: "#ffffff80", depthPrepass: true });
      files["m/glass.material.json"] = material({ shader: "physical", transmission: 1 });
      const own: SurfaceInfo = { ...DEFAULT_SLOT, name: "own", opacity: 0.5, transparent: true, alphaMode: "blend" };
      register();
      run(["m/fade.material.json", "m/prepass.material.json", "m/glass.material.json", ""], [DEFAULT_SLOT, DEFAULT_SLOT, DEFAULT_SLOT, own]);
      const world = World.require();
      const s = await start(world);
      await settle(s, world);
      frames(s, world, 3);
      expect(transparentLines()).toEqual(["[myco] the core frame does not draw transparent and transmissive materials (glass, fading meshes: neither scene pass plans them) yet (task CM5); drawn without it."]);
    });

    it.each([
      ["a blended asset", "m/fade.material.json", DEFAULT_SLOT],
      ["a blended asset with a depth prepass", "m/prepass.material.json", DEFAULT_SLOT],
      ["glass (transmissive)", "m/glass.material.json", DEFAULT_SLOT],
      ["a model's own blended surface", "", { ...DEFAULT_SLOT, name: "own", opacity: 0.5, transparent: true, alphaMode: "blend" } as SurfaceInfo],
    ])("says them for %s alone", async (_, path, surface) => {
      files["m/fade.material.json"] = material({ color: "#ffffff80" });
      files["m/prepass.material.json"] = material({ color: "#ffffff80", depthPrepass: true });
      files["m/glass.material.json"] = material({ shader: "physical", transmission: 1 });
      register();
      run([path], [surface]);
      const world = World.require();
      const s = await start(world);
      await settle(s, world);
      expect(transparentLines()).toHaveLength(1);
    });

    it("says nothing for opaque and cutout surfaces, and says a file that starts to blend when it is read again", async () => {
      files["m/solid.material.json"] = material({ color: "#ff0000" });
      files["m/cut.material.json"] = material({ color: "#ffffff80", alphaMode: "cutout" });
      register();
      run(["m/solid.material.json", "m/cut.material.json", ""]);
      const world = World.require();
      const s = await start(world);
      await settle(s, world);
      frames(s, world, 3);
      expect(transparentLines()).toEqual([]);
      files["m/solid.material.json"] = material({ color: "#ff000080" });
      Assets.notifyChanged("m/solid.material.json");
      frames(s, world, 2);
      expect(transparentLines()).toHaveLength(1);
    });
  });

  it("rewrites the rows of a material file that changed, and nothing in a steady frame", async () => {
    files["m/a.material.json"] = material({ color: "#ff0000" });
    files["m/b.material.json"] = material({ color: "#00ff00" });
    register();
    const a = run(["m/a.material.json"]);
    const b = run(["m/b.material.json", "m/a.material.json"]);
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    const w = writes();
    frames(s, world, 3);
    expect(w.count()).toBe(0);

    files["m/b.material.json"] = material({ color: "#0000ff", roughness: 0.25 });
    Assets.notifyChanged("m/b.material.json");
    frames(s, world, 1);
    expect(w.handles()).toEqual([b.handles[0]]);
    const c = columns(b.handles[0]!);
    near(c.baseColor, [0, 0, 1, 1]);
    expect(c.roughness).toBeCloseTo(0.25, 6);
    near(columns(a.handles[0]!).baseColor, [1, 0, 0, 1]);

    // An image's import settings changing rewrites the rows that read it.
    files["m/a.material.json"] = material({ color: "#ff0000", texture: "t/x.png" });
    Assets.notifyChanged("m/a.material.json");
    frames(s, world, 1);
    w.reset();
    files["t/x.png.meta.json"] = { format: "myco.import@1", filter: "point" };
    Assets.notifyChanged("t/x.png.meta.json");
    frames(s, world, 1);
    expect(w.handles().sort()).toEqual([a.handles[0]!, b.handles[1]!].sort());
    expect(columns(a.handles[0]!).sampler & 0xf).toBe(MATERIAL_SAMPLER.NEAREST);
  });

  it("writes an unloaded texture as the fallback's handle and rewrites its rows when it loads", async () => {
    files["m/a.material.json"] = material({ texture: "t/late.png" });
    files["m/b.material.json"] = material({ color: "#808080" });
    register();
    const a = run(["m/a.material.json"]);
    const b = run(["m/b.material.json"]);
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    expect(columns(a.handles[0]!).textures[0]).toBe(0);
    const w = writes();
    frames(s, world, 2);
    expect(w.count()).toBe(0);

    textures.load("t/late.png", 42);
    frames(s, world, 1);
    expect(w.handles()).toEqual([a.handles[0]]);
    expect(columns(a.handles[0]!).textures[0]).toBe(42);
    expect(b.handles.length).toBe(1);
    w.reset();
    textures.load("t/other.png", 43); // nobody waits any more
    frames(s, world, 1);
    expect(w.count()).toBe(0);
  });

  it("forgets a freed run's rows, and every row when the World is let go", async () => {
    files["m/a.material.json"] = material({ color: "#ff0000" });
    register();
    const a = run(["m/a.material.json"]);
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    a.freed = true;
    frames(s, world, 1);
    const w = writes();
    files["m/a.material.json"] = material({ color: "#00ff00" });
    Assets.notifyChanged("m/a.material.json");
    frames(s, world, 2);
    expect(w.count()).toBe(0);

    const b = run(["m/a.material.json"]);
    frames(s, world, 3);
    expect(b.handles.length).toBe(1);
    s.releaseWorld();
    w.reset();
    files["m/a.material.json"] = material({ color: "#0000ff" });
    Assets.notifyChanged("m/a.material.json");
    frames(s, world, 1);
    expect(w.handles().includes(b.handles[0]!)).toBe(false);
  });

  it("allocates nothing a frame once its rows are written", async () => {
    for (let i = 0; i < 8; i++) files[`m/${i}.material.json`] = material({ color: "#336699", texture: `t/${i}.png` });
    register();
    for (let i = 0; i < 8; i++) run([`m/${i}.material.json`, ""]);
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    frames(s, world, 5);
    const sampled = await steadyAllocations(/materialRows\.ts/, () => frames(s, world, 1), { tries: 40 });
    expect(sampled).toEqual([]);
  }, 120_000);

  it("with the engine's texture source in Node (no image decoder), writes the fallback's handle and says once a texture that it can't load", async () => {
    // `materialTextures.ts`: the page's decoder rejects without `createImageBitmap`; the source then keeps the texture's
    // handle 0 (the fallback's) and warns once a texture (its `fail`), however many rows name it.
    expect(typeof (globalThis as { createImageBitmap?: unknown }).createImageBitmap).toBe("undefined");
    files["m/a.material.json"] = material({ texture: "t/a.png", normalMap: "t/n.png" });
    register(materialRows);
    const r = run(["m/a.material.json", "m/a.material.json"]);
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    frames(s, world, 3);
    for (const h of r.handles) expect(columns(h).textures).toEqual([0, 0, 0, 0]);
    for (const image of ["t/a.png", "t/n.png"]) {
      const lines = said().filter((l) => l.includes(`couldn't load the texture ${image} for the core frame`));
      expect(lines).toEqual([`[render] couldn't load the texture ${image} for the core frame (this platform can't decode images (no createImageBitmap)); it draws as the fallback`]);
    }
    // the textures are drawn now: the table no longer says the core frame does not draw them
    expect(said().filter((l) => l.includes("does not draw a material's textures"))).toEqual([]);
  });

  it("frees only the texture a rewritten row stopped naming, sends none it kept, and frees the rest with the last row", async () => {
    files["m/a.material.json"] = material({ texture: "t/keep.png", normalMap: "t/old.png" });
    register();
    const a = run(["m/a.material.json"]);
    const other = run(["", ""], [{ ...DEFAULT_SLOT, map: { image: null, src: "blob:x" } }, DEFAULT_SLOT]);
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    expect(textures.sent.sort()).toEqual(["[object Object]:color", "t/keep.png:color", "t/old.png:data"].sort());
    textures.sent.length = 0;

    // A hot reload that changes the normal map and keeps the base texture: the new one is taken before the old ones are
    // given back, so the kept texture is neither freed nor sent again.
    files["m/a.material.json"] = material({ texture: "t/keep.png", normalMap: "t/new.png", color: "#808080" });
    Assets.notifyChanged("m/a.material.json");
    frames(s, world, 1);
    expect(textures.freed).toEqual(["t/old.png:data"]);
    expect(textures.sent).toEqual(["t/new.png:data"]);
    expect(textures.refs.get("t/keep.png:color")).toBe(1);

    // A reload that changes no texture sends and frees nothing.
    files["m/a.material.json"] = material({ texture: "t/keep.png", normalMap: "t/new.png", color: "#ff0000" });
    Assets.notifyChanged("m/a.material.json");
    frames(s, world, 1);
    expect(textures.freed).toEqual(["t/old.png:data"]);
    expect(textures.sent).toEqual(["t/new.png:data"]);

    // The last row naming them is freed: every texture it held goes.
    a.freed = true;
    frames(s, world, 1);
    expect(textures.freed.sort()).toEqual(["t/keep.png:color", "t/new.png:data", "t/old.png:data"]);
    expect([...textures.refs.keys()]).toEqual(["[object Object]:color"]);
    expect(other.handles).toHaveLength(2);
  });

  it("says a model surface's normal map holds object-space normals where the surface says so (an HLOD proxy's baked atlas)", async () => {
    register();
    const r = run(["", ""], [{ ...DEFAULT_SLOT, normalMapSpace: "object" }, DEFAULT_SLOT]);
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    expect(r.handles.map((h) => columns(h).surfaceFlags)).toEqual([SURFACE_FLAGS.CORE_COMPOSES | SURFACE_FLAGS.NORMAL_MAP_OBJECT_SPACE, SURFACE_FLAGS.CORE_COMPOSES]);
  });

  it("writes the shader's columns of every row, past the rows the drawables' table has (a material handle is a row of the material table)", async () => {
    files["m/skin.material.json"] = material({ shader: "skin" });
    register();
    const many = run(Array.from({ length: 600 }, () => "m/skin.material.json"));
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    frames(s, world, 2);
    expect(many.handles).toHaveLength(600);
    const models = context.host.table(MATERIAL).shadingModel;
    expect(many.handles.filter((h) => models[h & 0x3fffff] !== SHADING_MODEL_SKIN)).toEqual([]);
  });

  it("frees a texture two rows share only with the last of them, keeps one reference a row through its rewrites, and frees all with the World", async () => {
    files["m/a.material.json"] = material({ texture: "t/shared.png" });
    files["m/b.material.json"] = material({ texture: "t/late.png" });
    register();
    const one = run(["m/a.material.json"]);
    const two = run(["m/a.material.json", "m/b.material.json"]);
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    expect(textures.refs.get("t/shared.png:color")).toBe(2);
    // a waiting row rewritten when its texture arrives holds it once still
    textures.load("t/late.png", 7);
    frames(s, world, 1);
    expect(columns(two.handles[1]!).textures[0]).toBe(7);
    expect(textures.refs.get("t/late.png:color")).toBe(1);

    one.freed = true;
    frames(s, world, 1);
    expect(textures.freed).toEqual([]);
    expect(textures.refs.get("t/shared.png:color")).toBe(1);

    s.releaseWorld();
    expect(textures.freed.sort()).toEqual(["t/late.png:color", "t/shared.png:color"]);
    expect(textures.refs.size).toBe(0);
  });

  it("writes the geometry flags Babylon's path writes for each surface on a mesh at its defaults", async () => {
    files["m/opaque.material.json"] = material({ color: "#ffffff" });
    files["m/cut.material.json"] = material({ alphaMode: "cutout" });
    files["m/glass.material.json"] = material({ color: "#ffffff80" });
    files["m/prepass.material.json"] = material({ color: "#ffffff80", depthPrepass: true });
    files["g/water.shadergraph.json"] = { format: "myco.shadergraph@1" };
    files["m/thin.material.json"] = material({ shader: "physical", transmission: 1 }); // thin glass with an opaque colour
    const glass: SurfaceInfo = { ...DEFAULT_SLOT, opacity: 0.5, transparent: true };
    register();
    const r = run(
      ["m/opaque.material.json", "m/cut.material.json", "m/glass.material.json", "m/prepass.material.json", "m/missing.material.json", "g/water.shadergraph.json", "", "", "m/thin.material.json"],
      [DEFAULT_SLOT, DEFAULT_SLOT, DEFAULT_SLOT, DEFAULT_SLOT, DEFAULT_SLOT, DEFAULT_SLOT, DEFAULT_SLOT, glass, DEFAULT_SLOT],
    );
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    // babylon/geometryFlags.ts 51 and 74 to 79: receives decals unless the mesh turns it off; a transparent surface
    // (with or without its depth prepass) never; the default surface (missing, graph) and a model's opaque surface do.
    expect(r.handles.map((h) => columns(h).geometryFlags)).toEqual([
      GEOMETRY_FLAG_RECEIVES_DECALS,
      GEOMETRY_FLAG_RECEIVES_DECALS,
      0,
      0,
      GEOMETRY_FLAG_RECEIVES_DECALS,
      GEOMETRY_FLAG_RECEIVES_DECALS,
      GEOMETRY_FLAG_RECEIVES_DECALS,
      0,
      0, // glass blends whatever its alpha (builtinMaterials.ts 185, surfaceRules.ts 105 to 110)
    ]);
  });

  it("writes a model surface's animated texture transform as Babylon's live one, its rotation as `wAng`", async () => {
    const live = { offset: [0.1, 0.2] as const, scale: [2, 3] as const, rotation: 0.5 };
    files["m/tiled.material.json"] = material({ tiling: [2, 2] });
    register();
    const r = run(["", "m/tiled.material.json"], [{ ...DEFAULT_SLOT, animatedTextureTransform: live }, DEFAULT_SLOT]);
    const world = World.require();
    const s = await start(world);
    await settle(s, world);
    const c = columns(r.handles[0]!);
    // babylon/textureTransform.ts 40 to 52 (`babylonUv`, unflipped), set live by modelMaterials.ts 139.
    near(c.uvTransform, [2, 3, 2 * Math.sin(0.5) + 0.1, 1 - 3 * Math.cos(0.5) - 0.2]);
    expect(c.uvRotation).toBeCloseTo(0.5, 6);
    // a material asset has tiling only: Babylon's builtin material sets no `wAng`
    const t = columns(r.handles[1]!);
    near(t.uvTransform, [2, 2, 0, 0]);
    expect(t.uvRotation).toBe(0);
  });
});
