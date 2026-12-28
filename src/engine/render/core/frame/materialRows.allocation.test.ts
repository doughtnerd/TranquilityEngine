// A renderer whose material override changes each frame has its material row written again in each: the material rows
// make no object in that, whatever draws the row (`materialRows.ts` and what it calls: the values laid over a material,
// its resolver, its block). Sampled over real frames of a surface on the null device, with a stand-in for the World's
// rows that asks the port as `worldRows.ts` does. What the renderer itself makes for a value it is handed (its own copy
// of a colour or a list) is the caller's, and not counted; a resolver alone is `materialResolvers.allocation.test.ts`'s.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Color, Vector3 } from "../../../core/math";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, Material, SceneManager } from "../../../index";
import { DEFAULT_SLOT } from "../../../scene/models";
import { allocationsIn } from "../../../tests/allocationProfile";
import type { MaterialPropertyValue } from "../../meshRenderer";
import { MeshRenderer } from "../../meshRenderer";
import { MATERIAL } from "../abi";
import { HostBuffers } from "../HostBuffers";
import { CoreSurface } from "./CoreSurface";
import { hairSkinEyeResolver } from "./hairSkinEye";
import { registerRowWriter } from "./hooks";
import { registerMaterialFeatures, registerMaterialResolver } from "./materialResolvers";
import { materialRowsWith, materialRunsOf, type MaterialRowState } from "./materialRows";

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
const FILES: Record<string, unknown> = {
  "s.json": { format: "myco.scene@1", nodes: [] },
  "g/a.shadergraph.json": GRAPH,
  "m/graph.material.json": material({ shader: "g/a.shadergraph.json", properties: { Glow: "#80ff40" } }),
  "m/lit.material.json": material({ color: "#336699" }),
  "m/hair.material.json": material({ shader: "hair" }),
  "m/skin.material.json": material({ shader: "skin" }),
  "m/eye.material.json": material({ shader: "eye" }),
};

/** A frame of a started surface with one renderer of `path`, and that renderer; the row it draws is `row`'s. */
async function drawing(path: string): Promise<{ r: MeshRenderer; frame: () => void; row: () => number }> {
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 450, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  Assets.clearSources();
  Assets.addSource(Assets.fromObject(FILES));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  cleanups.push(registerMaterialResolver(hairSkinEyeResolver));
  cleanups.push(registerRowWriter(() => materialRowsWith(() => ({ version: 0, textureId: () => 0, release() {} }))));
  // a model that never loads: the World's own rows draw nothing of it
  const r = GameObject.create("r").addBehavior(MeshRenderer, { mesh: "models/unloaded.glb", material: path } as never) as MeshRenderer;
  let handle = 0, key = "", version = -1, seen = -1, kind = -1;
  const state: MaterialRowState = { kind: 0, flags: 0, alphaCutoff: 0 };
  cleanups.push(
    registerRowWriter(() => (c) => {
      return {
        sync() {},
        prepare(capacities) {
          const port = materialRunsOf(c.host), end = MeshRenderer._changes.end;
          capacities.materials = Math.max(capacities.materials, 4);
          if (end === seen && port.version === version) return;
          seen = end;
          version = port.version;
          const now = port.slotPath(r, 0, DEFAULT_SLOT);
          port.rowState(DEFAULT_SLOT, now, state);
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
          materialRunsOf(c.host).runMade([handle], [DEFAULT_SLOT], [key]);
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
  for (let i = 0; i < 4; i++) frame();
  return { r, frame, row: () => (expect(handle).not.toBe(0), handle) };
}

/** The files a rewritten material row runs through. */
const FILES_SAMPLED = /render\/core\/frame\/(material(Rows|Values|Blocks|Resolvers)|graphShaders|hairSkinEye|uniformBlock|shaderRegistry)\.ts|render\/materialResolution\.ts|scene\/(material|shaderGraph)\.ts|core\/color(Space)?\.ts/;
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

/** The overrides that change each frame, one of each kind of value a material of that shader takes, and one that stays. */
const ANIMATED: Record<string, { stays: Record<string, MaterialPropertyValue>; values: [string, MaterialPropertyValue, MaterialPropertyValue][] }> = {
  graph: { stays: { Glow: "#4080ff" }, values: [["Tint", BLUE, RED], ["Gain", 0.25, 0.75], ["Sway", UP, DOWN]] },
  "graph, by lists": { stays: { Glow: BLUE }, values: [["Tint", LISTED, OTHER]] },
  lit: { stays: { emission: "#4080ff" }, values: [["color", BLUE, RED], ["roughness", 0.25, 0.75]] },
  "lit, by lists": { stays: {}, values: [["color", LISTED, OTHER]] },
  hair: { stays: {}, values: [["rimTint", BLUE, RED], ["primaryShift", 0.05, 0.1]] },
  skin: { stays: {}, values: [["scatteringColor", BLUE, RED], ["scatteringRadius", 2, 3]] },
  eye: { stays: {}, values: [["limbalRingColor", BLUE, RED], ["pupilScale", 1.2, 0.8]] },
};

it.each(Object.keys(ANIMATED))("a %s material's override that changes each frame allocates nothing", async (name) => {
  const { stays, values } = ANIMATED[name]!, shader = name.split(",")[0]!;
  const { r, frame, row } = await drawing(`m/${shader}.material.json`);
  for (const [property, value] of Object.entries(stays)) r.setMaterialProperty(property, value);
  let n = 0;
  const run = (): void => {
    n++;
    for (let i = 0; i < values.length; i++) r.setMaterialProperty(values[i]![0], values[i]![1 + (n & 1)] as MaterialPropertyValue);
    frame();
  };
  for (let i = 0; i < 300; i++) run();
  const at = row();
  const { bytes, where } = await bytesAFrame(run);
  expect(bytes, JSON.stringify(where)).toBeLessThan(NUMBER_AND_MORE);
  // what was sampled is a row written with the frame's values: where they are, they change
  expect(row()).toBe(at);
  if (shader === "graph" || shader === "eye") {
    const sent = vi.spyOn(HostBuffers.prototype, "write");
    run();
    expect(sent).toHaveBeenCalledTimes(1);
  }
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
  const { r, frame } = await drawing("m/graph.material.json");
  const shared = r.getMaterialInstance(0);
  const run = (): void => {
    level = level === 1 ? 2 : 1;
    shared.setFloat("Gain", level);
    frame();
  };
  for (let i = 0; i < 300; i++) run();
  const { bytes, where } = await bytesAFrame(run);
  expect(bytes, JSON.stringify(where)).toBeLessThan(NUMBER_AND_MORE);
}, 120_000);
