// A material whose value animates has its row written every frame: the core frame's own resolvers (`graphShaders.ts`,
// `hairSkinEye.ts`) make no object in that. Asked through their port (`MaterialResolver.write`) on a started surface over
// the null device, not through frames: there `materialRows.ts` allocates for a changed override itself (a copy of the
// settings, a record of the values), so only a resolver's own file could be sampled, and not what it calls. Here every
// engine file is.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Color } from "../../../core/math";
import { World } from "../../../core/World";
import { Assets, Engine, SceneManager } from "../../../index";
import { parseMaterial } from "../../../scene/material";
import { DEFAULT_SLOT } from "../../../scene/models";
import type { GraphValue } from "../../../scene/shaderGraph";
import { allocationsIn } from "../../../tests/allocationProfile";
import { HostBuffers } from "../HostBuffers";
import { CoreSurface } from "./CoreSurface";
import { hairSkinEyeResolver } from "./hairSkinEye";
import { registerRowWriter, type CoreFrameContext } from "./hooks";
import { materialResolverFor, registerMaterialResolver, type MaterialColumns, type MaterialResolverTextures, type MaterialSource } from "./materialResolvers";

const GRAPH = {
  format: "myco.shadergraph@1",
  properties: [{ name: "Tint", type: "color", value: "#ffffff" }, { name: "Glow", type: "color", value: "#ff8040" }, { name: "Map", type: "texture", value: "t/map.png" }],
  keywords: [{ name: "WET" }, { name: "LOOK", values: ["A", "B"] }],
  nodes: [
    { id: "output", type: "output", position: [0, 0], inputs: {} },
    ...["Tint", "Glow", "Map"].map((name) => ({ id: name, type: "property", position: [0, 0], settings: { property: name } })),
    { id: "map", type: "sampleTexture", position: [0, 0] },
    { id: "lit", type: "multiply", position: [0, 0] },
  ],
  edges: [["Map.out", "map.texture"], ["map.rgb", "lit.a"], ["Tint.out", "lit.b"], ["lit.out", "output.baseColor"], ["Glow.out", "output.emission"]].map(([from, to]) => ({ from, to })),
};

const cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  for (const clean of cleanups.splice(0).reverse()) clean();
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A started surface's frame context, over a project of the graph and an image. */
async function started(): Promise<CoreFrameContext> {
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "g/a.shadergraph.json": GRAPH }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  let context: CoreFrameContext | undefined;
  cleanups.push(registerMaterialResolver(hairSkinEyeResolver));
  cleanups.push(registerRowWriter(() => (c) => ((context = c), { sync() {}, prepare() {}, write() {} })));
  const world = World.require();
  const surface = new CoreSurface({ clientWidth: 800, clientHeight: 450, appendChild() {} } as unknown as HTMLElement, world.settings, "runtime", { device: "null" });
  cleanups.push(() => surface.dispose());
  expect(await surface.started).toBe(true);
  for (let i = 0; i < 3; i++) {
    surface.sync(world);
    surface.render(world);
  }
  return context!;
}

const columns = (): MaterialColumns => ({
  baseColor: new Float32Array(4), metallic: 0, roughness: 0, normalScale: 1, emissive: new Float32Array(3),
  baseColorTexture: 0, normalTexture: 0, metalRoughTexture: 0, emissiveTexture: 0, uvTransform: new Float32Array(4),
  sampler: 0, surfaceFlags: 0, geometryFlags: 0, reactive: 0, f0Factor: 1, uvRotation: 0, shadingModel: 0,
  shadingParams: new Float32Array(8), shader: 0, keywords: new Uint32Array(2), features: new Uint32Array(2),
  block: new Uint8Array(1024), blockBytes: 0, values: new Uint32Array(4), textures: new Uint32Array(8), textureSamplers: 0,
});

/** A material file's source, and what turns a colour of its to another one (made before: the test itself allocates nothing). */
function drawn(shader: string): { source: MaterialSource; animate: (n: number) => void } {
  const keywords = shader === "graph" ? { WET: true, LOOK: "B" } : {};
  const file = { format: "myco.material@1", shader: shader === "graph" ? "g/a.shadergraph.json" : shader, keywords, flowMap: "t/map.png", curvatureMap: "t/map.png", irisTexture: "t/map.png", diffusionProfile: shader === "eye" ? "builtin:diffusion/skin" : "" };
  const settings = parseMaterial(file, "m/a.material.json").settings;
  const tints = [[0.3, 0.5, 1], [0.8, 0.5, 1]], values: Record<string, GraphValue> = { Tint: tints[0]!, Glow: "#80ff40" };
  const source: MaterialSource = {
    kind: shader === "graph" ? "graph" : "asset", path: "m/a.material.json", settings, graph: shader === "graph" ? "g/a.shadergraph.json" : null,
    values: shader === "graph" ? values : null, slotValues: null,
  };
  const colors = [new Color(0.2, 0.5, 0.7), new Color(0.9, 0.4, 0.1)];
  return {
    source,
    animate: (n) => {
      values.Tint = tints[n & 1]!;
      settings.rimTint = settings.scatteringColor = settings.limbalRingColor = colors[n & 1]!;
    },
  };
}

/** The bytes one `row` allocates on average, and where: a sample of 400, taken again while V8 still optimises. */
async function bytesOf(row: () => void): Promise<{ bytes: number; where: [string, number][] }> {
  const rows = 400;
  let where: [string, number][] = [], bytes = Infinity;
  for (let t = 0; t < 40 && bytes >= NUMBER_AND_MORE; t++) {
    where = await allocationsIn(/\/src\/engine\//, () => {
      for (let i = 0; i < rows; i++) row();
    });
    bytes = where.reduce((sum, [, of]) => sum + of, 0) / rows;
  }
  return { bytes, where };
}

/**
 * Under this a row makes no object: V8 may box a number (16 bytes) that it reads from a record of numbers, or hands to
 * a function it did not inline, and which it boxes differs from run to run. The smallest typed array, closure or object
 * with two fields is more, and each row makes the same.
 */
const NUMBER_AND_MORE = 32;

it.each(["graph", "hair", "skin", "eye"])("a row written again as a value of its %s material animates allocates nothing", async (shader) => {
  const context = await started(), { source, animate } = drawn(shader), out = columns(), texture = { slot: 0 };
  const textures: MaterialResolverTextures = { take: (slot) => (texture.slot = slot) };
  const resolver = materialResolverFor(source)!;
  let n = 0, waited = false;
  const write = (): void => {
    animate(++n);
    out.textureSamplers = 0;
    waited = resolver.write(source, DEFAULT_SLOT, out, textures, context.host) || waited;
  };
  for (let i = 0; i < 200; i++) write();
  const { bytes, where } = await bytesOf(write);
  expect(bytes, JSON.stringify(where)).toBeLessThan(NUMBER_AND_MORE);
  // what was sampled is a whole row: its shader, a map's keyword, its texture and its values
  const sent = vi.spyOn(HostBuffers.prototype, "write"), params = out.shadingParams.slice();
  write();
  expect([waited, out.shader !== 0, out.keywords[0] !== 0, texture.slot >= 4]).toEqual([false, true, true, true]);
  if (shader === "graph" || shader === "eye") expect(sent).toHaveBeenCalledTimes(1);
  if (shader !== "graph") expect(out.shadingParams).not.toEqual(params);
}, 60_000);
