// The core frame's shader registry, host half (CM3 seam S0h; `shaderRegistry.ts`), over the null-device build of the
// module, through what its callers use: `shaderRegistry(host)` (a material shader, a plugin's contribution with its
// feature's name, a feature's bit), `RenderHost.slots` (`CoreRenderHost.ts`) and the layers of features laid over a
// material (`registerMaterialFeatures`, `materialResolvers.ts`), read in the core's own material table. The record
// this side writes is held to the built module: what the module registers, and what it refuses with the name the
// record gave it (a slot, a field of `reads`, an id). That a registered shader's and a plugin's text is in the
// pipelines of the rows that name them, in all four passes, is the core's own proof on the same null device
// (`native/render/crates/render-core/tests/slots_drawn.rs`).
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import type { ProjectSettings } from "../../../core/settings";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../../index";
import { DEFAULT_SLOT, type SurfaceInfo } from "../../../scene/models";
import type { SlotContribution, UniformType } from "../../feature/slots";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { MeshRenderer } from "../../meshRenderer";
import { MATERIAL, MATERIAL_SAMPLER, STATUS_OK } from "../abi";
import { CoreHost } from "../CoreHost";
import { HostBuffers } from "../HostBuffers";
import { provideWorkerCalls, type WorkerCalls } from "../workerCalls";
import { CannotDraw } from "./cannotDraw";
import { CoreRenderHost } from "./CoreRenderHost";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type CoreFrameContext } from "./hooks";
import { registerMaterialFeatures, registerMaterialResolver, type MaterialResolver, type PluginColumns } from "./materialResolvers";
import { materialRowsWith, materialRunsOf, type MaterialRowState, type MaterialTextureSource } from "./materialRows";
import { FIRST_SHADER_ID, contributionCode, shaderRegistry, type MaterialShader } from "./shaderRegistry";
import { UNIFORM_TYPES, uniformLayout, writeUniform } from "./uniformBlock";

let warn: MockInstance<typeof console.warn>;
const cores: CoreHost[] = [];
const surfaces: CoreSurface[] = [];
const removers: (() => void)[] = [];

beforeEach(() => {
  textures = NO_TEXTURES;
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  for (const s of surfaces.splice(0)) s.dispose();
  for (const remove of removers.splice(0)) remove();
  for (const core of cores.splice(0)) core.dispose();
  Material._resetShared();
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const warnings = (): string[] => warn.mock.calls.map((c) => String(c[0]));

/** A core on the null build, with no device yet: a registration needs none. */
async function nullCore(): Promise<CoreHost> {
  const core = await CoreHost.create([], { device: "null", wholeFrame: true });
  cores.push(core);
  return core;
}

const EMBER = FIRST_SHADER_ID;

/** A material shader: a constant at module scope, alpha code that reads it, two keywords. */
const ember = (more: Partial<MaterialShader> = {}): MaterialShader => ({
  id: EMBER,
  name: "graphs/ember",
  owner: "ember",
  keywords: ["KW_WARM", "KW_DEEP"],
  code: [
    { slot: "fragment.definitions", wgsl: "const EMBER_GAIN: f32 = 2.0;" },
    { slot: "fragment.alpha", wgsl: "surface.alpha *= EMBER_GAIN * 0.25;", source: "ember.shadergraph.json", line: 7 },
  ],
  ...more,
});

/** A plugin's contribution: vertex code, for two shading models, with the GLSL the core never reads. */
const wind = (more: Partial<SlotContribution> = {}): SlotContribution => ({
  owner: "wind",
  slots: [
    { slot: "vertex.definitions", wgsl: "const WIND_REACH: f32 = 0.5;", glsl: "const float WIND_REACH = 0.5;" },
    { slot: "vertex.position", wgsl: "vertex.pos_local.x += WIND_REACH;", layer: 3 },
    { slot: "fragment.beforeFog", wgsl: null, glsl: "color.rgb *= 0.5;" },
  ],
  shadingModel: ["default", "hair"],
  ...more,
});

describe("the core's shader registry (S0h), over the null-device build", () => {
  it("registers a shader and a plugin's contribution from their records, and gives a feature its bit for good", async () => {
    const core = await nullCore();
    const registry = shaderRegistry(core);
    expect(shaderRegistry(core)).toBe(registry); // one a core
    expect(registry.registerShader(ember())).toBe(true);
    expect(registry.registerShader(ember())).toBe(true); // the same again is the same registration
    expect([registry.keywordBit(EMBER, "KW_WARM"), registry.keywordBit(EMBER, "KW_DEEP"), registry.keywordBit(EMBER, "KW_NONE"), registry.keywordBit(0, "KW_WARM")]).toEqual([0, 1, -1, -1]);

    // a feature's bit is its name's: the first asker gives it the next one
    expect(registry.featureBit("LIGHTMAP")).toBe(0);
    expect(registry.registerPlugin(wind(), "WIND")).toBe(true); // its feature is given a bit when it has none
    expect(registry.registerPlugin(wind(), "WIND")).toBe(true);
    expect([registry.featureBit("WIND"), registry.featureBit("LIGHTMAP"), registry.featureBit("SNOW")]).toEqual([1, 0, 2]);
    // code for every pipeline: no feature
    expect(registry.registerPlugin({ owner: "fur", slots: [{ slot: "fragment.definitions", wgsl: "const FUR: f32 = 1.0;" }], shadingModel: ["hair"] }, null)).toBe(true);
    expect(registry.refusals()).toBe(0);
    expect(warnings()).toEqual([]);

    // kept across devices: the core is given one, then another, and holds what was registered (a changed shader under
    // the id is still refused, and a feature keeps its bit)
    expect(core.attachNullDevice()).toBe(STATUS_OK);
    expect(core.attachNullDevice()).toBe(STATUS_OK);
    expect(registry.registerShader(ember({ name: "graphs/other" }))).toBe(false);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toMatch(/^\[myco\] shader 9 "graphs\/other" is not registered with the render core: .*registered with other code/);
    expect(registry.featureBit("AFTER")).toBe(3);
  });

  it("says each refusal once with the core's words, counts it, and keeps nothing of it", async () => {
    const core = await nullCore();
    const registry = shaderRegistry(core);
    const alpha = (wgsl: string, reads?: string[]) => ({ slot: "fragment.alpha" as const, wgsl, reads });
    // a slot the frame's templates have no point for yet: by name, with who brings it; a shader's, and a contribution's
    expect(registry.registerShader(ember({ id: 10, name: "graphs/lacquer", owner: "lacquer", code: [{ slot: "clearcoatNormal", wgsl: "return value;" }] }))).toBe(false);
    expect(warnings().at(-1)).toMatch(/^\[myco\] shader 10 "graphs\/lacquer" is not registered with the render core: .*`clearcoatNormal`.*the layer's task/);
    expect(registry.registerPlugin({ owner: "coat", slots: [{ slot: "clearcoatNormal", wgsl: "return value;" }] }, "COAT")).toBe(false);
    expect(warnings().at(-1)).toMatch(/contribution "coat" is not registered with the render core: .*`clearcoatNormal`.*the layer's task/);
    // (a lighting slot has its point since CM4's seam S3)
    expect(registry.registerPlugin({ owner: "glow", slots: [{ slot: "irradiance", wgsl: "env.env_irradiance += vec3f(1.0);", reads: ["env_irradiance"] }] }, null)).toBe(true);
    // a built-in shader's id; a field of `reads` the slot's context has not; an owner that names no function
    expect(registry.registerShader(ember({ id: 3 }))).toBe(false);
    expect(warnings().at(-1)).toMatch(/shader 3 .*built-in/);
    expect(registry.registerShader(ember({ code: [alpha("surface.alpha *= 0.5;", ["no_such_field"])] }))).toBe(false);
    expect(warnings().at(-1)).toMatch(/no_such_field/);
    expect(registry.registerShader(ember({ owner: "9 lives" }))).toBe(false);
    expect(warnings().at(-1)).toMatch(/9 lives/);
    expect(registry.refusals()).toBe(5);
    expect(registry.lastRefusal()).toMatch(/9 lives/);
    // nothing of a refused registration is kept: the id is free for the shader
    expect(registry.registerShader(ember())).toBe(true);
    expect(registry.keywordBit(10, "KW_WARM")).toBe(-1);

    // a feature that is no name a shader can test
    expect(registry.featureBit("not a name")).toBe(-1);
    expect(registry.featureBit("not a name")).toBe(-1);
    expect(warnings().at(-1)).toMatch(/^\[myco\] feature "not a name" is not registered with the render core: feature `not a name` is no name a shader can test/);
    expect(registry.refusals()).toBe(6);

    // what the converter refuses never crosses: text before the template's statement, a texture that is not 2D, a view
    // value the frame's view has not, and a contribution with no WGSL
    const count = warnings().length;
    expect(registry.registerPlugin({ owner: "early", slots: [{ slot: "worldPosition", wgsl: { before: "let a = 1.0;" } }] }, null)).toBe(false);
    expect(warnings().at(-1)).toMatch(/contribution "early" is not registered with the render core: slot "worldPosition" gives text before the template's statement/);
    const views = [{ name: "time", type: "f32" }, { name: "size", type: "vec2f" }, { name: "time", type: "vec4f" }, { name: "sun", type: "vec4f" }] as const;
    expect(registry.registerPlugin(wind({ owner: "own", textures: [{ name: "noise", dim: "3d" }], viewValues: views }), "OWN")).toBe(false);
    expect(warnings().at(-1)).toMatch(/core: its texture "noise" is 3d: [^;]*; it declares the view value "time" \(vec4f\): [^;]*; it declares the view value "sun" \(vec4f\): [^;]*$/);
    expect(registry.registerPlugin({ owner: "gl", slots: [{ slot: "fragment.alpha", wgsl: null, glsl: "alpha *= 0.5;" }] }, null)).toBe(false);
    expect(warnings().at(-1)).toMatch(/contribution "gl" is not registered with the render core: it has no WGSL/);
    expect(warnings()).toHaveLength(count + 3);
    expect(registry.refusals()).toBe(6);
    // each refusal once: the same again says nothing more
    expect(registry.registerShader(ember({ id: 3 }))).toBe(false);
    expect(warnings()).toHaveLength(count + 3);
  });

  it("gives a plugin's values and textures a place of their own for good, and refuses by name one there is no room for", async () => {
    const core = await nullCore();
    const registry = shaderRegistry(core);
    const value = (type: UniformType, name = "v") => ({ name, type });
    const texture = (name: string) => ({ name, dim: "2d" as const });
    // every type, its size taken by the core as this side laid it out (the core refuses another), from the end down
    const all = wind({ uniforms: UNIFORM_TYPES.map((type, i) => value(type, `v${i}`)), textures: [texture("gusts"), texture("map")], viewValues: [{ name: "time", type: "f32" }] });
    const place = registry.pluginPlace(all)!;
    expect(warnings()).toEqual([]);
    expect(registry.pluginPlace(all)).toBe(place);
    expect([place.feature, place.offset, place.layout.bytes, [...place.slots]]).toEqual(["PLUGIN_wind", 1024 - 224, 224, [["gusts", 9], ["map", 8]]]);
    const dust = registry.pluginPlace({ owner: "dust-2", slots: [{ slot: "fragment.alpha", wgsl: "surface.alpha *= plugin.dust_2.v;" }], uniforms: [value("f32")], textures: [texture("grain")] })!;
    expect([dust.feature, dust.offset, dust.layout.bytes, [...dust.slots]]).toEqual(["PLUGIN_dust_2", 1024 - 224 - 16, 16, [["grain", 7]]]);
    // a plugin with neither takes no room
    expect(registry.pluginPlace(wind({ owner: "plain" }))!.layout.bytes).toBe(0);

    // no room: by name, with what is left, and nothing of it is kept
    const many = { owner: "many", slots: wind().slots, textures: ["a", "b", "c", "d"].map(texture) };
    expect(registry.pluginPlace(many)).toBeNull();
    expect(warnings().at(-1)).toMatch(/contribution "many" is not registered with the render core: it has 4 textures and the plugins before it left 3 of a material's slots/);
    const big = { owner: "big", slots: wind().slots, uniforms: Array.from({ length: 13 }, (_, i) => value("mat4x4f", `m${i}`)) };
    expect(registry.pluginPlace(big)).toBeNull();
    expect(warnings().at(-1)).toMatch(/contribution "big" .*its values take 832 bytes and the plugins before it left 784 of a material's 1024/);
    expect([...registry.pluginPlace({ ...many, owner: "three", textures: many.textures.slice(1) })!.slots.values()]).toEqual([6, 5, 4]);
    expect(registry.pluginPlace({ ...big, owner: "fits", uniforms: big.uniforms.slice(1) })!.offset).toBe(784 - 768);

    // what the core refuses: other content under an owner, a name that names nothing; and a type that is none
    expect(registry.pluginPlace(wind({ uniforms: [value("vec4f")] }))).toBeNull();
    expect(warnings().at(-1)).toMatch(/contribution "wind" .*registered with other/);
    expect(registry.pluginPlace(wind({ owner: "odd", uniforms: [value("f32", "two words")] }))).toBeNull();
    expect(warnings().at(-1)).toMatch(/contribution "odd" .*`two words`/);
    expect(registry.pluginPlace(wind({ owner: "half", uniforms: [value("f16" as UniformType)] }))).toBeNull();
    expect(warnings().at(-1)).toMatch(/contribution "half" .*its value "v" is of type "f16"/);
    // a name that is another's in WGSL, where a `-` is `_`
    expect(registry.pluginPlace(wind({ owner: "dust_2" }))).toBeNull();
    expect(warnings().at(-1)).toMatch(/contribution "dust_2" .*its owner is the plugin "dust-2"'s in WGSL/);
    // values nothing gives: in every pipeline, or on every material
    expect(registry.registerPlugin(wind({ owner: "all", uniforms: [value("f32")] }), null)).toBe(false);
    expect(warnings().at(-1)).toMatch(/contribution "all" .*in every pipeline/);
    registry.contribute(wind({ owner: "everyone", textures: [texture("t")] }));
    expect(warnings().at(-1)).toMatch(/contribution "everyone" .*on every material nothing gives them values/);
    expect([...registry.everywhere]).toEqual([0, 0]);
  });

  it("converts a contribution's slots to the code the core takes", () => {
    const { code, faults } = contributionCode(
      wind({ slots: [...wind().slots, { slot: "worldPosition", wgsl: { after: "value.y += 1.0;" }, reads: ["pos_w"] }, { slot: "fragment.alpha", wgsl: {} }] }),
    );
    expect(faults).toEqual([]);
    expect(code).toEqual([
      { slot: "vertex.definitions", wgsl: "const WIND_REACH: f32 = 0.5;", models: ["default", "hair"], layer: undefined, reads: undefined },
      { slot: "vertex.position", wgsl: "vertex.pos_local.x += WIND_REACH;", models: ["default", "hair"], layer: 3, reads: undefined },
      { slot: "worldPosition", wgsl: "value.y += 1.0;", models: ["default", "hair"], layer: undefined, reads: ["pos_w"] },
    ]);
  });

  it("hands each registration to the port of a core in a worker, and turns a contribution's features on under the bits the port gave (W12b)", async () => {
    // the page half's host is over the page-side module (`worker/pageFrame.ts`), which has no registry
    const core = await CoreHost.create([], { device: "page", wholeFrame: true, packets: true });
    cores.push(core);
    const names: string[] = [], register = vi.fn();
    provideWorkerCalls(core, { register, feature: (name: string) => names.push(name) - 1 } as Partial<WorkerCalls> as WorkerCalls);
    const registry = shaderRegistry(core);
    expect(registry.registerShader(ember())).toBe(true);
    expect(registry.keywordBit(EMBER, "KW_DEEP")).toBe(1);
    // and `RenderHost.slots` over it: on in every material until it is taken back
    const host = new CoreRenderHost({ core, settings: {} as ProjectSettings, cannotDraw: new CannotDraw(), pixelGrid: () => ({ width: 800, height: 450, pixelRatio: 1 }), world: () => null });
    const back = host.slots.register(wind({ features: ["GUSTS"] }));
    expect(names).toEqual(["PLUGIN_wind", "GUSTS"]);
    expect(register.mock.calls.map(([kind]) => kind as string)).toEqual(["shader", "plugin"]);
    expect([...registry.everywhere]).toEqual([0b11, 0]);
    back();
    expect([...registry.everywhere]).toEqual([0, 0]);
    expect(warnings().filter((said) => said.includes("not registered"))).toEqual([]);
    host.dispose();
    provideWorkerCalls(core, null);
  });
});

// --- Material rows: a surface on the null device, a stand-in for the World's rows (as `materialRows.kinds.test.ts`) ---

/** Just enough DOM for a surface to be made in Node (as `materialRows.test.ts`). */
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

/** No material here names a texture. */
const NO_TEXTURES: MaterialTextureSource = { version: 0, textureId: () => 0, release: () => {} };
/** The next surface's texture source. */
let textures = NO_TEXTURES;

/** One slot of a renderer the stand-in draws. */
interface Slot {
  readonly r: MeshRenderer;
  key: string;
  state: MaterialRowState;
  handle: number;
  pending: boolean;
  stale: boolean;
}

let context: CoreFrameContext;
let slots: Slot[];

/** The material writer and, after it, the stand-in for the World's rows: a slot's row is made with the key and state the port gives, and made again when they change. */
function register(): void {
  slots = [];
  removers.push(registerRowWriter(() => materialRowsWith(() => textures)));
  let cursor = -1, version = -1;
  removers.push(
    registerRowWriter(() => (c) => {
      context = c;
      return {
        sync: () => {
          const changes = MeshRenderer._changes, port = materialRunsOf(c.host);
          const all = !changes.readable(cursor) || port.version !== version;
          version = port.version;
          for (const s of slots) if (all) s.stale = true;
          if (!all) for (let at = cursor; at < changes.end; at++) for (const s of slots) if (s.r === changes.at(at)) s.stale = true;
          cursor = changes.end;
        },
        prepare: (capacities) => {
          const port = materialRunsOf(c.host), state: MaterialRowState = { kind: 0, flags: 0, alphaCutoff: 0 };
          for (const s of slots) {
            if (!s.stale) continue;
            s.stale = false;
            const key = port.slotPath(s.r, 0, DEFAULT_SLOT);
            port.rowState(DEFAULT_SLOT, key, state);
            if (s.handle !== 0 && key === s.key && state.kind === s.state.kind && state.flags === s.state.flags && state.alphaCutoff === s.state.alphaCutoff) continue;
            if (s.handle !== 0) {
              port.runFreed([s.handle]);
              c.host.free(MATERIAL.id, s.handle);
              s.handle = 0;
            }
            s.key = key;
            s.state = { ...state };
            s.pending = true;
          }
          capacities.materials = Math.max(capacities.materials, slots.length + 4);
        },
        write: () => {
          for (const s of slots) {
            if (!s.pending) continue;
            const h = c.host.alloc(MATERIAL.id);
            if (h === 0) continue;
            s.pending = false;
            s.handle = h;
            c.host.meshes.writeMaterial(h, s.state.kind, s.state.flags, s.state.alphaCutoff, 0, [1, 1, 0, 0], 1);
            materialRunsOf(c.host).runMade([h], [DEFAULT_SLOT as SurfaceInfo], [s.key]);
          }
        },
      };
    }),
  );
}

/** A renderer of a model that never loads (the World's own rows draw nothing of it), drawn by the stand-in with `material` ("": the model surface's own). */
function slotOf(material: string): Slot {
  const r = GameObject.create("r").addBehavior(MeshRenderer, { mesh: "models/unloaded.glb", ...(material ? { material } : {}) } as never) as MeshRenderer;
  const s: Slot = { r, key: "", state: { kind: 0, flags: 0, alphaCutoff: 0 }, handle: 0, pending: false, stale: true };
  slots.push(s);
  return s;
}

function frames(s: CoreSurface, world: World, n: number): void {
  for (let i = 0; i < n; i++) {
    s.sync(world);
    s.render(world);
  }
}

/** A World of three materials on a started surface: a shader graph's (a resolver's to claim), a lit asset's, and a model surface's own. */
async function scene(): Promise<{ s: CoreSurface; world: World; water: Slot; lit: Slot; own: Slot }> {
  const material = (fields: Record<string, unknown>): Record<string, unknown> => ({ format: "myco.material@1", ...fields });
  Assets.clearSources();
  Assets.addSource(
    Assets.fromObject({
      "s.json": { format: "myco.scene@1", nodes: [] },
      "g/water.shadergraph.json": { format: "myco.shadergraph@1" },
      "m/water.material.json": material({ shader: "g/water.shadergraph.json" }),
      "m/lit.material.json": material({ color: "#00ff00" }),
    }),
  );
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  Material._resetShared();
  register();
  const water = slotOf("m/water.material.json"), lit = slotOf("m/lit.material.json"), own = slotOf("");
  const world = World.require();
  const s = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" });
  surfaces.push(s);
  expect(await s.started).toBe(true);
  frames(s, world, 3);
  await tick();
  frames(s, world, 2);
  return { s, world, water, lit, own };
}

/** Revision 12's words of a material row, as the core holds them. */
function words(slot: Slot): { shader: number; keywords: number[]; features: number[] } {
  const t = context.host.table(MATERIAL), row = slot.handle & 0x3fffff;
  expect(slot.handle).not.toBe(0);
  return { shader: t.shader[row]!, keywords: Array.from(t.keywords.subarray(row * 2, row * 2 + 2)), features: Array.from(t.features.subarray(row * 2, row * 2 + 2)) };
}

/** The graph's resolver: it registers the graph's shader with the core its row is in, and names it in the row. */
function graphResolver(): MaterialResolver & { hosts: CoreHost[] } {
  const hosts: CoreHost[] = [];
  return {
    name: "graphs",
    hosts,
    claims: (source) => source.kind === "graph",
    write(_source, _surface, out, _textures, host) {
      hosts.push(host);
      if (shaderRegistry(host).registerShader(ember())) out.shader = EMBER;
      out.keywords[0] = 1 << shaderRegistry(host).keywordBit(EMBER, "KW_WARM");
      return false;
    },
  };
}

const NONE = { shader: 0, keywords: [0, 0], features: [0, 0] };

/** What the host wrote into its buffers on the core's device, by handle: the bytes a material's block holds there. */
function deviceBytes(): Map<number, Uint8Array> {
  const buffers = new Map<number, Uint8Array>();
  const alloc = HostBuffers.prototype.alloc, write = HostBuffers.prototype.write;
  vi.spyOn(HostBuffers.prototype, "alloc").mockImplementation(function (this: HostBuffers, bytes, usage) {
    const handle = alloc.call(this, bytes, usage);
    if (handle !== 0) buffers.set(handle, new Uint8Array(bytes));
    return handle;
  });
  vi.spyOn(HostBuffers.prototype, "write").mockImplementation(function (this: HostBuffers, buffer, offset, data) {
    const status = write.call(this, buffer, offset, data);
    if (status === STATUS_OK) buffers.get(buffer)!.set(data, offset);
    return status;
  });
  return buffers;
}

/** Revision 12's `values` and `textures` of a material row, as the core holds them. */
function own(slot: Slot): { values: number[]; textures: number[]; samplers: number } {
  const t = context.host.table(MATERIAL), row = slot.handle & 0x3fffff;
  return { values: Array.from(t.values.subarray(row * 4, row * 4 + 4)), textures: Array.from(t.textures.subarray(row * 8, row * 8 + 8)), samplers: t.textureSamplers[row]! };
}

/** A plugin with a value and a texture of its own, read in vertex code. */
const GUST: SlotContribution = {
  owner: "gust",
  slots: [{ slot: "vertex.world", wgsl: "vertex.pos_world.y += plugin.gust.sway.y * textureSampleLevel(gust_field, gust_field_sampler, vertex.uv, 0.0).r;" }],
  uniforms: [{ name: "speed", type: "f32" }, { name: "sway", type: "vec4f" }],
  textures: [{ name: "field", dim: "2d" }],
  features: ["GUST_ON"],
};

describe("a plugin's own values and textures in the material rows (task D5a)", () => {
  /** A source whose images all have handles from the start but `late.png`, which has one when it is given. */
  const source = { version: 0, ids: new Map([["gust.png", 41], ["base.png", 42]]), held: [] as string[] };
  const counting: MaterialTextureSource = {
    get version() {
      return source.version;
    },
    textureId: (texture) => (source.held.push(String(texture)), source.ids.get(String(texture)) ?? 0),
    release: (texture) => void source.held.splice(source.held.indexOf(String(texture)), 1),
  };
  beforeEach(() => {
    source.version = 0;
    source.held = [];
    source.ids.delete("late.png");
  });

  it("one block a row holds its shader's values and each plugin's at its own place, in the claimed rows alone, through a device loss", async () => {
    const buffers = deviceBytes();
    textures = counting;
    // the graph's shader has values and a texture of its own, declared with it
    const shader = ember({
      uniforms: [{ name: "gain", type: "f32" }, { name: "tint", type: "vec3f" }],
      textures: ["noise"],
      code: [{ slot: "fragment.alpha", wgsl: "surface.alpha *= plugin.ember.gain * textureSample(ember_noise, ember_noise_sampler, surface.uv).r;" }],
    });
    const layout = uniformLayout(shader.uniforms!);
    removers.push(
      registerMaterialResolver({
        name: "graphs",
        claims: (s) => s.kind === "graph",
        write(_s, _surface, out, taken, host) {
          if (shaderRegistry(host).registerShader(shader)) out.shader = EMBER;
          const view = new DataView(out.block.buffer, out.block.byteOffset);
          writeUniform(view, layout.at.get("gain")!.offset, "f32", 7);
          writeUniform(view, layout.at.get("tint")!.offset, "vec3f", [1, 2, 3]);
          out.blockBytes = layout.bytes;
          return taken.take(4, "base.png", "data") === 0;
        },
      }),
    );
    let sway = 5;
    const layer = {
      name: "gust",
      version: 0,
      plugin: GUST,
      claims: (s: { path: string; kind: string }) => s.kind === "graph" || s.kind === "surface",
      write(s: { kind: string }, out: PluginColumns) {
        out.set("speed", 0.25);
        out.set("sway", [0, sway, 0, s.kind === "graph" ? 1 : 2]);
        out.texture("field", s.kind === "graph" ? "gust.png" : "late.png", "data", MATERIAL_SAMPLER.NEAREST);
        out.set("nothing", 1);
        out.set("sway", 1);
        expect(out.texture("nowhere", "gust.png", "data")).toBe(0);
      },
    };
    removers.push(registerMaterialFeatures(layer));
    const { s, world, water, lit, own: bare } = await scene();
    const registry = shaderRegistry(context.host);
    const on = (1 << registry.featureBit("PLUGIN_gust")) | (1 << registry.featureBit("GUST_ON"));
    expect([words(water).features, words(lit).features, words(bare).features]).toEqual([[on, 0], [0, 0], [on, 0]]);
    expect(registry.refusals()).toBe(0);
    const PLACE = 1024 - 32;
    const floats = (slot: Slot, at: number, n: number): number[] => {
      const [buffer, offset, bytes] = own(slot).values;
      expect(bytes).toBe(1024);
      expect(offset! % 256).toBe(0);
      const view = new DataView(buffers.get(buffer!)!.buffer, offset! + at);
      return Array.from({ length: n }, (_, i) => view.getFloat32(i * 4, true));
    };
    const holds = (): void => {
      expect(floats(water, 0, 8)).toEqual([7, 0, 0, 0, 1, 2, 3, 0]);
      expect(floats(water, PLACE, 8)).toEqual([0.25, 0, 0, 0, 0, sway, 0, 1]);
      expect(floats(bare, 0, 8)).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
      expect(floats(bare, PLACE, 8)).toEqual([0.25, 0, 0, 0, 0, sway, 0, 2]);
    };
    holds();
    // two rows, two blocks of one buffer; the row nothing is laid over has none
    expect(own(water).values[0]).toBe(own(bare).values[0]);
    expect(own(water).values[1]).not.toBe(own(bare).values[1]);
    expect(own(lit)).toEqual({ values: [0, 0, 0, 0], textures: [0, 0, 0, 0, 0, 0, 0, 0], samplers: 0 });
    // the shader's texture in slot 4, the plugin's in slot 9, read with the sampler it asked for
    expect(own(water)).toMatchObject({ textures: [42, 0, 0, 0, 0, 41, 0, 0], samplers: MATERIAL_SAMPLER.NEAREST << 20 });
    // a texture not there yet is there when it lands
    expect(own(bare).textures).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
    source.ids.set("late.png", 43);
    source.version++;
    frames(s, world, 1);
    expect(own(bare).textures[5]).toBe(43);
    // names and values that do not fit: each said once, however many rows
    for (const said of [/plugin "gust" sets the value "nothing"/, /plugin "gust" gives one number for its value "sway", which is a vec4f/, /plugin "gust" takes the texture "nowhere"/]) {
      expect(warnings().filter((line) => said.test(line))).toHaveLength(1);
    }

    // the layer's version moves: written again, in the blocks they have
    const [before, writes] = [own(water).values, vi.mocked(HostBuffers.prototype.write).mock.calls.length];
    frames(s, world, 3);
    expect(vi.mocked(HostBuffers.prototype.write).mock.calls).toHaveLength(writes); // nothing in a steady frame
    sway = 9;
    layer.version++;
    frames(s, world, 1);
    expect(own(water).values).toEqual(before);
    holds();

    // the device replaced: the buffers went with it, and the rows name new ones, written again
    buffers.clear();
    expect(context.host.attachNullDevice()).toBe(STATUS_OK);
    frames(s, world, 1);
    expect(buffers.size).toBe(1);
    holds();
    expect(source.held.sort()).toEqual(["base.png", "gust.png", "late.png"]); // one reference a row and slot
  });

  it("leaves a plugin off a material that has its place taken, by name, and the material draws without it", async () => {
    let take: MaterialResolver["write"] = () => false;
    removers.push(registerMaterialResolver({ name: "graphs", version: 0, claims: (s) => s.kind === "graph", write: (...args) => take(...args) }));
    const layer = { name: "gust", version: 0, plugin: GUST, claims: (s: { kind: string }) => s.kind !== "default", write: (_s: unknown, out: PluginColumns) => out.set("speed", 1) };
    removers.push(registerMaterialFeatures(layer));
    textures = counting;
    const { s, world, water, lit } = await scene();
    const registry = shaderRegistry(context.host);
    const on = (1 << registry.featureBit("PLUGIN_gust")) | (1 << registry.featureBit("GUST_ON"));
    const again = (write: MaterialResolver["write"]): void => {
      take = write;
      layer.version++;
      frames(s, world, 1);
    };
    expect(words(water).features).toEqual([on, 0]);
    const cases: [MaterialResolver["write"], RegExp][] = [
      [(_s, _f, out) => ((out.blockBytes = 1008), false), /the material's own values take 1008 bytes, and the plugin's begin at byte 992/],
      [(_s, _f, out) => (out.values.set([77, 256, 64, 0]), false), /keeps its own values in a buffer of its own/],
      [(_s, _f, _out, taken) => (taken.take(9, "base.png", "data"), false), /has a texture of its own in slot 9/],
      [
        (_s, _f, out, _taken, host) => {
          const code = [{ slot: "fragment.definitions" as const, wgsl: "struct Own { a: vec4f }\n@group(1) @binding( 9 ) var<uniform> own: Own;" }];
          if (shaderRegistry(host).registerShader(ember({ id: 12, owner: "byhand", code }))) out.shader = 12;
          return false;
        },
        /its shader's text declares by hand a binding/,
      ],
      [
        (_s, _f, out, _taken, host) => {
          const code = [{ slot: "fragment.definitions" as const, wgsl: "@group(1) @binding(21) var own_sampler: sampler;" }];
          if (shaderRegistry(host).registerShader(ember({ id: 13, name: "graphs/other", owner: "sampled", code }))) out.shader = 13;
          return false;
        },
        /its shader's text declares by hand a binding/,
      ],
    ];
    for (const [write, said] of cases) {
      again(write);
      expect(words(water).features).toEqual([0, 0]);
      expect(words(lit).features).toEqual([on, 0]); // every other material has it
      expect(warnings().filter((line) => line.startsWith('[myco] plugin "gust" is left off material "m/water.material.json": ') && said.test(line))).toHaveLength(1);
    }
    expect(own(water).values).toEqual([0, 0, 0, 0]);
    again(() => false);
    expect(words(water).features).toEqual([on, 0]);
    expect(own(water).values[2]).toBe(1024);
    expect(registry.refusals()).toBe(0);
  });

  it("leaves a plugin off a material whose `own0` or `own1` has a writer, its shader or a plugin laid before", async () => {
    const GRAPH = 14, EYE = 15;
    let shader = GRAPH;
    removers.push(
      registerMaterialResolver({
        name: "graphs",
        version: 0,
        claims: (s) => s.kind === "graph",
        write: (_s, _f, out) => {
          out.shader = shader;
          return false;
        },
      }),
    );
    // a graph that hands its surface the object's position, and one that writes the other varying in a helper
    const code = (wgsl: string): MaterialShader["code"] => [{ slot: "vertex.position", wgsl }, { slot: "fragment.alpha", wgsl: "surface.alpha *= surface.own0.x + surface.own1.x;" }];
    const lay = (owner: string, wgsl: string, claims: (s: { kind: string }) => boolean = (s) => s.kind !== "default") => {
      const layer = { name: owner, version: 0, plugin: { owner, slots: [{ slot: "vertex.end" as const, wgsl }] }, claims };
      removers.push(registerMaterialFeatures(layer));
      return layer;
    };
    const gust = lay("gust", "// vertex.own1 = vec4f(0.0);\nvertex.own0 = vec4f(vertex.uv, 0.0, 0.0);");
    lay("late", "(*vertex).own0.x += 1.0;", (s) => s.kind === "surface");
    lay("reads", "if (vertex.own0.x == 1.0 && vertex.own1.x <= 2.0) { vertex.pos_world.y += vertex.own0.w; }");
    const { s, world, water, lit, own: bare } = await scene();
    const registry = shaderRegistry(context.host);
    expect(registry.registerShader(ember({ id: GRAPH, code: code("vertex.own0 = vec4f(vertex.pos_local, 1.0);") }))).toBe(true);
    expect(registry.registerShader(ember({ id: EYE, name: "graphs/other", owner: "other", code: code("vertex.own1 = vec4f(vertex.normal, 0.0);") }))).toBe(true);
    const bit = (owner: string): number => 1 << registry.featureBit(`PLUGIN_${owner}`);
    gust.version++;
    frames(s, world, 1);
    expect(words(water).features).toEqual([bit("reads"), 0]);
    expect(words(lit).features).toEqual([bit("gust") | bit("reads"), 0]);
    expect(words(bare).features).toEqual([bit("gust") | bit("reads"), 0]); // the one laid first stays
    const off = (owner: string): string[] => warnings().filter((line) => line.startsWith(`[myco] plugin "${owner}" is left off material `));
    expect(off("gust")).toEqual([expect.stringMatching(/"m\/water\.material\.json": its shader's vertex code writes `own0`/)]);
    expect(off("late")).toEqual([expect.stringMatching(/the plugin "gust" writes `own0`/)]);
    expect(off("reads")).toEqual([]);

    // the graph writes the other varying: nothing meets
    shader = EYE;
    gust.version++;
    frames(s, world, 1);
    expect(words(water).features).toEqual([bit("gust") | bit("reads"), 0]);
    expect(registry.refusals()).toBe(0);

    // on every material it would meet every graph's: refused by name
    context.renderHost.slots.register({ owner: "all", slots: [{ slot: "vertex.end", wgsl: "vertex.own1 = vec4f(0.0);" }] });
    expect([...registry.everywhere]).toEqual([0, 0]);
    expect(warnings().filter((line) => /contribution "all" is not registered .*`own0` or `own1`/.test(line))).toHaveLength(1);
  });

  it("takes few buffers for many rows, and uses a freed row's block again", async () => {
    const buffers = deviceBytes();
    removers.push(registerMaterialFeatures({ name: "gust", plugin: GUST, claims: (s) => s.kind === "surface" }));
    const { s, world } = await scene();
    expect(buffers.size).toBe(1);
    for (let i = 0; i < 200; i++) slotOf("");
    frames(s, world, 3);
    const blocks = new Set(slots.filter((slot) => slot.key === "").map((slot) => own(slot).values.slice(0, 2).join(":")));
    expect(blocks.size).toBe(201);
    expect(buffers.size).toBe(2); // 64 blocks, then 256
    // each row forgotten and made again: no buffer more, and no block shared
    const kept = slots.filter((slot) => slot.key === "");
    for (const slot of kept) {
      materialRunsOf(context.host).runFreed([slot.handle]);
      materialRunsOf(context.host).runMade([slot.handle], [DEFAULT_SLOT as SurfaceInfo], [""]);
    }
    expect(buffers.size).toBe(2);
    expect(new Set(kept.map((slot) => own(slot).values.slice(0, 2).join(":"))).size).toBe(201);
  });

  it("allocates nothing in a steady frame over rows with blocks", async () => {
    removers.push(registerMaterialFeatures({ name: "gust", plugin: GUST, claims: (s) => s.kind === "surface" }));
    const { s, world, own: bare } = await scene();
    for (let i = 0; i < 20; i++) slotOf("");
    frames(s, world, 4);
    expect(own(bare).values[2]).toBe(1024);
    await tick();
    expect(await steadyAllocations(/render\/core\/frame\/(material(Rows|Blocks|Resolvers)|shaderRegistry|uniformBlock)\.ts/, () => frames(s, world, 1), { tries: 40 })).toEqual([]);
  }, 120_000);
});

describe("features laid over a material (S0h)", () => {
  it("a plugin's feature laid over a material another resolver claimed is on in that material's rows and in no other's, until it is taken away", async () => {
    const resolver = graphResolver();
    removers.push(registerMaterialResolver(resolver));
    const { s, world, water, lit, own } = await scene();
    const registry = shaderRegistry(context.host);
    // the resolver was handed its row's core, and its shader is the row's
    expect(resolver.hosts.length).toBeGreaterThan(0);
    expect(resolver.hosts.every((host) => host === context.host)).toBe(true);
    expect([words(water), words(lit), words(own)]).toEqual([{ shader: EMBER, keywords: [1, 0], features: [0, 0] }, NONE, NONE]);

    // a plugin registers its code under its feature, and lays the feature (and a keyword) over the graph's material,
    // which it does not resolve: registered after the rows were written
    expect(registry.featureBit("LIGHTMAP")).toBe(0);
    expect(registry.registerPlugin(wind(), "WIND")).toBe(true);
    const bit = registry.featureBit("WIND");
    expect(bit).toBe(1);
    const take = registerMaterialFeatures({ name: "wind", claims: (source) => source.path === "m/water.material.json", features: ["WIND"], keywords: ["KW_DEEP", "KW_NONE"] });
    removers.push(take);
    frames(s, world, 2);
    // on in the claimed material's row, over what its resolver set; in no other row
    expect([words(water), words(lit), words(own)]).toEqual([{ shader: EMBER, keywords: [0b11, 0], features: [1 << bit, 0] }, NONE, NONE]);

    // a layer over the model surface's own material, which no resolver is shown: its row alone
    const takeOwn = registerMaterialFeatures({ name: "decals", claims: (source) => source.kind === "surface", features: ["DECAL_SURFACE", "not a name"], keywords: ["KW_WARM"] });
    removers.push(takeOwn);
    frames(s, world, 2);
    const decal = registry.featureBit("DECAL_SURFACE");
    expect(decal).toBe(2);
    // (a keyword is its shader's: the built-in shader has none; a feature the core refuses a bit is left out, said once)
    expect([words(water), words(lit), words(own)]).toEqual([{ shader: EMBER, keywords: [0b11, 0], features: [1 << bit, 0] }, NONE, { shader: 0, keywords: [0, 0], features: [1 << decal, 0] }]);
    expect(warnings().filter((line) => line.includes("not a name"))).toHaveLength(1);

    // taken away: the rows hold what their resolver wrote again
    take();
    takeOwn();
    frames(s, world, 2);
    expect([words(water), words(lit), words(own)]).toEqual([{ shader: EMBER, keywords: [1, 0], features: [0, 0] }, NONE, NONE]);
  });

  it("a contribution registered through the render host's slots is on in every material until it is taken back, and the `shaderSlots` row is still said", async () => {
    const { s, world, water, lit, own } = await scene();
    const registry = shaderRegistry(context.host);
    const host = context.renderHost;
    const tint: SlotContribution = { owner: "tint", slots: [{ slot: "fragment.alpha", wgsl: "surface.alpha *= 0.5;" }], features: ["TINT_STRONG"] };
    const remove = host.slots.register(tint);
    frames(s, world, 2);
    const on = (1 << registry.featureBit("PLUGIN_tint")) | (1 << registry.featureBit("TINT_STRONG"));
    expect([registry.featureBit("PLUGIN_tint"), registry.featureBit("TINT_STRONG")]).toEqual([0, 1]);
    expect([words(water).features, words(lit).features, words(own).features]).toEqual([[on, 0], [on, 0], [on, 0]]);
    expect(registry.refusals()).toBe(0);
    // linted as on every backend: one contribution an owner, and a fault throws
    expect(() => host.slots.register(tint)).toThrow(/registered already/);
    expect(() => host.slots.register({ owner: "bad", slots: [{ slot: "noSuchSlot" as never, wgsl: "" }] })).toThrow(/no template has/);
    // a second, sharing a feature: the feature stays on while either holds it
    const second = host.slots.register({ owner: "shade", slots: [{ slot: "fragment.definitions", wgsl: "const SHADE: f32 = 1.0;" }], features: ["TINT_STRONG"] });
    frames(s, world, 2);
    const shade = 1 << registry.featureBit("PLUGIN_shade");
    expect(words(lit).features).toEqual([on | shade, 0]);
    remove();
    remove(); // twice: nothing more
    frames(s, world, 2);
    expect([words(water).features, words(lit).features, words(own).features]).toEqual([[shade | (1 << 1), 0], [shade | (1 << 1), 0], [shade | (1 << 1), 0]]);
    second();
    frames(s, world, 2);
    expect([words(water).features, words(lit).features, words(own).features]).toEqual([[0, 0], [0, 0], [0, 0]]);
    // given again, it is on again (the core kept its registration)
    host.slots.register(tint);
    frames(s, world, 2);
    expect(words(own).features).toEqual([on, 0]);
    // the row stays until task D5a: said once however many contributions
    expect(warnings().filter((line) => line.includes("plugin shader contributions"))).toHaveLength(1);
    // one the core's frame cannot take turns nothing on, and is said by name
    host.slots.register({ owner: "coat", slots: [{ slot: "clearcoatNormal", wgsl: "return value;" }] });
    frames(s, world, 2);
    expect(words(own).features).toEqual([on, 0]);
    expect(warnings().filter((line) => /contribution "coat" is not registered with the render core: .*the layer's task/.test(line))).toHaveLength(1);
  });
});
