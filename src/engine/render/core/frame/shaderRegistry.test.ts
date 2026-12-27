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
import type { SlotContribution } from "../../feature/slots";
import { MeshRenderer } from "../../meshRenderer";
import { MATERIAL, STATUS_OK } from "../abi";
import { CoreHost } from "../CoreHost";
import { CannotDraw } from "./cannotDraw";
import { CoreRenderHost } from "./CoreRenderHost";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type CoreFrameContext } from "./hooks";
import { registerMaterialFeatures, registerMaterialResolver, type MaterialResolver } from "./materialResolvers";
import { materialRowsWith, materialRunsOf, type MaterialRowState, type MaterialTextureSource } from "./materialRows";
import { FIRST_SHADER_ID, contributionCode, shaderRegistry, type MaterialShader } from "./shaderRegistry";

let warn: MockInstance<typeof console.warn>;
const cores: CoreHost[] = [];
const surfaces: CoreSurface[] = [];
const removers: (() => void)[] = [];

beforeEach(() => {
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
    // a lighting slot the frame's templates have no point for until CM4: by name, with who brings it
    expect(registry.registerShader(ember({ id: 10, name: "graphs/glow", owner: "glow", code: [{ slot: "irradiance", wgsl: "return value;", reads: [] }] }))).toBe(false);
    expect(warnings().at(-1)).toMatch(/^\[myco\] shader 10 "graphs\/glow" is not registered with the render core: .*`irradiance`.*CM4 \(D5b\)/);
    // a layer's slot
    expect(registry.registerPlugin({ owner: "coat", slots: [{ slot: "clearcoatNormal", wgsl: "return value;" }] }, "COAT")).toBe(false);
    expect(warnings().at(-1)).toMatch(/contribution "coat" is not registered with the render core: .*`clearcoatNormal`.*the layer's task/);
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

    // what the converter refuses never crosses: text before the template's statement, a plugin's own uniforms,
    // textures and view values, and a contribution with no WGSL
    const count = warnings().length;
    expect(registry.registerPlugin({ owner: "early", slots: [{ slot: "worldPosition", wgsl: { before: "let a = 1.0;" } }] }, null)).toBe(false);
    expect(warnings().at(-1)).toMatch(/contribution "early" is not registered with the render core: slot "worldPosition" gives text before the template's statement/);
    expect(registry.registerPlugin(wind({ owner: "own", uniforms: [{ name: "strength", type: "f32" }], textures: [{ name: "noise", dim: "2d" }], viewValues: [{ name: "time", type: "f32" }] }), null)).toBe(false);
    expect(warnings().at(-1)).toMatch(/it declares uniforms: .*it declares textures: .*it declares view values: /);
    expect(registry.registerPlugin({ owner: "gl", slots: [{ slot: "fragment.alpha", wgsl: null, glsl: "alpha *= 0.5;" }] }, null)).toBe(false);
    expect(warnings().at(-1)).toMatch(/contribution "gl" is not registered with the render core: it has no WGSL/);
    expect(warnings()).toHaveLength(count + 3);
    expect(registry.refusals()).toBe(6);
    // each refusal once: the same again says nothing more
    expect(registry.registerShader(ember({ id: 3 }))).toBe(false);
    expect(warnings()).toHaveLength(count + 3);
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

  it("refuses by name, once, in a core frame drawn in a worker, until task W12b", async () => {
    // the page half's host is over the page-side module (`worker/pageFrame.ts`), which has no registry
    const core = await CoreHost.create([], { device: "page", wholeFrame: true, packets: true });
    cores.push(core);
    const registry = shaderRegistry(core);
    expect(registry.registerShader(ember())).toBe(false);
    expect(registry.registerPlugin(wind(), "WIND")).toBe(false);
    expect(registry.featureBit("WIND")).toBe(-1);
    expect([registry.refusals(), registry.lastRefusal()]).toEqual([0, ""]);
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0]).toMatch(/^\[myco\] shader 9 "graphs\/ember": a core frame drawn in a worker registers no shader, plugin or feature yet \(task W12b/);
    // and `RenderHost.slots` over it: linted, said, nothing turned on
    const host = new CoreRenderHost({ core, settings: {} as ProjectSettings, cannotDraw: new CannotDraw(), pixelGrid: () => ({ width: 800, height: 450, pixelRatio: 1 }), world: () => null });
    host.slots.register(wind())();
    expect([...registry.everywhere]).toEqual([0, 0]);
    host.dispose();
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
  removers.push(registerRowWriter(() => materialRowsWith(() => NO_TEXTURES)));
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
    host.slots.register({ owner: "glow", slots: [{ slot: "irradiance", wgsl: "return value;", reads: [] }] });
    frames(s, world, 2);
    expect(words(own).features).toEqual([on, 0]);
    expect(warnings().filter((line) => /contribution "glow" is not registered with the render core: .*CM4 \(D5b\)/.test(line))).toHaveLength(1);
  });
});
