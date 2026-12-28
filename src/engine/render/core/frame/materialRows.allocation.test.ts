// A renderer whose material override changes each frame has its material row written again in each: the material rows
// make no object in that, whatever draws the row (`materialRows.ts` and what it calls: the values laid over a material,
// its resolver, its block). Sampled over real frames of a surface on the null device, with a stand-in for the World's
// rows that asks the port as `worldRows.ts` does. What the renderer itself makes for a value it is handed (its own copy
// of a colour or a list) is the caller's, and not counted; a resolver alone is `materialResolvers.allocation.test.ts`'s.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Color, Vector3 } from "../../../core/math";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../../index";
import { DEFAULT_SLOT, type SurfaceInfo, type TextureInfo } from "../../../scene/models";
import { allocationsIn } from "../../../tests/allocationProfile";
import type { MaterialPropertyValue } from "../../meshRenderer";
import { MeshRenderer } from "../../meshRenderer";
import { MATERIAL } from "../abi";
import { coreBuffers } from "../coreBuffers";
import { CoreSurface } from "./CoreSurface";
import { hairSkinEyeResolver } from "./hairSkinEye";
import { type CoreFrameContext, registerRowWriter } from "./hooks";
import { registerMaterialFeatures, registerMaterialResolver } from "./materialResolvers";
import { materialRowsWith, materialRunsOf, type MaterialRowState } from "./materialRows";
import { materialTexturesWith } from "./materialTextures";

const cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  for (const clean of cleanups.splice(0).reverse()) clean();
  Material._resetShared();
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const GRAPH = {
  format: "myco.shadergraph@1",
  properties: [{ name: "Tint", type: "color", value: "#ffffff" }, { name: "Glow", type: "color", value: "#ff8040" }, { name: "Gain", type: "float", value: 1 }, { name: "Sway", type: "vector3", value: [0, 0, 0] }],
  nodes: [
    { id: "output", type: "output", position: [0, 0], inputs: {} },
    ...["Tint", "Glow", "Gain", "Sway"].map((name) => ({ id: name, type: "property", position: [0, 0], settings: { property: name } })),
  ],
  edges: [["Tint.out", "output.baseColor"], ["Glow.out", "output.emission"], ["Gain.out", "output.roughness"], ["Sway.out", "output.vertexOffset"]].map(([from, to]) => ({ from, to })),
};

const material = (fields: Record<string, unknown>): Record<string, unknown> => ({ format: "myco.material@1", ...fields });
/** {@link GRAPH} with its emission from a texture. */
const MAPPED = {
  ...GRAPH,
  properties: [...GRAPH.properties, { name: "Map", type: "texture", value: "t/colour.png" }],
  nodes: [...GRAPH.nodes, { id: "Map", type: "property", position: [0, 0], settings: { property: "Map" } }, { id: "map", type: "sampleTexture", position: [0, 0] }],
  edges: [...GRAPH.edges.filter((e) => e.to !== "output.emission"), { from: "Map.out", to: "map.texture" }, { from: "map.rgb", to: "output.emission" }],
};

const TEXTURES = { texture: "t/colour.png", normalMap: "t/normal.png", metalRoughMap: "t/rough.png", emissionMap: "asset:t/glow.png" };
const FILES: Record<string, unknown> = {
  "s.json": { format: "myco.scene@1", nodes: [] },
  "t/normal.png.meta.json": { format: "myco.import@1", normalMapGreen: "down", wrap: "clamp" },
  "g/a.shadergraph.json": GRAPH,
  "g/mapped.shadergraph.json": MAPPED,
  "m/mapped.material.json": material({ shader: "g/mapped.shadergraph.json" }),
  "m/textured.material.json": material({ color: "#336699", ...TEXTURES }),
  "m/hairMapped.material.json": material({ shader: "hair", ...TEXTURES }),
  "m/graph.material.json": material({ shader: "g/a.shadergraph.json", properties: { Glow: "#80ff40" } }),
  "m/lit.material.json": material({ color: "#336699" }),
  "m/hair.material.json": material({ shader: "hair" }),
  "m/skin.material.json": material({ shader: "skin" }),
  "m/eye.material.json": material({ shader: "eye" }),
};

/** A model's own surface with every texture, one of them inside its file. */
const inside = (n: number): TextureInfo => ({ image: null, src: null, bytes: new Uint8Array([n]) });
const MODEL_SURFACE: SurfaceInfo = { ...DEFAULT_SLOT, name: "Body", map: inside(1), normalMap: inside(2), metalRoughMap: { image: null, src: null, path: "t/rough.png" }, emissiveMap: { image: null, src: null, path: "t/glow.png" } };

/** The row drawn as the core's material table holds it, with the numbers last written to its block of values. */
interface Drawn {
  readonly handle: number;
  readonly baseColor: number[];
  readonly roughness: number;
  readonly shadingParams: number[];
  readonly shader: number;
  readonly features: number[];
  /** Its own four textures', then `Material.textures`' handles. */
  readonly textures: number[];
  readonly surfaceFlags: number;
  readonly sampler: number;
  readonly block: number[];
}

/** A frame of a started surface with one renderer of `path` (none: `surface`'s own material), and that renderer; `drawn`: its row. */
async function drawing(path: string, surfaceDrawn: SurfaceInfo = DEFAULT_SLOT): Promise<{ r: MeshRenderer; frame: () => void; drawn: () => Drawn }> {
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  Assets.clearSources();
  Assets.addSource(Assets.fromObject(FILES));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  cleanups.push(registerMaterialResolver(hairSkinEyeResolver));
  // the engine's own texture source, whose images are a texel each
  cleanups.push(registerRowWriter(() => materialRowsWith(materialTexturesWith(async () => ({ width: 1, height: 1, data: new Uint8Array(4) })))));
  let context: CoreFrameContext;
  // a model that never loads: the World's own rows draw nothing of it
  const r = GameObject.create("r").addBehavior(MeshRenderer, { mesh: "models/unloaded.glb", material: path } as never) as MeshRenderer;
  let handle = 0, key = "", version = -1, seen = -1, kind = -1;
  const state: MaterialRowState = { kind: 0, flags: 0, alphaCutoff: 0 };
  cleanups.push(
    registerRowWriter(() => (c) => {
      context = c;
      return {
        sync() {},
        prepare(capacities) {
          const port = materialRunsOf(c.host), end = MeshRenderer._changes.end;
          capacities.materials = Math.max(capacities.materials, 4);
          if (end === seen && port.version === version) return;
          seen = end;
          version = port.version;
          const now = port.slotPath(r, 0, surfaceDrawn);
          port.rowState(surfaceDrawn, now, state);
          if (handle !== 0 && now === key && state.kind === kind) return;
          if (handle !== 0) port.runFreed([handle]);
          key = now;
          kind = state.kind;
          handle = 0;
        },
        write() {
          if (handle !== 0) return;
          handle = c.host.alloc(MATERIAL.id);
          if (handle === 0) return;
          c.host.meshes.writeMaterial(handle, state.kind, state.flags, state.alphaCutoff, 0, [1, 1, 0, 0], 1);
          materialRunsOf(c.host).runMade([handle], [surfaceDrawn], [key]);
        },
      };
    }),
  );
  const world = World.require();
  const surface = new CoreSurface({ clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement, world.settings, "runtime", { device: "null" });
  cleanups.push(() => surface.dispose());
  expect(await surface.started).toBe(true);
  const frame = (): void => {
    surface.sync(world);
    surface.render(world);
  };
  for (let i = 0; i < 4; i++) {
    frame();
    await new Promise((done) => setTimeout(done, 0)); // (images are decoded between frames)
  }
  /** The next frame's row, whose block that frame wrote. */
  const drawn = (): Drawn => {
    let block: number[] = [];
    const port = coreBuffers(context.host), write = port.write.bind(port);
    const sent = vi.spyOn(port, "write").mockImplementation((buffer, offset, data) => {
      block = Array.from(new Float32Array(data.slice().buffer));
      return write(buffer, offset, data);
    });
    frame();
    sent.mockRestore();
    expect(handle).not.toBe(0);
    const t = context.host.table(MATERIAL), at = handle & 0x3fffff;
    const lanes = (column: Float32Array | Uint32Array, n: number): number[] => Array.from(column.subarray(at * n, at * n + n));
    return {
      handle, block,
      baseColor: lanes(t.baseColor, 4), roughness: t.roughness[at]!, shadingParams: lanes(t.shadingParams, 8), shader: t.shader[at]!, features: lanes(t.features, 2),
      textures: [t.baseColorTexture[at]!, t.normalTexture[at]!, t.metalRoughTexture[at]!, t.emissiveTexture[at]!, ...lanes(t.textures, 8)],
      surfaceFlags: t.surfaceFlags[at]!, sampler: t.sampler[at]!,
    };
  };
  return { r, frame, drawn };
}

/** The files a rewritten material row runs through. */
const FILES_SAMPLED = /render\/core\/frame\/(material(Rows|Values|Blocks|Resolvers|Textures)|rowImages|graphShaders|hairSkinEye|uniformBlock|shaderRegistry)\.ts|render\/materialResolution\.ts|scene\/(material|shaderGraph)\.ts|core\/color(Space)?\.ts/;
/** The renderer's own copy of a colour it is handed. */
const COPY = /color\.ts:(clone|Color):/;
/** Under this a frame makes no object: V8 may box a number (16 bytes) handed on or read from a record. */
const NUMBER_AND_MORE = 32;

async function bytesAFrame(run: () => void): Promise<{ bytes: number; where: [string, number][] }> {
  const frames = 400;
  let where: [string, number][] = [], bytes = Infinity;
  for (let t = 0; t < 40 && bytes >= NUMBER_AND_MORE; t++) {
    where = await allocationsIn(FILES_SAMPLED, () => {
      for (let i = 0; i < frames; i++) run();
    }, { ignore: COPY });
    bytes = where.reduce((sum, [, of]) => sum + of, 0) / frames;
  }
  return { bytes, where };
}

const BLUE = new Color(0.2, 0.4, 0.8, 1), RED = new Color(0.9, 0.1, 0.1, 1), UP = new Vector3(0, 1, 0), DOWN = new Vector3(0, -1, 0);
const LISTED = [0.3, 0.5, 0.7, 1], OTHER = [0.7, 0.5, 0.3, 1];

interface Animated {
  /** The overrides that change each frame, one of each kind of value a material of that shader takes, and those that stay. */
  readonly values: [string, MaterialPropertyValue, MaterialPropertyValue][];
  readonly stays?: Record<string, MaterialPropertyValue>;
  /** What of the row holds the changing values. */
  readonly changes: readonly (keyof Drawn)[];
  /** The slot the overrides are set on (absent: the renderer's). */
  readonly slot?: number;
  /** How many textures the row holds (absent: none). */
  readonly textures?: number;
  readonly surface?: SurfaceInfo;
}

/** By the material file's name (`model`: no material, the model's own surface), then what of it is another case. */
const ANIMATED: Record<string, Animated> = {
  graph: { stays: { Glow: "#4080ff" }, values: [["Tint", BLUE, RED], ["Gain", 0.25, 0.75], ["Sway", UP, DOWN]], changes: ["block"] },
  "graph, by lists": { stays: { Glow: BLUE }, values: [["Tint", LISTED, OTHER]], changes: ["block"] },
  lit: { stays: { emission: "#4080ff" }, values: [["color", BLUE, RED], ["roughness", 0.25, 0.75]], changes: ["baseColor", "roughness"] },
  "lit, by lists": { values: [["color", LISTED, OTHER]], changes: ["baseColor"] },
  hair: { values: [["rimTint", BLUE, RED], ["primaryShift", 0.05, 0.1]], changes: ["shadingParams"] },
  skin: { values: [["scatteringColor", BLUE, RED], ["scatteringRadius", 2, 3]], changes: ["shadingParams"] },
  eye: { values: [["limbalRingColor", BLUE, RED], ["pupilScale", 1.2, 0.8]], changes: ["shadingParams", "block"] },
  // the same with textures: each is asked for and given back, and its import settings read, at every write
  textured: { values: [["color", BLUE, RED]], changes: ["baseColor"], textures: 4 },
  mapped: { values: [["Gain", 0.25, 0.75]], changes: ["block"], textures: 1 },
  hairMapped: { values: [["rimTint", BLUE, RED]], changes: ["shadingParams"], textures: 2 },
  // one slot's overrides, over a material, over a resolver's and over the model's own surface
  "lit, on a slot": { stays: { emission: LISTED }, values: [["color", BLUE, RED], ["roughness", 0.25, 0.75]], changes: ["baseColor", "roughness"], slot: 0 },
  "textured, on a slot": { values: [["color", LISTED, OTHER], ["normalScale", 1, 2]], changes: ["baseColor"], slot: 0, textures: 4 },
  "hair, on a slot": { values: [["roughness", 0.25, 0.75]], changes: ["roughness"], slot: 0 },
  "model, on a slot": { values: [["color", BLUE, RED]], changes: ["baseColor"], slot: 0, textures: 4, surface: MODEL_SURFACE },
};

it.each(Object.keys(ANIMATED))("a %s material's override that changes each frame allocates nothing", async (name) => {
  const { stays, values, changes, slot, textures = 0, surface } = ANIMATED[name]!, file = name.split(",")[0]!;
  const { r, frame, drawn } = await drawing(file === "model" ? "" : `m/${file}.material.json`, surface);
  for (const [property, value] of Object.entries(stays ?? {})) r.setMaterialProperty(property, value, slot);
  let n = 0;
  const turn = (): void => {
    n++;
    for (let i = 0; i < values.length; i++) r.setMaterialProperty(values[i]![0], values[i]![1 + (n & 1)] as MaterialPropertyValue, slot);
  };
  const run = (): void => {
    turn();
    frame();
  };
  for (let i = 0; i < 300; i++) run();
  const row = (turn(), drawn());
  const { bytes, where } = await bytesAFrame(run);
  expect(bytes, JSON.stringify(where)).toBeLessThan(NUMBER_AND_MORE);
  // what was sampled is that row, written with the frame's values: what holds them changes, and nothing else
  const one = (turn(), drawn()), other = (turn(), drawn());
  expect(one.handle).toBe(row.handle);
  expect(Object.keys(one).filter((k) => JSON.stringify(one[k as keyof Drawn]) !== JSON.stringify(other[k as keyof Drawn])).sort()).toEqual([...changes].sort());
  expect(one.block.length > 0).toBe(changes.includes("block"));
  expect(one.textures.filter((t) => t !== 0)).toHaveLength(textures);
}, 120_000);

it("a script Material's value that changes each frame, and a plugin's laid over it, allocate nothing", async () => {
  let level = 0;
  const layer = {
    name: "gust",
    plugin: { owner: "gust", slots: [{ slot: "fragment.alpha" as const, wgsl: "surface.alpha *= plugin.gust.level;" }], uniforms: [{ name: "level", type: "f32" as const }] },
    claims: (s: { kind: string }) => s.kind === "graph",
    write: (_s: unknown, out: { set(name: string, value: number): void }) => out.set("level", level),
  };
  cleanups.push(registerMaterialFeatures(layer));
  const { r, frame, drawn } = await drawing("m/graph.material.json");
  const instance = r.getMaterialInstance(0);
  const turn = (): void => {
    level = level === 3 ? 5 : 3;
    instance.setFloat("Gain", level + 1);
  };
  const run = (): void => {
    turn();
    frame();
  };
  for (let i = 0; i < 300; i++) run();
  const { bytes, where } = await bytesAFrame(run);
  expect(bytes, JSON.stringify(where)).toBeLessThan(NUMBER_AND_MORE);
  // the plugin is on in the row, and its value is in the row's block beside the material's: both change
  const one = (turn(), drawn()), other = (turn(), drawn());
  expect(one.features).not.toEqual([0, 0]);
  expect(one.shader).not.toBe(0);
  const changed = one.block.flatMap((v, i) => (v !== other.block[i] ? [[v, other.block[i]!]] : []));
  expect(changed.map((c) => c.sort((a, b) => a - b))).toEqual([[4, 6], [3, 5]]);
}, 120_000);
