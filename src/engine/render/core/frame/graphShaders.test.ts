// Shader graphs on the core frame, host level (task D6; `graphShaders.ts`), over the null-device build of the module:
// materials drawn from files through a started surface, read in the core's own material table, in the values the
// port of the core's buffers was handed, and in what the core's registry took. The parts of the frame are filled in
// here: the material writer and a stand-in for the World's rows; this task's part is the engine's (`parts.ts`).
// What the registered code is, slot by slot, is `graphPlacement.test.ts`'s.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../../index";
import { DEFAULT_SLOT, type SurfaceInfo } from "../../../scene/models";
import { SHADER_GRAPH_TARGETS } from "../../../scene/shaderGraph";
import { SHADING_MODELS, type SlotContribution } from "../../feature/slots";
import { Graphics } from "../../Graphics";
import { MeshRenderer } from "../../meshRenderer";
import { Light } from "../../components";
import { Color, Quaternion } from "../../../core/math";
import { MATERIAL, MATERIAL_FLAGS, MATERIAL_SAMPLER, MATERIAL_SURFACE_CUTOUT, MATERIAL_SURFACE_OPAQUE, MATERIAL_SURFACE_TRANSPARENT, STATUS_OK, SURFACE_FLAGS } from "../abi";
import { coreBuffers } from "../coreBuffers";
import { HostBuffers } from "../HostBuffers";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type CoreFrameContext } from "./hooks";
import { lightRows } from "./lightRows";
import { registerMaterialFeatures, type MaterialTextureRef, type PluginColumns } from "./materialResolvers";
import { materialRowsWith, materialRunsOf, type MaterialRowState } from "./materialRows";
import { FIRST_SHADER_ID, shaderRegistry } from "./shaderRegistry";

let warn: MockInstance<typeof console.warn>;
const surfaces: CoreSurface[] = [];
const removers: (() => void)[] = [];
let quality: string;

beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  quality = Graphics.quality;
});

afterEach(() => {
  for (const s of surfaces.splice(0)) s.dispose();
  for (const remove of removers.splice(0)) remove();
  Graphics._apply(quality);
  Material._resetShared();
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const warnings = (part: string): string[] => warn.mock.calls.map((c) => String(c[0])).filter((line) => line.includes(part));

// --- The project ------------------------------------------------------------------------------------------------------

type Json = Record<string, unknown>;
const node = (id: string, type: string, extra: Json = {}): Json => ({ id, type, position: [0, 0], ...extra });
const property = (name: string): Json => node(name, "property", { settings: { property: name } });

/** A graph file: `edges` as "from>to", `inputs` the output node's. */
const graphFile = (nodes: Json[], edges: string[], extra: Json = {}, inputs: Json = {}): Json => ({
  format: "myco.shadergraph@1",
  nodes: [node("output", "output", { inputs }), ...nodes],
  edges: edges.map((e) => ({ from: e.split(">")[0], to: e.split(">")[1] })),
  ...extra,
});
const material = (fields: Json): Json => ({ format: "myco.material@1", ...fields });

/** A gain, a tint and a texture, with a displacement: what the fixture `graph3d` has. */
const WAVES = graphFile(
  [property("Gain"), property("Tint"), property("Map"), node("map", "sampleTexture"), node("lit", "multiply"), node("n", "normal", { settings: { space: "object" } }), node("push", "multiply")],
  ["Map.out>map.texture", "map.rgb>lit.a", "Tint.out>lit.b", "lit.out>output.baseColor", "n.out>push.a", "Gain.out>push.b", "push.out>output.vertexOffset"],
  { properties: [{ name: "Gain", type: "float", value: 0.5 }, { name: "Tint", type: "color", value: "#ffffff" }, { name: "Map", type: "texture", value: "tex/a.png" }] },
);

function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  return { clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement;
}

/** The core's texture table, as a stand-in: an image has a handle once it is loaded here. */
class Textures {
  version = 0;
  readonly loaded = new Map<string, number>();
  readonly asked: string[] = [];
  textureId(texture: MaterialTextureRef, usage: string): number {
    this.asked.push(`${String(texture)} ${usage}`);
    return this.loaded.get(texture as string) ?? 0;
  }
  release(): void {}
  load(image: string, id: number): void {
    this.loaded.set(image, id);
    this.version++;
  }
}

/** A renderer's slot the stand-in draws. */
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
let textures: Textures;

/** The parts: the material writer and the World's rows (a slot's row is made, and made again, as the port says). */
function register(): void {
  slots = [];
  textures = new Textures();
  removers.push(registerRowWriter(() => materialRowsWith(() => textures)));
  let cursor = -1, version = -1;
  removers.push(
    registerRowWriter(() => (c) => {
      context = c;
      return {
        sync() {
          const changes = MeshRenderer._changes, port = materialRunsOf(c.host);
          const all = !changes.readable(cursor) || port.version !== version;
          version = port.version;
          for (const s of slots) if (all) s.stale = true;
          if (!all) for (let at = cursor; at < changes.end; at++) for (const s of slots) if (s.r === changes.at(at)) s.stale = true;
          cursor = changes.end;
        },
        prepare(capacities) {
          const port = materialRunsOf(c.host), state: MaterialRowState = { kind: 0, flags: 0, alphaCutoff: 0 };
          for (const s of slots) {
            if (!s.stale) continue;
            s.stale = false;
            const key = port.slotPath(s.r, 0, DEFAULT_SLOT);
            port.rowState(DEFAULT_SLOT, key, state);
            if (s.handle !== 0 && key === s.key && state.kind === s.state.kind && state.flags === s.state.flags && state.alphaCutoff === s.state.alphaCutoff) continue;
            free(s);
            s.key = key;
            s.state = { ...state };
            s.pending = true;
          }
          capacities.materials = Math.max(capacities.materials, slots.length + 4);
        },
        write() {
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

function free(s: Slot): void {
  if (s.handle === 0) return;
  materialRunsOf(context.host).runFreed([s.handle]);
  context.host.free(MATERIAL.id, s.handle);
  s.handle = 0;
}

function slotOf(path: string): Slot {
  const r = GameObject.create("r").addBehavior(MeshRenderer, { mesh: "models/unloaded.glb", material: path } as never) as MeshRenderer;
  const s: Slot = { r, key: "", state: { kind: 0, flags: 0, alphaCutoff: 0 }, handle: 0, pending: false, stale: true };
  slots.push(s);
  return s;
}

interface Scene {
  readonly s: CoreSurface;
  readonly world: World;
  frames(n: number): void;
}

/** A started surface over a project of `files`; what is drawn is made with {@link slotOf} before or after. */
async function project(files: Json, drawn: readonly string[]): Promise<Scene & { rows: Slot[] }> {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, ...files }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  Material._resetShared();
  register();
  const rows = drawn.map(slotOf);
  const world = World.require();
  const s = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" });
  surfaces.push(s);
  expect(await s.started).toBe(true);
  const frames = (n: number): void => {
    for (let i = 0; i < n; i++) {
      s.sync(world);
      s.render(world);
    }
  };
  frames(3);
  return { s, world, frames, rows };
}

/** A slot's row as the core's material table holds it. */
function row(slot: Slot) {
  expect(slot.handle).not.toBe(0);
  const t = context.host.table(MATERIAL), at = slot.handle & 0x3fffff;
  const words = (column: Uint32Array, lanes: number): number[] => Array.from(column.subarray(at * lanes, at * lanes + lanes));
  const [buffer, offset, bytes, zero] = words(t.values, 4) as [number, number, number, number];
  return { shader: t.shader[at]!, model: SHADING_MODELS[t.shadingModel[at]!], keywords: words(t.keywords, 2), values: { buffer, offset, bytes, zero }, textures: words(t.textures, 8), samplers: t.textureSamplers[at]!, flags: t.surfaceFlags[at]! };
}

/** Keeps every write to the core's buffers: `block` reads a row's block back as the numbers last written to it, `floats` to three decimals. */
function watchValues(): { writes: () => number; block: (slot: Slot) => number[]; floats: (slot: Slot) => number[] } {
  const port = coreBuffers(context.host), last = new Map<string, number[]>();
  let writes = 0;
  const write = port.write.bind(port);
  vi.spyOn(port, "write").mockImplementation((buffer, offset, data) => {
    writes++;
    last.set(`${buffer}:${offset}`, Array.from(new Float32Array(data.slice().buffer)));
    return write(buffer, offset, data);
  });
  const block = (slot: Slot): number[] => {
    const { buffer, offset } = row(slot).values;
    return last.get(`${buffer}:${offset}`)!;
  };
  return { writes: () => writes, block, floats: (slot) => block(slot).map((x) => Math.round(x * 1000) / 1000) };
}

const overlay = (files: Json): void => Assets.addSource(Assets.fromObject(files));

// --- The tests --------------------------------------------------------------------------------------------------------

describe("shader graphs on the core frame", () => {
  it("registers a graph's shader, packs its properties into the row's block and takes its texture at an own slot", async () => {
    const { frames, rows } = await project({ "g/waves.shadergraph.json": WAVES, "m/a.material.json": material({ shader: "g/waves.shadergraph.json", properties: { Tint: "#ff0000" } }), "tex/a.png.meta.json": { format: "myco.import@1", filter: "point", wrap: "clamp" } }, ["m/a.material.json"]);
    const a = rows[0]!, values = watchValues();
    const before = row(a);
    expect(before.shader).toBeGreaterThanOrEqual(FIRST_SHADER_ID);
    expect(before).toMatchObject({ model: "default", keywords: [0, 0], textures: [0, 0, 0, 0, 0, 0, 0, 0] });
    expect(before.flags & SURFACE_FLAGS.CORE_COMPOSES).not.toBe(0);
    expect(shaderRegistry(context.host).refusals()).toBe(0);
    expect(textures.asked).toContain("tex/a.png color");
    // the image arrives: at the material's slot 4, with its import settings' sampler
    textures.load("tex/a.png", 77);
    frames(2);
    expect(row(a).textures).toEqual([77, 0, 0, 0, 0, 0, 0, 0]);
    expect(row(a).samplers).toBe(MATERIAL_SAMPLER.NEAREST | MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V);
    // its import settings change
    overlay({ "tex/a.png.meta.json": { format: "myco.import@1", wrap: "mirror" } });
    frames(2);
    expect(row(a).samplers).toBe(MATERIAL_SAMPLER.MIRROR);

    // a renderer's value and a script Material's, live: the same shader and texture, the numbers in WGSL's layout
    // (the gain, then the tint at 16)
    a.r.setMaterialProperty("Gain", 2);
    frames(2);
    expect(values.floats(a)).toEqual([2, 0, 0, 0, 1, 0, 0, 1]);
    expect(row(a)).toMatchObject({ shader: before.shader, textures: [77, 0, 0, 0, 0, 0, 0, 0], values: { bytes: 32, zero: 0 } });
    expect(row(a).values.offset % 256).toBe(0);
    a.r.setMaterialProperty("Tint", [0.5, 1, 0, 0.25]);
    frames(2);
    expect(values.floats(a)).toEqual([2, 0, 0, 0, 0.214, 1, 0, 0.25]);
    expect(warnings("[myco]").filter((line) => line.includes("waves"))).toEqual([]);

    // a steady frame writes nothing
    const count = values.writes();
    frames(5);
    expect(values.writes()).toBe(count);
  });

  it("gives one hex the same linear colour as a lit material's, as a texture's texel and as a graph's (R131)", async () => {
    // a channel on the curve's power, one near its foot and one on its straight piece (5 / 255 is under the knee)
    const HEX = "#c02005", BYTES = [0xc0, 0x20, 0x05];
    const { frames, rows } = await project(
      {
        "g/waves.shadergraph.json": WAVES,
        "m/graph.material.json": material({ shader: "g/waves.shadergraph.json", properties: { Tint: HEX } }),
        "m/lit.material.json": material({ color: HEX, emission: HEX }),
        "m/textured.material.json": material({ texture: "tex/one.png" }),
      },
      ["m/graph.material.json", "m/lit.material.json", "m/textured.material.json"],
    );
    const [graph, lit] = rows as [Slot, Slot, Slot], values = watchValues();
    // A texel of a 1 by 1 image of that hex: a colour texture is made in an sRGB format, which the GPU decodes a
    // channel at a time by the curve's definition (WebGPU's `rgba8unorm-srgb`), here worked from it, as an f32.
    expect(textures.asked).toContain("tex/one.png color");
    const texel = BYTES.map((byte) => Math.fround(byte / 255 <= 0.04045 ? byte / 255 / 12.92 : ((byte / 255 + 0.055) / 1.055) ** 2.4));
    const t = context.host.table(MATERIAL), at = (lit.handle & 0x3fffff) * 4;
    expect(Array.from(t.baseColor.subarray(at, at + 3))).toEqual(texel);
    expect(Array.from(t.emissive.subarray(at, at + 3))).toEqual(texel);
    graph.r.setMaterialProperty("Gain", 2); // its block is written again, the file's tint in it at 16
    frames(2);
    expect(values.block(graph).slice(4, 7)).toEqual(texel);
  });

  it("gives one id to the same code whatever file it is in, and each material its own values", async () => {
    const other = { ...WAVES, properties: (WAVES.properties as Json[]).map((p) => (p.name === "Gain" ? { ...p, value: 4 } : p)) };
    const { frames, rows } = await project(
      { "g/waves.shadergraph.json": WAVES, "g/copy.shadergraph.json": other, "m/a.material.json": material({ shader: "g/waves.shadergraph.json" }), "m/b.material.json": material({ shader: "g/copy.shadergraph.json" }), "g/flat.shadergraph.json": graphFile([], [], {}, { baseColor: [1, 0, 0] }) },
      ["m/a.material.json", "m/b.material.json", "g/flat.shadergraph.json"],
    );
    const [a, b, flat] = rows as [Slot, Slot, Slot];
    expect(row(a).shader).toBe(row(b).shader);
    expect(row(a).values.offset === row(b).values.offset && row(a).values.buffer === row(b).values.buffer).toBe(false);
    // a graph named directly, with no property: no block
    expect(row(flat).shader).not.toBe(row(a).shader);
    expect(row(flat).values).toEqual({ buffer: 0, offset: 0, bytes: 0, zero: 0 });
    expect(shaderRegistry(context.host).refusals()).toBe(0);

    // the file changes: other code, another id; changed back, its first
    const first = row(a).shader;
    overlay({ "g/waves.shadergraph.json": graphFile([], [], {}, { baseColor: [0, 1, 0] }) });
    frames(2);
    expect(row(a).shader).not.toBe(first);
    expect(row(b).shader).toBe(first);
    overlay({ "g/waves.shadergraph.json": WAVES });
    frames(2);
    expect(row(a).shader).toBe(first);
  });

  it("draws the material's row kind: opaque, cut out, blended, two-sided", async () => {
    const files: Json = {
      "g/plain.shadergraph.json": graphFile([], []),
      "g/clipped.shadergraph.json": graphFile([], [], { doubleSided: true }, { alphaClip: 0.4 }),
      "g/cutout.shadergraph.json": graphFile([], [], { surface: "cutout" }),
      "g/blended.shadergraph.json": graphFile([], [], { surface: "transparent" }, { alpha: 0.5 }),
      "g/prepass.shadergraph.json": graphFile([], [], { surface: "transparent", depthPrepass: true }, { alpha: 0.5 }),
      "g/glass.shadergraph.json": graphFile([], [], { target: "physical" }, { transmission: 0.5 }),
      "g/strands.shadergraph.json": graphFile([], [], { target: "hair" }),
    };
    const { rows } = await project(files, Object.keys(files));
    const CASTS = MATERIAL_FLAGS.CASTS;
    expect(rows.map((r) => [r.state.kind, r.state.flags])).toEqual([
      [MATERIAL_SURFACE_OPAQUE, CASTS],
      [MATERIAL_SURFACE_CUTOUT, CASTS | MATERIAL_FLAGS.DOUBLE_SIDED],
      [MATERIAL_SURFACE_CUTOUT, CASTS],
      [MATERIAL_SURFACE_TRANSPARENT, 0],
      [MATERIAL_SURFACE_TRANSPARENT, CASTS | MATERIAL_FLAGS.DEPTH_PREPASS],
      [MATERIAL_SURFACE_TRANSPARENT, 0],
      [MATERIAL_SURFACE_CUTOUT, CASTS],
    ]);
    expect(rows.every((r) => row(r).shader >= FIRST_SHADER_ID)).toBe(true);
    // a row its resolver made blended is said once, as the writer's own blended rows are: neither scene pass plans it
    expect(warnings("transparent and transmissive materials")).toHaveLength(1);
  });

  it("registers a graph of every surface target with its shading model, and says by name what is not drawn yet", async () => {
    const path = (t: string): string => `g/${t}.shadergraph.json`;
    const { rows } = await project(Object.fromEntries(SHADER_GRAPH_TARGETS.map((t) => [path(t), graphFile([], [], { target: t })])), SHADER_GRAPH_TARGETS.map(path));
    const models = Object.fromEntries(SHADER_GRAPH_TARGETS.map((t, i) => [t, row(rows[i]!).shader === 0 ? null : row(rows[i]!).model]));
    expect(models).toEqual({ lit: "default", unlit: "unlit", physical: "default", hair: "hair", skin: "skin", eye: "eye", subsurface: "subsurface", decal: "default", "sprite-lit": "sprite", "sprite-unlit": "sprite", "sprite-custom-lit": "sprite", fog: null });
    expect(shaderRegistry(context.host).refusals()).toBe(0);
    for (const [target, what] of [["unlit", "F5"], ["hair", "D18′"], ["skin", "D18′"], ["eye", "D18′"], ["subsurface", "D18′"], ["sprite-lit", "D16"], ["sprite-unlit", "D16"], ["sprite-custom-lit", "D16"], ["fog", "CM5"]] as const) {
      const said = warnings(`g/${target}.shadergraph.json`);
      expect(said, target).toHaveLength(1);
      expect(said[0], target).toContain(what);
    }
    for (const target of ["lit", "physical", "decal"]) expect(warnings(`g/${target}.shadergraph.json`)).toEqual([]);
  });

  it("turns a material's keywords on by the shader's bits, and compiles again for the shader level where the graph asks it", async () => {
    const keyed = graphFile([node("wet", "keyword", { settings: { keyword: "WET" } }), node("look", "keyword", { settings: { keyword: "LOOK" } })], ["wet.out>output.metalness", "look.out>output.roughness"], { keywords: [{ name: "WET" }, { name: "LOOK", values: ["A", "B", "C"] }] });
    const levelled = graphFile([node("q", "qualityBranch", { inputs: { low: 0.1, medium: 0.5, high: 0.9 } })], ["q.out>output.roughness"]);
    Graphics._apply("High");
    const { frames, rows } = await project(
      { "g/keyed.shadergraph.json": keyed, "g/level.shadergraph.json": levelled, "m/off.material.json": material({ shader: "g/keyed.shadergraph.json" }), "m/on.material.json": material({ shader: "g/keyed.shadergraph.json", keywords: { WET: true, LOOK: "C", NOPE: true } }) },
      ["m/off.material.json", "m/on.material.json", "g/level.shadergraph.json"],
    );
    const [off, on, level] = rows as [Slot, Slot, Slot];
    const registry = shaderRegistry(context.host), id = row(on).shader;
    const bits = (...names: string[]): number => names.reduce((m, n) => m | (1 << registry.keywordBit(id, n)), 0);
    expect(row(off)).toMatchObject({ shader: id, keywords: [bits("KW_LOOK_A"), 0] });
    expect(row(on).keywords).toEqual([bits("KW_WET", "KW_LOOK_C"), 0]);
    expect(warnings('no keyword "NOPE"')).toHaveLength(1);
    const high = row(level).shader;
    expect(Graphics._apply("Low")).toBe(true);
    frames(2);
    expect(row(level).shader).not.toBe(high);
    expect(row(on).shader).toBe(id);
  });

  it("turns a script Material's keywords on over the file's, a shared one's and an instance's, and the file's again when they are cleared", async () => {
    const keyed = graphFile([node("wet", "keyword", { settings: { keyword: "WET" } }), node("look", "keyword", { settings: { keyword: "LOOK" } }), property("Gain")], ["wet.out>output.metalness", "look.out>output.roughness", "Gain.out>output.alpha"], {
      keywords: [{ name: "WET" }, { name: "LOOK", values: ["A", "B", "C"] }],
      properties: [{ name: "Gain", type: "float", value: 0.5 }],
    });
    const path = "m/on.material.json";
    const { frames, rows } = await project({ "g/keyed.shadergraph.json": keyed, [path]: material({ shader: "g/keyed.shadergraph.json", keywords: { LOOK: "C" } }) }, [path, path]);
    const [a, b] = rows as [Slot, Slot];
    const registry = shaderRegistry(context.host), id = row(a).shader;
    const bits = (...names: string[]): number[] => [names.reduce((m, n) => m | (1 << registry.keywordBit(id, n)), 0), 0];
    const now = (): number[][] => (frames(2), [row(a).keywords, row(b).keywords]);
    expect(now()).toEqual([bits("KW_LOOK_C"), bits("KW_LOOK_C")]);
    const shared = Material.shared(path);
    shared.setKeyword("WET", true);
    expect(now()).toEqual([bits("KW_WET", "KW_LOOK_C"), bits("KW_WET", "KW_LOOK_C")]);
    shared.setKeyword("LOOK", "B");
    shared.setFloat("Gain", 0.25);
    expect(now()).toEqual([bits("KW_WET", "KW_LOOK_B"), bits("KW_WET", "KW_LOOK_B")]);
    // one renderer's own
    const own = b.r.materialInstance;
    own.setKeyword("WET", false);
    own.setKeyword("LOOK", "A");
    expect(now()).toEqual([bits("KW_WET", "KW_LOOK_B"), bits("KW_LOOK_A")]);
    shared.clearKeyword("LOOK");
    own.clearKeyword("LOOK");
    expect(now()).toEqual([bits("KW_WET", "KW_LOOK_C"), bits("KW_LOOK_C")]);
    shared.setKeyword("MISSPELT", true);
    now();
    expect(warnings('m/on.material.json: the shader has no keyword "MISSPELT"')).toHaveLength(1);
    Material._resetShared();
    expect(now()[0]).toEqual(bits("KW_LOOK_C"));
    expect(row(a).shader).toBe(id);
  });

  it("draws a shader whose WGSL declares `uniforms` at module scope under a keyword while the keyword is off, and says why once where it is on (B8)", async () => {
    const code = "#ifdef KW_BOXED\nstruct Box { Gain: f32 }\nvar<private> uniforms: Box;\n#endif\nfn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  (*out).alpha = uniforms.Gain;\n}";
    const shader = { format: "myco.shader@1", target: "lit", surface: "transparent", properties: [{ name: "Gain", type: "float", value: 0.5 }], keywords: [{ name: "BOXED" }], wgsl: { code } };
    const { frames, rows } = await project(
      { "s/box.shader.json": shader, "m/off.material.json": material({ shader: "s/box.shader.json" }), "m/on.material.json": material({ shader: "s/box.shader.json", keywords: { BOXED: true } }) },
      ["m/off.material.json", "m/on.material.json"],
    );
    const [off, on] = rows as [Slot, Slot];
    const now = (slot: Slot) => ({ drawn: row(slot).shader >= FIRST_SHADER_ID, kind: slot.state.kind, values: row(slot).values.bytes !== 0 });
    const DRAWN = { drawn: true, kind: MATERIAL_SURFACE_TRANSPARENT, values: true }, PLAIN = { drawn: false, kind: MATERIAL_SURFACE_OPAQUE, values: false };
    const said = (path: string): string[] => warnings(`${path}: `).filter((line) => /declares "uniforms" at module scope.*KW_BOXED.*draws the default surface/.test(line));
    expect([now(off), now(on)]).toEqual([DRAWN, PLAIN]);
    expect([said("m/off.material.json").length, said("m/on.material.json").length]).toEqual([0, 1]);
    // a script turns it on, and off again
    const shared = Material.shared("m/off.material.json");
    shared.setKeyword("BOXED", true);
    frames(3);
    expect(now(off)).toEqual(PLAIN);
    expect(said("m/off.material.json")).toHaveLength(1);
    shared.setKeyword("BOXED", false);
    frames(3);
    expect(now(off)).toEqual(DRAWN);
    expect([said("m/off.material.json").length, said("m/on.material.json").length]).toEqual([1, 1]);
  });

  it("draws a file it cannot compile as the default surface, says why once, and draws it once it is there", async () => {
    const { frames, rows } = await project({ "m/a.material.json": material({ shader: "g/late.shadergraph.json" }), "s/raw.shader.json": { format: "myco.shader@1", target: "lit", wgsl: { code: "fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) { (*out).alpha = fragmentInputs.vMycoUv.x; }" } } }, ["m/a.material.json", "s/raw.shader.json"]);
    const [late, raw] = rows as [Slot, Slot];
    expect([row(late).shader, row(raw).shader]).toEqual([0, 0]);
    expect(warnings("isn't in the project. Its materials draw the default surface")).toHaveLength(1);
    expect(warnings("fragmentInputs.vMycoUv")).toHaveLength(1);
    overlay({ "g/late.shadergraph.json": WAVES });
    frames(2);
    expect(row(late).shader).toBeGreaterThanOrEqual(FIRST_SHADER_ID);
  });

  it("draws WGSL over the old renderer's names, and says each rewritten line of Babylon's once with its file and line; a documented shared uniform is rewritten unsaid (D22, R142)", async () => {
    const wgsl = "fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  // scene.view\n  (*out).baseColor = fragmentInputs.vPositionW + fragmentInputs.vNormalW;\n  (*out).alpha = uniforms.uMycoTime;\n}";
    const { frames, rows } = await project(
      {
        "s/old.shader.json": { format: "myco.shader@1", target: "lit", wgsl: "asset:s/old.wgsl" },
        "s/old.wgsl": wgsl,
        "m/a.material.json": material({ shader: "s/old.shader.json" }),
        "m/b.material.json": material({ shader: "s/old.shader.json" }),
      },
      ["m/a.material.json", "m/b.material.json"],
    );
    frames(2);
    expect(row(rows[0]!).shader).toBeGreaterThanOrEqual(FIRST_SHADER_ID);
    const said = (name: string, line: number): string => `[myco] s/old.wgsl:${line}: "${name}", a name of the Babylon renderer's shaders, was rewritten for the render core's frame.`;
    expect(warnings("s/old.wgsl")).toEqual([said("fragmentInputs.vPositionW", 3), said("fragmentInputs.vNormalW", 3)]);
  });

  it("refuses an old name the frame has nothing for with its file and line, and draws the default surface (D22)", async () => {
    const wgsl = "fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  (*out).baseColor = mesh.world[3].xyz;\n  (*out).emission = scene.ambient.xyz;\n}";
    const { rows } = await project({ "s/no.shader.json": { format: "myco.shader@1", target: "lit", wgsl: { code: wgsl } } }, ["s/no.shader.json"]);
    expect(row(rows[0]!).shader).toBe(0);
    expect(warnings("s/no.shader.json")).toEqual([
      `[myco] s/no.shader.json: its WGSL reads "mesh.world" at s/no.shader.json (line 2 of its WGSL), which is a name of the Babylon renderer's shaders; "scene.ambient" at s/no.shader.json (line 3 of its WGSL), which is a name of the Babylon renderer's shaders. Its materials draw the default surface, its decals nothing.`,
    ]);
  });

  it("writes the main light into the block of a material that reads it, again when it moves, and the default sun with none (R120)", async () => {
    removers.push(registerRowWriter(() => lightRows));
    const wgsl = "fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  (*out).emission = uniforms.uMycoMainLightColor * uniforms.Gain * uniforms.uMycoMainLightDir;\n}";
    const { frames, rows } = await project({ "s/sun.shader.json": { format: "myco.shader@1", target: "lit", properties: [{ name: "Gain", type: "float", value: 3 }], wgsl: { code: wgsl } } }, ["s/sun.shader.json"]);
    const slot = rows[0]!, values = watchValues();
    // Gain, then the two vec3f, each on 16 bytes. No directional light: the way to the default sun, (4, 10, -6) over
    // its length sqrt(152), and white.
    const none = [3, 0, 0, 0, 0.324, 0.811, -0.487, 0, 1, 1, 1, 0];
    frames(2);
    expect(row(slot).values.bytes).toBe(48);
    slot.r.setMaterialProperty("Gain", 2);
    frames(2);
    expect(values.floats(slot)).toEqual([2, ...none.slice(1)]);
    // One light that shines straight down, pure red at 2: the way to it is up.
    const node = GameObject.create("sun");
    node.transform!.rotation = Quaternion.fromEuler(Math.PI / 2, 0, 0);
    const sun = node.addBehavior(Light as never, { type: "directional", intensity: 2, color: new Color(1, 0, 0, 1) } as never) as unknown as Light;
    frames(2);
    expect(values.floats(slot).map((x) => x + 0)).toEqual([2, 0, 0, 0, 0, 1, 0, 0, 2, 0, 0, 0]);
    // and it writes nothing while nothing moves
    const written = values.writes();
    frames(3);
    expect(values.writes()).toBe(written);
    sun.intensity = 4;
    frames(2);
    expect(values.floats(slot).slice(8, 11)).toEqual([4, 0, 0]);
    sun.enabled = false;
    frames(2);
    expect(values.floats(slot)).toEqual([2, ...none.slice(1)]);
    // Which light: the World's sun over a brighter one, and neither where it lights no layer.
    sun.enabled = true;
    sun.sun = true;
    const other = GameObject.create("other").addBehavior(Light as never, { type: "directional", intensity: 9, color: new Color(0, 0, 1, 1) } as never) as unknown as Light;
    frames(2);
    expect(values.floats(slot).slice(8, 11)).toEqual([4, 0, 0]);
    sun.cullingMask = 0;
    frames(2);
    expect(values.floats(slot).slice(8, 11)).toEqual([0, 0, 9]);
    other.cullingMask = 0;
    frames(2);
    expect(values.floats(slot)).toEqual([2, ...none.slice(1)]);
  });

  it("writes every block again on the next device, and takes a block back when nobody draws with it", async () => {
    // blocks as large as they come: 1,024 bytes, 64 to a page
    const properties = Array.from({ length: 64 }, (_, i) => ({ name: `V${i}`, type: "vector4", value: [0, 0, 0, i] }));
    const files: Json = { "s/wide.shader.json": { format: "myco.shader@1", target: "lit", properties, wgsl: { code: "fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  (*out).baseColor = uniforms.V0.xyz * uniforms.V63.w;\n}" } } };
    for (let i = 0; i < 150; i++) files[`m/${i}.material.json`] = material({ shader: "s/wide.shader.json", properties: { V0: [i, 0, 0, 0] } });
    const { frames, rows } = await project(files, ["m/0.material.json"]);
    const keep = rows[0]!, values = watchValues();
    expect(row(keep).values.bytes).toBe(1024);
    expect(context.host.attachNullDevice()).toBe(STATUS_OK);
    frames(2);
    expect(values.floats(keep).slice(0, 8)).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    // 149 materials drawn one after another, each freed before the next: more than two pages' worth, in one page
    const buffers = new Set<number>();
    for (let i = 1; i < 150; i++) {
      const s = slotOf(`m/${i}.material.json`);
      frames(2);
      expect(values.floats(s)[0]).toBe(i);
      buffers.add(row(s).values.buffer);
      slots.pop();
      free(s);
    }
    expect([...buffers]).toEqual([row(keep).values.buffer]);
    expect(values.floats(keep)[0]).toBe(0); // never taken from under the row that draws
  });

  it("says once, by the material's path, that the core has no buffer for its values, and draws it once there is one", async () => {
    let refuse = true;
    const alloc = HostBuffers.prototype.alloc;
    vi.spyOn(HostBuffers.prototype, "alloc").mockImplementation(function (this: HostBuffers, bytes, usage) {
      return refuse ? 0 : alloc.call(this, bytes, usage);
    });
    const { frames, rows } = await project({ "g/waves.shadergraph.json": WAVES, "m/a.material.json": material({ shader: "g/waves.shadergraph.json" }) }, ["m/a.material.json"]);
    frames(3);
    expect(warnings("m/a.material.json")).toEqual([expect.stringContaining("no buffer left")]);
    refuse = false;
    // the row waits, as one whose texture is loading: written again when the texture table moves
    textures.load("tex/a.png", 77);
    frames(2);
    expect(row(rows[0]!)).toMatchObject({ values: { bytes: 32 }, textures: [77, 0, 0, 0, 0, 0, 0, 0] });
    expect(row(rows[0]!).values.buffer).not.toBe(0);
    expect(row(rows[0]!).shader).toBeGreaterThanOrEqual(FIRST_SHADER_ID);
  });

  it("shares its material with a plugin that has values of its own: one block, the graph's numbers first and the plugin's at its place", async () => {
    let level = 3;
    const gust = (uniforms: SlotContribution["uniforms"]): SlotContribution => ({ owner: "gust", slots: [{ slot: "fragment.alpha", wgsl: "surface.alpha *= plugin.gust.level;" }], uniforms });
    const layer = { name: "gust", version: 0, plugin: gust([{ name: "level", type: "f32" }]), claims: (s: { kind: string }) => s.kind === "graph", write: (_s: unknown, out: PluginColumns) => out.set("level", level) };
    removers.push(registerMaterialFeatures(layer));
    // the same numbers in a graph and in a shader asset, whose code a project wrote; and one whose numbers fill the block
    const asset = (properties: Json[], line: string): Json => ({ format: "myco.shader@1", target: "lit", properties, wgsl: { code: `fn surface(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  ${line}\n}` } });
    const wide = Array.from({ length: 64 }, (_, i) => ({ name: `V${i}`, type: "vector4", value: [0, 0, 0, i] }));
    const { frames, rows } = await project(
      {
        "g/waves.shadergraph.json": WAVES,
        "s/own.shader.json": asset(WAVES.properties as Json[], "(*out).baseColor = uniforms.Tint.rgb * uniforms.Gain;"),
        "s/wide.shader.json": asset(wide, "(*out).baseColor = uniforms.V63.xyz;"),
      },
      ["g/waves.shadergraph.json", "s/own.shader.json", "s/wide.shader.json"],
    );
    const values = watchValues(), registry = shaderRegistry(context.host), on = 1 << registry.featureBit("PLUGIN_gust");
    const features = (slot: Slot): number => context.host.table(MATERIAL).features[(slot.handle & 0x3fffff) * 2]!;
    const [waves, own, full] = rows as [Slot, Slot, Slot];
    level = 4;
    layer.version++;
    waves.r.setMaterialProperty("Gain", 2);
    frames(2);
    expect([waves, own, full].map(features)).toEqual([on, on, 0]);
    for (const [slot, gain] of [[waves, 2], [own, 0.5]] as const) {
      expect(row(slot).shader).toBeGreaterThanOrEqual(FIRST_SHADER_ID);
      expect(row(slot).values.bytes).toBe(1024);
      expect(values.floats(slot).slice(0, 8)).toEqual([gain, 0, 0, 0, 1, 1, 1, 1]);
      expect(values.floats(slot).slice(252)).toEqual([4, 0, 0, 0]);
    }
    // no room: left off, by name, and the material draws without it
    expect(row(full).shader).toBeGreaterThanOrEqual(FIRST_SHADER_ID);
    expect(warnings("is left off")).toEqual(['[myco] plugin "gust" is left off material "s/wide.shader.json": the material\'s own values take 1024 bytes, and the plugin\'s begin at byte 1008']);
    expect(registry.refusals()).toBe(0);
  });

  it("draws the graph's own value for an override that does not suit the property", async () => {
    const { frames, rows } = await project({ "g/waves.shadergraph.json": WAVES }, ["g/waves.shadergraph.json"]);
    const values = watchValues(), own = [0.5, 0, 0, 0, 1, 1, 1, 1];
    const drawnWith = (name: string, value: unknown): number[] => {
      rows[0]!.r.setMaterialProperty(name, value as never);
      frames(1);
      return values.floats(rows[0]!);
    };
    expect(drawnWith("Tint", [1, 0, 0])).toEqual([0.5, 0, 0, 0, 1, 0, 0, 1]);
    expect(drawnWith("Tint", [0, 1, 0, 0.5])).toEqual([0.5, 0, 0, 0, 0, 1, 0, 0.5]);
    expect(drawnWith("Tint", "#0000FF")).toEqual([0.5, 0, 0, 0, 0, 0, 1, 1]);
    for (const wrong of [[1, 0], [1, 0, Infinity], [1, 0, "1"], "red", 3]) expect(drawnWith("Tint", wrong), JSON.stringify(wrong)).toEqual(own);
    expect(drawnWith("Gain", [2, 2])).toEqual(own);
    expect(drawnWith("Gain", 2)).toEqual([2, ...own.slice(1)]);
  });

  it("is taken out with the last surface that draws with it", async () => {
    const { s, rows } = await project({ "g/waves.shadergraph.json": WAVES }, ["g/waves.shadergraph.json"]);
    expect(row(rows[0]!).shader).not.toBe(0);
    const { materialResolverFor } = await import("./materialResolvers");
    const source = { kind: "graph", path: "g/waves.shadergraph.json", settings: null, graph: "g/waves.shadergraph.json", values: null, slotValues: null } as const;
    expect(materialResolverFor(source)).not.toBeNull();
    s.dispose();
    // no surface draws: nothing claims a graph until the next one starts
    expect(materialResolverFor(source)).toBeNull();
  });
});
