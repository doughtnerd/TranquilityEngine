// A model's vertex colours and second UV set on the core frame (task D3′; ruling R104: every kind that draws a mesh),
// from a real World: a glTF loaded by the engine's loader, drawn by a `CoreSurface` over the core's null-device build
// with the engine's parts, as one renderer, as many of one mesh, as a static block's rows and as an HLOD proxy. Read
// from the core's mesh rows (`Mesh.streams`) and from the draws' pipelines (`diagnostics().draws`: a key's low ten bits
// are the draw's variant, `DrawLog.ts`), and the console, which no longer says the core draws no vertex colours.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { loadModel, meshesIfLoaded } from "../../../scene/models";
import { NO_INDEX } from "../../../scene/partition/cellFile";
import { Camera } from "../../camera";
import { Light } from "../../components";
import { Graphics } from "../../Graphics";
import { hlodProxiesOf } from "../../hlod/proxies";
import { MeshRenderer } from "../../meshRenderer";
import { STATIC_ROW, staticBlockRoute, type StaticBlockCell } from "../../staticBlocks";
import { MESH, MESH_STREAMS, PASS_NAME_COLOUR, PASS_NAME_GEOMETRY } from "../abi";
import type { CoreHost } from "../CoreHost";
import type { CoreDraw } from "../DrawLog";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
import "./parts";

/** The geometry template's variant bits (`native/render/crates/render-shader/src/geometry.rs`). */
const CUTOUT = 1 << 2, VERTEX_COLOR = 1 << 8, ECHO = 0x3ff;

function fakeDom(): HTMLElement {
  const canvas = { style: {}, tabIndex: 0, width: 800, height: 450, clientWidth: 800, clientHeight: 450, remove() {} };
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

/** A glTF of one triangle with two UV sets, a cutout material and, when `coloured`, COLOR_0. */
function triangle(coloured: boolean): string {
  const streams = [
    { name: "POSITION", type: "VEC3", values: [0, 0, 0, 1, 0, 0, 0, 1, 0] },
    { name: "NORMAL", type: "VEC3", values: [0, 0, 1, 0, 0, 1, 0, 0, 1] },
    { name: "TEXCOORD_0", type: "VEC2", values: [0, 0, 1, 0, 0, 1] },
    { name: "TEXCOORD_1", type: "VEC2", values: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6] },
    ...(coloured ? [{ name: "COLOR_0", type: "VEC4", values: [1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 1, 1] }] : []),
  ];
  const indices = Buffer.from(new Uint16Array([0, 1, 2, 0]).buffer);
  const parts = streams.map((s) => Buffer.from(new Float32Array(s.values).buffer));
  const bin = Buffer.concat([...parts, indices]);
  let offset = 0;
  const bufferViews = [...parts, indices].map((p) => ({ buffer: 0, byteOffset: (offset += p.length) - p.length, byteLength: p.length }));
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "Tri", mesh: 0 }],
    meshes: [{ name: "Tri", primitives: [{ attributes: Object.fromEntries(streams.map((s, i) => [s.name, i])), indices: streams.length, material: 0 }] }],
    materials: [{ name: "Leaf", alphaMode: "MASK", alphaCutoff: 0.5 }],
    accessors: [
      ...streams.map((s, i) => ({ bufferView: i, componentType: 5126, count: 3, type: s.type, ...(i === 0 ? { min: [0, 0, 0], max: [1, 1, 0] } : {}) })),
      { bufferView: streams.length, componentType: 5123, count: 3, type: "SCALAR" },
    ],
    bufferViews,
    buffers: [{ uri: `data:application/octet-stream;base64,${bin.toString("base64")}`, byteLength: bin.length }],
  };
  return `data:model/gltf+json;base64,${Buffer.from(JSON.stringify(json)).toString("base64")}`;
}

let host: CoreHost | null = null;
let surface: CoreSurface | null = null;
let off: (() => void) | null = null;
let tier = "";

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Graphics._apply("High");
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "coloured.gltf": triangle(true), "plain.gltf": triangle(false) }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  await loadModel("coloured.gltf");
  await loadModel("plain.gltf");
  off = registerRowWriter(() => (context): RowWriter => {
    host = context.host;
    return { sync() {} };
  });
  const camera = GameObject.create("camera");
  camera.transform!.position.set(0, 0, -5);
  // `occlusionCulling` off: the view is not culled on the GPU (task F25), whose draws would be indirect ones the null
  // device logs with no instance count; the draws these cases count are the mesh kinds' direct ones
  camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.05, far: 100, occlusionCulling: false } as never);
  // (a sun that casts, whose passes ask room for every drawable: the instance room `worldRows.ts` asks for the camera's
  // passes counts the renderers' rows and not the static blocks' and the proxies')
  GameObject.create("sun").addBehavior(Light, { type: "directional", castShadows: true } as never);
});

afterEach(() => {
  surface?.dispose();
  surface = null;
  host = null;
  off?.();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** `n` frames of `world` on `s`; the last frame's draws. */
async function frames(s: CoreSurface, world: World, n: number): Promise<CoreDraw[]> {
  let draws: CoreDraw[] = [];
  for (let i = 0; i < n; i++) {
    world.advanceClock(1 / 60);
    s.sync(world);
    s.render(world);
    await tick();
    draws = [...((s.diagnostics().draws ?? []) as readonly CoreDraw[])];
  }
  return draws;
}

/** What `hold` puts in the World a surface draws, and the draws of a frame once its pipelines are ready. */
async function drawn(hold: () => number): Promise<{ instances: number; draws: CoreDraw[] }> {
  const world = World.require();
  const route = staticBlockRoute(world);
  route.bind(["coloured.gltf"]);
  const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
  expect(await s.started).toBe(true);
  await frames(s, world, 1); // the core's writer takes the World's blocks
  const instances = hold();
  return { instances, draws: await frames(s, world, 12) };
}

const render = (mesh: string, name: string, x: number): void => {
  const node = GameObject.create(name);
  node.transform!.position.set(x, 0, 0);
  node.addBehavior(MeshRenderer, { mesh } as never);
};

/** The mesh drawn `n` times by each kind that draws one, and the instances it is seen as. */
const KINDS: Record<string, (mesh: string) => number> = {
  "one renderer": (mesh) => {
    render(mesh, "one", 0);
    return 1;
  },
  "many renderers of one mesh": (mesh) => {
    for (let i = 0; i < 4; i++) render(mesh, `many ${i}`, i * 0.2);
    return 4;
  },
  "a static block's rows": () => {
    const route = staticBlockRoute(World.require()); // bound to the mesh (`drawn`)
    const words = new Uint32Array(2 * STATIC_ROW.WORDS), floats = new Float32Array(words.buffer);
    for (let r = 0; r < 2; r++) {
      words[r * STATIC_ROW.WORDS + STATIC_ROW.MATERIAL] = NO_INDEX;
      floats.set([1, 0, 0, r * 0.2, 0, 1, 0, 0, 0, 0, 1, 0], r * STATIC_ROW.WORDS + STATIC_ROW.MATRIX);
    }
    const cell: StaticBlockCell = {
      key: 7,
      header: { origin: [0, 0, 0], assets: [0], layerRuns: [{ layer: 0, draws: 2 }] },
      json: { statics: { entries: [], materialSets: [] } },
      draws: { words, floats, rows: 2 },
    };
    route.blocks.show(cell, 1);
    return 2;
  },
  "an HLOD proxy": (mesh) => {
    const proxies = hlodProxiesOf(World.require());
    const header = { cell: "0,0,0", layer: "hlod", origin: [0, 0, 0], bounds: [0, 0, -0.5, 1, 1, 0.5], triangles: 1, sourceTriangles: 4, materials: [""], casterTexel: 0 };
    proxies.decoded.push({ header: header as never, meshes: meshesIfLoaded(mesh)! });
    proxies.opacity = new Float32Array([1]);
    proxies.version++;
    return 1;
  },
};

describe("a model's vertex colours, second UV set and cutout on the core frame (task D3′)", () => {
  for (const [kind, hold] of Object.entries(KINDS)) {
    it(`are drawn by ${kind}: the streams in its mesh row, the colour in its draws' variant`, async () => {
      const { instances, draws } = await drawn(() => hold("coloured.gltf"));
      for (const pass of [PASS_NAME_GEOMETRY, PASS_NAME_COLOUR]) {
        const of = draws.filter((d) => d.passName === pass);
        expect(of.reduce((n, d) => n + d.instances, 0)).toBe(instances);
        for (const d of of) expect(d.pipelineKey & ECHO & (CUTOUT | VERTEX_COLOR)).toBe(CUTOUT | VERTEX_COLOR);
      }
      const streams = Array.from(host!.table(MESH).streams).filter((s) => s !== 0);
      expect(streams).toEqual([MESH_STREAMS.UV2 | MESH_STREAMS.COLOR]);
      expect(vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes("vertex colours"))).toEqual([]);
    });
  }

  it("are not in the variant of a mesh without them, whose second UV set is still sent", async () => {
    const { draws } = await drawn(() => KINDS["one renderer"]!("plain.gltf"));
    const colour = draws.filter((d) => d.passName === PASS_NAME_COLOUR);
    expect(colour).toHaveLength(1);
    expect(colour[0]!.pipelineKey & ECHO & (CUTOUT | VERTEX_COLOR)).toBe(CUTOUT);
    expect(Array.from(host!.table(MESH).streams).filter((s) => s !== 0)).toEqual([MESH_STREAMS.UV2]);
  });
});
