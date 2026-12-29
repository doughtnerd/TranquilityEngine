// Two things `worldRows.ts` owes every World on the core frame (ADR 0834), through what the engine runs: a
// `CoreSurface` over the core's null-device build with the engine's parts, the mesh table's rows and the null device's
// draw log (`diagnostics().draws`).
//  - A mesh's tangents (`ModelMesh.tangents`) are sent with it: its row has the `TANGENT` stream.
//  - A camera's passes have instance room for every drawable the World's rows hold: the renderers', the static blocks'
//    and the HLOD proxies'. With no light that casts (whose passes ask room for every drawable), the camera's own count
//    is all there is.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { loadModel, meshesIfLoaded } from "../../../scene/models";
import { NO_INDEX } from "../../../scene/partition/cellFile";
import { Camera } from "../../camera";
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

/** A glTF of one triangle with normals and a UV set and, when `tangents`, TANGENT. */
function triangle(tangents: boolean): string {
  const streams = [
    { name: "POSITION", type: "VEC3", values: [0, 0, 0, 1, 0, 0, 0, 1, 0] },
    { name: "NORMAL", type: "VEC3", values: [0, 0, 1, 0, 0, 1, 0, 0, 1] },
    { name: "TEXCOORD_0", type: "VEC2", values: [0, 0, 1, 0, 0, 1] },
    ...(tangents ? [{ name: "TANGENT", type: "VEC4", values: [1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1] }] : []),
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
    meshes: [{ name: "Tri", primitives: [{ attributes: Object.fromEntries(streams.map((s, i) => [s.name, i])), indices: streams.length }] }],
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
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "tangents.gltf": triangle(true), "plain.gltf": triangle(false) }));
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  await loadModel("tangents.gltf");
  await loadModel("plain.gltf");
  off = registerRowWriter(() => (context): RowWriter => {
    host = context.host;
    return { sync() {} };
  });
  // a camera and no light: nothing but the camera's passes asks for instance room
  const camera = GameObject.create("camera");
  camera.transform!.position.set(0, 0, -5);
  // `occlusionCulling` off: the view is not culled on the GPU (task F25), whose draws read the cull's own records and
  // are indirect ones the null device logs with no instance count; these cases are the packed records' room, and count
  // the mesh kinds' direct draws
  camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.05, far: 100, occlusionCulling: false } as never);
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
async function drawn(hold: () => void): Promise<CoreDraw[]> {
  const world = World.require();
  staticBlockRoute(world).bind(["plain.gltf"]);
  const s = (surface = new CoreSurface(fakeDom(), world.settings, "runtime", { device: "null" }));
  expect(await s.started).toBe(true);
  await frames(s, world, 1); // the core's writer takes the World's blocks
  hold();
  return frames(s, world, 12);
}

const render = (mesh: string, name: string, x: number): void => {
  const node = GameObject.create(name);
  node.transform!.position.set(x, 0, 0);
  node.addBehavior(MeshRenderer, { mesh } as never);
};

/** Two rows of the mesh the route is bound to, as a static block shown on its layer. */
function block(): void {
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
  staticBlockRoute(World.require()).blocks.show(cell, 1);
}

/** One HLOD proxy of the plain mesh, fully shown. */
function proxy(): void {
  const proxies = hlodProxiesOf(World.require());
  const header = { cell: "0,0,0", layer: "hlod", origin: [0, 0, 0], bounds: [0, 0, -0.5, 1, 1, 0.5], triangles: 1, sourceTriangles: 4, materials: [""], casterTexel: 0 };
  proxies.decoded.push({ header: header as never, meshes: meshesIfLoaded("plain.gltf")! });
  proxies.opacity = new Float32Array([1]);
  proxies.version++;
}

/** The instances a frame's geometry pass and its colour pass drew. */
function instances(draws: readonly CoreDraw[]): number[] {
  return [PASS_NAME_GEOMETRY, PASS_NAME_COLOUR].map((pass) => draws.filter((d) => d.passName === pass).reduce((n, d) => n + d.instances, 0));
}

describe("a World's meshes on the core frame: their tangents", () => {
  it("sends a mesh's tangents with it: its row has the TANGENT stream, and a mesh without them has not", async () => {
    await drawn(() => render("tangents.gltf", "with", 0));
    expect(meshesIfLoaded("tangents.gltf")![0]!.tangents?.length).toBe(12);
    const streams = Array.from(host!.table(MESH).streams).filter((s) => s !== 0);
    expect(streams).toEqual([MESH_STREAMS.TANGENT]);
  });

  it("gives a mesh without tangents no TANGENT stream", async () => {
    const draws = await drawn(() => render("plain.gltf", "without", 0));
    expect(Array.from(host!.table(MESH).streams).filter((s) => s !== 0)).toEqual([]);
    expect(instances(draws)).toEqual([1, 1]);
  });
});

describe("a World's static blocks and HLOD proxies on the core frame: their instance room with no light that casts", () => {
  it("draws a static block's rows", async () => {
    expect(instances(await drawn(block))).toEqual([2, 2]);
  });

  it("draws an HLOD proxy", async () => {
    expect(instances(await drawn(proxy))).toEqual([1, 1]);
  });

  it("draws a block's rows, a proxy and a renderer together", async () => {
    const draws = await drawn(() => {
      block();
      proxy();
      render("plain.gltf", "one", 0.4);
    });
    expect(instances(draws)).toEqual([4, 4]);
  });
});
