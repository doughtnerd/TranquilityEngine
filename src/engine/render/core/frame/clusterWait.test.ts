// Task FX34, the register's K57: a mesh with clusters is drawn by its plain mesh in every frame until the core has made
// the kernels that cull and cut clusters, and by its clusters alone from then on, from a real World on the null device
// (`coreReach.testSupport.ts`), whose core starts two pipelines a frame at most. When the kernels are made is read where
// the frame statistics read it, in the core's `PipelineDone` records: a bin's indirect draw is in the draw log whether or not
// a kernel ran to fill its arguments, so the draws alone do not tell a hole.
import { afterEach, describe, expect, it, vi } from "vitest";
import { GameObject } from "../../../index";
import { buildClusterMesh } from "../../../models/clusters/index";
import type { LodSource } from "../../../models/lod/generate";
import type { ModelMesh } from "../../../scene/models";
import { Camera } from "../../camera";
import type { MeshRenderer } from "../../meshRenderer";
import { PIPELINE_DONE, STATUS_OK } from "../abi";
import { keyRangeLabel } from "../passNames";
import { CoreReach, renderer } from "./coreReach.testSupport";

const injected = vi.hoisted(() => new Map<string, readonly unknown[]>());
vi.mock("../../../scene/models", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../scene/models")>();
  return { ...original, meshesIfLoaded: (ref: string) => (injected.get(ref) as readonly ModelMesh[] | undefined) ?? original.meshesIfLoaded(ref) };
});

let r: CoreReach | null = null;
afterEach(() => {
  r?.end();
  r = null;
  injected.clear();
});

/** An n × n quad grid over [-1, 1]² with a height that waves, so its levels simplify with an error. */
function bumpy(n: number): LodSource {
  const side = n + 1;
  const positions = new Float32Array(side * side * 3), normals = new Float32Array(side * side * 3), uvs = new Float32Array(side * side * 2);
  for (let v = 0; v < side * side; v++) {
    const x = v % side, z = Math.floor(v / side);
    positions.set([(x / n) * 2 - 1, 0.05 * Math.sin(x * 0.7) * Math.cos(z * 0.9), (z / n) * 2 - 1], v * 3);
    normals.set([0, 1, 0], v * 3);
    uvs.set([x / n, z / n], v * 2);
  }
  const indices: number[] = [];
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const a = z * side + x, b = a + 1, c = a + side;
      indices.push(a, c, b, b, c, c + 1);
    }
  }
  return { streams: { positions, normals, uvs, uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] }, indices: Uint32Array.from(indices), groups: [] };
}

/** The cluster kernels of a tier with sun cascades:four for the views, four for the shadow views, five for what the late cull uncovers. */
const KERNELS = 13;

/** What a frame drew of the grids, and how many of the cluster kernels its device had by its end. */
interface Drawn {
  /** The instances the geometry and the colour pass drew by the plain mesh. */
  plain: number;
  plainColour: number;
  /** The indirect draws of the bins in each. */
  bins: number;
  binsColour: number;
  kernels: number;
}

/** A settled World that draws the grid by its plain mesh; {@link World.add} puts a second one beside it that has clusters. */
interface Grids {
  add(): MeshRenderer;
  frame(): Promise<Drawn>;
  /** Frames until `ready` answers true of one, that one among them. */
  until(ready: (drawn: Drawn) => boolean): Promise<Drawn[]>;
  /** The core on another null device, which has none of its pipelines. */
  replaceDevice(): void;
}

async function grids(): Promise<Grids> {
  const source = bumpy(32), clusters = (await buildClusterMesh(source, { maxError: 0, attributes: true, minTriangles: 0 }))!;
  const { meshesIfLoaded } = await vi.importActual<typeof import("../../../scene/models")>("../../../scene/models");
  const sphere = meshesIfLoaded("builtin:sphere")![0]!;
  const { positions, normals, uvs } = source.streams;
  const grid = { ...sphere, name: "grid", data: { ...sphere.data, positions, normals, uvs, indices: source.indices, groups: [] } } as ModelMesh & { lods?: unknown };
  injected.set("grid.glb", [grid]);
  const reach = (r = new CoreReach());
  await reach.start("High", {}, () => {
    // (no view is culled on the GPU: a plain draw is a direct one, logged with its instances)
    GameObject.findObjectsOfType(Camera)[0]!.occlusionCulling = false;
    renderer("grid.glb");
  });
  grid.lods = {
    levels: [{ mesh: grid, error: 0, drawError: 0, triangles: source.indices.length / 3 }],
    occluder: null,
    bounds: [-1, -0.05, -1, 1, 0.05, 1],
    pixelError: 1,
    clusters: { key: "test", mesh: clusters },
  };
  const made = new Set<number>();
  const frame = async (): Promise<Drawn> => {
    reach.forget();
    await reach.frames(1);
    reach.host.readResults((opcode, data, at) => {
      if (opcode !== PIPELINE_DONE.opcode || data.getUint32(at + PIPELINE_DONE.fields.status.offset, true) !== STATUS_OK) return;
      const key = data.getUint32(at + PIPELINE_DONE.fields.keyHash.offset, true);
      if (/^clusters(Early|Late)$/.test(keyRangeLabel(key >>> 24))) made.add(key);
    });
    const plain = (pass: "geometry" | "colour"): number => reach.drawn(pass).reduce((sum, d) => sum + (d.indexed && d.count === source.indices.length ? d.instances : 0), 0);
    const bins = (pass: "geometry" | "colour"): number => reach.drawn(pass).filter((d) => !d.indexed && d.count === 0).length;
    return { plain: plain("geometry"), plainColour: plain("colour"), bins: bins("geometry"), binsColour: bins("colour"), kernels: made.size };
  };
  return {
    add: () => renderer("grid.glb", {}, 1),
    frame,
    async until(ready) {
      const drawn: Drawn[] = [];
      while (drawn.length < 300) {
        drawn.push(await frame());
        if (ready(drawn.at(-1)!)) return drawn;
      }
      throw new Error("what was waited for did not come in 300 frames");
    },
    replaceDevice() {
      made.clear();
      expect(reach.host.attachNullDevice()).toBe(STATUS_OK);
    },
  };
}

const byClusters = (d: Drawn): boolean => d.bins > 0 && d.binsColour > 0;

describe("a mesh with clusters whose kernels are still to be made (K57)", { timeout: 60_000 }, () => {
  it("is drawn by its plain mesh in every frame until they are, and by its clusters alone from then on", async () => {
    const g = await grids();
    expect(await g.frame()).toMatchObject({ plain: 1, plainColour: 1, bins: 0, kernels: 0 });
    g.add();
    const frames = await g.until(byClusters);
    const waiting = frames.filter((f) => f.kernels < KERNELS);
    expect(waiting.length, "frames without all the kernels").toBeGreaterThan(3);
    expect(waiting.filter((f) => f.plain !== 2 || f.plainColour !== 2 || f.bins + f.binsColour !== 0)).toEqual([]);
    // never by both: a bin's draw is of a grid no plain draw has
    expect(frames.filter((f) => (f.plain === 2 || f.plainColour === 2) && f.bins + f.binsColour !== 0)).toEqual([]);
    for (let i = 0; i < 5; i++) expect(await g.frame()).toEqual({ plain: 1, plainColour: 1, bins: 2, binsColour: 2, kernels: KERNELS });
  });

  it("is drawn by its clusters from its first frame where the device has them, and its bin's pipelines", async () => {
    const g = await grids();
    const first = g.add();
    await g.until(byClusters);
    GameObject.destroy(first.node);
    r!.world.applyDestroys();
    await g.until((f) => f.plain === 1 && f.bins === 0);
    g.add();
    const frames = [await g.frame(), await g.frame(), await g.frame()];
    expect(frames.filter((f) => f.plain !== 1 || f.plainColour !== 1 || !byClusters(f))).toEqual([]);
  });

  it("is drawn by its plain mesh again on another device, until that one has them", async () => {
    const g = await grids();
    g.add();
    await g.until(byClusters);
    g.replaceDevice();
    const frames = await g.until(byClusters);
    const waiting = frames.filter((f) => f.kernels < KERNELS);
    // (the plain mesh's own pipelines are made again too: a frame before that draws neither grid, never one of the two)
    expect(waiting.filter((f) => f.plain === 2 && f.plainColour === 2).length).toBeGreaterThan(3);
    expect(waiting.filter((f) => f.plain === 1 || f.plainColour === 1 || f.bins + f.binsColour !== 0)).toEqual([]);
  });

  it("is not held plain by a pipeline that failed, whose core has nothing left to make all the same", async () => {
    const g = await grids(), { host } = r!;
    let failed = 0;
    const fail = (key: number): void => {
      const at = host.memory.call.args_ptr() >>> 0;
      host.memory.u32[at >>> 2] = key; // (of no pass's range)
      expect(host.warmRequest(at, 1)).toBe(STATUS_OK);
    };
    fail(0x0500_0000);
    g.add();
    await g.until(() => {
      host.readResults((opcode, data, at) => {
        if (opcode === PIPELINE_DONE.opcode && data.getUint32(at + PIPELINE_DONE.fields.status.offset, true) !== STATUS_OK) failed++;
      });
      return failed !== 0;
    });
    fail(0x0500_0001); // (and one while it waits)
    const frames = await g.until(byClusters);
    expect(frames.at(-1)).toMatchObject({ plain: 1, plainColour: 1, kernels: KERNELS });
  });
});
