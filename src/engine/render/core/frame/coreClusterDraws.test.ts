// Task D8b″: a World's cluster meshes on the core frame (ADR 0834), through what the engine runs: a `CoreSurface` over
// the core's null-device build with the engine's parts, and the null device's draw log (`diagnostics().draws`). A model
// mesh with a cluster mesh (`ModelLods.clusters`, made here by the cluster builder) is drawn in the geometry pass by
// its bins' indirect draws (logged with no count: the arguments are the GPU's) and not by its plain mesh; the renderers
// `worldRows.ts` leaves plain (one that refuses decals, one in an `LODGroup`) draw the plain mesh.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseGraphics } from "../../../core/graphics";
import { encodePng } from "../../../core/png";
import { World } from "../../../core/World";
import { Assets, Engine, GameObject, SceneManager } from "../../../index";
import { buildClusterMesh } from "../../../models/clusters/index";
import type { ClusterMesh } from "../../../models/clusters/types";
import type { LodSource } from "../../../models/lod/generate";
import { DEFAULT_SLOT, type ModelMesh } from "../../../scene/models";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Camera } from "../../camera";
import { Graphics } from "../../Graphics";
import { LODGroup, MeshRenderer } from "../../meshRenderer";
import { MATERIAL, PASS_NAME_GEOMETRY } from "../abi";
import type { CoreHost } from "../CoreHost";
import type { CoreDraw } from "../DrawLog";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type RowWriter } from "./hooks";
import { registerMaterialFeatures } from "./materialResolvers";
import "./parts";

const injected = vi.hoisted(() => new Map<string, readonly unknown[]>());

vi.mock("../../../scene/models", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../scene/models")>();
  return { ...original, meshesIfLoaded: (ref: string) => (injected.get(ref) as readonly ModelMesh[] | undefined) ?? original.meshesIfLoaded(ref) };
});

/** An n × n quad grid over [-1, 1]² with a height that waves, so its levels simplify with an error. */
function bumpy(n: number): LodSource {
  const side = n + 1;
  const positions = new Float32Array(side * side * 3), normals = new Float32Array(side * side * 3), uvs = new Float32Array(side * side * 2);
  for (let z = 0; z < side; z++) {
    for (let x = 0; x < side; x++) {
      const v = z * side + x;
      positions.set([(x / n) * 2 - 1, 0.05 * Math.sin(x * 0.7) * Math.cos(z * 0.9), (z / n) * 2 - 1], v * 3);
      normals.set([0, 1, 0], v * 3);
      uvs.set([x / n, z / n], v * 2);
    }
  }
  const indices = new Uint32Array(n * n * 6);
  for (let z = 0, at = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const a = z * side + x, b = a + 1, c = a + side, d = c + 1;
      indices.set([a, c, b, b, c, d], at);
      at += 6;
    }
  }
  // (its second UV set, a lightmap's: it covers the unit square once, as the first does)
  return { streams: { positions, normals, uvs, uvs2: uvs.slice(), colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] }, indices, groups: [] };
}

let built: { source: LodSource; mesh: ClusterMesh } | null = null;

/** The grid's index count: what a plain draw of it draws. */
let INDICES = 0;

/**
 * The geometry pass's indirect draws of one bin: the bin for what the early cull kept, in the pass's first pass, and
 * the bin again for what the late cull uncovered behind the frame before's depth, in its second.
 */
const BIN = 2;

/** `grid.glb`: the grid as one model mesh, with the cluster mesh the builder makes of it. */
async function injectGrid(): Promise<void> {
  let made = built;
  if (made === null) {
    const source = bumpy(48);
    const mesh = await buildClusterMesh(source, { maxError: 0, attributes: true, minTriangles: 0 });
    if (mesh === null) throw new Error("the cluster builder made no mesh of the grid");
    made = built = { source, mesh };
  }
  const { meshesIfLoaded } = await vi.importActual<typeof import("../../../scene/models")>("../../../scene/models");
  const sphere = meshesIfLoaded("builtin:sphere")![0]!;
  const { positions, normals, uvs, uvs2 } = made.source.streams;
  const grid = { ...sphere, name: "grid", data: { ...sphere.data, positions, normals, uvs, uvs2, indices: made.source.indices, groups: [] } } as ModelMesh & { lods?: unknown };
  grid.lods = {
    levels: [{ mesh: grid, error: 0, drawError: 0, triangles: made.source.indices.length / 3 }],
    occluder: null,
    bounds: [-1, -0.05, -1, 1, 0.05, 1],
    pixelError: 1,
    clusters: { key: "test", mesh: made.mesh },
  };
  injected.set("grid.glb", [grid]);
  INDICES = made.source.indices.length;
}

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
const defaults = parseGraphics(undefined).graphics;
let surface: CoreSurface | null = null;
let tier = "";
let warn: ReturnType<typeof vi.spyOn> | null = null;

beforeEach(async () => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  tier = Graphics.quality;
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  await Engine.create({ headless: true });
  await injectGrid();
});

afterEach(() => {
  surface?.dispose();
  surface = null;
  unwatch?.();
  unwatch = core = null;
  injected.clear();
  Graphics._configure(defaults);
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function frame(s: CoreSurface, world: World): Promise<CoreDraw[]> {
  world.advanceClock(1 / 60);
  s.sync(world);
  s.render(world);
  await tick();
  return [...((s.diagnostics().draws ?? []) as readonly CoreDraw[])];
}

/** The core of the surface started last. */
let core: CoreHost | null = null;
let unwatch: (() => void) | null = null;

async function start(w: World): Promise<CoreSurface> {
  unwatch = registerRowWriter(() => (context): RowWriter => {
    core = context.host;
    return { sync() {} };
  });
  const s = (surface = new CoreSurface(fakeDom(), w.settings, "runtime", { device: "null" }));
  expect(await s.started).toBe(true);
  return s;
}

/** A fresh World: a camera at z −4 looking along +Z at the origin, and a cube beside it (a mesh no cluster draws). */
async function world(): Promise<World> {
  await SceneManager.load("s.json");
  const w = World.require();
  const camera = GameObject.create("camera");
  camera.transform!.position.set(0, 1, -4);
  camera.transform!.eulerAngles = [0.2, 0, 0];
  // `occlusionCulling` off: the view is not culled on the GPU (task F25), whose draws of a plain mesh would be indirect
  // ones, logged with no count as the bins' are; a plain draw here is a direct one, which `geometry` tells from a bin's
  camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 200, occlusionCulling: false } as never);
  const cube = GameObject.create("cube");
  cube.transform!.position.set(1.5, 0, 0);
  cube.transform!.scale.set(0.5, 0.5, 0.5);
  cube.addBehavior(MeshRenderer, { mesh: "builtin:cube", castShadows: false } as never);
  return w;
}

/** The built-in cube's draws: one a face group. */
const CUBE = 6;

/** The geometry pass's draws of a frame: the grid's plain draws, the bins' indirect draws, and the others. */
function geometry(draws: readonly CoreDraw[]): { plain: number; bins: number; others: number } {
  let plain = 0, bins = 0, others = 0;
  for (const d of draws) {
    if (d.passName !== PASS_NAME_GEOMETRY) continue;
    if (d.indexed && d.count === INDICES) plain++;
    else if (!d.indexed && d.count === 0) bins++;
    else others++;
  }
  return { plain, bins, others };
}

/**
 * Frames until the core has had no pipeline left to make for {@link QUIET} of them; the last one's draws. A mesh is drawn
 * plain until the core has made the cluster kernels, and its bin's pipelines are asked for by its first draw after
 * that (`clusterRows.ts`, K57), so what is drawn is settled only once nothing was made for longer than those steps take.
 */
async function settled(s: CoreSurface, w: World): Promise<{ plain: number; bins: number; others: number }> {
  let last = { plain: 0, bins: 0, others: 0 };
  for (let i = 0, quiet = 0; quiet < QUIET; i++) {
    if (i === 2000) throw new Error("the core's pipelines did not settle");
    last = geometry(await frame(s, w));
    quiet = core!.diagnostics().pipelinesSettled ? quiet + 1 : 0;
  }
  return last;
}
const QUIET = 6;

describe("cluster meshes on the core frame (task D8b″)", () => {
  it("draws a model mesh with a cluster mesh by its bin's indirect draw, not by its plain mesh, and the cube beside it as before", async () => {
    const w = await world();
    GameObject.create("grid").addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
    const s = await start(w);
    const drawn = await settled(s, w);
    // one surface, one material row: one bin, drawn once a phase in the camera's pass
    expect(drawn).toEqual({ plain: 0, bins: BIN, others: CUBE });
    // nothing was refused on the way (`clusterRows.ts` says a refusal once)
    expect(warn!.mock.calls.filter((call: unknown[]) => String(call[0]).includes("did not reach the render core"))).toEqual([]);
  });

  it("draws the plain mesh again once its renderer refuses decals, and its clusters again when it takes them", async () => {
    const w = await world();
    const renderer = GameObject.create("grid").addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
    const s = await start(w);
    expect(await settled(s, w)).toEqual({ plain: 0, bins: BIN, others: CUBE });
    renderer.receiveDecals = false;
    let last = { plain: 0, bins: 0, others: 0 };
    for (let i = 0; i < 3; i++) last = geometry(await frame(s, w));
    expect(last).toEqual({ plain: 1, bins: 0, others: CUBE });
    // and by its clusters again when it takes decals again: the model's rows, records and pages are made anew
    renderer.receiveDecals = true;
    for (let i = 0; i < 3; i++) last = geometry(await frame(s, w));
    expect(last).toEqual({ plain: 0, bins: BIN, others: CUBE });
  });

  it("draws every plain mesh while Graphics.clusters is off, and by clusters again once it is on", async () => {
    const w = await world();
    GameObject.create("grid").addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
    const s = await start(w);
    expect(await settled(s, w)).toEqual({ plain: 0, bins: BIN, others: CUBE });
    Graphics.clusters = false;
    try {
      expect(await settled(s, w)).toEqual({ plain: 1, bins: 0, others: CUBE });
    } finally {
      Graphics.clusters = true;
    }
    expect(await settled(s, w)).toEqual({ plain: 0, bins: BIN, others: CUBE });
  });

  it("says once, by the material's name, that vertex code moves nothing where the mesh draws by clusters, and nothing of fragment code", async () => {
    const layer = (owner: string, slot: "vertex.position" | "albedoBlock", wgsl: string): (() => void) =>
      registerMaterialFeatures({ name: owner, plugin: { owner, slots: [{ slot, wgsl }] }, claims: (source) => source.kind === "surface" });
    const told = (): string[] => warn!.mock.calls.map((call: unknown[]) => String(call[0])).filter((line: string) => line.includes("has vertex code"));
    const removers = [layer("tinted", "albedoBlock", "surface.albedo *= 0.5;")];
    try {
      const w = await world();
      GameObject.create("grid").addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
      GameObject.create("grid again").addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
      const s = await start(w);
      expect((await settled(s, w)).bins).toBe(BIN);
      expect(told()).toEqual([]);
      // a plugin registered later turns its code on in the rows already made
      removers.push(layer("swaying", "vertex.position", "vertex.pos_local.x += 0.125;"));
      expect((await settled(s, w)).bins).toBe(BIN);
      expect(told()).toHaveLength(1);
      expect(told()[0]).toMatch(/^\[myco\] the material "[^"]+" of grid\.glb has vertex code, which moves nothing where its mesh draws by clusters/);
    } finally {
      for (const remove of removers) remove();
    }
  });

  it("draws a renderer that refuses decals by its plain mesh beside one that draws by clusters", async () => {
    const w = await world();
    GameObject.create("grid").addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
    const plain = GameObject.create("plain grid");
    plain.transform!.position.set(-2.5, 0, 0);
    plain.addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false, receiveDecals: false } as never);
    const s = await start(w);
    expect(await settled(s, w)).toEqual({ plain: 1, bins: BIN, others: CUBE });
  });

  it("allocates nothing in a steady frame of a World drawn by clusters (the cluster rows, the World's rows, the views')", async () => {
    const w = await world();
    GameObject.create("grid").addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
    const s = await start(w);
    expect(await settled(s, w)).toEqual({ plain: 0, bins: BIN, others: CUBE });
    const steady = (): void => {
      w.advanceClock(1 / 60);
      s.sync(w);
      s.render(w);
    };
    // `WorldRows.sync` is left out: once V8 inlines `LodRows.sync` into it, the function context that method makes on
    // every call (it holds an arrow function that captures `this`) is charged to `worldRows.ts:sync`. That is about 40
    // bytes a frame of `lodRows.ts`, which this test is not about; `sync` reads nothing of the clusters.
    const sampled = await steadyAllocations(/frame[\\/](clusterRows|clusterRecords|worldRows|viewRows)/, steady, { tries: 40 });
    expect(sampled).toEqual([]);
  }, 120_000);

  /** A scene with a bake, its camera as {@link world}'s: the node "lit" has a place in atlas 0, the node "unlit" none; both draw `mesh`. */
  async function baked(mesh: string): Promise<{ w: World; lit: MeshRenderer }> {
    const texels = Uint8Array.from({ length: 32 }, (_, i) => 1 + i);
    const png = `data:image/png;base64,${Buffer.from(await encodePng({ width: 4, height: 2, channels: 4, depth: 8, data: texels })).toString("base64")}`;
    const at = (id: string, x: number): object => ({
      id,
      name: id,
      components: [{ type: "engine.Transform", data: { position: [x, 0, 0] } }, { type: "engine.MeshRenderer", data: { mesh: "builtin:cube", castShadows: false, contributeGI: true } }],
    });
    Assets.addSource(
      Assets.fromObject({
        "lit.scene.json": { format: "myco.scene@5", nodes: [at("lit", 0), at("unlit", -2.5)] },
        "lit.lightmaps/lightmaps.json": {
          format: "myco.lightmaps@1",
          settings: { filtering: "bilinear" },
          inputHash: "0",
          atlases: [{ width: 4, height: 2, light: "light-0.png" }],
          renderers: { lit: { atlas: 0, scaleOffset: [0.5, 0.25, 0.125, 0.75] } },
        },
        "lit.lightmaps/light-0.png": png,
      }),
    );
    await SceneManager.load("lit.scene.json");
    const w = World.require();
    const camera = GameObject.create("camera");
    camera.transform!.position.set(0, 1, -4);
    camera.transform!.eulerAngles = [0.2, 0, 0];
    // (not culled on the GPU, as `world`'s camera: a plain draw is a direct one)
    camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 200, occlusionCulling: false } as never);
    const find = (name: string): MeshRenderer => GameObject.findObjectsOfType(MeshRenderer).find((r) => r.node.name === name)!;
    const lit = find("lit");
    lit.mesh = mesh;
    find("unlit").mesh = mesh;
    return { w, lit };
  }

  it("draws a lightmapped renderer by its clusters, in its atlas's bin, beside one with no place in the bake (K12)", async () => {
    const { w, lit } = await baked("grid.glb");
    const s = await start(w);
    // one mesh and one material, and a bin each: a bin's draw binds its atlas
    expect(await settled(s, w)).toEqual({ plain: 0, bins: 2 * BIN, others: 0 });
    // without its place in the bake it draws in the other's bin
    lit.contributeGI = false;
    expect(await settled(s, w)).toEqual({ plain: 0, bins: BIN, others: 0 });
    lit.contributeGI = true;
    expect(await settled(s, w)).toEqual({ plain: 0, bins: 2 * BIN, others: 0 });
  });

  it("counts a material's bins once an atlas: a mesh whose atlas's would be more than a frame has draws plain (K12, FX37)", async () => {
    // 1,100 surfaces, of the 2,048 a frame has bins for: room for them in one atlas or in none, not in both
    const [grid] = injected.get("grid.glb") as readonly ModelMesh[];
    injected.set("many.glb", [{ ...grid!, name: "many", surfaces: Array.from({ length: 1100 }, (_, i) => ({ ...DEFAULT_SLOT, name: `surface ${i}` })) }]);
    const { w, lit } = await baked("many.glb");
    const s = await start(w);
    const plain = async (): Promise<number> => geometry(await frame(s, w)).plain;
    await expect.poll(plain, { interval: 1, timeout: 30_000 }).toBe(1);
    expect((await settled(s, w)).plain).toBe(1);
    lit.contributeGI = false;
    await expect.poll(plain, { interval: 1, timeout: 30_000 }).toBe(0);
    // (the mesh's clusters are of its first surface: one bin)
    expect(await settled(s, w)).toEqual({ plain: 0, bins: BIN, others: 0 });
  }, 60_000);

  it("asks a steady frame's vertex-code question once a material run, not once a renderer drawn by clusters (K6)", async () => {
    let host: CoreHost | null = null;
    const off = registerRowWriter(() => (context): RowWriter => {
      host = context.host;
      return { sync() {} };
    });
    try {
      const w = await world();
      GameObject.create("grid").addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
      const s = await start(w);
      expect(await settled(s, w)).toEqual({ plain: 0, bins: BIN, others: CUBE });
      /** How many times a steady frame asks the host for the material table. */
      const looks = async (): Promise<number> => {
        const table = vi.spyOn(host!, "table");
        await frame(s, w);
        const count = table.mock.calls.filter((call) => call[0] === MATERIAL).length;
        table.mockRestore();
        return count;
      };
      const one = await looks();
      // seven more renderers of the grid, the same material run: as many rows drawn by clusters, one run to ask of
      for (let i = 0; i < 7; i++) {
        const more = GameObject.create(`grid ${i}`);
        more.transform!.position.set(0, 0, 3 + i * 3);
        more.addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
      }
      expect((await settled(s, w)).plain).toBe(0);
      expect(await looks()).toBe(one);
    } finally {
      off();
    }
  });

  it("hands the core the tier's cluster pixel error over its LOD bias as the views' threshold, when the tier changes too (K4)", async () => {
    let host: CoreHost | null = null;
    const off = registerRowWriter(() => (context): RowWriter => {
      host = context.host;
      return { sync() {} };
    });
    try {
      const w = await world();
      GameObject.create("grid").addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
      const s = await start(w);
      await settled(s, w);
      const threshold = (): number => host!.memory.call.cluster_pixel_error(0);
      const of = (): number => Math.fround(Graphics.tier.clusterPixelError / Graphics.tier.lodBias);
      expect(threshold()).toBe(of());
      // another tier, another threshold from the next frame: Low's is two pixels, High's one, each over its bias
      const before = of();
      Graphics._apply(Graphics.quality === "Low" ? "High" : "Low");
      expect(of()).not.toBe(before);
      await frame(s, w);
      expect(threshold()).toBe(of());
    } finally {
      off();
    }
  });

  it("has room in the cameras' draw list for every bin of every view, both phases (K11)", async () => {
    // Sixty materials, each on a grid and on a mirrored grid: 120 bins a view (a bin is a material row, mirrored or
    // not), drawn once a phase in each of 12 cameras. The batches' own count (`listRoom.ts`: a draw a batch a list)
    // is half of that, and the tables' slack does not cover the rest.
    const MATERIALS = 60, CAMERAS = 12;
    const files: Record<string, unknown> = {};
    for (let i = 0; i < MATERIALS; i++) files[`m${i}.material.json`] = { format: "myco.material@1", shader: "lit", color: `#${(0x100000 + i * 0x000401).toString(16)}` };
    Assets.addSource(Assets.fromObject(files));
    const w = await world();
    for (let i = 1; i < CAMERAS; i++) {
      const camera = GameObject.create(`camera ${i}`);
      camera.transform!.position.set(0, 1, -4 - i * 0.1);
      camera.transform!.eulerAngles = [0.2, 0, 0];
      camera.addBehavior(Camera, { projection: "perspective", fieldOfView: 60, near: 0.1, far: 200 } as never);
    }
    for (let i = 0; i < MATERIALS; i++) {
      for (const mirrored of [false, true]) {
        const node = GameObject.create(`grid ${i}${mirrored ? " mirrored" : ""}`);
        node.transform!.position.set(0, 0, i * 0.01);
        if (mirrored) node.transform!.scale.set(-1, 1, 1);
        node.addBehavior(MeshRenderer, { mesh: "grid.glb", materials: [`m${i}.material.json`], castShadows: false } as never);
      }
    }
    const s = await start(w);
    expect(await settled(s, w)).toEqual({ plain: 0, bins: CAMERAS * MATERIALS * 2 * BIN, others: CAMERAS * CUBE });
    expect(warn!.mock.calls.map((call: unknown[]) => String(call[0])).filter((line: string) => line.includes("cut short") || line.includes("the render core reported"))).toEqual([]);
  });

  it("draws a renderer in an LODGroup by its plain mesh", async () => {
    const w = await world();
    const node = GameObject.create("group");
    node.addBehavior(LODGroup, { levels: [0.0001], size: 2, fade: "none" } as never);
    GameObject.create("group mesh", { parent: node }).addBehavior(MeshRenderer, { mesh: "grid.glb", castShadows: false } as never);
    const s = await start(w);
    expect(await settled(s, w)).toEqual({ plain: 1, bins: 0, others: CUBE });
  });
});
